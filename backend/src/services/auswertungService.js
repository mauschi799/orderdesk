// Bestellauswertung: Kreuztabelle Kunde × Ware (nur Positionen mit Netto GG) als PDF (A4 quer)
const PDFDocument = require('pdfkit');

// ── Formatierung ─────────────────────────────────────────────────────────────
const TZ = 'Europe/Berlin';
const dateFmt = new Intl.DateTimeFormat('de-DE', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric' });
const dateTimeFmt = new Intl.DateTimeFormat('de-DE', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const numFmt = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 2 });
const fmtDate = (ts) => dateFmt.format(new Date(ts));
const fmtNum = (n) => numFmt.format(Math.round(n * 100) / 100);

const MAX_ARTICLES_PER_BLOCK = 7;   // mehr Artikel → weitere Blöcke auf Folgeseiten (Querformat bleibt)

// Netto GG: nur Artikelgruppe 101–109 (Gasfüllungen) mit hinterlegtem Gewicht – wie die Netto-GG-Anzeige im Orderdesk
const isNettoGG = (p) => {
  const g = parseInt(p.artikelGruppeNr, 10);
  return g >= 101 && g <= 109 && p.gewicht > 0;
};

/**
 * Aggregiert die gewählten Lieferscheine.
 *  - nur Positionen mit Netto GG zählen; Positionen ohne Netto GG werden gezählt, aber nicht ausgewertet
 *  - negative Mengen (Rückgaben, Gutschriften) bleiben außen vor
 *  - Zeilen = Kunden (Kundennummer, sonst Name), sortiert nach dem frühesten Erstelldatum (= Bestelldatum) der Lieferscheine
 */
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

      const ckey = String(d.kunde?.kundennummer || d.kunde?.name || '?').trim();
      let c = kunden.get(ckey);
      if (!c) {
        c = { key: ckey, nr: d.kunde?.kundennummer || '', name: d.kunde?.name || '(ohne Name)', ort: d.kunde?.adresse?.ort || '',
              ids: new Set(), first: ts, last: ts, qty: {} };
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

    // ── Kopf (Seite 1) ──
    txt('Bestellauswertung', M, y, U, { font: 'Helvetica-Bold', size: 20 });
    y += 26;
    txt('Welche Ware wurde von wem wie oft bestellt – Summe über die ausgewählten Lieferscheine (nur Ware mit Netto GG)', M, y, U, { size: 9.5, color: C.gray });
    y += 20;

    const datum = agg.dateFrom === null ? '–' :
      (fmtDate(agg.dateFrom) === fmtDate(agg.dateTo) ? fmtDate(agg.dateFrom) : `${fmtDate(agg.dateFrom)} – ${fmtDate(agg.dateTo)}`);
    const metaCells = [
      ['BESTELLDATUM', datum, 150], ['LIEFERSCHEINE', String(agg.used.length), 85], ['KUNDEN', String(agg.customers.length), 65],
      ['ARTIKEL', String(agg.articles.length), 65], ['LAGER', agg.lager.join(', ') || '–', 140], ['STÜCK', fmtNum(agg.totStk), 70],
      ['NETTO GG', `${fmtNum(agg.totKg)} kg`, U - (150 + 85 + 65 + 65 + 140 + 70)],
    ];
    rect(M, y, U, 38, C.zebra);
    doc.save().rect(M, y, U, 38).lineWidth(0.6).stroke(C.line).restore();
    let mx = M;
    metaCells.forEach(([k, v, w], i) => {
      if (i) doc.save().moveTo(mx, y).lineTo(mx, y + 38).lineWidth(0.4).stroke(C.line).restore();
      txt(k, mx + 8, y + 6, w - 12, { size: 7, color: C.gray });
      txt(v, mx + 8, y + 18, w - 12, { font: 'Helvetica-Bold', size: 10 });
      mx += w;
    });
    y += 38 + 16;

    // ── Kreuztabelle in Blöcken à max. 7 Artikel ──
    const blocks = [];
    for (let i = 0; i < agg.articles.length; i += MAX_ARTICLES_PER_BLOCK) blocks.push(agg.articles.slice(i, i + MAX_ARTICLES_PER_BLOCK));

    const W_DATE = 66, W_LS = 26, W_STK = 56, W_KG = 66, ROW_H = 28;

    blocks.forEach((blockArts, bi) => {
      const isLast = bi === blocks.length - 1;
      const offset = bi * MAX_ARTICLES_PER_BLOCK;
      const nA = blockArts.length;
      const sumW = isLast ? W_STK + W_KG : 0;
      const aw = Math.min(88, Math.floor((U - 130 - W_DATE - W_LS - sumW) / nA));
      const wKunde = U - W_DATE - W_LS - nA * aw - sumW;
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
        rect(xArt, y, nA * aw, 18, C.band);
        // Bandtext je nach verfügbarer Breite (bei wenigen Artikeln ist das Band schmal)
        const teil = blocks.length > 1 ? `  (Teil ${bi + 1} von ${blocks.length})` : '';
        const label = [`GASFÜLLUNGEN MIT NETTO GG  –  bestellte Stück${teil}`, `GASFÜLLUNGEN – bestellte Stück${teil}`, `BESTELLTE STÜCK${teil}`, 'STÜCK']
          .find(t => (doc.font('Helvetica').fontSize(7.5), doc.widthOfString(t)) <= nA * aw - 8) || 'STÜCK';
        txt(label, xArt, y + 5.5, nA * aw, { size: 7.5, color: '#FFFFFF', align: 'center' });
        if (isLast) {
          rect(xSum, y, sumW, 18, C.band2);
          txt(blocks.length > 1 ? 'SUMMEN (ALLE ARTIKEL)' : 'SUMMEN', xSum, y + 5.5, sumW, { size: 7.5, color: '#FFFFFF', align: 'center' });
        }
        y += 18;
        headTop = y;
        // Kopfzeile
        const hh = 38;
        rect(M, y, U, hh, C.slate);
        txt('Kunde', M + 7, y + 14, wKunde - 10, { font: 'Helvetica-Bold', size: 9, color: '#FFFFFF' });
        txt('Bestell-\ndatum', xDate, y + 8, W_DATE, { font: 'Helvetica-Bold', size: 8, color: '#FFFFFF', align: 'center', height: 26 });
        txt('LS', xLs, y + 14, W_LS, { font: 'Helvetica-Bold', size: 8.5, color: '#FFFFFF', align: 'center' });
        blockArts.forEach((a, i) => {
          const x = xArt + i * aw;
          txt(a.nr, x, y + 4, aw, { size: 7, color: C.light, align: 'center' });
          txt(a.name, x + 2, y + 13, aw - 4, { font: 'Helvetica-Bold', size: 8, color: '#FFFFFF', align: 'center', height: 21 });
        });
        if (isLast) {
          txt('Stück', xSum, y + 14, W_STK, { font: 'Helvetica-Bold', size: 8.5, color: '#FFFFFF', align: 'center' });
          txt('Netto GG\nin kg', xSum + W_STK, y + 8, W_KG, { font: 'Helvetica-Bold', size: 8.5, color: '#FFFFFF', align: 'center', height: 26 });
        }
        y += hh;
      };

      header();
      agg.customers.forEach((c, ci) => {
        if (y + ROW_H > BOTTOM - (isLast ? 56 : 0)) { frame(y); doc.addPage(); y = M; header(); }
        if (ci % 2 === 1) rect(M, y, U, ROW_H, C.zebra);
        if (isLast) rect(xSum, y, sumW, ROW_H, C.sumLight);
        txt(c.name, M + 7, y + 5, wKunde - 12, { font: 'Helvetica-Bold', size: 9.5 });
        txt(`${c.nr ? `Kd.-Nr. ${c.nr}` : ''}${c.nr && c.ort ? '  ·  ' : ''}${c.ort}`, M + 7, y + 17, wKunde - 12, { size: 7, color: C.gray });
        // Bestelldatum = Erstelldatum der Lieferscheine; bei mehreren Tagen "bis …"
        const d1 = fmtDate(c.first), d2 = fmtDate(c.last);
        if (d1 === d2) txt(d1, xDate, y + 9, W_DATE, { size: 9, align: 'center' });
        else { txt(d1, xDate, y + 5, W_DATE, { size: 9, align: 'center' }); txt(`bis ${d2}`, xDate, y + 17, W_DATE, { size: 7, color: C.gray, align: 'center' }); }
        txt(String(c.ls), xLs, y + 9, W_LS, { size: 9, color: C.gray, align: 'center' });
        blockArts.forEach((a, i) => {
          const q = c.qty[a.key];
          const x = xArt + i * aw;
          if (q) txt(fmtNum(q), x, y + 8, aw, { font: 'Helvetica-Bold', size: 11.5, align: 'center' });
          else txt('·', x, y + 8, aw, { size: 11, color: C.line, align: 'center' });
        });
        if (isLast) {
          txt(fmtNum(c.stk), xSum, y + 8, W_STK, { font: 'Helvetica-Bold', size: 11.5, align: 'center' });
          txt(fmtNum(c.kg), xSum + W_STK, y + 8, W_KG, { font: 'Helvetica-Bold', size: 11.5, color: C.orange, align: 'center' });
        }
        y += ROW_H;
        hline(M, M + U, y, C.line, 0.4);
      });

      // Summenzeile + Zusatzzeilen
      const totH = 24;
      rect(M, y, U, totH, C.sum);
      hline(M, M + U, y, C.orange, 1.2);
      txt('Gesamt', M + 7, y + 7, wKunde - 12, { font: 'Helvetica-Bold', size: 10.5 });
      txt(String(agg.used.length), xLs, y + 8, W_LS, { font: 'Helvetica-Bold', size: 9, align: 'center' });
      blockArts.forEach((a, i) => txt(fmtNum(agg.totQty[offset + i]), xArt + i * aw, y + 6, aw, { font: 'Helvetica-Bold', size: 11.5, align: 'center' }));
      if (isLast) {
        txt(fmtNum(agg.totStk), xSum, y + 5.5, W_STK, { font: 'Helvetica-Bold', size: 12, align: 'center' });
        txt(fmtNum(agg.totKg), xSum + W_STK, y + 5.5, W_KG, { font: 'Helvetica-Bold', size: 12, color: C.orange, align: 'center' });
      }
      y += totH;
      const tableBottom = y;
      txt('Netto GG in kg', M + 7, y + 3, wKunde - 12, { size: 7, color: C.gray });
      blockArts.forEach((a, i) => txt(fmtNum(agg.totQty[offset + i] * a.kg), xArt + i * aw, y + 3, aw, { size: 8, color: C.gray, align: 'center' }));
      y += 14;
      txt('bestellt von … Kunden', M + 7, y + 1, wKunde - 12, { size: 7, color: C.gray });
      blockArts.forEach((a, i) => txt(String(agg.totCust[offset + i]), xArt + i * aw, y + 1, aw, { size: 8, color: C.gray, align: 'center' }));
      y += 14;
      // Rahmen + Spaltentrenner
      frame(tableBottom);

      if (isLast) {
        y += 6;
        const ex = agg.excluded;
        const note = 'Berücksichtigt sind nur Positionen mit Netto GG (Artikelgruppe 101–109, Gewicht hinterlegt). Zahlen = bestellte Stück laut Lieferscheinen · „·“ = nicht bestellt · ' +
          'LS = Anzahl der einbezogenen Lieferscheine · Bestelldatum = Erstelldatum des Lieferscheins · Netto GG = Füllgewicht × Stück. ' +
          `Nicht gezählt: ${ex.positions} Position${ex.positions === 1 ? '' : 'en'} ohne Netto GG (z. B. Zubehör, Pfand) in ${ex.lieferscheine} Lieferschein${ex.lieferscheine === 1 ? '' : 'en'}` +
          `${ex.negative ? `; ${ex.negative} negative Menge${ex.negative === 1 ? '' : 'n'} (Rückgaben) bleiben außen vor` : ''}.`;
        if (y + 34 > BOTTOM) { doc.addPage(); y = M; }
        doc.font('Helvetica').fontSize(7.5).fillColor(C.gray).text(note, M, y, { width: U, lineGap: 1.5 });
      }
    });

    // ── Anhang (optional) ──
    if (anhang) {
      doc.addPage(); y = M;
      txt('Anhang', M, y, U, { font: 'Helvetica-Bold', size: 20 });
      y += 32;
      txt('Artikelverzeichnis', M, y, U, { font: 'Helvetica-Bold', size: 12 });
      y += 18;
      const aCols = [['Art.-Nr.', 80, 'left'], ['Bezeichnung', 230, 'left'], ['kg/Stück', 70, 'center'], ['Stück', 70, 'center'], ['Netto GG kg', 90, 'center'], ['Kunden', 70, 'center']];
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

module.exports = { aggregate, renderPdf, isNettoGG, MAX_ARTICLES_PER_BLOCK };
