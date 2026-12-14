require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const rateLimit = require('express-rate-limit');
const mongoose = require('mongoose');

const authRoutes      = require('./routes/auth');
const deliveryRoutes  = require('./routes/deliveries');
const userRoutes      = require('./routes/users');
const auditRoutes     = require('./routes/audit');
const selectlineRoutes = require('./routes/selectline');
const dashboardRoutes = require('./routes/dashboard');
const pushRoutes      = require('./routes/push');
const toursRoutes     = require('./routes/tours');
const geocodeRoutes   = require('./routes/geocode');
const cronRoutes      = require('./routes/cron');
const brandRoutes     = require('./routes/brand');
const lagerRoutes     = require('./routes/lager');
const warehouseRoutes = require('./routes/warehouses');
const debugRoutes     = process.env.NODE_ENV !== 'production' ? require('./routes/debug') : null;
const vehicleRoutes   = require('./routes/vehicles');
const driverRoutes    = require('./routes/drivers');
const adminRoutes     = require('./routes/admin');
const versionRoutes   = require('./routes/version');

const { initCronFromDB } = require('./services/cronService');
const { ensureDefaultWarehouses } = require('./services/warehouseService');

const app = express();

// Läuft hinter nginx UND dem Caddy-Proxy (docker-compose): 2 vertrauenswürdige Hops, damit req.ip die echte Client-Adresse ist
// (Rate-Limit pro Nutzer-IP, Audit-Log). Bei anderer Topologie über TRUST_PROXY_HOPS anpassen (0 = kein Proxy).
// Wichtig: Das Backend darf dann nicht direkt aus dem Netz erreichbar sein, sonst lässt sich X-Forwarded-For fälschen.
const hops = parseInt(process.env.TRUST_PROXY_HOPS ?? '2', 10);
app.set('trust proxy', Number.isNaN(hops) ? 2 : hops);

app.use(helmet());
app.use(cors({ origin: process.env.FRONTEND_URL || 'http://localhost:3000', credentials: true }));
app.use(rateLimit({ windowMs: 15 * 60 * 1000, max: 500 }));
app.use('/api/geocode/', rateLimit({ windowMs: 60 * 1000, max: 30 }));
if (process.env.NODE_ENV !== 'test') app.use(morgan('combined'));
// Nur die Logo-/Favicon-Uploads (Base64) dürfen große Bodies senden; überall sonst 1 MB
app.use('/api/brand', express.json({ limit: '3mb' }));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

app.use('/api/auth',       authRoutes);
app.use('/api/deliveries', deliveryRoutes);
app.use('/api/users',      userRoutes);
app.use('/api/audit',      auditRoutes);
app.use('/api/selectline', selectlineRoutes);
app.use('/api/dashboard',  dashboardRoutes);
app.use('/api/push',       pushRoutes);
app.use('/api/tours',      toursRoutes);
app.use('/api/geocode',    geocodeRoutes);
app.use('/api/cron',       cronRoutes);
app.use('/api/brand',      brandRoutes);
app.use('/api/lager',      lagerRoutes);
app.use('/api/warehouses', warehouseRoutes);
if (debugRoutes) app.use('/api/debug', debugRoutes);
app.use('/api/fahrzeuge',  vehicleRoutes);
app.use('/api/fahrer',    driverRoutes);
app.use('/api/admin',     adminRoutes);
app.use('/api/version',   versionRoutes);

app.get('/api/health', (_, res) => res.json({ status: 'ok', timestamp: new Date().toISOString(), commit: process.env.GIT_COMMIT || null }));
app.use((req, res) => res.status(404).json({ message: 'Route nicht gefunden' }));
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(err.status || 500).json({ message: err.message || 'Interner Serverfehler' });
});

const PORT = process.env.PORT || 5000;
mongoose.connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/orderdesk')
  .then(async () => {
    console.log('✅ MongoDB verbunden');
    app.listen(PORT, () => console.log(`🚀 Server läuft auf Port ${PORT}`));
    await ensureDefaultWarehouses();
    await initCronFromDB();
  })
  .catch(err => { console.error('❌ MongoDB:', err.message); process.exit(1); });

module.exports = app;
