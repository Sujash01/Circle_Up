// Verifies razorpay_owner_cancel_unbound_uncertain_order against the canonical
// razorpay_order_holds / razorpay_order_hold_events schema, constraints, identity event_seq,
// helper RPCs, and real coupon_restore_after_cancellation trigger.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));
const pgBin = process.env.POSTGRES_BIN_DIR || 'C:\\Program Files\\PostgreSQL\\18\\bin';
const pgEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^PG/i.test(k)));
const host = '127.0.0.1';
const instance = mkdtempSync(path.join(tmpdir(), 'circleup-unbound-canon-'));
const data = path.join(instance, 'data');
const log = path.join(instance, 'pg.log');

const run = (prog, args, input) => execFileSync(
  path.join(pgBin, prog + (process.platform === 'win32' ? '.exe' : '')),
  args,
  { cwd: repo, env: pgEnv, input, encoding: 'utf8', stdio: prog === 'pg_ctl' ? 'ignore' : ['pipe', 'pipe', 'pipe'] },
)?.replace(/\r\n/g, '\n').trim();

const port = await new Promise((res, rej) => {
  const s = createServer();
  s.once('error', rej);
  s.listen(0, host, () => { const p = s.address().port; s.close(() => res(p)); });
});

function sliceLines(relPath, startLine, endLine) {
  const lines = readFileSync(path.join(repo, relPath), 'utf8').replace(/\r\n/g, '\n').split('\n');
  return lines.slice(startLine - 1, endLine).join('\n');
}

