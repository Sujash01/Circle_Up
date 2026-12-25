import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const rootDir = path.resolve(process.cwd(), '..');
const migrationsDir = path.join(rootDir, 'supabase', 'migrations');
const backendSrcDir = path.join(rootDir, 'backend', 'src');

function collectTsFiles(dir: string): string[] {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectTsFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      files.push(fullPath);
    }
  }
  return files;
}

describe('Supabase migrations & backend schema parity', () => {
  it('defines every RPC called by backend services in migrations or targeted Drop Management and Razorpay patches', () => {
    const migrationFiles = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
    const allMigrationSql = migrationFiles
      .map((f) => fs.readFileSync(path.join(migrationsDir, f), 'utf8'))
      .join('\n');
    const dropPatchSql = fs.readFileSync(path.join(rootDir, 'supabase', 'patches', 'production_drop_management.sql'), 'utf8');
    const paymentSql = fs.readFileSync(path.join(rootDir, 'supabase', 'patches', 'razorpay_standard_checkout.sql'), 'utf8');
    const shippingSql = fs.readFileSync(path.join(rootDir, 'supabase', 'patches', 'verified_orders_and_shipping.sql'), 'utf8');
    const paymentRpcs = new Set(['checkout_flag_razorpay_review', 'process_storefront_checkout', 'checkout_release_denied_creation', 'checkout_bind_razorpay', 'checkout_record_razorpay']);
    const dropPatchRpcs = new Set(['change_drop', 'drop_scheduler_available', 'read_active_drop', 'release_drop_product']);

    const rpcNames = new Set<string>();
    const tsFiles = collectTsFiles(backendSrcDir);
    for (const filePath of tsFiles) {
      const content = fs.readFileSync(filePath, 'utf8');
      for (const match of content.matchAll(/(?:call(?:Admin|Order)Rpc|\.rpc)\(\s*'([^']+)'/g)) {
        if (match[1]) rpcNames.add(match[1]);
      }
    }

    const missingRpcs: string[] = [];
    for (const rpcName of [...rpcNames].sort()) {
      const defPattern = new RegExp(`create\\s+(?:or\\s+replace\\s+)?function\\s+(?:public\\.)?${rpcName}\\b`, 'i');
      const schemaSql = ['admin_save_order_fulfillment', 'customer_request_order_cancellation', 'admin_review_order_cancellation'].includes(rpcName) ? shippingSql : paymentRpcs.has(rpcName) ? paymentSql : dropPatchRpcs.has(rpcName) ? dropPatchSql : allMigrationSql;
      if (!defPattern.test(schemaSql)) {
        missingRpcs.push(rpcName);
      }
    }

    expect(missingRpcs).toEqual([]);
  });

  it('defines foundational ledger, reconciliation, and coupon review tables in supabase/migrations', () => {
    const migrationFiles = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
    const allMigrationSql = migrationFiles
      .map((f) => fs.readFileSync(path.join(migrationsDir, f), 'utf8'))
      .join('\n');

    const requiredTables = [
      'inventory_reservations',
      'inventory_movements',
      'payment_records',
      'order_returns',
      'order_return_items',
      'order_cancellation_reconciliations',
      'order_cancellation_reconciliation_items',
      'coupon_redemption_reviews',
      'rental_catalog_items',
      'rental_bookings',
    ];

    for (const tableName of requiredTables) {
      const pattern = new RegExp(`create\\s+table\\s+(?:if\\s+not\\s+exists\\s+)?(?:public\\.)?${tableName}\\b`, 'i');
      expect(pattern.test(allMigrationSql), `Missing CREATE TABLE for ${tableName}`).toBe(true);
    }

    const inventoryTxSql = fs.readFileSync(
      path.join(migrationsDir, '20261219010000_inventory_transaction_integrity.sql'),
      'utf8',
    );
    expect(inventoryTxSql).toContain('do $$');
    expect(inventoryTxSql).not.toContain('$drop_legacy_cancel\n');
    expect(migrationFiles.indexOf('20261219000000_inventory_ledger_tables_and_contact_rpc.sql')).toBeLessThan(
      migrationFiles.indexOf('20261219010000_inventory_transaction_integrity.sql'),
    );
    expect(migrationFiles.indexOf('20261219010000_inventory_transaction_integrity.sql')).toBeLessThan(
      migrationFiles.indexOf('20261219020000_payment_refund_integrity.sql'),
    );
    expect(migrationFiles.indexOf('20261219020000_payment_refund_integrity.sql')).toBeLessThan(
      migrationFiles.indexOf('20261219030000_order_cancellation_reconciliation.sql'),
    );
    expect(migrationFiles.indexOf('20261219030000_order_cancellation_reconciliation.sql')).toBeLessThan(
      migrationFiles.indexOf('20261219040000_coupon_redemption_integrity.sql'),
    );
    expect(migrationFiles.indexOf('20261218100000_revoke_public_rental_booking_inserts.sql')).toBeLessThan(
      migrationFiles.indexOf('20261219050000_rental_booking_correction.sql'),
    );
  });
});
