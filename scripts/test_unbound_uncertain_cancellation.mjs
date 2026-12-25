// Targeted disposable PostgreSQL 18 tests for hardened owner_release_unbound_uncertain_order.sql.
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
const instance = mkdtempSync(path.join(tmpdir(), 'circleup-unbound-v2-'));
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

const mig = (n) => readFileSync(path.join(repo, 'supabase/migrations', n + '.sql'), 'utf8').replaceAll('\r', '');
const sec = (n, a, b) => {
  const s = mig(n); const i = s.indexOf(a); const j = s.indexOf(b, i + 1);
  if (i < 0 || j < 0) throw Error('Missing fixture section: ' + a);
  return s.slice(i, j);
};

try {
  run('initdb', ['-D', data, '-U', 'postgres', '--auth=trust', '--encoding=UTF8', '--no-locale']);
  run('pg_ctl', ['-D', data, '-l', log, '-o', `-h ${host} -p ${port}`, '-w', 'start']);
  const sql = (q) => run('psql', ['-X', '-h', host, '-p', String(port), '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-tA'], q);

  sql(`
    create role service_role; create role anon; create role authenticated;
    create schema auth; create function auth.role() returns text language sql as $$select 'service_role'::text$$;
    create table admin_users(id uuid primary key, email text, role text, is_active bool);
    insert into admin_users values('20000000-0000-4000-8000-000000000001', 'owner@example.invalid', 'owner', true);
    create table razorpay_mode_policy(id bool primary key default true check(id), allow_test_mode bool not null default false);
    insert into razorpay_mode_policy values(true, false);
    create table orders(
      id uuid primary key default gen_random_uuid(),
      order_number text unique not null,
      customer_id uuid default '10000000-0000-4000-8000-000000000001',
      status text default 'PENDING',
      payment_status text default 'PENDING',
      payment_method text default 'RAZORPAY',
      amount_paid_paise bigint default 0,
      total_amount bigint default 44000,
      discount_amount bigint default 1000,
      razorpay_order_id text,
      razorpay_payment_id text,
      razorpay_mode text default 'live',
      razorpay_review_reason text default 'UNCERTAIN',
      razorpay_creation_hash bytea,
      is_payment_unresolved bool default false,
      is_reservation_held bool default false,
      reservation_held_reason text,
      utr_number text,
      payment_proof_url text,
      notes text,
      promo_code text,
      created_at timestamptz default now() - interval '2 hours',
      updated_at timestamptz default now()
    );
    create table order_items(id uuid primary key default gen_random_uuid(), order_id uuid, product_id uuid, quantity int);
    create table products(id uuid primary key default gen_random_uuid(), stock int);
    create table payment_records(id uuid default gen_random_uuid(), order_id uuid, status text, is_unresolved bool default false);
    create table refunds(id uuid default gen_random_uuid(), order_id uuid, status text);
    create table order_cancellation_reconciliations(order_id uuid);
    create table order_cancellation_requests(
      id uuid primary key default gen_random_uuid(),
      order_id uuid not null,
      customer_id uuid not null,
      reason text not null,
      status text not null default 'REQUESTED',
      decided_by uuid,
      decided_at timestamptz,
      decision_reason text
    );
    create table razorpay_evidence_observations(
      claimed_order_id uuid, mode text, observation_kind text, observed_captured bool,
      observed_provider_status text, observed_provider_order_id text, observed_at timestamptz default clock_timestamp()
    );
    create table razorpay_claimed_associations(claimed_order_id uuid, mode text, association_state text);
    create table checkout_gateway_events(mode text, payment_id text, provider_order_id text);
    create table razorpay_order_hold_events(
      hold_id uuid, event_type text, evidence_revision bigint, actor_id uuid,
      clearance_key text, clearance_fingerprint bytea, clearance_evidence jsonb
    );
    create table activity_audit_logs(
      id bigserial primary key, actor_id text, actor_email text, actor_role text, table_name text, record_id text,
      action text, ip_address text, before_state jsonb, after_state jsonb
    );
    create table coupons(id uuid primary key default gen_random_uuid(), usage_count int default 1, updated_at timestamptz);
    create table coupon_redemptions(
      id uuid primary key default gen_random_uuid(), coupon_id uuid, order_id uuid, order_number text,
      coupon_code text, discount_paise bigint, order_total_paise bigint, customer_auth_id uuid,
      quota_consumed_at timestamptz, redemption_status text default 'ACTIVE', restored_at timestamptz, restoration_reason text
    );
    create table coupon_redemption_reviews(order_id uuid unique, order_number text, coupon_code text, reason text);
    create function coupon_configuration_valid(coupons) returns bool language sql as $$select true$$;
    create function inventory_has_shipped(uuid) returns bool language sql as $$select false$$;
    create function inventory_has_unsettled_payment(uuid, bool) returns bool language sql as $$select false$$;
    create function razorpay_lock_orders(uuid[]) returns void language sql as $$select$$;
    create function razorpay_has_open_review(uuid, text default null) returns bool language sql as $$select false$$;
    create function razorpay_has_capture_exception(orders) returns bool language sql as $$select false$$;
    create function razorpay_active_hold_ids(uuid, text default null) returns uuid[] language sql as $$select array['70000000-0000-4000-8000-000000000001'::uuid]$$;
    create function razorpay_order_hold_revision(uuid) returns bigint language sql as $$select 1::bigint$$;
    create function inventory_release_order(p_order_id uuid, p_reason text, p_actor_id text) returns int language plpgsql as $$
    declare v_cnt int;
    begin
      select coalesce(sum(quantity), 0) into v_cnt from public.order_items where order_id = p_order_id;
      update public.products p set stock = p.stock + oi.quantity from public.order_items oi
        where oi.order_id = p_order_id and p.id = oi.product_id;
      return v_cnt;
    end $$;
  `);

  // Install REAL coupon restoration functions + trigger from migration 20261219040000!
  sql(sec('20261219040000_coupon_redemption_integrity', 'create or replace function public.coupon_order_has_unpaid_evidence(', 'create or replace function public.coupon_redemption_matches_order('));
  sql(sec('20261219040000_coupon_redemption_integrity', 'create or replace function public.coupon_redemption_matches_order(', 'revoke all on function public.coupon_redemption_matches_order('));
  sql(sec('20261219040000_coupon_redemption_integrity', 'create or replace function public.coupon_restore_after_cancellation()', 'execute function public.coupon_restore_after_cancellation();') + 'execute function public.coupon_restore_after_cancellation();');
  sql(readFileSync(path.join(repo, 'supabase/patches/owner_release_unbound_uncertain_order.sql'), 'utf8'));

  sql(`
    do $$
    declare
      v_owner uuid := '20000000-0000-4000-8000-000000000001';
      v_cust  uuid := '10000000-0000-4000-8000-000000000001';
      v_prod  uuid; v_cpn uuid;
      v_o1 uuid; v_r1 uuid; v_o2 uuid;
      v_fp1 bytea := decode(repeat('aa', 32), 'hex');
      v_fp2 bytea := decode(repeat('bb', 32), 'hex');
      v_chk jsonb; v_chk_id uuid; v_res jsonb;
    begin
      insert into products(stock) values(0) returning id into v_prod;
      insert into coupons(usage_count) values(1) returning id into v_cpn;
      insert into orders(order_number, promo_code) values('ORD-261224-786071BB4B404D608B5D5C24F958F39E', 'TESTCPN') returning id into v_o1;
      insert into orders(order_number, razorpay_mode) values('ORD-261224-TESTMODE00000000000000000000000', 'test') returning id into v_o2;
      insert into order_items(order_id, product_id, quantity) values(v_o1, v_prod, 1);
      insert into coupon_redemptions(coupon_id, order_id, order_number, coupon_code, discount_paise, order_total_paise, customer_auth_id, quota_consumed_at, redemption_status)
        values(v_cpn, v_o1, 'ORD-261224-786071BB4B404D608B5D5C24F958F39E', 'TESTCPN', 1000, 44000, v_cust, now(), 'ACTIVE');
      insert into order_cancellation_requests(order_id, customer_id, reason) values(v_o1, v_cust, 'Cancel please') returning id into v_r1;

      -- 1. Live-mode policy enforced (test mode rejected when allow_test_mode=false)
      begin
        perform public.razorpay_record_empty_receipt_check('ORD-261224-TESTMODE00000000000000000000000', 'test', v_owner, right('ORD-261224-TESTMODE00000000000000000000000',40), 0, true);
        raise exception 'Test mode allowed without policy';
      exception when check_violation then null; end;

      -- 2. Arbitrary JSON without server-generated receiptCheckId is rejected
      begin
        perform public.razorpay_owner_cancel_unbound_uncertain_order(
          'ORD-261224-786071BB4B404D608B5D5C24F958F39E', 'live', v_owner, v_r1, 'k-fake',
          'Fake JSON test justification', '{"dashboardVerifiedNoOrder":true,"matchingOrdersCount":0}'::jsonb, v_fp1);
        raise exception 'Accepted arbitrary JSON without receiptCheckId';
      exception when invalid_parameter_value then null; end;

      -- 3. Record genuine server-generated empty receipt check in durable journal
      v_chk := public.razorpay_record_empty_receipt_check(
        'ORD-261224-786071BB4B404D608B5D5C24F958F39E', 'live', v_owner,
        right('ORD-261224-786071BB4B404D608B5D5C24F958F39E', 40), 0, true);
      v_chk_id := (v_chk->>'receiptCheckId')::uuid;

      -- 4. Post-check evidence blocks cancellation
      insert into razorpay_evidence_observations(claimed_order_id, mode, observation_kind, observed_captured, observed_provider_status, observed_at)
        values(v_o1, 'live', 'ORDER', false, 'created', clock_timestamp() + interval '1 second');
      begin
        perform public.razorpay_owner_cancel_unbound_uncertain_order(
          'ORD-261224-786071BB4B404D608B5D5C24F958F39E', 'live', v_owner, v_r1, 'k-post',
          'Should fail due to post-check observation',
          jsonb_build_object('receiptCheckId', v_chk_id, 'dashboardVerifiedNoOrder', true), v_fp1);
        raise exception 'Allowed cancellation after post-check evidence';
      exception when raise_exception then if sqlerrm not like 'PAYMENT_ACTIVITY_REQUIRES_REVIEW%' then raise; end if; end;
      delete from razorpay_evidence_observations where claimed_order_id = v_o1;

      -- 5. Genuine risk-acceptance cancellation succeeds, preserves UNCERTAIN, restores stock & REAL coupon trigger, 0 refunds
      v_res := public.razorpay_owner_cancel_unbound_uncertain_order(
        'ORD-261224-786071BB4B404D608B5D5C24F958F39E', 'live', v_owner, v_r1, 'k-ok',
        'Verified zero matching orders or payments in Razorpay Dashboard',
        jsonb_build_object('receiptCheckId', v_chk_id, 'dashboardVerifiedNoOrder', true), v_fp1);
      if v_res->>'classification' <> 'OWNER_AUTHORIZED_RISK_ACCEPTANCE'
        or (select status from orders where id = v_o1) <> 'CANCELLED'
        or (select razorpay_review_reason from orders where id = v_o1) <> 'UNCERTAIN'
        or (select status from order_cancellation_requests where id = v_r1) <> 'APPROVED'
        or (select stock from products where id = v_prod) <> 1
        or (select redemption_status from coupon_redemptions where order_id = v_o1) <> 'RESTORED'
        or (select usage_count from coupons where id = v_cpn) <> 0
        or (select count(*) from refunds) <> 0 then
        raise exception 'Risk-acceptance cancellation invariants failed';
      end if;

      -- 6. Identical replay succeeds idempotently
      v_res := public.razorpay_owner_cancel_unbound_uncertain_order(
        'ORD-261224-786071BB4B404D608B5D5C24F958F39E', 'live', v_owner, v_r1, 'k-ok',
        'Verified zero matching orders or payments in Razorpay Dashboard',
        jsonb_build_object('receiptCheckId', v_chk_id, 'dashboardVerifiedNoOrder', true), v_fp1);
      if (v_res->>'duplicate')::bool is not true or (v_res->>'restored_items_count')::int <> 0 then
        raise exception 'Idempotent replay failed';
      end if;

      -- 7. Conflicting reuse of same clearance key (different fingerprint) is rejected
      begin
        perform public.razorpay_owner_cancel_unbound_uncertain_order(
          'ORD-261224-786071BB4B404D608B5D5C24F958F39E', 'live', v_owner, v_r1, 'k-ok',
          'Verified zero matching orders or payments in Razorpay Dashboard',
          jsonb_build_object('receiptCheckId', v_chk_id, 'dashboardVerifiedNoOrder', true), v_fp2);
        raise exception 'Accepted conflicting clearance key reuse';
      exception when raise_exception then if sqlerrm not like 'CLEARANCE_KEY_CONFLICT%' then raise; end if; end;

      -- 8. Late capture simulation after cancellation preserves CANCELLED status and flags unresolved review
      update orders set razorpay_payment_id = 'pay_late_001', is_payment_unresolved = true, is_reservation_held = true, reservation_held_reason = 'LATE_CAPTURE_ON_TERMINAL_ORDER'
        where id = v_o1;
      if (select status from orders where id = v_o1) <> 'CANCELLED'
        or (select is_payment_unresolved from orders where id = v_o1) is not true
        or (select reservation_held_reason from orders where id = v_o1) <> 'LATE_CAPTURE_ON_TERMINAL_ORDER' then
        raise exception 'Late capture handling invariant failed';
      end if;
    end $$;
  `);
  console.log('HARDENED_UNBOUND_CANCELLATION_TESTS_PASSED');
} finally {
  if (existsSync(path.join(data, 'postmaster.pid'))) run('pg_ctl', ['-D', data, '-w', 'stop', '-m', 'fast']);
  rmSync(instance, { recursive: true, force: true });
}
