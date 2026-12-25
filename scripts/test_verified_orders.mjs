// Isolated synthetic schema. Uses the repository cancellation, release and coupon functions.
// Provider, inventory movement and journal dependencies are fixtures. No hosted connections.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
// Run with PostgreSQL binaries on PATH or set POSTGRES_BIN_DIR.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));
const pgBin = process.env.POSTGRES_BIN_DIR || '';
const pgEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^PG/i.test(key)));
const localHost = '127.0.0.1';
let port;

function runPostgres(program, args, input) {
  const binary = program + (process.platform === 'win32' ? '.exe' : '');
  const stdio = program === 'pg_ctl' ? 'ignore' : ['pipe', 'pipe', 'pipe'];
  const result = execFileSync(pgBin ? path.join(pgBin, binary) : binary, args, {
    cwd: repo, env: pgEnv, input, encoding: 'utf8', stdio,
  });
  return result?.replace(/\r\n/g, '\n').trim();
}

function availableLocalPort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, localHost, () => {
      const { port: availablePort } = server.address();
      server.close((error) => error ? reject(error) : resolve(availablePort));
    });
  });
}

function runPsql(sql) {
  return runPostgres('psql', ['-X', '-h', localHost, '-p', String(port), '-U', 'postgres',
    '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-tA'], sql);
}

function runPsqlFile(filePath) {
  return runPostgres('psql', ['-X', '-h', localHost, '-p', String(port), '-U', 'postgres',
    '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-f', filePath]);
}

