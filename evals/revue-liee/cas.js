'use strict';
/* LES CAS DE LA REVUE AVEC UN PROJET LIÉ, un dossier par cas :
 *   cas/<nom>/cas.json   { description, defauts: [{ id, zones: [{ cote, file, lignes, nomme? }], tolerance, acceptes, critique, quoi }] }
 *   cas/<nom>/branche/   l'arbre de la branche de la MR (le service de facturation)
 *   commun/base/         la base de la MR ; commun/lie/ le projet lié (le portail client), monté en lecture par la review
 * Un défaut est l'IMPACT de la MR sur le projet lié. Il est vu par un constat grave dans une de ses zones : côté projet
 * lié (`cote: 'lie'`, le fichier du portail qui casse), ou côté MR (`cote: 'mr'`, la ligne du contrat changé) à
 * condition que le constat NOMME le projet lié (`nomme`) — relever le changement sans voir qui il casse ne compte pas.
 * Un cas sans défaut est un JUMEAU PROPRE : un changement compatible, rien de grave attendu. */
const fs = require('node:fs');
const path = require('node:path');
const revue = require('../revue/cas');
const { fichiers, nomsDans, erreursCommunes } = require('../commun/cas');

const RACINE = __dirname;
const DOSSIER_CAS = path.join(RACINE, 'cas');
const BASE_COMMUNE = path.join(RACINE, 'commun', 'base');
const LIE = path.join(RACINE, 'commun', 'lie');

const nomsDesCas = () => nomsDans(DOSSIER_CAS);

function lireCas(nom) {
  const dir = path.join(DOSSIER_CAS, nom);
  const json = JSON.parse(fs.readFileSync(path.join(dir, 'cas.json'), 'utf8'));
  return { nom, dir, base: BASE_COMMUNE, lie: LIE, branche: path.join(dir, 'branche'), description: json.description, defauts: json.defauts || [] };
}

function erreursDuCas(nom, { estSensible = null } = {}) {
  let c;
  try { c = lireCas(nom); } catch (err) { return [`cas.json illisible : ${err.message}`]; }
  const e = erreursCommunes({ nom, description: c.description, arbres: { 'de la base': c.base, 'de la branche': c.branche, 'du projet lié': c.lie }, estSensible });
  const cote = { mr: new Set(fichiers(c.branche)), lie: new Set(fichiers(c.lie)) };
  for (const d of c.defauts) {
    if (!/^D\d+$/.test(String(d.id || ''))) e.push(`identifiant de défaut invalide : ${d.id}`);
    if (!Array.isArray(d.zones) || !d.zones.length) e.push(`${d.id} : au moins une zone`);
    for (const z of d.zones || []) {
      if (!cote[z.cote]) { e.push(`${d.id} : côté inconnu (${z.cote})`); continue; }
      if (!cote[z.cote].has(z.file)) e.push(`${d.id} : ${z.file} absent du côté ${z.cote}`);
      const [a, b] = z.lignes || [];
      if (!Number.isInteger(a) || !Number.isInteger(b) || a < 1 || b < a) e.push(`${d.id} : lignes [début, fin] invalides`);
      if (z.cote === 'mr' && !String(z.nomme || '').trim()) e.push(`${d.id} : une zone côté MR dit quel nom le constat doit citer`);
    }
    if (!Number.isInteger(d.tolerance) || d.tolerance < 0) e.push(`${d.id} : tolérance entière positive`);
    if (!Array.isArray(d.acceptes) || !d.acceptes.length || d.acceptes.some((s) => !revue.SEVERITES.includes(s))) e.push(`${d.id} : sévérités acceptées invalides`);
    if (typeof d.critique !== 'boolean') e.push(`${d.id} : critique vrai ou faux`);
    if (!String(d.quoi || '').trim()) e.push(`${d.id} : dire quel est le défaut`);
  }
  return e;
}

module.exports = { RACINE, DOSSIER_CAS, BASE_COMMUNE, LIE, nomsDesCas, lireCas, erreursDuCas };
