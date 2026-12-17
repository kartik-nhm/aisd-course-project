/**
 * Authentication Routes (Patient, Doctor, Pharmacist)
 */

const express = require('express');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { Resend } = require('resend');

const User = require('../models/User');
const Patient = require('../models/Patient');
const DoctorProfile = require('../models/DoctorProfile');
const Pharmacy = require('../models/Pharmacy');
const Otp = require('../models/Otp');
const { env } = require('../config/env');
const { SEED_USERS } = require('../config/inMemoryStore');
const { ROLE_CODES, ROLE_CLAIMS, requireAuth } = require('../middleware/auth');
const { createRateLimiter } = require('../middleware/rateLimit');

const router = express.Router();

const DEMO_ROLE_EMAILS = {
  patient: 'kartik@telehealth.org',
  '01': 'kartik@telehealth.org',
  doctor: 'dr.priya@telehealth.org',
  '02': 'dr.priya@telehealth.org',
  pharmacist: 'pharmacist@apollo.org',
  '03': 'pharmacist@apollo.org',
};

const PASSWORD_MIN = 8;
const PASSWORD_MAX = 128;
const LEGACY_HASH_RE = /^[a-f0-9]{64}$/i;

function legacyHash(password) {
  return crypto.createHash('sha256').update(String(password)).digest('hex');
}

/** Salted SHA-256: stored as sha256$<saltHex>$<hashHex>. */
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.createHash('sha256').update(salt + String(password)).digest('hex');
  return `sha256$${salt}$${hash}`;
}

function safeEqualHex(a, b) {
  const ba = Buffer.from(String(a), 'hex');
  const bb = Buffer.from(String(b), 'hex');
  return ba.length === bb.length && ba.length > 0 && crypto.timingSafeEqual(ba, bb);
}

/** Returns { ok, legacy }. Accepts the salted format and the old unsalted 64-hex format. */
function verifyPassword(password, stored) {
  const value = String(stored || '');
  if (value.startsWith('sha256$')) {
    const [, salt, hash] = value.split('$');
    if (!salt || !hash) return { ok: false, legacy: false };
    const calc = crypto.createHash('sha256').update(salt + String(password)).digest('hex');
    return { ok: safeEqualHex(calc, hash), legacy: false };
  }
  if (LEGACY_HASH_RE.test(value)) {
    return { ok: safeEqualHex(legacyHash(password), value), legacy: true };
  }
  return { ok: false, legacy: false };
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normalizePhone(raw) {
  let digits = String(raw).replace(/[\s\-()]/g, '');
  if (digits.startsWith('+91')) digits = digits.slice(3);
  else if (/^91\d{10}$/.test(digits)) digits = digits.slice(2);
  if (/^0\d{10}$/.test(digits)) digits = digits.slice(1);
  return /^[6-9]\d{9}$/.test(digits) ? digits : null;
}

/** Validates and normalizes account fields. Returns { error } or { value }. */
function validateAccountInput(body) {
  const b = body && typeof body === 'object' ? body : {};
  const { name, email, password, phone, pincode, licenseNumber } = b;
  for (const [key, v] of Object.entries({ name, email, password, phone })) {
    if (v === undefined || v === null || v === '') return { error: 'Name, email, password, and phone are required' };
    if (typeof v !== 'string') return { error: `${key} must be a string` };
  }
  for (const [key, v] of Object.entries({ pincode, licenseNumber })) {
    if (v !== undefined && v !== null && typeof v !== 'string') return { error: `${key} must be a string` };
  }
  const cleanName = name.trim();
  if (cleanName.length < 2 || cleanName.length > 100) return { error: 'Name must be 2 to 100 characters' };
  const cleanEmail = email.toLowerCase().trim();
  if (cleanEmail.length > 254 || !EMAIL_RE.test(cleanEmail)) return { error: 'Please enter a valid email address' };
  if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) {
    return { error: `Password must be ${PASSWORD_MIN} to ${PASSWORD_MAX} characters` };
  }
  const cleanPhone = normalizePhone(phone);
  if (!cleanPhone) return { error: 'Phone must be a valid 10-digit Indian mobile number' };
  let cleanPincode = '';
  if (pincode !== undefined && pincode !== null && String(pincode).trim() !== '') {
    cleanPincode = pincode.trim();
    if (!/^\d{6}$/.test(cleanPincode)) return { error: 'Pincode must be 6 digits' };
  }
  const cleanLicense = typeof licenseNumber === 'string' ? licenseNumber.trim().slice(0, 50) : '';
  return { value: { name: cleanName, email: cleanEmail, password, phone: cleanPhone, pincode: cleanPincode, licenseNumber: cleanLicense } };
}

const loginLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyFn: (req) => {
    const email = req.body && typeof req.body.email === 'string' ? req.body.email.toLowerCase().trim() : '';
    return `${req.ip}|${email}`;
  },
  message: 'Too many login attempts. Please try again in a few minutes.',
});

