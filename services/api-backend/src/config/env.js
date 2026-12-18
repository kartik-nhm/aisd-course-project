const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '../../../../.env') });
dotenv.config();

const DEV_JWT_SECRET = 'smart_telehealth_dev_secret_key_123';
const DEV_AGENT_SIGNING_SECRET = 'smart_telehealth_dev_agent_secret_123';
const DEV_SURVEILLANCE_SALT_SECRET = 'smart_telehealth_dev_surveillance_salt_123';

module.exports = {
  DEV_JWT_SECRET,
  DEV_AGENT_SIGNING_SECRET,
  DEV_SURVEILLANCE_SALT_SECRET,
  env: {
    NODE_ENV: process.env.NODE_ENV || 'development',
    HOST: process.env.HOST || '0.0.0.0',
    PORT: Number(process.env.PORT || 8080),
    FRONTEND_PORT: Number(process.env.FRONTEND_PORT || 3000),
    AI_SERVICE_PORT: Number(process.env.AI_SERVICE_PORT || 8000),
    DISCOVERY_UDP_PORT: Number(process.env.DISCOVERY_UDP_PORT || 41234),
    ENABLE_NETWORK_DISCOVERY: String(process.env.ENABLE_NETWORK_DISCOVERY ?? 'true').trim().toLowerCase() !== 'false',
    MONGO_URI: process.env.MONGO_URI || 'mongodb://localhost:27017/smart_telehealth',
    JWT_SECRET: process.env.JWT_SECRET || DEV_JWT_SECRET,
    AGENT_SIGNING_SECRET: process.env.AGENT_SIGNING_SECRET || DEV_AGENT_SIGNING_SECRET,
    SURVEILLANCE_SALT_SECRET: process.env.SURVEILLANCE_SALT_SECRET || DEV_SURVEILLANCE_SALT_SECRET,
    CORS_ORIGIN: process.env.CORS_ORIGIN || '*',
    ASSEMBLYAI_API_KEY: process.env.ASSEMBLYAI_API_KEY || '',
    SARVAM_API_KEY: process.env.SARVAM_API_KEY || '',
    ASSEMBLYAI_BASE_URL: process.env.ASSEMBLYAI_BASE_URL || 'https://api.assemblyai.com/v2',
    GOOGLE_API_KEY: process.env.GOOGLE_API_KEY || '',
    GEMINI_MODEL: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
    TOKENLAB_API_BASE: process.env.TOKENLAB_API_BASE || 'https://api.tokenlab.amd.com/v1',
    TOKENLAB_API_KEY: process.env.TOKENLAB_API_KEY || '',
    TOKENLAB_MODEL: process.env.TOKENLAB_MODEL || 'Qwen3.8-27B',
    ENABLE_DEMO_LOGIN: process.env.ENABLE_DEMO_LOGIN === 'true',
    STRICT_RBAC: process.env.STRICT_RBAC === 'true',
    // Pharmacy alert emails are shelved: they only go out when this is explicitly set to true.
    PHARMACY_ALERT_EMAIL_ENABLED: String(process.env.PHARMACY_ALERT_EMAIL_ENABLED ?? 'false').trim().toLowerCase() === 'true',
    RESEND_API_KEY: process.env.RESEND_API_KEY || '',
    RESEND_SENDER_EMAIL: process.env.RESEND_SENDER_EMAIL || 'alerts@telehealth.local',
    PHARMACY_SURGE_THRESHOLD: Number(process.env.PHARMACY_SURGE_THRESHOLD || 5),
    PHARMACY_SURGE_WINDOW_HOURS: Number(process.env.PHARMACY_SURGE_WINDOW_HOURS || 24),
    PHARMACY_ALERT_NEIGHBOUR_REACH: String(process.env.PHARMACY_ALERT_NEIGHBOUR_REACH ?? 'true').trim().toLowerCase() !== 'false',
  },
};
