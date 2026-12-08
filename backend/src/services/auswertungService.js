// Bestellauswertung: Kreuztabelle Kunde × Ware (nur Positionen mit Netto GG) als PDF (A4 quer)
const PDFDocument = require('pdfkit');

// ── Formatierung ─────────────────────────────────────────────────────────────
const TZ = 'Europe/Berlin';
const dateFmt = new Intl.DateTimeFormat('de-DE', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric' });
const dateTimeFmt = new Intl.DateTimeFormat('de-DE', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const numFmt = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 2 });
const fmtDate = (ts) => dateFmt.format(new Date(ts));
const fmtNum = (n) => numFmt.format(Math.round(n * 100) / 100);


// Netto GG: nur Artikelgruppe 101–109 (Gasfüllungen) mit hinterlegtem Gewicht – wie die Netto-GG-Anzeige im Orderdesk
const isNettoGG = (p) => {
  const g = parseInt(p.artikelGruppeNr, 10);
  return g >= 101 && g <= 109 && p.gewicht > 0;
};

/**
 * Aggregiert die gewählten Lieferscheine.
 *  - nur Positionen mit Netto GG zählen; Positionen ohne Netto GG werden gezählt, aber nicht ausgewertet
 *  - negative Mengen (Rückgaben, Gutschriften) bleiben außen vor
 *  - Zeilen = Kunde + Lieferadresse: Hat eine Kundennummer mehrere Lieferadressen (z. B. mehrere Standorte), erscheint jede
 *    Adresse als eigene Zeile; gleiche Adressen (auch abweichend geschrieben) werden zusammengefasst
 *  - sortiert nach dem frühesten Erstelldatum (= Bestelldatum) der Lieferscheine
 */
// Lieferadresse für den Vergleich vereinheitlichen: Groß-/Kleinschreibung, "Straße/Strasse/Str.", Satzzeichen, Leerzeichen
const normAddr = (a) => [a?.strasse, a?.plz, a?.ort]
  .map(v => String(v || '').toLowerCase().replace(/ß/g, 'ss').replace(/strasse/g, 'str').replace(/[.,]/g, ' ').replace(/\s+/g, ' ').trim())
  .join('|');
const addrLine = (a) => {
  const city = [a?.plz, a?.ort].filter(Boolean).join(' ');
  return [a?.strasse, city].filter(Boolean).join(', ');
};
function aggregate(deliveries, { lagerNames = {} } = {}) {
  const arts = new Map();
  const kunden = new Map();
  const used = [];
  const exclLs = new Set();
  let exclPos = 0, exclNeg = 0;

  for (const d of deliveries) {
    const ts = new Date(d.erstelltAm || d.createdAt || d.lieferdatum).getTime();
    let counted = 0;
    for (const p of d.positionen || []) {
      if (!isNettoGG(p)) { exclPos++; exclLs.add(String(d._id)); continue; }
      if (!(p.menge > 0)) { if (p.menge < 0) exclNeg++; continue; }

      const key = String(p.artikelnummer || p.beschreibung || '?').trim();
      if (!arts.has(key)) arts.set(key, { key, nr: p.artikelnummer || '–', name: p.beschreibung || p.artikelnummer || '–', kg: p.gewicht });

      const kdKey = String(d.kunde?.kundennummer || d.kunde?.name || '?').trim();
      const ckey = `${kdKey}||${normAddr(d.kunde?.adresse)}`;
      let c = kunden.get(ckey);
      if (!c) {
        c = { key: ckey, kdKey, nr: d.kunde?.kundennummer || '', name: d.kunde?.name || '(ohne Name)', ort: d.kunde?.adresse?.ort || '',
              adresse: addrLine(d.kunde?.adresse), ids: new Set(), first: ts, last: ts, qty: {} };
        kunden.set(ckey, c);
      }
      c.qty[key] = (c.qty[key] || 0) + p.menge;
      c.ids.add(String(d._id));
      c.first = Math.min(c.first, ts); c.last = Math.max(c.last, ts);
      counted++;
    }
    if (counted) used.push({ nr: d.lieferscheinNr, ts, kunde: d.kunde?.name || '', lager: d.lager });
  }

  const articles = [...arts.values()].sort((a, b) => a.kg - b.kg || String(a.nr).localeCompare(String(b.nr), 'de', { numeric: true }));
  const customers = [...kunden.values()]
    .map(c => ({
      ...c, ls: c.ids.size,
      stk: articles.reduce((s, a) => s + (c.qty[a.key] || 0), 0),
      kg: articles.reduce((s, a) => s + (c.qty[a.key] || 0) * a.kg, 0),
    }))
    .sort((a, b) => a.first - b.first || a.name.localeCompare(b.name, 'de'));
  used.sort((a, b) => a.ts - b.ts || String(a.nr).localeCompare(String(b.nr), 'de', { numeric: true }));

  const totQty = articles.map(a => customers.reduce((s, c) => s + (c.qty[a.key] || 0), 0));
  const totCust = articles.map(a => customers.filter(c => c.qty[a.key]).length);
  const lager = [...new Set(used.map(u => u.lager).filter(Boolean))].map(l => lagerNames[l] || l);
  const stamps = used.map(u => u.ts);

  return {
    articles, customers, used, totQty, totCust,
    customerCount: new Set(customers.map(c => c.kdKey)).size,
    multiAddress: customers.length > new Set(customers.map(c => c.kdKey)).size,
    totStk: totQty.reduce((s, v) => s + v, 0),
    totKg: articles.reduce((s, a, i) => s + totQty[i] * a.kg, 0),
    lager,
    dateFrom: stamps.length ? Math.min(...stamps) : null,
    dateTo: stamps.length ? Math.max(...stamps) : null,
    excluded: { positions: exclPos, lieferscheine: exclLs.size, negative: exclNeg },
  };
}

