/**
 * Run against a disposable local PostgreSQL cluster.
 * CIRCLEUP_TEST_PSQL can point to psql. CIRCLEUP_TEST_PGPORT defaults to 55439;
 * CIRCLEUP_TEST_PGUSER defaults to postgres. Authentication uses libpq settings.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { promisify } from 'node:util';
import supertest from 'supertest';
import { tsImport } from 'tsx/esm/api';

const exec = promisify(execFile);
const psql = process.env.CIRCLEUP_TEST_PSQL || 'psql';
const port = process.env.CIRCLEUP_TEST_PGPORT || '55439';
const user = process.env.CIRCLEUP_TEST_PGUSER || 'postgres';
const db = 'circleup_inventory_test_' + randomUUID().replaceAll('-', '');
const connection = ['-X', '-w', '-h', '127.0.0.1', '-p', port, '-U', user, '-v', 'ON_ERROR_STOP=1', '-qAt'];
const owner = '10000000-0000-0000-0000-000000000001';
const historicalOrder = '10000000-0000-0000-0000-000000000002';
const historicalProduct = '10000000-0000-0000-0000-000000000003';
const unpurchasedProduct = '10000000-0000-0000-0000-000000000004';
const rentedProduct = '10000000-0000-0000-0000-000000000005';
const historicalDiscountOrder = '10000000-0000-0000-0000-000000000006';
const historicalDiscountReturn = '10000000-0000-0000-0000-000000000007';
const patch = 'supabase/patches/production_inventory_transaction_integrity.sql';
const financialPatch = 'supabase/patches/production_payment_refund_integrity.sql';
const cancellationReconciliationPatch = 'supabase/patches/production_order_cancellation_reconciliation.sql';
const couponIntegrityPatch = 'supabase/patches/production_coupon_redemption_integrity.sql';
const productionInventoryReleaseOrderHash = 'f7ff4c7765eb0b296c7bc8f28107c86328f3e6757e2d19509e49997082e85244';
const productionInventoryReleaseOrderSql = "CREATE OR REPLACE FUNCTION public.inventory_release_order(p_order_id uuid, p_reason text, p_actor_id text)\n RETURNS integer\n LANGUAGE plpgsql\n SECURITY DEFINER\n SET search_path TO ''\nAS $function$\r\ndeclare\r\n  v_line public.inventory_reservations%rowtype;\r\n  v_total integer := 0;\r\nbegin\r\n  perform 1 from public.order_cancellation_reconciliations\r\n  where order_id = p_order_id\r\n  for update;\r\n\r\n  if found then\r\n    if not public.inventory_cancellation_reconciliation_valid(p_order_id) then return null; end if;\r\n    -- NO_STOCK_CHANGE contributes zero released units.\r\n    select coalesce(sum(restored_quantity),0)::integer into v_total\r\n    from public.order_cancellation_reconciliation_items where order_id = p_order_id;\r\n    return v_total;\r\n  end if;\r\n\r\n  if not exists (select from public.order_items where order_id = p_order_id)\r\n    or exists (\r\n      select from public.order_items i\r\n      left join public.inventory_reservations r on r.order_item_id = i.id\r\n      where i.order_id = p_order_id and (\r\n        r.id is null or r.order_id <> i.order_id or r.product_id is distinct from i.product_id\r\n        or r.quantity <> i.quantity or r.status <> 'HELD' or r.released_at is not null\r\n        or not exists (\r\n          select from public.inventory_movements m where m.reservation_id = r.id\r\n            and m.order_id = r.order_id and m.product_id = r.product_id\r\n            and m.variant_key is not distinct from r.variant_key\r\n            and m.movement_type in ('RESERVE','SALE') and m.quantity_delta = -r.quantity\r\n        )\r\n        or exists (\r\n          select from public.inventory_movements m where m.reservation_id = r.id\r\n            and m.movement_type in ('RELEASE','RETURN')\r\n        )\r\n      )\r\n    ) or exists (\r\n      select from public.inventory_reservations r\r\n      join public.order_items i on i.id = r.order_item_id\r\n      where r.order_id = p_order_id and i.order_id <> p_order_id\r\n    ) then\r\n    return null;\r\n  end if;\r\n\r\n  perform 1 from public.products p\r\n  where exists (select from public.inventory_reservations r where r.order_id = p_order_id and r.product_id = p.id)\r\n  order by p.id for update;\r\n\r\n  if exists (\r\n    select from public.inventory_reservations r join public.products p on p.id = r.product_id\r\n    where r.order_id = p_order_id\r\n      and case when r.variant_key is null then coalesce(p.variants, '[]') <> '[]'\r\n        else not exists (\r\n          select from public.inventory_variant_stock(p.variants) v where v.variant_key = r.variant_key\r\n        ) end\r\n  ) then\r\n    return null;\r\n  end if;\r\n\r\n\r\n\r\n  for v_line in\r\n    select * from public.inventory_reservations where order_id = p_order_id order by product_id, id\r\n  loop\r\n    perform public.inventory_apply_order_movement(v_line.id, v_line.quantity, 'RELEASE',\r\n      'release:' || v_line.id, p_reason, p_actor_id);\r\n    update public.inventory_reservations\r\n    set status = 'RELEASED', released_at = now(), updated_at = now()\r\n    where id = v_line.id;\r\n    v_total := v_total + v_line.quantity;\r\n  end loop;\r\n\r\n  return v_total;\r\nend;\r\n$function$;\nrevoke all on function public.inventory_release_order(uuid,text,text) from public, anon, authenticated, service_role;";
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

function checkoutSql(key, items, method = 'WHATSAPP_UPI', entrypoint = 'inventory_process_checkout', promoCode = null,
  buyer = customer, customerId = null) {
  const args = [
    quote(key), quote(JSON.stringify(items)), customerId ? quote(customerId) : 'null', quote(JSON.stringify(buyer)),
    quote(JSON.stringify(shipping)), quote(JSON.stringify(items)), quote(method),
  ];
  if (promoCode !== null) args.push(quote(promoCode));
  return 'select public.' + entrypoint + '(' + args.join(', ') + ');';
}

const checkout = (key, items, method, promoCode) => adminJson(checkoutSql(key, items, method, 'inventory_process_checkout', promoCode));
const cancelSql = (ref) => 'select public.admin_cancel_order(' + quote(ref) + ", 'test cancellation', " + quote(owner) + '::uuid, null);';
const cancel = (ref) => json(cancelSql(ref));
const authorizeRelease = (ref) => json('select public.admin_authorize_reservation_release('
  + [quote(ref), quote(owner), "'verified unpaid reservation'"].join(', ') + ');');
const expireSql = 'select public.admin_release_expired_reservations(1);';
const expire = () => adminJson(expireSql);
async function installProductionInventoryReleaseOrder() {
  await sql(productionInventoryReleaseOrderSql);
  const actual = await sql(
    "select encode(sha256(convert_to(replace(prosrc,chr(13),''),'UTF8')),'hex')"
    + " from pg_proc where oid = to_regprocedure('public.inventory_release_order(uuid,text,text)');",
  );
  assert.equal(actual, productionInventoryReleaseOrderHash,
    'Production inventory_release_order fingerprint mismatch: ' + actual);
}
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
  assert.equal(await sql('select count(*) from public.orders'), '2');
  assert.equal(await stock('RACE'), '3:1,2');
  await expectError(checkout('unknown-product', [line('MISSING', 'MISSING-0')]), /PRODUCT_NOT_ORDERABLE/);
  await expectError(checkout('zero-quantity', [line('RACE', 'RACE-0', 0)]), /VALIDATION_ERROR/);
  await expectError(checkout('excess-quantity', [line('RACE', 'RACE-0', 11)]), /VALIDATION_ERROR/);
  assert.equal(await sql("select count(*) from public.checkout_idempotency_keys where key_hash in "
    + "('unknown-product','zero-quantity','excess-quantity')"), '0');

  const priceOverride = await adminJson(checkoutSql('client-price-override',
    [{ ...line('RACE', 'RACE-0'), price: 1 }]));
  assert.equal(priceOverride.items[0].price, 150000);
  assert.equal(priceOverride.subtotal, 150000);
  assert.equal(await sql('select price from public.order_items where order_id = ' + orderId(priceOverride)), '150000');
  assert.equal((await cancel(priceOverride.id)).restored_items_count, 1);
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

async function runFinancialTests() {
  await command(db, '-f', financialPatch);
  const cancelDefinition = () => sql("select pg_get_functiondef('public.admin_cancel_order(text,text,uuid,text)'::regprocedure)");
  const originalCancelDefinition = await cancelDefinition();
  await command(db, '-f', cancellationReconciliationPatch);
  await command(db, '-f', cancellationReconciliationPatch);
  await installProductionInventoryReleaseOrder();
  assert.equal(await cancelDefinition(), originalCancelDefinition);
  const ownerEmail = 'owner@example.test';
  const rpcArgs = (actorRole = 'owner') => [
    quote(owner), quote(ownerEmail), quote(actorRole), 'null', 'null',
  ];
  const recordPayment = (order, reference, amount) => json(
    'select public.admin_verify_order_payment('
    + [quote(order.id), quote(reference), 'null', amount, 'true', quote('Verified bank credit evidence.'), ...rpcArgs()].join(', ')
    + ');',
  );
  const requestRefund = (order, amount, key, sourceReturnId = null) => json(
    'select public.admin_request_order_refund('
    + [quote(order.id), amount, quote('Customer refund request'), quote(key),
      sourceReturnId ? quote(sourceReturnId) + '::uuid' : 'null', ...rpcArgs()].join(', ')
    + ');',
  );
  const decideRefund = (refundId, decision, reason) => json(
    'select public.admin_decide_order_refund('
    + [quote(refundId) + '::uuid', quote(decision), quote(reason), ...rpcArgs()].join(', ')
    + ');',
  );
  const markPending = (refundId, reason) => json(
    'select public.admin_mark_refund_pending_settlement('
    + [quote(refundId) + '::uuid', quote(reason), ...rpcArgs()].join(', ')
    + ');',
  );
  const settleRefund = (refundId, reference, evidence = { evidenceReference: 'bank-receipt-' + reference, type: 'MANUAL_SETTLEMENT' }) => json(
    'select public.admin_settle_order_refund('
    + [quote(refundId) + '::uuid', quote(reference),
      quote(JSON.stringify(evidence)) + '::jsonb',
      quote('Manual bank transfer completed'), ...rpcArgs()].join(', ')
    + ');',
  );
  const failRefund = (refundId, reason, evidenceReference) => json(
    'select public.admin_record_refund_failure('
    + [quote(refundId) + '::uuid', quote(reason),
      quote(JSON.stringify({ verified_non_execution: true, evidenceReference })) + '::jsonb',
      ...rpcArgs()].join(', ')
    + ');',
  );
  const orderTotal = (order) => sql('select total_amount from public.orders where id = ' + orderId(order) + ';')
    .then(Number);
  const payInFull = async (order, reference) => recordPayment(order, reference, await orderTotal(order));
  const reconcileCancellation = (order, decision, reason, confirmed = true) => json(
    'select public.admin_reconcile_cancellation_inventory('
    + [quote(order.id), quote(decision), quote(reason), confirmed ? 'true' : 'false',
      quote(owner) + '::uuid', 'null'].join(', ')
    + ');',
  );

  const historicalOrderRef = { id: historicalDiscountOrder };
  await recordPayment(historicalOrderRef, 'FIN-HISTORICAL-DISCOUNT-01', 180000);
  assert.equal(await sql('select discount_amount_paise is null from public.order_items where order_id = '
    + quote(historicalDiscountOrder) + ';'), 't');
  await expectError(
    requestRefund(historicalOrderRef, 1000, 'refund-historical-discount-01', historicalDiscountReturn),
    /MANUAL_RECONCILIATION_REQUIRED/,
  );
  const historicalFinancialSummary = await json('select public.admin_get_order_financial_summary('
    + quote(historicalDiscountOrder) + '::uuid);');
  assert.equal(historicalFinancialSummary.returns[0].manualReconciliationRequired, true);
  assert.equal(historicalFinancialSummary.returns[0].eligibleAmountPaise, null);

  await seed('FIN-LEDGER', [4]);
  const ledgerOrder = await checkout('financial-ledger', [line('FIN-LEDGER', 'FIN-LEDGER-0')]);
  const total = await orderTotal(ledgerOrder);
  const firstPayment = await recordPayment(ledgerOrder, 'FIN-UTR-0001', Math.floor(total / 2));
  assert.equal(firstPayment.idempotent, false);
  const duplicatePayment = await recordPayment(ledgerOrder, 'FIN-UTR-0001', Math.floor(total / 2));
  assert.equal(duplicatePayment.idempotent, true);
  await expectError(recordPayment(ledgerOrder, 'FIN-UTR-0002', total), /PAYMENT_EXCEEDS_OUTSTANDING/);

  const secondPayment = await recordPayment(ledgerOrder, 'FIN-UTR-0002', total - Math.floor(total / 2));
  assert.equal(secondPayment.order.payment_status, 'PAID');
  await expectError(sql("update public.payment_records set status = 'FAILED' where order_id = "
    + orderId(ledgerOrder) + " and payment_id = 'FIN-UTR-0001';"), /PAYMENT_RECORD_STATUS_REGRESSION_FORBIDDEN|INVALID_PAYMENT_TRANSITION/);
  const requested = await requestRefund(ledgerOrder, 50000, 'refund-ledger-partial-01');
  const duplicateRequest = await requestRefund(ledgerOrder, 50000, 'refund-ledger-partial-01');
  assert.equal(duplicateRequest.idempotent, true);
  assert.equal(duplicateRequest.refund.id, requested.refund.id);
  await expectError(requestRefund(ledgerOrder, total, 'refund-ledger-over-01'), /REFUND_EXCEEDS_CONFIRMED_PAYMENT/);
  await decideRefund(requested.refund.id, 'APPROVE', 'Owner approved partial refund.');
  await markPending(requested.refund.id, 'Prepare manual bank transfer.');
  for (const invalidEvidence of [{}, [], null, 'unsupported', 1, { receipt: null }]) {
    await expectError(
      settleRefund(requested.refund.id, 'FIN-INVALID-EVIDENCE', invalidEvidence),
      /SETTLEMENT_EVIDENCE_REQUIRED/,
    );
  }
  assert.equal(await sql('select status from public.refunds where id = ' + quote(requested.refund.id) + '::uuid;'), 'PENDING_SETTLEMENT');

  await sql("create function public.fail_refund_settlement_audit() returns trigger language plpgsql as $$begin "
    + "if new.table_name = 'Refund' and new.after_state->>'event' = 'REFUND_SETTLED' then "
    + "raise exception 'forced settlement audit failure'; end if; return new; end;$$;"
    + 'create trigger fail_refund_settlement_audit before insert on public.activity_audit_logs'
    + ' for each row execute function public.fail_refund_settlement_audit();');
  await expectError(settleRefund(requested.refund.id, 'FIN-SETTLE-ROLLBACK'), /forced settlement audit failure/);
  assert.equal(await sql('select status from public.refunds where id = ' + quote(requested.refund.id) + '::uuid;'), 'PENDING_SETTLEMENT');
  assert.equal(await sql('select payment_status from public.orders where id = ' + orderId(ledgerOrder) + ';'), 'PAID');
  await sql('drop trigger fail_refund_settlement_audit on public.activity_audit_logs;'
    + 'drop function public.fail_refund_settlement_audit();');
  const settled = await settleRefund(requested.refund.id, 'FIN-SETTLE-0001');
  assert.equal(settled.refund.status, 'COMPLETED');
  assert.equal(settled.order.payment_status, 'PARTIALLY_REFUNDED');
  assert.equal((await settleRefund(requested.refund.id, 'FIN-SETTLE-0001')).idempotent, true);
  const retryRequest = await requestRefund(ledgerOrder, 50000, 'refund-ledger-retry-01');
  await decideRefund(retryRequest.refund.id, 'APPROVE', 'Owner approved second partial refund.');
  await markPending(retryRequest.refund.id, 'Prepare second manual transfer.');
  assert.equal((await failRefund(retryRequest.refund.id, 'Transfer not executed.', 'bank-failure-01')).refund.status, 'FAILED');
  assert.equal((await markPending(retryRequest.refund.id, 'Retry after verified non-payment.')).refund.status, 'PENDING_SETTLEMENT');
  assert.equal((await settleRefund(retryRequest.refund.id, 'FIN-SETTLE-0002')).refund.status, 'COMPLETED');
  const finalRequest = await requestRefund(ledgerOrder, 50000, 'refund-ledger-full-01');
  await decideRefund(finalRequest.refund.id, 'APPROVE', 'Owner approved final balance refund.');
  await markPending(finalRequest.refund.id, 'Prepare final manual transfer.');
  assert.equal((await settleRefund(finalRequest.refund.id, 'FIN-SETTLE-0003')).order.payment_status, 'REFUNDED');
  await expectError(requestRefund(ledgerOrder, 1, 'refund-ledger-full-over'), /REFUND_EXCEEDS_CONFIRMED_PAYMENT/);

  await seed('FIN-UNRESOLVED', [4]);
  const unresolvedOrder = await checkout('financial-unresolved', [line('FIN-UNRESOLVED', 'FIN-UNRESOLVED-0')]);
  const unresolvedTotal = await orderTotal(unresolvedOrder);
  const firstUnresolvedAmount = Math.floor(unresolvedTotal / 2);
  const secondUnresolvedAmount = unresolvedTotal - firstUnresolvedAmount;
  await sql('insert into public.payment_records (order_id,payment_id,payment_method,amount_paise,status,is_unresolved) values ('
    + orderId(unresolvedOrder) + ',' + quote('FIN-UNRESOLVED-01') + ",'WHATSAPP_UPI',"
    + firstUnresolvedAmount + ",'CAPTURED',true),("
    + orderId(unresolvedOrder) + ',' + quote('FIN-UNRESOLVED-02') + ",'WHATSAPP_UPI',"
    + secondUnresolvedAmount + ",'CAPTURED',true);");
  assert.equal((await recordPayment(unresolvedOrder, 'FIN-UNRESOLVED-01', firstUnresolvedAmount)).order.is_payment_unresolved, true);
  assert.equal((await recordPayment(unresolvedOrder, 'FIN-UNRESOLVED-02', secondUnresolvedAmount)).order.is_payment_unresolved, false);
  assert.equal(await sql('select payment_status from public.orders where id = ' + orderId(unresolvedOrder) + ';'), 'PAID');

  await seed('FIN-UNRESOLVED-OVER', [4]);
  const unresolvedOverOrder = await checkout('financial-unresolved-over', [line('FIN-UNRESOLVED-OVER', 'FIN-UNRESOLVED-OVER-0')]);
  const unresolvedOverTotal = await orderTotal(unresolvedOverOrder);
  await sql('insert into public.payment_records (order_id,payment_id,payment_method,amount_paise,status,is_unresolved) values ('
    + orderId(unresolvedOverOrder) + ',' + quote('FIN-UNRESOLVED-OVER-01')
    + ",'WHATSAPP_UPI'," + (unresolvedOverTotal + 1) + ",'CAPTURED',true);"
    + 'update public.orders set is_payment_unresolved = true where id = ' + orderId(unresolvedOverOrder) + ';');
  await expectError(recordPayment(unresolvedOverOrder, 'FIN-UNRESOLVED-OVER-01', unresolvedOverTotal + 1), /PAYMENT_EXCEEDS_OUTSTANDING/);
  assert.equal(await sql('select is_payment_unresolved from public.orders where id = ' + orderId(unresolvedOverOrder) + ';'), 't');

  await seed('FIN-REFUND-STATUS', [4]);
  const refundStatusOrder = await checkout('financial-refund-status', [line('FIN-REFUND-STATUS', 'FIN-REFUND-STATUS-0')]);
  const refundStatusTotal = await orderTotal(refundStatusOrder);
  const firstInstallment = Math.floor(refundStatusTotal / 2);
  await recordPayment(refundStatusOrder, 'FIN-REFUND-STATUS-01', firstInstallment);
  const earlyRefund = await requestRefund(refundStatusOrder, Math.max(1, Math.floor(firstInstallment / 4)), 'refund-status-partial-01');
  await decideRefund(earlyRefund.refund.id, 'APPROVE', 'Owner approved first installment refund.');
  await markPending(earlyRefund.refund.id, 'Prepare first installment refund.');
  await settleRefund(earlyRefund.refund.id, 'FIN-REFUND-STATUS-SETTLE-01');
  const topUp = await recordPayment(refundStatusOrder, 'FIN-REFUND-STATUS-02', refundStatusTotal - firstInstallment);
  assert.equal(topUp.order.payment_status, 'PARTIALLY_REFUNDED');

  await seed('FIN-SETTLE-RACE', [4]);
  const settleRaceOrderA = await checkout('financial-settlement-race-a', [line('FIN-SETTLE-RACE', 'FIN-SETTLE-RACE-0')]);
  const settleRaceOrderB = await checkout('financial-settlement-race-b', [line('FIN-SETTLE-RACE', 'FIN-SETTLE-RACE-0')]);
  await payInFull(settleRaceOrderA, 'FIN-SETTLE-RACE-UTR-A');
  await payInFull(settleRaceOrderB, 'FIN-SETTLE-RACE-UTR-B');
  const settlementRaceRefundA = await requestRefund(settleRaceOrderA, 10000, 'refund-settle-race-a-01');
  const settlementRaceRefundB = await requestRefund(settleRaceOrderB, 10000, 'refund-settle-race-b-01');
  await decideRefund(settlementRaceRefundA.refund.id, 'APPROVE', 'Owner approved settlement race refund A.');
  await decideRefund(settlementRaceRefundB.refund.id, 'APPROVE', 'Owner approved settlement race refund B.');
  await markPending(settlementRaceRefundA.refund.id, 'Prepare settlement race refund A.');
  await markPending(settlementRaceRefundB.refund.id, 'Prepare settlement race refund B.');
  const settlementRace = await Promise.allSettled([
    settleRefund(settlementRaceRefundA.refund.id, 'GLOBAL-BANK-REF-01'),
    settleRefund(settlementRaceRefundB.refund.id, ' global-bank-ref-01 '),
  ]);
  assert.equal(settlementRace.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal(settlementRace.filter((result) => result.status === 'rejected').length, 1);
  assert.match(settlementRace.find((result) => result.status === 'rejected').reason.stderr, /SETTLEMENT_REFERENCE_ALREADY_USED/);
  assert.equal(await sql("select count(*) from public.refunds where settlement_reference = 'GLOBAL-BANK-REF-01';"), '1');

  await expectError(sql('set role authenticated; select public.admin_request_order_refund('
    + [quote(ledgerOrder.id), '1', quote('Unauthorized'), quote('refund-unauthorized-01'), 'null',
      ...rpcArgs()].join(', ') + ');'), /permission denied/);

  await seed('FIN-RACE', [4]);
  const raceOrder = await checkout('financial-race', [line('FIN-RACE', 'FIN-RACE-0')]);
  await expectError(recordPayment(raceOrder, 'FIN-UTR-0001', 10000), /PAYMENT_REFERENCE_COLLISION/);
  await payInFull(raceOrder, 'FIN-RACE-UTR-01');
  const refundRace = await Promise.allSettled([
    requestRefund(raceOrder, 100000, 'refund-race-request-01'),
    requestRefund(raceOrder, 100000, 'refund-race-request-02'),
  ]);
  assert.equal(refundRace.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal(refundRace.filter((result) => result.status === 'rejected').length, 1);
  assert.match(refundRace.find((result) => result.status === 'rejected').reason.stderr, /REFUND_EXCEEDS_CONFIRMED_PAYMENT/);

  await seed('FIN-CANCEL', [4]);
  const cancelOrder = await checkout('financial-cancel', [line('FIN-CANCEL', 'FIN-CANCEL-0')]);
  await payInFull(cancelOrder, 'FIN-CANCEL-UTR-01');
  const cancelled = await cancel(cancelOrder.id);
  assert.equal(cancelled.outcome, 'CANCELLED');
  await cancel(cancelOrder.id);
  assert.equal(await sql('select count(*) from public.refunds where order_id = ' + orderId(cancelOrder)
    + " and idempotency_key = 'cancel:' || " + orderId(cancelOrder) + ';'), '1');
  const cancellationRefund = await json('select to_jsonb(r) from public.refunds r where order_id = '
    + orderId(cancelOrder) + " and idempotency_key = 'cancel:' || " + orderId(cancelOrder) + ';');
  await decideRefund(cancellationRefund.id, 'REJECT', 'Owner rejected the original cancellation refund.');
  await cancel(cancelOrder.id);
  assert.equal(await sql("select count(*) from public.refunds where order_id = " + orderId(cancelOrder)
    + " and idempotency_key like 'cancel:' || " + orderId(cancelOrder) + " || '%' and status <> 'REJECTED';"), '1');
  assert.equal(await sql('select count(*) from public.refunds where order_id = ' + orderId(cancelOrder) + ';'), '2');
  assert.equal(await sql("select count(*) from public.inventory_movements where order_id = "
    + orderId(cancelOrder) + " and movement_type = 'RELEASE';"), '1');

  await seed('FIN-COUPON-AUTO', [3]);
  await sql("insert into public.coupons (code,description,discount_type,discount_value,usage_limit) values "
    + "('CANCEL-AUTO','Automatic cancellation coupon fixture','FIXED',1000,5);");
  const couponAutoOrder = await checkout('financial-coupon-auto-cancel',
    [line('FIN-COUPON-AUTO', 'FIN-COUPON-AUTO-0')], 'WHATSAPP_UPI', 'CANCEL-AUTO');
  assert.equal(await sql("select usage_count from public.coupons where code = 'CANCEL-AUTO';"), '1');
  const redemptionFor = (order) => sql('select to_jsonb(r) from public.coupon_redemptions r where order_id = '
    + orderId(order) + ';');
  const automaticRedemption = await redemptionFor(couponAutoOrder);
  assert.ok(automaticRedemption);
  assert.equal((await cancel(couponAutoOrder.id)).outcome, 'CANCELLED');
  await cancel(couponAutoOrder.id);
  assert.equal(await sql("select usage_count from public.coupons where code = 'CANCEL-AUTO';"), '1');
  assert.equal(await redemptionFor(couponAutoOrder), automaticRedemption);
  assert.equal(await sql("select count(*) from public.inventory_movements where order_id = "
    + orderId(couponAutoOrder) + " and movement_type = 'RELEASE';"), '1');

  await seed('FIN-RETURN', [4]);
  await seed('FIN-RETURN-OTHER', [4]);
  const eligibleProductId = await sql("select id from public.products where serial_number = 'FIN-RETURN';");
  await sql('insert into public.coupons (code,description,discount_type,discount_value,applies_to,applicable_product_ids) values ('
    + "'RETURN-SPECIFIC','Specific item return test','PERCENTAGE',50,'SPECIFIC_PRODUCTS',array["
    + quote(eligibleProductId) + ']);');
  const returnOrder = await checkout('financial-return', [
    line('FIN-RETURN', 'FIN-RETURN-0', 2),
    line('FIN-RETURN-OTHER', 'FIN-RETURN-OTHER-0'),
  ], 'WHATSAPP_UPI', 'RETURN-SPECIFIC');
  assert.equal(await sql("select string_agg(serial_number || ':' || discount_amount_paise, ',' order by serial_number) "
    + 'from public.order_items where order_id = ' + orderId(returnOrder) + ';'),
  'FIN-RETURN:150000,FIN-RETURN-OTHER:0');
  await sql("update public.coupons set applicable_product_ids = '{}' where code = 'RETURN-SPECIFIC';");
  assert.equal(await sql("select string_agg(serial_number || ':' || discount_amount_paise, ',' order by serial_number) "
    + 'from public.order_items where order_id = ' + orderId(returnOrder) + ';'),
  'FIN-RETURN:150000,FIN-RETURN-OTHER:0');
  await expectError(sql('update public.order_items set discount_amount_paise = 1 where order_id = '
    + orderId(returnOrder) + " and serial_number = 'FIN-RETURN';"), /ORDER_ITEM_DISCOUNT_EVIDENCE_IMMUTABLE/);
  await expectError(sql('update public.orders set discount_amount = discount_amount + 1 where id = '
    + orderId(returnOrder) + ';'), /ORDER_DISCOUNT_EVIDENCE_IMMUTABLE/);
  await payInFull(returnOrder, 'FIN-RETURN-UTR-01');
  const itemId = await sql('select id from public.order_items where order_id = ' + orderId(returnOrder)
    + " and serial_number = 'FIN-RETURN';");
  const otherItemId = await sql('select id from public.order_items where order_id = ' + orderId(returnOrder)
    + " and serial_number = 'FIN-RETURN-OTHER';");
  await sql("insert into public.fulfillments (order_id,status,shipped_at) values ("
    + orderId(returnOrder) + ",'SHIPPED',now());");
  await json('select public.admin_update_order_status(' + [
    orderId(returnOrder), quote('SHIPPED'), quote(owner), quote(ownerEmail), quote('owner'),
  ].join(', ') + ');');
  const physicalReturn = await json('select public.admin_record_physical_return_inspection('
    + [quote(returnOrder.id), quote(JSON.stringify([
      { orderItemId: itemId, quantity: 1, routingAction: 'RESTOCK' },
      { orderItemId: otherItemId, quantity: 1, routingAction: 'RESTOCK' },
    ])) + '::jsonb',
      quote('TRACK-RETURN-01'), quote('PASSED'), quote('Returned item inspected and passed.'),
      quote('return-financial-01'), quote('return-fingerprint-01'), ...rpcArgs()].join(', ') + ');');
  const eligibleReturn = physicalReturn.return.id;
  const eligibleAmount = Number(await sql('select sum(round((oi.price::numeric * oi.quantity'
    + ' - oi.discount_amount_paise)::numeric * ri.quantity / oi.quantity))::bigint'
    + ' from public.order_return_items ri join public.order_items oi on oi.id = ri.order_item_id'
    + ' where ri.return_id = ' + quote(eligibleReturn) + '::uuid;'));
  assert.equal(eligibleAmount, 225000);
  const linkedRequest = await requestRefund(returnOrder, eligibleAmount, 'refund-return-eligible-01', eligibleReturn);
  assert.equal(linkedRequest.refund.source_return_id, eligibleReturn);
  await expectError(requestRefund(returnOrder, 1, 'refund-return-over-01', eligibleReturn), /REFUND_EXCEEDS_RETURN_VALUE/);
  assert.equal(await sql('select restocked_quantity from public.order_items where id = ' + quote(itemId) + '::uuid;'), '1');
  assert.equal(await sql('select status from public.refunds where id = ' + quote(linkedRequest.refund.id) + '::uuid;'), 'REQUESTED');

  await seed('FIN-ROUNDING', [4]);
  await seed('FIN-ROUNDING-OTHER', [4]);
  const roundingProductId = await sql("select id from public.products where serial_number = 'FIN-ROUNDING';");
  await sql('insert into public.coupons (code,description,discount_type,discount_value,applies_to,applicable_product_ids) values ('
    + "'RETURN-ROUNDING','Paise remainder return test','FIXED',1,'SPECIFIC_PRODUCTS',array["
    + quote(roundingProductId) + ']);');
  const roundingOrder = await checkout('financial-return-rounding', [
    line('FIN-ROUNDING', 'FIN-ROUNDING-0', 3),
    line('FIN-ROUNDING-OTHER', 'FIN-ROUNDING-OTHER-0'),
  ], 'WHATSAPP_UPI', 'RETURN-ROUNDING');
  const roundingItemId = await sql('select id from public.order_items where order_id = '
    + orderId(roundingOrder) + ' and product_id = ' + quote(roundingProductId) + '::uuid;');
  assert.equal(await sql('select discount_amount_paise from public.order_items where id = '
    + quote(roundingItemId) + '::uuid;'), '1');
  await payInFull(roundingOrder, 'FIN-RETURN-ROUNDING-UTR');

  const roundingReturnIds = [];
  for (let index = 0; index < 3; index++) {
    const second = String(index + 1).padStart(2, '0');
    const returnId = await sql('insert into public.order_returns (order_id,inspection_status,inspector_id,'
      + 'inspector_email,inspection_notes,idempotency_key,fingerprint,created_at) values ('
      + orderId(roundingOrder) + ",'PASSED'," + quote(owner) + ",'owner@example.test','Rounding inspection',"
      + quote('rounding-return-' + index) + ',' + quote('rounding-return-fingerprint-' + index)
      + ",'2030-01-01 00:00:" + second + "+00') returning id;");
    await sql('insert into public.order_return_items (return_id,order_item_id,product_id,quantity,routing_action) '
      + 'select ' + quote(returnId) + '::uuid,id,product_id,1,\'RESTOCK\' from public.order_items where id = '
      + quote(roundingItemId) + '::uuid;');
    roundingReturnIds.push(returnId);
  }
  const firstUnitEligibility = await adminJson('select public.fn_order_return_discount_eligibility('
    + quote(roundingReturnIds[0]) + '::uuid);');
  const secondUnitEligibility = await adminJson('select public.fn_order_return_discount_eligibility('
    + quote(roundingReturnIds[1]) + '::uuid);');
  const thirdUnitEligibility = await adminJson('select public.fn_order_return_discount_eligibility('
    + quote(roundingReturnIds[2]) + '::uuid);');
  assert.equal(firstUnitEligibility.eligibleAmountPaise, 150000);
  assert.equal(secondUnitEligibility.eligibleAmountPaise, 150000);
  assert.equal(thirdUnitEligibility.eligibleAmountPaise, 149999);
  await requestRefund(roundingOrder, 150000, 'refund-rounding-unit-01', roundingReturnIds[0]);
  await requestRefund(roundingOrder, 150000, 'refund-rounding-unit-02', roundingReturnIds[1]);
  await requestRefund(roundingOrder, 149999, 'refund-rounding-unit-03', roundingReturnIds[2]);
  await expectError(
    requestRefund(roundingOrder, 150000, 'refund-rounding-unit-over', roundingReturnIds[2]),
    /REFUND_EXCEEDS_RETURN_VALUE/,
  );

  await seed('FIN-HIST-CANCEL', [4]);
  await sql("insert into public.coupons (code,description,discount_type,discount_value,usage_limit) values "
    + "('CANCEL-RESTORE','Manual cancellation coupon fixture','FIXED',1000,5);");
  const historicalCancelOrder = await checkout('financial-historical-cancel',
    [line('FIN-HIST-CANCEL', 'FIN-HIST-CANCEL-0')], 'WHATSAPP_UPI', 'CANCEL-RESTORE');
  await payInFull(historicalCancelOrder, 'FIN-HIST-CANCEL-UTR');
  assert.equal(await sql("select usage_count from public.coupons where code = 'CANCEL-RESTORE';"), '1');
  const historicalRedemption = await redemptionFor(historicalCancelOrder);
  assert.ok(historicalRedemption);
  await sql('delete from public.inventory_movements where order_id = ' + orderId(historicalCancelOrder) + ';'
    + 'delete from public.inventory_reservations where order_id = ' + orderId(historicalCancelOrder) + ';');
  assert.equal((await cancel(historicalCancelOrder.id)).outcome, 'INVENTORY_REVIEW');
  const historicalReview = await json('select public.admin_get_cancellation_review('
    + [quote(historicalCancelOrder.id), quote(owner) + '::uuid'].join(', ') + ');');
  assert.equal(historicalReview.manualEligible, true);
  assert.equal(historicalReview.items[0].quantity, 1);
  assert.equal(historicalReview.items[0].currentStock, 3);
  await expectError(reconcileCancellation(
    historicalCancelOrder, 'RESTORE_STOCK', 'Verified stock deduction for historical order.', false,
  ), /CANCELLATION_CONFIRMATION_REQUIRED/);
  assert.equal(await stock('FIN-HIST-CANCEL'), '3:3');
  assert.equal(await redemptionFor(historicalCancelOrder), historicalRedemption);
  await sql("create function public.fail_cancellation_reconciliation_audit() returns trigger language plpgsql as $$begin "
    + "if new.after_state->>'event' = 'CANCELLATION_INVENTORY_RECONCILED' then "
    + "raise exception 'forced reconciliation audit failure'; end if; return new; end;$$;"
    + 'create trigger fail_cancellation_reconciliation_audit before insert on public.activity_audit_logs'
    + ' for each row execute function public.fail_cancellation_reconciliation_audit();');
  const statusBeforeFailedReconciliation = await sql('select status from public.orders where id = '
    + orderId(historicalCancelOrder) + ';');
  await expectError(reconcileCancellation(
    historicalCancelOrder, 'RESTORE_STOCK', 'Verified stock deduction for historical order.',
  ), /forced reconciliation audit failure/);
  assert.equal(await stock('FIN-HIST-CANCEL'), '3:3');
  assert.equal(await sql('select status from public.orders where id = ' + orderId(historicalCancelOrder) + ';'),
    statusBeforeFailedReconciliation);
  assert.equal(await sql('select count(*) from public.refunds where order_id = ' + orderId(historicalCancelOrder) + ';'), '0');
  assert.equal(await sql("select usage_count from public.coupons where code = 'CANCEL-RESTORE';"), '1');
  await sql('drop trigger fail_cancellation_reconciliation_audit on public.activity_audit_logs;'
    + 'drop function public.fail_cancellation_reconciliation_audit();');

  const reconciliationRace = await Promise.all([
    rpc('begin; select public.admin_reconcile_cancellation_inventory('
      + [quote(historicalCancelOrder.id), quote('RESTORE_STOCK'),
        quote('Verified stock deduction for historical order.'), 'true', quote(owner) + '::uuid', 'null'].join(', ')
      + '); select pg_sleep(0.35); commit;').then((output) => JSON.parse(output.split(/\r?\n/, 1)[0])),
    reconcileCancellation(historicalCancelOrder, 'RESTORE_STOCK', 'Verified stock deduction for historical order.'),
  ]);
  assert.ok(reconciliationRace.every((result) => result.outcome === 'CANCELLED'));
  assert.equal(reconciliationRace.filter((result) => result.idempotent === true).length, 1);
  assert.equal(await stock('FIN-HIST-CANCEL'), '4:4');
  assert.equal(await sql('select status from public.orders where id = ' + orderId(historicalCancelOrder) + ';'), 'CANCELLED');
  assert.equal(await sql('select count(*) from public.inventory_reservations where order_id = '
    + orderId(historicalCancelOrder) + ';'), '0');
  assert.equal(await sql("select count(*) from public.inventory_movements where order_id = "
    + orderId(historicalCancelOrder) + " and movement_type = 'ADJUSTMENT' and quantity_delta = 1;"), '1');
  assert.equal(await sql("select usage_count from public.coupons where code = 'CANCEL-RESTORE';"), '1');
  assert.equal(await redemptionFor(historicalCancelOrder), historicalRedemption);
  assert.equal(await sql('select status from public.payment_records where order_id = '
    + orderId(historicalCancelOrder) + ';'), 'CAPTURED');
  assert.equal(await sql('select count(*) from public.refunds where order_id = '
    + orderId(historicalCancelOrder) + " and status <> 'REJECTED';"), '1');
  assert.equal(await sql("select count(*) from public.activity_audit_logs where table_name = 'Order' and record_id = "
    + orderId(historicalCancelOrder) + " and after_state->>'event' = 'CANCELLATION_INVENTORY_RECONCILED';"), '1');
  await expectError(sql('set role authenticated; select public.admin_reconcile_cancellation_inventory('
    + [quote(historicalCancelOrder.id), quote('RESTORE_STOCK'), quote('Unauthorized inventory choice.'), 'true',
      quote(owner) + '::uuid', 'null'].join(', ') + ');'), /permission denied/);

  await seed('FIN-HIST-NOSTOCK', [4]);
  const noStockOrder = await checkout('financial-historical-no-stock',
    [line('FIN-HIST-NOSTOCK', 'FIN-HIST-NOSTOCK-0')]);
  await sql('delete from public.inventory_movements where order_id = ' + orderId(noStockOrder) + ';'
    + 'delete from public.inventory_reservations where order_id = ' + orderId(noStockOrder) + ';'
    + "update public.products set variants = '[{\"id\":\"FIN-HIST-NOSTOCK-NEW\",\"size\":\"Changed size\",\"stock\":3}]' "
    + "where serial_number = 'FIN-HIST-NOSTOCK';");
  assert.equal((await cancel(noStockOrder.id)).outcome, 'INVENTORY_REVIEW');
  const noStockReview = await json('select public.admin_get_cancellation_review('
    + [quote(noStockOrder.id), quote(owner) + '::uuid'].join(', ') + ');');
  assert.equal(noStockReview.items[0].canRestore, false);
  await expectError(reconcileCancellation(
    noStockOrder, 'RESTORE_STOCK', 'Cannot infer the historical variant stock.',
  ), /CANCELLATION_VARIANT_UNRESOLVED/);
  assert.equal(await stock('FIN-HIST-NOSTOCK'), '3:3');
  const noStockResult = await reconcileCancellation(
    noStockOrder, 'NO_STOCK_CHANGE', 'Owner confirmed stock was never deducted.',
  );
  assert.equal(noStockResult.outcome, 'CANCELLED');
  assert.equal(noStockResult.inventory_decision, 'NO_STOCK_CHANGE');
  assert.equal(await stock('FIN-HIST-NOSTOCK'), '3:3');
  assert.equal(await sql('select count(*) from public.inventory_movements where order_id = '
    + orderId(noStockOrder) + ';'), '0');

  // CU-32197 production case, with synthetic item and customer details.
  await seed('CU-004', [1]);
  const missingProductOrder = { id: await sql(
    'insert into public.orders (order_number,customer_name,customer_email,total_amount,subtotal,status,payment_status,payment_method)'
    + " values ('CU-32197','Fixture Customer','cod-fixture@example.test',150000,150000,'CONFIRMED','PENDING','CASH_ON_DELIVERY')"
    + ' returning id;',
  ) };
  const missingProductWhere = ' where order_id = ' + orderId(missingProductOrder);
  const missingProductItemId = await sql(
    'insert into public.order_items (order_id,product_id,serial_number,name,price,quantity,size) select '
    + orderId(missingProductOrder) + ",id,serial_number,'Historical fixture item',150000,1,'Size 0'"
    + " from public.products where serial_number = 'CU-004' returning id;",
  );
  await sql("delete from public.products where serial_number = 'CU-004';");
  assert.equal(await sql('select product_id is null from public.order_items' + missingProductWhere), 't');
  assert.equal(await sql('select count(*) from public.inventory_reservations' + missingProductWhere), '0');
  assert.equal(await sql('select count(*) from public.inventory_movements' + missingProductWhere), '0');
  assert.equal((await cancel('CU-32197')).outcome, 'INVENTORY_REVIEW');
  await expectError(sql("update public.orders set status = 'CANCELLED' where order_number = 'CU-32197';"),
    /CANCELLATION_REAUTH_REQUIRED/);
  const missingProductReview = await json("select public.admin_get_cancellation_review('CU-32197', " + quote(owner) + '::uuid);');
  assert.equal(missingProductReview.manualEligible, true);
  assert.equal(missingProductReview.reasonCode, 'ORDER_ITEM_PRODUCT_UNRESOLVED');
  assert.equal(missingProductReview.items[0].productId, null);
  assert.equal(missingProductReview.items[0].canRestore, false);
  const missingProductReason = 'Owner confirmed that cancellation requires no stock change.';
  await expectError(reconcileCancellation(missingProductOrder, 'RESTORE_STOCK', missingProductReason),
    /ORDER_ITEM_PRODUCT_UNRESOLVED/);
  assert.equal(await sql('select count(*) from public.order_cancellation_reconciliations' + missingProductWhere), '0');

  await seed('CU-004', [2]);
  const reusedSerialReview = await json("select public.admin_get_cancellation_review('CU-32197', " + quote(owner) + '::uuid);');
  assert.equal(reusedSerialReview.items[0].productId, null);
  assert.equal(reusedSerialReview.items[0].canRestore, false);
  await expectError(reconcileCancellation(missingProductOrder, 'RESTORE_STOCK', missingProductReason),
    /ORDER_ITEM_PRODUCT_UNRESOLVED/);
  assert.equal(await stock('CU-004'), '2:2');
  await sql("delete from public.products where serial_number = 'CU-004';");

  const missingProductResult = await reconcileCancellation(missingProductOrder, 'NO_STOCK_CHANGE', missingProductReason);
  assert.equal(missingProductResult.outcome, 'CANCELLED');
  assert.equal(missingProductResult.order.payment_status, 'PENDING');
  assert.equal(missingProductResult.order.payment_method, 'CASH_ON_DELIVERY');
  assert.equal(missingProductResult.refund_required, false);
  assert.equal(missingProductResult.restored_items_count, 0);
  assert.equal(missingProductResult.idempotent, false);
  const retry = await reconcileCancellation(missingProductOrder, 'NO_STOCK_CHANGE', missingProductReason);
  assert.equal(retry.outcome, 'CANCELLED');
  assert.equal(retry.idempotent, true);
  assert.equal(retry.refund_required, false);
  assert.equal(await sql('select count(*) from public.order_cancellation_reconciliations' + missingProductWhere), '1');
  assert.equal(await sql('select count(*) from public.inventory_reservations' + missingProductWhere), '0');
  assert.equal(await sql('select count(*) from public.inventory_movements' + missingProductWhere), '0');
  assert.equal(await sql('select count(*) from public.refunds' + missingProductWhere), '0');
  assert.equal(await sql("select count(*) from public.products where serial_number = 'CU-004';"), '0');
  assert.deepEqual(await adminJson('select to_jsonb(r) - \'created_at\' from public.order_cancellation_reconciliations r'
    + missingProductWhere), {
    order_id: missingProductOrder.id, inventory_decision: 'NO_STOCK_CHANGE', reason: missingProductReason,
    actor_id: owner, actor_email: 'owner@example.test', item_count: 1,
  });
  assert.deepEqual(await adminJson('select to_jsonb(i) from public.order_cancellation_reconciliation_items i'
    + missingProductWhere), {
    order_id: missingProductOrder.id, order_item_id: missingProductItemId, product_id: null, serial_number_snapshot: 'CU-004',
    product_name_snapshot: 'Historical fixture item', selected_variant: 'Size 0', variant_key: null, quantity: 1,
    stock_before: null, stock_after: null, restored_quantity: 0,
  });
  assert.equal(await sql("select has_table_privilege('service_role','public.order_cancellation_reconciliations','INSERT')"), 'f');
  assert.equal(await sql("select has_function_privilege('anon','public.admin_get_cancellation_review(text,uuid)','EXECUTE')"), 'f');

  assert.equal((await reconcileCancellation(returnOrder, 'NO_STOCK_CHANGE', 'Shipped order must use returns.')).outcome,
    'RETURN_REVIEW');
  await runCouponTests({ payInFull, reconcileCancellation });
}

async function verifyCheckoutApiReplay(items, promoCode) {
  const rpcResponses = [];
  const rpcServer = createServer(async (req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.method === 'GET' && req.url.startsWith('/rest/v1/site_settings?')) {
      res.end(JSON.stringify([{ whatsapp_number: '+919111111111', is_whatsapp_verified: true }]));
      return;
    }
    if (req.method !== 'POST' || req.url !== '/rest/v1/rpc/process_storefront_checkout') {
      res.writeHead(404).end('{}');
      return;
    }
    try {
      let body = '';
      for await (const chunk of req) body += chunk;
      const params = JSON.parse(body);
      const args = [
        'p_key_hash', 'p_fingerprint', 'p_customer_id', 'p_customer', 'p_shipping_address', 'p_items',
        'p_payment_method', 'p_promo_code', 'p_notes', 'p_guest_access_token_hash',
        'p_guest_access_expires_at', 'p_order_number',
      ].map((key) => {
        const value = params[key];
        if (value == null) return 'null';
        return quote(typeof value === 'object' ? JSON.stringify(value) : value);
      });
      // The deployed public RPC stays blocked. Exercise its underlying transaction in this disposable fixture.
      const result = await adminJson("set time zone 'Asia/Kolkata'; select public.inventory_process_checkout(" + args.join(',') + ');');
      rpcResponses.push(result);
      res.end(JSON.stringify(result));
    } catch (error) {
      res.writeHead(500).end(JSON.stringify({ message: error.stderr ?? error.message }));
    }
  });
  await new Promise((resolve, reject) => rpcServer.once('error', reject).listen(0, '127.0.0.1', resolve));
  try {
    Object.assign(process.env, {
      NODE_ENV: 'test', LOG_LEVEL: 'silent',
      SUPABASE_URL: `http://127.0.0.1:${rpcServer.address().port}`,
      SUPABASE_SERVICE_ROLE_KEY: 'circleup-disposable-test-key-0001',
      STOREFRONT_CHECKOUT_ENABLED: 'false', RAZORPAY_ENABLED: 'false',
      MONETARY_RECONCILIATION_VERIFIED: 'false', UPSTASH_REDIS_REST_URL: '',
    });
    const { createApp } = await tsImport('../backend/src/app.ts', import.meta.url);
    const app = createApp();
    const checkoutRequest = () => supertest(app).post('/api/v1/orders')
      .set('Idempotency-Key', 'postgres-api-replay-key')
      .send({ customer, shippingAddress: shipping, items, paymentMethod: 'WHATSAPP_UPI', promoCode });
    const first = await checkoutRequest();
    assert.equal(first.status, 201, JSON.stringify(first.body));
    const retry = await checkoutRequest();
    assert.equal(retry.status, 201, JSON.stringify(retry.body));
    assert.deepEqual(first.body.data, retry.body.data);
    assert.equal(rpcResponses.length, 2);
    assert.deepEqual(rpcResponses[0], rpcResponses[1]);
    assert.equal(first.body.data.id, rpcResponses[0].id);
    assert.equal(first.body.data.createdAt, rpcResponses[0].createdAt);
    return first.body.data;
  } finally {
    await new Promise((resolve, reject) => rpcServer.close((error) => error ? reject(error) : resolve()));
  }
}

async function runCouponTests({ payInFull, reconcileCancellation }) {
  const authId = '10000000-0000-0000-0000-000000000011';
  const crmId = '10000000-0000-0000-0000-000000000012';
  const unverifiedId = '10000000-0000-0000-0000-000000000013';
  const unverifiedCrmId = '10000000-0000-0000-0000-000000000014';
  const regularId = '10000000-0000-0000-0000-000000000015';
  const verifiedEmail = 'verified@example.test';
  await sql("insert into auth.users (id,email,email_confirmed_at) values "
    + `('${authId}','${verifiedEmail}',now()),('${unverifiedId}','unverified@example.test',null),`
    + `('${regularId}','regular@example.test',now());`
    + "insert into public.customers (id,user_id,full_name,email,tier) values "
    + `('${crmId}','${authId}','Verified Fixture','${verifiedEmail}','VIP'),`
    + `('${unverifiedCrmId}','${unverifiedId}','Unverified Fixture','unverified@example.test','VIP');`
    + `insert into public.customers (user_id,full_name,email,tier) values ('${regularId}','Regular Fixture','regular@example.test','REGULAR');`);
  for (const sku of ['QUOTA-A', 'QUOTA-B', 'QUOTA-C', 'QUOTA-D']) await seed(sku, [12]);
  await sql("update public.products set price = 150009 where serial_number = 'QUOTA-A';");
  await sql("insert into public.coupons (code,discount_type,discount_value,usage_count) values "
    + "('QUOTA-LEGACY','FIXED',1000,4),('QUOTA-INVALID-LEGACY','PERCENTAGE',125,2);"
    + 'alter table public.coupon_redemptions alter column order_total_paise drop not null;');
  const legacyOrder = async (number) => ({ id: await sql(
    "with legacy_order as (insert into public.orders (order_number,customer_name,customer_email,total_amount,subtotal,status,payment_status,payment_method,promo_code)"
    + ' values (' + quote(number) + ",'Historical Test','legacy@example.test',150000,150000,'CONFIRMED','PENDING','CASH_ON_DELIVERY','QUOTA-LEGACY') returning id)"
    + " insert into public.order_items (order_id,serial_number,name,price,quantity)"
    + " select id,'REMOVED','Historical item',150000,1 from legacy_order returning order_id;",
  ) });
  const historical = await legacyOrder('LEGACY-COUPON-ORDER');
  const unverifiedDebit = await legacyOrder('LEGACY-UNVERIFIED-DEBIT');
  const unknownTotal = await legacyOrder('LEGACY-UNKNOWN-TOTAL');
  const previouslyCancelled = await sql(
    "insert into public.orders (order_number,customer_name,customer_email,total_amount,subtotal,status,payment_status,payment_method,promo_code)"
    + " values ('LEGACY-CANCELLED-COUPON','Historical Test','older@example.test',150000,150000,'CANCELLED','PENDING','CASH_ON_DELIVERY','QUOTA-LEGACY') returning id;",
  );
  await sql('insert into public.coupon_redemptions (coupon_id,coupon_code,order_id,order_number,discount_paise,order_total_paise)'
    + " select c.id,c.code,o.id,o.order_number,o.discount_amount,case when o.id = " + orderId(unknownTotal)
    + " then null else o.total_amount end from public.orders o join public.coupons c on c.code = o.promo_code"
    + ' where o.id in (' + [unverifiedDebit.id, unknownTotal.id, previouslyCancelled].map(quote).join(',') + ');');
  await command(db, '-f', couponIntegrityPatch);
  await command(db, '-f', couponIntegrityPatch);

  const request = (key, code, items, id = null, email = customer.email) =>
    checkoutSql(key, items, 'WHATSAPP_UPI', 'inventory_process_checkout', code, { ...customer, email }, id);
  const quoteCoupon = (code, items, id = null, email = null) => json('select public.storefront_quote_coupon('
    + [quote(code), quote(JSON.stringify(items)), id ? quote(id) : 'null', email ? quote(email) : 'null'].join(',') + ');');
  const usage = (code) => sql('select usage_count from public.coupons where code = ' + quote(code));
  const redemption = (order) => sql('select redemption_status from public.coupon_redemptions where order_id = ' + orderId(order));
  const itemsA = [line('QUOTA-A', 'QUOTA-A-0')];
  const itemsB = [line('QUOTA-B', 'QUOTA-B-0')];
  const itemsC = [line('QUOTA-C', 'QUOTA-C-0')];
  const itemsD = [line('QUOTA-D', 'QUOTA-D-0')];
  await sql("insert into public.coupons (code,discount_type,discount_value,usage_limit,per_customer_limit) values "
    + "('QUOTA-GLOBAL','FIXED',1000,1,null),('QUOTA-CUSTOMER','FIXED',1000,null,1),"
    + "('QUOTA-LIFECYCLE','FIXED',1000,10,null),('QUOTA-ROLLBACK','FIXED',1000,1,null),"
    + "('QUOTA-REPLAY','FIXED',1000,1,null),('QUOTA-FREE-SHIP','FREE_SHIPPING',1000,null,null),"
    + "('QUOTA-BOGO','BOGO',1000,null,null),('QUOTA-OVERSIZED','FIXED',999999,null,null);"
    + "insert into public.coupons (code,discount_type,discount_value,assigned_customer_id,assigned_customer_email,issue_reason) values "
    + `('QUOTA-CARE','FIXED',1000,'${crmId}','${verifiedEmail}','Compensation fixture'),`
    + `('QUOTA-EMAIL','FIXED',1000,null,'${verifiedEmail}','Email-only fixture'),`
    + `('QUOTA-ASSIGNED-ID','FIXED',1000,'${unverifiedCrmId}',null,'ID-only fixture');`
    + "insert into public.coupons (code,discount_type,discount_value,target_tier,per_customer_limit)"
    + " values ('QUOTA-VIP','FIXED',1000,'VIP',null);"
    + "insert into public.coupons (code,discount_type,discount_value,starts_at,ends_at,is_active) values "
    + "('QUOTA-EXPIRED','FIXED',1000,null,now(),true),('QUOTA-FUTURE','FIXED',1000,now()+interval '1 day',null,true),"
    + "('QUOTA-INACTIVE','FIXED',1000,null,null,false);");
  await expectError(sql("set request.jwt.claim.role = 'authenticated'; set role authenticated;"
    + "select public.storefront_quote_coupon('QUOTA-GLOBAL','[]');"), /permission denied/);
  await expectError(sql("set role anon; select public.admin_coupon_redemption_report();"), /permission denied/);
  await expectError(rpc("update public.coupon_redemptions set redemption_status = 'RESTORED';"), /permission denied/);

  for (const [fields, values, constraint] of [
    ['discount_type,discount_value', "'PERCENTAGE',101", 'coupon_integrity_percentage_check'],
    ['discount_value,usage_count', '10,-1', 'usage_count'],
    ['discount_value,usage_limit', '10,0', 'usage_limit|coupon_integrity_limits_check'],
    ['discount_value,per_customer_limit', '10,0', 'per_customer_limit|coupon_integrity_limits_check'],
    ['discount_value,starts_at,ends_at', '10,now(),now()', 'coupon_integrity_schedule_check'],
  ]) {
    await expectError(sql('insert into public.coupons(code,' + fields + ") values ('BAD-CONFIG'," + values + ');'),
      new RegExp(constraint));
  }
  assert.equal(await sql("select discount_value || ':' || usage_count from public.coupons where code = 'QUOTA-INVALID-LEGACY'"), '125:2');
  assert.equal((await quoteCoupon('QUOTA-INVALID-LEGACY', itemsA, authId)).valid, false);
  await expectError(adminJson(request('quota-invalid-legacy', 'QUOTA-INVALID-LEGACY', itemsA, authId)), /COUPON_CONFIGURATION_INVALID/);

  assert.equal((await quoteCoupon('QUOTA-CARE', itemsA, null, verifiedEmail)).valid, false);
  assert.equal((await quoteCoupon('QUOTA-EMAIL', itemsA, unverifiedId, verifiedEmail)).valid, false);
  await expectError(adminJson(request('quota-impersonation', 'QUOTA-CARE', itemsA, null, verifiedEmail)), /COUPON_NOT_ELIGIBLE/);
  const careQuote = await quoteCoupon('QUOTA-CARE', itemsA, authId, 'untrusted-checkout@example.test');
  assert.equal(careQuote.discountInPaise, 1000);
  const care = await adminJson(request('quota-care-account', 'QUOTA-CARE', itemsA, authId, 'untrusted-checkout@example.test'));
  assert.equal(care.discount, careQuote.discountInPaise);
  assert.equal(await sql("select customer_id || ':' || customer_auth_id || ':' || customer_email"
    + ' from public.coupon_redemptions where order_id = ' + orderId(care)), `${crmId}:${authId}:${verifiedEmail}`);
  assert.equal((await quoteCoupon('QUOTA-ASSIGNED-ID', itemsA, unverifiedId)).valid, false);
  await expectError(adminJson(request('quota-id-only-unverified', 'QUOTA-ASSIGNED-ID', itemsA, unverifiedId)), /COUPON_NOT_ELIGIBLE/);
  await expectError(adminJson(request('quota-limit-unverified', 'QUOTA-CUSTOMER', itemsA, unverifiedId)), /COUPON_VERIFIED_CUSTOMER_REQUIRED/);
  await sql('update auth.users set email_confirmed_at = now() where id = ' + quote(unverifiedId));
  assert.equal((await quoteCoupon('QUOTA-ASSIGNED-ID', itemsA, unverifiedId)).valid, true);

  assert.equal((await quoteCoupon('QUOTA-VIP', itemsA, regularId, verifiedEmail)).valid, false);
  assert.equal((await quoteCoupon('QUOTA-VIP', itemsA, null, verifiedEmail)).valid, false);
  await expectError(adminJson(request('quota-tier-mismatch', 'QUOTA-VIP', itemsA, regularId, verifiedEmail)), /COUPON_TIER_NOT_ELIGIBLE/);
  const vipQuote = await quoteCoupon('QUOTA-VIP', itemsB, authId);
  assert.equal(vipQuote.valid, true);
  const vip = await adminJson(request('quota-tier-verified', 'QUOTA-VIP', itemsB, authId));
  assert.equal(vip.discount, vipQuote.discountInPaise);
  assert.equal((await quoteCoupon('QUOTA-EXPIRED', itemsA)).valid, false);
  await expectError(adminJson(request('quota-expired', 'QUOTA-EXPIRED', itemsA)), /COUPON_EXPIRED/);
  for (const code of ['QUOTA-INACTIVE','QUOTA-FUTURE','QUOTA-FREE-SHIP','QUOTA-BOGO','QUOTA-UNKNOWN']) {
    assert.equal((await quoteCoupon(code, itemsA)).valid, false);
  }
  assert.equal((await quoteCoupon('QUOTA-OVERSIZED', itemsA)).discountInPaise, 150009);

  const race = async (code, firstBuyer, secondBuyer, error) => {
    const commands = [
      request(code + '-a', code, itemsA, firstBuyer.id, firstBuyer.email),
      request(code + '-b', code, itemsB, secondBuyer.id, secondBuyer.email),
    ];
    const results = await Promise.allSettled(commands.map((command, index) =>
      index === 0 ? adminJson('begin;' + command + 'do $$begin perform pg_sleep(.25); end$$; commit;') : adminJson(command)));
    assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
    assert.match(results.find((result) => result.status === 'rejected').reason.stderr, error);
    assert.equal(await usage(code), '1');
    const index = results.findIndex((result) => result.status === 'fulfilled');
    assert.equal((await adminJson(commands[index])).id, results[index].value.id);
    assert.equal(await sql("select count(*) from public.coupon_redemptions where coupon_code = " + quote(code)), '1');
    return results[index].value;
  };
  const global = await race('QUOTA-GLOBAL', { id: authId }, { id: regularId }, /COUPON_USAGE_LIMIT_REACHED/);
  await race('QUOTA-CUSTOMER', { id: authId, email: 'first-order@example.test' },
    { id: authId, email: 'second-order@example.test' }, /COUPON_CUSTOMER_LIMIT_REACHED/);
  assert.equal((await quoteCoupon('QUOTA-CUSTOMER', itemsC, authId)).valid, false);
  const guestQuote = await quoteCoupon('QUOTA-CUSTOMER', itemsC, null, verifiedEmail);
  assert.equal(guestQuote.valid, true);
  assert.equal(guestQuote.isEstimate, true);
  await expectError(adminJson(request('quota-guest-rejected', 'QUOTA-CUSTOMER', itemsC, null, verifiedEmail)), /COUPON_VERIFIED_CUSTOMER_REQUIRED/);
  const stockBeforeReplay = await stock('QUOTA-D');
  const original = await verifyCheckoutApiReplay(itemsD, 'QUOTA-REPLAY');
  assert.equal(stockBeforeReplay, '12:12');
  assert.equal(await stock('QUOTA-D'), '11:11');
  assert.match(original.createdAt, /\+05:30$/);
  assert.equal(await usage('QUOTA-REPLAY'), '1');
  assert.equal(await sql("select count(*) from public.coupon_redemptions where coupon_code = 'QUOTA-REPLAY'"), '1');

  await sql("insert into public.coupons (code,discount_type,discount_value,usage_limit) values ('QUOTA-UTC','FIXED',1000,1);");
  const utc = await adminJson("set time zone 'UTC';" + request('quota-utc', 'QUOTA-UTC', itemsD, authId, verifiedEmail));
  assert.match(utc.createdAt, /\+00:00$/);
  const { executeStorefrontCheckoutRpc } = await tsImport('../backend/src/services/supabase.service.ts', import.meta.url);
  for (const response of [utc, { ...utc, createdAt: utc.createdAt.replace(/\+00:00$/, 'Z') }]) {
    const received = await executeStorefrontCheckoutRpc({}, {
      rpc: async () => ({ data: response, error: null }),
    });
    assert.equal(received.id, response.id);
    assert.equal(received.createdAt, response.createdAt);
  }

  const collection = await sql("insert into public.collections (title,slug) values ('Quota collection','quota-collection') returning id;");
  await sql("insert into public.collection_products (collection_id,product_id) select "
    + quote(collection) + ",id from public.products where serial_number = 'QUOTA-A';"
    + "insert into public.coupons (code,discount_type,discount_value,min_order_paise,applies_to,applicable_collection_ids) values "
    + "('QUOTA-COLLECTION','PERCENTAGE',13,200000,'SPECIFIC_COLLECTIONS',array[" + quote(collection) + "::uuid]);"
    + "insert into public.coupons (code,discount_type,discount_value,max_discount_paise,applies_to,applicable_product_ids) "
    + "select 'QUOTA-PRODUCT','FIXED',25000,20001,'SPECIFIC_PRODUCTS',array[id::text] from public.products where serial_number = 'QUOTA-B';");
  assert.equal((await quoteCoupon('QUOTA-COLLECTION', itemsA)).valid, false);
  const mixed = [line(' qUoTa-a ', 'QUOTA-A-0'), ...itemsB];
  const collectionQuote = await quoteCoupon('QUOTA-COLLECTION', mixed, authId);
  assert.equal(collectionQuote.discountInPaise, 19501);
  assert.equal((await quoteCoupon('QUOTA-PRODUCT', mixed)).discountInPaise, 20001);
  assert.equal((await quoteCoupon('QUOTA-PRODUCT', itemsA)).valid, false);
  const excessive = [line(' quota-a ', 'QUOTA-A-0', 6), line('QUOTA-A', 'QUOTA-A-0', 5)];
  assert.equal((await quoteCoupon('QUOTA-COLLECTION', excessive, authId)).valid, false);
  await expectError(adminJson(request('quota-quantity-cap', 'QUOTA-COLLECTION', excessive, authId)), /INVALID_QUANTITY/);
  const collectionOrder = await adminJson('begin;' + request('quota-collection-checkout', 'QUOTA-COLLECTION', mixed, authId)
    + 'delete from public.collection_products where collection_id = ' + quote(collection) + '; commit;');
  assert.equal(collectionOrder.discount, collectionQuote.discountInPaise);
  assert.equal(await sql("select string_agg(serial_number || ':' || discount_amount_paise,',' order by serial_number)"
    + ' from public.order_items where order_id = ' + orderId(collectionOrder)), 'QUOTA-A:19501,QUOTA-B:0');
  await expectError(sql('update public.order_items set discount_amount_paise = 0 where order_id = '
    + orderId(collectionOrder) + " and serial_number = 'QUOTA-A'"), /immutable/i);

  assert.equal((await cancel(global.id)).outcome, 'CANCELLED');
  assert.equal((await cancel(global.id)).outcome, 'CANCELLED');
  assert.equal(await usage('QUOTA-GLOBAL'), '0');
  assert.equal(await redemption(global), 'RESTORED');
  await adminJson(request('quota-reuse-restored', 'QUOTA-GLOBAL', itemsC));
  assert.equal(await usage('QUOTA-GLOBAL'), '1');

  const expired = await adminJson(request('quota-expiration', 'QUOTA-LIFECYCLE', itemsC));
  await expireOrder(expired);
  await expire();
  await expire();
  assert.equal(await usage('QUOTA-LIFECYCLE'), '0');
  assert.equal(await sql('select restoration_reason from public.coupon_redemptions where order_id = ' + orderId(expired)), 'RESERVATION_EXPIRED');

  const paid = await adminJson(request('quota-paid-cancel', 'QUOTA-LIFECYCLE', itemsD));
  await payInFull(paid, 'QUOTA-PAID-UTR');
  const paidCancellation = await cancel(paid.id);
  assert.equal(paidCancellation.outcome, 'CANCELLED');
  assert.equal(paidCancellation.refund_required, true);
  assert.equal(await redemption(paid), 'ACTIVE');
  assert.equal(await usage('QUOTA-LIFECYCLE'), '1');

  const shipped = await adminJson(request('quota-shipped-order', 'QUOTA-LIFECYCLE', itemsA));
  const setStatus = (status) => json('select public.admin_update_order_status(' + orderId(shipped)
    + ', ' + quote(status) + ', ' + quote(owner) + ", 'owner@example.test', 'owner');");
  assert.equal((await setStatus('CONFIRMED')).order.status, 'CONFIRMED');
  await sql('insert into public.fulfillments (order_id,shipped_at,status) values ('
    + orderId(shipped) + ",now(),'SHIPPED');");
  assert.equal((await setStatus('SHIPPED')).order.status, 'SHIPPED');
  const shippedUsage = await usage('QUOTA-LIFECYCLE');
  assert.equal((await cancel(shipped.id)).outcome, 'RETURN_REVIEW');
  assert.equal(await redemption(shipped), 'ACTIVE');
  assert.equal(await usage('QUOTA-LIFECYCLE'), shippedUsage);
  assert.equal(await sql('select status from public.inventory_reservations where order_id = '
    + orderId(shipped)), 'CONSUMED');

  const missingStock = await adminJson(request('quota-manual-cancel', 'QUOTA-LIFECYCLE', itemsD));
  await sql('delete from public.inventory_movements where order_id = ' + orderId(missingStock) + ';'
    + 'delete from public.inventory_reservations where order_id = ' + orderId(missingStock));
  assert.equal((await cancel(missingStock.id)).outcome, 'INVENTORY_REVIEW');
  assert.equal((await reconcileCancellation(missingStock, 'NO_STOCK_CHANGE', 'Historical stock was not deducted.')).outcome, 'CANCELLED');
  assert.equal(await redemption(missingStock), 'RESTORED');
  assert.equal(await usage('QUOTA-LIFECYCLE'), shippedUsage);

  assert.equal((await reconcileCancellation(historical, 'NO_STOCK_CHANGE', 'Historical order had no stock reservation.')).outcome, 'CANCELLED');
  // Even an eligibility snapshot plus sufficient aggregate usage cannot prove
  // that a historical redemption actually debited quota.
  await sql("update public.coupon_redemptions set eligible_product_ids = array[(select id from public.products where serial_number = 'QUOTA-A')]"
    + ' where order_id = ' + orderId(unverifiedDebit));
  for (const order of [unverifiedDebit, unknownTotal]) {
    assert.equal((await reconcileCancellation(order, 'NO_STOCK_CHANGE', 'Historical order had no stock reservation.')).outcome, 'CANCELLED');
    assert.equal(await redemption(order), 'ACTIVE');
  }
  assert.equal(await usage('QUOTA-LEGACY'), '4');
  assert.equal(await redemption(historical), '');
  const report = await json('select public.admin_coupon_redemption_report();');
  assert.equal(report.totals.total, report.totals.active + report.totals.restored);
  assert.ok(report.redemptions.some((r) => r.orderId === expired.id && r.redemptionStatus === 'RESTORED'));
  assert.ok(report.reviews.some((r) => r.orderId === historical.id && r.reason === 'REDEMPTION_EVIDENCE_MISSING'));
  assert.ok(report.reviews.some((r) => r.orderId === previouslyCancelled && r.reason === 'QUOTA_CONSUMPTION_UNVERIFIED'));
  assert.ok(report.reviews.some((r) => r.orderId === unverifiedDebit.id && r.reason === 'QUOTA_CONSUMPTION_UNVERIFIED'));
  assert.ok(report.reviews.some((r) => r.orderId === unknownTotal.id && r.reason === 'REDEMPTION_EVIDENCE_INCONSISTENT'));
  assert.equal(report.redemptions.find((r) => r.orderId === unknownTotal.id)?.orderTotalPaise, null);
  await expectError(sql("delete from public.coupons where code = 'QUOTA-REPLAY'"), /foreign key constraint/);

  await sql("create function public.force_coupon_rollback() returns trigger language plpgsql as $$begin "
    + "if new.coupon_code = 'QUOTA-ROLLBACK' then raise exception 'forced coupon rollback'; end if; return new; end;$$;"
    + "create trigger force_coupon_rollback before insert or update on public.coupon_redemptions "
    + "for each row execute function public.force_coupon_rollback();");
  const rollbackRequest = request('quota-rollback', 'QUOTA-ROLLBACK', itemsD);
  const stockBefore = await stock('QUOTA-D');
  await expectError(adminJson(rollbackRequest), /forced coupon rollback/);
  assert.equal(await stock('QUOTA-D'), stockBefore);
  assert.equal(await usage('QUOTA-ROLLBACK'), '0');
  await sql('alter table public.coupon_redemptions disable trigger force_coupon_rollback;');
  const rollback = await adminJson(rollbackRequest);
  await sql('alter table public.coupon_redemptions enable trigger force_coupon_rollback;');
  const reservedStock = await stock('QUOTA-D');
  await expectError(cancel(rollback.id), /forced coupon rollback/);
  assert.equal(await stock('QUOTA-D'), reservedStock);
  assert.equal(await usage('QUOTA-ROLLBACK'), '1');
  assert.equal(await redemption(rollback), 'ACTIVE');
  assert.equal(await sql('select status from public.orders where id = ' + orderId(rollback)), 'PENDING');
  await sql('drop trigger force_coupon_rollback on public.coupon_redemptions; drop function public.force_coupon_rollback();');

  const counts = await sql("select count(*) || ':' || (select count(*) from public.coupon_redemptions) from public.orders;");
  await expectError(rpc(checkoutSql('blocked-coupon-whatsapp', itemsA, 'WHATSAPP_UPI', 'process_storefront_checkout', 'QUOTA-CARE')), /PAYMENT_METHOD_UNAVAILABLE/);
  await expectError(rpc(checkoutSql('blocked-coupon-razorpay', itemsA, 'RAZORPAY', 'process_storefront_checkout', 'QUOTA-CARE')), /PAYMENT_PROVIDER_UNAVAILABLE/);
  await expectError(rpc('select public.expire_stale_stock_reservations(1);'), /permission denied/);
  assert.equal(await sql("select count(*) || ':' || (select count(*) from public.coupon_redemptions) from public.orders;"), counts);
  console.log('PostgreSQL coupon quote, concurrency, redemption, restoration, and rollback regressions passed.');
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
    await installFunctionFromFile(file, name, target);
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

async function installFunctionFromFile(file, name, target = name) {
  const source = (await readFile(file, 'utf8')).replace(/\r\n/g, '\n');
  const start = source.indexOf('create or replace function public.' + name + '(');
  assert.notEqual(start, -1, file + ' is missing ' + name);
  const delimiter = source.slice(start).match(/\bas\s+(\$[a-z0-9_]*\$)/i)?.[1];
  const end = delimiter ? source.indexOf('\n' + delimiter + ';', start) : -1;
  assert.ok(delimiter && end !== -1, file + ' is missing the end of ' + name);
  const definition = source.slice(start, end + delimiter.length + 2);
  await sql(definition.replace('public.' + name + '(', 'public.' + target + '('));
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
    + 'insert into public.orders (id,order_number,customer_name,customer_email,total_amount,subtotal,discount_amount,'
    + 'status,payment_status,payment_method) values (' + quote(historicalDiscountOrder)
    + ",'ORD-HISTORICAL-DISCOUNT','Historical Buyer','discount-history@example.test',180000,200000,20000,"
    + "'SHIPPED','PENDING','WHATSAPP_UPI');"
    + 'insert into public.order_items (order_id,product_id,serial_number,name,price,quantity) values ('
    + quote(historicalDiscountOrder) + ',' + quote(historicalProduct) + ",'HISTORICAL','Historical',200000,1);"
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
  const imagePatch = 'supabase/patches/production_product_image_framing.sql';
  const historicalImages = await sql('select to_jsonb(images) from public.products where id = ' + quote(historicalProduct));
  await command(db, '-f', imagePatch);
  assert.equal(await sql('select image_details from public.products where id = ' + quote(historicalProduct)), '[]');
  await sql("update public.products set image_details = '[{\"url\":\"/historical.webp\",\"zoom\":1.25}]' where id = " + quote(historicalProduct));
  await command(db, '-f', imagePatch);
  assert.equal(await sql('select to_jsonb(images) from public.products where id = ' + quote(historicalProduct)), historicalImages);
  assert.equal(await sql('select image_details->0->>\'zoom\' from public.products where id = ' + quote(historicalProduct)), '1.25');
  await expectError(sql("update public.products set image_details = '{}' where id = " + quote(historicalProduct)),
    /products_image_details_array_check/);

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
  assert.equal(await sql("select string_agg(returned_quantity || ':' || restocked_quantity, ',' order by id) "
    + 'from public.order_items'), '0:0,0:0');
  assert.equal(await sql('select count(*) from public.orders where is_reservation_held or amount_paid_paise <> 0'), '0');
  assert.equal(await sql("select count(*) from pg_class where relnamespace = 'public'::regnamespace and relrowsecurity and relname in "
    + "('payment_records','order_returns','order_return_items','inventory_reservations','inventory_movements')"), '5');
  assert.equal(await sql("select has_table_privilege('anon','public.payment_records','SELECT')"), 'f');
  assert.equal(await sql("select has_table_privilege('authenticated','public.order_returns','SELECT')"), 'f');
  assert.equal(await sql("select has_table_privilege('service_role','public.payment_records','INSERT')"), 'f');
  assert.equal(await sql("select has_table_privilege('service_role','public.payment_records','SELECT')"), 't');
  await sql('insert into public.order_returns (id,order_id,tracking_number,inspection_status,inspector_id,inspector_email,'
    + 'inspection_notes,idempotency_key,fingerprint) values ('
    + quote(historicalDiscountReturn) + ',' + quote(historicalDiscountOrder)
    + ",'TRACK-HISTORICAL','PASSED'," + quote(owner) + ",'owner@example.test','Historical inspection',"
    + "'historical-discount-return','historical-discount-return-fingerprint');"
    + 'insert into public.order_return_items (return_id,order_item_id,product_id,quantity,routing_action) select '
    + quote(historicalDiscountReturn) + ',oi.id,oi.product_id,1,\'RESTOCK\' from public.order_items oi'
    + ' where oi.order_id = ' + quote(historicalDiscountOrder) + ';');
  assert.equal(await sql("select has_function_privilege('service_role','public.admin_process_order_refund(text,bigint,text,text,text,text,text,text,text)','EXECUTE')"), 'f');
  assert.equal(await sql("select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace "
    + "where n.nspname = 'public' and p.proname in ('admin_process_order_refund',"
    + "'admin_mark_order_payment_received','storefront_finalize_order_refund','storefront_verify_razorpay_payment',"
    + "'admin_verify_order_payment') and not (p.proname = 'admin_verify_order_payment' and p.oid = "
    + "to_regprocedure('public.admin_verify_order_payment(text,text,text,bigint,boolean,text,text,text,text,text,text)')) "
    + "and (has_function_privilege('anon',p.oid,'EXECUTE') or has_function_privilege('authenticated',p.oid,'EXECUTE') "
    + "or has_function_privilege('service_role',p.oid,'EXECUTE'));"), '0');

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

async function runRentalTests() {
  const batch1 = 'supabase/migrations/20261214000000_batch1_crm_integrity_and_indexes.sql';
  await sql('drop table public.rental_bookings; drop table public.rental_catalog_items;');
  await command(db, '-f', 'supabase/migrations/20261127_rental_catalog.sql');
  await sql("create table public.rental_bookings ("
    + 'id uuid primary key default gen_random_uuid(),'
    + 'product_id uuid not null references public.products(id) on delete cascade,'
    + 'customer_name text not null,customer_email text not null,customer_phone text not null,size text not null,'
    + 'start_date date not null,end_date date not null,duration_days integer not null check (duration_days > 0),'
    + 'rental_fee_paise bigint not null check (rental_fee_paise >= 0),'
    + 'security_deposit_paise bigint not null check (security_deposit_paise >= 0),'
    + 'total_paise bigint not null check (total_paise >= 0),'
    + "status text not null default 'REQUESTED' check (status in ('REQUESTED','CONFIRMED','ACTIVE','RETURNED','CANCELLED')),"
    + 'created_at timestamptz not null default timezone(\'utc\',now())'
    + ');'
    + 'create index on public.rental_bookings(product_id);'
    + 'alter table public.rental_bookings enable row level security;'
    + 'alter table public.rental_bookings add column rental_catalog_id uuid references public.rental_catalog_items(id) on delete set null,'
    + 'add column product_name text, add column notes text;'
    + 'alter table public.rental_bookings alter column customer_email drop not null, alter column product_id drop not null;'
    + 'create index on public.rental_bookings(rental_catalog_id,start_date,end_date) where rental_catalog_id is not null;'
    + 'alter table public.rental_bookings add constraint rental_exactly_one_item'
    + ' check (num_nonnulls(product_id,rental_catalog_id) = 1),'
    + ' add constraint rental_valid_dates check (isfinite(start_date) and isfinite(end_date) and end_date >= start_date);'
    + 'create policy "Public can submit rental bookings" on public.rental_bookings'
    + " for insert with check (status = 'REQUESTED');"
    + 'grant insert on public.rental_bookings to anon, authenticated;'
    + 'grant all on public.rental_bookings to service_role;');
  await installFunctionFromFile(batch1, 'admin_update_rental_booking');
  await installFunctionFromFile(batch1, 'submit_rental_booking');
  await command(db, '-f', 'supabase/migrations/20261217100000_rental_booking_integrity_and_pricing.sql');
  await command(db, '-f', 'supabase/patches/production_rental_booking_correction.sql');
  await command(db, '-f', 'supabase/migrations/20261218100000_revoke_public_rental_booking_inserts.sql');
  assert.equal(await sql("select prosecdef and pronargdefaults = 1 from pg_proc where oid = "
    + "'public.submit_rental_booking(uuid,text,text,text,text,date,date,text)'::regprocedure"), 't');
  assert.equal(await sql("select has_table_privilege('anon','public.rental_bookings','INSERT')"), 'f');
  assert.equal(await sql("select has_table_privilege('authenticated','public.rental_bookings','INSERT')"), 'f');
  assert.equal(await sql("select has_table_privilege('service_role','public.rental_bookings','INSERT')"), 't');
  assert.equal(await sql("select has_function_privilege('anon','public.submit_rental_booking(uuid,text,text,text,text,date,date,text)','EXECUTE')"), 'f');
  assert.equal(await sql("select has_function_privilege('authenticated','public.admin_update_rental_booking(uuid,text)','EXECUTE')"), 'f');
  assert.equal(await sql("select count(*) from pg_policies where schemaname = 'public' and tablename = 'rental_bookings' "
    + "and policyname = 'Public can submit rental bookings'"), '0');
  await expectError(sql('set role anon; insert into public.rental_bookings default values;'), /permission denied/);
  await expectError(sql('set role authenticated; insert into public.rental_bookings default values;'), /permission denied/);
  const item = randomUUID();
  await sql("insert into public.products (id,serial_number,name,slug,category,categories,price,stock,sizes,status) values ("
    + quote(item) + ",'RENT-FIXTURE','Rental fixture','rental-fixture','clothing','{rentals}',150001,1,'{S,M}','PUBLISHED');");
  const today = "(now() at time zone 'Asia/Kolkata')::date";
  const submit = (size, duration, offset = 2) =>
    'select public.submit_rental_booking(' + quote(item) + ",'Fixture Customer',null,'9111111111',"
    + quote(size) + ',' + today + '+' + offset + ',' + today + '+' + (offset + duration - 1) + ",'Fixture notes');";
  const changeStatus = (booking, status) => 'select public.admin_update_rental_booking('
    + quote(booking.id) + ',' + quote(status) + ');';
  await expectError(sql('set role authenticated;' + submit('M', 7)), /permission denied/);
  await expectError(rpc(submit('L', 7)), /INVALID_RENTAL_BOOKING/);
  await expectError(rpc(submit('M', 2)), /INVALID_RENTAL_BOOKING/);
  await expectError(rpc(submit('M', 15)), /INVALID_RENTAL_BOOKING/);
  await expectError(rpc(submit('M', 7, -1)), /INVALID_RENTAL_BOOKING/);

  const legacy = await json(submit('M', 7).replace(",'Fixture notes');", ');'));
  assert.equal(legacy.notes, null);
  assert.equal(legacy.product_id, item);
  assert.equal(legacy.rental_catalog_id, null);
  assert.equal(legacy.duration_days, 7);
  assert.equal(legacy.rental_fee_paise, 270002);
  assert.equal(legacy.security_deposit_paise, 75001);
  assert.equal(legacy.total_paise, 345003);
  assert.equal(legacy.status, 'REQUESTED');
  assert.equal((await json(submit('M', 7))).id, legacy.id);
  assert.notEqual((await json(submit('S', 7))).id, legacy.id);
  assert.equal(await sql('select count(*) from public.rental_catalog_items'), '0');

  // Rehearse a UUID with both a historical product booking and a catalog entry.
  await sql('insert into public.rental_catalog_items '
    + '(id,name,slug,image_url,size,is_available,rental_price_3_days_paise,rental_price_7_days_paise,'
    + 'rental_price_14_days_paise,security_deposit_paise) values (' + quote(item)
    + ",'Catalog rental fixture','catalog-rental-fixture','/fixture.webp','M',true,4321,9123,19000,2345);");
  const catalog = await json(submit('M', 3));
  assert.equal(catalog.rental_catalog_id, item);
  assert.equal(catalog.total_paise, 6666);
  const confirmations = await Promise.allSettled([json(changeStatus(legacy, 'CONFIRMED')), json(changeStatus(catalog, 'CONFIRMED'))]);
  const winner = confirmations.find((result) => result.status === 'fulfilled');
  assert.ok(winner);
  assert.equal(confirmations.filter((result) => result.status === 'fulfilled').length, 1);
  assert.match(confirmations.find((result) => result.status === 'rejected').reason.stderr, /RENTAL_DATES_UNAVAILABLE/);
  await expectError(rpc(submit('M', 3, 4)), /RENTAL_DATES_UNAVAILABLE/);
  assert.equal((await json(changeStatus(winner.value, 'ACTIVE'))).status, 'ACTIVE');
  assert.equal((await json(changeStatus(winner.value, 'RETURNED'))).status, 'RETURNED');
  await expectError(rpc(changeStatus(winner.value, 'CONFIRMED')), /INVALID_RENTAL_TRANSITION/);
  const cancelled = await json(submit('M', 3, 35));
  assert.equal((await json(changeStatus(cancelled, 'CANCELLED'))).status, 'CANCELLED');
  assert.equal((await json(changeStatus(cancelled, 'CANCELLED'))).status, 'CANCELLED');
  assert.equal((await json(submit('M', 4, 4))).rental_fee_paise, 5760);
  assert.equal((await json(submit('M', 14, 15))).rental_fee_paise, 19000);
  await sql('update public.rental_catalog_items set is_available = false where id = ' + quote(item));
  await expectError(rpc(submit('M', 3, 30)), /RENTAL_UNAVAILABLE/);
  console.log('PostgreSQL rental migrations, access controls, pricing, transitions, and concurrency regressions passed.');
}

await command('postgres', '-c', 'create database ' + db);
try {
  if (process.argv.includes('--razorpay-durable')) {
    await command(db, '-f', 'supabase/tests/inventory_transaction_fixture.sql');
    await loadProductionFunctions();
    for (const file of [patch, financialPatch, cancellationReconciliationPatch, couponIntegrityPatch]) {
      await command(db, '-f', file);
    }
    await installProductionInventoryReleaseOrder();
    await installFunctionFromFile('supabase/migrations/20261205000000_p2_hardening_and_features.sql', 'admin_create_order_fulfillment');
    await command(db, '-f', 'supabase/migrations/20261223000000_inventory_release_order_lock_order.sql');
    await command(db, '-f', 'supabase/migrations/20261224000000_standard_razorpay_checkout_contract.sql');
    // Align legacy fixture constraints with committed production schema expected by 20261225000000 preflight.
    await sql(`
      alter table public.admin_users drop constraint if exists admin_users_role_check;
      alter table public.admin_users add constraint admin_users_role_check check (role in ('owner','staff'));
      alter table public.activity_audit_logs drop constraint if exists activity_audit_logs_actor_role_check;
      alter table public.activity_audit_logs add constraint activity_audit_logs_actor_role_check check (actor_role in ('owner','admin','staff','system'));
      alter table public.activity_audit_logs drop constraint if exists activity_audit_logs_action_check;
      alter table public.activity_audit_logs add constraint activity_audit_logs_action_check check (action in (
        'INSERT','UPDATE','DELETE','STATUS_CHANGE','ORDER_FULFILLED','ORDER_REFUNDED','ORDER_PAYMENT_VERIFIED',
        'ORDER_STATUS_UPDATE','ADMIN_LOGIN','ADMIN_LOGOUT','CHANGE_PASSWORD','LOGIN','LOGOUT','ADMIN_USER_CREATE',
        'ADMIN_USER_UPDATE','ADMIN_USER_DELETE','USER_CREATE','USER_UPDATE','USER_DELETE','PRODUCT_CREATE',
        'PRODUCT_UPDATE','PRODUCT_DUPLICATE','PRODUCT_SOFT_DELETE','PRODUCT_RESTORE','PRODUCT_PERMANENT_DELETE',
        'PRODUCT_BULK_PUBLISH','PRODUCT_BULK_UNPUBLISH','PRODUCT_BULK_ARCHIVE','PRODUCT_BULK_CHANGECATEGORY',
        'PRODUCT_BULK_DELETE','COUPON_CREATE','COUPON_UPDATE','COUPON_DELETE','EVENT_CREATE','EVENT_UPDATE',
        'EVENT_DELETE','RENTAL_CREATE','RENTAL_UPDATE','RENTAL_DELETE','RENTAL_BOOKING_UPDATE','SETTINGS_UPDATE',
        'MEDIA_UPLOAD','MEDIA_DELETE'));
      create or replace function public.storefront_attach_razorpay_order_id(text,text)
        returns void language plpgsql as $$ begin return; end; $$;
    `);
    await command(db, '-f', 'supabase/migrations/20261225000000_razorpay_durable_evidence_journal.sql');
    await command(db, '-f', 'supabase/migrations/20261226000000_razorpay_admin_review_snapshot_rpc.sql');
    const { testStandardCheckout } = await import('./test_razorpay_standard.mjs');
    await testStandardCheckout(sql, quote, { durable: true, psql, port, user, db });
  } else if (process.argv.includes('--razorpay-standard')) {
    await command(db, '-f', 'supabase/tests/inventory_transaction_fixture.sql');
    await loadProductionFunctions();
    for (const file of [patch, financialPatch, cancellationReconciliationPatch, couponIntegrityPatch]) {
      await command(db, '-f', file);
    }
    await installProductionInventoryReleaseOrder();
    const checkoutPatch = 'supabase/patches/razorpay_standard_checkout.sql';
    const preflight = (await readFile(checkoutPatch, 'utf8')).match(/do \$preflight\$[\s\S]*?\$preflight\$;/);
    assert.ok(preflight);
    await assert.rejects(sql(`begin;
      create or replace function public.coupon_restore_after_cancellation()
        returns trigger language plpgsql as $$ begin return new; end; $$;
      ${preflight[0]} rollback;`), /Unsupported function public.coupon_restore_after_cancellation/);
    await command(db, '-f', checkoutPatch);
    // The current backend fails closed without the durable evidence journal RPCs (20261225+).
    // Verify the historical patch lacks the durable observation RPC; full checkout/lifecycle
    // assertions run under --razorpay-durable against the canonical durable migrations.
    const durableRpcPresent = await sql(
      "select to_regprocedure('public.razorpay_record_order_observation(text,text,text,text,bigint,text,text,text,text,bytea,text)') is not null",
    );
    assert.equal(durableRpcPresent, 'f', 'Historical razorpay_standard_checkout.sql must not define durable journal RPCs');
    // The historical lease test is fixture-only. Never install this RPC in the checkout patch.
    const historical = 'supabase/migrations/20261209000000_secure_checkout_and_payment_verification.sql';
    const source = await readFile(historical, 'utf8');
    const table = source.match(/create table if not exists public\.razorpay_webhook_events \([\s\S]*?\);/i);
    assert.ok(table);
    await sql(table[0]);
    await installFunctionFromFile(historical, 'razorpay_claim_webhook_event');
    try {
      const result = await exec(process.execPath, ['../node_modules/vitest/vitest.mjs','run',
        'tests/integration/paymentRemediationPhase1.db.test.ts','--reporter=verbose'], {
        cwd: 'backend', env: {...process.env, CIRCLEUP_FIXTURE_DB:db}, timeout:90000,
      });
      console.log(result.stdout);
    } catch (error) {
      console.error(error.stdout);
      throw error;
    }
  } else if (process.argv.includes('--rentals-only')) {
    await command(db, '-f', 'supabase/tests/inventory_transaction_fixture.sql');
    await runRentalTests();
  } else {
    await rehearseProductionSchema();
    await runTests();
    await runFinancialTests();
    console.log('PostgreSQL production-contract, inventory, and payment/refund regressions passed.');
  }
} catch (error) {
  if (error.stderr) console.error(error.stderr.trim());
  throw error;
} finally {
  await command('postgres', '-c', 'drop database ' + db);
}
