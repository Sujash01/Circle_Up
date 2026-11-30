import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('rental catalogue migration', () => {
  it('creates an additive catalogue table and leaves rental bookings separate', () => {
    const migration = readFileSync(new URL('../../../supabase/migrations/20261127_rental_catalog.sql', import.meta.url), 'utf8');
    expect(migration).toContain('create table if not exists public.rental_catalog_items');
    expect(migration).toContain('rental_price_3_days_paise');
    expect(migration).toContain('rental_price_7_days_paise');
    expect(migration).toContain('rental_price_14_days_paise');
    expect(migration).toContain('security_deposit_paise');
    expect(migration).toContain('is_available');
    expect(migration).not.toMatch(/alter table public\.rental_bookings/i);
  });

  it('migrates rental quote parity, retry idempotency, and serialized booking corrections', () => {
    const migration = readFileSync(
      new URL('../../../supabase/migrations/20261217100000_rental_booking_integrity_and_pricing.sql', import.meta.url),
      'utf8',
    );
    expect(migration).toContain("perform pg_advisory_xact_lock(hashtextextended('circleup:rental:'");
    expect(migration).toContain("round(v_three::numeric / 3)::bigint * v_days");
    expect(migration).toContain("and b.status = 'REQUESTED'");
    expect(migration).toContain("b.start_date <= v_booking.end_date and b.end_date >= v_booking.start_date");
    expect(migration).toContain('grant execute on function public.submit_rental_booking');
    expect(migration).toContain("p_start < (now() at time zone 'Asia/Kolkata')::date");
  });

  it('removes direct public rental booking inserts in favor of the validated RPC', () => {
    const migration = readFileSync(
      new URL('../../../supabase/migrations/20261218100000_revoke_public_rental_booking_inserts.sql', import.meta.url),
      'utf8',
    );
    expect(migration).toContain('drop policy if exists "Public can submit rental bookings"');
    expect(migration).toContain('revoke insert on table public.rental_bookings from public, anon, authenticated');
  });

  it('adds persistent product-image framing metadata', () => {
    const migration = readFileSync(
      new URL('../../../supabase/migrations/20261217120000_product_image_framing.sql', import.meta.url),
      'utf8',
    );
    expect(migration).toContain('add column if not exists image_details jsonb');
    expect(migration).toContain("check (jsonb_typeof(image_details) = 'array')");
  });
});
