const fs = require('fs');
const path = require('path');
const express = require('express');
const cors = require('cors');
const { env } = require('./config/env');
const { attachAuth } = require('./middleware/auth');

const authRoutes = require('./routes/auth.routes');
const consultationRoutes = require('./routes/consultation.routes');
const pharmacyRoutes = require('./routes/pharmacy.routes');
const chatRoutes = require('./routes/chat.routes');
const copilotRoutes = require('./routes/copilot.routes');
const doctorRoutes = require('./routes/doctor.routes');
const recordsRoutes = require('./routes/records.routes');
const followUpRoutes = require('./routes/followup.routes');
const mcpServer = require('../../mcp-server/index');
const { getNetworkInfo } = require('./services/networkDiscovery');

const app = express();

app.use(
  cors({
    origin: env.CORS_ORIGIN === '*' ? true : env.CORS_ORIGIN,
    credentials: true,
  })
);

app.use(express.json({ limit: '20mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(attachAuth);

// Health Check
app.get('/health', (req, res) => {
  const discovery = req.app.get('networkDiscovery');
  const netInfo = discovery
    ? discovery.getInfo(req.get('host'))
    : getNetworkInfo({
        backendPort: env.PORT,
        frontendPort: env.FRONTEND_PORT,
        aiPort: env.AI_SERVICE_PORT,
        requestHost: req.get('host'),
      });

  res.json({
    status: 'online',
    service: 'smart-telehealth-api-gateway',
    version: '1.0.0',
    milestone: '50% Complete (Gate 1 Baseline)',
    network: {
      hostname: netInfo.hostname,
      mdnsHost: netInfo.mdnsHost,
      primaryIp: netInfo.primaryIp,
      frontendUrl: netInfo.urls.frontend,
    },
    timestamp: new Date().toISOString(),
  });
});

// Network Discovery & Multi-Device Showcase Metadata
app.get('/api/network/info', (req, res) => {
  const discovery = req.app.get('networkDiscovery');
  const info = discovery
    ? discovery.getInfo(req.get('host'))
    : getNetworkInfo({
        backendPort: env.PORT,
        frontendPort: env.FRONTEND_PORT,
        aiPort: env.AI_SERVICE_PORT,
        requestHost: req.get('host'),
      });
  res.json({ success: true, ...info });
});

// Mount Platform Routes
app.use('/api/auth', authRoutes);
app.use('/api/consultation', consultationRoutes);
app.use('/api/pharmacy', pharmacyRoutes);
app.use('/api/chat', chatRoutes);
app.use('/api/copilot', copilotRoutes);
app.use('/api/doctor', doctorRoutes);
app.use('/api/records', recordsRoutes);
app.use('/api/followups', followUpRoutes);

// Mount Streamable HTTP MCP endpoint
app.use(
  '/mcp',
  mcpServer.createMcpRouter({
    resolveBackendUrl: (req) =>
      process.env.BACKEND_API_URL || `http://127.0.0.1:${req.socket?.localPort || env.PORT || 8080}`,
  })
);

// Conditionally mount VACP Data & RPC routes if present
const vacpRoutesPath = path.join(__dirname, 'routes', 'vacp.routes.js');
if (fs.existsSync(vacpRoutesPath)) {
  const vacpRoutes = require('./routes/vacp.routes');
  app.use('/api/vacp', vacpRoutes);
}

// Compatibility alias
app.use('/auth', authRoutes);

module.exports = { app };
