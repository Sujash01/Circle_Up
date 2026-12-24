-- Disposable SQL contract tests. Run only against the isolated local test database
-- after the migration chain, never against a hosted project.
begin;
select set_config('request.jwt.claim.role','service_role',true);

-- Check types as well as values. Missing keys must never pass via SQL NULL.
create function pg_temp.assert_rpc(r jsonb, identity_key text) returns void language plpgsql as $$
begin
  if jsonb_typeof(r) is distinct from 'object'
     or jsonb_typeof(r->identity_key) is distinct from 'string'
     or jsonb_typeof(r->'duplicate') is distinct from 'boolean'
     or not (r ?& array['caseId','reviewRevision']) then
    raise exception 'Invalid RPC response envelope (%)',identity_key;
  end if;
  if identity_key='caseId' then
    if r->'resolved' is distinct from 'true'::jsonb
       or jsonb_typeof(r->'reviewRevision') is distinct from 'number'
       or (r->>'status' in ('RESOLVED','REJECTED')) is not true then
      raise exception 'Invalid resolution response';
    end if;
    return;
  end if;
  if jsonb_typeof(r->'recorded') is distinct from 'boolean'
     or r->'recorded'=r->'duplicate'
     or jsonb_typeof(r->'associationState') is distinct from 'string'
     or jsonb_typeof(r->'reviewRequired') is distinct from 'boolean'
     or (r->'caseId'='null'::jsonb and r->'reviewRevision' is distinct from 'null'::jsonb)
     or (r->'caseId' is distinct from 'null'::jsonb and (jsonb_typeof(r->'caseId') is distinct from 'string'
          or jsonb_typeof(r->'reviewRevision') is distinct from 'number')) then
    raise exception 'Invalid observation response';
  end if;
  if (r->>'duplicate')::boolean and (
       jsonb_typeof(r->'observationState') is distinct from 'string'
       or jsonb_typeof(r->'currentAssociationMissing') is distinct from 'boolean'
       or r->'reviewCaseId' is distinct from r->'caseId'
       or not (r ? 'reviewCaseStatus')
       or jsonb_typeof(r->'reviewCaseStatus') not in ('null','string')) then
    raise exception 'Invalid retry response';
  end if;
end;
$$;

do $test$
declare
  o1 uuid; o2 uuid; o3 uuid; o4 uuid; o5 uuid; o6 uuid; po uuid; pi1 uuid; pi2 uuid; seeded_obs_id uuid;
  missing_closed_case uuid; missing_open_case uuid;
  fixture_product_id uuid; fixture_item_id uuid; fixture_reservation_id uuid;
  result jsonb; n integer; event_count integer; before_order jsonb; after_order jsonb; raised_collision boolean:=false;
  before_inventory jsonb; after_inventory jsonb;
  protected_table text; protected_function text; protected_privilege text; bind_source text; order_source text; payment_source text;
  binding_owner oid; resolution_owner oid;
  fp1 bytea:=decode(repeat('11',32),'hex'); fp2 bytea:=decode(repeat('22',32),'hex');
  admin_id uuid; reviewed bigint; constraint_hit text;
