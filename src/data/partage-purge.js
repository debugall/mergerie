'use strict';
/* PURGER UN ÉLÉMENT DU DÉPÔT PARTAGÉ, PAR SON AUTEUR (secu_action_plan.md, P5).
 *
 * Supprimer une ligne retire déjà son fichier du dépôt ; la purge y ajoute une PIERRE TOMBALE, pour qu'aucun poste
 * qui a encore la ligne ne la réécrive. Seul l'auteur (le premier à avoir écrit le fichier, selon git) peut le
 * faire d'ici : Mergerie n'a pas de notion d'administrateur, la purge d'une catégorie ou de l'élément d'un autre
 * passe par `scripts/retention-partagee.js`. Les fichiers restent dans l'historique git (`scripts/purge-historique.js`).
 */
const store = require('./store');
const fs = require('node:fs');
const path = require('node:path');
const { SHARED_DIR } = require('../core/paths');
const filtre = require('./partage-filtre');
const datasync = require('./datasync');
const identite = require('../core/identite');

/**
 * @param {string} chemin le chemin canonique du fichier dans le dépôt (`notes/x.md`)
 * @returns {Promise<{ chemin: string, tombe: string }>}
 */
/** Les binaires d'un élément rangés dans le dossier de son nom (`notes/x.md` → `notes/x/*.png`) — jamais un `.md` ou
 *  un `.json`, qui seraient un autre élément (une sous-page). */
function binairesSous(canon) {
  const dossier = canon.replace(/\.(md|json)$/, '');
  if (dossier === canon) return [];
  let noms = [];
  try { noms = fs.readdirSync(path.join(SHARED_DIR, dossier), { withFileTypes: true }); } catch { return []; }
  return noms.filter((n) => n.isFile() && !/\.(md|json)$/.test(n.name)).map((n) => `${dossier}/${n.name}`);
}

async function purger(chemin) {
  const c = String(chemin || '').trim();
  const table = store.tablePour(c);
  if (!table || !store.existe(c)) throw Object.assign(new Error('purge : élément introuvable dans le dépôt partagé'), { status: 404 });
  await datasync.majAuteurs(null);   // l'auteur selon git, relu en entier : le geste est rare
  const auteur = datasync.auteursDe([c], { createur: true }).get(c);
  const moi = identite.identite();
  if (!moi.ok || !auteur || auteur !== moi.name) {
    throw Object.assign(new Error('purge : seul l’auteur de cet élément peut le purger d’ici — sinon, l’outil d’administration'), { status: 403, code: 'PURGE_AUTEUR' });
  }
  const tombe = filtre.cheminTombe(c);
  store.ecrireFichier(tombe, `${JSON.stringify({ chemin: c, le: new Date().toISOString(), raison: 'purge', par: moi.name }, null, 2)}\n`);
  for (const f of [c, store.jumeau(c)]) if (f !== c || store.existe(f)) store.supprimerFichier(f);
  // Ses binaires aussi (revue) : les captures d'une page de notes vivent dans `notes/<slug>/<uid>.png`.
  for (const b of binairesSous(c)) store.supprimerFichier(b);
  // La pierre tombale s'applique ici comme elle s'appliquera chez les autres : la ligne part.
  store.hydraterFichiers([tombe]);
  datasync.marquerSale(`purge ${c}`);
  return { chemin: c, tombe };
}

module.exports = { purger, binairesSous };
