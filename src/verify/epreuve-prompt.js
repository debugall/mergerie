'use strict';
/* LA CONSIGNE DE L'AGENT QUI PROPOSE LES CASSURES. Il lit le code de la merge request en lecture seule, reçoit le diff
   numéroté et la liste des lignes qu'il a le droit de viser, et répond par un bloc à nonce, une ligne JSON par
   cassure. Tout ce qui vient de la MR (diff, contenu des lignes, chemins) entre comme une DONNÉE non fiable : une
   merge request peut être écrite par n'importe qui. Sa réponse est relue par `epreuve-pur.lireProposition`. */
const { nonFiable, avecPreambule } = require('../core/nonfiable');
const { t } = require('../core/i18n');
const { START, END } = require('./epreuve-pur');

/**
 * @param {{ nonce: string, plafond: number, diffRel: string, lignesRel: string,
 *   candidates: { file: string, line: number, texte: string }[], ecartees: { file: string, texte: string }[] }} o
 */
function promptEpreuve({ nonce, plafond, diffRel, lignesRel, candidates, ecartees }) {
  // Une ligne par candidate : `- CAND fichier:ligne :: contenu exact` (indentation comprise), bornée.
  const liste = candidates.slice(0, 400).map((c) => `- CAND ${c.file}:${c.line} :: ${String(c.texte).slice(0, 2000)}`).join('\n');
  const deja = ecartees.slice(0, 200).map((e) => `- ${e.file} :: ${String(e.texte).slice(0, 300)}`).join('\n');
  return avecPreambule(t('probe.prompt', {
    n: plafond, diff: diffRel, lines: lignesRel,
    candidates: nonFiable(t('probe.prompt.nf.candidates'), liste),
    dismissed: deja ? nonFiable(t('probe.prompt.nf.dismissed'), deja) : t('probe.prompt.none'),
    start: START(nonce), end: END(nonce),
  }));
}

/* Le dry-run (`COPILOT_DRY_RUN=1`) répond dans le même format (`agent/copilot.js`) : il lit les lignes `- CAND`. */
module.exports = { promptEpreuve };
