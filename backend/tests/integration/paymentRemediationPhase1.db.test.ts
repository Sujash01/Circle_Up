// Run via scripts/test_postgres_inventory_transactions.mjs --razorpay-standard.
// Never derive the target from application or merchant credentials.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const db = process.env.CIRCLEUP_FIXTURE_DB ?? '';
const fixture = /^circleup_inventory_test_[a-f0-9]{32}$/.test(db);
const exec = promisify(execFile);
async function sql(statement: string) {
  if (!fixture) throw new Error('Disposable database required');
  const result = await exec(process.env.CIRCLEUP_TEST_PSQL || 'psql', [
    '-X', '-w', '-h', '127.0.0.1', '-p', process.env.CIRCLEUP_TEST_PGPORT || '55439',
    '-U', process.env.CIRCLEUP_TEST_PGUSER || 'postgres', '-d', db, '-v', 'ON_ERROR_STOP=1',
    '-v', 'VERBOSITY=verbose', '-qAt', '-c', statement,
  ], { timeout: 10000 });
  return result.stdout.trim();
}

describe('Phase 1 Real PostgreSQL Database Integration Test Suite', () => {
  it.skipIf(!fixture)('1. Enforces unique Razorpay payment IDs across orders', async () => {
    const insert = (suffix: string) => `insert into public.orders
      (order_number,customer_name,customer_email,total_amount,subtotal,status,payment_status,razorpay_payment_id)
      values ('ORD-DB-TEST-${suffix}','Fixture','test@example.test',250000,250000,'CONFIRMED','PAID','pay_fixture_unique');`;
    await expect(sql('begin;' + insert('A') + insert('B') + 'rollback;'))
      .rejects.toThrow(/23505:.*uq_orders_razorpay_payment_id/);
  });

  it.skipIf(!fixture)('2. Runs concurrent checkout with reversed product order without deadlock', async () => {
    await sql(`insert into public.products(serial_number,name,slug,price,stock,variants,category)
      select code,code,lower(code),50000,2,jsonb_build_array(jsonb_build_object('id',code,'size','M','stock',2)),'clothing'
      from (values('LOCK-A'),('LOCK-B')) v(code)`);
    const checkout = (key: string, products: string[]) => sql(`set role service_role;
      select public.process_storefront_checkout('test',repeat('${key}',64),repeat('a',64),null,
        '{"name":"DB Test","email":"db@example.test","phone":"9000000001"}',
        '{"city":"Mumbai","state":"MH","postalCode":"400001","addressLine":"123 Test St"}',
        '${JSON.stringify(products.map(serialNumber => ({ serialNumber, variantId: serialNumber, quantity: 1 })))}',
        'RAZORPAY',null,null,repeat('${key}',64),now()+interval '1 day','ORD-DB-LOCK-${key}') ->> 'totalAmount'`);
    expect(await Promise.all([checkout('1',['LOCK-A','LOCK-B']),checkout('2',['LOCK-B','LOCK-A'])]))
      .toEqual(['100000','100000']);
    expect(await sql("select sum(stock) from public.products where serial_number in ('LOCK-A','LOCK-B')")).toBe('0');
  }, 20000);

  it.skipIf(!fixture)('3. Exercises the historical webhook lease and recovery in isolation', async () => {
    const claim = "select public.razorpay_claim_webhook_event('evt_db_test','payment.captured','ORD-DB-TEST',null,null,60)";
    expect(await sql(claim)).toBe('CLAIMED');
    expect(await sql(claim)).toBe('CONCURRENTLY_PROCESSING');
    await sql("update public.razorpay_webhook_events set lease_expires_at=now()-interval '1 day' where event_id='evt_db_test'");
    expect(await sql(claim)).toBe('CLAIMED');
  });

  it('4. Restricts payment database tests to a disposable local fixture', () => {
    if (!fixture) console.info('Run node scripts/test_postgres_inventory_transactions.mjs --razorpay-standard for the three PostgreSQL checks.');
    expect(!db || fixture).toBe(true);
  });
});
