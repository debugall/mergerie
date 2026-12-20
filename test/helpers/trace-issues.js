'use strict';
/* LE TRACEUR DES ISSUES DE NŒUDS — préchargé (`NODE_OPTIONS=--require`) par `scripts/test.js` dans chaque
   processus de la suite, serveurs enfants compris. Il enveloppe `stock.ecrirePassage` dès que le module est
   chargé (avant que quiconque l'ait lu) et note, pour chaque issue RÉELLEMENT prise par un passage, le type du
   nœud, l'issue et ses paramètres, une ligne JSON dans `MERGERIE_TRACE_ISSUES`. Ce qui n'est pas une issue
   jouée ne compte pas : les issues techniques (`_rejoue`…), et un nœud « passé » à la main ou sauté
   (`statut: 'saute'`), qui prend sa première issue sans l'avoir méritée. `scripts/couverture-issues.js` lit
   le fichier et dit quelles combinaisons du catalogue la suite n'a jamais empruntées. */
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const FICHIER = process.env.MERGERIE_TRACE_ISSUES;
const STOCK = path.resolve(__dirname, '..', '..', 'src', 'jobs', 'pipeline', 'stock.js');

if (FICHIER) {
  const charger = Module._load;
  Module._load = function chargerEtTracer(...args) {
    const m = charger.apply(this, args);
    const entree = require.cache[STOCK];
    if (entree && entree.exports === m && m && typeof m.ecrirePassage === 'function' && !m.__traceIssues) {
      const ecrire = m.ecrirePassage;
      m.ecrirePassage = function ecrirePassageTrace(id, patch) {
        const r = ecrire.apply(this, arguments);
        try {
          if (patch && patch.issue && !String(patch.issue).startsWith('_') && patch.statut !== 'saute') {
            const p = m.passage(id);
            const run = m.lireRun(p.run_id);
            const n = ((run.definition || {}).noeuds || []).find((x) => x.cle === p.cle) || {};
            fs.appendFileSync(FICHIER, `${JSON.stringify({ type: n.type, issue: patch.issue, params: n.params || {} })}\n`);
          }
        } catch { /* le traceur ne fait jamais échouer un test */ }
        return r;
      };
      m.__traceIssues = true;
    }
    return m;
  };
}