begin
  if public.razorpay_observation_storage_key('obs-v1-','known-vector',decode(repeat('11',32),'hex'))
 is distinct from 'obs-v1-f8970e5a49aee375b8adf92381c330a5c8ce8ff26a6f5437a8fddf8a331caf1f'
    or public.razorpay_observation_storage_key('conflict-v1-','known-vector',decode(repeat('11',32),'hex'))
 is distinct from 'conflict-v1-a6d30a794519d13cc1aa10f492d993ef2e3cc9f558a7e496411c6ba0132230b0' then
    raise exception 'Binary-safe observation key known vector mismatch';
  end if;
  if not (select relrowsecurity from pg_class where oid='public.razorpay_evidence_observations'::regclass)
    or has_table_privilege('anon','public.razorpay_evidence_observations','select')
    or has_table_privilege('authenticated','public.razorpay_review_cases','insert')
    or has_function_privilege('anon','public.razorpay_record_order_observation(text,text,text,text,bigint,text,text,text,text,bytea,text)','execute')
    then raise exception 'RLS/grant contract failed'; end if;
  if not exists(select from pg_indexes where schemaname='public' and indexname='uq_rzp_review_open_order')
    or not exists(select from pg_indexes where schemaname='public' and indexname='idx_rzp_evidence_payment_time')
    then raise exception 'Expected indexes are missing'; end if;
  if pg_get_indexdef('public.uq_orders_razorpay_order_id'::regclass) is distinct from
       'CREATE UNIQUE INDEX uq_orders_razorpay_order_id ON public.orders USING btree (razorpay_order_id) WHERE (razorpay_order_id IS NOT NULL)'
     or pg_get_indexdef('public.uq_orders_razorpay_payment_id'::regclass) is distinct from
       'CREATE UNIQUE INDEX uq_orders_razorpay_payment_id ON public.orders USING btree (razorpay_payment_id) WHERE (razorpay_payment_id IS NOT NULL)'
     or pg_get_indexdef('public.uq_payment_records_payment_id'::regclass) is distinct from
       'CREATE UNIQUE INDEX uq_payment_records_payment_id ON public.payment_records USING btree (payment_id)' then
    raise exception 'Dependency index definitions do not match the required contract';
  end if;
  if not public.razorpay_preflight_constraint_matches('public.orders'::regclass,'chk_orders_razorpay_mode',
       'check (((razorpay_mode is null) or (razorpay_mode = any (array[''test''::text, ''live''::text]))))')
     or not public.razorpay_preflight_constraint_matches('public.admin_users'::regclass,'admin_users_role_check',
       'check ((role = any (array[''owner''::text, ''staff''::text])))')
     or not public.razorpay_preflight_constraint_matches('public.activity_audit_logs'::regclass,'activity_audit_logs_actor_role_check',
       'check ((actor_role = any (array[''owner''::text, ''admin''::text, ''staff''::text, ''system''::text])))')
     or not public.razorpay_preflight_constraint_matches('public.activity_audit_logs'::regclass,'activity_audit_logs_action_check',
       'check ((action = any (array[''insert''::text, ''update''::text, ''delete''::text, ''status_change''::text, ''order_fulfilled''::text, ''order_refunded''::text, ''order_payment_verified''::text, ''order_status_update''::text, ''admin_login''::text, ''admin_logout''::text, ''change_password''::text, ''login''::text, ''logout''::text, ''admin_user_create''::text, ''admin_user_update''::text, ''admin_user_delete''::text, ''user_create''::text, ''user_update''::text, ''user_delete''::text, ''product_create''::text, ''product_update''::text, ''product_duplicate''::text, ''product_soft_delete''::text, ''product_restore''::text, ''product_permanent_delete''::text, ''product_bulk_publish''::text, ''product_bulk_unpublish''::text, ''product_bulk_archive''::text, ''product_bulk_changecategory''::text, ''product_bulk_delete''::text, ''coupon_create''::text, ''coupon_update''::text, ''coupon_delete''::text, ''event_create''::text, ''event_update''::text, ''event_delete''::text, ''rental_create''::text, ''rental_update''::text, ''rental_delete''::text, ''rental_booking_update''::text, ''settings_update''::text, ''media_upload''::text, ''media_delete''::text])))')
     or public.razorpay_preflight_constraint_matches('public.admin_users'::regclass,'admin_users_role_check',
       'check ((role = any (array[''owner''::text, ''admin''::text])))')
     or public.razorpay_preflight_constraint_matches('public.activity_audit_logs'::regclass,'activity_audit_logs_actor_role_check',
       'check ((actor_role = any (array[''owner''::text, ''admin''::text, ''system''::text])))')
     or public.razorpay_preflight_constraint_matches('public.activity_audit_logs'::regclass,'activity_audit_logs_action_check',
       'check ((action = any (array[''insert''::text, ''update''::text, ''delete''::text, ''status_change''::text])))')
     or not exists(select from pg_attribute where attrelid='public.admin_users'::regclass and attname='id'
       and atttypid='uuid'::regtype and attnotnull and not attisdropped)
     or not exists(select from pg_attribute where attrelid='public.activity_audit_logs'::regclass and attname='after_state'
       and atttypid='jsonb'::regtype and not attnotnull and not attisdropped)
     or has_table_privilege('service_role','public.payment_records','update')
     or has_table_privilege('service_role','public.payment_records','delete') then
    raise exception 'Exact mode constraint or owner/audit/payment table dependency contract failed';
  end if;
  -- A nested exception block rolls each incompatible schema fixture back before
  -- later fixtures are inserted. This exercises the exact preflight predicates,
  -- but is not a concurrent-session or migration-execution test.
  begin
    alter table public.orders drop constraint chk_orders_razorpay_mode;
    alter table public.orders add constraint chk_orders_razorpay_mode
      check (razorpay_mode is null or razorpay_mode in ('test','live','sandbox'));
    if public.razorpay_preflight_constraint_matches('public.orders'::regclass,'chk_orders_razorpay_mode',
        'check (((razorpay_mode is null) or (razorpay_mode = any (array[''test''::text, ''live''::text]))))') then
      raise exception 'Weakened mode constraint passed exact preflight comparison';
    end if;
    raise exception 'ROLLBACK_WEAK_MODE_PREFLIGHT_FIXTURE';
  exception when raise_exception then
    if sqlerrm is distinct from 'ROLLBACK_WEAK_MODE_PREFLIGHT_FIXTURE' then raise; end if;
  end;
  begin
    alter table public.activity_audit_logs alter column actor_email type varchar using actor_email::varchar;
    if public.razorpay_preflight_column_matches('public.activity_audit_logs'::regclass,'actor_email','text'::regtype,false) then
      raise exception 'Incompatible audit actor column passed exact preflight comparison';
    end if;
    raise exception 'ROLLBACK_AUDIT_TYPE_PREFLIGHT_FIXTURE';
  exception when raise_exception then
    if sqlerrm is distinct from 'ROLLBACK_AUDIT_TYPE_PREFLIGHT_FIXTURE' then raise; end if;
  end;
  if to_regprocedure('public.razorpay_resolve_review_case(uuid,uuid,text,text,text,jsonb,bytea)') is not null
    or has_function_privilege('service_role','public.razorpay_observation_retry(text,text,bytea,uuid,text,text,bigint,text,text,text,text,text,text,boolean)','execute')
    then raise exception 'Unexpected unversioned resolver or exposed internal retry helper'; end if;
  select proowner into binding_owner from pg_proc where oid='public.checkout_bind_razorpay(text,text,text)'::regprocedure;
  select proowner into resolution_owner from pg_proc where oid='public.razorpay_resolve_review_case(uuid,uuid,text,text,text,jsonb,bytea,bigint)'::regprocedure;
  if public.razorpay_preflight_owner_ready((select oid from pg_roles where rolname='anon'),'binding')
     or public.razorpay_preflight_owner_ready((select oid from pg_roles where rolname='anon'),'resolution')
     or not public.razorpay_preflight_owner_ready(binding_owner,'binding')
     or not public.razorpay_preflight_owner_ready(resolution_owner,'resolution') then
    raise exception 'Function-owner preflight accepted a restricted role or rejected an installed owner';
  end if;
  if not has_function_privilege('service_role','public.checkout_bind_razorpay(text,text,text)','execute')
     or not has_function_privilege('service_role','public.checkout_record_razorpay(text,text,text,bigint,text,text,text,text)','execute')
     or has_function_privilege('anon','public.razorpay_record_order_observation(text,text,text,text,bigint,text,text,text,text,bytea,text)','execute')
     or has_function_privilege('authenticated','public.razorpay_record_order_observation(text,text,text,text,bigint,text,text,text,text,bytea,text)','execute')
     or not has_function_privilege('service_role','public.razorpay_record_order_observation(text,text,text,text,bigint,text,text,text,text,bytea,text)','execute')
     or not has_function_privilege('service_role','public.razorpay_record_payment_observation(text,text,text,text,text,bigint,text,text,boolean,text,text,bytea)','execute')
     or not has_function_privilege('service_role','public.razorpay_resolve_review_case(uuid,uuid,text,text,text,jsonb,bytea,bigint)','execute') then
    raise exception 'Dependency or evidence RPC grants do not match the required contract';
  end if;
  if has_table_privilege('service_role','public.razorpay_provider_orders','insert')
    or has_table_privilege('service_role','public.razorpay_evidence_observations','update')
    or has_table_privilege('service_role','public.razorpay_review_cases','delete')
    or has_function_privilege('authenticated','public.razorpay_resolve_review_case(uuid,uuid,text,text,text,jsonb,bytea,bigint)','execute')
    or not has_function_privilege('service_role','public.razorpay_record_payment_observation(text,text,text,text,text,bigint,text,text,boolean,text,text,bytea)','execute')
    then raise exception 'Evidence table or RPC grant contract failed'; end if;
  foreach protected_table in array array['razorpay_provider_orders','razorpay_payment_identities','razorpay_evidence_observations',
      'razorpay_claimed_associations','razorpay_association_state_events','razorpay_review_cases','razorpay_review_case_events'] loop
    if not (select relrowsecurity from pg_class where oid=('public.'||protected_table)::regclass)
       then raise exception 'RLS is disabled for %',protected_table; end if;
    foreach protected_privilege in array array['select','insert','update','delete'] loop
      if has_table_privilege('service_role','public.'||protected_table,protected_privilege)
         or has_table_privilege('anon','public.'||protected_table,protected_privilege)
         or has_table_privilege('authenticated','public.'||protected_table,protected_privilege) then
        raise exception 'Unexpected direct privileges/RLS configuration for %',protected_table;
      end if;
    end loop;
  end loop;
  foreach protected_function in array array[
      'public.razorpay_record_order_observation(text,text,text,text,bigint,text,text,text,text,bytea,text)',
      'public.razorpay_record_payment_observation(text,text,text,text,text,bigint,text,text,boolean,text,text,bytea)',
      'public.razorpay_resolve_review_case(uuid,uuid,text,text,text,jsonb,bytea,bigint)'] loop
    if not has_function_privilege('service_role',protected_function,'execute')
       or has_function_privilege('anon',protected_function,'execute')
       or has_function_privilege('authenticated',protected_function,'execute') then
      raise exception 'Unexpected RPC execution grants for %',protected_function;
    end if;
  end loop;
  if has_function_privilege('service_role','public.razorpay_observation_storage_key(text,text,bytea)','execute')
     or has_function_privilege('service_role','public.razorpay_open_review(uuid,text,text,uuid,bytea)','execute')
     or has_function_privilege('service_role','public.razorpay_lock_orders(uuid[])','execute')
     or has_function_privilege('anon','public.razorpay_observation_storage_key(text,text,bytea)','execute')
     or has_function_privilege('authenticated','public.razorpay_observation_storage_key(text,text,bytea)','execute')
     or has_function_privilege('anon','public.razorpay_open_review(uuid,text,text,uuid,bytea)','execute')
     or has_function_privilege('authenticated','public.razorpay_open_review(uuid,text,text,uuid,bytea)','execute')
     or has_function_privilege('anon','public.razorpay_lock_orders(uuid[])','execute')
     or has_function_privilege('authenticated','public.razorpay_lock_orders(uuid[])','execute') then
    raise exception 'Internal helper RPC is directly executable by service_role';
  end if;

  insert into public.orders(order_number,customer_name,customer_email,total_amount,subtotal,status,payment_status,
    payment_method,razorpay_mode,is_payment_unresolved,is_reservation_held)
  values('ORD-JOURNAL-TEST-1','Journal Test','journal@example.invalid',1000,1000,'PENDING','PENDING','RAZORPAY','test',false,false)
  returning id into o1;
  insert into public.orders(order_number,customer_name,customer_email,total_amount,subtotal,status,payment_status,
    payment_method,razorpay_mode,is_payment_unresolved,is_reservation_held)
  values('ORD-JOURNAL-TEST-2','Journal Test','journal2@example.invalid',1000,1000,'PENDING','PENDING','RAZORPAY','test',false,false)
  returning id into o2;

  result:=public.razorpay_record_order_observation('test','ORD-JOURNAL-TEST-1','order_journal_1','ORD-JOURNAL-TEST-1',
    1000,'INR','created','CREATE_RESPONSE','same-key',fp1,'BIND_FAILED');
  perform pg_temp.assert_rpc(result,'evidenceId');
  if result->>'recorded' is distinct from 'true' or result->>'reviewRequired' is distinct from 'true' then raise exception 'Order observation/review failed'; end if;
  result:=public.razorpay_record_order_observation('test','ORD-JOURNAL-TEST-1','order_journal_1','ORD-JOURNAL-TEST-1',
    1000,'INR','created','CREATE_RESPONSE','same-key',fp1,'BIND_FAILED');
  perform pg_temp.assert_rpc(result,'evidenceId');
  if result->>'duplicate' is distinct from 'true' then raise exception 'Exact retry was not idempotent'; end if;
  result:=public.razorpay_record_order_observation('test','ORD-JOURNAL-TEST-1','order_journal_1','ORD-JOURNAL-TEST-1',
    1000,'INR','created','CREATE_RESPONSE','same-key',fp2,'BIND_FAILED');
  perform pg_temp.assert_rpc(result,'evidenceId');
  if result->>'associationState' is distinct from 'CONFLICT' then raise exception 'Changed fingerprint was not preserved as conflict'; end if;
  result:=public.razorpay_record_order_observation('test','ORD-JOURNAL-TEST-1','order_journal_1','ORD-JOURNAL-TEST-1',
    1000,'INR','created','CREATE_RESPONSE','same-key',fp1,'BIND_FAILED');
  perform pg_temp.assert_rpc(result,'evidenceId');
  if result->>'observationState' is distinct from 'CONSISTENT_CLAIM' or result->>'associationState' is distinct from 'CONFLICT'
      or result->>'reviewRequired' is distinct from 'true' or result->>'reviewCaseStatus' is distinct from 'OPEN' then
    raise exception 'Order retry did not distinguish historical from current association state';
  end if;
  if (select count(*) from public.razorpay_evidence_observations where mode='test' and original_observation_key='same-key') is distinct from 2
    then raise exception 'Original and conflict observations were not both preserved'; end if;
  result:=public.razorpay_record_order_observation('test','ORD-JOURNAL-TEST-1','order_journal_1','ORD-JOURNAL-TEST-1',
    1000,'INR','created','CREATE_RESPONSE','same-key',fp2,'BIND_FAILED');
  perform pg_temp.assert_rpc(result,'evidenceId');
  if result->>'duplicate' is distinct from 'true' then raise exception 'Repeated conflict fingerprint was not idempotent'; end if;
  result:=public.razorpay_record_order_observation('test','ORD-JOURNAL-TEST-1','order_journal_1','ORD-JOURNAL-TEST-1',
    1000,'INR','created','CREATE_RESPONSE','same-key',decode(repeat('33',32),'hex'),'BIND_FAILED');
  perform pg_temp.assert_rpc(result,'evidenceId');
  if result->>'associationState' is distinct from 'CONFLICT'
    or (select count(*) from public.razorpay_evidence_observations where mode='test' and original_observation_key='same-key') is distinct from 3
    then raise exception 'Third conflicting fingerprint was lost'; end if;

  begin
    insert into public.razorpay_provider_orders(mode,provider_order_id) values('test','order_journal_1');
    raise exception 'Provider identity uniqueness did not reject duplicate';
  exception when unique_violation then
    get stacked diagnostics constraint_hit=constraint_name;
    if constraint_hit is distinct from 'razorpay_provider_orders_mode_provider_order_id_key' then raise; end if;
  end;
  insert into public.razorpay_payment_identities(mode,payment_id) values('live','pay_journal_1');

  result:=public.razorpay_record_order_observation('test','ORD-JOURNAL-TEST-2','order_journal_1','ORD-JOURNAL-TEST-2',
    1000,'INR','created','RECEIPT_RECONCILIATION','cross-order',fp1,'RECONCILED');
  perform pg_temp.assert_rpc(result,'evidenceId');
  if result->>'associationState' is distinct from 'CONFLICT' then raise exception 'Cross-order provider claim was not conflicted'; end if;
  if (select count(*) from public.razorpay_review_cases where order_id in (o1,o2) and status='OPEN') is distinct from 2
    then raise exception 'Both orders must retain an open review case'; end if;
  if (select count(*) from public.razorpay_review_case_events where case_id in
       (select id from public.razorpay_review_cases where order_id=o1 and status='OPEN'))<2
    then raise exception 'New conflict reason was not appended to existing case'; end if;

  -- Exercise the CTE projection that previously collided with the PL/pgSQL variable.
  if not exists(select from public.razorpay_association_state_events e
      join public.razorpay_claimed_associations a on a.id=e.association_id
      where e.observation_id=(result->>'evidenceId')::uuid and a.claimed_order_id=o2
        and e.previous_state='CLAIMED' and e.next_state='CONFLICT') then
    raise exception 'Cross-order claim did not append the prior-to-conflict transition';
  end if;

  -- Different observations with the same reason and fingerprint each retain a case link.
  insert into public.orders(order_number,customer_name,customer_email,total_amount,subtotal,status,payment_status,
    payment_method,razorpay_mode,is_payment_unresolved,is_reservation_held)
  values('ORD-JOURNAL-REV-EVT','Journal RevEvt','revevt@example.invalid',1000,1000,'PENDING','PENDING','RAZORPAY','test',false,false)
  returning id into fixture_item_id;
  perform public.razorpay_record_order_observation('test','ORD-JOURNAL-REV-EVT','order_review_event','ORD-JOURNAL-REV-EVT',
    1000,'INR','created','CREATE_RESPONSE','same-fingerprint-a',fp1,'BIND_FAILED');
  perform public.razorpay_record_order_observation('test','ORD-JOURNAL-REV-EVT','order_review_event','ORD-JOURNAL-REV-EVT',
    1000,'INR','created','CREATE_RESPONSE','same-fingerprint-b',fp1,'BIND_FAILED');
  if (select count(*) from public.razorpay_review_case_events e join public.razorpay_review_cases c on c.id=e.case_id
      where c.order_id=fixture_item_id and e.reason='BIND_FAILED' and e.evidence_fingerprint=fp1
        and e.evidence_observation_id in (select id from public.razorpay_evidence_observations
          where original_observation_key in ('same-fingerprint-a','same-fingerprint-b'))) is distinct from 2 then
    raise exception 'Separate observations with matching fingerprints lost review-event linkage';
  end if;

  -- Distinct payment identities under one provider order remain separate observations.
  insert into public.razorpay_provider_orders(mode,provider_order_id) values('test','order_journal_pay') returning id into po;
  insert into public.razorpay_payment_identities(mode,payment_id) values('test','pay_journal_1') returning id into pi1;
  insert into public.razorpay_payment_identities(mode,payment_id) values('test','pay_journal_2') returning id into pi2;
  begin
    insert into public.razorpay_payment_identities(mode,payment_id) values('test','pay_journal_1');
    raise exception 'Payment identity uniqueness did not reject duplicate';
  exception when unique_violation then
    get stacked diagnostics constraint_hit=constraint_name;
    if constraint_hit is distinct from 'razorpay_payment_identities_mode_payment_id_key' then raise; end if;
  end;
  if pi1=pi2 then raise exception 'Distinct payment IDs collapsed'; end if;
  result:=public.razorpay_record_payment_observation('test','ORD-JOURNAL-TEST-1','order_journal_1','pay_journal_1',
    'order_journal_1',1000,'INR','captured',true,'CAPTURE_RECONCILIATION','pay-observation-1',fp1);
  perform pg_temp.assert_rpc(result,'observationId');
  if result->>'associationState' is distinct from 'CONFLICT' and result->>'associationState' is distinct from 'CLAIMED' then raise exception 'Unexpected payment state'; end if;
  result:=public.razorpay_record_payment_observation('test','ORD-JOURNAL-TEST-1','order_journal_1','pay_journal_2',
    'order_journal_1',1000,'INR','captured',true,'CAPTURE_RECONCILIATION','pay-observation-2',fp2);
  perform pg_temp.assert_rpc(result,'observationId');
  if result->>'observationId' is null then raise exception 'Second payment identity not recorded'; end if;

  -- Deterministically inject a normal storage-key collision for a payment observation.
  insert into public.razorpay_payment_identities(mode,payment_id) values('test','pay_collision_fixture') returning id into pi1;
  insert into public.razorpay_evidence_observations(mode,original_observation_key,storage_key,incoming_fingerprint,source,
    observation_kind,provider_order_identity_id,payment_identity_id,claimed_order_id,observed_provider_order_id,
    observed_payment_id,association_state,association_reason)
  values('test','collision-victim',public.razorpay_observation_storage_key('obs-v1-','collision-target',fp1),fp1,
    'CAPTURE_RECONCILIATION','PAYMENT',po,pi1,o1,'order_journal_pay','pay_collision_fixture','CONFLICT','TEST_COLLISION')
  returning id into seeded_obs_id;
  begin
    perform public.razorpay_record_payment_observation('test','ORD-JOURNAL-TEST-1','order_journal_1','pay_collision_target',
      'order_journal_1',1000,'INR','captured',true,'CAPTURE_RECONCILIATION','collision-target',fp1);
    raise exception 'Injected payment storage-key collision was accepted';
  exception when raise_exception then
    if sqlerrm='Injected payment storage-key collision was accepted'
      or sqlerrm is distinct from 'Unexpected payment observation storage-key collision' then raise; end if;
  end;
  if exists(select from public.razorpay_evidence_observations where original_observation_key='collision-target')
     or not exists(select from public.razorpay_evidence_observations where id=seeded_obs_id
       and original_observation_key='collision-victim') then
    raise exception 'Payment collision rollback lost evidence or left a partial observation';
  end if;

  -- Conflict-key collisions abort on the storage-key uniqueness constraint.
  insert into public.razorpay_payment_identities(mode,payment_id) values('test','pay_conflict_collision') returning id into pi1;
  insert into public.razorpay_evidence_observations(mode,original_observation_key,storage_key,incoming_fingerprint,source,
    observation_kind,provider_order_identity_id,payment_identity_id,claimed_order_id,observed_provider_order_id,
    observed_payment_id,association_state,association_reason)
  values('test','conflict-target',public.razorpay_observation_storage_key('obs-v1-','conflict-target',fp1),fp1,
    'CAPTURE_RECONCILIATION','PAYMENT',po,pi1,o1,'order_journal_pay','pay_conflict_collision','CLAIMED',null);
  insert into public.razorpay_evidence_observations(mode,original_observation_key,storage_key,incoming_fingerprint,source,
    observation_kind,provider_order_identity_id,payment_identity_id,claimed_order_id,observed_provider_order_id,
    observed_payment_id,association_state,association_reason)
  values('test','conflict-victim',public.razorpay_observation_storage_key('conflict-v1-','conflict-target',fp2),fp2,
    'CAPTURE_RECONCILIATION','PAYMENT',po,pi1,o1,'order_journal_pay','pay_conflict_collision','CONFLICT','INJECTED_COLLISION')
  returning id into seeded_obs_id;
  raised_collision:=false;
  begin
    perform public.razorpay_record_payment_observation('test','ORD-JOURNAL-TEST-1','order_journal_1','pay_conflict_collision',
      'order_journal_1',1000,'INR','captured',true,'CAPTURE_RECONCILIATION','conflict-target',fp2);
    raise exception 'Injected conflict storage-key collision was accepted';
  exception when unique_violation then
    get stacked diagnostics constraint_hit=constraint_name;
    if constraint_hit is distinct from 'razorpay_evidence_observations_mode_storage_key_key' then raise; end if;
    raised_collision:=true;
  end;
  if not raised_collision or not exists(select from public.razorpay_evidence_observations where id=seeded_obs_id)
     or exists(select from public.razorpay_evidence_observations where original_observation_key='conflict-target'
       and incoming_fingerprint=fp2) then
    raise exception 'Conflict-key collision did not abort atomically and preserve seeded evidence';
  end if;

  -- A previously consistent provider association transitions to conflict on a second order claim.
  insert into public.orders(order_number,customer_name,customer_email,total_amount,subtotal,status,payment_status,
    payment_method,razorpay_mode,is_payment_unresolved,is_reservation_held)
  values('ORD-JOURNAL-TEST-3','Journal Test','journal3@example.invalid',1000,1000,'PENDING','PENDING','RAZORPAY','test',false,true)
  returning id into o3;
  insert into public.products(serial_number,name,slug,price,stock,category)
    values('JOURNAL-RESERVATION','Journal reservation fixture','journal-reservation-fixture',1000,1,'test')
    returning id into fixture_product_id;
  insert into public.order_items(order_id,product_id,name,price,quantity)
    values(o3,fixture_product_id,'Journal reservation fixture',1000,1) returning id into fixture_item_id;
  insert into public.inventory_reservations(order_id,order_item_id,product_id,quantity,status)
    values(o3,fixture_item_id,fixture_product_id,1,'HELD') returning id into fixture_reservation_id;
  -- The repository trigger skips its ADJUSTMENT entry only when an order
  -- workflow has already recorded the linked movement. Model that established
  -- path here so the explicit RESERVE entry is not duplicated by the trigger.
  perform set_config('circleup.inventory_linked_movement',fixture_product_id::text,true);
  update public.products set stock=0 where id=fixture_product_id;
  perform set_config('circleup.inventory_linked_movement','',true);
  insert into public.inventory_movements(product_id,order_id,reservation_id,movement_type,quantity_delta,
      stock_before,stock_after,idempotency_key,reason)
    values(fixture_product_id,o3,fixture_reservation_id,'RESERVE',-1,1,0,
      'journal-reservation-fixture','Disposable held reservation fixture');
  if (select stock from public.products where id=fixture_product_id) is distinct from 0
     or (select status from public.inventory_reservations where id=fixture_reservation_id) is distinct from 'HELD'
     or (select count(*) from public.inventory_movements where product_id=fixture_product_id) is distinct from 2
     or (select count(*) from public.inventory_movements where reservation_id=fixture_reservation_id
         and movement_type='RESERVE' and stock_before=1 and stock_after=0 and quantity_delta=-1) is distinct from 1
     or (select coalesce(sum(quantity_delta),0) from public.inventory_movements where product_id=fixture_product_id) is distinct from 0 then
    raise exception 'Seeded held reservation fixture is not reconciled';
  end if;
  insert into public.orders(order_number,customer_name,customer_email,total_amount,subtotal,status,payment_status,
    payment_method,razorpay_mode,is_payment_unresolved,is_reservation_held)
  values('ORD-JOURNAL-TEST-4','Journal Test','journal4@example.invalid',1000,1000,'PENDING','PENDING','RAZORPAY','test',false,true)
  returning id into o4;
  perform public.razorpay_record_order_observation('test','ORD-JOURNAL-TEST-3','order_assoc_transition','ORD-JOURNAL-TEST-3',
    1000,'INR','created','CREATE_RESPONSE','assoc-first',fp1,'CREATED_UNBOUND');
  if (select association_state from public.razorpay_claimed_associations a join public.razorpay_provider_orders p
      on p.id=a.provider_order_identity_id where p.provider_order_id='order_assoc_transition' and a.claimed_order_id=o3) is distinct from 'CONSISTENT_CLAIM' then
    raise exception 'Initial provider association was not consistent';
  end if;
  result:=public.razorpay_record_order_observation('test','ORD-JOURNAL-TEST-4','order_assoc_transition','ORD-JOURNAL-TEST-4',
    1000,'INR','created','RECEIPT_RECONCILIATION','assoc-second',fp2,'RECONCILED');
  perform pg_temp.assert_rpc(result,'evidenceId');
  if result->>'associationState' is distinct from 'CONFLICT'
     or (select count(*) from public.razorpay_claimed_associations a join public.razorpay_provider_orders p
         on p.id=a.provider_order_identity_id where p.provider_order_id='order_assoc_transition' and a.association_state='CONFLICT') is distinct from 2
     or (select count(*) from public.razorpay_association_state_events e join public.razorpay_claimed_associations a on a.id=e.association_id
         join public.razorpay_provider_orders p on p.id=a.provider_order_identity_id
         where p.provider_order_id='order_assoc_transition' and e.next_state='CONFLICT') is distinct from 2
     or (select count(*) from public.razorpay_review_cases where order_id in (o3,o4) and status='OPEN') is distinct from 2 then
    raise exception 'Provider association conflict was not fully transitioned and reviewed';
  end if;

  -- With no authoritative payment ID, two captured payment IDs still conflict durably.
  update public.orders set razorpay_order_id='order_multi_capture' where id=o3;
  select jsonb_build_object(
    'order', (select jsonb_build_object('status',status,'payment_status',payment_status,'amount_paid_paise',amount_paid_paise,
      'razorpay_order_id',razorpay_order_id,'razorpay_payment_id',razorpay_payment_id,'is_payment_unresolved',is_payment_unresolved,
      'is_reservation_held',is_reservation_held) from public.orders where id=o3),
    'payments',(select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]'::jsonb) from public.payment_records x where x.order_id=o3),
    'reservations',(select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]'::jsonb) from public.inventory_reservations x where x.order_id=o3),
    'movements',(select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]'::jsonb) from public.inventory_movements x where x.order_id=o3),
    'fulfillments',(select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]'::jsonb) from public.fulfillments x where x.order_id=o3),
    'stock',(select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'stock',p.stock,'variants',p.variants) order by p.id),'[]'::jsonb)
      from public.products p)) into before_inventory;
  result:=public.razorpay_record_payment_observation('test','ORD-JOURNAL-TEST-3','order_multi_capture','pay_capture_one',
    'order_multi_capture',1000,'INR','captured',true,'CAPTURE_RECONCILIATION','capture-one',fp1);
  perform pg_temp.assert_rpc(result,'observationId');
  if result->>'associationState' is distinct from 'CONSISTENT_CLAIM' then raise exception 'First captured payment claim was not consistent'; end if;
  result:=public.razorpay_record_payment_observation('test','ORD-JOURNAL-TEST-3','order_multi_capture','pay_capture_two',
    'order_multi_capture',1000,'INR','captured',true,'CAPTURE_RECONCILIATION','capture-two',fp2);
  perform pg_temp.assert_rpc(result,'observationId');
  if result->>'associationState' is distinct from 'CONFLICT' or result->>'reviewRequired' is distinct from 'true'
     or not exists(select from public.razorpay_review_case_events e join public.razorpay_review_cases c on c.id=e.case_id
       where c.order_id=o3 and e.reason='MULTIPLE_CAPTURES')
     or (select association_state from public.razorpay_claimed_associations where provider_order_identity_id=
       (select id from public.razorpay_provider_orders where mode='test' and provider_order_id='order_multi_capture')
       and claimed_order_id=o3) is distinct from 'CONFLICT'
     or (select count(*) from public.razorpay_evidence_observations where claimed_order_id=o3
       and observed_payment_id in ('pay_capture_one','pay_capture_two')) is distinct from 2
     or (select razorpay_payment_id from public.orders where id=o3) is not null then
    raise exception 'Multiple captured IDs were not preserved and escalated';
  end if;
  select (select count(*) from public.razorpay_association_state_events e join public.razorpay_evidence_observations x on x.id=e.observation_id
      where x.original_observation_key in ('capture-one','capture-two'))
       +(select count(*) from public.razorpay_review_case_events e join public.razorpay_evidence_observations x on x.id=e.evidence_observation_id
      where x.original_observation_key in ('capture-one','capture-two')) into event_count;
  result:=public.razorpay_record_payment_observation('test','ORD-JOURNAL-TEST-3','order_multi_capture','pay_capture_one',
    'order_multi_capture',1000,'INR','captured',true,'CAPTURE_RECONCILIATION','capture-one',fp1);
  perform pg_temp.assert_rpc(result,'observationId');
  if result->>'observationState' is distinct from 'CONSISTENT_CLAIM' or result->>'associationState' is distinct from 'CONFLICT'
      or result->>'reviewRequired' is distinct from 'true' or result->>'reviewCaseStatus' is distinct from 'OPEN'
      or event_count is distinct from (select (select count(*) from public.razorpay_association_state_events e join public.razorpay_evidence_observations x on x.id=e.observation_id
        where x.original_observation_key in ('capture-one','capture-two'))
          +(select count(*) from public.razorpay_review_case_events e join public.razorpay_evidence_observations x on x.id=e.evidence_observation_id
        where x.original_observation_key in ('capture-one','capture-two')))
      or (select count(*) from public.razorpay_evidence_observations where original_observation_key in ('capture-one','capture-two')) is distinct from 2 then
    raise exception 'Payment retry did not distinguish historical from current association state';
  end if;
  if exists(select from public.payment_records where order_id=o3 and payment_id in ('pay_capture_one','pay_capture_two')) then
    raise exception 'Evidence-only capture observations inserted accepted payment rows';
  end if;
  select jsonb_build_object(
    'order', (select jsonb_build_object('status',status,'payment_status',payment_status,'amount_paid_paise',amount_paid_paise,
      'razorpay_order_id',razorpay_order_id,'razorpay_payment_id',razorpay_payment_id,'is_payment_unresolved',is_payment_unresolved,
      'is_reservation_held',is_reservation_held) from public.orders where id=o3),
    'payments',(select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]'::jsonb) from public.payment_records x where x.order_id=o3),
    'reservations',(select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]'::jsonb) from public.inventory_reservations x where x.order_id=o3),
    'movements',(select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]'::jsonb) from public.inventory_movements x where x.order_id=o3),
    'fulfillments',(select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]'::jsonb) from public.fulfillments x where x.order_id=o3),
    'stock',(select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'stock',p.stock,'variants',p.variants) order by p.id),'[]'::jsonb)
      from public.products p)) into after_inventory;
  if before_inventory is distinct from after_inventory then raise exception 'Evidence-only calls changed payment or inventory/fulfilment state'; end if;
  if (select status from public.inventory_reservations where id=fixture_reservation_id) is distinct from 'HELD'
     or (select stock from public.products where id=fixture_product_id) is distinct from 0
     or (select count(*) from public.inventory_movements where reservation_id=fixture_reservation_id and movement_type='RESERVE') is distinct from 1 then
    raise exception 'Seeded held reservation fixture was not preserved';
  end if;

  -- Sequential binding/evidence ordering exercises both sides of the shared lock protocol.
  insert into public.orders(order_number,customer_name,customer_email,total_amount,subtotal,status,payment_status,
    payment_method,razorpay_mode,is_payment_unresolved,is_reservation_held)
  values('ORD-JOURNAL-TEST-5','Journal Test','journal5@example.invalid',1000,1000,'PENDING','PENDING','RAZORPAY','test',false,false)
  returning id into o5;
  insert into public.orders(order_number,customer_name,customer_email,total_amount,subtotal,status,payment_status,
    payment_method,razorpay_mode,is_payment_unresolved,is_reservation_held)
  values('ORD-JOURNAL-TEST-6','Journal Test','journal6@example.invalid',1000,1000,'PENDING','PENDING','RAZORPAY','test',false,false)
  returning id into o6;
  -- Simulate a damaged/missing summary while retaining immutable evidence. Exact
  -- retry must expose unresolved current state and request review, not reuse the
  -- historical observation state as if it were still current.
  insert into public.razorpay_provider_orders(mode,provider_order_id)
    values('test','order_missing_summary') returning id into po;
  insert into public.razorpay_evidence_observations(mode,original_observation_key,storage_key,incoming_fingerprint,
      source,observation_kind,provider_order_identity_id,claimed_order_id,binding_outcome,observed_receipt,observed_provider_order_id,
      observed_amount_paise,observed_currency,observed_provider_status,association_state,association_reason)
    values('test','missing-summary',public.razorpay_observation_storage_key('obs-v1-','missing-summary',fp1),fp1,
      'CREATE_RESPONSE','ORDER',po,o6,'CREATED_UNBOUND','ORD-JOURNAL-TEST-6','order_missing_summary',1000,'INR','created',
      'CONSISTENT_CLAIM',null) returning id into seeded_obs_id;
  result:=public.razorpay_record_order_observation('test','ORD-JOURNAL-TEST-6','order_missing_summary','ORD-JOURNAL-TEST-6',
      1000,'INR','created','CREATE_RESPONSE','missing-summary',fp1,'CREATED_UNBOUND');
  perform pg_temp.assert_rpc(result,'evidenceId');
  if result->>'duplicate' is distinct from 'true' or result->>'observationState' is distinct from 'CONSISTENT_CLAIM'
     or result->>'associationState' is distinct from 'UNRESOLVED' or result->>'currentAssociationMissing' is distinct from 'true'
     or result->>'reviewRequired' is distinct from 'true' or result->>'reviewCaseStatus' is distinct from 'MISSING_ASSOCIATION'
     or result->>'reviewCaseId' is not null
     or (select count(*) from public.razorpay_evidence_observations where id=seeded_obs_id) is distinct from 1 then
    raise exception 'Missing current association summary fell back to historical state';
  end if;
  select id into strict admin_id from public.admin_users where role='owner' and is_active order by id limit 1;
  missing_closed_case:=public.razorpay_open_review(o6,'test','BIND_FAILED',seeded_obs_id,fp1);
  perform public.razorpay_resolve_review_case(missing_closed_case,admin_id,'close-fixture','ACKNOWLEDGE',
    'Reviewed fixture evidence','{}',fp1,1);
  result:=public.razorpay_record_order_observation('test','ORD-JOURNAL-TEST-6','order_missing_summary','ORD-JOURNAL-TEST-6',
    1000,'INR','created','CREATE_RESPONSE','missing-summary',fp1,'CREATED_UNBOUND');
  perform pg_temp.assert_rpc(result,'evidenceId');
  if result->>'reviewCaseStatus' is distinct from 'RESOLVED' or result->>'reviewCaseId' is distinct from missing_closed_case::text
     or result->>'currentAssociationMissing' is distinct from 'true' or result->>'reviewRequired' is distinct from 'true' then
    raise exception 'Missing association must retain closed history without creating a new review';
  end if;
  insert into public.razorpay_review_cases(order_id,mode,status)
    values(o6,'test','OPEN') returning id into missing_open_case;
  result:=public.razorpay_record_order_observation('test','ORD-JOURNAL-TEST-6','order_missing_summary','ORD-JOURNAL-TEST-6',
      1000,'INR','created','CREATE_RESPONSE','missing-summary',fp1,'CREATED_UNBOUND');
  perform pg_temp.assert_rpc(result,'evidenceId');
  if result->>'associationState' is distinct from 'UNRESOLVED' or result->>'reviewCaseStatus' is distinct from 'OPEN'
     or result->>'reviewCaseId' is distinct from missing_open_case::text or missing_closed_case is null then
    raise exception 'Missing association retry did not prefer a real OPEN case to closed history';
  end if;
  insert into public.razorpay_provider_orders(mode,provider_order_id)
    values('test','order_missing_payment_summary') returning id into po;
  insert into public.razorpay_payment_identities(mode,payment_id)
    values('test','pay_missing_payment_summary') returning id into pi1;
  insert into public.razorpay_evidence_observations(mode,original_observation_key,storage_key,incoming_fingerprint,
      source,observation_kind,provider_order_identity_id,payment_identity_id,claimed_order_id,observed_provider_order_id,
      observed_payment_id,observed_payment_order_id,observed_amount_paise,observed_currency,observed_provider_status,
      observed_captured,association_state,association_reason)
    values('test','missing-payment-summary',public.razorpay_observation_storage_key('obs-v1-','missing-payment-summary',fp2),
      fp2,'CAPTURE_RECONCILIATION','PAYMENT',po,pi1,o6,'order_missing_payment_summary','pay_missing_payment_summary',
      'order_missing_payment_summary',1000,'INR','captured',true,'CONSISTENT_CLAIM',null);
  select count(*) into n from public.razorpay_evidence_observations where original_observation_key='missing-payment-summary';
  result:=public.razorpay_record_payment_observation('test','ORD-JOURNAL-TEST-6','order_missing_payment_summary',
      'pay_missing_payment_summary','order_missing_payment_summary',1000,'INR','captured',true,
      'CAPTURE_RECONCILIATION','missing-payment-summary',fp2);
  perform pg_temp.assert_rpc(result,'observationId');
  if result->>'duplicate' is distinct from 'true' or result->>'observationState' is distinct from 'CONSISTENT_CLAIM'
     or result->>'associationState' is distinct from 'UNRESOLVED' or result->>'currentAssociationMissing' is distinct from 'true'
     or result->>'reviewRequired' is distinct from 'true' or result->>'reviewCaseStatus' is distinct from 'OPEN'
     or result->>'reviewCaseId' is distinct from missing_open_case::text
     or n is distinct from (select count(*) from public.razorpay_evidence_observations where original_observation_key='missing-payment-summary') then
    raise exception 'Payment retry misreported missing association or current review case';
  end if;
  select lower(prosrc) into bind_source from pg_proc
    where oid='public.checkout_bind_razorpay(text,text,text)'::regprocedure;
  select lower(prosrc) into order_source from pg_proc
    where oid='public.razorpay_record_order_observation(text,text,text,text,bigint,text,text,text,text,bytea,text)'::regprocedure;
  select lower(prosrc) into payment_source from pg_proc
    where oid='public.razorpay_record_payment_observation(text,text,text,text,text,bigint,text,text,boolean,text,text,bytea)'::regprocedure;
  if position('pg_advisory_xact_lock(hashtextextended(p_mode||'':provider-order:''||p_razorpay_order_id,0))' in bind_source)=0
     or position('pg_advisory_xact_lock(hashtextextended(p_mode||'':provider-order:''||p_provider_order_id,0))' in order_source)=0
     or position('pg_advisory_xact_lock(hashtextextended(p_mode||'':provider-order:''||p_provider_order_id,0))' in payment_source)=0
     or position('pg_advisory_xact_lock(hashtextextended(p_mode||'':provider-order:''||p_razorpay_order_id,0))' in bind_source)
        >=position('select id,razorpay_order_id into target_order_id,current_provider_id' in bind_source)
     or position('pg_advisory_xact_lock(hashtextextended(p_mode||'':provider-order:''||p_provider_order_id,0))' in payment_source)
        >=position('pg_advisory_xact_lock(hashtextextended(p_mode||'':payment:''||p_payment_id,0))' in payment_source)
     or position('pg_advisory_xact_lock(hashtextextended(p_mode||'':payment:''||p_payment_id,0))' in payment_source)
        >=position('select array_agg' in payment_source) then
    raise exception 'Binding/evidence provider identity lock expressions or lock-before-row/discovery order differ';
  end if;
  if position('pg_advisory_xact_lock(hashtextextended(p_mode||'':provider-order:''||p_provider_order_id,0))' in order_source)
        >=position('select array_agg' in order_source)
      or position('pg_advisory_xact_lock' in payment_source)>=position('select array_agg' in payment_source) then
    raise exception 'Binding and evidence RPC lock protocols differ or are ordered incorrectly';
  end if;
  if position('where razorpay_order_id=p_provider_order_id' in payment_source)=0
     or position('where razorpay_order_id=p_provider_order_id' in payment_source)>=position('perform public.razorpay_lock_orders(candidate_ids)' in payment_source)
     or position('unnest(candidate_ids)' in payment_source)<=position('select association_state into st' in payment_source) then
    raise exception 'Payment candidate discovery or all-candidate review path is incomplete';
  end if;
  if public.checkout_bind_razorpay('test','ORD-JOURNAL-TEST-5','order_bind_protocol') is not true then
    raise exception 'Authoritative provider binding failed';
  end if;
  -- Same-order/same-ID retries retain the original binding contract even after
  -- another order has submitted conflicting durable evidence for that ID.
  perform public.razorpay_record_order_observation('test','ORD-JOURNAL-TEST-6','order_bind_protocol','ORD-JOURNAL-TEST-6',
    1000,'INR','created','RECEIPT_RECONCILIATION','binding-conflict-fixture',fp1,'RECONCILED');
  if public.checkout_bind_razorpay('test','ORD-JOURNAL-TEST-5','order_bind_protocol') is not true then
    raise exception 'Legitimate same-order binding retry was rejected by foreign evidence';
  end if;
  result:=public.razorpay_record_order_observation('test','ORD-JOURNAL-TEST-6','order_bind_protocol','ORD-JOURNAL-TEST-6',
    1000,'INR','created','RECEIPT_RECONCILIATION','binding-first-evidence',fp1,'RECONCILED');
  perform pg_temp.assert_rpc(result,'evidenceId');
  if result->>'associationState' is distinct from 'CONFLICT'
     or (select count(*) from public.razorpay_review_cases where order_id in (o5,o6) and status='OPEN') is distinct from 2 then
    raise exception 'Evidence missed a prior authoritative provider binding';
  end if;
  perform public.razorpay_record_order_observation('test','ORD-JOURNAL-TEST-6','order_bind_after_evidence','ORD-JOURNAL-TEST-6',
    1000,'INR','created','CREATE_RESPONSE','evidence-first-binding',fp2,'CREATED_UNBOUND');
  begin
    perform public.checkout_bind_razorpay('test','ORD-JOURNAL-TEST-5','order_bind_after_evidence');
    raise exception 'Binding ignored an earlier conflicting evidence claim';
  exception when raise_exception then
    if sqlerrm='Binding ignored an earlier conflicting evidence claim'
      or sqlerrm is distinct from 'Provider binding conflicts with durable evidence' then raise; end if;
  end;
  if (select razorpay_order_id from public.orders where id=o5) is not distinct from 'order_bind_after_evidence' then
    raise exception 'Rejected binding changed the authoritative order ID';
  end if;
  begin
    perform public.checkout_bind_razorpay('test','ORD-JOURNAL-MISSING','order_missing_fixture');
    raise exception 'Missing-order binding unexpectedly succeeded';
  exception when raise_exception then
    if sqlerrm='Missing-order binding unexpectedly succeeded' or sqlerrm is distinct from 'Provider binding rejected' then raise; end if;
  end;

  -- A payment observation for one order must lock and review another order
  -- already authoritatively bound to the same provider order identity.
  insert into public.orders(order_number,customer_name,customer_email,total_amount,subtotal,status,payment_status,
    payment_method,razorpay_mode,is_payment_unresolved,is_reservation_held)
  values('ORD-JOURNAL-CAND-1','Journal Cand','cand@example.invalid',1000,1000,'PENDING','PENDING','RAZORPAY','test',false,false)
  returning id into fixture_item_id;
  if public.checkout_bind_razorpay('test','ORD-JOURNAL-CAND-1','order_payment_candidate') is not true then
    raise exception 'Could not seed authoritative payment candidate';
  end if;
  result:=public.razorpay_record_payment_observation('test','ORD-JOURNAL-TEST-2','order_payment_candidate',
    'pay_candidate_conflict','order_payment_candidate',1000,'INR','captured',true,'CAPTURE_RECONCILIATION',
    'payment-candidate-conflict',fp1);
  perform pg_temp.assert_rpc(result,'observationId');
  if result->>'associationState' is distinct from 'CONFLICT' or result->>'reviewRequired' is distinct from 'true'
     or (select count(*) from public.razorpay_review_case_events e join public.razorpay_review_cases c on c.id=e.case_id
       where c.order_id in (fixture_item_id,o2) and e.reason='PAYMENT_ASSOCIATION_CONFLICT'
         and e.evidence_observation_id=(result->>'observationId')::uuid) is distinct from 2 then
    raise exception 'Authoritative provider order candidate did not receive durable conflict review';
  end if;
  result:=public.razorpay_record_payment_observation('test','ORD-JOURNAL-CAND-1','order_payment_candidate',
    'pay_candidate_owner','order_payment_candidate',1000,'INR','captured',true,'CAPTURE_RECONCILIATION',
    'payment-candidate-owner',fp2);
  perform pg_temp.assert_rpc(result,'observationId');
  if result->>'associationState' is distinct from 'CONFLICT' or result->>'reviewRequired' is distinct from 'true'
     or (select count(*) from public.razorpay_review_case_events e join public.razorpay_review_cases c on c.id=e.case_id
       where c.order_id in (fixture_item_id,o2) and e.reason='PAYMENT_ASSOCIATION_CONFLICT'
         and e.evidence_observation_id=(result->>'observationId')::uuid) is distinct from 2
     or (select count(*) from public.razorpay_association_state_events e join public.razorpay_claimed_associations a on a.id=e.association_id
       where a.provider_order_identity_id=(select id from public.razorpay_provider_orders
         where mode='test' and provider_order_id='order_payment_candidate') and e.next_state='CONFLICT')<2 then
    raise exception 'Payment evidence missed a foreign journal claim for an already-bound provider order';
  end if;

  select jsonb_build_object('status',status,'payment_status',payment_status,'razorpay_order_id',razorpay_order_id,
    'razorpay_payment_id',razorpay_payment_id,'amount_paid_paise',amount_paid_paise,'is_reservation_held',is_reservation_held)
    into before_order from public.orders where id=o1;
  select count(*) into n from public.payment_records where order_id=o1;
  result:=public.razorpay_record_payment_observation('test','ORD-JOURNAL-TEST-1','order_journal_1','pay_bad',
    'order_wrong',999,'USD','failed',false,'CAPTURE_RECONCILIATION','bad-payment',fp1);
  perform pg_temp.assert_rpc(result,'observationId');
  if result->>'associationState' is distinct from 'CONFLICT'
     or not exists(select from public.razorpay_evidence_observations
       where id=(result->>'observationId')::uuid and association_state='UNRESOLVED') then
    raise exception 'Mismatched observation downgraded an existing conflict or lost its history';
  end if;
  result:=public.razorpay_record_payment_observation('test','ORD-JOURNAL-TEST-1','order_mismatch_only','pay_mismatch_only',
    'order_wrong',999,'USD','failed',false,'CAPTURE_RECONCILIATION','mismatch-only',fp1);
  perform pg_temp.assert_rpc(result,'observationId');
  if result->>'associationState' is distinct from 'UNRESOLVED'
     or not exists(select from public.razorpay_association_state_events
       where observation_id=(result->>'observationId')::uuid and previous_state is null and next_state='UNRESOLVED')
     or not exists(select from public.razorpay_review_case_events
       where evidence_observation_id=(result->>'observationId')::uuid and reason='PAYMENT_EVIDENCE_MISMATCH') then
    raise exception 'Unresolved payment evidence must retain its state, transition and review';
  end if;
  select jsonb_build_object('status',status,'payment_status',payment_status,'razorpay_order_id',razorpay_order_id,
    'razorpay_payment_id',razorpay_payment_id,'amount_paid_paise',amount_paid_paise,'is_reservation_held',is_reservation_held)
    into after_order from public.orders where id=o1;
  if before_order is distinct from after_order or n is distinct from (select count(*) from public.payment_records where order_id=o1)
    then raise exception 'Evidence-only RPC changed financial/order state'; end if;
  if exists(select from public.inventory_movements where order_id in (o1,o2))
    then raise exception 'Evidence-only RPC wrote inventory movements'; end if;

  -- Resolution requires active owner. Matching retries are idempotent and audit commits with it.
  select id into admin_id from public.admin_users where role='owner' and is_active limit 1;
  if admin_id is null then raise exception 'Disposable SQL test requires an active owner fixture'; end if;
  if admin_id is not null then
    select id,revision into strict po,reviewed from public.razorpay_review_cases where order_id=o1 and status='OPEN';
    result:=public.razorpay_resolve_review_case(po,admin_id,'resolution-1','ACKNOWLEDGE','Evidence reviewed and retained.',
      jsonb_build_object('fixture',true),fp1,reviewed);
    perform pg_temp.assert_rpc(result,'caseId');
    if result->>'resolved' is distinct from 'true' then raise exception 'Owner resolution failed'; end if;
    result:=public.razorpay_resolve_review_case(po,admin_id,'resolution-1','ACKNOWLEDGE','Evidence reviewed and retained.',
      jsonb_build_object('fixture',true),fp1,reviewed);
    perform pg_temp.assert_rpc(result,'caseId');
    if result->>'duplicate' is distinct from 'true' then raise exception 'Resolution retry not idempotent'; end if;
    if not exists(select from public.activity_audit_logs where table_name='RazorpayReview' and record_id=po::text)
      then raise exception 'Resolution audit row missing'; end if;
    -- The resolved case and newly opened case coexist; exact retry must select
    -- the OPEN case as current without duplicating observation/event rows.
    perform public.razorpay_record_order_observation('test','ORD-JOURNAL-TEST-1','order_after_resolution','ORD-JOURNAL-TEST-1',
      1000,'INR','created','CREATE_RESPONSE','after-resolution-open',fp2,'BIND_FAILED');
    select id into fixture_reservation_id from public.razorpay_review_cases
      where order_id=o1 and status='OPEN' order by opened_at desc,id desc limit 1;
    select count(*) into n from public.razorpay_evidence_observations where original_observation_key='after-resolution-open';
    result:=public.razorpay_record_order_observation('test','ORD-JOURNAL-TEST-1','order_after_resolution','ORD-JOURNAL-TEST-1',
      1000,'INR','created','CREATE_RESPONSE','after-resolution-open',fp2,'BIND_FAILED');
    perform pg_temp.assert_rpc(result,'evidenceId');
    if result->>'duplicate' is distinct from 'true' or result->>'reviewCaseStatus' is distinct from 'OPEN'
       or result->>'reviewCaseId' is distinct from fixture_reservation_id::text
       or n is distinct from (select count(*) from public.razorpay_evidence_observations where original_observation_key='after-resolution-open') then
      raise exception 'Retry did not prefer the current OPEN case over closed history';
    end if;
  end if;
