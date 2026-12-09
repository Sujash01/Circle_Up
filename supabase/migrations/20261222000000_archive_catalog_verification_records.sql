begin;

do $$
declare
  target_serials text[] := array[
    'CU-054',
    'CU-053',
    'CU-052',
    'CU-051',
    'CU-TOUCH-MX4CLNFI',
    'CU-TOUCH-MX4CJTJ2',
    'CU-SMOKE-MX4CGP5Q'
  ];
  found_count integer;
begin
  select count(*)
    into found_count
    from public.products
   where serial_number = any(target_serials);

  if found_count <> cardinality(target_serials) then
    raise exception
      'Expected % highlighted verification products, found %. No products were archived.',
      cardinality(target_serials),
      found_count;
  end if;

  update public.products
     set status = 'ARCHIVED',
         updated_at = now()
   where serial_number = any(target_serials)
     and status <> 'ARCHIVED';
end;
$$;

commit;
