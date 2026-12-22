begin;
alter table restaurant_tables add column cleaning_order_id uuid;
alter table payment_transactions add column reason text;

create function service_table_guard() returns trigger language plpgsql as $$
begin
 if new.status='open' and new.table_id is not null then
   perform 1 from restaurant_tables where id=new.table_id and restaurant_id=new.restaurant_id and cleaning_order_id is null for update;
   if not found then raise exception 'Check table and confirm cleaning before seating'; end if;
 end if;
 if tg_op='UPDATE' and (new.status='cancelled' or new.table_id is distinct from old.table_id or new.discount_amount<>old.discount_amount or new.restaurant_id<>old.restaurant_id)
 and exists(select from bills where order_id=old.id) then raise exception 'Bill already started'; end if;
 return new;
end $$;
create trigger service_table_lock before insert or update on orders for each row execute function service_table_guard();

create function service_item_guard() returns trigger language plpgsql as $$
declare k uuid;
begin
 for k in select distinct unnest(array[old.order_id,new.order_id]) order by 1 loop
   if k is null then continue; end if;
   perform 1 from orders where id=k and status='open' for update;
   if not found or exists(select from bills where order_id=k) then raise exception 'Order closed or billing started'; end if;
 end loop;
 if tg_op='DELETE' then return old; end if;
 return new;
end $$;
create trigger service_item_lock before insert or update or delete on order_items for each row execute function service_item_guard();

create function service_checkout(r uuid, actor uuid, oid uuid, op text, tender text, amt numeric, attempt text, note text, expected_table uuid, expected_net numeric default null)
returns jsonb language plpgsql set search_path=public as $$
declare
 o orders%rowtype; b bills%rowtype; t restaurant_tables%rowtype; prior payment_transactions%rowtype;
 sub numeric; disc numeric; tax numeric; due numeric; net numeric; part numeric; dine boolean;
begin
 if op not in ('quote','payment','refund','clean','history') or op is null then raise exception 'Unknown operation'; end if;
 select * into o from orders where id=oid and restaurant_id=r for update;
 if not found or (op<>'clean' and expected_table is not null and expected_table is distinct from o.table_id) then raise exception 'Order or table changed'; end if;
 select * into t from restaurant_tables where id=o.table_id and restaurant_id=r for update;
 dine:=t.id is not null and t.table_number !~* '^(DEL|PU)-';
 if op='clean' then
   update restaurant_tables set cleaning_order_id=null,status=case when status='empty' then 'empty' else 'payment_pending' end where id=expected_table and restaurant_id=r and cleaning_order_id=oid and not exists(select from orders where table_id=expected_table and status='open');
   if not found then raise exception 'Cleaning request expired'; end if;
   update restaurant_tables set status='empty' where id=expected_table;
   return jsonb_build_object('cleaned',true);
 end if;
 select * into b from bills where order_id=oid for update;
 select coalesce(sum(qty*unit_price),0) into sub from order_items where order_id=oid;
 disc:=least(greatest(o.discount_amount,0),sub);
 tax:=round((sub-disc)*0.05,2);
 due:=coalesce(b.total,sub-disc+tax);
 select coalesce(sum(case when type='payment' then amount else -amount end),0) into net from payment_transactions where bill_id=b.id;
 if op in ('payment','refund') then
   if tender is null or tender not in ('cash','upi','card') or attempt is null or length(attempt)<8 then raise exception 'Invalid payment details'; end if;
   select * into prior from payment_transactions where bill_id=b.id and reference_number=attempt;
   if found then
     if prior.type<>op or prior.mode<>tender or (amt is not null and amt<>prior.amount) then raise exception 'Attempt already used'; end if;
   else
     if expected_net is not null and net<>expected_net then raise exception 'Balance changed. Reopen the receipt.'; end if;
     if op='refund' then
       if o.status<>'closed' or b.id is null or nullif(trim(note),'') is null or amt is null then raise exception 'Closed bill and reason required'; end if;
       if amt>(select coalesce(sum(case when type='payment' then amount else -amount end),0) from payment_transactions where bill_id=b.id and mode=tender) then raise exception 'Refund exceeds tender balance'; end if;
     else
       if o.status<>'open' or (dine and exists(select from order_items where order_id=oid and item_status<>'served')) then raise exception 'Check session and confirm serving first'; end if;
       if due<>sub-disc+tax then raise exception 'Bill changed'; end if;
       if b.id is null then
         insert into bills(order_id,voucher_id,subtotal,discount_amount,tax_amount,cgst_amount,sgst_amount,total,payment_mode,payment_status)
         values(oid,o.voucher_id,sub,disc,tax,round(tax/2,2),tax-round(tax/2,2),due,tender,'unpaid') returning * into b;
       end if;
     end if;
     part:=coalesce(amt,due-net);
     if part<=0 or round(part,2)<>part or (op='payment' and part>due-net) then raise exception 'Invalid amount or balance exceeded'; end if;
     insert into payment_transactions(bill_id,amount,mode,type,reference_number,recorded_by,reason) values(b.id,part,tender,op,attempt,actor,note);
     net:=net+case when op='payment' then part else -part end;
     if op='refund' then
       update bills set payment_status=case when net=0 then 'refunded' else 'paid' end where id=b.id;
     elsif net=due then
       update orders set status='closed',closed_at=now() where id=oid;
       update table_sessions set ended_at=now() where (order_id=oid or id=o.table_session_id) and ended_at is null;
       if t.id is not null then
         update restaurant_tables set status=case when status='empty' then 'empty' else 'payment_pending' end,
           cleaning_order_id=case when dine then oid else null end where id=t.id;
         if not dine then update restaurant_tables set status='empty' where id=t.id; end if;
       end if;
     end if;
   end if;
 end if;
 select * into b from bills where order_id=oid;
 return jsonb_build_object('order_id',oid,'bill_id',b.id,'total',due,'tax',tax,'discount',disc,'net',net,
 'balance',case when o.status='closed' then 0 else due-net end,'payment_status',coalesce(b.payment_status,'unpaid'),
 'transactions',(select coalesce(jsonb_agg(jsonb_build_object('amount',amount,'mode',mode,'type',type,'reason',reason,'time',created_at) order by created_at),'[]') from payment_transactions where bill_id=b.id));
