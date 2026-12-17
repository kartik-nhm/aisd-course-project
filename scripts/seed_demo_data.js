/**
 * Seeds the demo accounts and reference data into the MongoDB database in MONGO_URI.
 *
 * Writes: users, doctor profiles, patients, pharmacies (with stock) and the sample consultation.
 * Upserts by natural key, so running it again updates rather than duplicates. Deletes nothing.
 * Does NOT seed chat query logs, alerts or surveillance baselines: made-up query counts would
 * feed real outbreak detection.
 *
 * Usage: npm run seed   (or: node scripts/seed_demo_data.js)
 */
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
const mongoose = require('mongoose');

const { collections } = require('../services/api-backend/src/config/inMemoryStore');
const User = require('../services/api-backend/src/models/User');
const DoctorProfile = require('../services/api-backend/src/models/DoctorProfile');
const Patient = require('../services/api-backend/src/models/Patient');
const Pharmacy = require('../services/api-backend/src/models/Pharmacy');
const ConsultationSummary = require('../services/api-backend/src/models/ConsultationSummary');

const withoutId = ({ _id, ...rest }) => rest;
const hideCredentials = (s) => String(s).replace(/(mongodb(\+srv)?:\/\/)[^@/]+@/g, '$1<hidden>@');

async function upsertAll(Model, docs, keyOf) {
  let n = 0;
  for (const doc of docs) {
    const data = withoutId(doc);
    await Model.updateOne(keyOf(data), { $set: data }, { upsert: true, runValidators: true });
    n += 1;
  }
  return n;
}

async function main() {
  const uri = process.env.MONGO_URI;
  if (!uri) throw new Error('MONGO_URI is not set in .env');
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 15000 });
  console.log(`Connected to database "${mongoose.connection.db.databaseName}".`);

  const counts = {
    users: await upsertAll(User, collections.users.data, (d) => ({ email: d.email, role: d.role })),
    doctorProfiles: await upsertAll(DoctorProfile, collections.doctors.data, (d) => ({ email: d.email })),
    patients: await upsertAll(Patient, collections.patients.data, (d) => ({ phone: d.phone })),
    pharmacies: await upsertAll(Pharmacy, collections.pharmacies.data, (d) => ({ email: d.email })),
    consultations: await upsertAll(ConsultationSummary, collections.consultations.data, (d) => ({ meetingUuid: d.meetingUuid })),
  };
  for (const [name, n] of Object.entries(counts)) console.log(`  ${name}: ${n} upserted`);
  console.log('  chat query logs, alerts, baselines: not seeded (real data only)');
}

main()
  .then(() => mongoose.disconnect())
  .then(() => process.exit(0))
  .catch(async (err) => {
    console.error('Seeding failed:', hideCredentials(err.message));
    await mongoose.disconnect().catch(() => {});
    process.exit(1);
  });
