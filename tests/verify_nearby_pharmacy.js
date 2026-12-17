/**
 * Nearby pharmacy finder + neighbour alert reach verification.
 * Plain node + assert. Uses the in-memory store and PORT 8282.
 */
const assert = require('assert');
const http = require('http');
const Module = require('module');

// Stub the Resend client so no real email is ever sent and subjects can be inspected.
const sentEmails = [];
const originalRequire = Module.prototype.require;
Module.prototype.require = function patched(id) {
  if (id === 'resend') {
    return {
      Resend: class {
        constructor() {
          this.emails = {
            send: async (msg) => {
              sentEmails.push(msg);
              return { data: { id: `stub-${sentEmails.length}` } };
            },
          };
        }
      },
    };
  }
  return originalRequire.apply(this, arguments);
};

const { app } = require('../services/api-backend/src/app');
const { enableInMemoryFallback } = require('../services/api-backend/src/config/db');
const Pharmacy = require('../services/api-backend/src/models/Pharmacy');
const {
  getProximityTier,
  rankPharmaciesByPincode,
  getMedicineAvailability,
  isValidPincode,
  processAndDispatchAlerts,
  broadcastStompAlert,
} = require('../modules/pharmacy-alerts');

const TEST_PORT = 8282;
const BASE_URL = `http://localhost:${TEST_PORT}`;

async function get(path) {
  const res = await fetch(`${BASE_URL}${path}`);
  return { status: res.status, data: await res.json() };
}

const future = new Date(Date.now() + 365 * 24 * 3600 * 1000);
const past = new Date(Date.now() - 24 * 3600 * 1000);