try {
  run('initdb', ['-D', data, '-U', 'postgres', '--auth=trust', '--encoding=UTF8', '--no-locale']);
  run('pg_ctl', ['-D', data, '-l', log, '-o', `-h ${host} -p ${port}`, '-w', 'start']);
  const sql = (q) => run('psql', ['-X', '-h', host, '-p', String(port), '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-tA'], q);

  // Base prerequisite tables matching production schema columns required by canonical migrations.
  sql(`
    create role service_role; create role anon; create role authenticated;
    create schema auth; create function auth.role() returns text language sql as $$select 'service_role'::text$$;
    create table admin_users(id uuid primary key, email text not null, role text not null, is_active bool not null default true);
    insert into admin_users values('20000000-0000-4000-8000-000000000001', 'owner@example.invalid', 'owner', true);
    create table razorpay_mode_policy(id bool primary key default true check(id), allow_test_mode bool not null default false);
    insert into razorpay_mode_policy values(true, false);
    create table orders(
      id uuid primary key default gen_random_uuid(),
      order_number text unique not null,
      customer_id uuid not null,
      status text not null default 'PENDING',
      payment_status text not null default 'PENDING',
      payment_method text not null default 'RAZORPAY',
      amount_paid_paise bigint not null default 0,
      total_amount bigint not null default 44000,
      discount_amount bigint not null default 10000,
      razorpay_order_id text,
      razorpay_payment_id text,
      razorpay_mode text not null default 'live',
      razorpay_review_reason text default 'UNCERTAIN',
      razorpay_creation_hash bytea,
      is_payment_unresolved bool not null default false,
      is_reservation_held bool not null default false,
      reservation_held_reason text,
      utr_number text,
      payment_proof_url text,
      notes text,
      promo_code text,
      created_at timestamptz not null default now() - interval '2 hours',
      updated_at timestamptz not null default now()
    );
    create table order_items(id uuid primary key default gen_random_uuid(), order_id uuid not null references orders(id), product_id uuid not null, quantity int not null);
    create table products(id uuid primary key default gen_random_uuid(), stock int not null);
    create table payment_records(id uuid primary key default gen_random_uuid(), order_id uuid not null references orders(id), status text not null, is_unresolved bool not null default false);
    create table refunds(id uuid primary key default gen_random_uuid(), order_id uuid not null references orders(id), status text not null);
    create table order_cancellation_reconciliations(order_id uuid primary key references orders(id));
    create table order_cancellation_requests(
      id uuid primary key default gen_random_uuid(), order_id uuid not null references orders(id), customer_id uuid not null,
      reason text not null, status text not null default 'REQUESTED', decided_by uuid, decided_at timestamptz, decision_reason text
    );
    create table razorpay_evidence_observations(
      id uuid primary key default gen_random_uuid(),
      claimed_order_id uuid references orders(id), mode text not null, observation_kind text not null,
      observed_captured bool, observed_provider_status text, observed_provider_order_id text,
      observed_at timestamptz not null default clock_timestamp()
    );
    create table razorpay_review_cases(id uuid primary key default gen_random_uuid(), order_id uuid not null references orders(id), mode text not null, status text not null);
    create table razorpay_claimed_associations(claimed_order_id uuid references orders(id), mode text not null, association_state text not null);
    create table checkout_gateway_events(mode text not null, payment_id text, provider_order_id text);
    create table activity_audit_logs(
      id bigserial primary key, actor_id text, actor_email text, actor_role text, table_name text, record_id text,
      action text, ip_address text, before_state jsonb, after_state jsonb
    );
    create table coupons(
      id uuid primary key default gen_random_uuid(),
      code text unique not null,
      usage_count int not null default 0,
      updated_at timestamptz not null default now()
    );
    create table coupon_redemptions(
      id uuid primary key default gen_random_uuid(),
      coupon_id uuid not null references coupons(id),
      order_id uuid not null references orders(id),
      order_number text not null,
      coupon_code text not null,
      discount_paise bigint not null,
      order_total_paise bigint not null,
      customer_auth_id uuid,
      redemption_status text not null default 'ACTIVE',
      quota_consumed_at timestamptz,
      restored_at timestamptz,
      restoration_reason text
    );
    create table coupon_redemption_reviews(
      order_id uuid primary key references orders(id),
      order_number text not null,
      coupon_code text,
      reason text not null
    );
    create function inventory_has_shipped(uuid) returns bool language sql as $$select false$$;
    create function inventory_has_unsettled_payment(uuid, bool) returns bool language sql as $$select false$$;
    create function coupon_configuration_valid(public.coupons) returns bool language sql as $$select true$$;
    create function razorpay_lock_orders(uuid[]) returns void language sql as $$select$$;
    create function razorpay_has_open_review(uuid, text default null) returns bool language sql as $$select false$$;
    create function razorpay_has_capture_exception(orders) returns bool language sql as $$select false$$;
    create function inventory_release_order(p_order_id uuid, p_reason text, p_actor_id text) returns int language plpgsql as $$
    begin
      update public.products p set stock = p.stock + oi.quantity from public.order_items oi
        where oi.order_id = p_order_id and p.id = oi.product_id;
      return 1;
    end $$;
  `);

  // Apply the VERBATIM canonical razorpay_order_holds & razorpay_order_hold_events tables, constraints,
  // indexes, backfill, razorpay_record_order_hold, razorpay_order_hold_revision, razorpay_has_active_hold,
  // and razorpay_active_hold_ids from 20261225000000_razorpay_durable_evidence_journal.sql.
  sql(sliceLines('supabase/migrations/20261225000000_razorpay_durable_evidence_journal.sql', 839, 1012));

  // Apply the VERBATIM canonical coupon_order_has_unpaid_evidence, coupon_redemption_matches_order,
  // and coupon_restore_after_cancellation trigger from 20261219040000_coupon_redemption_integrity.sql.
  sql(sliceLines('supabase/migrations/20261219040000_coupon_redemption_integrity.sql', 309, 425));

  // Apply the consolidated patch AND verify the targeted RPC replacement patch applies cleanly on top.
  sql(readFileSync(path.join(repo, 'supabase/patches/owner_release_unbound_uncertain_order.sql'), 'utf8'));
  sql(readFileSync(path.join(repo, 'supabase/patches/fix_unbound_uncertain_hold_event_insert.sql'), 'utf8'));

  // Seed order matching ORD-261224-786071BB4B404D608B5D5C24F958F39E with:
  //   - active UNKNOWN_LEGACY hold (real OPENED event with identity event_seq)
  //   - open REQUESTED customer cancellation request
  //   - product stock = 0 (1 unit reserved)
  //   - ACTIVE coupon redemption with usage_count = 1
  const seed = sql(`
    with p as (insert into products(stock) values(0) returning id),
         c as (insert into coupons(code, usage_count) values('SAVE100', 1) returning id),
         o as (
           insert into orders(order_number, customer_id, status, payment_status, payment_method,
             amount_paid_paise, total_amount, discount_amount, razorpay_order_id, razorpay_payment_id,
             razorpay_mode, razorpay_review_reason, promo_code)
           values('ORD-261224-786071BB4B404D608B5D5C24F958F39E', '10000000-0000-4000-8000-000000000001',
             'PENDING', 'PENDING', 'RAZORPAY', 0, 44000, 10000, null, null, 'live', 'UNCERTAIN', 'SAVE100')
           returning id
         ),
         oi as (insert into order_items(order_id, product_id, quantity) select o.id, p.id, 1 from o, p),
         cr as (
           insert into coupon_redemptions(coupon_id, order_id, order_number, coupon_code,
             discount_paise, order_total_paise, customer_auth_id, redemption_status, quota_consumed_at)
           select c.id, o.id, 'ORD-261224-786071BB4B404D608B5D5C24F958F39E', 'SAVE100',
             10000, 44000, '10000000-0000-4000-8000-000000000001', 'ACTIVE', now() - interval '2 hours'
           from c, o
         ),
         req as (
           insert into order_cancellation_requests(order_id, customer_id, reason, status)
           select o.id, '10000000-0000-4000-8000-000000000001', 'Ordered by mistake', 'REQUESTED' from o
           returning id
         ),
         h as (
           select public.razorpay_record_order_hold(
             o.id, 'live', 'UNKNOWN_LEGACY', 'LEGACY_MARKER',
             'legacy-marker:live:UNCERTAIN', null, null, 'UNCERTAIN', 1
           ) as hold_id from o
         )
    select o.id||','||req.id||','||h.hold_id from o, req, h;
  `);
  const [orderId, requestId, holdId] = seed.split(',');

  // Sanity-check active hold exists before cancellation.
  const activeBefore = sql(`select cardinality(public.razorpay_active_hold_ids('${orderId}', null));`);
  if (activeBefore !== '1') throw new Error('Expected 1 active hold before cancellation, got: ' + activeBefore);

  // Record fresh empty receipt check and invoke razorpay_owner_cancel_unbound_uncertain_order.
  const checkId = sql(`
    select (public.razorpay_record_empty_receipt_check(
      'ORD-261224-786071BB4B404D608B5D5C24F958F39E', 'live',
      '20000000-0000-4000-8000-000000000001',
      right('ORD-261224-786071BB4B404D608B5D5C24F958F39E', 40), 0, true
    ))->>'receiptCheckId';
  `);

  const out = sql(`
    select public.razorpay_owner_cancel_unbound_uncertain_order(
      'ORD-261224-786071BB4B404D608B5D5C24F958F39E',
      'live',
      '20000000-0000-4000-8000-000000000001',
      '${requestId}',
      'k-canonical-001',
      'Verified in Razorpay Dashboard: no order or payment exists for receipt.',
      jsonb_build_object('receiptCheckId', '${checkId}', 'dashboardVerifiedNoOrder', true),
      decode(repeat('ab', 32), 'hex'),
      '127.0.0.1'
    )::text;
  `);

  const parsed = JSON.parse(out);
  if (parsed.outcome !== 'CANCELLED' || parsed.refund_required !== false || parsed.restored_items_count !== 1) {
    throw new Error('Unexpected RPC result: ' + out);
  }

  // Verify ALL post-conditions against canonical tables and triggers.
  const checks = sql(`
    select
      (select status||':'||payment_status||':'||coalesce(razorpay_review_reason,'NULL') from orders where id='${orderId}')
      || '|' || (select status from order_cancellation_requests where id='${requestId}')
      || '|' || cardinality(public.razorpay_active_hold_ids('${orderId}', null))
      || '|' || (select event_type||':'||source_operation||':'||(event_seq is not null)::text||':'||(evidence_revision >= 1)::text||':'||(length(btrim(reason)) > 10)::text||':'||(actor_id='20000000-0000-4000-8000-000000000001')::text||':'||(clearance_key='k-canonical-001')::text from razorpay_order_hold_events where hold_id='${holdId}' and event_type='CLEARED_FOR_RELEASE')
      || '|' || (select stock::text from products)
      || '|' || (select redemption_status||':'||restoration_reason from coupon_redemptions where order_id='${orderId}')
      || '|' || (select usage_count::text from coupons where code='SAVE100')
      || '|' || (select count(*)::text from refunds where order_id='${orderId}');
  `);
  const expected = 'CANCELLED:PENDING:UNCERTAIN|APPROVED|0|CLEARED_FOR_RELEASE:OWNER_CANCEL_UNBOUND_UNCERTAIN:true:true:true:true:true|1|RESTORED:UNPAID_CANCELLATION|0|0';
  if (checks !== expected) {
    throw new Error(`Canonical post-condition mismatch!\nExpected: ${expected}\nActual:   ${checks}`);
  }
  console.log('CANONICAL_SCHEMA_VERIFICATION_PASSED');
  console.log(checks);
} finally {
  if (existsSync(path.join(data, 'postmaster.pid'))) run('pg_ctl', ['-D', data, '-w', 'stop', '-m', 'fast']);
  rmSync(instance, { recursive: true, force: true });
}
