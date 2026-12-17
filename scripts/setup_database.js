/**
 * Creates every collection and index the app uses in the MongoDB database in MONGO_URI.
 * MongoDB has no fixed tables; this makes sure each collection exists with the indexes
 * (including unique constraints) declared in services/api-backend/src/models.
 * Safe to run repeatedly. Never deletes data; syncIndexes only drops indexes that are
 * no longer declared in a model.
 *
 * Usage: node scripts/setup_database.js
 */
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
const mongoose = require('mongoose');

const MODELS_DIR = path.resolve(__dirname, '../services/api-backend/src/models');
const hideCredentials = (s) => String(s).replace(/(mongodb(\+srv)?:\/\/)[^@/]+@/g, '$1<hidden>@');

async function main() {
  const uri = process.env.MONGO_URI;
  if (!uri) throw new Error('MONGO_URI is not set in .env');
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 15000 });
  const db = mongoose.connection.db;
  console.log(`Connected to database "${db.databaseName}".`);

  const files = fs.readdirSync(MODELS_DIR).filter((f) => f.endsWith('.js')).sort();
  for (const file of files) {
    const Model = require(path.join(MODELS_DIR, file));
    if (!Model || typeof Model.createCollection !== 'function') continue;
    await Model.createCollection().catch((err) => {
      if (err.codeName !== 'NamespaceExists') throw err;
    });
    await Model.syncIndexes();
    const indexes = await Model.collection.indexes();
    const described = indexes
      .filter((i) => i.name !== '_id_')
      .map((i) => `${Object.keys(i.key).join('+')}${i.unique ? ' (unique)' : ''}`);
    console.log(`  ${Model.collection.collectionName.padEnd(24)} ${described.join(', ') || 'no extra indexes'}`);
  }
}

main()
  .then(() => mongoose.disconnect())
  .then(() => process.exit(0))
  .catch(async (err) => {
    console.error('Database setup failed:', hideCredentials(err.message));
    await mongoose.disconnect().catch(() => {});
    process.exit(1);
  });
