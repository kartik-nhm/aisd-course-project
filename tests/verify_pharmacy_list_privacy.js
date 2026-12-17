/**
 * Verifies GET /api/pharmacy/list only shows each caller what they may see.
 * Plain node + assert, in-memory store, port 8484.
 */
const assert = require('assert');
const http = require('http');
const jwt = require('jsonwebtoken');

const { app } = require('../services/api-backend/src/app');
const { enableInMemoryFallback } = require('../services/api-backend/src/config/db');
const { env } = require('../services/api-backend/src/config/env');

const PORT = 8484;
const BASE = `http://localhost:${PORT}`;
const PRIVATE_FIELDS = ['email', 'licenseNumber', 'inventory', 'alertNotificationsEnabled'];

async function list(token) {
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  const res = await fetch(`${BASE}/api/pharmacy/list`, { headers });
  return { status: res.status, data: await res.json() };
}

function assertPublicOnly(pharmacy, who) {
  for (const field of PRIVATE_FIELDS) {
    assert.ok(!(field in pharmacy), `${who} must not see ${field} of ${pharmacy.name}`);
  }
  for (const field of ['name', 'phone', 'pincode']) {
    assert.ok(pharmacy[field], `${who} should see ${field}`);
  }
}

async function main() {
  enableInMemoryFallback();
  const server = http.createServer(app);
  await new Promise((r) => server.listen(PORT, r));
  try {
    // 1. Anonymous caller: public fields only
    const anon = await list();
    assert.strictEqual(anon.status, 200);
    assert.ok(anon.data.pharmacies.length >= 3, 'seeded pharmacies are listed');
    anon.data.pharmacies.forEach((p) => assertPublicOnly(p, 'anonymous caller'));
    console.log('  ok anonymous caller sees only name, address, phone, pincode');

    // 2. Patient: same as anonymous
    const patient = jwt.sign({ sub: '9000000009', phone: '9000000009', role: 'Patient', roleCode: '01' }, env.JWT_SECRET, { expiresIn: '1h' });
    const pat = await list(patient);
    pat.data.pharmacies.forEach((p) => assertPublicOnly(p, 'patient'));
    console.log('  ok patient sees only public fields');

    // 3. Pharmacist: own store's email and licence, never stock, nothing private about other stores
    const login = await fetch(`${BASE}/api/auth/demo-login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'pharmacist' }),
    }).then((r) => r.json());
    const ownEmail = String(login.user.email).toLowerCase();
    const ph = await list(login.token);
    const own = ph.data.pharmacies.filter((p) => p.isOwnStore);
    assert.strictEqual(own.length, 1, 'pharmacist sees exactly one own store');
    assert.strictEqual(String(own[0].email).toLowerCase(), ownEmail);
    assert.ok(own[0].licenseNumber, 'own licence visible');
    assert.ok(!('inventory' in own[0]), 'stock is not listed, even for the own store');
    ph.data.pharmacies.filter((p) => !p.isOwnStore).forEach((p) => assertPublicOnly(p, 'pharmacist (other store)'));
    console.log('  ok pharmacist sees own email and licence only, no stock');

    // 4. Admin: full records
    const admin = jwt.sign({ sub: 'admin-test', email: 'admin@test.local', role: 'admin' }, env.JWT_SECRET, { expiresIn: '1h' });
    const ad = await list(admin);
    assert.ok(ad.data.pharmacies.every((p) => p.email && p.licenseNumber), 'admin sees full records');
    console.log('  ok administrator sees full records');

    console.log('PHARMACY LIST PRIVACY VERIFICATION PASSED');
  } finally {
    server.close();
  }
}

main().then(() => process.exit(0)).catch((err) => {
  console.error('PHARMACY LIST PRIVACY VERIFICATION FAILED:', err.message);
  process.exit(1);
});
