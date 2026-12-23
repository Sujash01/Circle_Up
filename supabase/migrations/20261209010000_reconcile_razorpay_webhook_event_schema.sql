do $migration$
declare
  v_table regclass := to_regclass('public.razorpay_webhook_events');
  v_event_id_attnum smallint;
  v_status_attnum smallint;
  v_pk_name text;
  v_pk_columns text[];
  v_status_check_name text;
  v_status_check_definition text;
  v_status_check_count integer;
  v_bad_status_count bigint;
  v_bad_event_id_count bigint;
  v_duplicate_event_ids bigint;
  v_expected record;
begin
  if v_table is null then
    raise exception 'RZP_WEBHOOK_SCHEMA_PREFLIGHT: public.razorpay_webhook_events is missing';
  end if;

  execute 'lock table public.razorpay_webhook_events in access exclusive mode';

  for v_expected in
    select * from (values
      ('event_id', 'text'::regtype, true),
      ('event_type', 'text'::regtype, true),
      ('order_number', 'text'::regtype, false),
      ('payment_id', 'text'::regtype, false),
      ('status', 'text'::regtype, true),
      ('payload', 'jsonb'::regtype, false),
      ('error_message', 'text'::regtype, false),
      ('lease_expires_at', 'timestamptz'::regtype, false),
      ('created_at', 'timestamptz'::regtype, true),
      ('processed_at', 'timestamptz'::regtype, false)
    ) as expected(column_name, data_type, required)
  loop
    if not exists (
      select 1
      from pg_attribute
      where attrelid = v_table
        and attname = v_expected.column_name
        and not attisdropped
        and atttypid = v_expected.data_type
        and attnotnull = v_expected.required
    ) then
      raise exception 'RZP_WEBHOOK_SCHEMA_PREFLIGHT: column % has an unexpected type or nullability', v_expected.column_name;
    end if;
  end loop;

  select attnum into v_event_id_attnum
  from pg_attribute
  where attrelid = v_table and attname = 'event_id' and not attisdropped
    and atttypid = 'text'::regtype and attnotnull;
  if v_event_id_attnum is null then
    raise exception 'RZP_WEBHOOK_SCHEMA_PREFLIGHT: event_id must be NOT NULL text';
  end if;

  select attnum into v_status_attnum
  from pg_attribute
  where attrelid = v_table and attname = 'status' and not attisdropped
    and atttypid = 'text'::regtype and attnotnull;
  if v_status_attnum is null then
    raise exception 'RZP_WEBHOOK_SCHEMA_PREFLIGHT: status must be NOT NULL text';
  end if;

  if exists (
    select 1 from pg_attribute
    where attrelid = v_table and attname in ('id', 'razorpay_refund_id', 'fencing_token')
      and not attisdropped
  ) then
    raise exception 'RZP_WEBHOOK_SCHEMA_PREFLIGHT: one or more target columns already exist; review schema before applying';
  end if;

  select c.conname, array_agg(a.attname::text order by k.ordinality)
  into v_pk_name, v_pk_columns
  from pg_constraint c
  cross join lateral unnest(c.conkey) with ordinality as k(attnum, ordinality)
  join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.attnum
  where c.conrelid = v_table and c.contype = 'p'
  group by c.conname;
  if v_pk_name is null or v_pk_columns is distinct from array['event_id']::text[] then
    raise exception 'RZP_WEBHOOK_SCHEMA_PREFLIGHT: expected event_id primary key; found %', v_pk_columns;
  end if;

  if exists (
    select 1
    from pg_constraint c
    cross join lateral unnest(c.confkey) as fk(attnum)
    where c.contype = 'f' and c.confrelid = v_table and fk.attnum = v_event_id_attnum
  ) then
    raise exception 'RZP_WEBHOOK_SCHEMA_PREFLIGHT: another table references the current event_id primary key';
  end if;

  select count(*) into v_bad_event_id_count
  from public.razorpay_webhook_events
  where event_id is null;
  select count(*) into v_duplicate_event_ids
  from (
    select event_id from public.razorpay_webhook_events
    group by event_id having count(*) > 1
  ) duplicates;
  if v_bad_event_id_count > 0 or v_duplicate_event_ids > 0 then
    raise exception 'RZP_WEBHOOK_SCHEMA_PREFLIGHT: event_id contains null or duplicate values';
  end if;

  select count(*) into v_bad_status_count
  from public.razorpay_webhook_events
  where status is null
    or status not in ('PROCESSING', 'PROCESSED', 'FAILED');
  if v_bad_status_count > 0 then
    raise exception 'RZP_WEBHOOK_SCHEMA_PREFLIGHT: status contains an unrecognized value';
  end if;

  select count(*), min(conname::text)
  into v_status_check_count, v_status_check_name
  from pg_constraint
  where conrelid = v_table and contype = 'c'
    and conkey = array[v_status_attnum]::smallint[];
  if v_status_check_count <> 1
    or v_status_check_name <> 'razorpay_webhook_events_status_check' then
    raise exception 'RZP_WEBHOOK_SCHEMA_PREFLIGHT: expected the original single-column status check';
  end if;

  select pg_get_constraintdef(oid) into v_status_check_definition
  from pg_constraint
  where conrelid = v_table and conname = v_status_check_name;
  if lower(v_status_check_definition) not like '%processing%'
    or lower(v_status_check_definition) not like '%processed%'
    or lower(v_status_check_definition) not like '%failed%'
    or lower(v_status_check_definition) like '%unmatched_anomaly%' then
    raise exception 'RZP_WEBHOOK_SCHEMA_PREFLIGHT: status constraint differs from the reviewed legacy definition';
  end if;

  if to_regclass('public.uq_razorpay_webhook_events_id') is not null
    or to_regclass('public.uq_razorpay_webhook_events_event_id') is not null then
    raise exception 'RZP_WEBHOOK_SCHEMA_PREFLIGHT: a candidate index name is already in use';
  end if;

  execute 'alter table public.razorpay_webhook_events add column id uuid';
  execute 'alter table public.razorpay_webhook_events add column razorpay_refund_id text';
  execute 'alter table public.razorpay_webhook_events add column fencing_token text';

  update public.razorpay_webhook_events
  set id = pg_catalog.gen_random_uuid()
  where id is null;

  execute 'alter table public.razorpay_webhook_events alter column id set default pg_catalog.gen_random_uuid()';
  execute 'alter table public.razorpay_webhook_events alter column id set not null';
  execute 'alter table public.razorpay_webhook_events alter column status set default ''PROCESSING''';

  execute 'create unique index uq_razorpay_webhook_events_id on public.razorpay_webhook_events (id)';
  execute 'create unique index uq_razorpay_webhook_events_event_id on public.razorpay_webhook_events (event_id)';

  execute 'alter table public.razorpay_webhook_events add constraint chk_razorpay_webhook_events_status_v2 check (status in (''PROCESSING'', ''PROCESSED'', ''FAILED'', ''UNMATCHED_ANOMALY'')) not valid';
  execute 'alter table public.razorpay_webhook_events validate constraint chk_razorpay_webhook_events_status_v2';
  execute 'alter table public.razorpay_webhook_events drop constraint razorpay_webhook_events_status_check';
  execute 'alter table public.razorpay_webhook_events rename constraint chk_razorpay_webhook_events_status_v2 to razorpay_webhook_events_status_check';

  execute format('alter table public.razorpay_webhook_events drop constraint %I', v_pk_name);
  execute 'alter table public.razorpay_webhook_events add constraint razorpay_webhook_events_pkey primary key using index uq_razorpay_webhook_events_id';
  execute 'alter table public.razorpay_webhook_events add constraint razorpay_webhook_events_event_id_key unique using index uq_razorpay_webhook_events_event_id';

  execute 'alter table public.razorpay_webhook_events enable row level security';
  execute 'revoke all on public.razorpay_webhook_events from public, anon, authenticated';
  execute 'grant all on public.razorpay_webhook_events to service_role';
end;
$migration$;
