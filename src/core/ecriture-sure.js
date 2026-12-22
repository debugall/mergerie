'use strict';
/* ÉCRIRE DANS UN DOSSIER QU'ON NE CONTRÔLE PAS, SANS SUIVRE DE LIEN.
 *
 * Le clone d'une session appartient au dépôt et à l'agent : l'un ou l'autre peut y avoir posé un lien symbolique —
 * `ai-dev-tools-internal` vers `~/.ssh`, ou le fichier attendu vers un fichier du poste —, et une écriture naïve
 * écraserait alors ce qu'il désigne. Ici : un dossier parent qui est un lien est refusé ; le dossier RÉEL doit rester
 * sous la racine ; l'entrée existante est retirée (le lien lui-même, jamais sa cible) ; le fichier est créé en
 * exclusif — un lien reposé entre-temps fait échouer l'écriture au lieu d'être suivi. Lève en cas de refus : à
 * l'appelant de dire ce que vaut l'échec (une pièce jointe manquante ne fait pas échouer une session).
 */
const fs = require('node:fs');
const path = require('node:path');

/**
 * Écrit `contenu` (ou copie `copieDe`) en `racine/rel` ; rend le chemin relatif écrit.
 * @param {string} racine
 * @param {string} rel
 * @param {{ contenu?: string, copieDe?: string }} [quoi]
 */
function ecrireSousRacine(racine, rel, { contenu = '', copieDe = '' } = {}) {
  const cible = path.join(racine, rel);
  const parent = path.dirname(cible);
  // Chaque niveau sous la racine, pas seulement le dernier : `a` lien vers ailleurs, `a/b` créé là-bas.
  const morceaux = path.relative(racine, parent).split(path.sep).filter(Boolean);
  if (morceaux.includes('..')) throw new Error('hors de la racine');
  let courant = racine;
  for (const m of morceaux) {
    courant = path.join(courant, m);
    let st = null;
    try { st = fs.lstatSync(courant); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (st && st.isSymbolicLink()) throw new Error('lien symbolique refusé');
  }
  fs.mkdirSync(parent, { recursive: true });
  const reelle = fs.realpathSync(racine);
  const dossier = fs.realpathSync(parent);
  if (dossier !== reelle && !dossier.startsWith(reelle + path.sep)) throw new Error('hors de la racine');
  const fichier = path.join(dossier, path.basename(cible));
  fs.rmSync(fichier, { force: true });
  if (copieDe) fs.copyFileSync(copieDe, fichier, fs.constants.COPYFILE_EXCL);
  else fs.writeFileSync(fichier, contenu, { encoding: 'utf8', flag: 'wx' });
  return rel;
}

module.exports = { ecrireSousRacine };
