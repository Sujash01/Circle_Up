begin;

alter table public.products
  add column if not exists image_details jsonb not null default '[]'::jsonb;

alter table public.products
  drop constraint if exists products_image_details_array_check,
  add constraint products_image_details_array_check
    check (jsonb_typeof(image_details) = 'array');

commit;
