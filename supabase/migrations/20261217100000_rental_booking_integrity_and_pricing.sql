-- Align rental booking writes with storefront quotes and serialize retries.
-- This migration only replaces database functions; it does not backfill data.
begin;

do $$
begin
  if to_regclass('public.rental_catalog_items') is null
    or to_regclass('public.rental_bookings') is null
    or to_regclass('public.products') is null
    or to_regprocedure('public.submit_rental_booking(uuid,text,text,text,text,date,date,text)') is null
    or to_regprocedure('public.admin_update_rental_booking(uuid,text)') is null then
    raise exception 'Rental booking prerequisites are missing; review the migration chain before applying this migration.';
  end if;
end;
$$;

create or replace function public.submit_rental_booking(
  p_catalog_id uuid, p_name text, p_email text, p_phone text, p_size text,
  p_start date, p_end date, p_notes text default null::text
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_item public.rental_catalog_items%rowtype;
  v_product public.products%rowtype;
  v_booking public.rental_bookings%rowtype;
  v_catalog_id uuid;
  v_product_id uuid;
  v_name text;
  v_days integer;
  v_three bigint;
  v_seven bigint;
  v_fourteen bigint;
  v_deposit bigint;
  v_fee bigint;
  v_sizes text[];
begin
  if auth.role() is distinct from 'service_role' then raise insufficient_privilege; end if;
  if p_catalog_id is null or p_start is null or p_end is null
    or not isfinite(p_start) or not isfinite(p_end)
    or p_start < (now() at time zone 'Asia/Kolkata')::date
    or p_end < p_start then
    raise exception 'INVALID_RENTAL_BOOKING' using errcode = '22023';
  end if;
  if p_end > p_start + 13 or p_end < p_start + 2 then
    raise exception 'INVALID_RENTAL_BOOKING' using errcode = '22023';
  end if;
  v_days := p_end - p_start + 1;

  perform pg_advisory_xact_lock(hashtextextended('circleup:rental:' || p_catalog_id::text, 0));
  select * into v_item from public.rental_catalog_items where id = p_catalog_id for update;
  if found then
    if not v_item.is_available then raise exception 'RENTAL_UNAVAILABLE' using errcode = 'P0002'; end if;
    v_catalog_id := v_item.id;
    v_name := v_item.name;
    v_sizes := array[v_item.size];
    v_three := v_item.rental_price_3_days_paise;
    v_seven := v_item.rental_price_7_days_paise;
    v_fourteen := v_item.rental_price_14_days_paise;
    v_deposit := v_item.security_deposit_paise;
  else
    select * into v_product from public.products where id = p_catalog_id for update;
    if not found or v_product.stock <= 0 or to_jsonb(v_product)->>'deleted_at' is not null
      or v_product.status not in ('AVAILABLE','ACTIVE','PUBLISHED','RENT')
      or not coalesce(lower(v_product.category) = 'rentals'
        or exists (select from jsonb_array_elements_text(
          coalesce(nullif(to_jsonb(v_product)->'categories','null'),'[]')
        ) category where lower(category) = 'rentals')
        or v_product.status = 'RENT' or to_jsonb(v_product)->>'product_type' = 'Rental', false) then
      raise exception 'RENTAL_UNAVAILABLE' using errcode = 'P0002';
    end if;
    v_product_id := v_product.id;
    v_name := v_product.name;
    v_sizes := array_remove(array_remove(v_product.sizes,null),'');
    if coalesce(cardinality(v_sizes),0) = 0 then v_sizes := array['One Size']; end if;
    v_three := greatest(10000,v_product.price);
    v_seven := round(v_three::numeric * 1.8);
    v_fourteen := v_three * 3;
    v_deposit := greatest(50000,round(v_three::numeric / 2));
  end if;

  if not coalesce(p_size = any(v_sizes),false) then
    raise exception 'INVALID_RENTAL_BOOKING' using errcode = '22023';
  end if;
  if exists (
    select from public.rental_bookings b where (b.rental_catalog_id = p_catalog_id or b.product_id = p_catalog_id)
      and b.status in ('CONFIRMED','ACTIVE') and b.start_date <= p_end and b.end_date >= p_start
  ) then raise exception 'RENTAL_DATES_UNAVAILABLE' using errcode = '23P01'; end if;

  select * into v_booking from public.rental_bookings b
  where (b.rental_catalog_id = p_catalog_id or b.product_id = p_catalog_id)
    and b.start_date = p_start and b.end_date = p_end and b.size = p_size
    and b.customer_phone = p_phone and lower(b.customer_name) = lower(p_name)
    and b.status = 'REQUESTED' order by b.created_at desc,b.id limit 1;
  if not found then
    v_fee := case v_days when 3 then v_three when 7 then v_seven when 14 then v_fourteen
      else round(v_three::numeric / 3)::bigint * v_days end;
    insert into public.rental_bookings
      (rental_catalog_id,product_id,customer_name,customer_email,customer_phone,size,
       start_date,end_date,duration_days,rental_fee_paise,security_deposit_paise,total_paise,notes)
    values (v_catalog_id,v_product_id,p_name,coalesce(p_email,''),p_phone,p_size,
      p_start,p_end,v_days,v_fee,v_deposit,v_fee + v_deposit,p_notes)
    returning * into v_booking;
  end if;
  return to_jsonb(v_booking) || jsonb_build_object('product_name',v_name);
end;
$$;

create or replace function public.admin_update_rental_booking(p_id uuid, p_status text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_booking public.rental_bookings%rowtype;
  v_item_id uuid;
  v_name text;
begin
  if auth.role() is distinct from 'service_role' then raise insufficient_privilege; end if;
  select coalesce(rental_catalog_id,product_id) into v_item_id from public.rental_bookings where id = p_id;
  if not found then raise exception 'RENTAL_BOOKING_NOT_FOUND' using errcode = 'P0002'; end if;
  perform pg_advisory_xact_lock(hashtextextended('circleup:rental:' || v_item_id::text, 0));
  select * into v_booking from public.rental_bookings where id = p_id for update;
  if not found then raise exception 'RENTAL_BOOKING_NOT_FOUND' using errcode = 'P0002'; end if;

  if v_booking.rental_catalog_id is not null then
    select name into v_name from public.rental_catalog_items where id = v_booking.rental_catalog_id;
  else
    select name into v_name from public.products where id = v_booking.product_id;
  end if;
  if p_status is distinct from v_booking.status then
    if not coalesce((v_booking.status = 'REQUESTED' and p_status in ('CONFIRMED','CANCELLED'))
      or (v_booking.status = 'CONFIRMED' and p_status in ('ACTIVE','CANCELLED'))
      or (v_booking.status = 'ACTIVE' and p_status = 'RETURNED'), false) then
      raise exception 'INVALID_RENTAL_TRANSITION' using errcode = '22023';
    end if;
    if p_status in ('CONFIRMED','ACTIVE') and exists (
      select from public.rental_bookings b where b.id <> p_id and b.status in ('CONFIRMED','ACTIVE')
        and (b.rental_catalog_id = v_item_id or b.product_id = v_item_id)
        and b.start_date <= v_booking.end_date and b.end_date >= v_booking.start_date
    ) then raise exception 'RENTAL_DATES_UNAVAILABLE' using errcode = '23P01'; end if;
    update public.rental_bookings set status = p_status where id = p_id returning * into v_booking;
  end if;
  return to_jsonb(v_booking) || jsonb_build_object('product_name',v_name);
end;
$$;

revoke all on function public.submit_rental_booking(uuid,text,text,text,text,date,date,text),
  public.admin_update_rental_booking(uuid,text) from public, anon, authenticated;
grant execute on function public.submit_rental_booking(uuid,text,text,text,text,date,date,text),
  public.admin_update_rental_booking(uuid,text) to service_role;

notify pgrst, 'reload schema';
commit;
