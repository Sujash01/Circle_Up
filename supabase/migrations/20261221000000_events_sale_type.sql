-- Allow 'SALE' alongside legacy and community event types in public.events.
alter table public.events
  drop constraint if exists events_type_check,
  add constraint events_type_check check (
    type in ('POP_UP', 'COMMUNITY', 'SALE', 'OFFLINE_SALE', 'COMMUNITY_EVENT', 'WORKSHOP', 'OTHER')
  );
