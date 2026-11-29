'use strict';
/* Les options d’un merge, et le souvenir des dernières utilisées par dépôt.
   Extrait de server.js (réorganisation de src/ par couches) : les corps sont ceux du serveur, au mot près. */
const db = require('../../db');

// Merge une MR (depuis l'onglet Rapports de review).
/* Options de merge : ce que demande l'appel, sinon ce qui avait été choisi à la
   création de la MR (colonnes `mr.squash` / `mr.remove_source_branch`). */
function mergeOptsFor(mr, body) {
  const pick = (v, fallback) => (v === undefined ? fallback : !!(v === true || v === 'true' || v === 1 || v === '1'));
  return {
    squash: pick(body && body.squash, !!(mr && mr.squash)),
    removeSourceBranch: pick(body && body.removeSourceBranch, !!(mr && mr.remove_source_branch)),
  };
}
// Descendu dans `session/mrs.js` avec l'ouverture des merge requests d'une session.
const { rememberMergeOpts } = require('../../session/mrs');

module.exports = {
  mergeOptsFor, rememberMergeOpts,
};