end;
$test$;

-- A payment identity shared across two authoritative bindings conflicts both
-- current summaries. The initial observation remains a historical fact.
do $shared_payment$
declare
  first_order uuid; second_order uuid; first_obs uuid; second_obs uuid;
  r jsonb; retry jsonb; before_counts bigint[]; after_counts bigint[];
  fp_a bytea := decode(repeat('ab',32),'hex');
  fp_b bytea := decode(repeat('cd',32),'hex');
begin
  insert into public.orders(order_number,customer_name,customer_email,total_amount,subtotal,status,payment_status,
    payment_method,razorpay_mode,is_payment_unresolved,is_reservation_held,razorpay_order_id)
  select 'ORD-SHARED-'||suffix,'Synthetic','shared@example.invalid',1000,1000,'PENDING','PENDING',
    'RAZORPAY','test',false,false,'order_shared_'||suffix from unnest(array['A','B']) as fixtures(suffix);
  select id into strict first_order from public.orders where order_number='ORD-SHARED-A';
  select id into strict second_order from public.orders where order_number='ORD-SHARED-B';

  r:=public.razorpay_record_payment_observation('test','ORD-SHARED-A','order_shared_A','pay_shared_identity',
    'order_shared_A',1000,'INR','captured',true,'CAPTURE_RECONCILIATION','shared-a',fp_a);
  perform pg_temp.assert_rpc(r,'observationId');
  first_obs:=(r->>'observationId')::uuid;
  if r->>'associationState' is distinct from 'CONSISTENT_CLAIM' then raise exception 'Initial claim inconsistent'; end if;
  r:=public.razorpay_record_payment_observation('test','ORD-SHARED-B','order_shared_B','pay_shared_identity',
    'order_shared_B',1000,'INR','captured',true,'CAPTURE_RECONCILIATION','shared-b',fp_b);
  perform pg_temp.assert_rpc(r,'observationId');
  second_obs:=(r->>'observationId')::uuid;
  if r->>'associationState' is distinct from 'CONFLICT' or r->>'reviewRequired' is distinct from 'true'
    or (select count(*) from public.razorpay_evidence_observations
        where id in (first_obs,second_obs) and observed_payment_id='pay_shared_identity') is distinct from 2
    or (select count(*) from public.razorpay_payment_identities where mode='test' and payment_id='pay_shared_identity') is distinct from 1
    or (select count(*) from public.razorpay_claimed_associations
        where claimed_order_id in (first_order,second_order) and association_state='CONFLICT') is distinct from 2
    or (select count(distinct c.order_id) from public.razorpay_review_case_events e
        join public.razorpay_review_cases c on c.id=e.case_id
        where c.order_id in (first_order,second_order) and c.status='OPEN'
          and e.evidence_observation_id=second_obs and e.reason='PAYMENT_ASSOCIATION_CONFLICT') is distinct from 2
    then raise exception 'Shared payment requires two durable conflicts and review links'; end if;

  if (select count(*) from public.razorpay_association_state_events e
      join public.razorpay_claimed_associations a on a.id=e.association_id
      where e.observation_id=second_obs and e.next_state='CONFLICT'
        and ((a.claimed_order_id=first_order and e.previous_state='CONSISTENT_CLAIM')
          or (a.claimed_order_id=second_order and e.previous_state is null))) is distinct from 2
    or not exists(select from public.razorpay_association_state_events
      where observation_id=first_obs and previous_state is null and next_state='CONSISTENT_CLAIM')
    then raise exception 'Shared payment transition history lost'; end if;

  select array[(select count(*) from public.razorpay_evidence_observations),
    (select count(*) from public.razorpay_association_state_events),
    (select count(*) from public.razorpay_review_case_events)] into before_counts;
  retry:=public.razorpay_record_payment_observation('test','ORD-SHARED-A','order_shared_A','pay_shared_identity',
    'order_shared_A',1000,'INR','captured',true,'CAPTURE_RECONCILIATION','shared-a',fp_a);
  perform pg_temp.assert_rpc(retry,'observationId');
  if retry->>'duplicate' is distinct from 'true' or retry->>'observationState' is distinct from 'CONSISTENT_CLAIM'
    or retry->>'associationState' is distinct from 'CONFLICT' or retry->>'reviewCaseStatus' is distinct from 'OPEN'
    or (retry->>'observationId')::uuid is distinct from first_obs then raise exception 'Original retry lost conflict'; end if;
  retry:=public.razorpay_record_payment_observation('test','ORD-SHARED-B','order_shared_B','pay_shared_identity',
    'order_shared_B',1000,'INR','captured',true,'CAPTURE_RECONCILIATION','shared-b',fp_b);
  perform pg_temp.assert_rpc(retry,'observationId');
  select array[(select count(*) from public.razorpay_evidence_observations),
    (select count(*) from public.razorpay_association_state_events),
    (select count(*) from public.razorpay_review_case_events)] into after_counts;
  if retry->>'duplicate' is distinct from 'true' or retry->>'associationState' is distinct from 'CONFLICT'
    or retry->>'reviewCaseId' is distinct from r->>'caseId'
    or (retry->>'observationId')::uuid is distinct from second_obs or before_counts is distinct from after_counts
    or exists(select from public.payment_records where order_id in (first_order,second_order))
    then raise exception 'Shared payment retry changed evidence or accepted a payment'; end if;
