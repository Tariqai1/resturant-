begin;
alter table public.order_items drop constraint order_items_item_status_check;
alter table public.order_items add constraint order_items_item_status_check check(item_status in ('pending','preparing','ready','served'));
create or replace function public.check_item_status_transition() returns trigger language plpgsql as $$
begin
 if old.item_status = new.item_status or (old.item_status,new.item_status) in
 (('pending','preparing'),('preparing','ready'),('ready','served')) then return new; end if;
 if old.item_status='preparing' and new.item_status='served' and exists (
 select 1 from public.orders o left join public.restaurant_tables t on t.id=o.table_id
 where o.id=new.order_id and (o.table_id is null or t.table_number like 'DEL-%' or t.table_number like 'PU-%')
 ) then return new; end if;
 raise exception 'Invalid item status transition: % -> %',old.item_status,new.item_status;
end $$;
commit;
