const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawnSync } = require('node:child_process');
require('reflect-metadata');

// Synthetic environment: never load real secrets or make a Stripe request.
Object.assign(process.env, {
  PRODUCTION: 'false', API_HOST: '127.0.0.1', API_HOST_FULL: 'http://localhost:3333',
  API_PREFIX: 'api', PORT: '3333', JWT_SECRET_KEY: 'test', JWT_REFRESH_SECRET: 'test',
  SALT: '8', DATABASE_HOST: 'invalid.test', DATABASE_PORT: '3306', DATABASE_USER: 'test',
  DATABASE_PASSWORD: 'test', DATABASE_NAME: 'test', DATABASE_SYNC: 'false',
  SMTP_HOST: 'invalid.test', SMTP_PORT: '1025', SMTP_EMAIL: 'test@example.test',
  SMTP_PASS: 'test', WEB_UI_URL: 'http://localhost:4201/',
  FREEMIUM_MODE: 'test', FREEMIUM_FREE_LESSONS: '3', FREEMIUM_PRICE_CENTS: '5000',
  FREEMIUM_ACCESS_MONTHS: '12', STRIPE_SECRET_KEY: 'sk_test_no_real_key',
  STRIPE_WEBHOOK_SECRET: 'whsec_no_real_key',
});
const { addAccessMonths } = require('../dist/app/feat/access/access.config');
const { AccessService } = require('../dist/app/feat/access/access.service');
const { User } = require('../dist/app/feat/users/types/user.entity');

test('calendar months preserve the day and clamp leap day', () => {
  assert.equal(addAccessMonths(new Date('2024-02-29T10:00:00Z'), 12).toISOString(), '2025-02-28T10:00:00.000Z');
  assert.equal(addAccessMonths(new Date('2026-01-31T10:00:00Z'), 1).toISOString(), '2026-02-28T10:00:00.000Z');
});
test('test mode refuses production environment and live keys', () => {
  for (const overrides of [{ PRODUCTION: 'true' }, { STRIPE_SECRET_KEY: 'sk_live_never' }]) {
    const proc = spawnSync(process.execPath, ['-e', "require('./dist/app/feat/access/access.config')"], {
      cwd: require('node:path').join(__dirname, '..'),
      env: { ...process.env, ...overrides }, encoding: 'utf8',
    });
    assert.notEqual(proc.status, 0);
    assert.match(proc.stderr, /Invalid freemium test configuration/);
  }
});
test('disabled production configuration does not require Stripe secrets', () => {
  const proc = spawnSync(process.execPath, ['-e', "require('./dist/app/feat/access/access.config')"], {
    cwd: require('node:path').join(__dirname, '..'),
    env: { ...process.env, PRODUCTION: 'true', FREEMIUM_MODE: 'off', STRIPE_SECRET_KEY: '', STRIPE_WEBHOOK_SECRET: '' },
  });
  assert.equal(proc.status, 0);
});
test('checkout uses server-side parameters, reuses an open session and never enables live mode', async () => {
  const uuid = '11111111-1111-4111-8111-111111111111';
  const user = { uuid, email: 'ci@example.test', isActive: true, closed: false, role: 'USER', subscribed: false };
  let saved; let calls = 0;
  const users = { findOne: async () => user };
  const purchases = {
    findOne: async query => query.where.paidAt ? (saved ?? null) : null,
    insert: async purchase => { saved = purchase; },
  };
  const ds = { transaction: fn => fn({ getRepository: entity => entity === User ? users : purchases }) };
  const service = new AccessService(ds, users, purchases);
  service.stripe = { checkout: { sessions: { create: async params => {
    calls++;
    assert.equal(params.mode, 'payment');
    assert.equal(params.line_items[0].price_data.unit_amount, 5000);
    assert.equal(params.line_items[0].price_data.currency, 'eur');
    assert.equal(params.client_reference_id, uuid);
    assert.equal(params.metadata.lmc_user_uuid, uuid);
    assert.equal(params.success_url, 'http://localhost:4201/app/dashboard?payment=success');
    assert.equal(params.cancel_url, 'http://localhost:4201/app/dashboard?payment=cancelled');
    return { id: 'cs_test_mock', livemode: false, mode: 'payment', url: 'https://checkout.stripe.com/test-example',
      expires_at: Math.floor(Date.now()/1000)+3600 };
  } } } };
  assert.deepEqual(await service.createCheckout(uuid), { url: 'https://checkout.stripe.com/test-example' });
  assert.equal(saved.amountCents, 5000);
  assert.equal(saved.accessMonths, 12);
  assert.equal(saved.paidAt, null);
  await service.createCheckout(uuid);
  assert.equal(calls, 1);
  user.subscribed = true;
  await assert.rejects(service.createCheckout(uuid), e => e.getStatus() === 403);
});