end;
$shared_payment$;

-- Standalone local lifecycle fixture, separate from all evidence-only assertions.
do $fulfillment$
declare
  src text; oid_order uuid; product uuid; item uuid; reservation uuid; shipment uuid;
begin
  select replace(prosrc,chr(13),'') into strict src from pg_proc
    where oid='public.inventory_guard_fulfillment()'::regprocedure;
  if position('where id = new.order_id for update' in src)=0
    or position('inventory_fulfillment_payment_verified(new.order_id)' in src)=0
    or position('inventory_fulfillment_reservations_valid(new.order_id)' in src)=0
    or length(src)-length(replace(src,'update public.inventory_reservations','')) is distinct from length('update public.inventory_reservations') then
    raise exception 'Fulfillment trigger definition drifted';
  end if;
  insert into public.orders(order_number,customer_name,customer_email,total_amount,subtotal,status,payment_status,
    payment_method,razorpay_mode,is_payment_unresolved,is_reservation_held,razorpay_order_id)
    values ('ORD-SHIP-TEST','Fixture','shipping@example.invalid',1000,1000,'PENDING','PENDING',
      'RAZORPAY','test',false,false,'order_ship_test') returning id into oid_order;
  insert into public.products(serial_number,name,slug,price,stock,category)
    values('SHIP-TEST','Shipping fixture','shipping-fixture',1000,1,'test') returning id into product;
  insert into public.order_items(order_id,product_id,name,price,quantity)
    values(oid_order,product,'Shipping fixture',1000,1) returning id into item;
  insert into public.inventory_reservations(order_id,order_item_id,product_id,quantity,status)
    values(oid_order,item,product,1,'HELD') returning id into reservation;
  perform set_config('circleup.inventory_linked_movement',product::text,true);
  update public.products set stock=0 where id=product;
  perform set_config('circleup.inventory_linked_movement','',true);
  insert into public.inventory_movements(product_id,order_id,reservation_id,movement_type,quantity_delta,
    stock_before,stock_after,idempotency_key,reason)
    values(product,oid_order,reservation,'RESERVE',-1,1,0,'reserve:'||reservation,'Shipping fixture');
  begin
    insert into public.fulfillments(order_id,status) values(oid_order,'PACKED');
    raise exception 'Unpaid packing allowed';
  exception when check_violation then
    if sqlerrm is distinct from 'Fulfillment requires a confirmed order and fully verified payment evidence' then raise; end if;
  end;
  -- Synthetic database evidence only. No network calls.
  perform public.checkout_record_razorpay('test','order_ship_test','pay_ship_test',1000,
    'payment.captured',null,'ORD-SHIP-TEST',null);
  insert into public.fulfillments(order_id,status) values(oid_order,'PACKED') returning id into shipment;
  if (select status from public.inventory_reservations where id=reservation) is distinct from 'HELD' then
    raise exception 'Packing consumed inventory early';
  end if;
  begin
    update public.inventory_reservations set status='CONSUMED' where id=reservation;
    update public.fulfillments set status='SHIPPED',shipped_at=now() where id=shipment;
    raise exception 'Shipment with invalid reservation allowed';
  exception when check_violation then
    if sqlerrm is distinct from 'Fulfillment requires a confirmed order and fully verified payment evidence' then raise; end if;
  end;
  update public.fulfillments set status='SHIPPED',shipped_at=now() where id=shipment;
  if (select status from public.inventory_reservations where id=reservation) is distinct from 'CONSUMED' then
    raise exception 'Verified shipment failed to consume reservation';
  end if;
end;
$fulfillment$;

-- Full row comparisons also catch changes to markers, timestamps and revisions.
create function pg_temp.journal_snapshot() returns jsonb language sql as $$
  select jsonb_build_array(
    (select jsonb_agg(t order by id) from public.orders t),
    (select jsonb_agg(t order by id) from public.razorpay_provider_orders t),
    (select jsonb_agg(t order by id) from public.razorpay_payment_identities t),
    (select jsonb_agg(t order by id) from public.razorpay_evidence_observations t),
    (select jsonb_agg(t order by id) from public.razorpay_claimed_associations t),
    (select jsonb_agg(t order by id) from public.razorpay_association_state_events t),
    (select jsonb_agg(t order by id) from public.razorpay_review_cases t),
    (select jsonb_agg(t order by id) from public.razorpay_review_case_events t),
    (select jsonb_agg(t order by id) from public.activity_audit_logs t))
$$;

-- Positional vectors allow one argument at a time to be replaced without dynamic SQL.
create function pg_temp.invoke_journal(kind text,a text[]) returns jsonb language plpgsql as $$
declare r jsonb;
begin
  case kind
    when 'order' then
      r:=public.razorpay_record_order_observation(a[1],a[2],a[3],a[4],a[5]::bigint,a[6],a[7],a[8],a[9],decode(a[10],'hex'),a[11]);
      perform pg_temp.assert_rpc(r,'evidenceId');
    when 'payment' then
      r:=public.razorpay_record_payment_observation(a[1],a[2],a[3],a[4],a[5],a[6]::bigint,a[7],a[8],a[9]::boolean,a[10],a[11],decode(a[12],'hex'));
      perform pg_temp.assert_rpc(r,'observationId');
    when 'resolve' then
      r:=public.razorpay_resolve_review_case(a[1]::uuid,a[2]::uuid,a[3],a[4],a[5],a[6]::jsonb,decode(a[7],'hex'),a[8]::bigint);
      perform pg_temp.assert_rpc(r,'caseId');
  end case;
  return r;
end;
$$;

create function pg_temp.expect_rejection(kind text,a text[],expected_state text,expected_reason text)
returns void language plpgsql as $$
declare before_rows jsonb:=pg_temp.journal_snapshot(); rejected boolean:=false;
begin
  begin
    perform pg_temp.invoke_journal(kind,a);
  exception when invalid_parameter_value or insufficient_privilege or raise_exception then
    if sqlstate is distinct from expected_state or sqlerrm is distinct from expected_reason then raise; end if;
    rejected:=true;
  end;
  if not rejected or before_rows is distinct from pg_temp.journal_snapshot() then
    raise exception 'Expected atomic rejection for % (%)',kind,expected_reason;
  end if;
end;
$$;

create function pg_temp.check_nulls(kind text,a text[],reason text,optional_position integer default 0)
returns void language plpgsql as $$
declare probe text[];
begin
  for i in 1..cardinality(a) loop
    continue when i=optional_position;
    probe:=a;
    probe[i]:=null;
    perform pg_temp.expect_rejection(kind,probe,'22023',reason);
  end loop;
end;
$$;

do $integrity$
declare
  actor uuid; other_owner uuid; inactive uuid; staff uuid; target uuid;
  a text[]; b text[]; decision text[]; probe text[]; entry record; entry_change record;
  first_result jsonb; conflict_result jsonb; r jsonb; snapshot jsonb;
  case_id_value uuid; key_name text; fp_index int; key_index int;
  expected_status text; id_field text; constraint_hit text;
