'use strict';
/* The review's verdict: a Markdown report ended by a VERDICT block at the pass's nonce,
   `{ "note": 8.4, "constats": [{ "gravite": "bloquant|majeur|mineur", "fichier", "ligne", "texte" }] }`.
   Fallback when the block is missing, broken or its note out of bounds: the note is looked for in the text of
   the report, in its only accepted form (« Note globale : X/10 » / « Overall score: X/10 » at the start of a
   line, or that heading followed by « X/10 »), the last one; findings stay empty. No note at all: null. */
const { extract } = require('./blocs');
const { t } = require('./textes');

const instruction = (n) => `\n\n---\n${t('prompt.verdict', { nonce: n })}`;

const GRAVITIES = ['bloquant', 'majeur', 'mineur'];

/* The strict reading of a note in a report (kept from the tested original: a sentence such as « score 10/10 »
   slipped into a description must not be enough). */
function noteFromText(md) {
  const lines = String(md || '').split('\n');
  const LABEL = '(?:note\\s+globale|overall\\s+score)';
  const inLine = new RegExp(`^\\s*[*_]*\\s*${LABEL}\\s*[*_]*\\s*:\\s*[*_]*\\s*(\\d+(?:[.,]\\d+)?)\\s*\\/\\s*10\\s*[*_]*\\s*\\.?\\s*$`, 'i');
  const heading = new RegExp(`^\\s*#{1,6}\\s*${LABEL}\\s*:?\\s*$`, 'i');
  const value = /^\s*[*_]*\s*(\d+(?:[.,]\d+)?)\s*\/\s*10\b/;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    let m = lines[i].match(inLine);
    if (!m && heading.test(lines[i])) {
      const next = lines.slice(i + 1).find((l) => l.trim());
      m = next ? next.match(value) : null;
    }
    if (m) {
      const v = parseFloat(m[1].replace(',', '.'));
      if (v >= 0 && v <= 10) return v;
    }
  }
  return null;
}

function normalizeFinding(c) {
  const gravite = GRAVITIES.includes(String(c && c.gravite).toLowerCase()) ? String(c.gravite).toLowerCase() : 'mineur';
  return { gravite, fichier: String((c && c.fichier) || ''), ligne: Number.isInteger(c && c.ligne) ? c.ligne : null, texte: String((c && c.texte) || '') };
}

/* → { report, note, findings, fromText } or null when no note can be read at all. */
function parse(text, n) {
  const { block, rest } = extract(text, 'VERDICT', n);
  if (block != null) {
    try {
      const v = JSON.parse(block);
      const note = typeof v.note === 'number' ? v.note : Number(v.note);
      if (Number.isFinite(note) && note >= 0 && note <= 10) {
        return { report: rest, note, findings: (Array.isArray(v.constats) ? v.constats : []).map(normalizeFinding), fromText: false };
      }
    } catch { /* fallback below */ }
  }
  const note = noteFromText(rest);
  if (note == null) return null;
  return { report: rest, note, findings: [], fromText: true };
}

const counts = (findings) => ({
  bloquants: findings.filter((f) => f.gravite === 'bloquant').length,
  majeurs: findings.filter((f) => f.gravite === 'majeur').length,
  mineurs: findings.filter((f) => f.gravite === 'mineur').length,
});

module.exports = { instruction, parse, noteFromText, counts };
