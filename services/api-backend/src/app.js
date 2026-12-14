const express = require('express');
const cors = require('cors');
const { env } = require('./config/env');
const { attachAuth } = require('./middleware/auth');

const authRoutes = require('./routes/auth.routes');
const consultationRoutes = require('./routes/consultation.routes');
const pharmacyRoutes = require('./routes/pharmacy.routes');
const chatRoutes = require('./routes/chat.routes');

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
app.get('/health', (_req, res) => {
  res.json({
    status: 'online',
    service: 'smart-telehealth-api-gateway',
    version: '1.0.0',
    milestone: '50% Complete (Gate 1 Baseline)',
    timestamp: new Date().toISOString(),
  });
});

// Mount Platform Routes
app.use('/api/auth', authRoutes);
app.use('/api/consultation', consultationRoutes);
app.use('/api/pharmacy', pharmacyRoutes);
app.use('/api/chat', chatRoutes);

// Compatibility alias
app.use('/auth', authRoutes);

module.exports = { app };
