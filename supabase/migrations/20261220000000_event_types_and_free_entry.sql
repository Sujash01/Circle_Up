begin;

alter table public.events
  add column is_free_entry boolean not null default false,
  add column entry_fee_paise integer,
  add constraint events_entry_fee_check check (
    entry_fee_paise is null or (entry_fee_paise > 0 and not is_free_entry)
  ),
  drop constraint events_type_check,
  add constraint events_type_check check (
    type in ('POP_UP', 'COMMUNITY', 'OFFLINE_SALE', 'COMMUNITY_EVENT', 'WORKSHOP', 'OTHER')
  );

commit;