begin
  select id into strict actor from public.admin_users where role='owner' and is_active order by id limit 1;
  insert into public.admin_users(email,role,full_name,password_hash,is_active)
    values ('other-owner@example.invalid','owner','Second owner','disabled',true) returning id into other_owner;
  insert into public.admin_users(email,role,full_name,password_hash,is_active)
    values ('inactive@example.invalid','owner','Inactive owner','disabled',false) returning id into inactive;
  insert into public.admin_users(email,role,full_name,password_hash,is_active)
    values ('staff@example.invalid','staff','Staff member','disabled',true) returning id into staff;

  for entry in select * from (values ('order','ACKNOWLEDGE'),('payment','REJECT'),
                                      ('order','REJECT'),('payment','ACKNOWLEDGE')) as v(kind,action) loop
    key_name:=entry.kind||'_'||entry.action;
    insert into public.orders(order_number,customer_name,customer_email,total_amount,subtotal,status,
      payment_status,payment_method,razorpay_mode,is_payment_unresolved,is_reservation_held,razorpay_order_id)
      values('ORD-'||upper(entry.kind)||'-'||entry.action,'Retry fixture','retry@example.invalid',1000,1000,
        'PENDING','PENDING','RAZORPAY','test',false,false,'order_'||key_name) returning id into target;
    if entry.kind='order' then
      id_field:='evidenceId'; fp_index:=10; key_index:=9;
      a:=array['test','ORD-ORDER-'||entry.action,'order_'||key_name,'ORD-ORDER-'||entry.action,
        '1000','INR','created','CREATE_RESPONSE',key_name,repeat('aa',32),'BIND_FAILED'];
      -- Missing receipt is observable mismatch evidence, not a missing identity.
      perform pg_temp.check_nulls(entry.kind,a,'Invalid provider-order observation',4);
    else
      id_field:='observationId'; fp_index:=12; key_index:=11;
      a:=array['test','ORD-PAYMENT-'||entry.action,'order_'||key_name,'pay_'||key_name,
        'order_'||key_name,'1000','INR','captured','true','CAPTURE_RECONCILIATION',key_name,repeat('aa',32)];
      perform pg_temp.check_nulls(entry.kind,a,'Invalid payment observation');
    end if;

    for entry_change in select * from (values
      (1,'sandbox'),(2,'bad'),(3,'pay_wrong_prefix'),(key_index,'   '),(fp_index,'ff'),
      (case when entry.kind='order' then 5 else 6 end,'0'),
      (case when entry.kind='order' then 6 else 7 end,'12'),
      (case when entry.kind='order' then 7 else 8 end,'unknown'),
      (case when entry.kind='order' then 8 else 10 end,'unknown'),
      (case when entry.kind='order' then 11 else 4 end,'unknown')
    ) as v(pos,val) loop
      probe:=a; probe[entry_change.pos]:=entry_change.val;
      perform pg_temp.expect_rejection(entry.kind,probe,'22023',
        case when entry.kind='order' then 'Invalid provider-order observation' else 'Invalid payment observation' end);
    end loop;
    first_result:=pg_temp.invoke_journal(entry.kind,a);
    if entry.kind='order' then
      probe:=array['test',a[2],a[3],'pay_unused',a[3],'1000','INR','captured','true',
        'CAPTURE_RECONCILIATION',key_name,a[10]];
      perform pg_temp.expect_rejection('payment',probe,'22023','Observation retry identity mismatch');
    end if;
    b:=a; b[fp_index]:=repeat('bb',32);
    conflict_result:=pg_temp.invoke_journal(entry.kind,b);
    case_id_value:=(conflict_result->>'caseId')::uuid;
    if first_result->'recorded' is distinct from 'true'::jsonb or conflict_result->'recorded' is distinct from 'true'::jsonb
       or conflict_result->>'associationState' is distinct from 'CONFLICT'
       or conflict_result->id_field is not distinct from first_result->id_field or case_id_value is null then
      raise exception 'Primary and conflicting observations were not recorded separately';
    end if;

    foreach probe slice 1 in array array[a,b] loop
      snapshot:=pg_temp.journal_snapshot();
      r:=pg_temp.invoke_journal(entry.kind,probe);
      if r->'duplicate' is distinct from 'true'::jsonb or r->>'reviewCaseStatus' is distinct from 'OPEN'
         or r->>'associationState' is distinct from 'CONFLICT'
         or r->id_field is distinct from (case when probe=a then first_result else conflict_result end)->id_field
         or snapshot is distinct from pg_temp.journal_snapshot() then raise exception 'Open retry changed journal'; end if;
    end loop;

    for entry_change in select * from (values (2,'ORD-JOURNAL-TEST-2'),(3,'order_unused'),
      (4,'pay_unused'),(5,case when entry.kind='order' then '1001' else 'order_unused' end),
      (6,case when entry.kind='order' then 'USD' else '1001' end),
      (7,case when entry.kind='order' then 'paid' else 'USD' end),
      (8,case when entry.kind='order' then 'RECEIPT_RECONCILIATION' else 'failed' end),
      (case when entry.kind='order' then 11 else 9 end,case when entry.kind='order' then 'RECONCILED' else 'false' end),
      (case when entry.kind='order' then 11 else 10 end,case when entry.kind='order' then 'BIND_AMBIGUOUS' else 'SIGNED_WEBHOOK' end)
    ) as v(pos,val) loop
      probe:=a; probe[entry_change.pos]:=entry_change.val;
      perform pg_temp.expect_rejection(entry.kind,probe,'22023','Observation retry identity mismatch');
      probe:=b; probe[entry_change.pos]:=entry_change.val;
      perform pg_temp.expect_rejection(entry.kind,probe,'22023','Observation retry identity mismatch');
    end loop;

    decision:=array[case_id_value::text,actor::text,'decision-'||key_name,entry.action,
      'Owner reviewed evidence','{"fixture":true}',repeat('cc',32),conflict_result->>'reviewRevision'];
    begin
      update public.razorpay_review_cases set resolved_by=actor where id=case_id_value;
      raise exception 'Open case accepted resolution metadata';
    exception when check_violation then
      get stacked diagnostics constraint_hit=constraint_name;
      if constraint_hit is distinct from 'razorpay_review_resolution_shape' then raise; end if;
    end;
    perform pg_temp.check_nulls('resolve',decision,'Invalid resolution');
    for entry_change in select * from (values (3,'  '),(5,'short'),(6,'[]'),(8,'0')) as v(pos,val) loop
      probe:=decision; probe[entry_change.pos]:=entry_change.val;
      perform pg_temp.expect_rejection('resolve',probe,'22023','Invalid resolution');
    end loop;
    probe:=decision; probe[4]:='DELETE_EVIDENCE';
    perform pg_temp.expect_rejection('resolve',probe,'22023','Invalid resolution');
    probe:=decision; probe[7]:='aa';
    perform pg_temp.expect_rejection('resolve',probe,'22023','Invalid resolution');
    probe:=decision; probe[2]:=inactive::text;
    perform pg_temp.expect_rejection('resolve',probe,'42501','An active Owner is required');
    probe[2]:=staff::text;
    perform pg_temp.expect_rejection('resolve',probe,'42501','An active Owner is required');

    probe:=b; probe[key_index]:='new-'||key_name;
    r:=pg_temp.invoke_journal(entry.kind,probe);
    if (r->>'reviewRevision')::bigint is distinct from decision[8]::bigint+1 then
      raise exception 'New evidence did not advance case exactly once';
    end if;
    perform pg_temp.expect_rejection('resolve',decision,'P0001','REVIEW_REFRESH_REQUIRED');
    decision[8]:=r->>'reviewRevision';
    r:=pg_temp.invoke_journal('resolve',decision);
    expected_status:=case when entry.action='REJECT' then 'REJECTED' else 'RESOLVED' end;
    if r->>'status' is distinct from expected_status or r->'duplicate' is distinct from 'false'::jsonb then
      raise exception 'Wrong resolution';
    end if;
    begin
      update public.razorpay_review_cases set resolution_fingerprint=null where id=case_id_value;
      raise exception 'Terminal case accepted missing fingerprint';
    exception when check_violation then
      get stacked diagnostics constraint_hit=constraint_name;
      if constraint_hit is distinct from 'razorpay_review_resolution_shape' then raise; end if;
    end;
    snapshot:=pg_temp.journal_snapshot();
    r:=pg_temp.invoke_journal('resolve',decision);
    if r->'duplicate' is distinct from 'true'::jsonb or r->>'status' is distinct from expected_status
       or (select count(*) from public.activity_audit_logs where table_name='RazorpayReview'
         and record_id=case_id_value::text and actor_id=actor::text
         and after_state->>'reviewRevision'=decision[8]) is distinct from 1 then
      raise exception 'Resolution audit or exact decision retry failed';
    end if;
    foreach probe slice 1 in array array[a,b] loop
      r:=pg_temp.invoke_journal(entry.kind,probe);
      if r->'duplicate' is distinct from 'true'::jsonb or r->>'reviewCaseStatus' is distinct from expected_status
         or r->'reviewRequired' is distinct from 'false'::jsonb or r->>'reviewRevision' is distinct from decision[8]
         or r->>'observationState' is distinct from (case when probe=a then 'CONSISTENT_CLAIM' else 'CONFLICT' end)
         or r->id_field is distinct from (case when probe=a then first_result else conflict_result end)->id_field then
        raise exception 'Terminal observation retry lost history';
      end if;
    end loop;
    if snapshot is distinct from pg_temp.journal_snapshot() then raise exception 'Retry changed terminal journal'; end if;
    for entry_change in select * from (values (2,other_owner::text),(3,'different-key'),
      (4,case when entry.action='REJECT' then 'ACKNOWLEDGE' else 'REJECT' end),
      (5,'Changed justification'),(6,'{"fixture":false}'),(7,repeat('dd',32)),(8,'999')
    ) as v(pos,val) loop
      probe:=decision; probe[entry_change.pos]:=entry_change.val;
      perform pg_temp.expect_rejection('resolve',probe,'P0001','Review case has a conflicting resolution');
    end loop;
  end loop;

  -- A valid observation that would not itself open a case still changes an open review.
  insert into public.orders(order_number,customer_name,customer_email,total_amount,subtotal,status,
    payment_status,payment_method,razorpay_mode,is_payment_unresolved,is_reservation_held)
    values('ORD-ADDITIONAL','Additional fixture','extra@example.invalid',1000,1000,
      'PENDING','PENDING','RAZORPAY','test',false,false);
  a:=array['test','ORD-ADDITIONAL','order_extra','ORD-ADDITIONAL','1000','INR','created',
    'CREATE_RESPONSE','extra-first',repeat('01',32),'BIND_FAILED'];
  r:=pg_temp.invoke_journal('order',a);
  decision:=array[r->>'caseId',actor::text,'extra-resolution','ACKNOWLEDGE','Reviewed first event','{}',
    repeat('ac',32),r->>'reviewRevision'];
  a[9]:='corroborating'; a[10]:=repeat('02',32); a[11]:='RECONCILED';
  r:=pg_temp.invoke_journal('order',a);
  if r->>'reviewRevision' is distinct from '2' or r->>'caseId' is distinct from decision[1] then
    raise exception 'Open review missed corroborating evidence';
  end if;
  perform pg_temp.expect_rejection('resolve',decision,'P0001','REVIEW_REFRESH_REQUIRED');
  probe:=a; probe[4]:=null; probe[9]:='missing-receipt';
  r:=pg_temp.invoke_journal('order',probe);
  if r->>'associationState' is distinct from 'UNRESOLVED' then raise exception 'Missing receipt incorrectly accepted'; end if;
  if exists(select from public.razorpay_provider_orders p where p.provider_order_id='order_unused')
    or exists(select from public.razorpay_payment_identities i where i.payment_id='pay_unused') then
    raise exception 'Rejected identity left orphan records';
  end if;
end;
$integrity$;

-- Batch 2.2T regression coverage for R-04 (financial reconciliation) and R-14 (reservation protection).
do $reconciliation_and_release$
declare
  actor uuid;
  prod_id uuid;
  coupon_id uuid;
  ord_id uuid;
  item_id uuid;
  res_id uuid;
  tok uuid;
  tok_hash bytea;
  case_a uuid;
  case_b uuid;
  rev bigint;
  r jsonb;
  summary jsonb;
  before_snap jsonb;
  after_snap jsonb;
  fp_1 bytea := decode(repeat('51',32),'hex');
  fp_2 bytea := decode(repeat('52',32),'hex');
  fp_3 bytea := decode(repeat('53',32),'hex');
  fp_4 bytea := decode(repeat('54',32),'hex');
  rejected boolean;
  ship_id uuid;
  stock_before integer;
  stock_after integer;
  release_count integer;
