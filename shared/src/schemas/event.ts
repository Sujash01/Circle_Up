import { z } from 'zod';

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
  type: z.enum(['POP_UP', 'COMMUNITY', 'OFFLINE_SALE']).default('POP_UP'),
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
}).strict().superRefine(({ image, photoUrls }, ctx) => {
  if (photoUrls !== undefined && image && !photoUrls.includes(image)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['image'], message: 'Choose a cover from the event photos.' });
  }
});
export type AdminEventInput = z.input<typeof adminEventInputSchema>;

