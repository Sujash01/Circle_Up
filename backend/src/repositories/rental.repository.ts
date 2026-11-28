import { adminRentalBookingSchema, type RentalBookingStatus, type RentalCatalogItem } from '@circleup/shared';
import { BadRequestError, ConflictError, NotFoundError, ServiceUnavailableError } from '../errors/AppError.js';
import { getSupabaseServiceClient } from '../services/supabase.service.js';

export interface RentalRecord extends RentalCatalogItem {
  createdAt?: string;
  updatedAt?: string;
  unavailableDates?: string[];
  images?: string[];
  sizes?: string[];
  categoryCode?: string;
  serialNumber?: string;
  measurements?: string;
  measurementsData?: Record<string, string>;
}

function mapBooking(row: Record<string, unknown>) {
  const catalog = row.rental_catalog_items as { name?: string } | null;
  const product = row.products as { name?: string } | null;
  return adminRentalBookingSchema.parse({
    id: row.id, rentalCatalogId: row.rental_catalog_id, productId: row.product_id,
    productName: row.product_name || catalog?.name || product?.name || null,
    customerName: row.customer_name, customerEmail: row.customer_email || null,
    customerPhone: row.customer_phone, size: row.size, startDate: row.start_date, endDate: row.end_date,
    durationDays: row.duration_days, rentalFeePaise: Number(row.rental_fee_paise),
    securityDepositPaise: Number(row.security_deposit_paise), totalPaise: Number(row.total_paise),
    status: row.status, notes: row.notes ?? null, createdAt: row.created_at,
  });
}

const PUBLIC_RENTAL_PRODUCT_STATUSES = ['AVAILABLE', 'ACTIVE', 'PUBLISHED', 'RENT'] as const;

export function isQualifyingProductRental(row: Record<string, unknown>): boolean {
  if (row.deleted_at != null) return false;
  const stock = typeof row.stock === 'number' ? row.stock : Number(row.stock ?? 0);
  if (!Number.isFinite(stock) || stock <= 0) return false;
  const status = String(row.status || '').toUpperCase();
  if (!PUBLIC_RENTAL_PRODUCT_STATUSES.includes(status as (typeof PUBLIC_RENTAL_PRODUCT_STATUSES)[number])) {
    return false;
  }
  const category = String(row.category || '').toLowerCase();
  const categories = Array.isArray(row.categories)
    ? row.categories.map((c) => String(c || '').toLowerCase())
    : [];
  const productType = String(row.product_type || '');
  return (
    category === 'rentals' ||
    categories.includes('rentals') ||
    status === 'RENT' ||
    productType === 'Rental'
  );
}

export function mapProductToRental(row: Record<string, unknown>): RentalRecord {
  const basePrice = Math.max(10000, Number(row.price ?? 0));
  const images = Array.isArray(row.images) ? row.images.map(String).filter(Boolean) : [];
  const sizes = Array.isArray(row.sizes) ? row.sizes.map(String).filter(Boolean) : [];
  return {
    id: String(row.id || ''),
    name: String(row.name || ''),
    slug: String(row.slug || ''),
    category: 'rentals',
    image: images[0] || '',
    images,
    sizes: sizes.length > 0 ? sizes : ['One Size'],
    categoryCode: typeof row.category_code === 'string' ? row.category_code : undefined,
    serialNumber: typeof row.serial_number === 'string' ? row.serial_number : undefined,
    measurements: typeof row.measurements === 'string' ? row.measurements : undefined,
    measurementsData:
      row.measurements_data && typeof row.measurements_data === 'object'
        ? (row.measurements_data as Record<string, string>)
        : undefined,
    rentalPrice3Days: basePrice,
    rentalPrice7Days: Math.round(basePrice * 1.8),
    rentalPrice14Days: Math.round(basePrice * 3),
    securityDeposit: Math.max(50000, Math.round(basePrice * 0.5)),
    condition: String(row.condition || 'Mint'),
    size: sizes[0] || 'One Size',
    isAvailable: isQualifyingProductRental(row),
    description: String(row.description || ''),
    createdAt: typeof row.created_at === 'string' ? row.created_at : undefined,
    updatedAt: typeof row.updated_at === 'string' ? row.updated_at : undefined,
  };
}

export function mapRental(row: Record<string, unknown>): RentalRecord {
  return {
    id: String(row.id || ''),
    name: String(row.name || ''),
    slug: String(row.slug || ''),
    category: String(row.category || 'rentals'),
    image: String(row.image_url || ''),
    rentalPrice3Days: Number(row.rental_price_3_days_paise || 0),
    rentalPrice7Days: Number(row.rental_price_7_days_paise || 0),
    rentalPrice14Days: Number(row.rental_price_14_days_paise || 0),
    securityDeposit: Number(row.security_deposit_paise || 0),
    condition: String(row.condition || 'Mint'),
    size: String(row.size || 'One Size'),
    isAvailable: Boolean(row.is_available),
    description: String(row.description || ''),
    createdAt: typeof row.created_at === 'string' ? row.created_at : undefined,
    updatedAt: typeof row.updated_at === 'string' ? row.updated_at : undefined,
  };
}

