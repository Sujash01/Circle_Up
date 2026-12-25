// Targeted 2-connection concurrency + association-blocking tests for owner_release_unbound_uncertain_order.sql.
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));
const pgBin = process.env.POSTGRES_BIN_DIR || 'C:\\Program Files\\PostgreSQL\\18\\bin';
const psqlBin = path.join(pgBin, process.platform === 'win32' ? 'psql.exe' : 'psql');
const pgEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^PG/i.test(k)));
const host = '127.0.0.1';
const instance = mkdtempSync(path.join(tmpdir(), 'circleup-unbound-conc-'));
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

function spawnPsql(statement) {
  return new Promise((resolve) => {
    const child = spawn(psqlBin, ['-X', '-qAt', '-h', host, '-p', String(port), '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1'], { env: pgEnv, windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('exit', (code) => resolve({ code, stdout: stdout.trim(), stderr: stderr.trim() }));
    child.stdin.end(statement);
  });
}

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
      discount_amount bigint default 0,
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
      id uuid primary key default gen_random_uuid(), order_id uuid not null, customer_id uuid not null,
      reason text not null, status text not null default 'REQUESTED', decided_by uuid, decided_at timestamptz, decision_reason text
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
    create function inventory_has_shipped(uuid) returns bool language sql as $$select false$$;
    create function razorpay_lock_orders(uuid[]) returns void language sql as $$select$$;
    create function razorpay_has_open_review(uuid, text default null) returns bool language sql as $$select false$$;
    create function razorpay_has_capture_exception(orders) returns bool language sql as $$select false$$;
    create function razorpay_active_hold_ids(uuid, text default null) returns uuid[] language sql as $$select array[]::uuid[]$$;
    create function razorpay_order_hold_revision(uuid) returns bigint language sql as $$select 1::bigint$$;
    create function inventory_release_order(p_order_id uuid, p_reason text, p_actor_id text) returns int language plpgsql as $$
    begin
      update public.products p set stock = p.stock + oi.quantity from public.order_items oi
        where oi.order_id = p_order_id and p.id = oi.product_id;
      return 1;
    end $$;
  `);

  sql(readFileSync(path.join(repo, 'supabase/patches/owner_release_unbound_uncertain_order.sql'), 'utf8'));

  // Seed 3 orders: ASSOC (has CLAIMED association with no payment), KEYA/KEYB (shared clearance key race), RACE (capture vs cancel race).
  sql(`
    with p as (insert into products(stock) values(0) returning id),
         o1 as (insert into orders(order_number) values('ORD-261224-ASSOC000000000000000000000000') returning id),
         o2 as (insert into orders(order_number) values('ORD-261224-KEYA0000000000000000000000000') returning id),
         o3 as (insert into orders(order_number) values('ORD-261224-KEYB0000000000000000000000000') returning id),
         o4 as (insert into orders(order_number) values('ORD-261224-RACE0000000000000000000000000') returning id),
         ins_i as (insert into order_items(order_id,product_id,quantity) select id,(select id from p),1 from (select id from o1 union all select id from o2 union all select id from o3 union all select id from o4) x)
    insert into razorpay_claimed_associations values((select id from o1),'live','CLAIMED');
  `);
  const ids = sql(`
    with c1 as (select (public.razorpay_record_empty_receipt_check('ORD-261224-ASSOC000000000000000000000000','live','20000000-0000-4000-8000-000000000001',right('ORD-261224-ASSOC000000000000000000000000',40),0,true))->>'receiptCheckId' as id),
         c2 as (select (public.razorpay_record_empty_receipt_check('ORD-261224-KEYA0000000000000000000000000','live','20000000-0000-4000-8000-000000000001',right('ORD-261224-KEYA0000000000000000000000000',40),0,true))->>'receiptCheckId' as id),
         c3 as (select (public.razorpay_record_empty_receipt_check('ORD-261224-KEYB0000000000000000000000000','live','20000000-0000-4000-8000-000000000001',right('ORD-261224-KEYB0000000000000000000000000',40),0,true))->>'receiptCheckId' as id),
         c4 as (select (public.razorpay_record_empty_receipt_check('ORD-261224-RACE0000000000000000000000000','live','20000000-0000-4000-8000-000000000001',right('ORD-261224-RACE0000000000000000000000000',40),0,true))->>'receiptCheckId' as id)
    select c1.id||','||c2.id||','||c3.id||','||c4.id from c1,c2,c3,c4;
  `);
  const [c1, c2, c3, c4] = ids.split(',');

  // TEST 1: Known provider order association (CLAIMED, zero payment) blocks unbound cancellation.
  const assocRes = await spawnPsql(`select public.razorpay_owner_cancel_unbound_uncertain_order(
    'ORD-261224-ASSOC000000000000000000000000','live','20000000-0000-4000-8000-000000000001',null,'k-assoc',
    'Should be blocked by CLAIMED association',
    jsonb_build_object('receiptCheckId','${c1}','dashboardVerifiedNoOrder',true),
    decode(repeat('11',32),'hex'));`);
  if (assocRes.code === 0 || !assocRes.stderr.includes('PAYMENT_ACTIVITY_REQUIRES_REVIEW')) {
    throw new Error('Expected CLAIMED association to block cancellation, got: ' + JSON.stringify(assocRes));
  }
  console.log('PASS 1: Known CLAIMED provider association blocks unbound cancellation');

  // TEST 2: Concurrent clearance-key reuse across TWO different orders using SEPARATE PostgreSQL connections.
  const [keyA, keyB] = await Promise.all([
    spawnPsql(`begin; select public.razorpay_owner_cancel_unbound_uncertain_order(
      'ORD-261224-KEYA0000000000000000000000000','live','20000000-0000-4000-8000-000000000001',null,'k-shared-race',
      'Shared clearance key test order A',
      jsonb_build_object('receiptCheckId','${c2}','dashboardVerifiedNoOrder',true),
      decode(repeat('22',32),'hex')); select pg_sleep(0.4); commit;`),
    spawnPsql(`begin; select public.razorpay_owner_cancel_unbound_uncertain_order(
      'ORD-261224-KEYB0000000000000000000000000','live','20000000-0000-4000-8000-000000000001',null,'k-shared-race',
      'Shared clearance key test order B',
      jsonb_build_object('receiptCheckId','${c3}','dashboardVerifiedNoOrder',true),
      decode(repeat('33',32),'hex')); select pg_sleep(0.4); commit;`),
  ]);
  const keyOk = [keyA, keyB].filter((r) => r.code === 0).length;
  const keyFail = [keyA, keyB].filter((r) => r.code !== 0 && r.stderr.includes('CLEARANCE_KEY_CONFLICT')).length;
  if (keyOk !== 1 || keyFail !== 1) {
    throw new Error('Expected exactly 1 success and 1 CLEARANCE_KEY_CONFLICT, got: ' + JSON.stringify({ keyA, keyB }));
  }
  console.log('PASS 2: Concurrent clearance-key reuse across different orders blocked (1 succeeded, 1 CLEARANCE_KEY_CONFLICT)');

  // TEST 3: Concurrent payment capture vs cancellation using TWO separate PostgreSQL connections.
  const captureChild = spawn(psqlBin, ['-X', '-qAt', '-h', host, '-p', String(port), '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1'], { env: pgEnv, windowsHide: true });
  const captureDone = once(captureChild, 'exit');
  const captureReady = once(captureChild.stdout, 'data');
  captureChild.stdin.end(`begin;
    select id from orders where order_number='ORD-261224-RACE0000000000000000000000000' for update;
    select 'LOCKED';
    insert into payment_records(order_id,status,is_unresolved)
      select id,'CAPTURED',false from orders where order_number='ORD-261224-RACE0000000000000000000000000';
    update orders set status='CONFIRMED',payment_status='PAID',amount_paid_paise=44000,razorpay_order_id='order_live_race',razorpay_payment_id='pay_live_race'
      where order_number='ORD-261224-RACE0000000000000000000000000';
    select pg_sleep(0.6);
    commit;`);
  await Promise.race([captureReady, captureDone.then(() => { throw new Error('Capture exited before lock signal'); })]);

  const cancelRace = await spawnPsql(`select public.razorpay_owner_cancel_unbound_uncertain_order(
    'ORD-261224-RACE0000000000000000000000000','live','20000000-0000-4000-8000-000000000001',null,'k-race-cap',
    'Should lose race against committing capture',
    jsonb_build_object('receiptCheckId','${c4}','dashboardVerifiedNoOrder',true),
    decode(repeat('44',32),'hex'));`);
  if ((await captureDone)[0] !== 0) throw new Error('Capture connection failed');
  if (cancelRace.code === 0 || !cancelRace.stderr.includes('not eligible')) {
    throw new Error('Expected cancellation to lose capture race, got: ' + JSON.stringify(cancelRace));
  }
  const finalStatus = sql("select status||':'||payment_status||':'||(select stock from products) from orders where order_number='ORD-261224-RACE0000000000000000000000000';");
  if (finalStatus !== 'CONFIRMED:PAID:1') {
    throw new Error('Unexpected post-race state: ' + finalStatus);
  }
  console.log('PASS 3: Concurrent capture vs cancellation serialized cleanly on separate connections (' + finalStatus + ')');
} finally {
  if (existsSync(path.join(data, 'postmaster.pid'))) run('pg_ctl', ['-D', data, '-w', 'stop', '-m', 'fast']);
  rmSync(instance, { recursive: true, force: true });
}
