import { z } from 'zod';
import { formatPrice, moneyPaiseSchema } from './money.js';

export function eventEntryLabel(isFree: boolean, fee?: number | null): string {
  if (isFree) return 'Free Event';
  return fee && fee > 0 ? `Entry fee ${formatPrice(fee)}` : '';
}

export const eventTypeSchema = z.enum(['POP_UP', 'COMMUNITY', 'SALE', 'OFFLINE_SALE', 'COMMUNITY_EVENT', 'WORKSHOP', 'OTHER']);
export const eventTypeLabels: Record<z.infer<typeof eventTypeSchema>, string> = {
  COMMUNITY_EVENT: 'Community Event',
  SALE: 'Sale',
  WORKSHOP: 'Workshop',
  COMMUNITY: 'Community Swap Meet',
  POP_UP: 'Pop-Up Store',
  OFFLINE_SALE: 'Sale',
  OTHER: 'Other',
};

export const MAX_EVENT_PHOTOS = 10;
const eventPhotoUrlSchema = z.string().trim().min(1).max(2048).refine(
  (url) => /^https?:\/\/[^/\s]+/i.test(url) || (!url.includes(':') && !/^[\\/]{2}/.test(url)),
  'Use an HTTP image URL or an existing storefront asset path.',
);

export const eventPhotoUrlsSchema = z.array(eventPhotoUrlSchema)
  .max(MAX_EVENT_PHOTOS)
  .refine((urls) => new Set(urls).size === urls.length, 'Event photos must be unique.');

export const storeEventSchema = z.object({
  id: z.string(),
  title: z.string().min(1),
  date: z.string().min(1),
  location: z.string().min(1),
  description: z.string(),
  image: z.string().optional(),
  photoUrls: eventPhotoUrlsSchema.optional(),
  type: eventTypeSchema.default('POP_UP'),
  isFreeEntry: z.boolean().optional(),
  entryFeePaise: moneyPaiseSchema.positive().max(2147483647).nullable().optional(),
  capacity: z.number().int().positive().optional(),
  registeredCount: z.number().int().nonnegative().default(0),
  isRegistrationOpen: z.boolean().default(true),
});
export type StoreEvent = z.infer<typeof storeEventSchema>;

export const adminEventInputSchema = storeEventSchema.omit({ id: true }).extend({
  id: z.string().optional(),
  title: z.string().trim().min(1).max(200),
  date: z.string().trim().min(1).max(200),
  location: z.string().trim().min(1).max(300),
  description: z.string().max(10000),
  image: z.string().trim().max(2048).optional(),
  capacity: z.number().int().positive().nullable().optional(),
  registeredCount: z.number().int().nonnegative().optional(),
}).strict().superRefine(({ image, photoUrls, isFreeEntry, entryFeePaise }, ctx) => {
  if (isFreeEntry && entryFeePaise != null) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['entryFeePaise'], message: 'Free Event cannot have an entry fee.' });
  }
  if (isFreeEntry === false && entryFeePaise == null) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['entryFeePaise'], message: 'Paid Event requires a positive entry fee.' });
  }
  if (photoUrls !== undefined && image && !photoUrls.includes(image)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['image'], message: 'Choose a cover from the event photos.' });
  }
});
export type AdminEventInput = z.input<typeof adminEventInputSchema>;