function toRow(input: Partial<RentalCatalogItem>) {
  return {
    ...(input.name !== undefined ? { name: input.name.trim() } : {}),
    ...(input.slug !== undefined ? { slug: input.slug.trim().toLowerCase() } : {}),
    ...(input.category !== undefined ? { category: input.category } : {}),
    ...(input.image !== undefined ? { image_url: input.image } : {}),
    ...(input.rentalPrice3Days !== undefined ? { rental_price_3_days_paise: input.rentalPrice3Days } : {}),
    ...(input.rentalPrice7Days !== undefined ? { rental_price_7_days_paise: input.rentalPrice7Days } : {}),
    ...(input.rentalPrice14Days !== undefined ? { rental_price_14_days_paise: input.rentalPrice14Days } : {}),
    ...(input.securityDeposit !== undefined ? { security_deposit_paise: input.securityDeposit } : {}),
    ...(input.condition !== undefined ? { condition: input.condition } : {}),
    ...(input.size !== undefined ? { size: input.size } : {}),
    ...(input.isAvailable !== undefined ? { is_available: input.isAvailable } : {}),
    ...(input.description !== undefined ? { description: input.description } : {}),
    updated_at: new Date().toISOString(),
  };
}

function databaseFailure(error: unknown): never {
  if (error instanceof BadRequestError || error instanceof ConflictError || error instanceof NotFoundError || error instanceof ServiceUnavailableError) throw error;
  const code = (error as { code?: string } | null)?.code;
  if (code === '23505') throw new ConflictError('A rental with this slug already exists.', 'RENTAL_SLUG_EXISTS');
  if (code === '23503') throw new ConflictError('This item has booking history. Mark it unavailable to remove it from the storefront.', 'RENTAL_HAS_BOOKINGS');
  throw new ServiceUnavailableError('Rental catalogue database is unavailable.', 'DATABASE_UNAVAILABLE');
}

function bookingFailure(error: { code?: string }): never {
  if (error.code === 'P0002') throw new NotFoundError('Rental item or booking is unavailable.', 'RENTAL_NOT_FOUND');
  if (error.code === '23P01') throw new ConflictError('The rental is already booked for these dates.', 'RENTAL_DATES_UNAVAILABLE');
  if (error.code === '22023') throw new BadRequestError('Check the rental dates, size, or booking status.', 'INVALID_RENTAL_BOOKING');
  return databaseFailure(error);
}

async function withAvailability(records: RentalRecord[]): Promise<RentalRecord[]> {
  if (!records.length) return records;
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const horizon = new Date(now.getTime() + 365 * 86_400_000).toISOString().slice(0, 10);
  const { data, error } = await getSupabaseServiceClient().from('rental_bookings')
    .select('rental_catalog_id,product_id,start_date,end_date').in('status', ['CONFIRMED', 'ACTIVE'])
    .gte('end_date', today).lte('start_date', horizon);
  if (error) databaseFailure(error);
  const dates = new Map<string, Set<string>>();
  for (const row of data || []) {
    const targetIds = [row.rental_catalog_id, row.product_id].filter((id): id is string => Boolean(id));
    if (targetIds.length === 0) continue;
    const start = Math.max(Date.parse(today), Date.parse(row.start_date));
    const end = Math.min(Date.parse(horizon), Date.parse(row.end_date));
    for (const targetId of targetIds) {
      const blocked = dates.get(targetId) ?? new Set<string>();
      for (let day = start; day <= end; day += 86_400_000) {
        blocked.add(new Date(day).toISOString().slice(0, 10));
      }
      dates.set(targetId, blocked);
    }
  }
  return records.map((record) => ({ ...record, unavailableDates: [...(dates.get(record.id ?? '') ?? [])].sort() }));
}

