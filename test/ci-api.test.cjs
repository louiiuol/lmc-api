// Real HTTP integration tests for the disposable GitHub runner stack only.
// Do not point these tests at staging or production.
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { join } = require('node:path');

const API = 'http://127.0.0.1:3333/api';
const MAIL = 'http://127.0.0.1:8025';
const PASSWORD = 'TestPassword42!';
const NEW_PASSWORD = 'NewTestPassword43!';
const USER = 'ci-user@example.test';
const ADMIN = 'ci-admin@example.test';

function compose(args, input) {
  return execFileSync('docker', [
    'compose', '-p', 'lmc-ci', '-f', 'compose.prod.yaml',
    '-f', join(process.env.RUNNER_TEMP, 'lmc-ci.yaml'), ...args,
  ], { encoding: 'utf8', input });
}

before(() => {
  assert.equal(process.env.GITHUB_ACTIONS, 'true', 'Only run on GitHub Actions');
  assert.equal(process.env.DATABASE_NAME, 'lmc_ci');
  assert.ok(process.env.RUNNER_TEMP);
  const target = JSON.parse(compose(['exec', '-T', 'api', 'node', '-e',
    'console.log(JSON.stringify({db:process.env.DATABASE_NAME,sync:process.env.DATABASE_SYNC,prod:process.env.PRODUCTION,mail:process.env.SMTP_HOST,provider:process.env.MAIL_PROVIDER}))']));
  assert.deepEqual(target, { db: 'lmc_ci', sync: 'true', prod: 'false', mail: 'mailpit', provider: 'smtp' });
});

async function request(path, { method = 'GET', token, body, form, status = 200 } = {}) {
  const headers = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(API + path, {
    method, headers, body: form || (body === undefined ? undefined : JSON.stringify(body)),
    redirect: 'manual', signal: AbortSignal.timeout(10000),
  });
  assert.equal(response.status, status, method + ' ' + path + ' HTTP status');
  return response;
}
async function data(path, options) {
  return (await (await request(path, options)).json()).data;
}

function decodeEntities(value) {
  return value.replace(/&(?:amp|quot|apos|#39|#x27|#x3D|#61);/gi, entity => {
    const values = { '&amp;': '&', '&quot;': '"', '&apos;': "'", '&#39;': "'", '&#x27;': "'", '&#x3d;': '=', '&#61;': '=' };
    return values[entity.toLowerCase()] || entity;
  });
}

async function mailLink(email, subject, route) {
  for (let attempt = 0; attempt < 30; attempt++) {
    const list = await fetch(MAIL + '/api/v1/messages', { signal: AbortSignal.timeout(5000) });
    assert.ok(list.ok, 'Mailpit message list');
    const { messages } = await list.json();
    const message = (messages || []).find(m =>
      m.Subject === subject && m.To?.some(to => to.Address === email));
    if (message) {
      const result = await fetch(MAIL + '/api/v1/message/' + encodeURIComponent(message.ID), { signal: AbortSignal.timeout(5000) });
      assert.ok(result.ok, 'Mailpit message details');
      const { HTML } = await result.json();
      const links = [...HTML.matchAll(/href=["']([^"']+)["']/gi)].map(m => decodeEntities(m[1]));
      const link = links.find(l => l.includes(route) && l.includes('token='));
      assert.ok(link, 'Expected link in the captured email');
      return new URL(link);
    }
    await delay(500);
  }
  assert.fail('Expected email did not arrive in Mailpit: ' + subject);
}
async function signup(email, extra = {}) {
  await request('/auth/register', { method: 'POST', status: 201, body: {
    email, password: PASSWORD, newsletter: false, ...extra
  }});
}
async function activate(email) {
  const url = await mailLink(email, 'Bienvenue sur la méthode claire !', '/activate');
  assert.equal(url.origin, 'http://127.0.0.1:3333');
  assert.match(url.pathname, /^\/api\/auth\/users\/[\w-]+\/activate$/);
  const result = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(10000) });
  assert.equal(result.status, 302, 'Activation redirects to frontend');
}
async function login(email, password = PASSWORD, status = 200) {
  const result = await data('/auth/login', { method: 'POST', status, body: { email, password }});
  if (status !== 200) return;
  assert.ok(typeof result?.accessToken === 'string', 'Access token returned');
  assert.ok(typeof result?.refreshToken === 'string', 'Refresh token returned');
  return result.accessToken;
}

test('anonymous requests cannot access private routes', { timeout: 30000 }, async () => {
  await request('/me', { status: 401 });
  await request('/admin/export-emails', { status: 401 });
  await request('/courses/1/files/script', { status: 401 });
  await request('/courses/1/files/script/download', { status: 401 });
});

