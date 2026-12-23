-- Disposable SQL contract tests. Run only against the isolated local test database
-- after the migration chain, never against a hosted project.
begin;
select set_config('request.jwt.claim.role','service_role',true);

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
  admin_id uuid;
begin
  if public.razorpay_observation_storage_key('obs-v1-','known-vector',decode(repeat('11',32),'hex'))
      <> 'obs-v1-f8970e5a49aee375b8adf92381c330a5c8ce8ff26a6f5437a8fddf8a331caf1f'
    or public.razorpay_observation_storage_key('conflict-v1-','known-vector',decode(repeat('11',32),'hex'))
      <> 'conflict-v1-a6d30a794519d13cc1aa10f492d993ef2e3cc9f558a7e496411c6ba0132230b0' then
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
  if pg_get_indexdef('public.uq_orders_razorpay_order_id'::regclass) <>
       'CREATE UNIQUE INDEX uq_orders_razorpay_order_id ON public.orders USING btree (razorpay_order_id) WHERE (razorpay_order_id IS NOT NULL)'
     or pg_get_indexdef('public.uq_orders_razorpay_payment_id'::regclass) <>
       'CREATE UNIQUE INDEX uq_orders_razorpay_payment_id ON public.orders USING btree (razorpay_payment_id) WHERE (razorpay_payment_id IS NOT NULL)'
     or pg_get_indexdef('public.uq_payment_records_payment_id'::regclass) <>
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
    if sqlerrm<>'ROLLBACK_WEAK_MODE_PREFLIGHT_FIXTURE' then raise; end if;
  end;
  begin
    alter table public.activity_audit_logs alter column actor_email type varchar using actor_email::varchar;
    if public.razorpay_preflight_column_matches('public.activity_audit_logs'::regclass,'actor_email','text'::regtype,false) then
      raise exception 'Incompatible audit actor column passed exact preflight comparison';
    end if;
    raise exception 'ROLLBACK_AUDIT_TYPE_PREFLIGHT_FIXTURE';
  exception when raise_exception then
    if sqlerrm<>'ROLLBACK_AUDIT_TYPE_PREFLIGHT_FIXTURE' then raise; end if;
  end;
  select proowner into binding_owner from pg_proc where oid='public.checkout_bind_razorpay(text,text,text)'::regprocedure;
  select proowner into resolution_owner from pg_proc where oid='public.razorpay_resolve_review_case(uuid,uuid,text,text,text,jsonb,bytea)'::regprocedure;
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
     or not has_function_privilege('service_role','public.razorpay_resolve_review_case(uuid,uuid,text,text,text,jsonb,bytea)','execute') then
    raise exception 'Dependency or evidence RPC grants do not match the required contract';
  end if;
  if has_table_privilege('service_role','public.razorpay_provider_orders','insert')
    or has_table_privilege('service_role','public.razorpay_evidence_observations','update')
    or has_table_privilege('service_role','public.razorpay_review_cases','delete')
    or has_function_privilege('authenticated','public.razorpay_resolve_review_case(uuid,uuid,text,text,text,jsonb,bytea)','execute')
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
      'public.razorpay_resolve_review_case(uuid,uuid,text,text,text,jsonb,bytea)'] loop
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
  if result->>'recorded'<>'true' or result->>'reviewRequired'<>'true' then raise exception 'Order observation/review failed'; end if;
  result:=public.razorpay_record_order_observation('test','ORD-JOURNAL-TEST-1','order_journal_1','ORD-JOURNAL-TEST-1',
    1000,'INR','created','CREATE_RESPONSE','same-key',fp1,'BIND_FAILED');
  if result->>'duplicate'<>'true' then raise exception 'Exact retry was not idempotent'; end if;
  result:=public.razorpay_record_order_observation('test','ORD-JOURNAL-TEST-1','order_journal_1','ORD-JOURNAL-TEST-1',
    1000,'INR','created','CREATE_RESPONSE','same-key',fp2,'BIND_FAILED');
  if result->>'associationState'<>'CONFLICT' then raise exception 'Changed fingerprint was not preserved as conflict'; end if;
  result:=public.razorpay_record_order_observation('test','ORD-JOURNAL-TEST-1','order_journal_1','ORD-JOURNAL-TEST-1',
    1000,'INR','created','CREATE_RESPONSE','same-key',fp1,'BIND_FAILED');
  if result->>'observationState'<>'CONSISTENT_CLAIM' or result->>'associationState'<>'CONFLICT'
      or result->>'reviewRequired'<>'true' or result->>'reviewCaseStatus'<>'OPEN' then
    raise exception 'Order retry did not distinguish historical from current association state';
  end if;
  if (select count(*) from public.razorpay_evidence_observations where mode='test' and original_observation_key='same-key')<>2
    then raise exception 'Original and conflict observations were not both preserved'; end if;
  result:=public.razorpay_record_order_observation('test','ORD-JOURNAL-TEST-1','order_journal_1','ORD-JOURNAL-TEST-1',
    1000,'INR','created','CREATE_RESPONSE','same-key',fp2,'BIND_FAILED');
  if result->>'duplicate'<>'true' then raise exception 'Repeated conflict fingerprint was not idempotent'; end if;
  result:=public.razorpay_record_order_observation('test','ORD-JOURNAL-TEST-1','order_journal_1','ORD-JOURNAL-TEST-1',
    1000,'INR','created','CREATE_RESPONSE','same-key',decode(repeat('33',32),'hex'),'BIND_FAILED');
  if result->>'associationState'<>'CONFLICT'
    or (select count(*) from public.razorpay_evidence_observations where mode='test' and original_observation_key='same-key')<>3
    then raise exception 'Third conflicting fingerprint was lost'; end if;

  begin
    insert into public.razorpay_provider_orders(mode,provider_order_id) values('test','order_journal_1');
    raise exception 'Provider identity uniqueness did not reject duplicate';
  exception when unique_violation then null; end;
  begin
    insert into public.razorpay_payment_identities(mode,payment_id) values('test','pay_journal_1');
    raise exception 'Payment identity uniqueness did not reject duplicate';
  exception when unique_violation then null; end;
  insert into public.razorpay_payment_identities(mode,payment_id) values('live','pay_journal_1');

  result:=public.razorpay_record_order_observation('test','ORD-JOURNAL-TEST-2','order_journal_1','ORD-JOURNAL-TEST-2',
    1000,'INR','created','RECEIPT_RECONCILIATION','cross-order',fp1,'RECONCILED');
  if result->>'associationState'<>'CONFLICT' then raise exception 'Cross-order provider claim was not conflicted'; end if;
  if (select count(*) from public.razorpay_review_cases where order_id in (o1,o2) and status='OPEN')<>2
    then raise exception 'Both orders must retain an open review case'; end if;
  if (select count(*) from public.razorpay_review_case_events where case_id in
       (select id from public.razorpay_review_cases where order_id=o1 and status='OPEN'))<2
    then raise exception 'New conflict reason was not appended to existing case'; end if;

  -- Different observations with the same reason and fingerprint each retain a case link.
  perform public.razorpay_record_order_observation('test','ORD-JOURNAL-TEST-1','order_review_event','ORD-JOURNAL-TEST-1',
    1000,'INR','created','CREATE_RESPONSE','same-fingerprint-a',fp1,'BIND_FAILED');
  perform public.razorpay_record_order_observation('test','ORD-JOURNAL-TEST-1','order_review_event','ORD-JOURNAL-TEST-1',
    1000,'INR','created','CREATE_RESPONSE','same-fingerprint-b',fp1,'BIND_FAILED');
  if (select count(*) from public.razorpay_review_case_events e join public.razorpay_review_cases c on c.id=e.case_id
      where c.order_id=o1 and e.reason='BIND_FAILED' and e.evidence_fingerprint=fp1
        and e.evidence_observation_id in (select id from public.razorpay_evidence_observations
          where original_observation_key in ('same-fingerprint-a','same-fingerprint-b')))<>2 then
    raise exception 'Separate observations with matching fingerprints lost review-event linkage';
  end if;

  -- Distinct payment identities under one provider order remain separate observations.
  insert into public.razorpay_provider_orders(mode,provider_order_id) values('test','order_journal_pay') returning id into po;
  insert into public.razorpay_payment_identities(mode,payment_id) values('test','pay_journal_1') returning id into pi1;
  insert into public.razorpay_payment_identities(mode,payment_id) values('test','pay_journal_2') returning id into pi2;
  if pi1=pi2 then raise exception 'Distinct payment IDs collapsed'; end if;
  result:=public.razorpay_record_payment_observation('test','ORD-JOURNAL-TEST-1','order_journal_1','pay_journal_1',
    'order_journal_1',1000,'INR','captured',true,'CAPTURE_RECONCILIATION','pay-observation-1',fp1);
  if result->>'associationState'<>'CONFLICT' and result->>'associationState'<>'CLAIMED' then raise exception 'Unexpected payment state'; end if;
  result:=public.razorpay_record_payment_observation('test','ORD-JOURNAL-TEST-1','order_journal_1','pay_journal_2',
    'order_journal_1',1000,'INR','captured',true,'CAPTURE_RECONCILIATION','pay-observation-2',fp2);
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
      or sqlerrm<>'Unexpected payment observation storage-key collision' then raise; end if;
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
  exception when unique_violation then raised_collision:=true; end;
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
  if (select stock from public.products where id=fixture_product_id)<>0
     or (select status from public.inventory_reservations where id=fixture_reservation_id)<>'HELD'
     or (select count(*) from public.inventory_movements where product_id=fixture_product_id)<>2
     or (select count(*) from public.inventory_movements where reservation_id=fixture_reservation_id
         and movement_type='RESERVE' and stock_before=1 and stock_after=0 and quantity_delta=-1)<>1
     or (select coalesce(sum(quantity_delta),0) from public.inventory_movements where product_id=fixture_product_id)<>0 then
    raise exception 'Seeded held reservation fixture is not reconciled';
  end if;
  insert into public.orders(order_number,customer_name,customer_email,total_amount,subtotal,status,payment_status,
    payment_method,razorpay_mode,is_payment_unresolved,is_reservation_held)
  values('ORD-JOURNAL-TEST-4','Journal Test','journal4@example.invalid',1000,1000,'PENDING','PENDING','RAZORPAY','test',false,true)
  returning id into o4;
  perform public.razorpay_record_order_observation('test','ORD-JOURNAL-TEST-3','order_assoc_transition','ORD-JOURNAL-TEST-3',
    1000,'INR','created','CREATE_RESPONSE','assoc-first',fp1,'CREATED_UNBOUND');
  if (select association_state from public.razorpay_claimed_associations a join public.razorpay_provider_orders p
      on p.id=a.provider_order_identity_id where p.provider_order_id='order_assoc_transition' and a.claimed_order_id=o3)<>'CONSISTENT_CLAIM' then
    raise exception 'Initial provider association was not consistent';
  end if;
  result:=public.razorpay_record_order_observation('test','ORD-JOURNAL-TEST-4','order_assoc_transition','ORD-JOURNAL-TEST-4',
    1000,'INR','created','RECEIPT_RECONCILIATION','assoc-second',fp2,'RECONCILED');
  if result->>'associationState'<>'CONFLICT'
     or (select count(*) from public.razorpay_claimed_associations a join public.razorpay_provider_orders p
         on p.id=a.provider_order_identity_id where p.provider_order_id='order_assoc_transition' and a.association_state='CONFLICT')<>2
     or (select count(*) from public.razorpay_association_state_events e join public.razorpay_claimed_associations a on a.id=e.association_id
         join public.razorpay_provider_orders p on p.id=a.provider_order_identity_id
         where p.provider_order_id='order_assoc_transition' and e.next_state='CONFLICT')<>2
     or (select count(*) from public.razorpay_review_cases where order_id in (o3,o4) and status='OPEN')<>2 then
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
  if result->>'associationState'<>'CONSISTENT_CLAIM' then raise exception 'First captured payment claim was not consistent'; end if;
  result:=public.razorpay_record_payment_observation('test','ORD-JOURNAL-TEST-3','order_multi_capture','pay_capture_two',
    'order_multi_capture',1000,'INR','captured',true,'CAPTURE_RECONCILIATION','capture-two',fp2);
  if result->>'associationState'<>'CONFLICT' or result->>'reviewRequired'<>'true'
     or not exists(select from public.razorpay_review_case_events e join public.razorpay_review_cases c on c.id=e.case_id
       where c.order_id=o3 and e.reason='MULTIPLE_CAPTURES')
     or (select association_state from public.razorpay_claimed_associations where provider_order_identity_id=
       (select id from public.razorpay_provider_orders where mode='test' and provider_order_id='order_multi_capture')
       and claimed_order_id=o3)<>'CONFLICT'
     or (select count(*) from public.razorpay_evidence_observations where claimed_order_id=o3
       and observed_payment_id in ('pay_capture_one','pay_capture_two'))<>2
     or (select razorpay_payment_id from public.orders where id=o3) is not null then
    raise exception 'Multiple captured IDs were not preserved and escalated';
  end if;
  select (select count(*) from public.razorpay_association_state_events e join public.razorpay_evidence_observations x on x.id=e.observation_id
      where x.original_observation_key in ('capture-one','capture-two'))
       +(select count(*) from public.razorpay_review_case_events e join public.razorpay_evidence_observations x on x.id=e.evidence_observation_id
      where x.original_observation_key in ('capture-one','capture-two')) into event_count;
  result:=public.razorpay_record_payment_observation('test','ORD-JOURNAL-TEST-3','order_multi_capture','pay_capture_one',
    'order_multi_capture',1000,'INR','captured',true,'CAPTURE_RECONCILIATION','capture-one',fp1);
  if result->>'observationState'<>'CONSISTENT_CLAIM' or result->>'associationState'<>'CONFLICT'
      or result->>'reviewRequired'<>'true' or result->>'reviewCaseStatus'<>'OPEN'
      or event_count<>(select (select count(*) from public.razorpay_association_state_events e join public.razorpay_evidence_observations x on x.id=e.observation_id
        where x.original_observation_key in ('capture-one','capture-two'))
          +(select count(*) from public.razorpay_review_case_events e join public.razorpay_evidence_observations x on x.id=e.evidence_observation_id
        where x.original_observation_key in ('capture-one','capture-two'))
      or (select count(*) from public.razorpay_evidence_observations where original_observation_key in ('capture-one','capture-two'))<>2 then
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
  if before_inventory<>after_inventory then raise exception 'Evidence-only calls changed payment or inventory/fulfilment state'; end if;
  if (select status from public.inventory_reservations where id=fixture_reservation_id)<>'HELD'
     or (select stock from public.products where id=fixture_product_id)<>0
     or (select count(*) from public.inventory_movements where reservation_id=fixture_reservation_id and movement_type='RESERVE')<>1 then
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
      source,observation_kind,provider_order_identity_id,claimed_order_id,observed_receipt,observed_provider_order_id,
      observed_amount_paise,observed_currency,observed_provider_status,association_state,association_reason)
    values('test','missing-summary',public.razorpay_observation_storage_key('obs-v1-','missing-summary',fp1),fp1,
      'CREATE_RESPONSE','ORDER',po,o6,'ORD-JOURNAL-TEST-6','order_missing_summary',1000,'INR','created',
      'CONSISTENT_CLAIM',null) returning id into seeded_obs_id;
  result:=public.razorpay_record_order_observation('test','ORD-JOURNAL-TEST-6','order_missing_summary','ORD-JOURNAL-TEST-6',
      1000,'INR','created','CREATE_RESPONSE','missing-summary',fp1,'CREATED_UNBOUND');
  if result->>'duplicate'<>'true' or result->>'observationState'<>'CONSISTENT_CLAIM'
     or result->>'associationState'<>'UNRESOLVED' or result->>'currentAssociationMissing'<>'true'
     or result->>'reviewRequired'<>'true' or result->>'reviewCaseStatus'<>'MISSING_ASSOCIATION'
     or result->>'reviewCaseId' is not null
     or (select count(*) from public.razorpay_evidence_observations where id=seeded_obs_id)<>1 then
    raise exception 'Missing current association summary fell back to historical state';
  end if;
  insert into public.razorpay_review_cases(order_id,mode,status,resolved_at)
    values(o6,'test','RESOLVED',now()) returning id into missing_closed_case;
  insert into public.razorpay_review_cases(order_id,mode,status)
    values(o6,'test','OPEN') returning id into missing_open_case;
  result:=public.razorpay_record_order_observation('test','ORD-JOURNAL-TEST-6','order_missing_summary','ORD-JOURNAL-TEST-6',
      1000,'INR','created','CREATE_RESPONSE','missing-summary',fp1,'CREATED_UNBOUND');
  if result->>'associationState'<>'UNRESOLVED' or result->>'reviewCaseStatus'<>'OPEN'
     or result->>'reviewCaseId'<>missing_open_case::text or missing_closed_case is null then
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
  if result->>'duplicate'<>'true' or result->>'observationState'<>'CONSISTENT_CLAIM'
     or result->>'associationState'<>'UNRESOLVED' or result->>'currentAssociationMissing'<>'true'
     or result->>'reviewRequired'<>'true' or result->>'reviewCaseStatus'<>'OPEN'
     or result->>'reviewCaseId'<>missing_open_case::text
     or n<>(select count(*) from public.razorpay_evidence_observations where original_observation_key='missing-payment-summary') then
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
  if result->>'associationState'<>'CONFLICT'
     or (select count(*) from public.razorpay_review_cases where order_id in (o5,o6) and status='OPEN')<>2 then
    raise exception 'Evidence missed a prior authoritative provider binding';
  end if;
  perform public.razorpay_record_order_observation('test','ORD-JOURNAL-TEST-6','order_bind_after_evidence','ORD-JOURNAL-TEST-6',
    1000,'INR','created','CREATE_RESPONSE','evidence-first-binding',fp2,'CREATED_UNBOUND');
  begin
    perform public.checkout_bind_razorpay('test','ORD-JOURNAL-TEST-5','order_bind_after_evidence');
    raise exception 'Binding ignored an earlier conflicting evidence claim';
  exception when raise_exception then
    if sqlerrm='Binding ignored an earlier conflicting evidence claim'
      or sqlerrm<>'Provider binding conflicts with durable evidence' then raise; end if;
  end;
  if (select razorpay_order_id from public.orders where id=o5) is not distinct from 'order_bind_after_evidence' then
    raise exception 'Rejected binding changed the authoritative order ID';
  end if;
  begin
    perform public.checkout_bind_razorpay('test','ORD-JOURNAL-MISSING','order_missing_fixture');
    raise exception 'Missing-order binding unexpectedly succeeded';
  exception when raise_exception then
    if sqlerrm='Missing-order binding unexpectedly succeeded' or sqlerrm<>'Provider binding rejected' then raise; end if;
  end;

  -- A payment observation for one order must lock and review another order
  -- already authoritatively bound to the same provider order identity.
  if public.checkout_bind_razorpay('test','ORD-JOURNAL-TEST-1','order_payment_candidate') is not true then
    raise exception 'Could not seed authoritative payment candidate';
  end if;
  result:=public.razorpay_record_payment_observation('test','ORD-JOURNAL-TEST-2','order_payment_candidate',
    'pay_candidate_conflict','order_payment_candidate',1000,'INR','captured',true,'CAPTURE_RECONCILIATION',
    'payment-candidate-conflict',fp1);
  if result->>'associationState'<>'CONFLICT' or result->>'reviewRequired'<>'true'
     or (select count(*) from public.razorpay_review_case_events e join public.razorpay_review_cases c on c.id=e.case_id
       where c.order_id in (o1,o2) and e.reason='PAYMENT_ASSOCIATION_CONFLICT'
         and e.evidence_observation_id=(result->>'observationId')::uuid)<>2 then
    raise exception 'Authoritative provider order candidate did not receive durable conflict review';
  end if;
  result:=public.razorpay_record_payment_observation('test','ORD-JOURNAL-TEST-1','order_payment_candidate',
    'pay_candidate_owner','order_payment_candidate',1000,'INR','captured',true,'CAPTURE_RECONCILIATION',
    'payment-candidate-owner',fp2);
  if result->>'associationState'<>'CONFLICT' or result->>'reviewRequired'<>'true'
     or (select count(*) from public.razorpay_review_case_events e join public.razorpay_review_cases c on c.id=e.case_id
       where c.order_id in (o1,o2) and e.reason='PAYMENT_ASSOCIATION_CONFLICT'
         and e.evidence_observation_id=(result->>'observationId')::uuid)<>2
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
  select jsonb_build_object('status',status,'payment_status',payment_status,'razorpay_order_id',razorpay_order_id,
    'razorpay_payment_id',razorpay_payment_id,'amount_paid_paise',amount_paid_paise,'is_reservation_held',is_reservation_held)
    into after_order from public.orders where id=o1;
  if before_order<>after_order or n<>(select count(*) from public.payment_records where order_id=o1)
    then raise exception 'Evidence-only RPC changed financial/order state'; end if;
  if exists(select from public.inventory_movements where order_id in (o1,o2))
    then raise exception 'Evidence-only RPC wrote inventory movements'; end if;

  -- Resolution requires active owner. Matching retries are idempotent and audit commits with it.
  select id into admin_id from public.admin_users where role='owner' and is_active limit 1;
  if admin_id is null then raise exception 'Disposable SQL test requires an active owner fixture'; end if;
  if admin_id is not null then
    select id into po from public.razorpay_review_cases where order_id=o1 and status='OPEN';
    result:=public.razorpay_resolve_review_case(po,admin_id,'resolution-1','ACKNOWLEDGE','Evidence reviewed and retained.',
      jsonb_build_object('fixture',true),fp1);
    if result->>'resolved'<>'true' then raise exception 'Owner resolution failed'; end if;
    result:=public.razorpay_resolve_review_case(po,admin_id,'resolution-1','ACKNOWLEDGE','Evidence reviewed and retained.',
      jsonb_build_object('fixture',true),fp1);
    if result->>'duplicate'<>'true' then raise exception 'Resolution retry not idempotent'; end if;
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
    if result->>'duplicate'<>'true' or result->>'reviewCaseStatus'<>'OPEN'
       or result->>'reviewCaseId'<>fixture_reservation_id::text
       or n<>(select count(*) from public.razorpay_evidence_observations where original_observation_key='after-resolution-open') then
      raise exception 'Retry did not prefer the current OPEN case over closed history';
    end if;
    begin
      perform public.razorpay_resolve_review_case(po,admin_id,'bad-resolution','DELETE_EVIDENCE','Invalid operation requested.',
        jsonb_build_object('fixture',true),fp1);
      raise exception 'Invalid resolution code was accepted';
    exception when raise_exception then
      if sqlerrm='Invalid resolution code was accepted' then raise; end if;
    end;
    begin
      perform public.razorpay_resolve_review_case(po,admin_id,'spoof-resolution','ACKNOWLEDGE','Spoof attempt fixture reason.',
        jsonb_build_object('fixture',true),fp2);
      raise exception 'Conflicting resolution was accepted';
    exception when raise_exception then
      if sqlerrm='Conflicting resolution was accepted' then raise; end if;
    end;
  end if;
end;
$test$;

rollback;