export const rentalRepository = {
  async list(publicOnly = false): Promise<RentalRecord[]> {
    try {
      const client = getSupabaseServiceClient();
      let query = client.from('rental_catalog_items').select('*').order('created_at', { ascending: false });
      if (publicOnly) query = query.eq('is_available', true);
      const { data, error } = await query;
      if (error) databaseFailure(error);
      const catalogRecords = (data || []).map((row) => mapRental(row as Record<string, unknown>));

      if (!publicOnly) {
        return catalogRecords;
      }

      const merged = [...catalogRecords];
      const seenIds = new Set(catalogRecords.map((r) => r.id));
      const seenSlugs = new Set(catalogRecords.map((r) => r.slug.toLowerCase()));

      const { data: productRows, error: productError } = await client
        .from('products')
        .select('*')
        .in('status', [...PUBLIC_RENTAL_PRODUCT_STATUSES])
        .gt('stock', 0)
        .or('category.eq.rentals,status.eq.RENT,product_type.eq.Rental')
        .order('created_at', { ascending: false });

      if (!productError && Array.isArray(productRows)) {
        for (const raw of productRows) {
          const row = raw as Record<string, unknown>;
          if (!isQualifyingProductRental(row)) continue;
          const mapped = mapProductToRental(row);
          if (!mapped.id || seenIds.has(mapped.id) || seenSlugs.has(mapped.slug.toLowerCase())) continue;
          seenIds.add(mapped.id);
          seenSlugs.add(mapped.slug.toLowerCase());
          merged.push(mapped);
        }
      }

      return await withAvailability(merged);
    } catch (error) { databaseFailure(error); }
  },
  async get(identifier: string): Promise<RentalRecord> {
    try {
      const client = getSupabaseServiceClient();
      const isId = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(identifier);
      const lookupValue = isId ? identifier : identifier.trim().toLowerCase();
      const { data, error } = await client.from('rental_catalog_items').select('*').eq(isId ? 'id' : 'slug', lookupValue).eq('is_available', true).maybeSingle();
      if (error) databaseFailure(error);
      if (data) {
        const [record] = await withAvailability([mapRental(data)]);
        return record!;
      }

      const { data: productData, error: productError } = await client
        .from('products')
        .select('*')
        .eq(isId ? 'id' : 'slug', lookupValue)
        .maybeSingle();
      if (productError) databaseFailure(productError);
      if (productData && isQualifyingProductRental(productData as Record<string, unknown>)) {
        const [record] = await withAvailability([mapProductToRental(productData as Record<string, unknown>)]);
        return record!;
      }

      throw new NotFoundError('Rental item not found.', 'RENTAL_NOT_FOUND');
    } catch (error) {
      if (error instanceof NotFoundError) throw error;
      databaseFailure(error);
    }
  },
  async create(input: RentalCatalogItem): Promise<RentalRecord> {
    try {
      const { data, error } = await getSupabaseServiceClient().from('rental_catalog_items').insert(toRow(input)).select('*').single();
      if (error) databaseFailure(error);
      return mapRental(data as Record<string, unknown>);
    } catch (error) { databaseFailure(error); }
  },
  async update(id: string, input: RentalCatalogItem): Promise<RentalRecord> {
    try {
      const { data, error } = await getSupabaseServiceClient().from('rental_catalog_items').update(toRow(input)).eq('id', id).select('*').maybeSingle();
      if (error) databaseFailure(error);
      if (!data) throw new NotFoundError('Rental item not found.', 'RENTAL_NOT_FOUND');
      return mapRental(data as Record<string, unknown>);
    } catch (error) {
      if (error instanceof NotFoundError) throw error;
      databaseFailure(error);
    }
  },
  async delete(id: string): Promise<void> {
    try {
      const { data, error } = await getSupabaseServiceClient().from('rental_catalog_items').delete().eq('id', id).select('id').maybeSingle();
      if (error) databaseFailure(error);
      if (!data) throw new NotFoundError('Rental item not found.', 'RENTAL_NOT_FOUND');
    } catch (error) {
      if (error instanceof NotFoundError) throw error;
      databaseFailure(error);
    }
  },
  async seedIfMissing(input: RentalCatalogItem): Promise<void> {
    try {
      const { error } = await getSupabaseServiceClient().from('rental_catalog_items').upsert(toRow(input), { onConflict: 'slug', ignoreDuplicates: true });
      if (error) databaseFailure(error);
    } catch (error) { databaseFailure(error); }
  },

  async listBookings(page: number, limit: number) {
    const start = (page - 1) * limit;
    const { data, error, count } = await getSupabaseServiceClient().from('rental_bookings')
      .select('*,rental_catalog_items(name),products(name)', { count: 'exact' })
      .order('created_at', { ascending: false }).order('id').range(start, start + limit - 1);
    if (error) bookingFailure(error);
    return { bookings: (data || []).map(mapBooking), total: count ?? 0 };
  },

  async updateBooking(id: string, status: RentalBookingStatus) {
    const { data, error } = await getSupabaseServiceClient().rpc('admin_update_rental_booking', {
      p_id: id, p_status: status,
    });
    if (error) bookingFailure(error);
    return mapBooking(data);
  },

  async submitBooking(input: {
    catalogId: string; customerName: string; customerEmail?: string; customerPhone: string;
    size: string; startDate: string; endDate: string; notes?: string;
  }) {
    const client = getSupabaseServiceClient();
    const rpcPayload = {
      p_catalog_id: input.catalogId, p_name: input.customerName, p_email: input.customerEmail ?? null,
      p_phone: input.customerPhone, p_size: input.size, p_start: input.startDate, p_end: input.endDate,
      p_notes: input.notes ?? null,
    };
    const { data, error } = await client.rpc('submit_rental_booking', rpcPayload);
    if (!error) return mapBooking(data);

    if (error.code === 'P0002') {
      const { data: productData } = await client
        .from('products')
        .select('*')
        .eq('id', input.catalogId)
        .maybeSingle();
      if (productData && isQualifyingProductRental(productData as Record<string, unknown>)) {
        const mapped = mapProductToRental(productData as Record<string, unknown>);
        await client.from('rental_catalog_items').upsert({
          id: mapped.id,
          ...toRow(mapped),
        }, { onConflict: 'id' });
        const retry = await client.rpc('submit_rental_booking', rpcPayload);
        if (retry.error) bookingFailure(retry.error);
        return mapBooking(retry.data);
      }
    }
    bookingFailure(error);
  },
};