end $$;
revoke all on function service_checkout from public;
grant execute on function service_checkout to service_role;

create function service_move(r uuid,src text,dst text,merging boolean,expected uuid) returns uuid language plpgsql set search_path=public as $$
declare a restaurant_tables%rowtype; b restaurant_tables%rowtype; x orders%rowtype; y orders%rowtype;
begin
 perform 1 from restaurant_tables where restaurant_id=r and table_number in(src,dst) order by id for update;
 select * into a from restaurant_tables where restaurant_id=r and table_number=src and cleaning_order_id is null;
 select * into b from restaurant_tables where restaurant_id=r and table_number=dst and cleaning_order_id is null;
 if a.id is null or b.id is null or a.id=b.id then raise exception 'Check source and destination'; end if;
 select * into x from orders where table_id=a.id and restaurant_id=r and status='open' for update;
 select * into y from orders where table_id=b.id and restaurant_id=r and status='open' for update;
 if x.id is null or (expected is not null and x.id<>expected) or (not merging and y.id is not null) or exists(select from bills where order_id in(x.id,y.id)) or x.discount_amount>0 or y.discount_amount>0 then raise exception 'Cannot move these orders'; end if;
 update table_sessions set ended_at=now() where table_id=a.id and ended_at is null;
 if y.id is null then
   update orders set table_id=b.id,table_session_id=null where id=x.id;
   update restaurant_tables set status='pending' where id=b.id and status='empty';
 else
   update order_items set order_id=y.id where order_id=x.id;
   update orders set status='cancelled',closed_at=now() where id=x.id;
 end if;
 update restaurant_tables set status=case when status='empty' then 'empty' else 'payment_pending' end,cleaning_order_id=x.id where id=a.id;
 return coalesce(y.id,x.id);
end $$;
revoke all on function service_move from public;
grant execute on function service_move to service_role;

-- Preserve the cleaning requirement even if a legacy screen resets the table status.
create function service_cancelled() returns trigger language plpgsql set search_path=public as $$
begin
 update table_sessions set ended_at=now() where (order_id=new.id or id=new.table_session_id) and ended_at is null;
 update restaurant_tables set cleaning_order_id=new.id where id=new.table_id and restaurant_id=new.restaurant_id and table_number !~* '^(DEL|PU)-';
 return new;
end $$;
create trigger service_cancel after update of status on orders for each row
 when(old.status='open' and new.status='cancelled') execute function service_cancelled();

create function service_totals(r uuid, since_time timestamptz) returns table(tender text,net numeric)
language sql stable set search_path=public as $$
 select mode,sum(amount) from (
 select p.mode,case when p.type='payment' then p.amount else -p.amount end amount
 from payment_transactions p join bills b on p.bill_id=b.id join orders o on b.order_id=o.id
 where o.restaurant_id=r and p.created_at>=since_time
 union all
 select b.payment_mode,b.total from bills b join orders o on b.order_id=o.id
 where o.restaurant_id=r and b.paid_at>=since_time and b.payment_status='paid'
 and not exists(select from payment_transactions p where p.bill_id=b.id)
 ) ledger group by mode
$$;
revoke all on function service_totals from public;
grant execute on function service_totals to service_role;
create function service_quick(r uuid, tbl text, dish uuid, units integer, guest text, detail text)
returns uuid language plpgsql set search_path=public as $$
declare t restaurant_tables%rowtype; oid uuid; price_now numeric;
begin
 if units is null or units not between 1 and 30 then raise exception 'Check quantity'; end if;
 select * into t from restaurant_tables where restaurant_id=r and table_number=tbl and cleaning_order_id is null for update;
 if not found then raise exception 'Check table and cleaning status'; end if;
 select price into price_now from menu_items where id=dish and restaurant_id=r and is_available for share;
 if not found then raise exception 'Dish unavailable'; end if;
 select id into oid from orders where table_id=t.id and restaurant_id=r and status='open' for update;
 if not found then
   insert into orders(restaurant_id,table_id) values(r,t.id) returning id into oid;
 end if;
 insert into order_items(order_id,menu_item_id,customer_name,qty,unit_price,notes,item_status)
 values(oid,dish,left(guest,50),units,price_now,left(detail,200),'preparing');
 update restaurant_tables set status='pending' where id=t.id and status='empty';
 return oid;
end $$;
revoke all on function service_quick from public;
grant execute on function service_quick to service_role;
commit;
