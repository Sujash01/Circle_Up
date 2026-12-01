-- Standalone production patch for product image metadata.
-- Safe to reapply after 20261217120000_product_image_framing.sql.
begin;

alter table public.products
  add column if not exists image_details jsonb not null default '[]'::jsonb;

do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_constraint
    where conrelid = 'public.products'::regclass
      and conname = 'products_image_details_array_check'
  ) then
    alter table public.products
      add constraint products_image_details_array_check
      check (jsonb_typeof(image_details) = 'array');
  end if;
end;
$$;

notify pgrst, 'reload schema';
commit;
