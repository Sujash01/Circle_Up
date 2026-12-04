import { getSupabaseServiceClient } from '../services/supabase.service.js';
import { ServiceUnavailableError, NotFoundError, ConflictError } from '../errors/AppError.js';
import type { StoreEvent } from '@circleup/shared';

export type EventRecord = Omit<StoreEvent, 'id' | 'capacity'> & {
  id?: string;
  slug?: string;
  capacity?: number | null;
  createdAt?: string;
  updatedAt?: string;
};

const slugify = (value: string) => value.trim().toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

function toTimestamp(label: string): string {
  if (/^\d{4}-\d\d-\d\dT/.test(label) && Number.isFinite(Date.parse(label))) {
    return new Date(label).toISOString();
  }
  const isoDateMatch = label.match(/(\d{4}-\d{2}-\d{2})(?:\s*[·•|,-]\s*(\d{1,2}(?::\d{2})?\s*[AP]M))?/i);
  if (isoDateMatch?.[1]) {
    const timePart = isoDateMatch[2] || '12:00 AM';
    const parsed = new Date(`${isoDateMatch[1]} ${timePart} GMT+0530`);
    if (Number.isFinite(parsed.getTime())) return parsed.toISOString();
  }
  const monthFirstMatch = label.match(/(?:^|,\s*)([A-Za-z]+\s+\d{1,2},\s+\d{4})(?:\s*[·•|,-]\s*(\d{1,2}(?::\d{2})?\s*[AP]M))?/i);
  if (monthFirstMatch?.[1]) {
    const dateTime = `${monthFirstMatch[1]} ${monthFirstMatch[2] || '12:00 AM'}`;
    const parsed = new Date(`${dateTime} GMT+0530`);
    if (Number.isFinite(parsed.getTime())) return parsed.toISOString();
  }
  const dayFirstMatch = label.match(/(?:^|,\s*)(\d{1,2}\s+[A-Za-z]+\s+\d{4})(?:\s*[·•|,-]\s*(\d{1,2}(?::\d{2})?\s*[AP]M))?/i);
  if (dayFirstMatch?.[1]) {
    const dateTime = `${dayFirstMatch[1]} ${dayFirstMatch[2] || '12:00 AM'}`;
    const parsed = new Date(`${dateTime} GMT+0530`);
    if (Number.isFinite(parsed.getTime())) return parsed.toISOString();
  }
  return '';
}

export function mapEvent(row: Record<string, unknown>): EventRecord {
  const cover = String(row.image_url || '');
  const gallery = Array.isArray(row.image_urls)
    ? row.image_urls.filter((url): url is string => typeof url === 'string' && url.length > 0)
    : [];
  const photoUrls = gallery.length ? gallery : cover ? [cover] : [];
  return {
    id: typeof row.id === 'string' ? row.id : undefined,
    title: String(row.title || ''), slug: typeof row.slug === 'string' ? row.slug : undefined,
    date: String(row.date_label || row.date || ''),
    location: String(row.location || ''), description: String(row.description || ''),
    image: photoUrls.includes(cover) ? cover : photoUrls[0] || '',
    photoUrls,
    isFreeEntry: row.is_free_entry === true,
    entryFeePaise: typeof row.entry_fee_paise === 'number' ? row.entry_fee_paise : null,
    type: row.type as EventRecord['type'], capacity: typeof row.capacity === 'number' ? row.capacity : undefined,
    registeredCount: typeof row.registered_count === 'number' ? row.registered_count : 0,
    isRegistrationOpen: typeof row.is_registration_open === 'boolean' ? row.is_registration_open : true,
    createdAt: typeof row.created_at === 'string' ? row.created_at : undefined,
    updatedAt: typeof row.updated_at === 'string' ? row.updated_at : undefined,
  };
}

export function toEventRow(input: Partial<EventRecord>) {
  const dateLabel = input.date;
  let date: string | undefined;
  if (dateLabel) date = toTimestamp(dateLabel);
  return {
    ...(input.title !== undefined ? { title: input.title.trim(), slug: slugify(input.title) } : {}),
    ...(dateLabel !== undefined ? { date: date || null, date_label: dateLabel } : {}),
    ...(input.location !== undefined ? { location: input.location.trim() } : {}),
    ...(input.description !== undefined ? { description: input.description } : {}),
    ...(input.photoUrls !== undefined
      ? { image_urls: input.photoUrls, image_url: input.image || input.photoUrls[0] || '' }
      : input.image !== undefined ? { image_url: input.image } : {}),
    ...(input.isFreeEntry !== undefined || input.entryFeePaise != null
      ? { is_free_entry: input.isFreeEntry === true } : {}),
    ...(input.entryFeePaise !== undefined || input.isFreeEntry
      ? { entry_fee_paise: input.entryFeePaise ?? null } : {}),
    ...(input.type !== undefined ? { type: input.type } : {}),
    ...(input.capacity !== undefined ? { capacity: input.capacity } : {}),
    ...(input.registeredCount !== undefined ? { registered_count: input.registeredCount } : {}),
    ...(input.isRegistrationOpen !== undefined ? { is_registration_open: input.isRegistrationOpen } : {}),
    updated_at: new Date().toISOString(),
  };
}

function fail(_error: unknown): never {
  throw new ServiceUnavailableError('Events are temporarily unavailable. Please try again later.', 'DATABASE_UNAVAILABLE');
}

