-- =============================================================================
-- CircleUp: Multi-Category Product Support (Non-Destructive Additive Migration)
-- =============================================================================
-- Safe to re-run (idempotent DDL + backfill only when categories is empty).
-- =============================================================================

alter table public.products
  add column if not exists categories text[] not null default '{}';

update public.products
set categories = array[category]
where (categories is null or cardinality(categories) = 0)
  and category is not null
  and length(trim(category)) > 0;

create index if not exists idx_products_categories_gin
  on public.products using gin (categories);
