import type { ActiveDrop, DropDetail, DropOverview, DropSummary } from '@circleup/shared';
import { logger } from '../config/logger.js';
import { AppError, BadRequestError, ConflictError, NotFoundError, ServiceUnavailableError } from '../errors/AppError.js';
import { dropRepository } from '../repositories/drop.repository.js';
import { mapSupabaseRowToProductItem } from './supabaseCatalog.service.js';

const changeErrors = new Map<string, AppError>([
  ['DROP_NOT_FOUND', new NotFoundError('Drop was not found.', 'DROP_NOT_FOUND')],
  ['DROP_CHANGED', new ConflictError('This drop changed. Reload it and try again.', 'DROP_CHANGED')],
  ['DROP_ACTIVE_CHANGED', new ConflictError('The active drop changed. Reload and confirm the replacement again.', 'DROP_ACTIVE_CHANGED')],
  ['DROP_IMMUTABLE', new ConflictError('This action is unavailable for the current drop status.', 'DROP_IMMUTABLE')],
  ['DROP_PRODUCT_UNAVAILABLE', new ConflictError('A selected product is hidden, rental-only, or already staged elsewhere. Check the product list.', 'DROP_PRODUCT_UNAVAILABLE')],
  ['DROP_EMPTY', new BadRequestError('Add at least one product before publishing or scheduling.', 'DROP_EMPTY')],
  ['DROP_SCHEDULE_IN_PAST', new BadRequestError('Choose a future publication time.', 'DROP_SCHEDULE_IN_PAST')],
  ['DROP_SCHEDULER_UNAVAILABLE', new ServiceUnavailableError('Automatic drop scheduling is unavailable. You can publish manually.', 'DROP_SCHEDULER_UNAVAILABLE')],
  ['DROP_PRODUCT_NOT_FOUND', new NotFoundError('Product was not found.', 'PRODUCT_NOT_FOUND')],
  ['DROP_PRODUCT_RELEASE_REQUIRES_DRAFT', new ConflictError('Only draft products can be released from staging.', 'DROP_PRODUCT_RELEASE_REQUIRES_DRAFT')],
  ['DROP_PRODUCT_IN_PENDING_DROP', new ConflictError('This product is still staged in a pending drop. Remove it from that drop and save the changes before releasing it.', 'DROP_PRODUCT_IN_PENDING_DROP')],
]);

function databaseError(error: unknown): never {
  logger.error({ err: error }, 'Drop database operation failed');
  throw new ServiceUnavailableError('Drop management is temporarily unavailable.', 'DROP_DATABASE_UNAVAILABLE');
}

function summary(row: {
  id: string; name: string; description: string; cover_image: string | null;
  status: DropSummary['status']; version: number; scheduled_at: string | null;
  published_at: string | null; archived_at: string | null; schedule_error: string | null;
}): DropSummary {
  return {
    id: row.id, name: row.name, description: row.description, coverImage: row.cover_image,
    status: row.status, version: row.version, scheduledAt: row.scheduled_at,
    publishedAt: row.published_at, archivedAt: row.archived_at, scheduleError: row.schedule_error,
  };
}

type DropDetailRow = Parameters<typeof summary>[0] & {
  drop_products: Array<{
    position: number;
    product_id: string;
    staged: boolean;
    product: Record<string, unknown>;
  }>;
};

export const dropService = {
  async overview(): Promise<DropOverview> {
    const [drops, scheduler] = await Promise.all([
      dropRepository.list().catch(databaseError),
      dropRepository.scheduler(),
    ]);
    if (scheduler.error) databaseError(scheduler.error);
    return { drops: drops.map(summary), schedulingAvailable: scheduler.data === true };
  },

  async detail(id: string): Promise<DropDetail> {
    const { data, error } = await dropRepository.detail(id);
    if (error) databaseError(error);
    if (!data) throw new NotFoundError('Drop was not found.', 'DROP_NOT_FOUND');
    const row = data as DropDetailRow;
    return {
      ...summary(row),
      members: row.drop_products.sort((a, b) => a.position - b.position).map(({ staged, product, product_id }) => ({
        productId: product_id, staged, product: mapSupabaseRowToProductItem(product),
      })),
    };
  },

  async change(change: Parameters<typeof dropRepository.change>[0]): Promise<string> {
    const { data, error } = await dropRepository.change(change);
    if (!error) return data as string;
    const known = changeErrors.get(error.message);
    if (known) throw known;
    return databaseError(error);
  },

  async releaseProduct(id: string): Promise<void> {
    const { error } = await dropRepository.releaseProduct(id);
    if (!error) return;
    const known = changeErrors.get(error.message);
    if (known) throw known;
    databaseError(error);
  },

  async active(): Promise<ActiveDrop> {
    const { data, error } = await dropRepository.active();
    if (error?.code === 'PGRST202') return null;
    if (error) databaseError(error);
    if (!data) return null;
    return { ...data, products: data.products.map(mapSupabaseRowToProductItem) };
  },
};
