import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ServiceUnavailableError } from '../../src/errors/AppError.js';

const supabaseState = vi.hoisted(() => ({ result: { data: null as unknown, error: null as unknown }, from: vi.fn() }));
vi.mock('../../src/services/supabase.service.js', () => ({
  getSupabaseServiceClient: () => ({ from: supabaseState.from }),
}));

import { adminEventInputSchema, eventEntryLabel, eventTypeLabels } from '@circleup/shared';
import { eventRepository, mapEvent, toEventRow } from '../../src/repositories/event.repository.js';

describe('eventRepository', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const query = {
      select: vi.fn(() => query),
      order: vi.fn(async () => supabaseState.result),
    };
    supabaseState.from.mockReturnValue(query);
  });

  it('returns Supabase event failures as a service-unavailable error', async () => {
    supabaseState.result = { data: null, error: { message: 'connection refused' } };
    await expect(eventRepository.list(true)).rejects.toBeInstanceOf(ServiceUnavailableError);
    expect(supabaseState.from).toHaveBeenCalledWith('events');
  });

  it('preserves ordered photos and the independent cover while reading older events', () => {
    const first = '/test/first.jpg';
    const cover = '/test/cover.jpg';
    expect(mapEvent({ image_url: cover }).photoUrls).toEqual([cover]);
    expect(mapEvent({ image_url: cover, image_urls: [first, cover] })).toMatchObject({
      image: cover, photoUrls: [first, cover],
    });
    expect(toEventRow({ image: cover, photoUrls: [first, cover] })).toMatchObject({
      image_url: cover, image_urls: [first, cover],
    });
    expect(toEventRow({ photoUrls: [], image: '' })).toMatchObject({ image_url: '', image_urls: [] });
    expect(toEventRow({ title: 'Updated title' })).not.toHaveProperty('image_urls');
    expect(adminEventInputSchema.safeParse({
      title: 'Studio event', date: 'Saturday', location: 'Studio', description: '',
      image: cover, photoUrls: [first],
    }).success).toBe(false);
  });

  it.each(['COMMUNITY_EVENT', 'WORKSHOP', 'COMMUNITY', 'POP_UP', 'SALE', 'OFFLINE_SALE', 'OTHER'])(
    'round-trips %s with free entry independently of capacity',
    (type) => {
      const input = adminEventInputSchema.parse({
        title: 'Studio event', date: 'Saturday', location: 'Studio', description: '',
        type, isFreeEntry: true, capacity: 12,
      });
      expect(mapEvent(toEventRow(input))).toMatchObject({ type, isFreeEntry: true, capacity: 12 });
      expect(toEventRow({ isFreeEntry: false })).toMatchObject({ is_free_entry: false });
      expect(toEventRow({ title: 'Renamed' })).not.toHaveProperty('is_free_entry');
      expect(mapEvent({ type }).isFreeEntry).toBe(false);
    },
  );

  it('uses updated Sale label, Free Event label, Paid Event requirement, and parses date timings', () => {
    expect(eventTypeLabels.SALE).toBe('Sale');
    expect(eventTypeLabels.COMMUNITY_EVENT).toBe('Community Event');
    expect(eventEntryLabel(true, null)).toBe('Free Event');
    expect(toEventRow({ date: 'Saturday, 28 November 2026 · 11:00 AM - 6:00 PM' }).date).toBe('2026-11-28T05:30:00.000Z');
    expect(adminEventInputSchema.safeParse({
      title: 'Paid sale', date: 'Sunday · 2 PM', location: 'Studio', description: '',
      type: 'SALE', isFreeEntry: false,
    }).success).toBe(false);
  });

  it('preserves a paid fee through edits and clears it when admission changes', () => {
    const base = { title: 'Workshop', location: 'Studio', date: 'Saturday', description: '' };
    const paid = adminEventInputSchema.parse({ ...base, entryFeePaise: 12550 });
    const row = { ...toEventRow(paid), ...toEventRow({ title: 'Updated workshop' }) };
    const reopened = mapEvent(row);
    expect(eventEntryLabel(reopened.isFreeEntry === true, reopened.entryFeePaise)).toBe('Entry fee ₹125.50');
    expect(toEventRow({ isFreeEntry: true })).toMatchObject({ entry_fee_paise: null, is_free_entry: true });
    expect(toEventRow({ isFreeEntry: false, entryFeePaise: null })).toMatchObject({ entry_fee_paise: null, is_free_entry: false });
    for (const amount of [0, -1, 0.5, 2147483648]) {
      expect(adminEventInputSchema.safeParse({ ...base, entryFeePaise: amount }).success).toBe(false);
    }
    expect(adminEventInputSchema.safeParse({ ...paid, isFreeEntry: true }).success).toBe(false);
  });
});
