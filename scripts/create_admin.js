/**
 * Creates (or resets the password of) an administrator account in the database in MONGO_URI.
 * Administrators create doctor and pharmacist accounts via POST /api/auth/staff; public
 * signup only creates patients.
 *
 * The password is read from the ADMIN_PASSWORD environment variable so it never appears in
 * the command line or shell history. Example (bash/zsh, the leading space skips history in most setups):
 *    read -s ADMIN_PASSWORD && export ADMIN_PASSWORD
 *   node scripts/create_admin.js --email admin@example.org --name "Clinic Admin" --phone 9876500000
 */
const crypto = require('crypto');
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
const mongoose = require('mongoose');
const User = require('../services/api-backend/src/models/User');
const { ROLE_CODES } = require('../services/api-backend/src/middleware/auth');

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? String(process.argv[i + 1] || '').trim() : '';
}

// Same salted SHA-256 format as services/api-backend/src/routes/auth.routes.js
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.createHash('sha256').update(salt + String(password)).digest('hex');
  return `sha256$${salt}$${hash}`;
}

const hideCredentials = (s) => String(s).replace(/(mongodb(\+srv)?:\/\/)[^@/]+@/g, '$1<hidden>@');

async function main() {
  const email = arg('email').toLowerCase();
  const name = arg('name');
  const phone = arg('phone').replace(/\D/g, '').slice(-10);
  const password = process.env.ADMIN_PASSWORD || '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Pass a valid --email');
  if (name.length < 2) throw new Error('Pass --name');
  if (!/^[6-9]\d{9}$/.test(phone)) throw new Error('Pass a 10-digit Indian mobile as --phone');
  if (password.length < 8 || password.length > 128) throw new Error('Set ADMIN_PASSWORD (8 to 128 characters) in the environment');
  if (!process.env.MONGO_URI) throw new Error('MONGO_URI is not set in .env');

  await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 15000 });
  const result = await User.updateOne(
    { email, role: ROLE_CODES.ADMIN },
    { $set: { name, email, phone, role: ROLE_CODES.ADMIN, password: hashPassword(password) } },
    { upsert: true, runValidators: true }
  );
  console.log(result.upsertedCount ? `Created administrator ${email}.` : `Updated password for administrator ${email}.`);
}

main()
  .then(() => mongoose.disconnect())
  .then(() => process.exit(0))
  .catch(async (err) => {
    console.error('Could not create administrator:', hideCredentials(err.message));
    await mongoose.disconnect().catch(() => {});
    process.exit(1);
  });
