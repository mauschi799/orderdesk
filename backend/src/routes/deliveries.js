const express = require('express');
const { body, query, validationResult } = require('express-validator');
const Delivery = require('../models/Delivery');
const AuditLog = require('../models/AuditLog');
const Warehouse = require('../models/Warehouse');
const { auth, requireRole } = require('../middleware/auth');
const { createAuditLog } = require('../services/auditService');
const { escapeRegex } = require('../utils/regex');
const { notifyStatusChange, notifyLagerChange } = require('../services/pushService');
const { aggregate, renderPdf } = require('../services/auswertungService');
const mongoose = require('mongoose');

const router = express.Router();

const VALID_STATUSES = ['neu', 'nicht_zugewiesen', 'zugewiesen', 'gedruckt', 'in_auslieferung', 'abgeschlossen', 'storniert'];

// GET /api/deliveries - list with filters
router.get('/', auth, async (req, res) => {
  try {
    const {
      status, lager, search, startDate, endDate,
      page = 1, limit = 50, sort = '-lieferdatum'
    } = req.query;

    const filter = {};
    if (status) filter.status = status;
    if (lager) filter.lager = lager;
    if (startDate || endDate) {
      filter.lieferdatum = {};
      if (startDate) filter.lieferdatum.$gte = new Date(startDate);
      if (endDate) filter.lieferdatum.$lte = new Date(endDate);
    }
    if (search) {
      const rx = new RegExp(escapeRegex(search), 'i');   // Nutzereingabe nie als Regex-Muster auswerten
      filter.$or = [
        { lieferscheinNr: rx },
        { 'kunde.name': rx },
        { 'kunde.kundennummer': rx }
      ];
    }

    const total = await Delivery.countDocuments(filter);
    const deliveries = await Delivery.find(filter)
      .populate('zugewiesenAn', 'name username')
      .populate('erstelltVon', 'name')
      .sort(sort)
      .skip((page - 1) * limit)
      .limit(parseInt(limit));

    res.json({
      deliveries,
      pagination: { total, page: parseInt(page), limit: parseInt(limit), pages: Math.ceil(total / limit) }
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// POST /api/deliveries/auswertung  { ids: [...], anhang?: boolean }
// Bestellauswertung als PDF: Kunden × Ware (nur Positionen mit Netto GG) für die gewählten Lieferscheine
router.post('/auswertung', auth, requireRole('administrator', 'disponent', 'lagerist', 'viewer'), async (req, res) => {
  try {
    const raw = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const ids = [...new Set(raw.map(String).filter(id => mongoose.Types.ObjectId.isValid(id)))];
    if (!ids.length) return res.status(400).json({ message: 'Bitte mindestens einen Lieferschein auswählen' });
    if (ids.length > 5000) return res.status(400).json({ message: 'Zu viele Lieferscheine ausgewählt (maximal 5000)' });

    const [deliveries, warehouses] = await Promise.all([
      Delivery.find({ _id: { $in: ids } }).select('lieferscheinNr kunde lager lieferdatum erstelltAm createdAt positionen').lean(),
      Warehouse.find().select('code name').lean(),
    ]);
    const lagerNames = Object.fromEntries(warehouses.map(w => [w.code, w.name]));
    const agg = aggregate(deliveries, { lagerNames });
    if (!agg.articles.length) {
      return res.status(400).json({ message: 'In den ausgewählten Lieferscheinen gibt es keine Positionen mit Netto GG (Gasfüllungen mit Gewicht).' });
    }
    const pdf = await renderPdf(agg, { anhang: !!req.body.anhang, ersteller: req.user.name });
    const stamp = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' }).format(new Date());   // JJJJ-MM-TT
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="Bestellauswertung_${stamp}.pdf"`, 'Content-Length': pdf.length });
    res.send(pdf);
  } catch (err) {
    console.error('[Auswertung]', err);
    res.status(500).json({ message: 'Auswertung konnte nicht erstellt werden: ' + err.message });
  }
});

// GET /api/deliveries/kanban - grouped by kanban column
// Primary columns: neu | <ein Warehouse.code je aktivem Lager> | erledigt
router.get('/kanban', auth, async (req, res) => {
  try {
    // abgeschlossen + storniert are excluded – they live in the Lieferscheine list
    const [deliveries, warehouses] = await Promise.all([
      Delivery.find({ status: { $nin: ['storniert', 'abgeschlossen'] } })
        .populate('zugewiesenAn', 'name username')
        .sort({ kanbanPosition: 1, lieferdatum: 1 }),
      Warehouse.find({ aktiv: true }).sort({ sortierung: 1, name: 1 })
    ]);

    const lagerCodes = new Set(warehouses.map(w => w.code));
    const columns = { neu: [], erledigt: [] };
    warehouses.forEach(w => { columns[w.code] = []; });

    deliveries.forEach(d => {
      const col = d.kanbanSpalte;
      // Map legacy columns to new structure
      let target = col;
      if (col === 'nicht_zugewiesen') target = 'neu';
      else if (col === 'zugewiesen' || ['gedruckt', 'in_auslieferung'].includes(col)) {
        target = lagerCodes.has(d.lager) ? d.lager : 'neu';
      } else if (col === 'abgeschlossen') {
        target = 'erledigt';
      }
      if (columns[target] !== undefined) {
        columns[target].push(d);
      } else {
        columns.neu.push(d);
      }
    });

    res.json(columns);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// GET /api/deliveries/:id
router.get('/:id', auth, async (req, res) => {
  try {
    const delivery = await Delivery.findById(req.params.id)
      .populate('zugewiesenAn', 'name username role')
      .populate('erstelltVon', 'name')
      .populate('geaendertVon', 'name')
      .populate('druckStatus.gedrucktVon', 'name');

    if (!delivery) return res.status(404).json({ message: 'Lieferschein nicht gefunden' });
    res.json(delivery);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// GET /api/deliveries/:id/history - status & lager change history for this Lieferschein
router.get('/:id/history', auth, async (req, res) => {
  try {
    const logs = await AuditLog.find({
      lieferschein: req.params.id,
      aktion: { $in: ['status_geaendert', 'lager_zugewiesen', 'kanban_verschoben'] }
    })
      .populate('benutzer', 'name username role')
      .sort({ timestamp: 1 });

    res.json(logs);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// POST /api/deliveries - create manual
router.post('/', auth, requireRole('administrator', 'disponent'), async (req, res) => {
  try {
    const deliveryData = {
      ...req.body,
      importQuelle: 'manuell',
      erstelltVon: req.user._id,
      status: 'neu',
      kanbanSpalte: 'neu'
    };

    const delivery = await Delivery.create(deliveryData);

    await createAuditLog({
      benutzer: req.user._id,
      benutzerName: req.user.name,
      aktion: 'lieferschein_erstellt',
      lieferschein: delivery._id,
      lieferscheinNr: delivery.lieferscheinNr,
      details: { beschreibung: `Manuell erstellt für ${delivery.kunde.name}` },
      req
    });

    res.status(201).json(delivery);
  } catch (err) {
    if (err.code === 11000) {
      return res.status(400).json({ message: 'Lieferscheinnummer bereits vorhanden' });
    }
    res.status(400).json({ message: err.message });
  }
});

// PUT /api/deliveries/:id - update
router.put('/:id', auth, requireRole('administrator', 'disponent'), async (req, res) => {
  try {
    const delivery = await Delivery.findById(req.params.id);
    if (!delivery) return res.status(404).json({ message: 'Lieferschein nicht gefunden' });

    if (['abgeschlossen', 'storniert'].includes(delivery.status) && req.user.role !== 'administrator') {
      return res.status(403).json({ message: 'Abgeschlossene Lieferscheine können nicht bearbeitet werden' });
    }

    const oldData = delivery.toObject();
    Object.assign(delivery, { ...req.body, geaendertVon: req.user._id });
    await delivery.save();

    await createAuditLog({
      benutzer: req.user._id,
      benutzerName: req.user.name,
      aktion: 'lieferschein_geaendert',
      lieferschein: delivery._id,
      lieferscheinNr: delivery.lieferscheinNr,
      req
    });

    res.json(delivery);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

// PATCH /api/deliveries/:id/status - change status
router.patch('/:id/status', auth, async (req, res) => {
  try {
    const { status, notiz } = req.body;
    if (!VALID_STATUSES.includes(status)) {
      return res.status(400).json({ message: 'Ungültiger Status' });
    }

    // Role checks
    const roleStatusMap = {
      lagerist: ['gedruckt', 'in_auslieferung', 'abgeschlossen'],
      disponent: VALID_STATUSES,
      administrator: VALID_STATUSES,
      viewer: []
    };
    if (!roleStatusMap[req.user.role]?.includes(status)) {
      return res.status(403).json({ message: 'Keine Berechtigung für diesen Status' });
    }

    const delivery = await Delivery.findById(req.params.id);
    if (!delivery) return res.status(404).json({ message: 'Lieferschein nicht gefunden' });

    const altStatus = delivery.status;
    delivery.status = status;
    delivery.kanbanSpalte = status === 'storniert' ? 'abgeschlossen' : status;
    delivery.geaendertVon = req.user._id;

    // Status-specific updates
    if (status === 'in_auslieferung' && !delivery.auslieferung?.gestartetAm) {
      delivery.auslieferung = { ...delivery.auslieferung, gestartetAm: new Date() };
    }
    if (status === 'abgeschlossen' && !delivery.auslieferung?.abgeschlossenAm) {
      delivery.auslieferung = { ...delivery.auslieferung, abgeschlossenAm: new Date() };
    }
    if (notiz) delivery.notiz = notiz;

    await delivery.save();

    await createAuditLog({
      benutzer: req.user._id,
      benutzerName: req.user.name,
      aktion: 'status_geaendert',
      lieferschein: delivery._id,
      lieferscheinNr: delivery.lieferscheinNr,
      details: { vonStatus: altStatus, zuStatus: status },
      req
    });
    notifyStatusChange(delivery, altStatus, status, req.user).catch(() => {});

    res.json(delivery);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

// PATCH /api/deliveries/:id/lager - assign depot
router.patch('/:id/lager', auth, requireRole('administrator', 'disponent'), async (req, res) => {
  try {
    const { lager } = req.body;
    if (lager !== null) {
      const warehouse = await Warehouse.findOne({ code: lager, aktiv: true });
      if (!warehouse) return res.status(400).json({ message: 'Ungültiges Lager' });
    }

    const delivery = await Delivery.findById(req.params.id);
    if (!delivery) return res.status(404).json({ message: 'Lieferschein nicht gefunden' });

    const altLager = delivery.lager;
    delivery.lager = lager;
    if (delivery.status === 'neu' || delivery.status === 'nicht_zugewiesen') {
      delivery.status = lager ? 'zugewiesen' : 'nicht_zugewiesen';
      delivery.kanbanSpalte = delivery.status;
    }
    await delivery.save();

    await createAuditLog({
      benutzer: req.user._id,
      benutzerName: req.user.name,
      aktion: 'lager_zugewiesen',
      lieferschein: delivery._id,
      lieferscheinNr: delivery.lieferscheinNr,
      details: { vonLager: altLager, zuLager: lager },
      req
    });
    notifyLagerChange(delivery, lager).catch(() => {});

    res.json(delivery);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

// PATCH /api/deliveries/:id/print - mark as printed
router.patch('/:id/print', auth, requireRole('administrator', 'disponent', 'lagerist'), async (req, res) => {
  try {
    const delivery = await Delivery.findById(req.params.id);
    if (!delivery) return res.status(404).json({ message: 'Lieferschein nicht gefunden' });

    delivery.druckStatus = {
      gedruckt: true,
      gedrucktAm: new Date(),
      gedrucktVon: req.user._id,
      druckAnzahl: (delivery.druckStatus?.druckAnzahl || 0) + 1
    };
    if (delivery.status === 'zugewiesen') {
      delivery.status = 'gedruckt';
      delivery.kanbanSpalte = 'gedruckt';
    }
    await delivery.save();

    await createAuditLog({
      benutzer: req.user._id,
      benutzerName: req.user.name,
      aktion: 'gedruckt',
      lieferschein: delivery._id,
      lieferscheinNr: delivery.lieferscheinNr,
      req
    });

    res.json(delivery);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

// PATCH /api/deliveries/kanban/move - drag & drop
// Column semantics: neu | <Warehouse.code> | erledigt
// Dropping onto a Warehouse-Spalte also sets lager and status=zugewiesen
// Dropping onto erledigt sets status=abgeschlossen
router.patch('/kanban/move', auth, requireRole('administrator', 'disponent'), async (req, res) => {
  try {
    const { deliveryId, spalte, position } = req.body;

    const warehouses = await Warehouse.find({ aktiv: true });
    const lagerCodes = new Set(warehouses.map(w => w.code));

    const FESTE_SPALTEN = ['neu', 'erledigt',
      'nicht_zugewiesen', 'zugewiesen', 'gedruckt', 'in_auslieferung', 'abgeschlossen'];
    if (!lagerCodes.has(spalte) && !FESTE_SPALTEN.includes(spalte)) {
      return res.status(400).json({ message: 'Ungültige Kanban-Spalte' });
    }

    const delivery = await Delivery.findById(deliveryId);
    if (!delivery) return res.status(404).json({ message: 'Lieferschein nicht gefunden' });

    const altSpalte = delivery.kanbanSpalte;
    const altLager  = delivery.lager;
    const altStatus = delivery.status;

    delivery.kanbanSpalte  = spalte;
    delivery.kanbanPosition = position;

    // Column → lager + status mapping
    if (lagerCodes.has(spalte)) {
      delivery.lager  = spalte;
      delivery.status = 'zugewiesen';
    } else if (spalte === 'erledigt') {
      delivery.status = 'abgeschlossen';
      if (!delivery.auslieferung) delivery.auslieferung = {};
      if (!delivery.auslieferung.abgeschlossenAm) delivery.auslieferung.abgeschlossenAm = new Date();
    } else if (spalte === 'neu') {
      delivery.lager  = null;
      delivery.status = 'neu';
    } else {
      // Legacy status columns – keep lager, update status
      delivery.status = spalte;
    }

    await delivery.save();

    // Notifications
    const { notifyStatusChange, notifyLagerChange } = require('../services/pushService');
    if (delivery.status !== altStatus) notifyStatusChange(delivery, altStatus, delivery.status).catch(() => {});
    if (delivery.lager !== altLager)   notifyLagerChange(delivery, delivery.lager).catch(() => {});

    await createAuditLog({
      benutzer: req.user._id,
      benutzerName: req.user.name,
      aktion: 'kanban_verschoben',
      lieferschein: delivery._id,
      lieferscheinNr: delivery.lieferscheinNr,
      details: { vonStatus: altSpalte, zuStatus: spalte, vonLager: altLager, zuLager: delivery.lager },
      req
    });

    res.json(delivery);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

// DELETE /api/deliveries/:id
// DELETE /api/deliveries/all — löscht ALLE Lieferscheine (nur Administrator)
router.delete('/all', auth, requireRole('administrator'), async (req, res) => {
  try {
    const { deletedCount } = await Delivery.deleteMany({});
    await createAuditLog({
      benutzer: req.user._id,
      benutzerName: req.user.name,
      aktion: 'lieferschein_geloescht',
      details: { beschreibung: `Alle Lieferscheine gelöscht (${deletedCount} Einträge)` },
      req
    });
    res.json({ message: `${deletedCount} Lieferscheine gelöscht` });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// DELETE /api/deliveries/:id
router.delete('/:id', auth, requireRole('administrator'), async (req, res) => {
  try {
    const delivery = await Delivery.findByIdAndDelete(req.params.id);
    if (!delivery) return res.status(404).json({ message: 'Lieferschein nicht gefunden' });

    await createAuditLog({
      benutzer: req.user._id,
      benutzerName: req.user.name,
      aktion: 'lieferschein_geloescht',
      lieferscheinNr: delivery.lieferscheinNr,
      req
    });

    res.json({ message: 'Lieferschein gelöscht' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

module.exports = router;
