-- Targeted Drop Management patch. Review and apply separately from migration history.
-- Supabase service_role is the only API role allowed to access the drop tables and RPCs.
-- Enable pg_cron separately. If it is enabled after this patch, the patch owner
-- can register the job with SELECT public.register_drop_scheduler().
begin;

-- Fail before making changes if the live product columns differ from the
-- catalogue contract recorded in the production schema and inventory patch.
do $$
declare
  unexpected text;
begin
  select string_agg(format('%s must be %s (found %s)', expected.name, expected.type,
    coalesce(format_type(a.atttypid, a.atttypmod), 'missing')), '; ' order by expected.name)
  into unexpected
  from (values ('id', 'uuid'), ('category', 'text'), ('categories', 'text[]'),
    ('product_type', 'text'), ('status', 'text')) as expected(name, type)
  left join pg_catalog.pg_attribute a on a.attrelid = to_regclass('public.products')
    and a.attname = expected.name and a.attnum > 0 and not a.attisdropped
  where format_type(a.atttypid, a.atttypmod) is distinct from expected.type;
  if unexpected is not null then
    raise exception 'Drop Management product schema mismatch: %', unexpected;
  end if;
end;
$$;

alter table public.products add column drop_staged boolean not null default false;

create table public.drops (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 160),
  description text not null default '' check (length(description) <= 4000),
  cover_image text check (length(cover_image) <= 2048 and cover_image ~* '^https?://'),
  status text not null default 'DRAFT' check (status in ('DRAFT', 'SCHEDULED', 'ACTIVE', 'ARCHIVED')),
  version integer not null default 1,
  scheduled_at timestamptz,
  published_at timestamptz,
  archived_at timestamptz,
  schedule_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (status <> 'SCHEDULED' or scheduled_at is not null),
  check (status not in ('ACTIVE', 'ARCHIVED') or published_at is not null),
  check (status <> 'ARCHIVED' or archived_at is not null)
);
create unique index drops_single_active on public.drops (status) where status = 'ACTIVE';
create index drops_due on public.drops (scheduled_at, id) where status = 'SCHEDULED';

