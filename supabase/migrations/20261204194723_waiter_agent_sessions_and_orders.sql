alter table public.table_sessions
	add column if not exists expires_at timestamptz not null default (now() + interval '12 hours'),
	add column if not exists waiter_cart jsonb not null default '{}'::jsonb;

create unique index if not exists table_sessions_session_token_uidx
	on public.table_sessions (session_token);

create index if not exists table_sessions_active_table_idx
	on public.table_sessions (table_id, expires_at)
	where ended_at is null;

create table public.waiter_order_submissions (
	id uuid primary key default gen_random_uuid(),
	table_session_id uuid not null references public.table_sessions(id) on delete cascade,
	idempotency_key text not null check (length(idempotency_key) between 8 and 128),
	order_id uuid not null references public.orders(id) on delete cascade,
	created_at timestamptz not null default now(),
	unique (table_session_id, idempotency_key)
);

create table public.waiter_service_requests (
	id uuid primary key default gen_random_uuid(),
	table_session_id uuid references public.table_sessions(id) on delete set null,
	table_id uuid not null references public.restaurant_tables(id) on delete cascade,
	restaurant_id uuid not null references public.restaurants(id) on delete cascade,
	type text not null check (type in ('waiter','water','bill','clean','cutlery','condiments','chair','ac','custom')),
	custom_note text,
	status text not null default 'active' check (status in ('active','acknowledged','resolved')),
	created_at timestamptz not null default now(),
	acknowledged_at timestamptz,
	resolved_at timestamptz
);

create index if not exists waiter_service_requests_active_idx
	 on public.waiter_service_requests (restaurant_id, status, created_at desc)
	 where status = 'active';

alter table public.waiter_order_submissions enable row level security;
revoke all on public.waiter_order_submissions from anon, authenticated;
grant all on public.waiter_order_submissions to service_role;

alter table public.waiter_service_requests enable row level security;
revoke all on public.waiter_service_requests from anon, authenticated;
grant all on public.waiter_service_requests to service_role;

alter table public.menu_items
	add column if not exists half_portion_enabled boolean not null default false,
	add column if not exists half_price numeric(10,2);

create or replace function public.submit_waiter_order(
	p_table_session_id uuid,
	p_idempotency_key text,
	p_customer_name text,
	p_items jsonb
)
returns table (order_id uuid, replayed boolean)
language plpgsql
set search_path = public, pg_temp
as $$
declare
	v_table_id uuid;
	v_restaurant_id uuid;
	v_order_id uuid;
begin
	if p_idempotency_key is null or length(p_idempotency_key) not between 8 and 128 then
		raise exception 'Invalid idempotency key' using errcode = '22023';
	end if;

	if p_items is null or jsonb_typeof(p_items) <> 'array'
		or jsonb_array_length(p_items) = 0 or jsonb_array_length(p_items) > 30 then
		raise exception 'Invalid order items' using errcode = '22023';
	end if;

	select s.table_id, t.restaurant_id
		into v_table_id, v_restaurant_id
		from public.table_sessions s
		join public.restaurant_tables t on t.id = s.table_id
		where s.id = p_table_session_id
			and s.ended_at is null
			and s.expires_at > now()
			and t.qr_token_revoked_at is null
			and (t.qr_token_expires_at is null or t.qr_token_expires_at > now())
		for update of s, t;

	if not found then
		raise exception 'Table session is invalid or expired' using errcode = '28000';
	end if;

	select submission.order_id into v_order_id
	from public.waiter_order_submissions submission
	where submission.table_session_id = p_table_session_id
		and submission.idempotency_key = p_idempotency_key;

	if found then
		return query select v_order_id, true;
		return;
	end if;

	if exists (
		select 1
		from jsonb_to_recordset(p_items) item(menu_item_id uuid, qty integer, portion text, notes text)
		left join public.menu_items menu
			on menu.id = item.menu_item_id
			and menu.restaurant_id = v_restaurant_id
		where menu.id is null
			or menu.is_available is not true
			or item.qty not between 1 and 30
			or item.portion not in ('full','half')
			or (item.portion = 'half' and menu.half_portion_enabled is not true)
	) then
		raise exception 'One or more order items are invalid or unavailable' using errcode = '22023';
	end if;

	select existing_order.id into v_order_id
	from public.orders existing_order
	where existing_order.table_id = v_table_id
		and existing_order.status = 'open'
	for update;

	if v_order_id is null then
		insert into public.orders (restaurant_id, table_id, status, table_session_id)
		values (v_restaurant_id, v_table_id, 'open', p_table_session_id)
		returning id into v_order_id;
	end if;

	insert into public.order_items (
		order_id, menu_item_id, customer_name, qty, unit_price, notes, item_status
	)
	select
		v_order_id,
		item.menu_item_id,
		nullif(left(trim(coalesce(p_customer_name, '')), 50), ''),
		item.qty,
		case
			when item.portion = 'half' then coalesce(menu.half_price, round(menu.price * 0.60, 2))
			else menu.price
		end,
		nullif(left(trim(coalesce(item.notes, '')), 200), ''),
		'pending'
	from jsonb_to_recordset(p_items) item(menu_item_id uuid, qty integer, portion text, notes text)
	join public.menu_items menu
		on menu.id = item.menu_item_id
		and menu.restaurant_id = v_restaurant_id;

	insert into public.waiter_order_submissions (table_session_id, idempotency_key, order_id)
	values (p_table_session_id, p_idempotency_key, v_order_id);

	update public.table_sessions
	set order_id = coalesce(order_id, v_order_id)
	where id = p_table_session_id;

	return query select v_order_id, false;
end;
$$;

revoke execute on function public.submit_waiter_order(uuid, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.submit_waiter_order(uuid, text, text, jsonb) to service_role;