async function runRegressionTests() {

runPsql(`
create role service_role; create role anon; create role authenticated;
create schema auth; create function auth.role() returns text language sql as $$select 'service_role'::text$$;
create table orders(id uuid primary key default gen_random_uuid(), order_number text, status text default 'PENDING', payment_status text default 'PENDING', payment_method text default 'RAZORPAY', amount_paid_paise bigint default 0,total_amount bigint default 89000,razorpay_order_id text default 'order_demo',razorpay_payment_id text,razorpay_mode text default 'live',is_payment_unresolved boolean default false,is_reservation_held boolean default false,razorpay_review_reason text,created_at timestamptz default now());
create table payment_records(order_id uuid,payment_id text,gateway_order_id text,payment_method text,status text,currency text,amount_paise bigint,evidence_class text,is_unresolved boolean,evidence jsonb default '{}'::jsonb);
create table refunds(order_id uuid,amount_paise bigint,status text,settlement_evidence jsonb,razorpay_refund_id text);
create table fulfillments(id uuid default gen_random_uuid(),order_id uuid,carrier text,tracking_number text,shipped_at timestamptz,delivered_at timestamptz,status text);
create table products(status text,condition text,product_type text,stock int);
create table activity_audit_logs(actor_id text,actor_email text,actor_role text,table_name text,record_id text,action text,after_state jsonb,ip_address text,user_agent text);
create function razorpay_has_active_hold(uuid) returns bool language sql as $$select false$$;
create function razorpay_has_open_review(uuid) returns bool language sql as $$select false$$;
create function razorpay_has_capture_exception(orders) returns bool language sql as $$select false$$;
create function razorpay_order_has_blocking_association(uuid) returns bool language sql as $$select false$$;
create function razorpay_all_holds_cleared_for(uuid,text) returns bool language sql as $$select false$$;
create function inventory_fulfillment_payment_verified(uuid) returns bool language sql as $$select payment_status='PAID' from public.orders where id=$1$$;
alter table orders add customer_id uuid default '10000000-0000-4000-8000-000000000001',
  add updated_at timestamptz,add reservation_held_reason text,add notes text,add promo_code text,
  add discount_amount bigint,add utr_number text,add payment_proof_url text;
create table admin_users(id uuid primary key,email text,role text,is_active bool);
insert into admin_users values('20000000-0000-4000-8000-000000000001','owner@example.invalid','owner',true);
alter table activity_audit_logs add before_state jsonb;
alter table payment_records add id uuid default gen_random_uuid();
alter table refunds add id uuid default gen_random_uuid(),add idempotency_key text unique,add requested_at timestamptz,
  add is_unresolved bool default false,add razorpay_payment_id text,add settlement_reference text,
  add requested_by text,add reason text,add provider_status text,add updated_at timestamptz;
alter table products add id uuid default gen_random_uuid(),add variants jsonb;
insert into products(stock) values(0);
create table order_items(id uuid default gen_random_uuid(),order_id uuid,product_id uuid,quantity int);
create table order_cancellation_reconciliations(order_id uuid);
create table inventory_reservations(id uuid default gen_random_uuid(),order_id uuid,order_item_id uuid,product_id uuid,quantity int,variant_key text,status text,released_at timestamptz,updated_at timestamptz);
create table inventory_movements(order_id uuid,product_id uuid,reservation_id uuid,variant_key text,movement_type text,quantity_delta int);
create function inventory_variant_stock(jsonb) returns table(variant_key text) language sql as $$select null::text where false$$;
create function inventory_apply_order_movement(uuid,int,text,text,text,text) returns void language sql as $$
  update public.products set stock=stock+$2 where id=(select product_id from public.inventory_reservations where id=$1)
$$;
create table coupon_redemptions(id uuid default gen_random_uuid(),coupon_id uuid,order_id uuid,order_number text,coupon_code text,
  discount_paise bigint,order_total_paise bigint,customer_auth_id uuid,quota_consumed_at timestamptz,redemption_status text,
  restored_at timestamptz,restoration_reason text);
create table coupons(id uuid default gen_random_uuid(),usage_count int,updated_at timestamptz);
create function coupon_configuration_valid(coupons) returns bool language sql as $$select true$$;
create table coupon_redemption_reviews(order_id uuid unique,order_number text,coupon_code text,reason text);
create function inventory_has_shipped(uuid) returns bool language sql as $$select exists(select from public.fulfillments where order_id=$1)$$;
create function inventory_has_unsettled_payment(uuid,bool) returns bool language sql as $$select exists(select from public.payment_records where order_id=$1 and (is_unresolved or status='AUTHORIZED'))$$;
insert into orders(order_number) values('TEST'),('PENDING');
insert into orders(order_number,status) values('LEGACY','CONFIRMED');
`)

const migration = name => readFileSync(path.join(repo,'supabase/migrations',name+'.sql'),'utf8').replaceAll('\r','');
const section = (name, start, end) => {
  const source = migration(name);
  const from = source.indexOf(start);
  const to = source.indexOf(end,from+1);
  if(from<0 || to<0) throw Error('Missing fixture dependency: '+start);
  return source.slice(from,to);
};
runPsql(section('20261219020000_payment_refund_integrity','create or replace function public.admin_cancel_order(', 'create or replace function public.admin_get_order_financial_summary('));
runPsql(section('20261219030000_order_cancellation_reconciliation','create or replace function public.inventory_release_order(', 'revoke all on function public.inventory_release_order('));
runPsql(section('20261219040000_coupon_redemption_integrity','create or replace function public.coupon_order_has_unpaid_evidence(', 'create or replace function public.coupon_redemption_matches_order('));
runPsql(section('20261219040000_coupon_redemption_integrity','create or replace function public.coupon_redemption_matches_order(', 'revoke all on function public.coupon_redemption_matches_order('));
runPsql(section('20261219040000_coupon_redemption_integrity','create or replace function public.coupon_restore_after_cancellation()', 'execute function public.coupon_restore_after_cancellation();')+'execute function public.coupon_restore_after_cancellation();');
runPsql(section('20261224000000_standard_razorpay_checkout_contract','do $patch$\ndeclare\n  src text := pg_get_functiondef(\'public.admin_cancel_order', 'notify pgrst'));
runPsqlFile('supabase/patches/verified_orders_and_shipping.sql')
runPsqlFile('supabase/patches/verified_orders_and_shipping.sql')
runPsql(`
do $$begin
begin update orders set status='CONFIRMED' where order_number='TEST';raise exception 'unpaid confirmed'; exception when check_violation then null; end;
begin update orders set status='PACKED' where order_number='LEGACY';raise exception 'unpaid packed'; exception when check_violation then null; end;
insert into payment_records(order_id,payment_id,gateway_order_id,payment_method,status,currency,amount_paise,evidence_class,is_unresolved) select id,'pay_demo','order_demo','RAZORPAY','CAPTURED','INR',89001,'GATEWAY_VERIFIED',false from orders where order_number='TEST';
begin update orders set status='CONFIRMED',payment_status='PAID',amount_paid_paise=89000,razorpay_payment_id='pay_demo' where order_number='TEST';raise exception 'wrong amount'; exception when check_violation then null; end;
update payment_records set amount_paise=89000;
update orders set status='CONFIRMED',payment_status='PAID',amount_paid_paise=89000,razorpay_payment_id='pay_demo' where order_number='TEST';
if (admin_get_overview_metrics_before_inventory()->>'totalOrdersCount')::int <> 1 then raise exception 'sales count'; end if;
if (admin_get_financial_overview_metrics()->>'totalRevenuePaise')::int <> 89000 then raise exception 'revenue'; end if;
insert into fulfillments(order_id,status,carrier,tracking_number,shipped_at) select id,'SHIPPED','Test','A1',now() from orders where order_number='TEST';
update orders set status='SHIPPED' where order_number='TEST';
perform admin_save_order_fulfillment('TEST','A2','Mock Courier',null,'test','test','staff','127.0.0.1','test');
if (select count(*) from fulfillments)<>1 or (select tracking_number from fulfillments)<>'A2' then raise exception 'AWB edit';end if;

-- Finding 1 & Final Security Check:
-- Session GUC must NEVER enable test mode; only the owner-locked razorpay_mode_policy table can.
-- Application roles (including service_role) must be denied write access to razorpay_mode_policy.
insert into orders(order_number,razorpay_order_id,razorpay_payment_id,razorpay_mode,payment_status,amount_paid_paise)
  values('TESTMODE','order_tmode','pay_tmode','test','PENDING',0);
insert into payment_records(order_id,payment_id,gateway_order_id,payment_method,status,currency,amount_paise,evidence_class,is_unresolved,evidence)
  select id,'pay_tmode','order_tmode','RAZORPAY','CAPTURED','INR',89000,'GATEWAY_VERIFIED',false,'{"mode":"test"}'::jsonb from orders where order_number='TESTMODE';
perform set_config('circleup.allow_test_razorpay_mode','on',true);
begin
  update orders set status='CONFIRMED',payment_status='PAID',amount_paid_paise=89000 where order_number='TESTMODE';
  raise exception 'test mode confirmed via session GUC';
exception when check_violation then null; end;
perform set_config('circleup.allow_test_razorpay_mode','off',true);
begin
  set local role service_role;
  update public.razorpay_mode_policy set allow_test_mode=true;
  reset role;
  raise exception 'service_role mutated razorpay_mode_policy';
exception when insufficient_privilege then
  reset role;
end;
update public.razorpay_mode_policy set allow_test_mode=true where id;
update orders set status='CONFIRMED',payment_status='PAID',amount_paid_paise=89000 where order_number='TESTMODE';
update public.razorpay_mode_policy set allow_test_mode=false where id;
if (admin_get_overview_metrics_before_inventory()->>'totalOrdersCount')::int <> 1 then raise exception 'test mode leaked into prod metrics'; end if;

-- Historical reconciliation: LEGACY (status=CONFIRMED, payment_status=PENDING) remains reconcilable
-- with genuine live GATEWAY_VERIFIED evidence, while verified PAID orders stay immutable.
insert into payment_records(order_id,payment_id,gateway_order_id,payment_method,status,currency,amount_paise,evidence_class,is_unresolved,evidence)
  select id,'pay_legacy_rec','order_demo','RAZORPAY','CAPTURED','INR',89000,'GATEWAY_VERIFIED',false,'{"mode":"live"}'::jsonb from orders where order_number='LEGACY';
update orders set payment_status='PAID',amount_paid_paise=89000,razorpay_payment_id='pay_legacy_rec' where order_number='LEGACY';
-- Restore LEGACY to unverified so the readonly diagnostic check below still catches it as expected.
delete from payment_records where payment_id='pay_legacy_rec';
-- Reset via owner bypass isn't allowed once PAID (confirming immutability after reconciliation!).
begin update orders set razorpay_payment_id='pay_other' where order_number='LEGACY'; raise exception 'reconciled LEGACY mutated'; exception when check_violation then null; end;
alter table orders disable trigger guard_verified_order;
update orders set payment_status='PENDING',amount_paid_paise=0,razorpay_payment_id=null where order_number='LEGACY';
alter table orders enable trigger guard_verified_order;

-- Legitimate partial refund -> full refund transitions succeed on verified Razorpay orders.
insert into refunds(order_id,amount_paise,status,is_unresolved,razorpay_payment_id,razorpay_refund_id,settlement_reference,settlement_evidence)
  select id,30000,'PROCESSED',false,'pay_demo','rfnd_part1','rfnd_part1','{"paymentId":"pay_demo","refundId":"rfnd_part1"}'::jsonb from orders where order_number='TEST';
update orders set payment_status='PARTIALLY_REFUNDED' where order_number='TEST';
if (admin_get_financial_overview_metrics()->>'settledRefundPaise')::int <> 30000 then raise exception 'partial refund metric mismatch'; end if;
insert into refunds(order_id,amount_paise,status,is_unresolved,razorpay_payment_id,razorpay_refund_id,settlement_reference,settlement_evidence)
  select id,59000,'PROCESSED',false,'pay_demo','rfnd_part2','rfnd_part2','{"paymentId":"pay_demo","refundId":"rfnd_part2"}'::jsonb from orders where order_number='TEST';
update orders set payment_status='REFUNDED' where order_number='TEST';
if (admin_get_financial_overview_metrics()->>'settledRefundPaise')::int <> 89000 then raise exception 'full refund metric mismatch'; end if;
if (admin_get_financial_overview_metrics()->>'totalRevenuePaise')::int <> 0 then raise exception 'net revenue after full refund should be 0'; end if;
delete from refunds where order_id=(select id from orders where order_number='TEST');
alter table orders disable trigger guard_verified_order;
update orders set payment_status='PAID' where order_number='TEST';
alter table orders enable trigger guard_verified_order;

-- Finding 2: Immutable payment identity on verified Razorpay orders.
begin update orders set total_amount=100 where order_number='TEST'; raise exception 'total_amount mutated'; exception when check_violation then null; end;
begin update orders set amount_paid_paise=0 where order_number='TEST'; raise exception 'amount_paid_paise mutated'; exception when check_violation then null; end;
begin update orders set payment_method='CASH_ON_DELIVERY' where order_number='TEST'; raise exception 'payment_method mutated'; exception when check_violation then null; end;
begin update orders set razorpay_order_id='order_tamper' where order_number='TEST'; raise exception 'razorpay_order_id mutated'; exception when check_violation then null; end;
begin update orders set razorpay_payment_id='pay_tamper' where order_number='TEST'; raise exception 'razorpay_payment_id mutated'; exception when check_violation then null; end;
begin update orders set razorpay_mode='test' where order_number='TEST'; raise exception 'razorpay_mode mutated'; exception when check_violation then null; end;
begin update orders set payment_status='PENDING' where order_number='TEST'; raise exception 'payment_status rolled back'; exception when check_violation then null; end;

-- Finding 3: Unresolved / unreferenced refund must be excluded from financial metrics.
insert into refunds(order_id,amount_paise,status,is_unresolved,settlement_evidence,settlement_reference)
  select id,10000,'COMPLETED',true,'{"ok":true}'::jsonb,'ref_unresolved' from orders where order_number='TEST';
if (admin_get_financial_overview_metrics()->>'settledRefundPaise')::int <> 0 then raise exception 'unresolved refund counted as settled'; end if;
insert into refunds(order_id,amount_paise,status,is_unresolved,settlement_evidence,settlement_reference)
  select id,5000,'COMPLETED',false,null,null from orders where order_number='TEST';
if (admin_get_financial_overview_metrics()->>'settledRefundPaise')::int <> 0 then raise exception 'unevidenced refund counted as settled'; end if;
delete from refunds where order_id=(select id from orders where order_number='TEST');
delete from payment_records where payment_id='pay_tmode';
delete from orders where order_number='TESTMODE';
end$$;
`)

const report=runPsqlFile('supabase/diagnostics/unverified_confirmations_readonly.sql');
if(!report.includes('LEGACY')||report.includes('TEST'))throw Error(report);
runPsql(`set circleup.cancellation_test='on';
-- Disposable verification fixture only. Do not run on an application database.
do $$
begin
  if current_setting('circleup.cancellation_test',true) is distinct from 'on' then raise exception 'Requires disposable fixture'; end if;
end $$;
insert into orders(order_number,payment_method,razorpay_order_id,promo_code,discount_amount) values
  ('UNPAID','WHATSAPP_UPI',null,'TEST',1000),('RACE','RAZORPAY','order_race',null,0),('DECLINE','RAZORPAY','order_decline',null,0);
insert into order_items(order_id,product_id,quantity) select o.id,p.id,1 from orders o cross join products p;
insert into inventory_reservations(order_id,order_item_id,product_id,quantity,status)
  select order_id,id,product_id,quantity,'HELD' from order_items;
insert into inventory_movements select order_id,product_id,id,null,'RESERVE',-1 from inventory_reservations;
insert into coupons(usage_count) values(1);
insert into coupon_redemptions(coupon_id,order_id,order_number,coupon_code,discount_paise,order_total_paise,customer_auth_id,quota_consumed_at,redemption_status)
  select c.id,o.id,o.order_number,'TEST',1000,o.total_amount,o.customer_id,now(),'ACTIVE' from orders o cross join coupons c where order_number='UNPAID';

do $$
declare
  customer uuid:='10000000-0000-4000-8000-000000000001';
  actor uuid:='20000000-0000-4000-8000-000000000001';
  req uuid;
  result jsonb;
begin
  begin
    perform customer_request_order_cancellation('UNPAID',gen_random_uuid(),'wrong customer');
    raise exception 'Cross-customer request';
  exception when no_data_found then null; end;
  begin
    perform customer_request_order_cancellation('TEST',customer,'already dispatched');
    raise exception 'Dispatched order accepted';
  exception when check_violation then null; end;
  if admin_cancel_order('TEST','return only',actor)->>'outcome' is distinct from 'RETURN_REVIEW' then raise exception 'Return protection'; end if;
  req:=(customer_request_order_cancellation('DECLINE',customer,'reason')->>'requestId')::uuid;
  begin
    perform admin_review_order_cancellation('DECLINE',req,'REJECT','forbidden',gen_random_uuid(),null);
    raise exception 'Invalid Owner';
  exception when insufficient_privilege then null; end;
  perform admin_review_order_cancellation('DECLINE',req,'REJECT','customer changed mind',actor,null);
  if (select status from order_cancellation_requests where id=req)<>'REJECTED' then raise exception 'Decision missing'; end if;
  -- Finding 7: A rejected request must NOT permanently block a subsequent legitimate request.
  if (order_cancellation_info((select o from orders o where o.order_number='DECLINE'))->>'eligible')::boolean is not true then
    raise exception 'Rejected request permanently blocked eligibility';
  end if;
  req:=(customer_request_order_cancellation('DECLINE',customer,'second legitimate reason')->>'requestId')::uuid;
  if (select count(*) from order_cancellation_requests where order_id=(select id from orders where order_number='DECLINE')) <> 2 then
    raise exception 'Rejected request history not preserved';
  end if;
  req:=(customer_request_order_cancellation('UNPAID',customer,'mistake')->>'requestId')::uuid;
  if (customer_request_order_cancellation('UNPAID',customer,'mistake')->>'requestId')::uuid is distinct from req then raise exception 'Duplicate request'; end if;
  result:=admin_review_order_cancellation('UNPAID',req,'APPROVE','owner reason',actor,null);
  if result->>'outcome' is distinct from 'CANCELLED' then raise exception 'Unpaid order not cancelled'; end if;
  perform admin_cancel_order('UNPAID','retry',actor);
  if (select stock from products)<>1 or (select usage_count from coupons)<>0 or exists(select from refunds) then raise exception 'Stock or coupon duplication'; end if;
  req:=(customer_request_order_cancellation('RACE',customer,'mistake')->>'requestId')::uuid;
  result:=admin_review_order_cancellation('RACE',req,'APPROVE','owner reason',actor,null);
  if result->>'outcome' is distinct from 'PAYMENT_REVIEW' or (select stock from products)<>1
    or (select status from order_cancellation_requests where id=req)<>'REQUESTED' then raise exception 'Payable order released'; end if;
  begin
    insert into fulfillments(order_id,status) select id,'SHIPPED' from orders where order_number='RACE';
    raise exception 'Shipment succeeded while cancellation pending' using errcode='23514';
  exception when raise_exception then if sqlerrm not like '%ORDER_CONFLICT%' then raise; end if; end;
end $$;
`);
// Hold the order lock in a second connection as capture completes.
const child = spawn(path.join(pgBin,process.platform==='win32'?'psql.exe':'psql'),
  ['-X','-qAt','-h',localHost,'-p',String(port),'-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1'],
  {env:pgEnv,windowsHide:true});
const finished = once(child,'exit');
const ready = once(child.stdout,'data');
child.stdin.end(`begin;
select id from orders where order_number='RACE' for update;
insert into payment_records(order_id,payment_id,gateway_order_id,payment_method,status,currency,amount_paise,evidence_class,is_unresolved)
  select id,'pay_race','order_race','RAZORPAY','CAPTURED','INR',89000,'GATEWAY_VERIFIED',false from orders where order_number='RACE';
update orders set status='CONFIRMED',payment_status='PAID',amount_paid_paise=89000,razorpay_payment_id='pay_race' where order_number='RACE';
select pg_sleep(0.6);
commit;`);
await Promise.race([ready,finished.then(()=>{throw Error('Capture exited early')})]);
runPsql(`select admin_review_order_cancellation('RACE',(select id from order_cancellation_requests where order_id=(select id from orders where order_number='RACE') and status='REQUESTED'),
 'APPROVE','owner approval','20000000-0000-4000-8000-000000000001',null)`);
if ((await finished)[0]!==0) throw Error('Capture failed');
runPsql(`do $$
declare actor uuid:='20000000-0000-4000-8000-000000000001';
  o orders%rowtype;
begin
  select * into strict o from orders where order_number='RACE';
  if o.status<>'CANCELLED' or o.payment_status<>'PAID' or o.razorpay_payment_id<>'pay_race'
      or (select stock from products)<>2 or (select count(*) from refunds)<>1
      or (select amount_paise from refunds)<>89000
      or order_cancellation_info(o)->>'refundStatus' is distinct from 'PENDING'
      or order_cancellation_info(o)->>'status' is distinct from 'APPROVED' then raise exception 'Invalid paid cancellation'; end if;
  perform admin_cancel_order('RACE','retry',actor);
  if (select stock from products)<>2 or (select count(*) from refunds)<>1 then raise exception 'Duplicate cancellation'; end if;
  update refunds set status='COMPLETED';
  update orders set payment_status='REFUNDED' where id=o.id returning * into o;
  if order_cancellation_info(o)->>'refundStatus'='SETTLED' then raise exception 'Missing settlement evidence'; end if;
  update refunds set settlement_reference='test-reference',settlement_evidence='{"verified":true}';
  if order_cancellation_info(o)->>'refundStatus' is distinct from 'SETTLED' then raise exception 'Settlement missing'; end if;
end $$;`);
runPsqlFile('supabase/diagnostics/order_cancellation_readonly.sql');
runPsqlFile('supabase/diagnostics/cancellation_requests_readonly.sql');
console.log('Verified order, shipment and cancellation fixture passed.');
}
const instance = mkdtempSync(path.join(tmpdir(), 'circleup-pg-'));
const data = path.join(instance, 'data');
const log = path.join(instance, 'postgres.log');
try {
  port = await availableLocalPort();
  runPostgres('initdb', ['-D', data, '-U', 'postgres', '--auth=trust', '--encoding=UTF8', '--no-locale']);
  runPostgres('pg_ctl', ['-D', data, '-l', log,
    '-o', `-h ${localHost} -p ${port}`, '-w', 'start']);
  const serverData = runPsql('SHOW data_directory;');
  if (path.resolve(serverData) !== path.resolve(data)) {
    throw new Error('PostgreSQL connection did not reach the disposable cluster');
  }
  await runRegressionTests();
} catch (error) {
  console.error(error.stderr || error);
  if (existsSync(log)) console.error(readFileSync(log, 'utf8').trim().split('\n').slice(-8).join('\n'));
  process.exitCode = 1;
} finally {
  if (existsSync(path.join(data, 'postmaster.pid'))) {
    runPostgres('pg_ctl', ['-D', data, '-w', 'stop', '-m', 'fast']);
  }
  rmSync(instance, { recursive: true, force: true });
}