create table public.drop_products (
  drop_id uuid not null references public.drops(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete restrict,
  position integer not null check (position >= 0),
  staged boolean not null default false,
  primary key (drop_id, product_id),
  unique (drop_id, position)
);
create index drop_products_by_product on public.drop_products (product_id);

alter table public.drops enable row level security;
alter table public.drop_products enable row level security;
revoke all on public.drops, public.drop_products from public, anon, authenticated, service_role;
grant select on public.drops, public.drop_products to service_role;

create function public.drop_catalog_product_visible(p public.products)
returns boolean language sql stable set search_path = '' as $$
  select p.status in ('ACTIVE', 'AVAILABLE', 'PUBLISHED', 'EXCHANGE_BARTER', 'RENT', 'SOLD', 'SOLD_OUT', 'BOOKED')
    and not p.drop_staged and to_jsonb(p)->>'deleted_at' is null;
$$;

drop policy if exists "Public can view active products" on public.products;
create policy "Public can view active products" on public.products for select
  using (public.drop_catalog_product_visible(products));

create function public.drop_retail_product(p public.products)
returns boolean language sql immutable set search_path = '' as $$
  select lower(coalesce(p.product_type, '')) not in ('rental', 'rental-only')
    and upper(coalesce(p.status, '')) <> 'RENT'
    and to_jsonb(p)->>'deleted_at' is null
    and not exists (
      select 1 from unnest(array_append(coalesce(p.categories, '{}'::text[]), p.category)) as c(category)
      where lower(btrim(c.category)) in ('rent', 'rental', 'rentals', 'rental-only')
    );
$$;

create function public.drop_public_product(p public.products)
returns boolean language sql stable set search_path = '' as $$
  select public.drop_catalog_product_visible(p)
    and public.drop_retail_product(p);
$$;

create view public.storefront_public_products with (security_invoker = true) as
select p.* from public.products p where public.drop_catalog_product_visible(p);

create view public.storefront_active_drop_products with (security_invoker = true) as
select p.*, m.position as drop_position
from public.drops d
join public.drop_products m on m.drop_id = d.id
join public.products p on p.id = m.product_id
where d.status = 'ACTIVE' and public.drop_public_product(p);

create view public.storefront_curated_products with (security_invoker = true) as
select p.*
from public.products p
where public.drop_catalog_product_visible(p) and not exists (
  select 1 from public.drop_products m join public.drops d on d.id = m.drop_id
  where m.product_id = p.id and d.status = 'ACTIVE' and public.drop_public_product(p)
);

revoke all on public.storefront_active_drop_products, public.storefront_curated_products,
  public.storefront_public_products from public, anon, authenticated;
grant select on public.storefront_active_drop_products, public.storefront_curated_products,
  public.storefront_public_products to service_role;

revoke all on function public.drop_catalog_product_visible(public.products) from public;
grant execute on function public.drop_catalog_product_visible(public.products) to anon, authenticated, service_role;

create function public.read_active_drop()
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('id', d.id, 'name', d.name, 'description', d.description, 'coverImage', d.cover_image,
    'products', coalesce((
      select jsonb_agg(to_jsonb(p) - 'drop_position' - 'drop_staged' order by p.drop_position)
      from public.storefront_active_drop_products p
    ), '[]'::jsonb))
  from public.drops d where d.status = 'ACTIVE';
$$;

-- Products created for a drop carry this protection before any membership is
-- saved. Existing drafts staged through membership get the same status guard.
create function public.guard_staged_drop_product()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if (new.drop_staged and new.status not in ('DRAFT', 'ARCHIVED', 'MISSING', 'NEED_ATTENTION'))
    or (tg_op = 'UPDATE' and old.drop_staged and not new.drop_staged and new.status <> 'DRAFT' and not exists (
      select 1 from public.drop_products m join public.drops d on d.id = m.drop_id
      where m.product_id = new.id and m.staged and d.status = 'ACTIVE'
    ))
    or (public.drop_catalog_product_visible(new) and exists (
      select 1 from public.drop_products m join public.drops d on d.id = m.drop_id
      where m.product_id = new.id and m.staged and d.status in ('DRAFT', 'SCHEDULED')
    )) then
    raise exception using errcode = 'P0001', message = 'DROP_PRODUCT_STAGED';
  end if;
  return new;
end;
$$;

create trigger guard_staged_drop_product
before insert or update of status, drop_staged on public.products
for each row
execute function public.guard_staged_drop_product();

create function public.release_drop_product(p_product_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  product_status text;
begin
  -- Serialize release with membership edits, draft deletion and publication.
  perform pg_advisory_xact_lock(63012, 1);
  select status into product_status from public.products where id = p_product_id for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'DROP_PRODUCT_NOT_FOUND';
  end if;
  if product_status is distinct from 'DRAFT' then
    raise exception using errcode = 'P0001', message = 'DROP_PRODUCT_RELEASE_REQUIRES_DRAFT';
  end if;
  if exists (
    select 1 from public.drop_products m join public.drops d on d.id = m.drop_id
    where m.product_id = p_product_id and m.staged and d.status in ('DRAFT', 'SCHEDULED')
  ) then
    raise exception using errcode = 'P0001', message = 'DROP_PRODUCT_IN_PENDING_DROP';
  end if;
  update public.products set drop_staged = false where id = p_product_id and drop_staged;
  return p_product_id;
end;
$$;
revoke all on function public.release_drop_product(uuid) from public, anon, authenticated, service_role;
grant execute on function public.release_drop_product(uuid) to service_role;

-- The invoker check keeps generic table writes from clearing staging on a draft.
-- The restricted release function runs as its owner and performs the locked checks above.
create function public.guard_draft_staging_release()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if current_user <> pg_get_userbyid((
    select proowner from pg_proc where oid = 'public.release_drop_product(uuid)'::regprocedure
  )) then
    raise exception using errcode = 'P0001', message = 'DROP_PRODUCT_STAGED';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_draft_staging_release() from public, anon, authenticated, service_role;

create trigger guard_draft_staging_release
before update of drop_staged on public.products
for each row when (old.drop_staged and not new.drop_staged and new.status = 'DRAFT')
execute function public.guard_draft_staging_release();

create function public.check_drop_products(p_id uuid)
returns void language plpgsql set search_path = '' as $$
begin
  -- Lock in a consistent order against concurrent edits and deletions.
  perform p.id from public.products p join public.drop_products m on m.product_id = p.id
    where m.drop_id = p_id order by p.id for update of p;
  if not exists (select 1 from public.drop_products where drop_id = p_id) then
    raise exception using errcode = 'P0001', message = 'DROP_EMPTY';
  end if;
  if exists (
    select 1 from public.drop_products m join public.products p on p.id = m.product_id
    where m.drop_id = p_id
      and not coalesce(
        case when m.staged then p.status = 'DRAFT' and public.drop_retail_product(p)
             else public.drop_public_product(p) end, false)
  ) then
    raise exception using errcode = 'P0001', message = 'DROP_PRODUCT_UNAVAILABLE';
  end if;
end;
$$;

create function public.publish_drop_locked(p_id uuid)
returns void language plpgsql set search_path = '' as $$
begin
  perform public.check_drop_products(p_id);
  update public.drops set status = 'ARCHIVED', archived_at = clock_timestamp(),
    updated_at = clock_timestamp(), version = version + 1 where status = 'ACTIVE';
  update public.drops set status = 'ACTIVE', published_at = clock_timestamp(),
    updated_at = clock_timestamp(), version = version + 1, schedule_error = null where id = p_id;
  update public.products p set status = 'PUBLISHED', drop_staged = false
    from public.drop_products m where m.drop_id = p_id and m.product_id = p.id and m.staged;
end;
$$;

create function public.change_drop(
  p_action text, p_id uuid, p_version integer, p_payload jsonb, p_expected_active uuid, p_scheduled_at timestamptz
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  current_drop public.drops;
  member_count integer;
begin
  perform pg_advisory_xact_lock(63012, 1);
  if p_action = 'create' then
    insert into public.drops (name, description, cover_image)
    values (p_payload->>'name', p_payload->>'description', p_payload->>'coverImage')
    returning id into p_id;
  else
    select * into current_drop from public.drops where id = p_id;
    if not found then
      raise exception using errcode = 'P0002', message = 'DROP_NOT_FOUND';
    end if;
    if current_drop.version is distinct from p_version then
      raise exception using errcode = 'P0001', message = 'DROP_CHANGED';
    end if;
    if current_drop.status not in ('DRAFT', 'SCHEDULED') then
      raise exception using errcode = 'P0001', message = 'DROP_IMMUTABLE';
    end if;
  end if;

  if p_action in ('create', 'update') then
    if current_drop.status = 'SCHEDULED' then
      raise exception using errcode = 'P0001', message = 'DROP_IMMUTABLE';
    end if;
    member_count := jsonb_array_length(p_payload->'members');
    if member_count > 100 then
      raise exception using errcode = 'P0001', message = 'DROP_TOO_MANY_PRODUCTS';
    end if;

    perform p.id from public.products p
      join jsonb_array_elements(p_payload->'members') m on p.id = (m->>'productId')::uuid
      order by p.id for update of p;
    if exists (
      select 1 from jsonb_array_elements(p_payload->'members') m
      left join public.products p on p.id = (m->>'productId')::uuid
      where not coalesce(
        case when (m->>'staged')::boolean then p.status = 'DRAFT' and public.drop_retail_product(p)
          and not exists (
            select 1 from public.drop_products existing join public.drops d on d.id = existing.drop_id
            where existing.product_id = p.id and existing.staged and existing.drop_id <> p_id
              and d.status in ('DRAFT', 'SCHEDULED')
          )
        else public.drop_public_product(p) end, false)
    ) then
      raise exception using errcode = 'P0001', message = 'DROP_PRODUCT_UNAVAILABLE';
    end if;

    if p_action = 'update' then
      update public.drops set name = p_payload->>'name', description = p_payload->>'description',
        cover_image = p_payload->>'coverImage', version = version + 1, updated_at = clock_timestamp(),
        schedule_error = null where id = p_id;
      delete from public.drop_products where drop_id = p_id;
    end if;
    insert into public.drop_products (drop_id, product_id, position, staged)
      select p_id, (m->>'productId')::uuid, ordinal - 1, (m->>'staged')::boolean
      from jsonb_array_elements(p_payload->'members') with ordinality as items(m, ordinal);
    -- Existing drafts explicitly staged in a drop also retain the staging marker
    -- if their membership is later removed.
    update public.products p set drop_staged = true
      from public.drop_products m
      where m.drop_id = p_id and m.staged and m.product_id = p.id and not p.drop_staged;
  elsif p_action = 'delete' and current_drop.status = 'DRAFT' then
    delete from public.drops where id = p_id;
  elsif p_action = 'schedule' then
    if not public.drop_scheduler_available() then
      raise exception using errcode = 'P0001', message = 'DROP_SCHEDULER_UNAVAILABLE';
    end if;
    if p_scheduled_at is null or p_scheduled_at <= clock_timestamp() then
      raise exception using errcode = 'P0001', message = 'DROP_SCHEDULE_IN_PAST';
    end if;
    perform public.check_drop_products(p_id);
    update public.drops set status = 'SCHEDULED', scheduled_at = p_scheduled_at, schedule_error = null,
      updated_at = clock_timestamp(), version = version + 1 where id = p_id;
  elsif p_action = 'unschedule' and current_drop.status = 'SCHEDULED' then
    update public.drops set status = 'DRAFT', scheduled_at = null, schedule_error = null,
      updated_at = clock_timestamp(), version = version + 1 where id = p_id;
  elsif p_action = 'publish' then
    if (select id from public.drops where status = 'ACTIVE') is distinct from p_expected_active then
      raise exception using errcode = 'P0001', message = 'DROP_ACTIVE_CHANGED';
    end if;
    perform public.publish_drop_locked(p_id);
  else
    raise exception using errcode = 'P0001', message = 'DROP_IMMUTABLE';
  end if;
  return p_id;
end;
$$;

create function public.publish_due_drops()
returns integer language plpgsql security definer set search_path = '' as $$
declare
  due_id uuid;
  failure text;
begin
  perform pg_advisory_xact_lock(63012, 1);
  for due_id in select id from public.drops where status = 'SCHEDULED' and scheduled_at <= clock_timestamp()
    order by scheduled_at, id
  loop
    begin
      perform public.publish_drop_locked(due_id);
      -- Give each successfully launched drop a public interval, including after downtime.
      return 1;
    exception when raise_exception then
      get stacked diagnostics failure = message_text;
      if failure not in ('DROP_PRODUCT_UNAVAILABLE', 'DROP_EMPTY') then
        raise;
      end if;
      update public.drops set status = 'DRAFT', schedule_error = failure,
        updated_at = clock_timestamp(), version = version + 1 where id = due_id;
    end;
  end loop;
  return 0;
end;
$$;

create function public.drop_scheduler_available()
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare
  enabled boolean;
begin
  if pg_is_in_recovery()
    or not exists (select 1 from pg_extension where extname = 'pg_cron')
    or not exists (select 1 from pg_stat_activity where backend_type = 'pg_cron launcher')
    or exists (select 1 from pg_settings where name = 'cron.launch_active_jobs' and setting = 'off')
  then return false; end if;
  execute 'select exists (select 1 from cron.job
    where jobname = $1 and active and database = current_database()
      and command = $2 and schedule = ''* * * * *''
      and has_function_privilege(username, ''public.publish_due_drops()'', ''EXECUTE''))'
    into enabled using 'circleup-publish-due-drops', 'select public.publish_due_drops()';
  return enabled;
exception when insufficient_privilege or undefined_table then
  return false;
end;
$$;

revoke all on function public.drop_retail_product(public.products), public.drop_public_product(public.products),
  public.read_active_drop(), public.guard_staged_drop_product(), public.check_drop_products(uuid),
  public.publish_drop_locked(uuid), public.change_drop(text, uuid, integer, jsonb, uuid, timestamptz),
  public.publish_due_drops(), public.drop_scheduler_available() from public, anon, authenticated, service_role;
grant execute on function public.drop_retail_product(public.products), public.drop_public_product(public.products),
  public.read_active_drop(), public.change_drop(text, uuid, integer, jsonb, uuid, timestamptz),
  public.drop_scheduler_available() to service_role;

-- The owner can register after the separately managed extension is enabled.
create function public.register_drop_scheduler()
returns bigint language plpgsql set search_path = '' as $$
declare
  job_id bigint;
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise exception using errcode = 'P0001', message = 'DROP_SCHEDULER_UNAVAILABLE';
  end if;
  execute 'select cron.schedule($1, $2, $3)' into job_id
    using 'circleup-publish-due-drops', '* * * * *', 'select public.publish_due_drops()';
  return job_id;
end;
$$;
revoke all on function public.register_drop_scheduler() from public, anon, authenticated, service_role;

do $$
begin
  perform public.register_drop_scheduler();
exception when others then
  raise notice 'Drop scheduling unavailable: %. Manual publication is available.', sqlerrm;
end;
$$;

notify pgrst, 'reload schema';
commit;
