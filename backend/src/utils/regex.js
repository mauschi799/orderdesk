// Nutzereingaben für MongoDB-Textsuche absichern (verhindert Regex-Injection und ReDoS)
const escapeRegex = (s) => String(s ?? '').slice(0, 100).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
module.exports = { escapeRegex };
