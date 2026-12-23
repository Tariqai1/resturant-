begin;
create table if not exists public.platform_announcement (
  id boolean primary key default true check(id),
  banner jsonb not null
);
alter table public.platform_announcement enable row level security;
revoke all on public.platform_announcement from public, anon, authenticated;
grant select,insert,update on public.platform_announcement to service_role;
insert into public.platform_announcement(id,banner)
select true,value->'broadcast' from public.platform_state_store
where key='global_platform_state' and jsonb_typeof(value->'broadcast')='object'
on conflict(id) do nothing;
notify pgrst,'reload schema';
commit;
