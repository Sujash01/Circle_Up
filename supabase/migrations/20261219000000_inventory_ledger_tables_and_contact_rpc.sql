-- =============================================================================
-- Migration: 20261219000000_inventory_ledger_tables_and_contact_rpc.sql
-- Backfills foundational ledger tables (`inventory_reservations`,
-- `inventory_movements`) required by downstream inventory/cancellation/coupon
-- migrations, and installs `submit_contact_inquiry` used by `inquiry.service`.
-- =============================================================================

begin;

create table if not exists public.inventory_reservations (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id),
  order_item_id uuid not null unique references public.order_items(id),
  product_id uuid not null references public.products(id),
  variant_key text,
  quantity integer not null check (quantity > 0),
  status text not null default 'HELD' check (status in ('HELD', 'CONSUMED', 'RELEASED')),
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  released_at timestamptz
);

create index if not exists idx_inventory_reservations_order
  on public.inventory_reservations (order_id);

create index if not exists idx_inventory_reservations_expiry
  on public.inventory_reservations (expires_at)
  where status = 'HELD';

create table if not exists public.inventory_movements (
  id uuid primary key default gen_random_uuid(),
  product_id uuid references public.products(id) on delete set null,
  product_id_snapshot uuid,
  order_id uuid references public.orders(id),
  reservation_id uuid references public.inventory_reservations(id),
  variant_key text,
  movement_type text not null check (movement_type in ('RESERVE', 'SALE', 'RELEASE', 'RETURN', 'ADJUSTMENT')),
  quantity_delta integer not null,
  stock_before integer not null check (stock_before >= 0),
  stock_after integer not null check (stock_after >= 0),
  idempotency_key text not null unique,
  reason text not null,
  actor_id text,
  created_at timestamptz not null default now(),
  check (stock_after = stock_before + quantity_delta)
);

create index if not exists idx_inventory_movements_product
  on public.inventory_movements (product_id, created_at desc);

alter table public.inventory_reservations enable row level security;
alter table public.inventory_movements enable row level security;

revoke all on public.inventory_reservations, public.inventory_movements
  from public, anon, authenticated, service_role;
grant select on public.inventory_reservations, public.inventory_movements
  to service_role;

create or replace function public.submit_contact_inquiry(
  p_name text,
  p_email text,
  p_subject text,
  p_message text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.inquiries%rowtype;
  v_email text := lower(trim(p_email));
begin
  if auth.role() is distinct from 'service_role' then
    raise insufficient_privilege;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('contact:' || v_email, 0));

  select * into v_row
  from public.inquiries
  where lower(email) = v_email
    and subject = p_subject
    and message = p_message
    and created_at >= now() - interval '15 minutes'
  order by created_at desc
  limit 1;

  if not found then
    insert into public.inquiries (name, email, subject, message)
    values (p_name, v_email, p_subject, p_message)
    returning * into v_row;
  end if;

  return to_jsonb(v_row);
end;
$$;

revoke all on function public.submit_contact_inquiry(text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.submit_contact_inquiry(text, text, text, text)
  to service_role;

notify pgrst, 'reload schema';
commit;
