const http = require('http');
const { app } = require('./src/app');
const { connectDB } = require('./src/config/db');
const { env, DEV_JWT_SECRET, DEV_AGENT_SIGNING_SECRET } = require('./src/config/env');
const { TelehealthStompBroker } = require('../../modules/telehealth-signaling');

/**
 * Fails fast in production if critical security secrets or RBAC flags are missing or left on defaults.
 */
function validateProductionEnv(rawEnv = process.env, config = env) {
  const nodeEnv = rawEnv.NODE_ENV ?? config.NODE_ENV;
  if (nodeEnv !== 'production') {
    return;
  }

  const jwtSecret = rawEnv.JWT_SECRET ?? config.JWT_SECRET;
  if (!jwtSecret || jwtSecret === DEV_JWT_SECRET) {
    throw new Error('[Startup Error] Production requires a non-default JWT_SECRET.');
  }

  const strictRbac = rawEnv.STRICT_RBAC !== undefined
    ? String(rawEnv.STRICT_RBAC) === 'true'
    : Boolean(config.STRICT_RBAC);
  if (!strictRbac) {
    throw new Error('[Startup Error] Production requires STRICT_RBAC=true.');
  }

  const agentSecret = rawEnv.AGENT_SIGNING_SECRET ?? config.AGENT_SIGNING_SECRET;
  if (!agentSecret || agentSecret === DEV_AGENT_SIGNING_SECRET) {
    throw new Error('[Startup Error] Production requires a non-default AGENT_SIGNING_SECRET.');
  }
}

async function startServer() {
  validateProductionEnv();
  await connectDB(env.MONGO_URI);

  const server = http.createServer(app);

  // Initialize Module 1: STOMP over WebSocket broker
  const stompBroker = new TelehealthStompBroker({
    httpServer: server,
    path: '/telehealth-ws',
    jwtSecret: env.JWT_SECRET,
  });

  // Make broker accessible in Express routes (for pharmacy alert broadcasts)
  app.set('stompBroker', stompBroker);

  // Start non-blocking background statistical surveillance worker (15m interval, .unref())
  const { startSurveillanceWorker } = require('./src/services/surveillanceWorker');
  const surveillanceWorker = startSurveillanceWorker({ stompBroker });
  app.set('surveillanceWorker', surveillanceWorker);

  // Follow-up agent: sends due check-ins and flags patients who need the doctor
  const { startFollowUpWorker } = require('./src/services/followUpAgent');
  app.set('followUpWorker', startFollowUpWorker({ stompBroker }));

  server.listen(env.PORT, () => {
    console.log(`[SmartTelehealth] API Gateway listening at http://localhost:${env.PORT}`);
    console.log(`[SmartTelehealth] STOMP WebSocket listening at ws://localhost:${env.PORT}/telehealth-ws`);
  });

  return server;
}

if (require.main === module) {
  startServer().catch((err) => {
    console.error('[SmartTelehealth] Fatal startup error:', err);
    process.exit(1);
  });
}

module.exports = {
  validateProductionEnv,
  startServer,
};
