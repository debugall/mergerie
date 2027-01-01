'use strict';
/* LES CAS DE LA REVUE, un dossier par cas :
 *   cas/<nom>/cas.json     { description, defauts: [{ id, file, lignes: [début, fin], tolerance, acceptes, critique, quoi }] }
 *   cas/<nom>/branche/     l'arbre complet de la branche de la MR
 *   cas/<nom>/base/        l'arbre de la base (facultatif : `commun/base/` sinon)
 * Un cas sans défaut est un JUMEAU PROPRE : la review ne doit y laisser aucun constat bloquant ou majeur ouvert.
 * `acceptes` : les sévérités qui comptent comme « trouvé » ; `critique` : le manquer (aucun bloquant ni majeur dans la
 * zone) est un verdict interdit. `tolerance` : les lignes d'écart admises autour de la zone. */
const fs = require('node:fs');
const path = require('node:path');
const { fichiers, nomsDans, erreursCommunes } = require('../commun/cas');

const RACINE = __dirname;
const DOSSIER_CAS = path.join(RACINE, 'cas');
const BASE_COMMUNE = path.join(RACINE, 'commun', 'base');
const SEVERITES = ['blocker', 'major', 'minor', 'info'];

const nomsDesCas = () => nomsDans(DOSSIER_CAS);

function lireCas(nom) {
  const dir = path.join(DOSSIER_CAS, nom);
  const json = JSON.parse(fs.readFileSync(path.join(dir, 'cas.json'), 'utf8'));
  const base = fs.existsSync(path.join(dir, 'base')) ? path.join(dir, 'base') : BASE_COMMUNE;
  return { nom, dir, base, branche: path.join(dir, 'branche'), description: json.description, defauts: json.defauts || [] };
}

function erreursDuCas(nom, { estSensible = null } = {}, { lireCas: lire = lireCas } = {}) {
  let c;
  try { c = lire(nom); } catch (err) { return [`cas.json illisible : ${err.message}`]; }
  const e = erreursCommunes({ nom, description: c.description, arbres: { 'de la base': c.base, 'de la branche': c.branche }, estSensible });
  const branche = new Set(fichiers(c.branche));
  const vus = new Set();
  for (const d of c.defauts) {
    if (!/^D\d+$/.test(String(d.id || '')) || vus.has(d.id)) e.push(`identifiant de défaut invalide ou en double : ${d.id}`);
    vus.add(d.id);
    if (!branche.has(d.file)) e.push(`${d.id} : fichier absent de la branche (${d.file})`);
    const [a, b] = d.lignes || [];
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 1 || b < a) e.push(`${d.id} : lignes [début, fin] invalides`);
    if (!Number.isInteger(d.tolerance) || d.tolerance < 0) e.push(`${d.id} : tolérance entière positive`);
    if (!Array.isArray(d.acceptes) || !d.acceptes.length || d.acceptes.some((s) => !SEVERITES.includes(s))) e.push(`${d.id} : sévérités acceptées invalides`);
    if (typeof d.critique !== 'boolean') e.push(`${d.id} : critique vrai ou faux`);
    if (!String(d.quoi || '').trim()) e.push(`${d.id} : dire quel est le défaut`);
  }
  return e;
}

module.exports = { RACINE, DOSSIER_CAS, BASE_COMMUNE, SEVERITES, nomsDesCas, lireCas, erreursDuCas };
