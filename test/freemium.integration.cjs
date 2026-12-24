// Runs INSIDE a disposable CI API container. No real Stripe requests or credentials.
const assert = require('node:assert/strict');
const { randomUUID, createHmac } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const mysql = require('mysql2/promise');
const bcrypt = require('bcrypt');
const { test } = require('node:test');

assert.equal(process.env.DATABASE_NAME, 'lmc_freemium_ci');
assert.equal(process.env.DATABASE_SYNC, 'true');
assert.equal(process.env.PRODUCTION, 'false');
assert.equal(process.env.FREEMIUM_MODE, 'test');
assert.equal(process.env.STRIPE_SECRET_KEY, 'sk_test_ci_not_a_real_key');
assert.equal(process.env.STRIPE_WEBHOOK_SECRET, 'whsec_ci_not_a_real_secret');

const API = 'http://127.0.0.1:3333/api';
const secret = process.env.STRIPE_WEBHOOK_SECRET;
const pwd = 'FreemiumTest42!';
const pdf = Buffer.from('%PDF-1.4\n% disposable CI fixture only\n%%EOF\n');

async function req(path, { method = 'GET', token, body, form, expect = 200, signature } = {}) {
  const headers = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (signature) headers['Stripe-Signature'] = signature;
  const res = await fetch(API + path, { method, headers, body: form ?? (typeof body === 'string' ? body : body === undefined ? undefined : JSON.stringify(body)), signal: AbortSignal.timeout(10000) });
  assert.equal(res.status, expect, method + ' ' + path + ' expected ' + expect);
  return res;
}
async function data(path, options) { return (await (await req(path, options)).json()).data; }
async function webhook(event, expect = 200, tampered = false) {
  const body = JSON.stringify(event);
  const ts = Math.floor(Date.now()/1000);
  const sig = createHmac('sha256', secret).update(ts + '.' + body).digest('hex');
  return req('/access/webhook', { method: 'POST', body, expect, signature: 't=' + ts + ',v1=' + (tampered ? '0'.repeat(64) : sig) });
}
function event(sessionId, userUuid, props = {}) {
  const created = Math.floor(Date.now()/1000);
  return { id: 'evt_' + randomUUID(), object: 'event', created, livemode: false, type: 'checkout.session.completed',
    data: { object: { id: sessionId, object: 'checkout.session', livemode: false, mode: 'payment',
      payment_status: 'paid', amount_total: 5000, currency: 'eur', payment_intent: 'pi_' + sessionId,
      client_reference_id: userUuid, metadata: { lmc_user_uuid: userUuid, lmc_access: 'test' }, ...props } } };
}
test('real API and MySQL: free, paid, expired, manual admin, signed webhooks and direct file paths', { timeout: 90000 }, async () => {
  let ready = false;
  for (let i=0; i<60; i++) {
    try { if ((await fetch(API+'/courses', { signal: AbortSignal.timeout(2000) })).ok) { ready = true; break; } } catch {}
    await delay(1000);
  }
  assert.ok(ready, 'API ready');
  const db = await mysql.createConnection({
    host: process.env.DATABASE_HOST, user: process.env.DATABASE_USER,
    password: process.env.DATABASE_PASSWORD, database: process.env.DATABASE_NAME,
  });
  try {
    assert.equal((await db.query('SELECT DATABASE() AS db'))[0][0].db, 'lmc_freemium_ci');
    const hash = await bcrypt.hash(pwd, 8);
    async function user(label, role='USER', subscribed=false) {
      const uuid = randomUUID(), email = label+'@example.test';
      await db.execute('INSERT INTO users (uuid,email,password,isActive,role,subscribed) VALUES (?,?,?,1,?,?)',[uuid,email,hash,role,subscribed]);
      const { accessToken } = await data('/auth/login', { method:'POST', body:{ email, password:pwd, uuid: '00000000-0000-4000-8000-000000000000' } });
      assert.ok(accessToken);
      assert.equal(JSON.parse(Buffer.from(accessToken.split('.')[1], 'base64url').toString()).sub, uuid);
      return {uuid, token:accessToken};
    }
    const admin = await user('admin','ADMIN');
    const free = await user('free');
    const manual = await user('manual','USER',true);
    const expired = await user('expired');
    for(let i=0;i<4;i++){
      const form = new FormData();
      form.set('color','#123456');
      form.set('script',new Blob([pdf],{type:'application/pdf'}),'fixture.pdf');
      await req('/admin/courses',{method:'POST',form,token:admin.token,expect:201});
    }
    assert.equal((await data('/courses')).length,4);
    await req('/access',{expect:401});
    await req('/access/checkout',{method:'POST',expect:401});
    assert.equal((await data('/access',{token:free.token})).fullAccess,false);
    for(const n of [1,2,3]){
      const res = await req('/courses/'+n+'/files/script',{token:free.token});
      assert.deepEqual(Buffer.from(await res.arrayBuffer()),pdf);
    }
    for(const path of ['/courses/4/files/script','/courses/4/files/script/download','/courses/4/download']){
      await req(path,{token:free.token,expect:403});
      await req(path,{expect:401});
      await req(path,{token:admin.token});
      await req(path,{token:manual.token});
    }
    await req('/courses/currentLesson?index=3',{method:'PATCH',token:free.token,expect:403});
    await req('/courses/currentLesson?index=2',{method:'PATCH',token:free.token});
    await req('/courses/0/files/script',{token:free.token,expect:422});
    assert.equal((await data('/access',{token:manual.token})).fullAccess,true);
    await req('/access/checkout',{method:'POST',token:admin.token,expect:403});
    // A pending session is synthetic, mirroring the stored order after Stripe Checkout creation.
    const addPurchase = async (id, uuid, paidAt=null, expiry=null) =>
      db.execute('INSERT INTO access_purchases (sessionId,userUuid,amountCents,accessMonths,currency,checkoutUrl,checkoutExpiresAt,paidAt,validUntil) VALUES (?,?,5000,12,\'eur\',NULL,DATE_ADD(NOW(),INTERVAL 1 HOUR),?,?)',[id,uuid,paidAt,expiry]);
    await addPurchase('cs_test_expired',expired.uuid,new Date('2024-01-01'),new Date('2025-01-01'));
    assert.equal((await data('/access',{token:expired.token})).fullAccess,false);
    await req('/courses/4/download',{token:expired.token,expect:403});
    await addPurchase('cs_test_ci_paid',free.uuid);
    await webhook(event('cs_test_ci_paid',free.uuid),422,true);
    await webhook(event('cs_test_ci_paid',free.uuid,{payment_status:'unpaid'}));
    await webhook(event('cs_test_ci_paid',free.uuid,{amount_total:1}),422);
    await webhook(event('cs_test_ci_paid',manual.uuid),422);
    assert.equal((await data('/access',{token:free.token})).fullAccess,false);
    const valid=event('cs_test_ci_paid',free.uuid);
    await webhook({...valid,livemode:true},422);
    await webhook(valid);
    const active = await data('/access',{token:free.token});
    assert.equal(active.fullAccess,true);
    assert.ok(new Date(active.expiresAt)>new Date());
    await webhook({...valid,id:'evt_retry'});
    assert.equal((await data('/access',{token:free.token})).expiresAt,active.expiresAt);
    assert.equal((await db.query("SELECT COUNT(*) AS count FROM access_purchases WHERE sessionId='cs_test_ci_paid' AND paidAt IS NOT NULL"))[0][0].count,1);
    const res = await req('/courses/4/files/script/download',{token:free.token});
    assert.deepEqual(Buffer.from(await res.arrayBuffer()),pdf);
    const zip = await req('/courses/4/download',{token:free.token});
    assert.equal(Buffer.from(await zip.arrayBuffer()).subarray(0,2).toString(),'PK');
    await req('/courses/currentLesson?index=3',{method:'PATCH',token:free.token});
  } finally { await db.end(); }
});
