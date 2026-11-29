-- Targeted follow-up to production_inventory_transaction_integrity.sql.
-- Removes the obsolete text-actor overload and refreshes PostgREST's function cache.
begin;

do $$
begin
  if to_regprocedure('public.admin_cancel_order(text,text,uuid,text)') is null then
    raise exception 'Expected admin_cancel_order(text,text,uuid,text) is not installed.';
  end if;

  if to_regprocedure('public.admin_cancel_order(text,text,text,text)') is not null then
    execute 'revoke all on function public.admin_cancel_order(text,text,text,text) from public, anon, authenticated, service_role';
    execute 'drop function public.admin_cancel_order(text,text,text,text)';
  end if;
end;
$$;

revoke all on function public.admin_cancel_order(text,text,uuid,text)
  from public, anon, authenticated;
grant execute on function public.admin_cancel_order(text,text,uuid,text)
  to service_role;

notify pgrst, 'reload schema';
commit;
