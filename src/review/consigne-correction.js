'use strict';
/* LES CONSTATS À CORRIGER, en liste, dans la consigne de « Faire corriger par l'IA » et de chaque passe de Converger.
 *
 * La consigne portait le seul TEXTE du rapport de revue. Un constat n'existe pourtant sûrement que dans la liste tirée
 * du bloc de la revue (`finding`) : un rapport dont la prose est maigre ou mal tournée donnait une correction à
 * l'aveugle, et l'agent refusait de deviner — mesuré par `evals/correction-constats`. Les constats ouverts de la
 * dernière version (nouveaux ou persistants), sans ceux qu'un humain a rejetés ; le titre vient de l'IA, il est
 * transmis comme une donnée non fiable. */
const db = require('../db');
const { t } = require('../core/i18n');
const { nonFiable } = require('../core/nonfiable');
const rejets = require('./rejets');

const MAX = 50;

/** Le bloc des constats ouverts de la dernière revue d'une MR, ou '' s'il n'y en a pas. */
function blocConstatsOuverts(mrId) {
  const v = (db.prepare('SELECT MAX(version) v FROM finding WHERE mr_id = ?').get(Number(mrId)) || {}).v;
  if (!v) return '';
  const ouverts = db.prepare(`SELECT fingerprint, file, line, severity, title FROM finding
    WHERE mr_id = ? AND version = ? AND status IN ('new', 'persistent')
    ORDER BY CASE severity WHEN 'blocker' THEN 0 WHEN 'major' THEN 1 WHEN 'minor' THEN 2 ELSE 3 END, file, line`).all(Number(mrId), v);
  const ecartes = new Set(rejets.ecartes(mrId, ouverts).map((e) => `${e.fingerprint}\u0000${e.file || ''}`));
  const lignes = ouverts.filter((f) => !ecartes.has(`${f.fingerprint}\u0000${f.file || ''}`)).slice(0, MAX)
    .map((f) => `- [${f.severity || '?'}] ${f.file || '?'}${f.line ? `:${f.line}` : ''} — ${String(f.title || '').replace(/\s+/g, ' ').trim()}`);
  if (!lignes.length) return '';
  return `${t('review.fix.constats-consigne')}\n\n${nonFiable(t('review.fix.constats-label'), lignes.join('\n'))}`;
}

module.exports = { blocConstatsOuverts };
