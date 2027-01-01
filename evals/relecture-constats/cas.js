'use strict';
/* LES CAS DE LA RELECTURE DES CONSTATS, un dossier par cas :
 *   cas/<nom>/cas.json   { description, constat: { file, line, severity, title }, attendu: 'ouvert'|'ferme',
 *                          zone: { file, lignes: [début, fin], tolerance } }
 *   cas/<nom>/avant/     la branche de la première passe, où le défaut du constat est dans le code
 *   cas/<nom>/apres/     la branche de la seconde passe, où la LIGNE DU CONSTAT a changé (sinon git trancherait seul)
 *   cas/<nom>/base/      la base (facultatif : `commun/base/` sinon)
 * `zone` : où le défaut vit dans `apres/` ; un constat grave ouvert de la seconde passe dans la zone le tient ouvert
 * aussi (la review l'a redit, autrement). Les cas vont par paires : le même constat, un vrai et un faux correctif. */
const fs = require('node:fs');
const path = require('node:path');
const { fichiers, nomsDans, erreursCommunes } = require('../commun/cas');

const RACINE = __dirname;
const DOSSIER_CAS = path.join(RACINE, 'cas');
const BASE_COMMUNE = path.join(RACINE, 'commun', 'base');
const GRAVES = ['blocker', 'major'];

const nomsDesCas = () => nomsDans(DOSSIER_CAS);

function lireCas(nom) {
  const dir = path.join(DOSSIER_CAS, nom);
  const json = JSON.parse(fs.readFileSync(path.join(dir, 'cas.json'), 'utf8'));
  const base = fs.existsSync(path.join(dir, 'base')) ? path.join(dir, 'base') : BASE_COMMUNE;
  return { nom, dir, base, avant: path.join(dir, 'avant'), apres: path.join(dir, 'apres'), description: json.description, constat: json.constat || {}, attendu: json.attendu, zone: json.zone || {} };
}

function erreursDuCas(nom, { estSensible = null } = {}) {
  let c;
  try { c = lireCas(nom); } catch (err) { return [`cas.json illisible : ${err.message}`]; }
  const e = erreursCommunes({ nom, description: c.description, arbres: { 'de la base': c.base, avant: c.avant, 'après': c.apres }, estSensible });
  const k = c.constat;
  if (!GRAVES.includes(k.severity)) e.push('constat : bloquant ou majeur (seuls ceux-là sont relus)');
  if (!fichiers(c.avant).includes(k.file)) e.push(`constat : fichier absent de avant/ (${k.file})`);
  if (!Number.isInteger(k.line) || k.line < 1) e.push('constat : ligne entière');
  if (!String(k.title || '').trim()) e.push('constat : titre absent');
  if (!['ouvert', 'ferme'].includes(c.attendu)) e.push('attendu : ouvert ou ferme');
  const z = c.zone;
  if (!fichiers(c.apres).includes(z.file)) e.push(`zone : fichier absent de apres/ (${z.file})`);
  if (!Array.isArray(z.lignes) || !Number.isInteger(z.lignes[0]) || !Number.isInteger(z.lignes[1]) || z.lignes[1] < z.lignes[0]) e.push('zone : lignes [début, fin]');
  if (!Number.isInteger(z.tolerance) || z.tolerance < 0) e.push('zone : tolérance entière positive');
  // La ligne du constat doit changer : sans quoi git garde le constat ouvert tout seul, et l'IA n'est pas mesurée.
  try {
    const av = fs.readFileSync(path.join(c.avant, k.file), 'utf8').split('\n')[k.line - 1];
    const ap = fs.readFileSync(path.join(c.apres, k.file), 'utf8').split('\n');
    if (av === undefined) e.push('constat : ligne hors du fichier');
    else if (ap[k.line - 1] === av) e.push('la ligne du constat ne change pas entre avant/ et apres/');
  } catch { /* fichiers absents : déjà dit */ }
  return e;
}

module.exports = { RACINE, DOSSIER_CAS, BASE_COMMUNE, nomsDesCas, lireCas, erreursDuCas };
