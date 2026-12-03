import { z } from 'zod';
import { productSchema } from './product.js';

const id = z.string().uuid();
const timestamp = z.string().datetime({ offset: true });
const rentalCategories = new Set(['rent', 'rental', 'rentals', 'rental-only']);

export function isDropRetailProduct(product: {
  productType?: string;
  status?: string;
  category: string;
  categories?: string[];
  deletedAt?: string | null;
}): boolean {
  return !product.deletedAt && product.status !== 'RENT' &&
    !rentalCategories.has((product.productType ?? '').toLowerCase()) &&
    ![product.category, ...(product.categories ?? [])].some((category) => rentalCategories.has(category.trim().toLowerCase()));
}

export const dropStatusSchema = z.enum(['DRAFT', 'SCHEDULED', 'ACTIVE', 'ARCHIVED']);
export const adminCatalogProductSchema = productSchema.extend({ dropStaged: z.boolean().optional() });
export const dropMemberSchema = z.object({ productId: id, staged: z.boolean() }).strict();
export const dropDraftSchema = z.object({
  name: z.string().trim().min(1).max(160),
  description: z.string().trim().max(4000).default(''),
  coverImage: z.string().trim().max(2048).url().refine((url) => /^https?:\/\//i.test(url), 'Use an HTTP or HTTPS image URL.').nullable().default(null),
  members: z.array(dropMemberSchema).max(100).refine(
    (members) => new Set(members.map((member) => member.productId)).size === members.length,
    'A product can only be added once.',
  ),
}).strict();
const revision = z.object({ version: z.number().int().positive() });
export const dropParamsSchema = z.object({ id }).strict();
export const dropUpdateSchema = dropDraftSchema.merge(revision).strict();
export const dropDeleteSchema = revision.strict();
export const dropPublishSchema = revision.extend({ expectedActiveId: id.nullable() }).strict();
export const dropScheduleSchema = revision.extend({ scheduledAt: timestamp }).strict();
export const dropSummarySchema = dropDraftSchema.omit({ members: true }).extend({
  id,
  status: dropStatusSchema,
  version: revision.shape.version,
  scheduledAt: timestamp.nullable(),
  publishedAt: timestamp.nullable(),
  archivedAt: timestamp.nullable(),
  scheduleError: z.string().nullable(),
});
export const dropDetailSchema = dropSummarySchema.extend({
  members: z.array(dropMemberSchema.extend({ product: productSchema })),
});
export const dropOverviewSchema = z.object({
  drops: z.array(dropSummarySchema),
  schedulingAvailable: z.boolean(),
});
export const activeDropSchema = dropSummarySchema.pick({
  id: true, name: true, description: true, coverImage: true,
}).extend({ products: z.array(productSchema) }).nullable();

export type DropDraft = z.infer<typeof dropDraftSchema>;
export type DropDetail = z.infer<typeof dropDetailSchema>;
export type DropSummary = z.infer<typeof dropSummarySchema>;
export type DropOverview = z.infer<typeof dropOverviewSchema>;
export type ActiveDrop = z.infer<typeof activeDropSchema>;
export type DropPublish = z.infer<typeof dropPublishSchema>;
export type DropSchedule = z.infer<typeof dropScheduleSchema>;
export type AdminCatalogProduct = z.infer<typeof adminCatalogProductSchema>;