function generateToken(user) {
  const roleClaim = ROLE_CLAIMS[user.role] || 'Patient';
  return jwt.sign(
    {
      sub: user.phone || user.email,
      email: user.email,
      phone: user.phone,
      name: user.name,
      role: roleClaim,
      roleCode: user.role,
    },
    env.JWT_SECRET,
    { expiresIn: '24h' }
  );
}

async function createAccount(res, role, input) {
  const existingEmail = await User.findOne({ email: input.email, role });
  if (existingEmail) {
    return res.status(409).json({ error: 'An account with this email and role already exists' });
  }
  const existingPhone = await User.findOne({ phone: input.phone });
  if (existingPhone) {
    return res.status(409).json({ error: 'An account with this phone number already exists' });
  }

  // No invented values: a pharmacy record needs its real location and licence.
  if (role === ROLE_CODES.PHARMACIST && (!input.pincode || !input.licenseNumber)) {
    return res.status(400).json({ error: 'A pharmacist account needs a 6-digit pincode and a licence number.' });
  }

  const user = await User.create({
    name: input.name,
    email: input.email,
    password: hashPassword(input.password),
    phone: input.phone,
    role,
  });

  if (role === ROLE_CODES.PATIENT) {
    await Patient.updateOne(
      { phone: user.phone },
      { $set: { name: user.name, phone: user.phone, pincode: input.pincode || '' } },
      { upsert: true }
    );
  } else if (role === ROLE_CODES.DOCTOR) {
    await DoctorProfile.updateOne(
      { email: user.email },
      { $set: { name: user.name, email: user.email } },
      { upsert: true }
    );
  } else if (role === ROLE_CODES.PHARMACIST) {
    await Pharmacy.updateOne(
      { email: user.email },
      {
        $set: {
          name: user.name,
          email: user.email,
          phone: user.phone,
          pincode: input.pincode,
          licenseNumber: input.licenseNumber,
        },
      },
      { upsert: true }
    );
  }
  return user;
}

function accountError(res, error, tag) {
  if (error?.code === 11000) {
    return res.status(409).json({ error: 'Account with these credentials already exists' });
  }
  console.error(`[AuthRoute] ${tag} error:`, error);
  return res.status(500).json({ error: 'Internal server error' });
}

/**
 * Public signup: patients only. Staff accounts are created by an administrator.
 */
router.post('/signup', async (req, res) => {
  try {
    const body = req.body || {};
    if (body.role !== undefined && body.role !== null && body.role !== '') {
      if (typeof body.role !== 'string') return res.status(400).json({ error: 'role must be a string' });
      const r = body.role.trim().toLowerCase();
      if (r !== ROLE_CODES.PATIENT && r !== 'patient') {
        return res.status(403).json({ error: 'Doctor and pharmacist accounts are created by an administrator.' });
      }
    }
    const { error, value } = validateAccountInput(body);
    if (error) return res.status(400).json({ error });

    const user = await createAccount(res, ROLE_CODES.PATIENT, value);
    if (res.headersSent || !user || typeof user.status === 'function') return undefined;

    return res.status(201).json({
      success: true,
      token: generateToken(user),
      user: { name: user.name, email: user.email, phone: user.phone, role: ROLE_CLAIMS[user.role], roleCode: user.role },
    });
  } catch (error) {
    return accountError(res, error, 'signup');
  }
});

/**
 * Admin-only: create a doctor or pharmacist account.
 */
router.post('/staff', requireAuth(['admin']), async (req, res) => {
  try {
    const body = req.body || {};
    if (typeof body.role !== 'string') return res.status(400).json({ error: 'role must be a string' });
    const r = body.role.trim().toLowerCase();
    const role = r === ROLE_CODES.DOCTOR || r === 'doctor'
      ? ROLE_CODES.DOCTOR
      : r === ROLE_CODES.PHARMACIST || r === 'pharmacist'
        ? ROLE_CODES.PHARMACIST
        : null;
    if (!role) return res.status(400).json({ error: 'role must be doctor or pharmacist' });

    const { error, value } = validateAccountInput(body);
    if (error) return res.status(400).json({ error });

    const user = await createAccount(res, role, value);
    if (res.headersSent || !user || typeof user.status === 'function') return undefined;

    return res.status(201).json({
      success: true,
      user: { name: user.name, email: user.email, phone: user.phone, role: ROLE_CLAIMS[user.role], roleCode: user.role },
    });
  } catch (error) {
    return accountError(res, error, 'staff');
  }
});

/**
 * Login User
 */