test('registration, activation, login and role escalation protections', { timeout: 90000 }, async () => {
  // A client cannot assign itself a privileged role during signup or profile update.
  await signup(USER, { role: 'ADMIN', isActive: true, subscribed: true });
  await login(USER, PASSWORD, 403);
  await activate(USER);
  await login(USER, 'IncorrectPassword42!', 401);
  const token = await login(USER);
  let profile = await data('/me', { token });
  assert.equal(profile.email, USER);
  assert.equal(profile.role, 'USER');
  assert.equal(profile.subscribed, false);
  assert.equal(profile.isActive, true);
  assert.equal(Object.hasOwn(profile, 'password'), false);
  assert.equal(Object.hasOwn(profile, 'refreshToken'), false);

  await request('/me', { method: 'PATCH', token, body: { firstName: 'CI', role: 'ADMIN', subscribed: true }});
  profile = await data('/me', { token });
  assert.equal(profile.firstName, 'CI');
  assert.equal(profile.role, 'USER');
  assert.equal(profile.subscribed, false);

  await request('/admin/export-emails', { token, status: 403 });
  await request('/admin/courses/reorder', { method: 'PUT', token, body: { newOrder: [] }, status: 403 });
  await request('/admin/courses', { method: 'POST', token, body: { color: '#123456' }, status: 403 });
});

test('password reset requires a valid token and cannot reuse it', { timeout: 90000 }, async () => {
  const email = 'ci-reset@example.test';
  await signup(email);
  await activate(email);
  await request('/forgot-password', { method: 'POST', body: { email }});
  const url = await mailLink(email, 'Réinitialisez votre mot de passe', 'reset-password');
  assert.equal(url.origin, 'http://localhost:4201');
  const uuid = url.searchParams.get('user');
  const token = url.searchParams.get('token');
  assert.ok(uuid && /^[\w-]+$/.test(uuid) && token, 'Reset link includes user and token');
  const route = '/users/' + uuid + '/reset-password';
  const parts = token.split('.');
  assert.equal(parts.length, 3);
  parts[2] = (parts[2][0] === 'A' ? 'B' : 'A') + parts[2].slice(1);
  await request(route, { method: 'PUT', status: 403, body: { token: parts.join('.'), password: NEW_PASSWORD }});
  await request(route, { method: 'PUT', body: { token, password: NEW_PASSWORD }});
  await login(email, PASSWORD, 401);
  await login(email, NEW_PASSWORD);
  await request(route, { method: 'PUT', status: 403, body: { token, password: PASSWORD }});
});

function pdfFixture() {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((value, i) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += (i + 1) + ' 0 obj\n' + value + '\nendobj\n';
  });
  const start = Buffer.byteLength(pdf);
  pdf += 'xref\n0 4\n0000000000 65535 f \n';
  pdf += offsets.slice(1).map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('');
  pdf += 'trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n' + start + '\n%%EOF\n';
  return Buffer.from(pdf);
}

test('admin can create and edit a lesson; authenticated user can read its PDF', { timeout: 90000 }, async () => {
  await signup(ADMIN);
  await activate(ADMIN);
  // Only the disposable CI database is ever modified by this fixture.
  const changed = compose(['exec', '-T', 'mysql', 'sh', '-ec',
    'test "$MYSQL_DATABASE" = lmc_ci; MYSQL_PWD="$MYSQL_PASSWORD" mysql -u "$MYSQL_USER" "$MYSQL_DATABASE" -N -B'],
    "UPDATE users SET role='ADMIN' WHERE email='ci-admin@example.test'; SELECT ROW_COUNT();\n");
  assert.equal(changed.trim(), '1', 'Exactly one synthetic admin promoted');
  const token = await login(ADMIN);
  assert.equal((await data('/me', { token })).role, 'ADMIN');
  await request('/admin/export-emails', { token });

  const pdf = pdfFixture();
  const create = new FormData();
  create.set('color', '#123456');
  create.set('script', new Blob([pdf], { type: 'application/pdf' }), 'fixture.pdf');
  const course = await data('/admin/courses', { method: 'POST', token, form: create, status: 201 });
  assert.ok(course.uuid);
  assert.equal(course.order, 0);
  assert.equal(course.script, true);
  const edit = new FormData();
  edit.set('color', '#654321');
  edit.set('lesson', new Blob([pdf], { type: 'application/pdf' }), 'fixture.pdf');
  await request('/admin/courses/' + course.uuid, { method: 'PATCH', token, form: edit });
  const courses = await data('/courses');
  assert.equal(courses.length, 1);
  assert.equal(courses[0].uuid, course.uuid);
  assert.equal(courses[0].color, '#654321');
  assert.equal(courses[0].script, true);
  assert.equal(courses[0].lesson, true);

  const userToken = await login(USER);
  for (const suffix of ['', '/download']) {
    const response = await request('/courses/1/files/lesson' + suffix, { token: userToken });
    assert.match(response.headers.get('content-type'), /application\/pdf/i);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), pdf);
  }
});