async function run() {
  console.log('--- Nearby pharmacy verification ---');

  // 1. Pure unit tests
  assert.strictEqual(isValidPincode('560038'), true);
  assert.strictEqual(isValidPincode('56003'), false);
  assert.strictEqual(isValidPincode('56003a'), false);
  assert.strictEqual(getProximityTier('560038', '560038'), 1);
  assert.strictEqual(getProximityTier('560038', '560001'), 2);
  assert.strictEqual(getProximityTier('560038', '562110'), 3);
  assert.strictEqual(getProximityTier('560038', '400001'), null);
  assert.strictEqual(getProximityTier('560038', 'bad'), null);

  const pool = [
    { name: 'Zeta', pincode: '562110' },
    { name: 'Far', pincode: '400001' },
    { name: 'Beta', pincode: '560034' },
    { name: 'Alpha', pincode: '560034' },
    { name: 'Exact', pincode: '560038' },
    { name: 'Close', pincode: '560040' },
    { name: 'Wide', pincode: '569999' },
  ];
  const ranked = rankPharmaciesByPincode('560038', pool);
  assert.deepStrictEqual(
    ranked.map((r) => r.pharmacy.name),
    ['Exact', 'Close', 'Alpha', 'Beta', 'Zeta', 'Wide'],
    'tier, then numeric pincode difference, then name'
  );
  assert.deepStrictEqual(ranked.map((r) => r.tierLabel), [
    'Same pincode', 'Nearby area', 'Nearby area', 'Nearby area', 'Wider region', 'Wider region',
  ]);
  assert.strictEqual(rankPharmaciesByPincode('560038', pool, { limit: 2 }).length, 2);
  assert.deepStrictEqual(rankPharmaciesByPincode('abc', pool), []);

  const inv = [
    { medicineName: 'Paracetamol 650mg', quantity: 100, minimumRequired: 50, expiryDate: future },
    { medicineName: 'ORS Electral Sachets', quantity: 10, minimumRequired: 40, expiryDate: future },
    { medicineName: 'Cetirizine 10mg', quantity: 500, minimumRequired: 10, expiryDate: past },
    { medicineName: 'Azithromycin 500mg', quantity: 0, minimumRequired: 10, expiryDate: future },
  ];
  assert.strictEqual(getMedicineAvailability(inv, 'Paracetamol 650mg'), 'In stock');
  assert.strictEqual(getMedicineAvailability(inv, 'ORS'), 'Low stock');
  assert.strictEqual(getMedicineAvailability(inv, 'Cetirizine 10mg'), 'Not listed', 'expired batch ignored');
  assert.strictEqual(getMedicineAvailability(inv, 'Azithromycin 500mg'), 'Out of stock');
  assert.strictEqual(getMedicineAvailability(inv, 'Paracetamol 500mg'), 'Not listed', 'strength enforced');
  assert.strictEqual(getMedicineAvailability(inv, 'Amoxicillin'), 'Not listed');
  console.log('  ok unit: tier ranking and availability');

  // 2. API
  enableInMemoryFallback();
  const mk = (name, email, pincode, inventory) =>
    Pharmacy.create({ name, email, phone: '+910000000000', pincode, address: `${name} address`, licenseNumber: `LIC-${name}`, inventory });
  await mk('Test Same', 'same@nearby-test.local', '411001', [
    { medicineName: 'Paracetamol 650mg', quantity: 100, minimumRequired: 50, expiryDate: future },
    { medicineName: 'ORS Electral Sachets', quantity: 5, minimumRequired: 40, expiryDate: future },
  ]);
  await mk('Test Nearby', 'nearby@nearby-test.local', '411014', [
    { medicineName: 'Paracetamol 650mg', quantity: 100, minimumRequired: 50, expiryDate: past },
  ]);
  await mk('Test Wide', 'wide@nearby-test.local', '412105', []);
  await mk('Test Muted', 'muted@nearby-test.local', '411030', []);
  await Pharmacy.updateOne({ email: 'muted@nearby-test.local' }, { $set: { alertNotificationsEnabled: false } });
  await mk('Test Unrelated', 'unrelated@nearby-test.local', '600001', []);

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(TEST_PORT, resolve));
  try {
    const bad = await get('/api/pharmacy/nearby?pincode=41100');
    assert.strictEqual(bad.status, 400);
    assert.strictEqual((await get('/api/pharmacy/nearby')).status, 400);
    assert.strictEqual((await get('/api/pharmacy/nearby?pincode=abcdef')).status, 400);

    const plain = await get('/api/pharmacy/nearby?pincode=411001');
    assert.strictEqual(plain.status, 200);
    const names = plain.data.pharmacies.map((p) => p.name);
    assert.deepStrictEqual(names.slice(0, 4), ['Test Same', 'Test Nearby', 'Test Muted', 'Test Wide']);
    assert(!names.includes('Test Unrelated'));
    assert.strictEqual(plain.data.pharmacies[0].tierLabel, 'Same pincode');
    assert.strictEqual(plain.data.pharmacies[3].tierLabel, 'Wider region');
    assert.strictEqual(plain.data.pharmacies[0].availability, undefined);
    for (const p of plain.data.pharmacies) {
      for (const key of ['licenseNumber', 'email', 'inventory', 'quantity']) assert(!(key in p), `${key} must not be exposed`);
    }

    const withMeds = await get(`/api/pharmacy/nearby?pincode=411001&medicines=${encodeURIComponent('Paracetamol 650mg,ORS,Amoxicillin')}&limit=2`);
    assert.strictEqual(withMeds.status, 200);
    assert.strictEqual(withMeds.data.pharmacies.length, 2);
    const [same, near] = withMeds.data.pharmacies;
    assert.deepStrictEqual(same.availability.map((a) => a.status), ['In stock', 'Low stock', 'Not listed']);
    assert.deepStrictEqual(near.availability.map((a) => a.status), ['Not listed', 'Not listed', 'Not listed'], 'expired batch ignored');
    assert(!JSON.stringify(withMeds.data).includes('"quantity"'));

    // Coordinate-based geolocation ranking (Indira Nagar coordinates 12.9784, 77.6408)
    const badGeo = await get('/api/pharmacy/nearby?lat=999&lng=77.6');
    assert.strictEqual(badGeo.status, 400);
    const geoRes = await get('/api/pharmacy/nearby?lat=12.9784&lng=77.6408&pincode=560038&limit=3');
    assert.strictEqual(geoRes.status, 200);
    assert.strictEqual(geoRes.data.mode, 'geolocation');
    assert.strictEqual(geoRes.data.pharmacies[0].name, 'Apollo Pharmacy Indira Nagar');
    assert.strictEqual(geoRes.data.pharmacies[0].distanceKm, 0);
    assert(typeof geoRes.data.pharmacies[1].distanceKm === 'number' && geoRes.data.pharmacies[1].distanceKm > 0);
    for (const p of geoRes.data.pharmacies) {
      for (const key of ['licenseNumber', 'email', 'inventory', 'quantity']) assert(!(key in p), `${key} must not be exposed in geo mode`);
    }
    console.log('  ok API: /nearby validation, ordering, geolocation distance, availability, no private fields');

    // 3. Alert reach
    const published = [];
    const broker = { broadcastToTopic: (topic, payload) => published.push({ topic, payload }) };
    const alert = {
      alertId: 'reach-1', pincode: '411001', condition: 'dengue', queryCount: 9, severity: 'HIGH',
      recommendedMedicines: ['Paracetamol 650mg'],
    };

    const legacy = await processAndDispatchAlerts({ alerts: [alert], stompBroker: broker, PharmacyModel: Pharmacy, resendApiKey: 'stub-key', senderEmail: 'a@b.test' });
    assert.strictEqual(legacy[0].recipientsCount, 1);
    assert.strictEqual(legacy[0].nearbyRecipientsCount, undefined, 'reach is opt-in at module level');
    assert(published.every((m) => m.payload.reach === 'same-pincode'));
    published.length = 0;
    sentEmails.length = 0;

    const reach = await processAndDispatchAlerts({ alerts: [alert], stompBroker: broker, PharmacyModel: Pharmacy, resendApiKey: 'stub-key', senderEmail: 'a@b.test', neighbourReach: true });
    assert.strictEqual(reach[0].recipientsCount, 1, 'same-pincode count unchanged');
    assert.strictEqual(reach[0].nearbyRecipientsCount, 1, 'only enabled tier-2 pharmacy (not muted, not wide)');
    assert.deepStrictEqual(reach[0].nearbyPincodes, ['411014']);
    const topics = published.map((m) => `${m.topic}:${m.payload.reach}`);
    assert(topics.includes('/topic/pharmacy/alerts/411001:same-pincode'));
    assert(topics.includes('/topic/pharmacy/alerts/411014:nearby-area'));
    assert(!topics.some((t) => t.includes('/411030') || t.includes('/412105')));
    assert.strictEqual(published.filter((m) => m.topic === '/topic/pharmacy/alerts').length, 1, 'global feed published once');
    assert.strictEqual(sentEmails.length, 2);
    const nearbyMail = sentEmails.find((e) => e.to.includes('nearby@nearby-test.local'));
    assert(nearbyMail && /nearby-area/i.test(nearbyMail.subject) && /neighbouring pincode/.test(nearbyMail.html));
    assert(!sentEmails.find((e) => e.to.includes('same@nearby-test.local')).subject.toLowerCase().includes('nearby-area'));

    published.length = 0;
    broadcastStompAlert(broker, alert);
    assert.strictEqual(published.length, 2, 'default broadcast shape unchanged');
    console.log('  ok alert reach: same-pincode + nearby-area email and STOMP');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
  console.log('NEARBY PHARMACY VERIFICATION PASSED');
}

run().then(() => process.exit(0)).catch((err) => {
  console.error('FAILED:', err);
  process.exit(1);
});
