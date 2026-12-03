/**
 * Drop Management integration test. Requires a disposable local PostgreSQL cluster
 * on port 55439 (override with CIRCLEUP_TEST_PGPORT). Uses a fresh temporary database.
 * To exercise the real worker, pass --pg-cron and start the cluster with pg_cron
 * preloaded, cron.database_name=circleup_drops_cron and cron.log_run=on.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const psql = process.env.CIRCLEUP_TEST_PSQL || 'psql';
const connection = ['-X', '-w', '-h', '127.0.0.1', '-p', process.env.CIRCLEUP_TEST_PGPORT || '55439',
  '-U', process.env.CIRCLEUP_TEST_PGUSER || 'postgres', '-v', 'ON_ERROR_STOP=1', '-qAt'];
const verifyCron = process.argv.includes('--pg-cron');
const db = verifyCron ? 'circleup_drops_cron' : 'circleup_drops_test_' + randomUUID().replaceAll('-', '');
const exec = promisify(execFile);
const run = async (database, ...args) => (await exec(psql, [...connection, '-d', database, ...args], { timeout: 20000 })).stdout.trim();
const sql = (statement) => run(db, '-c', statement);
const quote = (value) => value == null ? 'null' : "'" + String(value).replaceAll("'", "''") + "'";
const change = (action, id = null, version = null, payload = null, expected = null, scheduled = null) =>
  sql('set role service_role; select public.change_drop(' + [
    quote(action), quote(id), version ?? 'null', quote(payload && JSON.stringify(payload)), quote(expected), quote(scheduled),
  ].join(',') + ');');
const member = (productId, staged = false) => ({ productId, staged });
const draft = (name, members) => change('create', null, null, { name, members, description: '', coverImage: null });
const release = (id) => sql('set role service_role; select public.release_drop_product(' + quote(id) + ')');
const active = async () => JSON.parse(await sql("select coalesce(public.read_active_drop(), 'null'::jsonb);"));
const catalog = async () => JSON.parse(await sql("select jsonb_agg(name order by name) from public.storefront_curated_products where status = 'PUBLISHED';"));
const visible = async (source, role) => JSON.parse(await sql(
  'set role ' + role + "; select coalesce(jsonb_agg(name order by name), '[]') from public." + source,
));
const stableFields = async () => sql("select jsonb_agg(to_jsonb(p) - 'status' - 'drop_staged' order by id) from public.products p");
const shouldFail = (operation, pattern) => assert.rejects(operation, (error) => {
  assert.match(error.stderr ?? String(error), pattern);
  return true;
});

await run('postgres', '-c', 'create database ' + db);
try {
  await sql(`
    do $$ begin
      if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
      if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
      if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role bypassrls; end if;
    end $$;
    create table public.products (
      id uuid primary key default gen_random_uuid(),
      name text not null,
      status text not null,
      category text not null,
      categories text[] not null,
      product_type text not null,
      stock int not null,
      price bigint not null,
      variants jsonb not null default '[]',
      images text[] not null default '{}',
      measurements_data jsonb not null default '{}',
      deleted_at timestamptz
    );
    alter table public.products enable row level security;
    grant select on public.products to anon, authenticated;
    grant select, insert, update on public.products to service_role;
  `);
  await sql('alter table public.products alter column categories type jsonb using to_jsonb(categories)');
  await shouldFail(run(db, '-f', 'supabase/patches/production_drop_management.sql'), /categories must be text\[\] \(found jsonb\)/);
  await sql("alter table public.products alter column categories type text[] using '{}'::text[]");
  await run(db, '-f', 'supabase/patches/production_drop_management.sql');

  const add = (name, type, category, status = 'PUBLISHED', stock = 3, privateDraft = false, deleted = false) => sql(
    'set role service_role; insert into public.products (name, product_type, category, categories, status, stock, price, variants, drop_staged, deleted_at) values ('
    + [quote(name), quote(type), quote(category), 'array[' + quote(category) + ']', quote(status), stock, 249900,
      quote(JSON.stringify([{ id: name + '-sku', stock }])), privateDraft, deleted ? 'now()' : 'null'].join(',') + ') returning id;',
  );

  const thrift = await add('Thrift', 'Pre-Loved', 'footwear');
  const fresh = await add('Fresh', 'Fresh Find', 'accessories');
  const artisan = await add('Artisan', 'Handcrafted', 'handcrafted');
  const sold = await add('Sold', 'Pre-Loved', 'womens-upperwear', 'SOLD_OUT', 0);
  const staged = await add('Staged', 'Pre-Loved', 'accessories', 'DRAFT', 3, true);
  const hidden = await add('Hidden', 'Fresh Find', 'accessories', 'MISSING');
  const rental = await add('Rental', 'Rental', 'womens-one-piece', 'RENT');
  const rentedCategory = await add('Rental category', 'Pre-Loved', 'rentals');
  const archived = await add('Deleted', 'Pre-Loved', 'footwear', 'ARCHIVED');
  const deleted = await add('Timestamp deleted', 'Pre-Loved', 'footwear', 'PUBLISHED', 3, false, true);
  await add('Plain draft', 'Pre-Loved', 'footwear', 'DRAFT');
  await add('Under repair', 'Pre-Loved', 'footwear', 'NEED_ATTENTION');
  const removed = await add('Removed staging', 'Fresh Find', 'footwear', 'DRAFT', 6);
  const orphaned = await add('Deleted drop staging', 'Handcrafted', 'accessories', 'DRAFT', 4, true);
  await sql(`update public.products set images = array['https://example.test/piece.webp'],
    measurements_data = '{"width":"18 cm"}' where id in ('${removed}', '${orphaned}')`);
  const before = await stableFields();

  assert.equal(await active(), null);
  const initialPublic = ['Artisan', 'Fresh', 'Rental', 'Rental category', 'Sold', 'Thrift'];
  assert.deepEqual(await visible('storefront_curated_products', 'service_role'), initialPublic);
  assert.deepEqual(await visible('storefront_public_products', 'service_role'), initialPublic);
  assert.deepEqual(await visible('products', 'anon'), initialPublic);
  assert.deepEqual(await visible('products', 'authenticated'), initialPublic);
  assert.equal(await sql('select count(*) from public.drop_products'), '0');
  await shouldFail(sql(`set role service_role; update public.products set status = 'PUBLISHED' where id = '${staged}'`), /DROP_PRODUCT_STAGED/);
  await shouldFail(sql(`set role service_role; update public.products set drop_staged = false where id = '${staged}'`), /DROP_PRODUCT_STAGED/);
  await shouldFail(sql('set role anon; select public.read_active_drop();'), /permission denied/);
  await shouldFail(sql('set role authenticated; select * from public.drop_products;'), /permission denied/);
  await shouldFail(sql('set role service_role; select public.publish_due_drops();'), /permission denied/);
  await shouldFail(sql("set role service_role; update public.drops set status = 'ACTIVE';"), /permission denied/);

  for (const product of [rental, rentedCategory, hidden, archived, staged, deleted]) {
    await shouldFail(draft('Rejected', [member(product)]), /DROP_PRODUCT_UNAVAILABLE/);
  }
  assert.equal(await sql('select count(*) from public.drops'), '0');

  const statusAndStaging = (id) => sql(`select status || ':' || drop_staged from public.products where id = '${id}'`);
  const normalPublish = (id) => sql(`set role service_role; update public.products set status = 'PUBLISHED' where id = '${id}'`);
  await shouldFail(sql(`set role authenticated; select public.release_drop_product('${removed}')`), /permission denied/);
  await shouldFail(release(thrift), /DROP_PRODUCT_RELEASE_REQUIRES_DRAFT/);

  const removalDraft = await draft('Remove a staged product', [member(removed, true)]);
  assert.equal(await statusAndStaging(removed), 'DRAFT:true');
  await shouldFail(release(removed), /DROP_PRODUCT_IN_PENDING_DROP/);
  await change('update', removalDraft, 1, { name: 'Remove a staged product', description: '', coverImage: null, members: [] });
  assert.equal(await statusAndStaging(removed), 'DRAFT:true');
  await shouldFail(normalPublish(removed), /DROP_PRODUCT_STAGED/);

  const otherDraft = await draft('Another pending drop', [member(removed, true)]);
  await sql(`update public.drops set status = 'SCHEDULED', scheduled_at = now() + interval '1 hour' where id = '${otherDraft}'`);
  await shouldFail(release(removed), /DROP_PRODUCT_IN_PENDING_DROP/);
  await change('unschedule', otherDraft, 1);
  await change('delete', otherDraft, 2);
  assert.equal(await release(removed), removed);
  assert.equal(await release(removed), removed);
  assert.equal(await statusAndStaging(removed), 'DRAFT:false');
  assert.ok(!(await visible('products', 'anon')).includes('Removed staging'));
  await normalPublish(removed);
  assert.equal(await statusAndStaging(removed), 'PUBLISHED:false');
  assert.ok((await catalog()).includes('Removed staging'));

  const deletedDraft = await draft('Delete a draft with staged stock', [member(orphaned, true)]);
  await change('delete', deletedDraft, 1);
  assert.equal(await statusAndStaging(orphaned), 'DRAFT:true');
  await shouldFail(normalPublish(orphaned), /DROP_PRODUCT_STAGED/);
  assert.equal(await release(orphaned), orphaned);
  assert.equal(await statusAndStaging(orphaned), 'DRAFT:false');
  assert.ok(!(await visible('products', 'anon')).includes('Deleted drop staging'));
  await normalPublish(orphaned);
  assert.ok((await catalog()).includes('Deleted drop staging'));

  const first = await draft('First', [member(fresh), member(thrift), member(sold)]);
  assert.equal(await active(), null);
  assert.ok((await catalog()).includes('Thrift'));
  assert.equal(await sql(`select status from public.drops where id = '${first}'`), 'DRAFT');
  await change('update', first, 1, { name: 'First edited', description: '', coverImage: null,
    members: [member(thrift), member(sold), member(fresh)] });
  await shouldFail(change('publish', first, 1), /DROP_CHANGED/);
  await change('publish', first, 2);
  assert.deepEqual((await active()).products.map((product) => product.name), ['Thrift', 'Sold', 'Fresh']);
  assert.equal((await active()).products[1].stock, 0);
  assert.ok(!(await catalog()).includes('Thrift'));
  assert.ok((await visible('storefront_public_products', 'service_role')).includes('Thrift'));
  assert.ok((await visible('storefront_curated_products', 'service_role')).includes('Rental'));

  const second = await draft('Second', [member(artisan), member(fresh), member(staged, true)]);
  await shouldFail(draft('Conflicting staged draft', [member(staged, true)]), /DROP_PRODUCT_UNAVAILABLE/);
  await shouldFail(sql(`update public.products set status = 'PUBLISHED' where id = '${staged}'`), /DROP_PRODUCT_STAGED/);
  assert.ok(!(await catalog()).includes('Staged'));
  assert.equal(await sql(`select status from public.products where id = '${staged}'`), 'DRAFT');
  await change('publish', second, 1, null, first);
  assert.deepEqual((await active()).products.map((product) => product.name), ['Artisan', 'Fresh', 'Staged']);
  assert.equal(await sql(`select drop_staged from public.products where id = '${staged}'`), 'f');
  assert.equal(await sql(`select status from public.drops where id = '${first}'`), 'ARCHIVED');
  assert.equal(await sql(`select count(*) from public.drop_products where drop_id = '${first}'`), '3');
  assert.ok((await catalog()).includes('Thrift'));
  assert.ok(!(await catalog()).includes('Fresh'));
  await shouldFail(change('delete', first, 4), /DROP_IMMUTABLE/);
  await shouldFail(sql(`delete from public.products where id = '${thrift}'`), /foreign key constraint/);
  await sql(`set role service_role; update public.products set status = 'ARCHIVED' where id = '${thrift}'`);
  assert.ok(!(await visible('storefront_public_products', 'service_role')).includes('Thrift'));
  assert.equal(await sql(`select count(*) from public.drop_products where product_id = '${thrift}'`), '1');
  await sql(`update public.products set status = 'PUBLISHED' where id = '${thrift}'`);

  const bad = await draft('Will become hidden', [member(fresh)]);
  await sql(`update public.products set status = 'MISSING' where id = '${fresh}'`);
  await shouldFail(change('publish', bad, 1, null, second), /DROP_PRODUCT_UNAVAILABLE/);
  assert.deepEqual((await active()).products.map((product) => product.name), ['Artisan', 'Staged']);
  await sql(`update public.products set status = 'PUBLISHED' where id = '${fresh}'`);
  await change('delete', bad, 1);

  const scheduled = await draft('Scheduled', [member(thrift)]);
  const inFuture = await sql("select now() + interval '1 hour';");
  const schedulerAvailable = () => sql('set role service_role; select public.drop_scheduler_available()');
  assert.equal(await schedulerAvailable(), 'f');
  await shouldFail(change('schedule', scheduled, 1, null, null, inFuture), /DROP_SCHEDULER_UNAVAILABLE/);
  assert.equal(await sql(`select status from public.drops where id = '${scheduled}'`), 'DRAFT');

  if (verifyCron) {
    await sql('create extension pg_cron');
    const job = await sql('select public.register_drop_scheduler()');
    assert.equal(await schedulerAvailable(), 't');
    await sql(`select cron.alter_job(${job}, active := false)`);
    assert.equal(await schedulerAvailable(), 'f');
    await shouldFail(change('schedule', scheduled, 1, null, null, inFuture), /DROP_SCHEDULER_UNAVAILABLE/);
    await sql(`select cron.alter_job(${job}, active := true)`);
    const inPast = await sql("select now() - interval '1 hour'");
    await shouldFail(change('schedule', scheduled, 1, null, null, inPast), /DROP_SCHEDULE_IN_PAST/);

    const cancelled = await draft('Cancelled schedule', [member(fresh)]);
    await change('schedule', cancelled, 1, null, null, inFuture);
    await change('unschedule', cancelled, 2);
    assert.equal(await sql(`select status from public.drops where id = '${cancelled}' and scheduled_at is null`), 'DRAFT');

    const failingSchedule = await draft('Unavailable at launch', [member(fresh)]);
    await change('schedule', failingSchedule, 1, null, null, inFuture);
    await change('schedule', scheduled, 1, null, null, inFuture);
    assert.equal((await active()).id, second);

    // Let the registered minute job find both due drops. No direct worker call.
    await sql(`update public.products set status = 'ARCHIVED' where id = '${fresh}';
      update public.drops set scheduled_at = clock_timestamp() - interval '2 seconds' where id = '${failingSchedule}';
      update public.drops set scheduled_at = clock_timestamp() - interval '1 second' where id = '${scheduled}'`);
    const expiry = Date.now() + 85_000;
    while ((await active()).id !== scheduled && Date.now() < expiry) await delay(1500);
    assert.equal((await active()).id, scheduled);
    assert.equal(await sql(`select status || ':' || schedule_error from public.drops where id = '${failingSchedule}'`),
      'DRAFT:DROP_PRODUCT_UNAVAILABLE');
    assert.equal(await sql(`select status from public.drops where id = '${second}'`), 'ARCHIVED');
    assert.equal(await sql(`select status from cron.job_run_details where jobid = ${job} and status = 'succeeded' order by runid desc limit 1`),
      'succeeded');
    await sql(`update public.products set status = 'PUBLISHED' where id = '${fresh}'`);
    await sql(`select cron.unschedule(${job})`);
    console.log('The registered pg_cron job published the eligible drop and returned the failed drop to DRAFT.');
  } else {
    await change('publish', scheduled, 1, null, second);
    assert.equal((await active()).id, scheduled);
  }

  assert.ok((await catalog()).includes('Fresh'));
  assert.ok((await catalog()).includes('Artisan'));

  const raceA = await draft('Race A', [member(thrift)]);
  const raceB = await draft('Race B', [member(fresh)]);
  const race = await Promise.allSettled([
    change('publish', raceA, 1, null, scheduled),
    change('publish', raceB, 1, null, scheduled),
  ]);
  assert.equal(race.filter((result) => result.status === 'fulfilled').length, 1);
  assert.match(race.find((result) => result.status === 'rejected').reason.stderr, /DROP_ACTIVE_CHANGED/);
  assert.equal(await sql("select count(*) from public.drops where status = 'ACTIVE'"), '1');
  assert.equal(await stableFields(), before);
  console.log('Drop PostgreSQL integration passed (including explicit staging release, private drafts, and normal publication after removal or draft deletion).');
} finally {
  await run('postgres', '-c', 'drop database ' + db + (verifyCron ? ' with (force)' : ''));
}
