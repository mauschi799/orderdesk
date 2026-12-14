const express = require('express');
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');
const { body, validationResult } = require('express-validator');
const bcrypt = require('bcryptjs');
const User = require('../models/User');
const { isWeakPin, checkNewPin } = require('../utils/pinPolicy');
const { auth } = require('../middleware/auth');
const { createAuditLog } = require('../services/auditService');

const router = express.Router();

// Zwei Bremsen gegen Durchprobieren: pro Client-IP und pro Benutzername. Gezählt werden nur FEHLversuche,
// erfolgreiche Anmeldungen blockieren niemanden.
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  skipSuccessfulRequests: true,
  message: { message: 'Zu viele Anmeldeversuche — bitte 15 Minuten warten' },
  standardHeaders: true,
  legacyHeaders: false,
});
const userLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 8,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => `u:${String(req.body?.username || '').toLowerCase().trim().slice(0, 64)}`,
  message: { message: 'Zu viele Fehlversuche für diesen Benutzer — bitte 15 Minuten warten' },
  standardHeaders: true,
  legacyHeaders: false,
  validate: false,
});
// Gleicher Rechenaufwand auch bei unbekanntem Benutzer (verhindert das Erraten gültiger Benutzernamen über die Antwortzeit)
const DUMMY_HASH = bcrypt.hashSync('nicht-verwendet', 12);

// POST /api/auth/login
router.post('/login', loginLimiter, userLimiter, [
  body('username').trim().notEmpty().withMessage('Benutzername erforderlich'),
  body('pin').isLength({ min: 4 }).withMessage('PIN muss mindestens 4 Zeichen haben')
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ errors: errors.array() });
  }

  try {
    const { username, pin } = req.body;
    const user = await User.findOne({ username: username.toLowerCase(), isActive: true }).select('+pin');

    const ok = user ? await user.comparePin(pin) : (await bcrypt.compare(String(pin), DUMMY_HASH), false);
    if (!ok) {
      await createAuditLog({
        benutzerName: String(username).slice(0, 50),
        aktion: 'login_fehlgeschlagen',
        details: { beschreibung: `Fehlgeschlagene Anmeldung für „${String(username).slice(0, 50)}“` },
        req
      });
      return res.status(401).json({ message: 'Ungültiger Benutzername oder PIN' });
    }

    const token = jwt.sign(
      { id: user._id, role: user.role },
      process.env.JWT_SECRET,
      { expiresIn: process.env.JWT_EXPIRES_IN || '8h', algorithm: 'HS256' }
    );

    await User.findByIdAndUpdate(user._id, {
      lastLogin: new Date(),
      lastActivity: new Date()
    });

    await createAuditLog({
      benutzer: user._id,
      benutzerName: user.name,
      aktion: 'login',
      req
    });

    res.json({
      token,
      user: user.toJSON(),
      permissions: User.getRolePermissions(user.role),
      // Hinweis für die Oberfläche: die PIN ist zu einfach und sollte geändert werden
      pinSchwach: isWeakPin(pin)
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// POST /api/auth/logout
router.post('/logout', auth, async (req, res) => {
  await createAuditLog({
    benutzer: req.user._id,
    benutzerName: req.user.name,
    aktion: 'logout',
    req
  });
  res.json({ message: 'Erfolgreich abgemeldet' });
});

// GET /api/auth/me
router.get('/me', auth, (req, res) => {
  res.json({
    user: req.user,
    permissions: User.getRolePermissions(req.user.role)
  });
});

// POST /api/auth/change-pin
router.post('/change-pin', auth, [
  body('currentPin').isLength({ min: 4 }),
  body('newPin').isLength({ min: 4 })
], async (req, res) => {
  try {
    const user = await User.findById(req.user._id).select('+pin');
    const { currentPin, newPin } = req.body;

    if (!(await user.comparePin(currentPin))) {
      return res.status(400).json({ message: 'Aktuelle PIN ist falsch' });
    }
    const pinProblem = checkNewPin(newPin);
    if (pinProblem) return res.status(400).json({ message: pinProblem });
    if (newPin === currentPin) return res.status(400).json({ message: 'Die neue PIN muss sich von der bisherigen unterscheiden' });

    user.pin = newPin;
    await user.save();

    res.json({ message: 'PIN erfolgreich geändert' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

module.exports = router;
