// PIN-Regeln: mindestens 6 Zeichen, keine bekannten/einfachen PINs (Demo-PINs, Folgen, Wiederholungen)
const COMMON = new Set([
  '1234', '2345', '3456', '4567', '0000', '1111', '2222', '3333', '4444', '5555', '6666', '7777', '8888', '9999', '4321', '1212', '2580', '1004', '2000',
  '123456', '654321', '000000', '111111', '112233', '121212', '123123', '12345678', '11111111', '123321', '159753', '696969', '999999', '102030', '101010',
]);

const isSequence = (s) => {
  const d = [...s].map(Number);
  if (d.some(Number.isNaN)) return false;
  const inc = d.every((v, i) => i === 0 || v === (d[i - 1] + 1) % 10);
  const dec = d.every((v, i) => i === 0 || v === (d[i - 1] + 9) % 10);
  return inc || dec;
};

// Gibt den Grund zurück, warum eine PIN zu schwach ist – oder null, wenn sie ausreicht
const weakReason = (pin) => {
  const p = String(pin ?? '');
  if (p.length < 6) return 'ist zu kurz (mindestens 6 Zeichen)';
  if (p.length > 32) return 'ist zu lang (höchstens 32 Zeichen)';
  if (COMMON.has(p)) return 'ist zu bekannt/einfach';
  if (/^(.)\1+$/.test(p)) return 'besteht nur aus gleichen Zeichen';
  if (/^(.{1,3})\1+$/.test(p)) return 'wiederholt nur ein einfaches Muster';
  if (isSequence(p)) return 'ist eine einfache Zahlenfolge';
  return null;
};

const isWeakPin = (pin) => weakReason(pin) !== null;
// Meldung für neue/geänderte PINs (null = in Ordnung)
const checkNewPin = (pin) => { const r = weakReason(pin); return r ? `Die PIN ${r}. Bitte mindestens 6 Ziffern, keine Folge (123456) und keine Wiederholung (111111).` : null; };

module.exports = { isWeakPin, checkNewPin, weakReason };