export const eventRepository = {
  async list(publicOnly = false): Promise<EventRecord[]> {
    try {
      let query = getSupabaseServiceClient().from('events').select('*').order('date', { ascending: true });
      if (publicOnly) query = query.eq('is_registration_open', true);
      const { data, error } = await query;
      if (error) fail(error);
      return (data || []).map((row) => mapEvent(row as Record<string, unknown>));
    } catch (error) { fail(error); }
  },
  async get(id: string, publicOnly = true): Promise<EventRecord> {
    try {
      let query = getSupabaseServiceClient().from('events').select('*').eq('id', id);
      if (publicOnly) query = query.eq('is_registration_open', true);
      const { data, error } = await query.maybeSingle();
      if (error) fail(error);
      if (!data) throw new NotFoundError('Event not found.', 'EVENT_NOT_FOUND');
      return mapEvent(data);
    } catch (error) { if (error instanceof NotFoundError) throw error; fail(error); }
  },
  async create(input: Partial<EventRecord>): Promise<EventRecord> {
    try {
      const row = toEventRow(input);
      const { data, error } = await getSupabaseServiceClient().from('events').insert(row).select('*').single();
      if (error) fail(error);
      return mapEvent(data);
    } catch (error) { fail(error); }
  },
  async update(id: string, input: Partial<EventRecord>): Promise<EventRecord> {
    try {
      const { data, error } = await getSupabaseServiceClient().from('events').update(toEventRow(input)).eq('id', id).select('*').maybeSingle();
      if (error) fail(error);
      if (!data) throw new NotFoundError('Event not found.', 'EVENT_NOT_FOUND');
      return mapEvent(data);
    } catch (error) { if (error instanceof NotFoundError) throw error; fail(error); }
  },
  async delete(id: string): Promise<void> {
    try {
      const { data, error } = await getSupabaseServiceClient().from('events').delete().eq('id', id).select('id').maybeSingle();
      if (error) fail(error);
      if (!data) throw new NotFoundError('Event not found.', 'EVENT_NOT_FOUND');
    } catch (error) { if (error instanceof NotFoundError) throw error; fail(error); }
  },
  async register(eventId: string, input: { name: string; email: string; phone: string; notes?: string }) {
    try {
      const client = getSupabaseServiceClient();
      const normalizedEmail = input.email.trim().toLowerCase();

      // Attempt atomic database registration with capacity check and exclusive row lock
      const rpcResult = await client.rpc('register_for_event_atomic', {
        p_event_id: eventId,
        p_name: input.name.trim(),
        p_email: normalizedEmail,
        p_phone: input.phone.trim(),
        p_notes: input.notes?.trim() || '',
      });

      if (!rpcResult.error && rpcResult.data) {
        const data = rpcResult.data as Record<string, unknown>;
        return {
          id: String(data.id),
          eventId: String(data.eventId),
          eventTitle: String(data.eventTitle),
          name: String(data.name),
          email: String(data.email),
          phone: String(data.phone),
          notes: data.notes ? String(data.notes) : undefined,
          createdAt: String(data.createdAt),
        };
      }

      // If RPC failed due to domain business rule, translate error properly
      if (rpcResult.error) {
        const errMsg = rpcResult.error.message || '';
        if (errMsg.includes('EVENT_NOT_FOUND')) throw new NotFoundError('Event not found.', 'EVENT_NOT_FOUND');
        if (errMsg.includes('EVENT_REGISTRATION_CLOSED')) throw new ConflictError('Registration for this event is closed.', 'EVENT_REGISTRATION_CLOSED');
        if (errMsg.includes('EVENT_CAPACITY_REACHED')) throw new ConflictError('This event has reached full capacity.', 'EVENT_CAPACITY_REACHED');
        if (errMsg.includes('DUPLICATE_REGISTRATION') || rpcResult.error.code === '23505') {
          throw new ConflictError('A registration for this email has already been received for this event.', 'DUPLICATE_REGISTRATION');
        }
        // If the RPC does not exist (e.g. in legacy tests), fall back to table-level operations
      }

      const { data: event, error: eventError } = await client.from('events').select('id,title,capacity,registered_count,is_registration_open').eq('id', eventId).maybeSingle();
      if (eventError) fail(eventError);
      if (!event) throw new NotFoundError('Event not found.', 'EVENT_NOT_FOUND');
      if (!event.is_registration_open) throw new ConflictError('Registration for this event is closed.', 'EVENT_REGISTRATION_CLOSED');
      if (event.capacity && (event.registered_count || 0) >= event.capacity) {
        throw new ConflictError('This event has reached full capacity.', 'EVENT_CAPACITY_REACHED');
      }
      const { data: existing, error: duplicateError } = await client.from('event_registrations').select('id').eq('event_id', eventId).eq('email', normalizedEmail).limit(1);
      if (duplicateError) fail(duplicateError);
      if (existing?.length) throw new ConflictError('A registration for this email has already been received for this event.', 'DUPLICATE_REGISTRATION');
      const { data, error } = await client.from('event_registrations').insert({ event_id: eventId, name: input.name.trim(), email: normalizedEmail, phone: input.phone.trim(), notes: input.notes?.trim() || '' }).select('*').single();
      if (error) {
        if (error.code === '23505') throw new ConflictError('A registration for this email has already been received for this event.', 'DUPLICATE_REGISTRATION');
        fail(error);
      }
      return { id: data.id, eventId: data.event_id, eventTitle: event.title, name: data.name, email: data.email, phone: data.phone, notes: data.notes || undefined, createdAt: data.created_at };
    } catch (error) {
      if (error instanceof NotFoundError || error instanceof ConflictError) throw error;
      fail(error);
    }
  },
  async seedIfMissing(input: EventRecord): Promise<void> {
    try {
      const row = toEventRow(input);
      const { error } = await getSupabaseServiceClient().from('events').upsert({ ...row, slug: slugify(input.title) }, { onConflict: 'slug', ignoreDuplicates: true });
      if (error) fail(error);
    } catch (error) { fail(error); }
  },
};
