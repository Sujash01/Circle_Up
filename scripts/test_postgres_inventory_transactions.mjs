/**
 * Run against a disposable local PostgreSQL cluster.
 * CIRCLEUP_TEST_PSQL can point to psql. CIRCLEUP_TEST_PGPORT defaults to 55439.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const psql = process.env.CIRCLEUP_TEST_PSQL || 'psql';
const port = process.env.CIRCLEUP_TEST_PGPORT || '55439';
const db = 'circleup_inventory_test_' + randomUUID().replaceAll('-', '');
const connection = ['-X', '-w', '-h', '127.0.0.1', '-p', port, '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-qAt'];
const owner = '10000000-0000-0000-0000-000000000001';
const historicalOrder = '10000000-0000-0000-0000-000000000002';
const historicalProduct = '10000000-0000-0000-0000-000000000003';
const unpurchasedProduct = '10000000-0000-0000-0000-000000000004';
const rentedProduct = '10000000-0000-0000-0000-000000000005';
const patch = 'supabase/patches/production_inventory_transaction_integrity.sql';
const quote = (value) => "'" + String(value).replaceAll("'", "''") + "'";
const serviceRole = "set request.jwt.claim.role = 'service_role'; set role service_role;";

async function command(database, ...args) {
  const res = await exec(psql, [...connection, '-d', database, ...args], { timeout: 25000 });
  return res.stdout.trim();
}

const sql = (statement) => command(db, '-c', statement);
const rpc = (statement) => sql(serviceRole + statement);
const json = async (statement) => JSON.parse(await rpc(statement));
const adminJson = async (statement) => JSON.parse(await sql(statement));
const line = (serialNumber, variantId, quantity = 1) => ({ serialNumber, variantId, quantity });
const shipping = { addressLine: '1 Test Street', city: 'Mumbai', state: 'Maharashtra', postalCode: '400001' };
const customer = { name: 'Test Customer', email: 'customer@example.test', phone: '9000000001' };

function checkoutSql(key, items, method = 'WHATSAPP_UPI', entrypoint = 'inventory_process_checkout') {
  return 'select public.' + entrypoint + '(' + [
    quote(key), quote(JSON.stringify(items)), 'null', quote(JSON.stringify(customer)),
    quote(JSON.stringify(shipping)), quote(JSON.stringify(items)), quote(method),
  ].join(', ') + ');';
}

const checkout = (key, items, method) => adminJson(checkoutSql(key, items, method));
const cancelSql = (ref) => 'select public.admin_cancel_order(' + quote(ref) + ", 'test cancellation', " + quote(owner) + '::uuid, null);';
const cancel = (ref) => json(cancelSql(ref));
const authorizeRelease = (ref) => json('select public.admin_authorize_reservation_release('
  + [quote(ref), quote(owner), "'verified unpaid reservation'"].join(', ') + ');');
const expireSql = 'select public.admin_release_expired_reservations(1);';
const expire = () => adminJson(expireSql);
const orderId = (order) => quote(order.id);
const stock = (serial) => sql(
  "select stock || ':' || coalesce((select string_agg(v->>'stock', ',' order by ord) from jsonb_array_elements(variants) with ordinality as a(v,ord)), '')"
  + ' from public.products where serial_number = ' + quote(serial) + ';',
);

async function seed(serial, counts) {
  const variants = counts.map((count, i) => ({ id: serial + '-' + i, size: 'Size ' + i, stock: count }));
  const total = counts.reduce((sum, count) => sum + count, 0);
  await sql('insert into public.products (serial_number, name, slug, price, stock, variants, category) values ('
    + [quote(serial), quote(serial), quote(serial.toLowerCase()), 150000, total, quote(JSON.stringify(variants)), "'clothing'"].join(', ') + ');');
}

async function expectError(promise, message) {
  await assert.rejects(promise, (error) => {
    assert.match(error.stderr ?? String(error), message);
    return true;
  });
}

async function expireOrder(order) {
  await sql("update public.inventory_reservations set expires_at = now() - interval '1 hour' where order_id = " + orderId(order) + ';');
}

async function runTests() {
  await seed('RACE', [1, 2]);
  const blockedItems = [line('RACE', 'RACE-0')];
  await expectError(rpc(checkoutSql('whatsapp-enquiry', blockedItems, 'WHATSAPP_UPI', 'process_storefront_checkout')), /PAYMENT_METHOD_UNAVAILABLE/);
  await expectError(rpc(checkoutSql('razorpay-disabled', blockedItems, 'RAZORPAY', 'process_storefront_checkout')), /PAYMENT_PROVIDER_UNAVAILABLE/);
  await expectError(rpc(checkoutSql('forbidden-private', blockedItems)), /permission denied/);
  await expectError(rpc(expireSql), /permission denied/);
  await expectError(rpc('select public.expire_stale_stock_reservations(1);'), /permission denied/);
  await expectError(rpc("select public.storefront_cancel_pending_order('ORD-HISTORICAL');"), /permission denied/);
  assert.equal(await sql('select count(*) from public.checkout_idempotency_keys'), '0');
  assert.equal(await sql('select count(*) from public.inventory_reservations'), '0');
  assert.equal(await sql('select count(*) from public.orders'), '1');
  assert.equal(await stock('RACE'), '3:1,2');
  const race = await Promise.allSettled([
    sql('begin;' + checkoutSql('race-a', [line('RACE', 'RACE-0')]) + 'select pg_sleep(0.35); commit;'),
    checkout('race-b', [line('RACE', 'RACE-0')]),
  ]);
  assert.equal(race.filter(({ status }) => status === 'fulfilled').length, 1);
  assert.match(race.find(({ status }) => status === 'rejected').reason.stderr, /OUT_OF_STOCK/);
  assert.equal(await stock('RACE'), '2:0,2');
  await expectError(checkout('wrong-variant', [line('RACE', 'wrong')]), /INVALID_VARIANT/);
  await expectError(checkout('missing-variant', [line('RACE')]), /INVALID_VARIANT/);
  await expectError(checkout('disabled-payment', [line('RACE', 'RACE-1')], 'RAZORPAY'), /PAYMENT_PROVIDER_UNAVAILABLE/);
  assert.equal(await sql("select count(*) from public.checkout_idempotency_keys where key_hash in ('wrong-variant','missing-variant','disabled-payment')"), '0');

  const sameItems = [line('RACE', 'RACE-1')];
  const [first, duplicate] = await Promise.all([
    sql('begin;' + checkoutSql('duplicate', sameItems) + 'select pg_sleep(0.35); commit;')
      .then((result) => JSON.parse(result.split(/\r?\n/, 1)[0])),
    checkout('duplicate', sameItems),
  ]);
  assert.equal(first.id, duplicate.id);
  assert.equal(await stock('RACE'), '1:0,1');
  await expectError(checkout('duplicate', [line('RACE', 'RACE-1', 2)]), /IDEMPOTENCY_KEY_REUSED/);
  assert.equal(await sql("select count(*) from public.inventory_movements where order_id = " + orderId(first) + " and movement_type = 'RESERVE'"), '1');

  const [cancelled, repeated] = await Promise.all([
    rpc('begin;' + cancelSql(first.id) + 'select pg_sleep(0.35); commit;')
      .then((result) => JSON.parse(result.split(/\r?\n/, 1)[0])),
    cancel(first.id),
  ]);
  assert.equal(cancelled.outcome, 'CANCELLED');
  assert.equal(repeated.outcome, 'CANCELLED');
  assert.equal(cancelled.restored_items_count + repeated.restored_items_count, 1);
  assert.equal(await stock('RACE'), '2:0,2');

  await seed('EXPIRE', [2]);
  const expiredOrder = await checkout('expire', [line('EXPIRE', 'EXPIRE-0')]);
  await expireOrder(expiredOrder);
  const [byOwner, byExpiry] = await Promise.all([cancel(expiredOrder.id), expire()]);
  assert.equal(byOwner.restored_items_count + byExpiry.restoredItemsCount, 1);
  assert.equal((await expire()).restoredItemsCount, 0);
  assert.equal(await stock('EXPIRE'), '2:2');
  assert.equal(await sql("select count(*) from public.inventory_movements where order_id = "
    + orderId(expiredOrder) + " and movement_type = 'RELEASE'"), '1');
  await expectError(sql("insert into public.fulfillments (order_id, shipped_at, status) values ("
    + orderId(expiredOrder) + ", now(), 'SHIPPED');"), /cancelled order cannot be shipped/);

  const cronOrder = await checkout('cron-only', [line('EXPIRE', 'EXPIRE-0')]);
  await expireOrder(cronOrder);
  assert.equal((await expire()).expiredOrdersCount, 1);
  assert.equal((await expire()).expiredOrdersCount, 0);

  const paid = await checkout('paid', [line('EXPIRE', 'EXPIRE-0')]);
  await expireOrder(paid);
  await sql("update public.orders set payment_status = 'PAID' where id = " + orderId(paid)
    + '; insert into public.payment_records (order_id, payment_id, payment_method, amount_paise, status) values ('
    + orderId(paid) + ", 'test-paid-1', 'WHATSAPP_UPI', 150000, 'CAPTURED');");
  assert.equal((await expire()).restoredItemsCount, 0);
  const paidCancellation = await cancel(paid.id);
  assert.equal(paidCancellation.refund_required, true);
  assert.equal(paidCancellation.order.payment_status, 'PAID');
  assert.equal(await sql('select status from public.payment_records where order_id = ' + orderId(paid)), 'CAPTURED');
  assert.equal(await sql("select after_state->>'refundStatus' from public.activity_audit_logs where record_id = "
    + orderId(paid) + " and table_name = 'Order'"), 'RECONCILIATION_REQUIRED');

  const unresolved = await checkout('unresolved', [line('EXPIRE', 'EXPIRE-0')]);
  await expireOrder(unresolved);
  await sql('insert into public.payment_records (order_id, payment_id, payment_method, amount_paise, status) values ('
    + orderId(unresolved) + ", 'test-unresolved-1', 'WHATSAPP_UPI', 150000, 'AUTHORIZED')");
  assert.equal((await expire()).expiredOrdersCount, 0);
  assert.equal((await cancel(unresolved.id)).outcome, 'PAYMENT_REVIEW');
  await expectError(authorizeRelease(unresolved.id), /PAYMENT_STATE_NOT_TERMINAL/);
  await sql("update public.payment_records set status = 'FAILED' where order_id = " + orderId(unresolved)
    + '; update public.orders set is_reservation_held = true where id = ' + orderId(unresolved));
  assert.equal((await expire()).expiredOrdersCount, 0);
  assert.equal((await authorizeRelease(unresolved.id)).restoredItemsCount, 1);
  assert.equal((await authorizeRelease(unresolved.id)).status, 'ALREADY_CANCELLED');

  const shipped = await checkout('shipped', [line('EXPIRE', 'EXPIRE-0')]);
  const normalStatus = (status) => json('select public.admin_update_order_status(' + orderId(shipped)
    + ', ' + quote(status) + ', ' + quote(owner) + ", 'owner@example.test', 'owner');");
  assert.equal((await normalStatus('CONFIRMED')).order.status, 'CONFIRMED');
  await expectError(rpc("select public.admin_update_order_status(" + orderId(shipped)
    + ", 'CANCELLED', " + quote(owner) + ", 'owner@example.test', 'owner');"), /authorized cancellation/);
  await expectError(sql("update public.orders set status = 'CANCELLED' where id = " + orderId(shipped)), /CANCELLATION_REAUTH_REQUIRED/);
  await sql("insert into public.fulfillments (order_id, shipped_at, status) values (" + orderId(shipped) + ", now(), 'SHIPPED');");
  assert.equal((await cancel(shipped.id)).outcome, 'RETURN_REVIEW');
  assert.equal(await sql('select status from public.inventory_reservations where order_id = ' + orderId(shipped)), 'CONSUMED');
  assert.equal((await normalStatus('SHIPPED')).order.status, 'SHIPPED');
  const shippedItem = await sql('select id from public.order_items where order_id = ' + orderId(shipped));
  const returnItems = JSON.stringify([{ orderItemId: shippedItem, quantity: 1, routingAction: 'RESTOCK' }]);
  const inspect = () => json('select public.admin_record_physical_return_inspection(' + [
    orderId(shipped), quote(returnItems), "'TRACK123'", "'PASSED'", "'Received'", "'return-key-1'",
    "'return-fingerprint-1'", quote(owner), "'owner@example.test'", "'owner'",
  ].join(', ') + ');');
  assert.equal((await inspect()).return.id, (await inspect()).return.id);
  assert.equal(await stock('EXPIRE'), '2:2');

  await seed('ROLL-A', [3]);
  await seed('ROLL-B', [1, 3]);
  await seed('ARCHIVE', [1]);
  const archive = await checkout('archive', [line('ARCHIVE', 'ARCHIVE-0')]);
  await sql("update public.products set status = 'ARCHIVED' where serial_number = 'ARCHIVE'");
  assert.equal((await cancel(archive.id)).outcome, 'CANCELLED');
  assert.equal(await sql("select status || ':' || stock from public.products where serial_number = 'ARCHIVE'"), 'ARCHIVED:1');

  const brokenItems = [line('ROLL-A', 'ROLL-A-0'), line('ROLL-B', 'ROLL-B-0', 2)];
  await expectError(checkout('rollback', brokenItems), /OUT_OF_STOCK/);
  assert.equal(await stock('ROLL-A'), '3:3');
  assert.equal(await stock('ROLL-B'), '4:1,3');
  assert.equal(await sql("select count(*) from public.checkout_idempotency_keys where key_hash = 'rollback'"), '0');
  assert.equal(await sql("select count(*) from public.inventory_movements where movement_type = 'RESERVE' and product_id in "
    + "(select id from public.products where serial_number in ('ROLL-A','ROLL-B'))"), '0');

  const rollbackOrder = await checkout('rollback', [line('ROLL-A', 'ROLL-A-0'), line('ROLL-B', 'ROLL-B-0')]);
  await sql("create function public.fail_release() returns trigger language plpgsql as $$begin "
    + "if new.movement_type = 'RELEASE' and exists (select from public.inventory_movements where order_id = new.order_id and movement_type = 'RELEASE') "
    + "then raise exception 'forced second release failure'; end if; return new; end;$$;"
    + "create trigger fail_release before insert on public.inventory_movements for each row execute function public.fail_release();");
  await expectError(cancel(rollbackOrder.id), /forced second release failure/);
  assert.equal(await stock('ROLL-A'), '2:2');
  assert.equal(await stock('ROLL-B'), '3:0,3');
  assert.equal(await sql('select status from public.orders where id = ' + orderId(rollbackOrder)), 'PENDING');
  assert.equal(await sql("select count(*) from public.inventory_reservations where status = 'HELD' and order_id = " + orderId(rollbackOrder)), '2');
  assert.equal(await sql("select count(*) from public.inventory_movements where movement_type = 'RELEASE' and order_id = " + orderId(rollbackOrder)), '0');
  await sql('drop trigger fail_release on public.inventory_movements');
  assert.equal((await cancel(rollbackOrder.id)).restored_items_count, 2);

  const legacy = await checkout('legacy', [line('ROLL-A', 'ROLL-A-0')]);
  await sql('delete from public.inventory_movements where order_id = ' + orderId(legacy)
    + '; delete from public.inventory_reservations where order_id = ' + orderId(legacy)
    + "; update public.orders set created_at = now() - interval '2 days' where id = " + orderId(legacy) + ';');
  assert.equal((await cancel(legacy.id)).outcome, 'INVENTORY_REVIEW');
  const legacyExpiry = await expire();
  assert.equal(legacyExpiry.restoredItemsCount, 0);
  assert.equal(legacyExpiry.inventoryReviewCount, 1);
  assert.equal(await stock('ROLL-A'), '2:2');
  assert.equal(await sql('select status from public.orders where id = ' + orderId(legacy)), 'PENDING');

  await sql("update public.products set variants = '[{\"id\":\"ROLL-B-0\",\"stock\":2},{\"id\":\"ROLL-B-1\",\"stock\":2}]' where serial_number = 'ROLL-B'");
  assert.equal(await stock('ROLL-B'), '4:2,2');
  assert.equal(await sql("select string_agg(variant_key || ':' || quantity_delta, ',' order by variant_key) "
    + "from public.inventory_movements where movement_type = 'ADJUSTMENT' and stock_before > 0 "
    + "and product_id = (select id from public.products where serial_number = 'ROLL-B')"), 'ROLL-B-0:1,ROLL-B-1:-1');
  await expectError(sql("update public.products set stock = 7 where serial_number = 'ROLL-B'"), /sum to product stock/);
  assert.equal(await stock('ROLL-B'), '4:2,2');
  assert.equal(await sql("select has_table_privilege('service_role', 'public.inventory_movements', 'INSERT')"), 'f');

  await sql("insert into public.products (serial_number, name, slug, price, stock, product_type, condition, category, categories) values "
    + "('LOW-NEW','New','low-new',10000,2,'Fresh Find','Brand New','clothing','{}'),"
    + "('LOW-THRIFT','Thrift','low-thrift',10000,1,'Pre-Loved','New With Tags','clothing','{}'),"
    + "('LOW-TREASURE','Treasure','low-treasure',10000,1,'Fresh Find','Brand New','clothing','{thrifted-treasure}'),"
    + "('LOW-RENTAL','Rental','low-rental',10000,1,'Rental','Brand New','rentals','{}'),"
    + "('LOW-SOLD','Sold out','low-sold',10000,0,'Fresh Find','Brand New','clothing','{}');");
  assert.equal((await json('select public.admin_get_overview_metrics()')).lowStockCount, 1);

  await sql("insert into public.events (title, slug, location, image_url, image_urls) values "
    + "('Photo gallery', 'photo-gallery', 'Studio', '/cover.webp', array['/other.webp', '/cover.webp']);");
  assert.equal(await sql("select image_url || ':' || array_to_string(image_urls, ',') from public.events"),
    '/cover.webp:/other.webp,/cover.webp');
  await expectError(sql("update public.events set image_urls = array_fill('/extra.webp'::text, array[11])"), /event_image_urls_limit/);
}

async function loadProductionFunctions() {
  const migrations = 'supabase/migrations/';
  const stage4b = 'supabase/patches/production_admin_crm_stage4b.sql';
  const batch1 = migrations + '20261214000000_batch1_crm_integrity_and_indexes.sql';
  const cardPayments = migrations + '20261207000000_enable_razorpay_checkout.sql';
  const definitions = [
    ['admin_get_overview_metrics', migrations + '20261215000000_low_stock_new_items_only.sql'],
    ['admin_get_daily_reconciliation', stage4b],
    ['admin_get_daily_reconciliation_evidence', batch1],
    ['admin_update_order_status', batch1],
    ['admin_update_order_status', migrations + '20261203000000_canonical_order_statuses_and_crm_aggregations.sql',
      'admin_update_order_status_before_stage4b'],
    ['admin_cancel_order', batch1],
    ['admin_cancel_order', stage4b],
    ['admin_mark_order_payment_received', migrations + '20261205000000_p2_hardening_and_features.sql'],
    ['calculate_storefront_delivery_fee', 'supabase/patches/production_checkout_shipping_patch.sql'],
    ['process_storefront_checkout', migrations + '20261216000000_coupons_customer_restriction_and_redemptions.sql'],
    ['storefront_cancel_pending_order', cardPayments],
    ['storefront_verify_razorpay_payment', cardPayments],
    ['admin_process_order_refund', migrations + '20261205000000_p2_hardening_and_features.sql'],
    ['admin_release_expired_reservations', migrations + '20261204000000_user_submissions_and_distributed_rate_limiting.sql'],
    ['fn_activity_audit_log', migrations + '20261120_admin_crm_full_schema.sql'],
    ['derive_product_category_code', migrations + '20261117_inventory_design_schema.sql'],
  ];
  for (const [name, file, target = name] of definitions) {
    const source = (await readFile(file, 'utf8')).replace(/\r\n/g, '\n');
    const start = source.indexOf('create or replace function public.' + name + '(');
    assert.notEqual(start, -1, file + ' is missing ' + name);
    const delimiter = source.slice(start).match(/\bas\s+(\$[a-z0-9_]*\$)/i)?.[1];
    const end = source.indexOf('\n' + delimiter + ';', start);
    assert.ok(delimiter && end !== -1, file + ' is missing the end of ' + name);
    const definition = source.slice(start, end + delimiter.length + 2);
    await sql(definition.replace('public.' + name + '(', 'public.' + target + '('));
  }

  await sql('revoke all on all functions in schema public from public, anon, authenticated, service_role;'
    + 'grant execute on function public.delete_product_if_unordered(uuid), public.admin_get_overview_metrics(),'
    + ' public.admin_get_daily_reconciliation(integer), public.admin_get_daily_reconciliation_evidence(integer),'
    + ' public.admin_update_order_status(text,text,text,text,text,text,text),'
    + ' public.admin_cancel_order(text,text,uuid,text),'
    + ' public.process_storefront_checkout(text,text,uuid,jsonb,jsonb,jsonb,text,text,text,text,timestamptz,text)'
    + ' to service_role;'
    + 'create trigger on_product_category_code_insert before insert or update on public.products'
    + ' for each row execute function public.derive_product_category_code();'
    + 'create trigger trg_audit_products after insert or update or delete on public.products'
    + ' for each row execute function public.fn_activity_audit_log();'
    + 'create trigger trg_audit_orders after insert or update or delete on public.orders'
    + ' for each row execute function public.fn_activity_audit_log();');
}

async function seedProductionHistory() {
  await sql("insert into public.admin_users (id,email,role,full_name,password_hash) values ("
    + quote(owner) + ", 'owner@example.test','owner','Fixture Owner','fixture-only');"
    + 'insert into public.site_settings (whatsapp_number,is_whatsapp_verified) values (\'919876543211\',true);'
    + 'insert into public.products (id,serial_number,name,slug,price,stock,category) values ('
    + quote(historicalProduct) + ",'HISTORICAL','Historical','historical',200000,1,'clothing'),("
    + quote(unpurchasedProduct) + ",'UNPURCHASED','Unpurchased','unpurchased',200000,2,'clothing'),("
    + quote(rentedProduct) + ",'RENT-TEST','Rental','rent-test',200000,1,'rentals');"
    + "insert into public.collections (title,slug) values ('Fixture collection','fixture-collection');"
    + "insert into public.collection_products (collection_id,product_id) select id,"
    + quote(unpurchasedProduct) + " from public.collections where slug = 'fixture-collection';"
    + 'insert into public.rental_bookings (product_id,customer_name,customer_phone,size,start_date,end_date,duration_days,'
    + ' rental_fee_paise,security_deposit_paise,total_paise) values ('
    + quote(rentedProduct) + ",'Rental Fixture','9000000002','M',current_date,current_date,1,10000,0,10000);"
    + 'insert into public.orders (id,order_number,customer_name,customer_email,total_amount,subtotal,payment_status,payment_method,utr_number)'
    + ' values (' + quote(historicalOrder)
    + ",'ORD-HISTORICAL','Historical Buyer','history@example.test',200000,200000,'PAID','WHATSAPP_UPI','existing-utr');"
    + "insert into public.order_items (order_id, product_id, serial_number, name, price) values ("
    + quote(historicalOrder) + ",null,'HISTORICAL','Historical',200000);"
    + "insert into public.refunds (order_id,amount_paise,reason,status) values ("
    + quote(historicalOrder) + ",10000,'Existing refund row','PROCESSED');"
    + 'insert into public.inventory_movements (product_id,movement_type,quantity_delta,stock_before,stock_after,idempotency_key,reason)'
    + ' values (' + quote(unpurchasedProduct) + ",'ADJUSTMENT',2,0,2,'past-adjustment','Existing CRM adjustment');");
}

const metrics = () => json("select public.admin_get_overview_metrics() - 'lowStockCount';");
const reconciliation = () => rpc('select coalesce(jsonb_agg(to_jsonb(r)), \'[]\') from public.admin_get_daily_reconciliation(30) r;');
const evidenceReport = () => rpc('select coalesce(jsonb_agg(to_jsonb(r)), \'[]\') from public.admin_get_daily_reconciliation_evidence(30) r;');
const refunds = () => sql('select jsonb_agg(to_jsonb(r) order by id) from public.refunds r;');
const historicPayment = () => sql("select status || ':' || payment_status || ':' || utr_number from public.orders where id = " + quote(historicalOrder));
const installedPatch = () => command(db, '-f', patch);

async function rehearseProductionSchema() {
  await command(db, '-f', 'supabase/tests/inventory_transaction_fixture.sql');
  await loadProductionFunctions();
  await seedProductionHistory();

  await sql('alter table public.order_items rename column quantity to incompatible_quantity');
  await expectError(installedPatch(), /Incompatible production columns/);
  await sql('alter table public.order_items rename column incompatible_quantity to quantity');
  await sql("create schema cron; create table cron.job (active boolean, command text);"
    + "insert into cron.job values (true,'select public.admin_release_expired_reservations(24);');");
  await expectError(installedPatch(), /Automatic inventory expiry must be disabled/);
  await sql('drop table cron.job; drop schema cron;');
  assert.equal(await sql("select to_regclass('public.payment_records') is null"), 't');

  const before = await Promise.all([metrics(), reconciliation(), evidenceReport(), refunds(), historicPayment()]);
  await installedPatch();
  await installedPatch();
  assert.deepEqual(await Promise.all([metrics(), reconciliation(), evidenceReport(), refunds(), historicPayment()]), before);
  assert.equal(await sql("select count(*) from public.payment_records"), '0');
  assert.equal(await sql("select count(*) from public.inventory_reservations"), '0');
  assert.equal(await sql("select count(*) from public.order_returns"), '0');
  assert.equal(await sql("select returned_quantity || ':' || restocked_quantity from public.order_items"), '0:0');
  assert.equal(await sql("select is_reservation_held::text || ':' || amount_paid_paise from public.orders"), 'false:0');
  assert.equal(await sql("select count(*) from pg_class where relnamespace = 'public'::regnamespace and relrowsecurity and relname in "
    + "('payment_records','order_returns','order_return_items','inventory_reservations','inventory_movements')"), '5');
  assert.equal(await sql("select has_table_privilege('anon','public.payment_records','SELECT')"), 'f');
  assert.equal(await sql("select has_table_privilege('authenticated','public.order_returns','SELECT')"), 'f');
  assert.equal(await sql("select has_table_privilege('service_role','public.payment_records','INSERT')"), 'f');
  assert.equal(await sql("select has_table_privilege('service_role','public.payment_records','SELECT')"), 't');
  assert.equal(await sql("select has_function_privilege('service_role','public.admin_process_order_refund(text,bigint,text,text,text,text,text,text,text)','EXECUTE')"), 'f');

  assert.equal((await cancel(historicalOrder)).outcome, 'INVENTORY_REVIEW');
  assert.equal(await historicPayment(), 'CONFIRMED:PAID:existing-utr');
  await expectError(rpc('select public.admin_cancel_order(' + quote(historicalOrder) + ", 'legacy request', "
    + quote(owner) + '::text, null);'), /permission denied/);
  await expectError(rpc('select * from public.delete_product_if_unordered(' + quote(historicalProduct) + ');'), /PRODUCT_IN_ORDERS/);
  await expectError(rpc('select * from public.delete_product_if_unordered(' + quote(rentedProduct) + ');'), /rental_bookings_product_id_fkey/);
  assert.match(await rpc('select * from public.delete_product_if_unordered(' + quote(unpurchasedProduct) + ');'), /UNPURCHASED/);
  assert.equal(await sql("select product_id is null and product_id_snapshot = " + quote(unpurchasedProduct)
    + " from public.inventory_movements where idempotency_key = 'past-adjustment'"), 't');
  assert.equal(await sql("select count(*) from public.products where id = " + quote(unpurchasedProduct)), '0');
  assert.equal(await sql("select count(*) from public.collection_products where product_id = " + quote(unpurchasedProduct)), '0');
}

await command('postgres', '-c', 'create database ' + db);
try {
  await rehearseProductionSchema();
  await runTests();
  console.log('PostgreSQL production-contract rehearsal and inventory regressions passed.');
} catch (error) {
  if (error.stderr) console.error(error.stderr.trim());
  throw error;
} finally {
  await command('postgres', '-c', 'drop database ' + db);
}
