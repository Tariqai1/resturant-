begin;
create table public.restaurant_owner_settings (
 restaurant_id uuid references public.restaurants(id) on delete cascade,
 setting text not null,
 value jsonb not null,
 primary key(restaurant_id,setting)
);
alter table public.restaurant_owner_settings enable row level security;
revoke all on public.restaurant_owner_settings from public,anon,authenticated;
grant select,insert,update on public.restaurant_owner_settings to service_role;
create function public.patch_owner_setting(rid uuid, field_name text, patch jsonb)
returns jsonb language sql security invoker set search_path = '' as $$
 insert into public.restaurant_owner_settings as s(restaurant_id,setting,value)
 values(rid,field_name,patch)
 on conflict(restaurant_id,setting) do update set value = s.value || excluded.value
 returning value;
$$;
revoke all on function public.patch_owner_setting(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.patch_owner_setting(uuid,text,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
