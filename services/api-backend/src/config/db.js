const mongoose = require('mongoose');
const { getCollectionForModel } = require('./inMemoryStore');

let isConnected = false;

function requireAllModels() {
  require('../models/User');
  require('../models/DoctorProfile');
  require('../models/Patient');
  require('../models/Pharmacy');
  require('../models/ConsultationSummary');
  require('../models/ConsultationTrack');
  require('../models/ChatQueryLog');
  require('../models/PharmacyAlert');
  require('../models/Otp');
  require('../models/PatientDocument');
  require('../models/AuditLog');
  require('../models/SurveillanceBaseline');
  require('../models/InventoryMovement');
  require('../models/FollowUp');
}

function patchModelWithInMemoryFallback(model) {
  const modelName = model.modelName;
  const inMem = getCollectionForModel(modelName);

  const originalFind = model.find.bind(model);
  const originalFindOne = model.findOne.bind(model);
  const originalFindById = model.findById.bind(model);
  const originalCountDocuments = model.countDocuments.bind(model);
  const originalExists = model.exists.bind(model);
  const originalCreate = model.create.bind(model);
  const originalInsertMany = model.insertMany.bind(model);
  const originalUpdateOne = model.updateOne.bind(model);
  const originalUpdateMany = model.updateMany.bind(model);
  const originalFindOneAndUpdate = model.findOneAndUpdate.bind(model);
  const originalDeleteOne = model.deleteOne.bind(model);
  const originalDeleteMany = model.deleteMany.bind(model);
  const originalAggregate = model.aggregate ? model.aggregate.bind(model) : null;

  model.find = function (filter, ...rest) {
    if (mongoose.connection.readyState === 1) return originalFind(filter, ...rest);
    return inMem.find(filter);
  };

  model.findOne = function (filter, ...rest) {
    if (mongoose.connection.readyState === 1) return originalFindOne(filter, ...rest);
    return inMem.findOne(filter);
  };

  model.findById = function (id, ...rest) {
    if (mongoose.connection.readyState === 1) return originalFindById(id, ...rest);
    return inMem.findById(id);
  };

  model.countDocuments = function (filter, ...rest) {
    if (mongoose.connection.readyState === 1) return originalCountDocuments(filter, ...rest);
    return inMem.countDocuments(filter);
  };

  model.exists = function (filter, ...rest) {
    if (mongoose.connection.readyState === 1) return originalExists(filter, ...rest);
    return inMem.exists(filter);
  };

  model.create = function (doc, ...rest) {
    if (mongoose.connection.readyState === 1) return originalCreate(doc, ...rest);
    return inMem.create(doc);
  };

  model.insertMany = function (docs, ...rest) {
    if (mongoose.connection.readyState === 1) return originalInsertMany(docs, ...rest);
    return inMem.insertMany(docs);
  };

  model.updateOne = function (filter, update, options, ...rest) {
    if (mongoose.connection.readyState === 1) return originalUpdateOne(filter, update, options, ...rest);
    return inMem.updateOne(filter, update, options);
  };

  model.updateMany = function (filter, update, options, ...rest) {
    if (mongoose.connection.readyState === 1) return originalUpdateMany(filter, update, options, ...rest);
    return inMem.updateMany(filter, update, options);
  };

  model.findOneAndUpdate = function (filter, update, options, ...rest) {
    if (mongoose.connection.readyState === 1) return originalFindOneAndUpdate(filter, update, options, ...rest);
    return inMem.findOneAndUpdate(filter, update, options);
  };

  model.deleteOne = function (filter, ...rest) {
    if (mongoose.connection.readyState === 1) return originalDeleteOne(filter, ...rest);
    return inMem.deleteOne(filter);
  };

  model.deleteMany = function (filter, ...rest) {
    if (mongoose.connection.readyState === 1) return originalDeleteMany(filter, ...rest);
    return inMem.deleteMany(filter);
  };

  model.aggregate = function (pipeline, ...rest) {
    if (mongoose.connection.readyState === 1 && originalAggregate) return originalAggregate(pipeline, ...rest);
    return inMem.aggregate(pipeline);
  };
}

/** Removes the username and password from a MongoDB connection string, for logs. */
function redactMongoUri(uri) {
  return String(uri || '').replace(/(mongodb(\+srv)?:\/\/)[^@/]+@/i, '$1<credentials hidden>@').replace(/\?.*$/, '');
}

function enableInMemoryFallback() {
  requireAllModels();
  const modelNames = mongoose.modelNames();
  for (const name of modelNames) {
    patchModelWithInMemoryFallback(mongoose.model(name));
  }
}

async function connectDB(mongoUri) {
  try {
    requireAllModels();
    mongoose.set('bufferCommands', false); // prevent hanging on disconnected models
    await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 1500 });
    isConnected = true;
    // Never log credentials: show only host and database name.
    console.log('[Database] MongoDB connected successfully to:', redactMongoUri(mongoUri));
  } catch (_error) {
    isConnected = false;
    console.log('[Database] Notice: MongoDB offline or unreachable. Activating In-Memory Resilient Store with preloaded demo data.');
    enableInMemoryFallback();
  }
}

module.exports = { connectDB, enableInMemoryFallback, isConnected: () => isConnected };
