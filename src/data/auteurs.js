'use strict';
/* « PAR <NOM> » — sans colonne `author`, et c'est le point.
 *
 * Le fichier d'un objet partagé a été commité par quelqu'un : git le sait, et le redemander ne
 * coûte rien puisque `datasync` garde le nom en cache. Tenir une colonne à côté, ce serait une
 * seconde vérité à aligner — et elle mentirait le jour où quelqu'un corrige le fichier à la main.
 *
 * `null` quand le partage n'est pas configuré : en mono-poste, « par moi » sur chaque carte
 * n'apprendrait rien à personne.
 *
 * Dans la couche des données : les routes le lisent (`app/lib/partage.js`), et la vue d'équipe d'un
 * chantier aussi (`notes/chantiers-equipe.js`). */
const { etat: etatLocal } = require('./localstate');
const store = require('./store');
const datasync = require('./datasync');

/** @returns {Map<number, string|null>} l'auteur de chaque ligne, par `id`. */
function auteurs(table, rows) {
  /* EN DÉMO, pas de dépôt de données : la session partagée « de Claire » porte son auteur dans
     l'état local, semé par `scripts/demo-seed.js` — le même tableau que celui que la synchro remplit. */
  if (process.env.MERGERIE_DEMO === '1' && rows.length) {
    const noms = etatLocal.carte('author', 'name');
    return new Map(rows.map((r) => { const c = store.cheminSur(table, r); return [r.id, (c && noms.get(c)) || null]; }));
  }
  if (!datasync.estConfigure() || !rows.length) return new Map();
  const chemins = new Map();
  for (const r of rows) {
    const c = store.cheminSur(table, r);
    if (c) chemins.set(r.id, c);
  }
  /* Une page ou une todo partagée se corrige à plusieurs : son auteur est celui qui l'a PARTAGÉE
     (le premier à avoir écrit son fichier), pas le dernier à l'avoir touchée. Sinon une
     correction de Claire faisait d'elle l'autrice de ma page — et m'interdisait de la retirer. */
  /* UNE SESSION AUSSI, et là c'est une question de droits : son auteur est le seul à la piloter (`exigerPilote`),
     or un collègue réécrit légitimement son fichier — la ranger chez lui déplace `updated_at`. Avec « le dernier à
     avoir écrit », ce geste permis lui aurait donné la session. */
  const parFichier = datasync.auteursDe([...new Set(chemins.values())], { createur: ['note_page', 'todo', 'task'].includes(table) });
  return new Map([...chemins].map(([id, c]) => [id, parFichier.get(c) || null]));
}

module.exports = { auteurs };
