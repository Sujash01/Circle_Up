import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ServiceUnavailableError } from '../../src/errors/AppError.js';

const supabaseState = vi.hoisted(() => ({ result: { data: null as unknown, error: null as unknown }, from: vi.fn() }));
vi.mock('../../src/services/supabase.service.js', () => ({
  getSupabaseServiceClient: () => ({ from: supabaseState.from }),
}));

import { adminEventInputSchema } from '@circleup/shared';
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
});