begin
  select id into strict actor from public.admin_users where role='owner' and is_active order by id limit 1;

  -- Internal Batch 2.2T helpers must remain revoked from all API roles.
  if has_function_privilege('service_role','public.razorpay_has_open_review(uuid,text)','execute')
     or has_function_privilege('service_role','public.razorpay_order_has_blocking_association(uuid,text)','execute')
     or has_function_privilege('service_role','public.razorpay_order_has_blocking_release_evidence(uuid,text)','execute')
     or has_function_privilege('service_role','public.inventory_fulfillment_payment_verified(uuid)','execute')
     or has_function_privilege('anon','public.checkout_release_denied_creation(text,text,uuid,text,text,integer)','execute')
     or has_function_privilege('authenticated','public.checkout_release_denied_creation(text,text,uuid,text,text,integer)','execute')
     or not has_function_privilege('service_role','public.checkout_release_denied_creation(text,text,uuid,text,text,integer)','execute')
     or not has_function_privilege('service_role','public.admin_get_order_financial_summary(uuid)','execute') then
    raise exception 'Batch 2.2T helper/RPC privilege contract failed';
  end if;

  -- Reusable helper products and coupon for release protection snapshots.
  insert into public.products(serial_number,name,slug,price,stock,category)
    values('R14-PROD','R14 fixture','r14-fixture',1000,10,'test') returning id into prod_id;
  insert into public.coupons(code,discount_type,discount_value,usage_limit,usage_count,is_active)
    values('R14COUPON','FLAT',100,10,0,true) returning id into coupon_id;

  -- Helper cases 1-4: release must be blocked while preserving stock, reservations, ledger, coupons, and financial state.
  for i in 1..4 loop
    tok := gen_random_uuid();
    tok_hash := sha256(convert_to(tok::text,'UTF8'));
    insert into public.orders(order_number,customer_name,customer_email,total_amount,subtotal,discount_amount,
      promo_code,status,payment_status,payment_method,razorpay_mode,razorpay_creation_hash,
      is_payment_unresolved,is_reservation_held)
      values('ORD-R14-BLK-'||i,'R14 Test','r14-'||i||'@example.invalid',900,1000,100,'R14COUPON',
        'PENDING','PENDING','RAZORPAY','test',tok_hash,false,false) returning id into ord_id;
    insert into public.order_items(order_id,product_id,name,price,quantity)
      values(ord_id,prod_id,'R14 fixture',1000,1) returning id into item_id;
    insert into public.inventory_reservations(order_id,order_item_id,product_id,quantity,status)
      values(ord_id,item_id,prod_id,1,'HELD') returning id into res_id;
    select stock into stock_before from public.products where id=prod_id;
    perform set_config('circleup.inventory_linked_movement',prod_id::text,true);
    update public.products set stock=stock-1 where id=prod_id;
    perform set_config('circleup.inventory_linked_movement','',true);
    insert into public.inventory_movements(product_id,order_id,reservation_id,movement_type,quantity_delta,
      stock_before,stock_after,idempotency_key,reason)
      values(prod_id,ord_id,res_id,'RESERVE',-1,stock_before,stock_before-1,'reserve:'||res_id,'R14 reserve');
    insert into public.coupon_redemptions(coupon_id,coupon_code,order_id,order_number,customer_email,
      discount_paise,order_total_paise,redemption_status,eligible_product_ids,quota_consumed_at)
      values(coupon_id,'R14COUPON',ord_id,'ORD-R14-BLK-'||i,'r14-'||i||'@example.invalid',
        100,900,'ACTIVE',array[prod_id],now());
    update public.coupons set usage_count=usage_count+1 where id=coupon_id;

    if i=1 then
      -- 1. Created but unbound provider evidence
      perform public.razorpay_record_order_observation('test','ORD-R14-BLK-1','order_r14_1','ORD-R14-BLK-1',
        900,'INR','created','CREATE_RESPONSE','r14-created-unbound',fp_1,'CREATED_UNBOUND');
    elsif i=2 then
      -- 2. Binding failure followed by rejection
      r := public.razorpay_record_order_observation('test','ORD-R14-BLK-2','order_r14_2','ORD-R14-BLK-2',
        900,'INR','created','CREATE_RESPONSE','r14-bind-failed',fp_1,'BIND_FAILED');
      perform public.razorpay_resolve_review_case((r->>'caseId')::uuid,actor,'r14-rej-2','REJECT',
        'Owner rejected bind failure review','{}',fp_2,(r->>'reviewRevision')::bigint);
    elsif i=3 then
      -- 3. Ambiguous binding followed by rejection
      r := public.razorpay_record_order_observation('test','ORD-R14-BLK-3','order_r14_3','ORD-R14-BLK-3',
        900,'INR','created','CREATE_RESPONSE','r14-bind-ambig',fp_1,'BIND_AMBIGUOUS');
      perform public.razorpay_resolve_review_case((r->>'caseId')::uuid,actor,'r14-rej-3','REJECT',
        'Owner rejected ambiguous binding review','{}',fp_2,(r->>'reviewRevision')::bigint);
    elsif i=4 then
      -- 4. Payment evidence without authoritative binding
      perform public.razorpay_record_payment_observation('test','ORD-R14-BLK-4','order_r14_4','pay_r14_4',
        'order_r14_4',900,'INR','captured',true,'SIGNED_WEBHOOK','r14-pay-unbound',fp_1);
    end if;

    select jsonb_build_object(
      'order',(select to_jsonb(o) from public.orders o where o.id=ord_id),
      'stock',(select stock from public.products where id=prod_id),
      'reservations',(select jsonb_agg(to_jsonb(ir) order by ir.id) from public.inventory_reservations ir where ir.order_id=ord_id),
      'movements',(select jsonb_agg(to_jsonb(im) order by im.id) from public.inventory_movements im where im.order_id=ord_id),
      'coupon',(select usage_count from public.coupons where id=coupon_id),
      'redemptions',(select jsonb_agg(to_jsonb(cr) order by cr.id) from public.coupon_redemptions cr where cr.order_id=ord_id),
      'payments',(select coalesce(jsonb_agg(to_jsonb(pr) order by pr.id),'[]'::jsonb) from public.payment_records pr where pr.order_id=ord_id),
      'cases',(select coalesce(jsonb_agg(to_jsonb(rc) order by rc.id),'[]'::jsonb) from public.razorpay_review_cases rc where rc.order_id=ord_id)
    ) into before_snap;

    rejected := false;
    begin
      perform public.checkout_release_denied_creation('test','ORD-R14-BLK-'||i,tok,'ORD-R14-BLK-'||i,'AUTHENTICATION_FAILED',0);
    exception when raise_exception then
      if sqlerrm is distinct from 'Cannot release this payment reservation' then raise; end if;
      rejected := true;
    end;
    if not rejected then
      raise exception 'R-14 case % unexpectedly allowed automatic release',i;
    end if;

    select jsonb_build_object(
      'order',(select to_jsonb(o) from public.orders o where o.id=ord_id),
      'stock',(select stock from public.products where id=prod_id),
      'reservations',(select jsonb_agg(to_jsonb(ir) order by ir.id) from public.inventory_reservations ir where ir.order_id=ord_id),
      'movements',(select jsonb_agg(to_jsonb(im) order by im.id) from public.inventory_movements im where im.order_id=ord_id),
      'coupon',(select usage_count from public.coupons where id=coupon_id),
      'redemptions',(select jsonb_agg(to_jsonb(cr) order by cr.id) from public.coupon_redemptions cr where cr.order_id=ord_id),
      'payments',(select coalesce(jsonb_agg(to_jsonb(pr) order by pr.id),'[]'::jsonb) from public.payment_records pr where pr.order_id=ord_id),
      'cases',(select coalesce(jsonb_agg(to_jsonb(rc) order by rc.id),'[]'::jsonb) from public.razorpay_review_cases rc where rc.order_id=ord_id)
    ) into after_snap;

    -- 13. Rejected release preserves inventory, ledger, coupons, financial state, and review history.
    if before_snap is distinct from after_snap then
      raise exception 'R-14 case % rejected release mutated protected state',i;
    end if;
  end loop;

  -- 5. Existing unresolved journal review blocks release even if order scalar marker is null.
  tok := gen_random_uuid();
  tok_hash := sha256(convert_to(tok::text,'UTF8'));
  insert into public.orders(order_number,customer_name,customer_email,total_amount,subtotal,
    status,payment_status,payment_method,razorpay_mode,razorpay_creation_hash,
    is_payment_unresolved,is_reservation_held,razorpay_review_reason)
    values('ORD-R14-OPEN-ONLY','R14 Open','r14-open@example.invalid',1000,1000,
      'PENDING','PENDING','RAZORPAY','test',tok_hash,false,false,null) returning id into ord_id;
  insert into public.razorpay_review_cases(order_id,mode,status) values(ord_id,'test','OPEN');
  rejected := false;
  begin
    perform public.checkout_release_denied_creation('test','ORD-R14-OPEN-ONLY',tok,'ORD-R14-OPEN-ONLY','AUTHENTICATION_FAILED',0);
  exception when raise_exception then
    if sqlerrm is distinct from 'Cannot release this payment reservation' then raise; end if;
    rejected := true;
  end;
  if not rejected then
    raise exception 'Open journal review failed to block release';
  end if;

  -- 6, 14, 15. Successful capture with outstanding review preserves journal visibility and blocks fulfillment.
  insert into public.orders(order_number,customer_name,customer_email,total_amount,subtotal,
    status,payment_status,payment_method,razorpay_mode,razorpay_order_id,
    is_payment_unresolved,is_reservation_held)
    values('ORD-R04-CAP','R04 Cap','r04-cap@example.invalid',1000,1000,
      'PENDING','PENDING','RAZORPAY','test','order_r04_cap',false,false) returning id into ord_id;
  insert into public.order_items(order_id,product_id,name,price,quantity)
    values(ord_id,prod_id,'R04 cap item',1000,1) returning id into item_id;
  insert into public.inventory_reservations(order_id,order_item_id,product_id,quantity,status)
    values(ord_id,item_id,prod_id,1,'HELD') returning id into res_id;
  select stock into stock_before from public.products where id=prod_id;
  perform set_config('circleup.inventory_linked_movement',prod_id::text,true);
  update public.products set stock=stock-1 where id=prod_id;
  perform set_config('circleup.inventory_linked_movement','',true);
  insert into public.inventory_movements(product_id,order_id,reservation_id,movement_type,quantity_delta,
    stock_before,stock_after,idempotency_key,reason)
    values(prod_id,ord_id,res_id,'RESERVE',-1,stock_before,stock_before-1,'reserve:'||res_id,'R04 cap reserve');
  r := public.razorpay_record_order_observation('test','ORD-R04-CAP','order_r04_cap','ORD-R04-CAP',
    1000,'INR','created','CREATE_RESPONSE','r04-cap-open',fp_1,'BIND_FAILED');
  case_a := (r->>'caseId')::uuid;
  rev := (r->>'reviewRevision')::bigint;
  summary := public.admin_get_order_financial_summary(ord_id);
  if (summary->>'manualReconciliationRequired')::boolean is distinct from true
     or (summary->>'hasOpenJournalReview')::boolean is distinct from true
     or (summary->>'openReviewCaseCount')::integer is distinct from 1
     or (summary->>'fulfillmentBlocked')::boolean is distinct from true then
    raise exception 'R-04 opening review not reflected in financial summary';
  end if;
  r := public.checkout_record_razorpay('test','order_r04_cap','pay_r04_cap',1000,
    'payment.captured','evt_r04_cap_1','ORD-R04-CAP',null);
  if (r->>'fresh')::boolean is distinct from true
     or (r->>'requiresReview')::boolean is distinct from true
     or (select razorpay_review_reason from public.orders where id=ord_id) is distinct from 'UNCERTAIN'
     or (select payment_status from public.orders where id=ord_id) is distinct from 'PAID'
     or (select count(*) from public.payment_records where order_id=ord_id and payment_id='pay_r04_cap'
         and status='CAPTURED' and evidence_class='GATEWAY_VERIFIED' and not is_unresolved) is distinct from 1 then
    raise exception 'R-04 verified capture concealed review or failed to record payment';
  end if;
  summary := public.admin_get_order_financial_summary(ord_id);
  if (summary->>'manualReconciliationRequired')::boolean is distinct from true
     or (summary->>'confirmedPaymentPaise')::bigint is distinct from 1000
     or (summary->>'hasOpenJournalReview')::boolean is distinct from true
     or (summary->>'fulfillmentBlocked')::boolean is distinct from true then
    raise exception 'R-04 financial summary concealed open review after capture';
  end if;
  -- 18. Exact replay of checkout_record_razorpay preserves review visibility without side effects.
  r := public.checkout_record_razorpay('test','order_r04_cap','pay_r04_cap',1000,
    'payment.captured','evt_r04_cap_1','ORD-R04-CAP',null);
  if (r->>'duplicate')::boolean is distinct from true then
    raise exception 'Exact capture event replay was not idempotent';
  end if;
  -- 15. Fulfillment blocked by outstanding review.
  rejected := false;
  begin
    insert into public.fulfillments(order_id,status) values(ord_id,'PACKED');
  exception when check_violation then
    if sqlerrm is distinct from 'Fulfillment requires a confirmed order and fully verified payment evidence' then raise; end if;
    rejected := true;
  end;
  if not rejected or public.inventory_fulfillment_payment_verified(ord_id) is distinct from false then
    raise exception 'Fulfillment was not blocked by outstanding journal review';
  end if;

  -- 10. Acknowledgment is NOT automatic fulfillment clearance.
  perform public.razorpay_resolve_review_case(case_a,actor,'r04-ack-1','ACKNOWLEDGE',
    'Acknowledged review case during test','{}',fp_2,rev);
  if (select razorpay_review_reason from public.orders where id=ord_id) is distinct from 'UNCERTAIN'
     or public.inventory_fulfillment_payment_verified(ord_id) is distinct from false then
    raise exception 'ACKNOWLEDGE improperly cleared review marker or authorized fulfillment';
  end if;

  -- 7. Resolution of one case does NOT clear another open case (different mode).
  insert into public.orders(order_number,customer_name,customer_email,total_amount,subtotal,
    status,payment_status,payment_method,razorpay_mode,is_payment_unresolved,is_reservation_held)
    values('ORD-R04-MULTI','R04 Multi','r04-multi@example.invalid',1000,1000,
      'PENDING','PENDING','RAZORPAY','test',false,false) returning id into ord_id;
  r := public.razorpay_record_order_observation('test','ORD-R04-MULTI','order_r04_multi','ORD-R04-MULTI',
    1000,'INR','created','CREATE_RESPONSE','r04-multi-1',fp_1,'BIND_FAILED');
  case_a := (r->>'caseId')::uuid;
  rev := (r->>'reviewRevision')::bigint;
  insert into public.razorpay_review_cases(order_id,mode,status,revision)
    values(ord_id,'live','OPEN',1) returning id into case_b;
  perform public.razorpay_resolve_review_case(case_a,actor,'r04-multi-ack','ACKNOWLEDGE',
    'Resolved only the test-mode case','{}',fp_2,rev);
  summary := public.admin_get_order_financial_summary(ord_id);
  if (select status from public.razorpay_review_cases where id=case_b) is distinct from 'OPEN'
     or (summary->>'openReviewCaseCount')::integer is distinct from 1
     or (summary->>'hasOpenJournalReview')::boolean is distinct from true
     or (summary->>'manualReconciliationRequired')::boolean is distinct from true then
    raise exception 'Resolving one case cleared another open case';
  end if;

  -- 8 & 9. Resolution with independent inventory hold and independent financial uncertainty preserves both.
  insert into public.orders(order_number,customer_name,customer_email,total_amount,subtotal,
    status,payment_status,payment_method,razorpay_mode,is_payment_unresolved,is_reservation_held,reservation_held_reason)
    values('ORD-R04-HOLDS','R04 Holds','r04-holds@example.invalid',1000,1000,
      'PENDING','PENDING','RAZORPAY','test',true,true,'OWNER_INVENTORY_HOLD') returning id into ord_id;
  r := public.razorpay_record_order_observation('test','ORD-R04-HOLDS','order_r04_holds','ORD-R04-HOLDS',
    1000,'INR','created','CREATE_RESPONSE','r04-holds-1',fp_1,'BIND_FAILED');
  perform public.razorpay_resolve_review_case((r->>'caseId')::uuid,actor,'r04-holds-ack','ACKNOWLEDGE',
    'Acknowledged case while independent holds remain','{}',fp_2,(r->>'reviewRevision')::bigint);
  if not (select is_payment_unresolved from public.orders where id=ord_id)
     or not (select is_reservation_held from public.orders where id=ord_id)
     or (select reservation_held_reason from public.orders where id=ord_id) is distinct from 'OWNER_INVENTORY_HOLD'
     or (select razorpay_review_reason from public.orders where id=ord_id) is distinct from 'UNCERTAIN' then
    raise exception 'Case resolution cleared independent inventory hold or financial uncertainty';
  end if;

  -- 11. Rejected review does NOT authorize payment, fulfillment, release or rebinding.
  tok := gen_random_uuid();
  tok_hash := sha256(convert_to(tok::text,'UTF8'));
  insert into public.orders(order_number,customer_name,customer_email,total_amount,subtotal,
    status,payment_status,payment_method,razorpay_mode,razorpay_creation_hash,
    is_payment_unresolved,is_reservation_held)
    values('ORD-R04-REJ','R04 Rej','r04-rej@example.invalid',1000,1000,
      'PENDING','PENDING','RAZORPAY','test',tok_hash,false,false) returning id into ord_id;
  r := public.razorpay_record_order_observation('test','ORD-R04-REJ','order_r04_rej','ORD-R04-REJ',
    1000,'INR','created','CREATE_RESPONSE','r04-rej-1',fp_1,'BIND_FAILED');
  perform public.razorpay_resolve_review_case((r->>'caseId')::uuid,actor,'r04-rej-dec','REJECT',
    'Rejected journal review case explicitly','{}',fp_2,(r->>'reviewRevision')::bigint);
  if (select status from public.orders where id=ord_id) is distinct from 'PENDING'
     or (select payment_status from public.orders where id=ord_id) is distinct from 'PENDING'
     or (select razorpay_order_id from public.orders where id=ord_id) is not null
     or (select razorpay_review_reason from public.orders where id=ord_id) is distinct from 'UNCERTAIN'
     or public.inventory_fulfillment_payment_verified(ord_id) is distinct from false then
    raise exception 'REJECT mutated order, payment, binding, or fulfillment eligibility';
  end if;

  -- 12 & 17. Legitimate release with no conflicting evidence succeeds; late evidence after release remains durable.
  tok := gen_random_uuid();
  tok_hash := sha256(convert_to(tok::text,'UTF8'));
  insert into public.orders(order_number,customer_name,customer_email,total_amount,subtotal,discount_amount,
    promo_code,status,payment_status,payment_method,razorpay_mode,razorpay_creation_hash,
    is_payment_unresolved,is_reservation_held)
    values('ORD-R14-CLEAN','R14 Clean','r14-clean@example.invalid',900,1000,100,'R14COUPON',
      'PENDING','PENDING','RAZORPAY','test',tok_hash,false,false) returning id into ord_id;
  insert into public.order_items(order_id,product_id,name,price,quantity)
    values(ord_id,prod_id,'R14 clean item',1000,1) returning id into item_id;
  insert into public.inventory_reservations(order_id,order_item_id,product_id,quantity,status)
    values(ord_id,item_id,prod_id,1,'HELD') returning id into res_id;
  select stock into stock_before from public.products where id=prod_id;
  perform set_config('circleup.inventory_linked_movement',prod_id::text,true);
  update public.products set stock=stock-1 where id=prod_id;
  perform set_config('circleup.inventory_linked_movement','',true);
  insert into public.inventory_movements(product_id,order_id,reservation_id,movement_type,quantity_delta,
    stock_before,stock_after,idempotency_key,reason)
    values(prod_id,ord_id,res_id,'RESERVE',-1,stock_before,stock_before-1,'reserve:'||res_id,'R14 clean reserve');
  insert into public.coupon_redemptions(coupon_id,coupon_code,order_id,order_number,customer_email,
    discount_paise,order_total_paise,redemption_status,eligible_product_ids,quota_consumed_at)
    values(coupon_id,'R14COUPON',ord_id,'ORD-R14-CLEAN','r14-clean@example.invalid',
      100,900,'ACTIVE',array[prod_id],now());
  update public.coupons set usage_count=usage_count+1 where id=coupon_id;

  if public.checkout_release_denied_creation('test','ORD-R14-CLEAN',tok,'ORD-R14-CLEAN','AUTHENTICATION_FAILED',0) is not true then
    raise exception 'Legitimate denied creation release failed';
  end if;
  select stock into stock_after from public.products where id=prod_id;
  if stock_after is distinct from stock_before
     or (select status from public.orders where id=ord_id) is distinct from 'CANCELLED'
     or (select status from public.inventory_reservations where id=res_id) is distinct from 'RELEASED'
     or (select redemption_status from public.coupon_redemptions where order_id=ord_id) is distinct from 'RESTORED' then
    raise exception 'Legitimate release did not restore inventory and coupon cleanly';
  end if;

  -- W-08. The provider can report a capture before a binding exists.
  for i in 1..2 loop
    r := public.checkout_record_razorpay('test','order_r14_late','pay_r14_late',900,
      'payment.captured','evt_r14_late','ORD-R14-CLEAN',null);
    if r->'requiresReview' is distinct from 'true'::jsonb
       or r->'duplicate' is distinct from to_jsonb(i=2)
       or r->'fresh' is distinct from 'false'::jsonb then
      raise exception 'Unexpected unbound capture result %',r;
    end if;
  end loop;
  summary := public.admin_get_order_financial_summary(ord_id);
  if summary->'manualReconciliationRequired' is distinct from 'true'::jsonb
     or summary->'fulfillmentBlocked' is distinct from 'true'::jsonb
     or summary->'hasCaptureException' is distinct from 'true'::jsonb
     or (select count(*) from public.razorpay_capture_exceptions where payment_id='pay_r14_late')<>1
     or exists(select from public.payment_records where order_id=ord_id)
     or (select status from public.inventory_reservations where id=res_id) is distinct from 'RELEASED'
     or (select redemption_status from public.coupon_redemptions where order_id=ord_id) is distinct from 'RESTORED'
     or public.inventory_fulfillment_payment_verified(ord_id) is distinct from false then
    raise exception 'Unbound capture lost, accepted, hidden, or re-reserved';
  end if;

  -- 17. Late evidence following completed release remains durable and opens review without altering stock.
  r := public.razorpay_record_payment_observation('test','ORD-R14-CLEAN','order_r14_late','pay_r14_late',
    'order_r14_late',900,'INR','captured',true,'SIGNED_WEBHOOK','r14-late-pay',fp_3);
  if (r->>'recorded')::boolean is distinct from true
     or (r->>'reviewRequired')::boolean is distinct from true
     or (select stock from public.products where id=prod_id) is distinct from stock_before
     or (select status from public.orders where id=ord_id) is distinct from 'CANCELLED'
     or (select razorpay_review_reason from public.orders where id=ord_id) is distinct from 'UNCERTAIN' then
    raise exception 'Late evidence after release was lost or mutated stock/order status';
  end if;

  -- Bound late captures remain unresolved on the terminal order.
  update public.orders set razorpay_order_id='order_x_terminal' where id=ord_id;
  r := public.checkout_record_razorpay('test','order_x_terminal','pay_x_terminal',900,
    'payment.captured','evt_x_terminal','ORD-R14-CLEAN',null);
  if r->'requiresReview' is distinct from 'true'::jsonb
     or not exists(select from public.payment_records where order_id=ord_id and is_unresolved
         and evidence->>'reviewReason'='LATE_CAPTURE_ON_TERMINAL_ORDER')
     or (select status from public.orders where id=ord_id) is distinct from 'CANCELLED'
     or (select status from public.inventory_reservations where id=res_id) is distinct from 'RELEASED'
     or (select stock from public.products where id=prod_id) is distinct from stock_before then
    raise exception 'Terminal capture altered inventory or escaped review';
  end if;

  -- 16. Legitimate verified fulfillment succeeds after all applicable protections are satisfied.
  insert into public.orders(order_number,customer_name,customer_email,total_amount,subtotal,
    status,payment_status,payment_method,razorpay_mode,razorpay_order_id,
    is_payment_unresolved,is_reservation_held)
    values('ORD-R04-OK','R04 OK','r04-ok@example.invalid',1000,1000,
      'PENDING','PENDING','RAZORPAY','test','order_r04_ok',false,false) returning id into ord_id;
  insert into public.order_items(order_id,product_id,name,price,quantity)
    values(ord_id,prod_id,'R04 ok item',1000,1) returning id into item_id;
  insert into public.inventory_reservations(order_id,order_item_id,product_id,quantity,status)
    values(ord_id,item_id,prod_id,1,'HELD') returning id into res_id;
  select stock into stock_before from public.products where id=prod_id;
  perform set_config('circleup.inventory_linked_movement',prod_id::text,true);
  update public.products set stock=stock-1 where id=prod_id;
  perform set_config('circleup.inventory_linked_movement','',true);
  insert into public.inventory_movements(product_id,order_id,reservation_id,movement_type,quantity_delta,
    stock_before,stock_after,idempotency_key,reason)
    values(prod_id,ord_id,res_id,'RESERVE',-1,stock_before,stock_before-1,'reserve:'||res_id,'R04 ok reserve');
  r := public.checkout_record_razorpay('test','order_r04_ok','pay_r04_ok',1000,
    'payment.captured','evt_r04_ok_1','ORD-R04-OK',null);
  if (r->>'fresh')::boolean is distinct from true
     or (r->>'requiresReview')::boolean is distinct from false
     or public.inventory_fulfillment_payment_verified(ord_id) is not true then
    raise exception 'Clean verified order was unexpectedly blocked from fulfillment';
  end if;
  insert into public.fulfillments(order_id,status) values(ord_id,'PACKED') returning id into ship_id;
  update public.fulfillments set status='SHIPPED',shipped_at=now() where id=ship_id;
  if (select status from public.inventory_reservations where id=res_id) is distinct from 'CONSUMED' then
    raise exception 'Clean verified fulfillment did not consume reservation on shipment';
  end if;

  -- Two settlements must exhaust exactly one capture without restoring shipped stock.
  for i in 1..2 loop
    insert into public.refunds(order_id,amount_paise,reason,status,razorpay_payment_id,razorpay_refund_id,idempotency_key)
      values(ord_id,500,'Cumulative refund','APPROVED','pay_r04_ok','rfnd_x_'||i,'x_refund_key_'||i);
    r := public.checkout_record_razorpay('test',null,'pay_r04_ok',500,'refund.processed','evt_x_'||i,null,'rfnd_x_'||i);
    if r->'processed' is distinct from 'true'::jsonb
       or (select payment_status from public.orders where id=ord_id)
         is distinct from (case when i=1 then 'PARTIALLY_REFUNDED' else 'REFUNDED' end)
       or (select status from public.payment_records where order_id=ord_id)
         is distinct from (case when i=1 then 'CAPTURED' else 'REFUNDED' end)
       or (select status from public.inventory_reservations where id=res_id) is distinct from 'CONSUMED'
       or (select stock from public.products where id=prod_id) is distinct from stock_before-1 then
      raise exception 'Unexpected cumulative refund state at installment %',i;
    end if;
    r := public.checkout_record_razorpay('test',null,'pay_r04_ok',500,'refund.processed','evt_x_'||i,null,'rfnd_x_'||i);
    if r->'duplicate' is distinct from 'true'::jsonb
       or (select sum(amount_paise) from public.refunds where order_id=ord_id and status='PROCESSED') is distinct from 500*i then
      raise exception 'Refund retry drift';
    end if;
  end loop;

  -- Batch 2.2T.2: F-01 verification (REPRO_1A & REPRO_1B) and hold provenance contract.
  if not (select relrowsecurity from pg_class where oid='public.razorpay_order_holds'::regclass)
     or not (select relrowsecurity from pg_class where oid='public.razorpay_order_hold_events'::regclass)
     or has_table_privilege('service_role','public.razorpay_order_holds','select')
     or has_table_privilege('service_role','public.razorpay_order_holds','insert')
     or has_table_privilege('service_role','public.razorpay_order_hold_events','update')
     or has_table_privilege('service_role','public.razorpay_order_hold_events','delete')
     or has_function_privilege('service_role','public.razorpay_record_order_hold(uuid,text,text,text,text,uuid,uuid,text,bigint)','execute')
     or has_function_privilege('service_role','public.razorpay_has_active_hold(uuid,text)','execute') then
    raise exception 'Hold provenance RLS/grant contract failed';
  end if;

  -- REPRO_1A after fix: gateway UNCERTAIN flag survives clean capture and blocks fulfillment.
  insert into public.orders(order_number,customer_name,customer_email,total_amount,subtotal,
    status,payment_status,payment_method,razorpay_mode,razorpay_order_id,is_payment_unresolved,is_reservation_held)
    values('ORD-F01-FLAG-1A','F01 1A','f01-1a@example.invalid',1000,1000,
      'PENDING','PENDING','RAZORPAY','test','order_f01_1a',false,false) returning id into ord_id;
  insert into public.order_items(order_id,product_id,name,price,quantity)
    values(ord_id,prod_id,'F01 1A item',1000,1) returning id into item_id;
  insert into public.inventory_reservations(order_id,order_item_id,product_id,quantity,status)
    values(ord_id,item_id,prod_id,1,'HELD') returning id into res_id;
  select stock into stock_before from public.products where id=prod_id;
  perform set_config('circleup.inventory_linked_movement',prod_id::text,true);
  update public.products set stock=stock-1 where id=prod_id;
  perform set_config('circleup.inventory_linked_movement','',true);
  insert into public.inventory_movements(product_id,order_id,reservation_id,movement_type,quantity_delta,
    stock_before,stock_after,idempotency_key,reason)
    values(prod_id,ord_id,res_id,'RESERVE',-1,stock_before,stock_before-1,'reserve:'||res_id,'F01 1A reserve');
  perform public.checkout_flag_razorpay_review('test','ORD-F01-FLAG-1A','UNCERTAIN');
  perform public.checkout_flag_razorpay_review('test','ORD-F01-FLAG-1A','UNCERTAIN');
  if (select count(*) from public.razorpay_order_holds where order_id=ord_id and hold_category='GATEWAY_REVIEW') is distinct from 1 then
    raise exception 'Duplicate gateway flag created duplicate hold';
  end if;
  r := public.checkout_record_razorpay('test','order_f01_1a','pay_f01_1a',1000,
    'payment.captured','evt_f01_1a','ORD-F01-FLAG-1A',null);
  if (r->>'fresh')::boolean is distinct from true
     or (r->>'requiresReview')::boolean is distinct from true
     or (select razorpay_review_reason from public.orders where id=ord_id) is distinct from 'UNCERTAIN'
     or public.inventory_fulfillment_payment_verified(ord_id) is distinct from false then
    raise exception 'REPRO_1A regression: capture cleared gateway UNCERTAIN marker or enabled fulfillment';
  end if;
  r := public.checkout_record_razorpay('test','order_f01_1a','pay_f01_1a',1000,
    'payment.captured','evt_f01_1a','ORD-F01-FLAG-1A',null);
  if (r->>'duplicate')::boolean is distinct from true then
    raise exception 'F01 duplicate event replay failed';
  end if;
  summary := public.admin_get_order_financial_summary(ord_id);
  if (summary->>'hasActiveHold')::boolean is distinct from true
     or (summary->>'activeHoldCount')::integer is distinct from 1
     or (summary->>'manualReconciliationRequired')::boolean is distinct from true
     or (summary->>'fulfillmentBlocked')::boolean is distinct from true then
    raise exception 'Financial summary did not reflect active gateway hold';
  end if;

  -- REPRO_1B after fix: REJECTed BIND_FAILED case survives clean capture and blocks fulfillment.
  insert into public.orders(order_number,customer_name,customer_email,total_amount,subtotal,
    status,payment_status,payment_method,razorpay_mode,razorpay_order_id,is_payment_unresolved,is_reservation_held)
    values('ORD-F01-REJ-1B','F01 1B','f01-1b@example.invalid',1000,1000,
      'PENDING','PENDING','RAZORPAY','test','order_f01_1b',false,false) returning id into ord_id;
  insert into public.order_items(order_id,product_id,name,price,quantity)
    values(ord_id,prod_id,'F01 1B item',1000,1) returning id into item_id;
  insert into public.inventory_reservations(order_id,order_item_id,product_id,quantity,status)
    values(ord_id,item_id,prod_id,1,'HELD') returning id into res_id;
  select stock into stock_before from public.products where id=prod_id;
  perform set_config('circleup.inventory_linked_movement',prod_id::text,true);
  update public.products set stock=stock-1 where id=prod_id;
  perform set_config('circleup.inventory_linked_movement','',true);
  insert into public.inventory_movements(product_id,order_id,reservation_id,movement_type,quantity_delta,
    stock_before,stock_after,idempotency_key,reason)
    values(prod_id,ord_id,res_id,'RESERVE',-1,stock_before,stock_before-1,'reserve:'||res_id,'F01 1B reserve');
  r := public.razorpay_record_order_observation('test','ORD-F01-REJ-1B','order_f01_1b','ORD-F01-REJ-1B',
    1000,'INR','created','CREATE_RESPONSE','f01-1b-k',fp_1,'BIND_FAILED');
  perform public.razorpay_resolve_review_case((r->>'caseId')::uuid,actor,'f01-1b-rej','REJECT',
    'Owner rejected bind failed review','{}',fp_2,(r->>'reviewRevision')::bigint);
  r := public.checkout_record_razorpay('test','order_f01_1b','pay_f01_1b',1000,
    'payment.captured','evt_f01_1b','ORD-F01-REJ-1B',null);
  if (r->>'fresh')::boolean is distinct from true
     or (r->>'requiresReview')::boolean is distinct from true
     or (select razorpay_review_reason from public.orders where id=ord_id) is distinct from 'UNCERTAIN'
     or public.inventory_fulfillment_payment_verified(ord_id) is distinct from false
     or (select count(*) from public.razorpay_order_holds where order_id=ord_id and hold_category='BINDING_REVIEW') is distinct from 1 then
    raise exception 'REPRO_1B regression: capture cleared REJECTed BIND_FAILED hold or enabled fulfillment';
  end if;

  -- Multiple independent hold sources coexist on the same order.
  perform public.checkout_flag_razorpay_review('test','ORD-R04-HOLDS','ABANDONED');
  if (select count(*) from public.razorpay_order_holds where order_id=(select id from public.orders where order_number='ORD-R04-HOLDS')) < 2 then
    raise exception 'Independent gateway and journal holds did not coexist';
  end if;

  -- Batch 2.2U: R-06, R-15, R-16, R-17 regression assertions.
  declare
    u_a uuid; u_b uuid; u_c uuid; u_disc uuid;
    u_test uuid; u_live uuid;
    u_pay_a uuid; u_pay_b uuid;
    r_u jsonb;
    rejected_u boolean;
    hit_constraint text;
  begin
    -- R-15: A claims X (unbound), then A claims Y (unbound), then Z -> all 3 CONFLICT + review + hold.
    insert into public.orders(order_number,customer_name,customer_email,total_amount,subtotal,
      status,payment_status,payment_method,razorpay_mode,is_payment_unresolved,is_reservation_held)
      values('ORD-U-BIDIR-A','U Bidir','u-bidir@example.invalid',1000,1000,'PENDING','PENDING','RAZORPAY','test',false,false)
      returning id into u_a;
    insert into public.orders(order_number,customer_name,customer_email,total_amount,subtotal,
      status,payment_status,payment_method,razorpay_mode,is_payment_unresolved,is_reservation_held)
      values('ORD-U-DISCONN','U Disconn','u-disc@example.invalid',1000,1000,'PENDING','PENDING','RAZORPAY','test',false,false)
      returning id into u_disc;
    perform public.razorpay_record_order_observation('test','ORD-U-BIDIR-A','order_u_x','ORD-U-BIDIR-A',
      1000,'INR','created','CREATE_RESPONSE','u-bidir-x',fp_1,'CREATED_UNBOUND');
    r_u := public.razorpay_record_order_observation('test','ORD-U-BIDIR-A','order_u_y','ORD-U-BIDIR-A',
      1000,'INR','created','CREATE_RESPONSE','u-bidir-y',fp_2,'CREATED_UNBOUND');
    if (r_u->>'associationState') is distinct from 'CONFLICT'
       or (select count(*) from public.razorpay_claimed_associations where claimed_order_id=u_a and association_state='CONFLICT') is distinct from 2
       or (select count(*) from public.razorpay_review_cases where order_id=u_a and status='OPEN') is distinct from 1
       or not public.razorpay_has_active_hold(u_a,'test') then
      raise exception 'R-15 failed: unbound A-X then A-Y did not conflict both associations';
    end if;
    -- Third provider Z claiming A also conflicts all 3.
    perform public.razorpay_record_order_observation('test','ORD-U-BIDIR-A','order_u_z','ORD-U-BIDIR-A',
      1000,'INR','created','CREATE_RESPONSE','u-bidir-z',fp_3,'CREATED_UNBOUND');
    if (select count(*) from public.razorpay_claimed_associations where claimed_order_id=u_a and association_state='CONFLICT') is distinct from 3 then
      raise exception 'R-15 failed: three provider orders claiming A did not all conflict';
    end if;
    -- Binding A to a different provider order W must be rejected without mutating authoritative binding.
    rejected_u := false;
    begin
      perform public.checkout_bind_razorpay('test','ORD-U-BIDIR-A','order_u_w');
    exception when raise_exception then
      rejected_u := (sqlerrm = 'Provider binding conflicts with durable evidence');
    end;
    if not rejected_u or (select razorpay_order_id from public.orders where id=u_a) is not null then
      raise exception 'R-15 failed: binding A to W ignored existing durable claim X/Y/Z';
    end if;
    -- Disconnected order stays untouched.
    if exists(select 1 from public.razorpay_review_cases where order_id=u_disc)
       or public.razorpay_has_active_hold(u_disc) then
      raise exception 'R-06 failed: disconnected order was contaminated';
    end if;

    -- R-16: Test and Live mode isolation on order observation discovery; global unique index rejects duplicate authoritative binding.
    insert into public.orders(order_number,customer_name,customer_email,total_amount,subtotal,
      status,payment_status,payment_method,razorpay_mode,razorpay_order_id,is_payment_unresolved,is_reservation_held)
      values('ORD-U-MODE-TEST','U Test','u-test@example.invalid',1000,1000,'PENDING','PENDING','RAZORPAY','test','order_u_shared_mode',false,false)
      returning id into u_test;
    insert into public.orders(order_number,customer_name,customer_email,total_amount,subtotal,
      status,payment_status,payment_method,razorpay_mode,is_payment_unresolved,is_reservation_held)
      values('ORD-U-MODE-LIVE','U Live','u-live@example.invalid',1000,1000,'PENDING','PENDING','RAZORPAY','live',false,false)
      returning id into u_live;
    r_u := public.razorpay_record_order_observation('live','ORD-U-MODE-LIVE','order_u_shared_mode','ORD-U-MODE-LIVE',
      1000,'INR','created','CREATE_RESPONSE','u-mode-live-1',fp_1,'CREATED_UNBOUND');
    if (r_u->>'associationState') is distinct from 'CONSISTENT_CLAIM'
       or exists(select 1 from public.razorpay_review_cases where order_id=u_test)
       or public.razorpay_has_active_hold(u_test) then
      raise exception 'R-16 failed: live observation contaminated unrelated test order';
    end if;
    rejected_u := false;
    begin
      update public.orders set razorpay_order_id='order_u_shared_mode' where id=u_live;
    exception when unique_violation then
      get stacked diagnostics hit_constraint = constraint_name;
      rejected_u := (hit_constraint = 'uq_orders_razorpay_order_id');
    end;
    if not rejected_u then
      raise exception 'R-16 failed: global unique index did not reject cross-mode duplicate razorpay_order_id';
    end if;

    -- R-17: Payment-order mismatch trust boundary.
    insert into public.orders(order_number,customer_name,customer_email,total_amount,subtotal,
      status,payment_status,payment_method,razorpay_mode,razorpay_order_id,is_payment_unresolved,is_reservation_held)
      values('ORD-U-MM-A','U MMA','u-mma@example.invalid',1000,1000,'PENDING','PENDING','RAZORPAY','test','order_u_mm_a',false,false)
      returning id into u_pay_a;
    insert into public.orders(order_number,customer_name,customer_email,total_amount,subtotal,
      status,payment_status,payment_method,razorpay_mode,razorpay_order_id,is_payment_unresolved,is_reservation_held)
      values('ORD-U-MM-B','U MMB','u-mmb@example.invalid',1000,1000,'PENDING','PENDING','RAZORPAY','test','order_u_mm_b',false,false)
      returning id into u_pay_b;
    -- Untrusted failed mismatch does NOT contaminate unrelated order B.
    r_u := public.razorpay_record_payment_observation('test','ORD-U-MM-A','order_u_mm_a','pay_u_mm_fail',
      'order_u_mm_b',1000,'INR','failed',false,'SIGNED_WEBHOOK','u-mm-fail',fp_1);
    if (r_u->>'associationState') is distinct from 'UNRESOLVED'
       or exists(select 1 from public.razorpay_review_cases where order_id=u_pay_b) then
      raise exception 'R-17 failed: untrusted failed mismatch contaminated unrelated order B';
    end if;
    -- Credible captured mismatch DOES discover and open review on authoritative owner B while preserving both IDs.
    r_u := public.razorpay_record_payment_observation('test','ORD-U-MM-A','order_u_mm_a','pay_u_mm_cap',
      'order_u_mm_b',1000,'INR','captured',true,'SIGNED_WEBHOOK','u-mm-cap',fp_2);
    if not exists(select 1 from public.razorpay_evidence_observations where id=(r_u->>'observationId')::uuid
         and observed_provider_order_id='order_u_mm_a' and observed_payment_order_id='order_u_mm_b')
       or not exists(select 1 from public.razorpay_review_cases where order_id=u_pay_a and status='OPEN')
       or not exists(select 1 from public.razorpay_review_cases where order_id=u_pay_b and status='OPEN') then
      raise exception 'R-17 failed: credible captured mismatch did not preserve both IDs or review both orders';
    end if;
  end;

  -- Batch 2.2T.3: F-02 (fulfillment recovery) and F-03 (unpaid release recovery) tests.
  declare
    t3_paid uuid; t3_unpaid uuid; t3_item uuid; t3_res uuid; t3_ship uuid;
    t3_hold_ids uuid[]; t3_rev bigint; t3_case uuid; t3_res_r jsonb;
    variant text; malformed uuid[]; expected_reason text;
    t3_staff uuid; t3_rej boolean; t3_stock_before integer;
  begin
    select id into t3_staff from public.admin_users where role='staff' and is_active limit 1;
    if has_function_privilege('anon','public.razorpay_owner_clear_fulfillment(uuid,text,uuid,uuid[],bigint,text,text,jsonb,bytea)','execute')
       or has_function_privilege('authenticated','public.razorpay_owner_release_unpaid_order(uuid,text,uuid,uuid[],bigint,text,text,jsonb,bytea)','execute')
       or not has_function_privilege('service_role','public.razorpay_owner_clear_fulfillment(uuid,text,uuid,uuid[],bigint,text,text,jsonb,bytea)','execute')
       or not has_function_privilege('service_role','public.razorpay_owner_release_unpaid_order(uuid,text,uuid,uuid[],bigint,text,text,jsonb,bytea)','execute') then
      raise exception 'Batch 2.2T.3 clearance RPC privilege contract failed';
    end if;

    -- F-02: Paid order blocked by CONFLICT -> owner ACKNOWLEDGE -> CLEARED_FOR_FULFILLMENT -> fulfillable -> new conflict invalidates!
    insert into public.orders(order_number,customer_name,customer_email,total_amount,subtotal,
      status,payment_status,payment_method,razorpay_mode,razorpay_order_id,is_payment_unresolved,is_reservation_held)
      values('ORD-T3-PAID-REC','T3 Paid','t3-paid@example.invalid',1000,1000,'PENDING','PENDING','RAZORPAY','test','order_t3_paid',false,false)
      returning id into t3_paid;
    insert into public.order_items(order_id,product_id,name,price,quantity)
      values(t3_paid,prod_id,'T3 paid item',1000,1) returning id into t3_item;
    insert into public.inventory_reservations(order_id,order_item_id,product_id,quantity,status)
      values(t3_paid,t3_item,prod_id,1,'HELD') returning id into t3_res;
    select stock into t3_stock_before from public.products where id=prod_id;
    perform set_config('circleup.inventory_linked_movement',prod_id::text,true);
    update public.products set stock=stock-1 where id=prod_id;
    perform set_config('circleup.inventory_linked_movement','',true);
    insert into public.inventory_movements(product_id,order_id,reservation_id,movement_type,quantity_delta,
      stock_before,stock_after,idempotency_key,reason)
      values(prod_id,t3_paid,t3_res,'RESERVE',-1,t3_stock_before,t3_stock_before-1,'reserve:'||t3_res,'T3 paid');
    perform public.razorpay_record_order_observation('test','ORD-T3-PAID-REC','order_t3_paid','ORD-T3-PAID-REC',
      1000,'INR','created','CREATE_RESPONSE','t3-p-1',fp_1,'CREATED_UNBOUND');
    t3_res_r := public.razorpay_record_order_observation('test','ORD-T3-PAID-REC','order_t3_paid','ORD-T3-PAID-REC',
      1000,'INR','created','CREATE_RESPONSE','t3-p-1',fp_2,'CREATED_UNBOUND');
    t3_case := (t3_res_r->>'caseId')::uuid;
    perform public.razorpay_resolve_review_case(t3_case,actor,'t3-p-ack','ACKNOWLEDGE','Acknowledged conflict for T3','{}',fp_3,(t3_res_r->>'reviewRevision')::bigint);
    perform public.checkout_record_razorpay('test','order_t3_paid','pay_t3_paid',1000,'payment.captured','evt_t3_paid','ORD-T3-PAID-REC',null);
    if public.inventory_fulfillment_payment_verified(t3_paid) is distinct from false then
      raise exception 'F-02 failed: ACKNOWLEDGE alone authorized fulfillment';
    end if;
    t3_hold_ids := public.razorpay_active_hold_ids(t3_paid, null);
    t3_rev := public.razorpay_order_hold_revision(t3_paid);
    -- Reject unauthorized staff actor.
    t3_rej := false;
    begin
      perform public.razorpay_owner_clear_fulfillment(t3_paid,'test',t3_staff,t3_hold_ids,t3_rev,'t3-clr-unauth','Staff attempt must fail','{}',fp_1);
    exception when insufficient_privilege then t3_rej := true;
    end;
    if not t3_rej then raise exception 'Non-owner clearance was accepted'; end if;
    -- Reject stale revision.
    t3_rej := false;
    begin
      perform public.razorpay_owner_clear_fulfillment(t3_paid,'test',actor,t3_hold_ids,greatest(t3_rev-1,1),'t3-clr-stale','Stale revision must fail','{}',fp_1);
    exception when raise_exception then t3_rej := (sqlerrm = 'REVIEW_REFRESH_REQUIRED');
    end;
    if not t3_rej then raise exception 'Stale fulfillment clearance was accepted'; end if;
    -- Valid owner clearance succeeds.
    t3_res_r := public.razorpay_owner_clear_fulfillment(t3_paid,'test',actor,t3_hold_ids,t3_rev,'t3-clr-ok','Verified paid order cleared for fulfillment','{"verified":true}',fp_4);
    if (t3_res_r->>'cleared')::boolean is distinct from true or (t3_res_r->>'duplicate')::boolean is distinct from false then
      raise exception 'Legitimate fulfillment clearance failed';
    end if;
    -- Exact retry is idempotent.
    t3_res_r := public.razorpay_owner_clear_fulfillment(t3_paid,'test',actor,t3_hold_ids,t3_rev,'t3-clr-ok','Verified paid order cleared for fulfillment','{"verified":true}',fp_4);
    if (t3_res_r->>'duplicate')::boolean is distinct from true
       or (select count(*) from public.activity_audit_logs where table_name='RazorpayHoldClearance' and record_id=t3_paid::text) is distinct from 1 then
      raise exception 'Fulfillment clearance retry was not idempotent';
    end if;
    -- Historical CONFLICT association stays immutable, yet fulfillment is now allowed!
    if (select association_state from public.razorpay_claimed_associations where claimed_order_id=t3_paid) is distinct from 'CONFLICT'
       or public.inventory_fulfillment_payment_verified(t3_paid) is not true then
      raise exception 'F-02 failed: cleared order not fulfillable or historical conflict mutated';
    end if;
    -- New conflicting evidence automatically invalidates clearance while keeping historical clearance event!
    perform public.razorpay_record_order_observation('test','ORD-T3-PAID-REC','order_t3_paid_new','ORD-T3-PAID-REC',
      1000,'INR','created','CREATE_RESPONSE','t3-p-invalidator',fp_3,'CREATED_UNBOUND');
    if public.inventory_fulfillment_payment_verified(t3_paid) is distinct from false
       or not exists(select 1 from public.razorpay_order_hold_events where clearance_key='t3-clr-ok' and event_type='CLEARED_FOR_FULFILLMENT') then
      raise exception 'New conflicting evidence did not invalidate fulfillment clearance or lost history';
    end if;

    -- F-03: Definitively unpaid reservation & coupon recovery.
    insert into public.orders(order_number,customer_name,customer_email,total_amount,subtotal,discount_amount,
      promo_code,status,payment_status,payment_method,razorpay_mode,is_payment_unresolved,is_reservation_held)
      values('ORD-T3-UNPAID-REC','T3 Unpaid','t3-unpaid@example.invalid',900,1000,100,'R14COUPON',
        'PENDING','PENDING','RAZORPAY','test',false,false) returning id into t3_unpaid;
    insert into public.order_items(order_id,product_id,name,price,quantity)
      values(t3_unpaid,prod_id,'T3 unpaid item',1000,1) returning id into t3_item;
    insert into public.inventory_reservations(order_id,order_item_id,product_id,quantity,status)
      values(t3_unpaid,t3_item,prod_id,1,'HELD') returning id into t3_res;
    select stock into t3_stock_before from public.products where id=prod_id;
    perform set_config('circleup.inventory_linked_movement',prod_id::text,true);
    update public.products set stock=stock-1 where id=prod_id;
    perform set_config('circleup.inventory_linked_movement','',true);
    insert into public.inventory_movements(product_id,order_id,reservation_id,movement_type,quantity_delta,
      stock_before,stock_after,idempotency_key,reason)
      values(prod_id,t3_unpaid,t3_res,'RESERVE',-1,t3_stock_before,t3_stock_before-1,'reserve:'||t3_res,'T3 unpaid');
    insert into public.coupon_redemptions(coupon_id,coupon_code,order_id,order_number,customer_email,
      discount_paise,order_total_paise,redemption_status,eligible_product_ids,quota_consumed_at)
      values(coupon_id,'R14COUPON',t3_unpaid,'ORD-T3-UNPAID-REC','t3-unpaid@example.invalid',
        100,900,'ACTIVE',array[prod_id],now());
    update public.coupons set usage_count=usage_count+1 where id=coupon_id;
    -- Record ORDER_ID_RECONCILIATION showing 'created' (unpaid) + BIND_FAILED review, then close review.
    t3_res_r := public.razorpay_record_order_observation('test','ORD-T3-UNPAID-REC','order_t3_unpaid','ORD-T3-UNPAID-REC',
      900,'INR','created','ORDER_ID_RECONCILIATION','t3-u-1',fp_1,'BIND_FAILED');
    perform public.razorpay_resolve_review_case((t3_res_r->>'caseId')::uuid,actor,'t3-u-ack','ACKNOWLEDGE','Confirmed order unpaid on provider','{}',fp_2,(t3_res_r->>'reviewRevision')::bigint);
    t3_hold_ids := public.razorpay_active_hold_ids(t3_unpaid, null);
    t3_rev := public.razorpay_order_hold_revision(t3_unpaid);
    -- Arbitrary payload without providerConfirmedUnpaid fails closed.
    t3_rej := false;
    begin
      perform public.razorpay_owner_release_unpaid_order(t3_unpaid,'test',actor,t3_hold_ids,t3_rev,'t3-rel-bad','Missing attestation payload','{}',fp_1);
    exception when raise_exception then t3_rej := (sqlerrm = 'DEFINITIVE_NON_PAYMENT_EVIDENCE_REQUIRED');
    end;
    if not t3_rej then raise exception 'F-03 allowed release without non-payment attestation'; end if;
    -- Neither an attestation nor a fresh created order establishes closure.
    for i in 1..3 loop
      if i=2 then
        update public.orders set razorpay_order_id='order_t3_unpaid' where id=t3_unpaid;
      end if;
      begin
        perform public.razorpay_owner_release_unpaid_order(t3_unpaid,'test',actor,t3_hold_ids,t3_rev,
          't3-rel-ok','Confirmed unpaid order released','{"providerConfirmedUnpaid":true}',fp_3);
        raise exception 'Unsafe release succeeded';
      exception when raise_exception then
        if sqlerrm <> (case when i=1 then 'DEFINITIVE_NON_PAYMENT_EVIDENCE_REQUIRED'
                            else 'PROVIDER_CLOSURE_UNVERIFIED' end) then raise; end if;
      end;
      if (select status from public.orders where id=t3_unpaid) is distinct from 'PENDING'
         or (select status from public.inventory_reservations where id=t3_res) is distinct from 'HELD'
         or (select stock from public.products where id=prod_id) is distinct from t3_stock_before-1
         or (select redemption_status from public.coupon_redemptions where order_id=t3_unpaid) is distinct from 'ACTIVE'
         or exists(select from public.inventory_movements where order_id=t3_unpaid and movement_type='RELEASE')
         or public.razorpay_order_hold_revision(t3_unpaid) is distinct from t3_rev then
        raise exception 'Rejected release changed order, inventory, coupon or holds';
      end if;
    end loop;
    begin
      perform public.razorpay_owner_release_unpaid_order(t3_unpaid,'test',actor,array_append(t3_hold_ids,null),
        t3_rev,'null-id','Reject malformed hold list','{}',fp_3);
      raise exception 'Null hold accepted';
    exception when invalid_parameter_value then
      if sqlerrm <> 'Invalid release clearance parameters' then raise; end if;
    end;
    -- W-07 and W-09. Check the actual application grants and both RPCs.
    if exists(select from unnest(array['anon','authenticated','service_role']) role_name
        where has_function_privilege(role_name,'public.storefront_attach_razorpay_order_id(text,text)','execute'))
       or has_table_privilege('service_role','public.razorpay_capture_exceptions','insert,update,delete,truncate')
       or has_function_privilege('service_role','public.razorpay_release_component(uuid,text)','execute') then
      raise exception 'Legacy binding or internal journal access exposed';
    end if;
    for i in 1..3 loop
      malformed := case i when 1 then array_append(t3_hold_ids,null)
        when 2 then t3_hold_ids||t3_hold_ids else array[t3_hold_ids] end;
      begin
        perform public.razorpay_owner_clear_fulfillment(t3_unpaid,'test',actor,malformed,t3_rev,
          'bad-array','Reject malformed hold list','{}',fp_3);
        raise exception 'Malformed fulfillment holds accepted';
      exception when invalid_parameter_value then
        if sqlerrm <> 'Invalid fulfillment clearance parameters' then raise; end if;
      end;
      begin
        perform public.razorpay_owner_release_unpaid_order(t3_unpaid,'test',actor,malformed,t3_rev,
          'bad-array','Reject malformed hold list','{}',fp_3);
        raise exception 'Malformed release holds accepted';
      exception when invalid_parameter_value then
        if sqlerrm <> 'Invalid release clearance parameters' then raise; end if;
      end;
    end loop;

    -- Each negative probe starts from the same acknowledged, bound order.
    foreach variant in array array['future','provider','amount','receipt','currency','attempted',
        'multiple','created','authorized','overlap','independent'] loop
      begin
        expected_reason := 'DEFINITIVE_NON_PAYMENT_EVIDENCE_REQUIRED';
        if variant='future' then
          update public.razorpay_evidence_observations set observed_at=clock_timestamp()+interval '60 minutes'
            where claimed_order_id=t3_unpaid;
        elsif variant='provider' then
          update public.orders set razorpay_order_id='order_different' where id=t3_unpaid;
        elsif variant='independent' then
          update public.orders set is_reservation_held=true,reservation_held_reason='Independent' where id=t3_unpaid;
          expected_reason := 'Order is not eligible for unpaid reservation release';
        elsif variant in ('created','authorized','overlap') then
          if variant='overlap' then
            insert into public.orders(order_number,customer_name,customer_email,total_amount,subtotal,
                status,payment_status,payment_method,razorpay_mode)
              values('ORD-X-OVERLAP','Overlap','x@example.invalid',900,900,'PENDING','PENDING','RAZORPAY','test');
          end if;
          perform public.razorpay_record_payment_observation('test',
            case when variant='overlap' then 'ORD-X-OVERLAP' else 'ORD-T3-UNPAID-REC' end,
            'order_t3_unpaid','pay_x_probe','order_t3_unpaid',900,'INR',
            case when variant='overlap' then 'captured' else variant end,variant='overlap','SIGNED_WEBHOOK','x-pay',fp_4);
          expected_reason := 'PAYMENT_ACTIVITY_REQUIRES_REVIEW';
        else
          perform public.razorpay_record_order_observation('test','ORD-T3-UNPAID-REC',
            case when variant='multiple' then 'order_extra' else 'order_t3_unpaid' end,
            case when variant='receipt' then 'ORD-WRONG' else 'ORD-T3-UNPAID-REC' end,
            case when variant='amount' then 899 else 900 end,case when variant='currency' then 'USD' else 'INR' end,
            case when variant='attempted' then 'attempted' else 'created' end,
            'ORDER_ID_RECONCILIATION','x-history',fp_4,'RECONCILED');
          if variant='attempted' then expected_reason := 'PAYMENT_ACTIVITY_REQUIRES_REVIEW'; end if;
        end if;
        select id,revision into case_a,rev from public.razorpay_review_cases where order_id=t3_unpaid and status='OPEN';
        if found then
          perform public.razorpay_resolve_review_case(case_a,actor,'x-ack','ACKNOWLEDGE','Reviewed additional evidence','{}',fp_2,rev);
        end if;
        perform public.razorpay_owner_release_unpaid_order(t3_unpaid,'test',actor,
          public.razorpay_active_hold_ids(t3_unpaid,null),public.razorpay_order_hold_revision(t3_unpaid),
          'x-release','Reject unsafe reservation release','{"providerConfirmedUnpaid":true}',fp_3);
        raise exception 'Unsafe release accepted for %',variant;
      exception when raise_exception then
        if sqlerrm is distinct from expected_reason then raise exception 'Probe % returned %',variant,sqlerrm; end if;
      end;
    end loop;
    perform public.checkout_record_razorpay('test','order_t3_unpaid','pay_t3_auth',900,
      'payment.authorized','evt_t3_auth','ORD-T3-UNPAID-REC',null);
    begin
      perform public.razorpay_owner_release_unpaid_order(t3_unpaid,'test',actor,t3_hold_ids,t3_rev,
        'auth-block','Reject authorized payment','{}',fp_3);
      raise exception 'Ignored gateway activity';
    exception when raise_exception then
      if sqlerrm <> 'PAYMENT_ACTIVITY_REQUIRES_REVIEW' then raise; end if;
    end;

    -- Batch 2.2V: R-08 exact reason accuracy (OBSERVATION_KEY_CONFLICT on order observation).
    insert into public.orders(order_number,customer_name,customer_email,total_amount,subtotal,
      status,payment_status,payment_method,razorpay_mode,is_payment_unresolved,is_reservation_held)
      values('ORD-V-REASON-OKC','V R08','v-r08@example.invalid',1000,1000,'PENDING','PENDING','RAZORPAY','test',false,false)
      returning id into t3_paid;
    perform public.razorpay_record_order_observation('test','ORD-V-REASON-OKC','order_v_okc','ORD-V-REASON-OKC',
      1000,'INR','created','CREATE_RESPONSE','v-okc-key',fp_1,'CREATED_UNBOUND');
    perform public.razorpay_record_order_observation('test','ORD-V-REASON-OKC','order_v_okc','ORD-V-REASON-OKC',
      1000,'INR','created','CREATE_RESPONSE','v-okc-key',fp_2,'CREATED_UNBOUND');
    if not exists (
      select 1 from public.razorpay_review_case_events e
      join public.razorpay_review_cases c on c.id = e.case_id
      where c.order_id = t3_paid and e.reason = 'OBSERVATION_KEY_CONFLICT'
    ) then
      raise exception 'R-08 failed: OBSERVATION_KEY_CONFLICT was not recorded accurately on order observation';
    end if;

    -- Batch 2.2V: F-03 blocks unpaid release on 'attempted' status, multiple provider orders, and stale reconciliation.
    insert into public.orders(order_number,customer_name,customer_email,total_amount,subtotal,
      status,payment_status,payment_method,razorpay_mode,is_payment_unresolved,is_reservation_held)
      values('ORD-V-STALE-REL','V Stale','v-stale@example.invalid',1000,1000,'PENDING','PENDING','RAZORPAY','test',false,false)
      returning id into t3_unpaid;
    t3_res_r := public.razorpay_record_order_observation('test','ORD-V-STALE-REL','order_v_stale','ORD-V-STALE-REL',
      1000,'INR','created','ORDER_ID_RECONCILIATION','v-stale-1',fp_1,'BIND_FAILED');
    perform public.razorpay_resolve_review_case((t3_res_r->>'caseId')::uuid,actor,'v-stale-ack','ACKNOWLEDGE','Acknowledged stale test','{}',fp_2,(t3_res_r->>'reviewRevision')::bigint);
    update public.orders set razorpay_order_id='order_v_stale' where id=t3_unpaid;
    update public.razorpay_evidence_observations set observed_at = now() - interval '20 minutes' where claimed_order_id = t3_unpaid;
    t3_hold_ids := public.razorpay_active_hold_ids(t3_unpaid, null);
    t3_rev := public.razorpay_order_hold_revision(t3_unpaid);
    t3_rej := false;
    begin
      perform public.razorpay_owner_release_unpaid_order(t3_unpaid,'test',actor,t3_hold_ids,t3_rev,'v-stale-rel','Stale recon must reject','{"providerConfirmedUnpaid":true}',fp_3);
    exception when raise_exception then t3_rej := (sqlerrm = 'DEFINITIVE_NON_PAYMENT_EVIDENCE_REQUIRED');
    end;
    if not t3_rej then raise exception 'F-03 failed: stale reconciliation (>15m) allowed unpaid release'; end if;
  end;

  -- 19. Nested transaction rollback restores all affected state.
  select jsonb_build_object(
    'orders',(select jsonb_agg(to_jsonb(o) order by o.id) from public.orders o),
    'cases',(select jsonb_agg(to_jsonb(rc) order by rc.id) from public.razorpay_review_cases rc),
    'obs',(select jsonb_agg(to_jsonb(eo) order by eo.id) from public.razorpay_evidence_observations eo)
  ) into before_snap;
  begin
    perform public.razorpay_record_order_observation('test','ORD-R04-OK','order_r04_ok','ORD-R04-OK',
      1000,'INR','created','CREATE_RESPONSE','r04-rollback-probe',fp_4,'BIND_FAILED');
    raise exception 'FORCE_ROLLBACK_22T';
  exception when raise_exception then
    if sqlerrm is distinct from 'FORCE_ROLLBACK_22T' then raise; end if;
  end;
  select jsonb_build_object(
    'orders',(select jsonb_agg(to_jsonb(o) order by o.id) from public.orders o),
    'cases',(select jsonb_agg(to_jsonb(rc) order by rc.id) from public.razorpay_review_cases rc),
    'obs',(select jsonb_agg(to_jsonb(eo) order by eo.id) from public.razorpay_evidence_observations eo)
  ) into after_snap;
  if before_snap is distinct from after_snap then
    raise exception 'Rollback probe failed to restore all affected state';
  end if;
end;
$reconciliation_and_release$;

rollback;
