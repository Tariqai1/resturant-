begin;
set local lock_timeout='3s';
alter table public.staff_users
  add column if not exists can_edit_orders boolean,
  add column if not exists can_delete_orders boolean;
create table if not exists public.platform_admin_events (
 id uuid primary key default gen_random_uuid(),
 created_at timestamptz not null default now(),
 event jsonb not null
);
alter table public.platform_admin_events enable row level security;
revoke all on public.platform_admin_events from anon, authenticated, public;
grant select,insert on public.platform_admin_events to service_role;
create index if not exists platform_admin_events_created on public.platform_admin_events(created_at desc);
notify pgrst,'reload schema';
commit;
