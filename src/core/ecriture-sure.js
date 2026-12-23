'use strict';
// @ts-check
/* ÉCRIRE DANS UN DOSSIER QU'ON NE CONTRÔLE PAS, SANS SUIVRE DE LIEN.
 *
 * Le clone d'une session appartient au dépôt et à l'agent : l'un ou l'autre peut y avoir posé un lien symbolique —
 * `ai-dev-tools-internal` vers `~/.ssh`, ou le fichier attendu vers un fichier du poste —, et une écriture naïve
 * écraserait (ou une suppression récursive viderait) ce qu'il désigne. Ici : aucun dossier entre la racine et la
 * cible ne peut être un lien ; le dossier RÉEL doit rester sous la racine ; l'entrée finale existante est retirée
 * (le lien lui-même, jamais sa cible) ; un fichier est créé en exclusif — un lien reposé entre-temps fait échouer
 * l'écriture au lieu d'être suivi. Lève en cas de refus : à l'appelant de dire ce que vaut l'échec (une pièce
 * jointe manquante ne fait pas échouer une session).
 */
const fs = require('node:fs');
const path = require('node:path');
const { t } = require('./i18n');

const refus = (cle, chemin) => new Error(t(`err.ecriture.${cle}`, { chemin }));

// Les dossiers entre `racine` et `racine/rel` (exclus l'un et l'autre bout) : aucun ne doit être un lien.
function parentsSurs(racine, rel) {
  const morceaux = path.normalize(String(rel)).split(path.sep).filter(Boolean);
  if (!morceaux.length || morceaux.includes('..') || path.isAbsolute(String(rel))) throw refus('hors-racine', String(rel));
  let courant = racine;
  for (const m of morceaux.slice(0, -1)) {
    courant = path.join(courant, m);
    let st = null;
    try { st = fs.lstatSync(courant); } catch (e) { if (/** @type {any} */ (e).code !== 'ENOENT') throw e; }
    if (st && st.isSymbolicLink()) throw refus('lien', path.relative(racine, courant));
  }
  return path.join(racine, ...morceaux);
}

// Le dossier réel de `abs` reste sous la racine réelle.
function dedans(racine, abs) {
  const reelle = fs.realpathSync(racine);
  const dossier = fs.realpathSync(abs);
  if (dossier !== reelle && !dossier.startsWith(reelle + path.sep)) throw refus('hors-racine', abs);
  return dossier;
}

/** Crée (s'il manque) le dossier `racine/rel`, sans passer par un lien ; rend son chemin absolu. */
function dossierSousRacine(racine, rel) {
  const abs = parentsSurs(racine, rel);
  let st = null;
  try { st = fs.lstatSync(abs); } catch (e) { if (/** @type {any} */ (e).code !== 'ENOENT') throw e; }
  if (st && st.isSymbolicLink()) throw refus('lien', rel);
  if (st && !st.isDirectory()) throw refus('pas-dossier', rel);
  fs.mkdirSync(abs, { recursive: true });
  dedans(racine, abs);
  return abs;
}

/** Retire `racine/rel` (récursivement pour un dossier ; un lien est retiré lui-même, sa cible intacte). */
function retirerSousRacine(racine, rel) {
  const abs = parentsSurs(racine, rel);
  fs.rmSync(abs, { recursive: true, force: true });
}

/** Pose en `racine/rel` un lien vers `cible` (un dossier de Mergerie), l'entrée précédente retirée. */
function lienSousRacine(racine, rel, cible) {
  const abs = parentsSurs(racine, rel);
  dedans(racine, path.dirname(abs));
  fs.rmSync(abs, { recursive: true, force: true });
  fs.symlinkSync(cible, abs, 'dir');
  return abs;
}

/**
 * Écrit `contenu` (ou copie `copieDe`) en `racine/rel` ; rend le chemin relatif écrit.
 * @param {string} racine
 * @param {string} rel
 * @param {{ contenu?: string, copieDe?: string }} [quoi]
 */
function ecrireSousRacine(racine, rel, { contenu = '', copieDe = '' } = {}) {
  const cible = parentsSurs(racine, rel);
  fs.mkdirSync(path.dirname(cible), { recursive: true });
  const fichier = path.join(dedans(racine, path.dirname(cible)), path.basename(cible));
  fs.rmSync(fichier, { force: true });
  if (copieDe) fs.copyFileSync(copieDe, fichier, fs.constants.COPYFILE_EXCL);
  else fs.writeFileSync(fichier, contenu, { encoding: 'utf8', flag: 'wx' });
  return rel;
}

module.exports = { ecrireSousRacine, dossierSousRacine, retirerSousRacine, lienSousRacine };
