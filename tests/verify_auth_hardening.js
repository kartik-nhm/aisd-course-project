/**
 * Verifies auth hardening: patient-only public signup, salted SHA-256, validation,
 * login rate limit, demo-login gating, admin staff creation.
 * Plain node + assert, in-memory store, port 8294.
 */
const assert = require('assert');
const http = require('http');
const jwt = require('jsonwebtoken');

const { app } = require('../services/api-backend/src/app');
const { enableInMemoryFallback } = require('../services/api-backend/src/config/db');
const { env } = require('../services/api-backend/src/config/env');
const User = require('../services/api-backend/src/models/User');
const DoctorProfile = require('../services/api-backend/src/models/DoctorProfile');

const PORT = 8294;
const BASE = `http://localhost:${PORT}`;

async function post(path, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${BASE}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
  let data = null;
  try { data = await res.json(); } catch (_) { /* ignore */ }
  return { status: res.status, data };
}

const good = (n, extra = {}) => ({
  name: `User ${n}`, email: `user${n}@example.org`, password: 'Sup3rSecret!', phone: `98000000${String(n).padStart(2, '0')}`, ...extra,
});

async function main() {
  enableInMemoryFallback();
  const server = http.createServer(app);
  await new Promise((r) => server.listen(PORT, r));
  const results = [];
  const ok = (name) => { results.push(name); console.log(`PASS ${name}`); };
  try {
    // 1. Role escalation blocked
    for (const role of ['02', '03', 'doctor', 'pharmacist']) {
      const r = await post('/api/auth/signup', good(1, { role }));
      assert.strictEqual(r.status, 403, `role ${role}`);
      assert.match(r.data.error, /created by an administrator/);
    }
    assert.strictEqual(await User.findOne({ email: 'user1@example.org' }), null);
    ok('signup as doctor/pharmacist -> 403 and nothing stored');

    // 2. Patient signup stores salted format; same password -> different hashes
    const a = await post('/api/auth/signup', good(2));
    const b = await post('/api/auth/signup', good(3, { role: '01', pincode: '560001', phone: '+91 98000 00003' }));
    assert.strictEqual(a.status, 201); assert.strictEqual(b.status, 201);
    const ua = await User.findOne({ email: 'user2@example.org' });
    const ub = await User.findOne({ email: 'user3@example.org' });
    assert.match(ua.password, /^sha256\$[a-f0-9]{32}\$[a-f0-9]{64}$/);
    assert.notStrictEqual(ua.password, ub.password);
    assert.strictEqual(ub.phone, '9800000003');
    ok('patient signup stores sha256$salt$hash; same password gives different hashes; phone normalized');

    // 3. Validation
    const bad = [
      ['short password', good(4, { password: 'Short1!' })],
      ['long password', good(4, { password: 'x'.repeat(129) })],
      ['junk phone', good(4, { phone: 'abc' })],
      ['non-mobile phone', good(4, { phone: '5123456789' })],
      ['junk pincode', good(4, { pincode: 'zz' })],
      ['object email', good(4, { email: { $ne: 'x' } })],
      ['array name', good(4, { name: ['a'] })],
      ['bad email', good(4, { email: 'not-an-email' })],
    ];
    for (const [label, body] of bad) {
      const r = await post('/api/auth/signup', body);
      assert.strictEqual(r.status, 400, label);
    }
    ok('short/long password, junk phone/pincode, object email, array name, bad email -> 400');

    // 4. Login
    let r = await post('/api/auth/login', { email: 'user2@example.org', password: 'Sup3rSecret!' });
    assert.strictEqual(r.status, 200); assert.ok(r.data.token);
    r = await post('/api/auth/login', { email: 'user2@example.org', password: 'Sup3rSecret!', role: { $ne: 'x' } });
    assert.strictEqual(r.status, 400);
    r = await post('/api/auth/login', { email: { $ne: 'x' }, password: 'x' });
    assert.strictEqual(r.status, 400);
    ok('login works; object role/email -> 400');

    // 5. Legacy unsalted hash accepted and upgraded
    const legacy = await User.findOne({ email: 'kartik@telehealth.org' });
    assert.match(legacy.password, /^[a-f0-9]{64}$/);
    r = await post('/api/auth/login', { email: 'kartik@telehealth.org', password: 'Patient@123' });
    assert.strictEqual(r.status, 200);
    const upgraded = await User.findOne({ email: 'kartik@telehealth.org' });
    assert.match(upgraded.password, /^sha256\$/);
    r = await post('/api/auth/login', { email: 'kartik@telehealth.org', password: 'Patient@123' });
    assert.strictEqual(r.status, 200);
    ok('legacy unsalted demo user logs in and is upgraded to salted format, still logs in');

    // 6. Admin staff creation
    const adminToken = jwt.sign({ sub: 'admin@x.org', email: 'admin@x.org', name: 'Admin', role: 'Admin', roleCode: '04' }, env.JWT_SECRET, { expiresIn: '1h' });
    const patientToken = a.data.token;
    r = await post('/api/auth/staff', { ...good(5), role: '02' }, patientToken);
    assert.strictEqual(r.status, 403);
    r = await post('/api/auth/staff', { ...good(5), role: '02' });
    assert.strictEqual(r.status, 401);
    r = await post('/api/auth/staff', { ...good(5), role: '02' }, adminToken);
    assert.strictEqual(r.status, 201);
    assert.strictEqual(r.data.user.roleCode, '02');
    assert.ok(await DoctorProfile.findOne({ email: 'user5@example.org' }));
    r = await post('/api/auth/staff', { ...good(6), role: '01' }, adminToken);
    assert.strictEqual(r.status, 400);
    r = await post('/api/auth/login', { email: 'user5@example.org', password: 'Sup3rSecret!', role: '02' });
    assert.strictEqual(r.status, 200);
    ok('admin creates doctor (+DoctorProfile) via /staff; patient 403, anonymous 401; new doctor can log in');

    // 7. demo-login in dev works, 404 in production
    r = await post('/api/auth/demo-login', { role: 'doctor' });
    assert.strictEqual(r.status, 200);
    const prev = { n: env.NODE_ENV, e: env.ENABLE_DEMO_LOGIN };
    env.NODE_ENV = 'production'; env.ENABLE_DEMO_LOGIN = false;
    r = await post('/api/auth/demo-login', { role: 'doctor' });
    assert.strictEqual(r.status, 404);
    env.ENABLE_DEMO_LOGIN = true;
    r = await post('/api/auth/demo-login', { role: 'doctor' });
    assert.strictEqual(r.status, 200);
    env.NODE_ENV = prev.n; env.ENABLE_DEMO_LOGIN = prev.e;
    ok('demo-login 200 in dev, 404 in production, 200 with ENABLE_DEMO_LOGIN');

    // 8. Rate limit: 10 allowed, 11th is 429; other emails unaffected
    const codes = [];
    for (let i = 0; i < 11; i += 1) {
      codes.push((await post('/api/auth/login', { email: 'victim@example.org', password: 'wrong-password' })).status);
    }
    assert.deepStrictEqual(codes.slice(0, 10), Array(10).fill(401));
    assert.strictEqual(codes[10], 429);
    r = await post('/api/auth/login', { email: 'user2@example.org', password: 'Sup3rSecret!' });
    assert.strictEqual(r.status, 200);
    ok('10 wrong logins -> 401, 11th -> 429; other email unaffected');

    console.log(`\nAll ${results.length} auth hardening checks passed.`);
  } finally {
    server.close();
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error('FAIL', e); process.exit(1); });
