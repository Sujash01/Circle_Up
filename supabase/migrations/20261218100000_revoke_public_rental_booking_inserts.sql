begin;

drop policy if exists "Public can submit rental bookings" on public.rental_bookings;
revoke insert on table public.rental_bookings from public, anon, authenticated;

notify pgrst, 'reload schema';
commit;
