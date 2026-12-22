// Run via test_postgres_inventory_transactions.mjs --razorpay-standard.
// HTTP to Razorpay is simulated. Express, signatures, checkout SQL and ledgers are real.
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import supertest from 'supertest';
import { tsImport } from 'tsx/esm/api';

export async function testStandardCheckout(sql, quote) {
  const tag = randomUUID().slice(0,8).toUpperCase();
  const serial = 'RZ-' + tag;
  const coupon = 'CP' + tag;
  const seed = async (name,price) => sql(`insert into public.products(serial_number,name,slug,price,stock,variants,category)
    values('${name}','Test','${name.toLowerCase()}',${price},1,'[{"id":"${name}-0","size":"M","stock":1}]','clothing')`);
  await seed(serial,101000);
  await seed(serial+'B',99999);
  await sql(`insert into public.coupons(code,discount_type,discount_value,usage_limit,per_customer_limit) values('${coupon}','FIXED',1000,1,null)`);
  Object.assign(process.env, {
    NODE_ENV:'test', LOG_LEVEL:'silent', SUPABASE_URL:'http://127.0.0.1:59999',
    SUPABASE_SERVICE_ROLE_KEY:'disposable-service-role-test-key', RAZORPAY_MODE:'test',
    RAZORPAY_ENABLED:'true', RAZORPAY_KEY_ID:'rzp_test_fixture', RAZORPAY_KEY_SECRET:randomUUID(),
    RAZORPAY_WEBHOOK_SECRET:randomUUID(), GUEST_ORDER_TOKEN_SECRET:randomUUID(),
    STOREFRONT_CHECKOUT_ENABLED:'true', MONETARY_RECONCILIATION_VERIFIED:'true',
    EMAIL_API_KEY:'', UPSTASH_REDIS_REST_URL:'',
    CRON_SECRET:randomUUID(), VERCEL_ENV:'development',
  });
  let deny = false;
  let refunds = [];
  let initial;
  let creates = 0;
  let evidence;
  const orders = [];
  globalThis.fetch = async (input, init) => {
    const url = new URL(input.url || input);
    if (url.origin === 'https://api.razorpay.com') {
      if (url.pathname === '/v1/orders' && init.method === 'POST') {
        if (deny === true) {
          const ref = quote(initial.orderNumber);
          const args = ["'test'",ref,quote(initial.creationToken),'right('+ref+',40)',"'AUTHENTICATION_FAILED'",'0'];
          const release = values => 'select public.checkout_release_denied_creation('+values.join(',')+')';
          for (const flag of ['is_reservation_held=true','is_payment_unresolved=true',"utr_number='unverified'"]) {
            await assert.rejects(sql('begin; update public.orders set '+flag+' where order_number='+ref+';'+release(args)+';rollback;'),/Cannot release/);
          }
          // Historical cancellation reconciliation evidence must never authorize automatic Razorpay release.
          await assert.rejects(sql(`begin;
            insert into public.order_cancellation_reconciliations(order_id,inventory_decision,reason,actor_id,actor_email,item_count)
            select id,'NO_STOCK_CHANGE','Historical reconciliation fixture',gen_random_uuid()::text,'owner@example.test',
              (select count(*)::integer from public.order_items where order_id=o.id)
            from public.orders o where order_number=${ref};
            ${release(args)};
            rollback;`), /Cannot release/);
          // Preserve the historical reconciliation branch in inventory_release_order itself.
          const reconciled = await sql(`begin;
            delete from public.inventory_movements where order_id=(select id from public.orders where order_number=${ref});
            delete from public.inventory_reservations where order_id=(select id from public.orders where order_number=${ref});
            insert into public.order_cancellation_reconciliations(order_id,inventory_decision,reason,actor_id,actor_email,item_count)
            select id,'NO_STOCK_CHANGE','Historical reconciliation fixture',gen_random_uuid()::text,'owner@example.test',
              (select count(*)::integer from public.order_items where order_id=o.id)
            from public.orders o where order_number=${ref};
            insert into public.order_cancellation_reconciliation_items
              (order_id,order_item_id,product_id,serial_number_snapshot,product_name_snapshot,selected_variant,variant_key,
               quantity,stock_before,stock_after,restored_quantity)
            select oi.order_id,oi.id,oi.product_id,oi.serial_number,coalesce(oi.name,'Unknown product'),oi.size,null,
              oi.quantity,0,0,0
            from public.order_items oi join public.orders o on o.id=oi.order_id where o.order_number=${ref};
            select public.inventory_release_order((select id from public.orders where order_number=${ref}),'manual reconciliation','owner-fixture');
            rollback;`);
          assert.equal(reconciled, '0');
          for (let i=0;i<args.length;i++) {
            await assert.rejects(sql(release(args.with(i,'null'))), /Invalid rejection evidence/);
          }
          await assert.rejects(sql(release(args.with(5,'1'))),/Invalid rejection evidence/);
        }
        if (deny) return Response.json({error:{code:'BAD_REQUEST_ERROR',description:'Authentication failed'}}, { status: 401 });
        const body = JSON.parse(init.body);
        assert.ok(body.receipt.length <= 40);
        const order = { ...body, id:'order_'+tag+(++creates), status:'created' };
        orders.push(order);
        return Response.json(order);
      }
      if (url.pathname === '/v1/orders') {
        if (deny === 'timeout') throw new Error('provider timeout');
        const receipt = url.searchParams.get('receipt');
        const items = deny === 'exists' ? [{receipt,id:'order_preexisting'}] : orders.filter(o=>o.receipt===receipt);
        return Response.json({entity:'collection',count:items.length,items});
      }
      if (url.pathname.endsWith('/refunds')) return Response.json({items:refunds});
      if (url.pathname.endsWith('/payments')) return Response.json({items:evidence ? [evidence] : []});
      if (url.pathname.startsWith('/v1/orders/')) return Response.json(orders.find(o=>url.pathname.endsWith(o.id)));
      if (url.pathname.startsWith('/v1/payments/')) return Response.json(evidence);
    }
    assert.equal(url.origin,process.env.SUPABASE_URL);
    try {
      if (url.pathname === '/rest/v1/orders') {
        if (url.searchParams.has('created_at')) {
          assert.equal(url.searchParams.get('razorpay_mode'),'eq.test');
          assert.equal(url.searchParams.get('payment_status'),'eq.PENDING');
          return Response.json(JSON.parse(await sql(`select coalesce(jsonb_agg(to_jsonb(q)),'[]') from
            (select order_number,razorpay_order_id,total_amount from public.orders where status='PENDING'
             and payment_status='PENDING' and razorpay_mode='test' and created_at<now()-interval '1 hour') q`)));
        }
        const number = url.searchParams.get('order_number').slice(3);
        const row = await sql('select to_jsonb(o) from public.orders o where order_number='+quote(number));
        return Response.json([JSON.parse(row)]);
      }
      const fn = url.pathname.split('/').pop();
      assert.ok(['process_storefront_checkout','checkout_flag_razorpay_review','checkout_release_denied_creation','checkout_bind_razorpay','checkout_record_razorpay'].includes(fn));
      const args = Object.entries(JSON.parse(init.body)).map(([k,v]) => {
        assert.match(k,/^p_[a-z_]+$/);
        return k+' => '+(v == null ? 'null' : quote(typeof v === 'object' ? JSON.stringify(v) : v));
      });
      const result = await sql('set role service_role; select public.'+fn+'('+args.join(',')+')');
      if (fn === 'process_storefront_checkout' && deny === true) initial = JSON.parse(result);
      return Response.json(result === 't' ? true : result === 'f' ? false : JSON.parse(result));
    } catch (error) {
      return Response.json({message:error.stderr || error.message},{status:400});
    }
  };
  const {createApp} = await tsImport('../backend/src/app.ts',import.meta.url);
  const api = supertest(createApp());
  const path = '/api/v1/payments/razorpay/';
  const checkout = (key, name=serial, method='RAZORPAY') => api.post('/api/v1/orders').set('Idempotency-Key',key).send({
    customer:{name:'Test Buyer',email:'test@example.test',phone:'9000000001'},
    shippingAddress:{addressLine:'1 Test Street',city:'Mumbai',state:'Maharashtra',postalCode:'400001'},
    items:[{serialNumber:name,variantId:name+'-0',quantity:1,size:'M'}],paymentMethod:method,
    promoCode:name===serial?coupon:undefined,
  });
  await assert.rejects(sql("set role service_role; select public.process_storefront_checkout('test','enquiry','test',null,'{}','{}','[]','WHATSAPP_UPI',null,null,null,null,null)"), /PAYMENT_METHOD_UNAVAILABLE/);
  assert.equal(await sql("select count(*) from public.checkout_idempotency_keys"),'0');
  for (const failure of ['timeout','exists']) {
    deny = failure;
    const name = serial+failure.toUpperCase();
    await seed(name,100000);
    const held = await checkout(randomUUID(),name);
    assert.equal(held.body.error?.code,'CHECKOUT_IN_PROGRESS',JSON.stringify(held.body));
    assert.equal(await sql("select stock from public.products where serial_number="+quote(name)),'0');
    assert.equal(await sql("select count(*) from public.orders where razorpay_review_reason='UNCERTAIN'"),failure==='timeout'?'1':'2');
  }
  deny = true;
  const denied = await checkout(randomUUID());
  assert.equal(denied.body.error?.code,'PROVIDER_CREATION_DENIED',JSON.stringify(denied.body));
  assert.equal(await sql("select stock from public.products where serial_number="+quote(serial)),'1');
  assert.equal(await sql("select usage_count from public.coupons where code="+quote(coupon)),'0');
  deny = false;
  const [left,right] = (await sql("select order_number from public.orders where razorpay_review_reason='UNCERTAIN' order by id")).split(/\r?\n/);
  const bind = (number,id,mode='test') => sql("set role service_role; select public.checkout_bind_razorpay("+
    [mode,number,id].map(quote).join(',')+")");
  await assert.rejects(bind(left,'order_wrong_mode','live'),/binding rejected/);
  const bindings = await Promise.allSettled([bind(left,'order_race'),bind(right,'order_race')]);
  assert.equal(bindings.filter(b=>b.status==='fulfilled').length,1);
  assert.match(bindings.find(b=>b.status==='rejected').reason.message,/unique constraint/);
  const winner = bindings[0].status==='fulfilled' ? left : right;
  await assert.rejects(bind(winner,'order_replacement'),/binding rejected/);
  await assert.rejects(sql("select public.checkout_record_razorpay('live','order_race','pay_wrong',100000,'payment.failed','evt_wrong')"),/Order mismatch/);
  const captureArgs = ["'test'","'order_race'","'pay_test'",'100000',"'payment.captured'","'event_test'",'null','null'];
  for (let i=0;i<=5;i++) {
    await assert.rejects(sql('select public.checkout_record_razorpay('+captureArgs.with(i,'null').join(',')+')'), /Invalid gateway evidence/);
  }
  assert.equal(await sql("select count(*) from public.checkout_gateway_events"),'0');
  const key = randomUUID();
  const pair = await Promise.all([checkout(key),checkout(key)]);
  const first = pair.find(r=>r.status===201);
  assert.ok(first,JSON.stringify(pair.map(r=>r.body)));
  const order = first.body.data;
  assert.equal(order.totalAmount,100000);
  assert.equal(order.deliveryFee,0);
  const replay = await checkout(key);
  assert.deepEqual(replay.body.data,order);
  assert.equal(creates,1);
  const other = await Promise.all([checkout(randomUUID(),serial+'B'),checkout(randomUUID(),serial+'B')]);
  assert.equal(other.filter(r=>r.status===201).length,1,JSON.stringify(other.map(r=>r.body)));
  assert.equal(other.find(r=>r.status===201).body.data.deliveryFee,9000);
  assert.equal(creates,2);
  const hmac = (key,body) => createHmac('sha256',key).update(body).digest('hex');
  const guest = req => req.set('x-guest-order-token',order.guestAccessToken);
  const dismiss = await guest(api.post(path+'cancel')).send({orderNumber:order.orderNumber});
  assert.equal(dismiss.body.data?.reservationHeld,true,JSON.stringify(dismiss.body));
  evidence={id:'pay_'+tag,order_id:order.razorpay.orderId,status:'authorized',amount:100000,currency:'INR'};
  const verify = (sig=hmac(process.env.RAZORPAY_KEY_SECRET,evidence.order_id+'|'+evidence.id)) =>
    guest(api.post(path+'verify')).send({orderNumber:order.orderNumber,razorpay_order_id:evidence.order_id,
      razorpay_payment_id:evidence.id,razorpay_signature:sig});
  const hook = (event,id,invalid=false) => {
    const raw = JSON.stringify({event,payload:{payment:{entity:evidence}}},null,2);
    return api.post(path+'webhook').type('json').set('x-razorpay-event-id',tag+id)
      .set('x-razorpay-signature',hmac(process.env.RAZORPAY_WEBHOOK_SECRET,invalid?raw+' ':raw)).send(raw);
  };
  assert.equal((await verify('0'.repeat(64))).status,400);
  assert.equal((await verify()).status,400);
  assert.equal((await hook('payment.captured','capture',true)).status,400);
  assert.equal((await hook('payment.captured','capture')).status,400);
  assert.equal((await hook('payment.authorized','auth')).status,200);
  assert.equal((await checkout(key)).body.error?.code, 'CHECKOUT_IN_PROGRESS');
  const authorized = evidence;
  evidence={...authorized,id:'pay_failed'+tag,status:'failed'};
  assert.equal((await hook('payment.failed','failed')).status,200);
  const ledger = () => sql(`select concat_ws(':',o.payment_status,p.stock,p.variants->0->>'stock',c.usage_count,
    (select count(*) from public.coupon_redemptions where order_id=o.id),
    (select count(*) from public.inventory_movements where order_id=o.id),
    (select count(*) from public.payment_records where order_id=o.id),o.amount_paid_paise)
    from public.orders o,public.products p,public.coupons c where o.id='${order.id}' and p.serial_number='${serial}' and c.code='${coupon}'`);
  assert.equal(await ledger(),'PENDING:0:0:1:1:1:0:0');
  for (const mismatch of [{currency:'USD'},{amount:1},{order_id:'order_other'}]) {
    evidence={...authorized,status:'captured',...mismatch};
    assert.equal((await verify()).status,400);
  }
  evidence={...authorized,status:'captured'};
  const owner = randomUUID();
  const admin = async statement => JSON.parse(await sql("set request.jwt.claim.role='service_role'; set role service_role; "+statement));
  const financial = () => admin("select public.admin_get_order_financial_summary("+quote(order.id)+")");
  const cancel = () => admin("select public.admin_cancel_order("+quote(order.id)+",'Test cancellation',"+quote(owner)+"::uuid,null)");
  await sql(`insert into public.admin_users(id,email,role,full_name,password_hash)
    values('${owner}','owner@example.test','owner','Fixture Owner','fixture-only')`);
  await sql("update public.orders set created_at=now()-interval '2 days' where id="+quote(order.id));
  evidence={...authorized,status:'failed'};
  const review = await api.post('/api/v1/cron/expire-reservations')
    .set('Authorization','Bearer '+process.env.CRON_SECRET).send({expiryHours:1});
  assert.equal(review.body.data?.inventoryReviewCount,1,JSON.stringify(review.body));
  assert.equal(review.body.data.restoredItemsCount,0);
  assert.equal(await sql("select razorpay_review_reason from public.orders where id="+quote(order.id)),'ABANDONED');
  assert.equal(await ledger(),'PENDING:0:0:1:1:1:0:0');
  evidence={...authorized,status:'captured'};
  assert.equal((await financial()).manualReconciliationRequired,true);
  const results=await Promise.all([cancel(),hook('payment.captured','capture'),hook('payment.captured','capture'),verify()]);
  assert.equal(results[0].outcome,'PAYMENT_REVIEW');
  for(const result of results.slice(1)) assert.equal(result.status,200,JSON.stringify(result.body));
  assert.equal(await ledger(),'PAID:0:0:1:1:1:1:100000');
  assert.equal(await sql("select count(*) from public.checkout_gateway_events where event_id="+quote(tag+'capture')),'1');
  await assert.rejects(sql("set role service_role; select public.checkout_release_denied_creation('test',"+quote(order.orderNumber)+",gen_random_uuid(),right("+quote(order.orderNumber)+",40),'AUTHENTICATION_FAILED',0)"),/Cannot release/);
  assert.equal(await ledger(),'PAID:0:0:1:1:1:1:100000');
  assert.equal((await financial()).manualReconciliationRequired,false);
  assert.equal((await financial()).netCollectedPaise,100000);
  assert.equal((await cancel()).outcome,'PAYMENT_REVIEW');
  const approved = (suffix, amount) => ({
    id:'rfnd_'+tag+suffix,payment_id:evidence.id,status:'processed',amount,currency:'INR',
  });
  const insertRefund = r => `insert into public.refunds(order_id,amount_paise,reason,status,razorpay_payment_id,razorpay_refund_id,idempotency_key)
    values('${order.id}',${r.amount},'Test refund','APPROVED','${evidence.id}','${r.id}','key_${r.id}')`;
  const refund = r => {
    const raw = JSON.stringify({event:'refund.processed',payload:{refund:{entity:r}}});
    return api.post(path+'webhook').type('json').set('x-razorpay-event-id',tag+r.id)
      .set('x-razorpay-signature',hmac(process.env.RAZORPAY_WEBHOOK_SECRET,raw)).send(raw);
  };
  const [a,b,c] = [approved('A',25000),approved('B',35000),approved('C',40000)];
  await sql([a,b,c].map(insertRefund).join(';'));
  await assert.rejects(sql(insertRefund(a).replace('key_','second_')),/unique constraint/);
  assert.equal((await refund(a)).status,400);
  refunds = [a,b,c];
  // A failed settlement still counts against the ceiling. Roll back the inconsistent fixture.
  await assert.rejects(sql("begin;"+insertRefund(approved('EXCESS',1)).replace("'APPROVED'","'FAILED'")+
    "; select public.checkout_record_razorpay('test',null,"+quote(evidence.id)+",25000,'refund.processed','over',null,"+quote(a.id)+"); rollback;"),/Refund requires review/);
  assert.equal((await refund(a)).status,200);
  assert.equal((await financial()).netCollectedPaise,75000);
  assert.equal((await financial()).paymentStatus,'PARTIALLY_REFUNDED');
  const settled = await Promise.all([refund(b),refund(b),refund(c),cancel()]);
  for(const response of settled.slice(0,3)) assert.equal(response.status,200,JSON.stringify(response.body));
  assert.ok(['PAYMENT_REVIEW','CANCELLED'].includes(settled[3].outcome));
  assert.equal((await financial()).netCollectedPaise,0);
  assert.equal((await cancel()).outcome,'CANCELLED');
  assert.equal((await cancel()).restored_items_count,0);
  assert.equal(await ledger(),'REFUNDED:1:1:1:1:2:1:100000');
  console.log('Standard checkout integration passed with simulated gateway and local PostgreSQL.');
}
