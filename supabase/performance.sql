begin;
set local lock_timeout = '2s';
set local statement_timeout = '20s';
create index if not exists od_orders_service on public.orders(restaurant_id,status,opened_at desc);
create index if not exists od_orders_history on public.orders(restaurant_id,opened_at desc);
create index if not exists od_menu_name on public.menu_items(restaurant_id,name);

create or replace function public.od_refresh() returns trigger
language plpgsql security definer set search_path='' as $$
declare rid uuid;
begin
  if tg_table_name in ('order_items','bills') then
    select restaurant_id into rid from public.orders where id=coalesce(new.order_id,old.order_id);
  elsif tg_table_name='restaurants' then
    rid:=coalesce(new.id,old.id);
  else
    rid:=coalesce(new.restaurant_id,old.restaurant_id);
  end if;
  if rid is not null then
    perform realtime.send(jsonb_build_object('kind',tg_table_name),'refresh','orderdesk:'||rid::text,true);
  end if;
  return null;
exception when others then
  raise warning 'OrderDesk refresh failed %', SQLSTATE;
  return null;
end $$;
revoke all on function public.od_refresh() from public,anon,authenticated;
create or replace function public.od_staff_topic() returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.staff_users s
    where s.auth_user_id=auth.uid() and s.is_active
    and realtime.topic()='orderdesk:'||s.restaurant_id::text)
$$;
revoke all on function public.od_staff_topic() from public,anon;
grant execute on function public.od_staff_topic() to authenticated;
drop policy if exists od_staff_refresh on realtime.messages;
create policy od_staff_refresh on realtime.messages for select to authenticated
using (extension='broadcast' and (select public.od_staff_topic()));
do $$
declare t text;
begin
  foreach t in array array['orders','order_items','bills','restaurant_tables','restaurants','staff_users','menu_items','menu_categories'] loop
    execute format('drop trigger if exists od_refresh on public.%I',t);
    execute format('create trigger od_refresh after insert or update or delete on public.%I for each row execute function public.od_refresh()',t);
  end loop;
end $$;
commit;
