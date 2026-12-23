-- Preserve reconciliation-aware release behavior while locking products before variant validation.
begin;

do $preflight$
begin
  if to_regclass('public.order_cancellation_reconciliations') is null
    or to_regclass('public.order_cancellation_reconciliation_items') is null
    or to_regclass('public.inventory_reservations') is null
    or to_regclass('public.inventory_movements') is null
    or to_regclass('public.order_items') is null
    or to_regclass('public.products') is null
    or to_regprocedure('public.inventory_release_order(uuid,text,text)') is null
    or to_regprocedure('public.inventory_cancellation_reconciliation_valid(uuid)') is null
    or to_regprocedure('public.inventory_variant_stock(jsonb)') is null
    or to_regprocedure('public.inventory_apply_order_movement(uuid,integer,text,text,text,text)') is null then
    raise exception 'Inventory release lock-order prerequisites are not installed.';
  end if;
end;
$preflight$;

create or replace function public.inventory_release_order(p_order_id uuid, p_reason text, p_actor_id text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_line public.inventory_reservations%rowtype;
  v_total integer := 0;
begin
  perform 1 from public.order_cancellation_reconciliations
  where order_id = p_order_id
  for update;

  if found then
    if not public.inventory_cancellation_reconciliation_valid(p_order_id) then return null; end if;
    -- NO_STOCK_CHANGE contributes zero released units.
    select coalesce(sum(restored_quantity),0)::integer into v_total
    from public.order_cancellation_reconciliation_items where order_id = p_order_id;
    return v_total;
  end if;

  if not exists (select from public.order_items where order_id = p_order_id)
    or exists (
      select from public.order_items i
      left join public.inventory_reservations r on r.order_item_id = i.id
      where i.order_id = p_order_id and (
        r.id is null or r.order_id <> i.order_id or r.product_id is distinct from i.product_id
        or r.quantity <> i.quantity or r.status <> 'HELD' or r.released_at is not null
        or not exists (
          select from public.inventory_movements m where m.reservation_id = r.id
            and m.order_id = r.order_id and m.product_id = r.product_id
            and m.variant_key is not distinct from r.variant_key
            and m.movement_type in ('RESERVE','SALE') and m.quantity_delta = -r.quantity
        )
        or exists (
          select from public.inventory_movements m where m.reservation_id = r.id
            and m.movement_type in ('RELEASE','RETURN')
        )
      )
    ) or exists (
      select from public.inventory_reservations r
      join public.order_items i on i.id = r.order_item_id
      where r.order_id = p_order_id and i.order_id <> p_order_id
    ) then
    return null;
  end if;

  perform 1 from public.products p
  where exists (select from public.inventory_reservations r where r.order_id = p_order_id and r.product_id = p.id)
  order by p.id for update;

  if exists (
    select from public.inventory_reservations r join public.products p on p.id = r.product_id
    where r.order_id = p_order_id
      and case when r.variant_key is null then coalesce(p.variants, '[]') <> '[]'
        else not exists (
          select from public.inventory_variant_stock(p.variants) v where v.variant_key = r.variant_key
        ) end
  ) then
    return null;
  end if;

  for v_line in
    select * from public.inventory_reservations where order_id = p_order_id order by product_id, id
  loop
    perform public.inventory_apply_order_movement(v_line.id, v_line.quantity, 'RELEASE',
      'release:' || v_line.id, p_reason, p_actor_id);
    update public.inventory_reservations
    set status = 'RELEASED', released_at = now(), updated_at = now()
    where id = v_line.id;
    v_total := v_total + v_line.quantity;
  end loop;

  return v_total;
end;
$$;
revoke all on function public.inventory_release_order(uuid,text,text)
  from public, anon, authenticated, service_role;

commit;