// ── PDF ──────────────────────────────────────────────────────────────────────
const C = {
  orange: '#F97316', slate: '#0F172A', gray: '#64748B', line: '#CBD5E1', zebra: '#F8FAFC', sum: '#FFEDD5', sumLight: '#FFF7ED',
  band: '#1E293B', band2: '#334155', light: '#FDBA74',
};

function renderPdf(agg, { anhang = false, ersteller = '', now = new Date() } = {}) {
  return new Promise((resolve, reject) => {
    const M = 34;
    const doc = new PDFDocument({
      size: 'A4', layout: 'landscape', margins: { top: M, left: M, right: M, bottom: M }, bufferPages: true,
      info: { Title: 'Bestellauswertung', Author: 'Orderdesk' },
    });
    const chunks = [];
    doc.on('data', c => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const U = doc.page.width - 2 * M;
    const BOTTOM = doc.page.height - 44;          // untere Grenze für Inhalt (Fußzeile darunter)
    let y = M;

    // Einzeiliger Text wird selbst mit "…" gekürzt (pdfkit würde sonst umbrechen und die Folgezeile überlagern);
    // mit height darf der Text bis dahin mehrzeilig umbrechen.
    const fit = (s, w, font, size) => {
      doc.font(font).fontSize(size);
      s = String(s);
      if (doc.widthOfString(s) <= w) return s;
      while (s.length > 1 && doc.widthOfString(s + '…') > w) s = s.slice(0, -1);
      return s.trimEnd() + '…';
    };
    const txt = (s, x, yy, w, { font = 'Helvetica', size = 9, color = C.slate, align = 'left', height } = {}) => {
      if (height === undefined) {
        doc.font(font).fontSize(size).fillColor(color).text(fit(s, w, font, size), x, yy, { width: w, align, lineBreak: false });
      } else {
        doc.font(font).fontSize(size).fillColor(color).text(String(s), x, yy, { width: w, align, height, ellipsis: true });
      }
    };
    const rect = (x, yy, w, h, fill) => doc.save().rect(x, yy, w, h).fill(fill).restore();
    const hline = (x1, x2, yy, color = C.line, width = 0.5) => doc.save().moveTo(x1, yy).lineTo(x2, yy).lineWidth(width).stroke(color).restore();
    const mid = (h, fs) => (h - fs) / 2 + 0.3;     // Text vertikal mittig in einer Zeile der Höhe h

    const datum = agg.dateFrom === null ? '–' :
      (fmtDate(agg.dateFrom) === fmtDate(agg.dateTo) ? fmtDate(agg.dateFrom) : `${fmtDate(agg.dateFrom)} – ${fmtDate(agg.dateTo)}`);
    const ex = agg.excluded;
    const noteText = 'Berücksichtigt sind nur Positionen mit Netto GG (Artikelgruppe 101–109, Gewicht hinterlegt). Zahlen = bestellte Stück laut Lieferscheinen · „·“ = nicht bestellt · ' +
      'LS = Anzahl der einbezogenen Lieferscheine · Bestelldatum = Erstelldatum des Lieferscheins · Netto GG = Füllgewicht × Stück. ' +
      `Nicht gezählt: ${ex.positions} Position${ex.positions === 1 ? '' : 'en'} ohne Netto GG (z. B. Zubehör, Pfand) in ${ex.lieferscheine} Lieferschein${ex.lieferscheine === 1 ? '' : 'en'}` +
      `${ex.negative ? `; ${ex.negative} negative Menge${ex.negative === 1 ? '' : 'n'} (Rückgaben) bleiben außen vor` : ''}.`;

    // ── Skalierung: Die Tabelle wird so groß wie möglich dargestellt, aber nur so groß, dass alles auf ein Blatt passt ──
    // Schriften, Zeilenhöhen und Spaltenbreiten schrumpfen gemeinsam (mit Untergrenzen für die Lesbarkeit).
    const S_MIN = 0.4;
    const metrics = (s, nA, withSum) => {
      const m = (v, min) => Math.max(min, v * s);
      const k = {
        s,
        fTitle: m(20, 14), fSub: m(9.5, 7), showSub: s >= 0.6,
        metaH: m(38, 26), fMetaK: m(7, 5.5), fMetaV: m(10, 7.5), gapMeta: m(16, 7),
        bandH: m(18, 11), fBand: m(7.5, 5.5),
        headH: m(38, 34), fHn: m(7, 5.5), fHname: m(8, 6), fHlab: m(9, 6.5),
        rowH: m(28, 11.5), fName: m(9.5, 6), fSubr: m(7, 5.2), fNum: m(11.5, 7), fDate: m(9, 6),
        totH: m(24, 15), fTot: m(11.5, 7.5), extraH: m(14, 9), fExtra: m(7.5, 5.2), fNote: m(7.5, 5.3),
        wDate: m(66, 44), wLs: m(26, 18), wStk: withSum ? m(56, 38) : 0, wKg: withSum ? m(66, 46) : 0,
        kundeMin: m(130, 88), awMin: m(52, 30),
      };
      k.titleAdv = k.fTitle * 1.3;
      k.subAdv = k.showSub ? k.fSub * 1.25 + m(8, 4) : 4;
      k.compact = k.rowH < 22;                 // enge Zeilen: Kundenname und Zusatz in einer Zeile
      k.sumW = k.wStk + k.wKg;
      k.aw = Math.min(88, Math.floor((U - k.kundeMin - k.wDate - k.wLs - k.sumW) / Math.max(nA, 1)));
      k.wKunde = U - k.wDate - k.wLs - nA * k.aw - k.sumW;
      return k;
    };
    const noteHeight = (k) => { doc.font('Helvetica').fontSize(k.fNote); return doc.heightOfString(noteText, { width: U, lineGap: 1.5 * k.s }); };
    const neededHeight = (k, nRows) => k.titleAdv + k.subAdv + k.metaH + k.gapMeta + k.bandH + k.headH + nRows * k.rowH + k.totH + 2 * k.extraH + 6 + noteHeight(k);

    // Nur bei extrem vielen Artikeln (mehr als bei kleinster Schrift in eine Zeile passen) wird in Blöcke geteilt
    const kMin = metrics(S_MIN, 1, true);
    const maxCols = Math.max(1, Math.floor((U - kMin.kundeMin - kMin.wDate - kMin.wLs - kMin.sumW) / kMin.awMin));
    const blocks = [];
    for (let i = 0; i < agg.articles.length; i += maxCols) blocks.push(agg.articles.slice(i, i + maxCols));

    let scale = S_MIN;
    if (blocks.length === 1) {
      for (let t = 1; t >= S_MIN - 1e-9; t -= 0.01) {
        const k = metrics(t, blocks[0].length, true);
        if (k.aw >= k.awMin && M + neededHeight(k, agg.customers.length) <= BOTTOM) { scale = t; break; }
      }
    } else {
      for (let t = 0.8; t >= S_MIN - 1e-9; t -= 0.01) { if (metrics(t, blocks[0].length, true).aw >= metrics(t, 1, true).awMin) { scale = t; break; } }
    }

    // ── Kopf (Seite 1) ──
    const k0 = metrics(scale, blocks[0].length, blocks.length === 1);
    txt('Bestellauswertung', M, y, U, { font: 'Helvetica-Bold', size: k0.fTitle });
    y += k0.titleAdv;
    if (k0.showSub) txt('Welche Ware wurde von wem wie oft bestellt – Summe über die ausgewählten Lieferscheine (nur Ware mit Netto GG)', M, y, U, { size: k0.fSub, color: C.gray });
    y += k0.subAdv;

    const metaCells = [
      ['BESTELLDATUM', datum, 150], ['LIEFERSCHEINE', String(agg.used.length), 85], [agg.multiAddress ? 'KUNDEN / ADRESSEN' : 'KUNDEN', agg.multiAddress ? `${agg.customerCount} / ${agg.customers.length}` : String(agg.customers.length), 90],
      ['ARTIKEL', String(agg.articles.length), 60], ['LAGER', agg.lager.join(', ') || '–', 130], ['STÜCK', fmtNum(agg.totStk), 70],
      ['NETTO GG', `${fmtNum(agg.totKg)} kg`, U - (150 + 85 + 90 + 60 + 130 + 70)],
    ];
    rect(M, y, U, k0.metaH, C.zebra);
    doc.save().rect(M, y, U, k0.metaH).lineWidth(0.6).stroke(C.line).restore();
    let mx = M;
    metaCells.forEach(([kk, v, w], i) => {
      if (i) doc.save().moveTo(mx, y).lineTo(mx, y + k0.metaH).lineWidth(0.4).stroke(C.line).restore();
      txt(kk, mx + 8, y + k0.metaH * 0.15, w - 12, { size: k0.fMetaK, color: C.gray });
      txt(v, mx + 8, y + k0.metaH * 0.15 + k0.fMetaK + 3, w - 12, { font: 'Helvetica-Bold', size: k0.fMetaV });
      mx += w;
    });
    y += k0.metaH + k0.gapMeta;

    // ── Kreuztabelle ──
    blocks.forEach((blockArts, bi) => {
      const isLast = bi === blocks.length - 1;
      const offset = bi * maxCols;
      const nA = blockArts.length;
      const k = metrics(scale, nA, isLast);
      const { aw, wKunde, wDate: W_DATE, wLs: W_LS, wStk: W_STK, wKg: W_KG, sumW, rowH: ROW_H } = k;
      const xDate = M + wKunde, xLs = xDate + W_DATE, xArt = xLs + W_LS, xSum = xArt + nA * aw;

      if (bi > 0) {
        doc.addPage(); y = M;
        txt(`Bestellauswertung – Fortsetzung (Artikel ${offset + 1}–${offset + nA} von ${agg.articles.length})`, M, y, U, { font: 'Helvetica-Bold', size: 14 });
        y += 26;
      }

      let headTop = 0;
      // Rahmen + Summen-Trenner für den Tabellenabschnitt der aktuellen Seite (von der Kopfzeile bis bottomY)
      const frame = (bottomY) => {
        doc.save().rect(M, headTop, U, bottomY - headTop).lineWidth(0.6).stroke(C.line).restore();
        if (isLast) doc.save().moveTo(xSum, headTop).lineTo(xSum, bottomY).lineWidth(0.8).stroke(C.line).restore();
      };
      const header = () => {
        // Band
        rect(xArt, y, nA * aw, k.bandH, C.band);
        // Bandtext je nach verfügbarer Breite (bei wenigen Artikeln ist das Band schmal)
        const teil = blocks.length > 1 ? `  (Teil ${bi + 1} von ${blocks.length})` : '';
        const label = [`GASFÜLLUNGEN MIT NETTO GG  –  bestellte Stück${teil}`, `GASFÜLLUNGEN – bestellte Stück${teil}`, `BESTELLTE STÜCK${teil}`, 'STÜCK']
          .find(t => (doc.font('Helvetica').fontSize(k.fBand), doc.widthOfString(t)) <= nA * aw - 8) || 'STÜCK';
        txt(label, xArt, y + mid(k.bandH, k.fBand), nA * aw, { size: k.fBand, color: '#FFFFFF', align: 'center' });
        if (isLast) {
          rect(xSum, y, sumW, k.bandH, C.band2);
          txt(blocks.length > 1 ? 'SUMMEN (ALLE ARTIKEL)' : 'SUMMEN', xSum, y + mid(k.bandH, k.fBand), sumW, { size: k.fBand, color: '#FFFFFF', align: 'center' });
        }
        y += k.bandH;
        headTop = y;
        // Kopfzeile
        const hh = k.headH;
        rect(M, y, U, hh, C.slate);
        txt('Kunde', M + 6, y + mid(hh, k.fHlab), wKunde - 10, { font: 'Helvetica-Bold', size: k.fHlab, color: '#FFFFFF' });
        txt('Bestell-\ndatum', xDate, y + (hh - 2.3 * k.fHlab * 0.9) / 2, W_DATE, { font: 'Helvetica-Bold', size: k.fHlab * 0.9, color: '#FFFFFF', align: 'center', height: 2.6 * k.fHlab * 0.9 });
        txt('LS', xLs, y + mid(hh, k.fHlab), W_LS, { font: 'Helvetica-Bold', size: k.fHlab, color: '#FFFFFF', align: 'center' });
        const ny = y + 3 + k.fHn + 2;
        blockArts.forEach((a, i) => {
          const x = xArt + i * aw;
          txt(a.nr, x, y + 3, aw, { size: k.fHn, color: C.light, align: 'center' });
          txt(a.name, x + 1.5, ny, aw - 3, { font: 'Helvetica-Bold', size: k.fHname, color: '#FFFFFF', align: 'center', height: hh - (ny - y) - 2 });
        });
        if (isLast) {
          txt('Stück', xSum, y + mid(hh, k.fHlab), W_STK, { font: 'Helvetica-Bold', size: k.fHlab, color: '#FFFFFF', align: 'center' });
          txt('Netto GG\nin kg', xSum + W_STK, y + (hh - 2.3 * k.fHlab) / 2, W_KG, { font: 'Helvetica-Bold', size: k.fHlab, color: '#FFFFFF', align: 'center', height: 2.6 * k.fHlab });
        }
        y += hh;
      };

      header();
      const reserve = isLast ? k.totH + 2 * k.extraH + 6 : 0;     // Platz für Summenzeilen auf der letzten Seite
      agg.customers.forEach((c, ci) => {
        if (y + ROW_H > BOTTOM - reserve) { frame(y); doc.addPage(); y = M; header(); }
        if (ci % 2 === 1) rect(M, y, U, ROW_H, C.zebra);
        if (isLast) rect(xSum, y, sumW, ROW_H, C.sumLight);
        const d1 = fmtDate(c.first), d2 = fmtDate(c.last);
        const sub = [c.nr ? `Kd.-Nr. ${c.nr}` : '', c.adresse || c.ort].filter(Boolean).join('  ·  ');
        if (k.compact) {
          // enge Zeile: Name fett, Kundennr./Ort grau dahinter (wenn Platz)
          txt(c.name, M + 5, y + mid(ROW_H, k.fName), wKunde - 8, { font: 'Helvetica-Bold', size: k.fName });
          doc.font('Helvetica-Bold').fontSize(k.fName);
          const nw = doc.widthOfString(c.name), rest = wKunde - 8 - nw - 4;
          if (sub && rest > 28) txt(sub, M + 5 + nw + 4, y + mid(ROW_H, k.fSubr), rest, { size: k.fSubr, color: C.gray });
          const dTxt = d1 === d2 ? d1 : `${d1.slice(0, 6)}–${d2.slice(0, 6)}${d2.slice(8)}`;
          txt(dTxt, xDate, y + mid(ROW_H, k.fDate), W_DATE, { size: k.fDate, align: 'center' });
        } else {
          txt(c.name, M + 7, y + ROW_H * 0.18, wKunde - 12, { font: 'Helvetica-Bold', size: k.fName });
          txt(sub, M + 7, y + ROW_H * 0.6, wKunde - 12, { size: k.fSubr, color: C.gray });
          // Bestelldatum = Erstelldatum der Lieferscheine; bei mehreren Tagen "bis …"
          if (d1 === d2) txt(d1, xDate, y + mid(ROW_H, k.fDate), W_DATE, { size: k.fDate, align: 'center' });
          else { txt(d1, xDate, y + ROW_H * 0.18, W_DATE, { size: k.fDate, align: 'center' }); txt(`bis ${d2}`, xDate, y + ROW_H * 0.6, W_DATE, { size: k.fSubr, color: C.gray, align: 'center' }); }
        }
        txt(String(c.ls), xLs, y + mid(ROW_H, k.fDate), W_LS, { size: k.fDate, color: C.gray, align: 'center' });
        blockArts.forEach((a, i) => {
          const q = c.qty[a.key];
          const x = xArt + i * aw;
          if (q) txt(fmtNum(q), x, y + mid(ROW_H, k.fNum), aw, { font: 'Helvetica-Bold', size: k.fNum, align: 'center' });
          else txt('·', x, y + mid(ROW_H, k.fNum), aw, { size: k.fNum, color: C.line, align: 'center' });
        });
        if (isLast) {
          txt(fmtNum(c.stk), xSum, y + mid(ROW_H, k.fNum), W_STK, { font: 'Helvetica-Bold', size: k.fNum, align: 'center' });
          txt(fmtNum(c.kg), xSum + W_STK, y + mid(ROW_H, k.fNum), W_KG, { font: 'Helvetica-Bold', size: k.fNum, color: C.orange, align: 'center' });
        }
        y += ROW_H;
        hline(M, M + U, y, C.line, 0.4);
      });

      // Summenzeile + Zusatzzeilen
      rect(M, y, U, k.totH, C.sum);
      hline(M, M + U, y, C.orange, 1.2);
      txt('Gesamt', M + 6, y + mid(k.totH, k.fTot), wKunde - 12, { font: 'Helvetica-Bold', size: k.fTot * 0.92 });
      txt(String(agg.used.length), xLs, y + mid(k.totH, k.fDate), W_LS, { font: 'Helvetica-Bold', size: k.fDate, align: 'center' });
      blockArts.forEach((a, i) => txt(fmtNum(agg.totQty[offset + i]), xArt + i * aw, y + mid(k.totH, k.fTot), aw, { font: 'Helvetica-Bold', size: k.fTot, align: 'center' }));
      if (isLast) {
        txt(fmtNum(agg.totStk), xSum, y + mid(k.totH, k.fTot), W_STK, { font: 'Helvetica-Bold', size: k.fTot, align: 'center' });
        txt(fmtNum(agg.totKg), xSum + W_STK, y + mid(k.totH, k.fTot), W_KG, { font: 'Helvetica-Bold', size: k.fTot, color: C.orange, align: 'center' });
      }
      y += k.totH;
      const tableBottom = y;
      txt('Netto GG in kg', M + 6, y + mid(k.extraH, k.fExtra), wKunde - 12, { size: k.fExtra, color: C.gray });
      blockArts.forEach((a, i) => txt(fmtNum(agg.totQty[offset + i] * a.kg), xArt + i * aw, y + mid(k.extraH, k.fExtra), aw, { size: k.fExtra, color: C.gray, align: 'center' }));
      y += k.extraH;
      txt(agg.multiAddress ? 'bestellt von … Lieferadressen' : 'bestellt von … Kunden', M + 6, y + mid(k.extraH, k.fExtra), wKunde - 12, { size: k.fExtra, color: C.gray });
      blockArts.forEach((a, i) => txt(String(agg.totCust[offset + i]), xArt + i * aw, y + mid(k.extraH, k.fExtra), aw, { size: k.fExtra, color: C.gray, align: 'center' }));
      y += k.extraH;
      // Rahmen + Spaltentrenner
      frame(tableBottom);

      if (isLast) {
        y += 6;
        if (y + noteHeight(k) > BOTTOM) { doc.addPage(); y = M; }
        doc.font('Helvetica').fontSize(k.fNote).fillColor(C.gray).text(noteText, M, y, { width: U, lineGap: 1.5 * k.s });
      }
    });

    // ── Anhang (optional) ──
    if (anhang) {
      doc.addPage(); y = M;
      txt('Anhang', M, y, U, { font: 'Helvetica-Bold', size: 20 });
      y += 32;
      txt('Artikelverzeichnis', M, y, U, { font: 'Helvetica-Bold', size: 12 });
      y += 18;
      const aCols = [['Art.-Nr.', 80, 'left'], ['Bezeichnung', 230, 'left'], ['kg/Stück', 70, 'center'], ['Stück', 70, 'center'], ['Netto GG kg', 90, 'center'], [agg.multiAddress ? 'Adressen' : 'Kunden', 70, 'center']];
      const aTotal = aCols.reduce((s, c) => s + c[1], 0);
      rect(M, y, aTotal, 20, C.slate);
      let ax = M;
      aCols.forEach(([h, w, al]) => { txt(h, ax + 6, y + 6, w - 12, { font: 'Helvetica-Bold', size: 8.5, color: '#FFFFFF', align: al }); ax += w; });
      y += 20;
      agg.articles.forEach((a, i) => {
        if (y + 18 > BOTTOM) { doc.addPage(); y = M; }
        const vals = [a.nr, a.name, fmtNum(a.kg), fmtNum(agg.totQty[i]), fmtNum(agg.totQty[i] * a.kg), String(agg.totCust[i])];
        let x = M;
        aCols.forEach(([, w, al], k) => { txt(vals[k], x + 6, y + 5, w - 12, { font: k === 0 ? 'Helvetica-Bold' : 'Helvetica', size: 9, align: al }); x += w; });
        y += 18; hline(M, M + aTotal, y, C.line, 0.4);
      });

      y += 22;
      if (y + 60 > BOTTOM) { doc.addPage(); y = M; }
      txt('Einbezogene Lieferscheine', M, y, U, { font: 'Helvetica-Bold', size: 12 });
      y += 18;
      const gW = [62, 70, 220];        // LS-Nr., Bestelldatum, Kunde – zwei Gruppen nebeneinander
      const gTotal = gW.reduce((s, v) => s + v, 0), gap = 30;
      const LH = 16;
      let idx = 0;
      while (idx < agg.used.length) {
        const rowsPerCol = Math.max(1, Math.floor((BOTTOM - y - 20) / LH));
        const pageItems = agg.used.slice(idx, idx + rowsPerCol * 2);
        [0, 1].forEach(g => {
          const part = pageItems.slice(g * rowsPerCol, (g + 1) * rowsPerCol);
          if (!part.length) return;
          const gx = M + g * (gTotal + gap);
          rect(gx, y, gTotal, 18, C.slate);
          txt('LS-Nr.', gx + 6, y + 5, gW[0], { font: 'Helvetica-Bold', size: 8.5, color: '#FFFFFF' });
          txt('Bestelldatum', gx + gW[0] + 6, y + 5, gW[1], { font: 'Helvetica-Bold', size: 8.5, color: '#FFFFFF' });
          txt('Kunde', gx + gW[0] + gW[1] + 6, y + 5, gW[2] - 8, { font: 'Helvetica-Bold', size: 8.5, color: '#FFFFFF' });
          part.forEach((u, i) => {
            const yy = y + 18 + i * LH;
            txt(u.nr, gx + 6, yy + 4, gW[0] - 6, { font: 'Helvetica-Bold', size: 8.5 });
            txt(fmtDate(u.ts), gx + gW[0] + 6, yy + 4, gW[1] - 6, { size: 8.5 });
            txt(u.kunde, gx + gW[0] + gW[1] + 6, yy + 4, gW[2] - 10, { size: 8.5 });
            hline(gx, gx + gTotal, yy + LH, C.line, 0.4);
          });
        });
        idx += pageItems.length;
        if (idx < agg.used.length) { doc.addPage(); y = M; }
      }
    }

    // ── Fußzeile mit "Seite x von y" auf allen Seiten ──
    const range = doc.bufferedPageRange();
    const stamp = `erstellt am ${dateTimeFmt.format(now)}${ersteller ? ` von ${ersteller}` : ''}`;
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      doc.page.margins.bottom = 0;      // sonst würde die Fußzeile eine neue Seite anlegen
      const fy = doc.page.height - 26;
      hline(M, M + U, fy - 8, C.line, 0.5);
      txt(`Orderdesk  ·  Bestellauswertung  ·  ${stamp}`, M, fy, U - 100, { size: 7.5, color: C.gray });
      txt(`Seite ${i + 1} von ${range.count}`, M + U - 100, fy, 100, { size: 7.5, color: C.gray, align: 'right' });
    }
    doc.end();
  });
}

module.exports = { aggregate, renderPdf, isNettoGG };
