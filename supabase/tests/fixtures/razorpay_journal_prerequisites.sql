-- Only between 20261221 and 20261222 on an empty, disposable local replay.
-- Require explicit session opt-in. Never seed verification serials into a real catalog.
begin;
do $fixture$
begin
  if current_setting('circleup.disposable_journal_test', true) is distinct from 'on'
     or inet_server_addr() is distinct from inet '127.0.0.1'
     or exists(select from public.products)
     or exists(select from public.orders)
     or exists(select from public.admin_users) then
    raise exception 'Expected an empty, opted-in disposable loopback database';
  end if;
end;
$fixture$;

insert into public.products(serial_number,name,slug,price,category,status)
select serial,'Disposable catalog fixture',lower(serial),1000,'test','AVAILABLE'
from unnest(array[
  'CU-054','CU-053','CU-052','CU-051',
  'CU-TOUCH-MX4CLNFI','CU-TOUCH-MX4CJTJ2','CU-SMOKE-MX4CGP5Q'
]) as fixture(serial);

-- Non-login identity for the owner resolution assertions.
insert into public.admin_users(email,role,full_name,password_hash,is_active)
values ('journal-owner@example.invalid','owner','Journal fixture','disabled',true);
commit;