router.post('/login', loginLimiter, async (req, res) => {
  try {
    const { email, password, role } = req.body || {};
    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }
    if (typeof email !== 'string' || typeof password !== 'string') {
      return res.status(400).json({ error: 'Email and password must be strings' });
    }
    if (role !== undefined && role !== null && role !== '' && typeof role !== 'string') {
      return res.status(400).json({ error: 'role must be a string' });
    }

    const query = { email: email.toLowerCase().trim() };
    if (role) query.role = role.trim();

    const user = await User.findOne(query);
    const check = user ? verifyPassword(password, user.password) : { ok: false };
    if (!user || !check.ok) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    if (check.legacy) {
      try {
        await User.updateOne({ _id: user._id }, { $set: { password: hashPassword(password) } });
      } catch (e) {
        console.warn('[AuthRoute] password upgrade failed:', e.message);
      }
    }

    const token = generateToken(user);
    return res.json({
      success: true,
      token,
      user: { name: user.name, email: user.email, phone: user.phone, role: ROLE_CLAIMS[user.role], roleCode: user.role },
    });
  } catch (error) {
    console.error('[AuthRoute] login error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * Demo Login — issues a real signed JWT for seeded demo accounts by email or role.
 */
router.post('/demo-login', async (req, res) => {
  if (env.NODE_ENV === 'production' && !env.ENABLE_DEMO_LOGIN) {
    return res.status(404).json({ error: 'Not found' });
  }
  try {
    const { email, role } = req.body || {};
    const normalizedRole = role ? String(role).toLowerCase().trim() : '';
    const targetEmail = email
      ? String(email).toLowerCase().trim()
      : DEMO_ROLE_EMAILS[normalizedRole] || '';

    if (!targetEmail) {
      return res.status(400).json({ error: 'Valid demo email or role (patient, doctor, pharmacist) is required' });
    }

    const seededMatch = SEED_USERS.find((u) => u.email.toLowerCase() === targetEmail);
    if (!seededMatch) {
      return res.status(404).json({ error: 'Demo account not found' });
    }

    const dbUser = (await User.findOne({ email: targetEmail }).lean()) || seededMatch;
    const token = generateToken(dbUser);

    return res.json({
      success: true,
      token,
      user: {
        name: dbUser.name,
        email: dbUser.email,
        phone: dbUser.phone,
        role: ROLE_CLAIMS[dbUser.role] || 'Patient',
        roleCode: dbUser.role,
      },
    });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

/**
 * Return current authenticated user profile from JWT.
 */
router.get('/me', requireAuth(), async (req, res) => {
  try {
    const query = req.auth.email ? { email: req.auth.email } : { phone: req.auth.phone };
    const user = await User.findOne(query).select('-password').lean();
    return res.json({
      success: true,
      user: {
        name: user?.name || req.auth.name || '',
        email: user?.email || req.auth.email || '',
        phone: user?.phone || req.auth.phone || '',
        role: ROLE_CLAIMS[user?.role] || req.auth.role,
        roleCode: user?.role || req.auth.roleCode,
      },
    });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

/**
 * Send OTP via Resend
 */
router.post('/otp/send', async (req, res) => {
  try {
    const { email } = req.body;
    if (!email) return res.status(400).json({ error: 'Email is required' });

    const normalizedEmail = String(email).toLowerCase().trim();
    const otpCode = Math.floor(100000 + Math.random() * 900000).toString();
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes

    await Otp.updateOne(
      { username: normalizedEmail },
      { $set: { otp: otpCode, expiresAt } },
      { upsert: true }
    );

    if (env.RESEND_API_KEY) {
      const resend = new Resend(env.RESEND_API_KEY);
      await resend.emails.send({
        from: env.RESEND_SENDER_EMAIL,
        to: normalizedEmail,
        subject: `Your Smart Telehealth Verification Code: ${otpCode}`,
        html: `<p>Your verification code is: <strong>${otpCode}</strong>. Valid for 10 minutes.</p>`,
      });
    } else {
      console.log(`[OTP Mock] Code for ${normalizedEmail}: ${otpCode}`);
    }

    return res.json({ success: true, message: 'OTP sent successfully' });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

/**
 * Verify OTP (rejects and deletes expired records)
 */
router.post('/otp/verify', async (req, res) => {
  try {
    const { email, otp } = req.body;
    const normalizedEmail = String(email || '').toLowerCase().trim();
    const record = await Otp.findOne({ username: normalizedEmail });

    if (!record) {
      return res.status(400).json({ valid: false, error: 'Invalid or expired OTP' });
    }

    if (record.expiresAt && new Date(record.expiresAt) < new Date()) {
      await Otp.deleteOne({ username: normalizedEmail });
      return res.status(400).json({ valid: false, error: 'OTP has expired. Please request a new one.' });
    }

    if (record.otp !== String(otp || '').trim()) {
      return res.status(400).json({ valid: false, error: 'Invalid or expired OTP' });
    }

    await Otp.deleteOne({ username: normalizedEmail });
    return res.json({ valid: true });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

module.exports = router;
