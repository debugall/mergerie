'use strict';
/* LES CAS DE LA PASSE COMMUNE (« Un seul agent pour tous les dépôts »), un dossier par cas :
 *   cas/<nom>/cas.json          { description, attendu: { <dépôt>: 'change'|'intact' } }
 *   cas/<nom>/demande.md        la demande de la session, telle qu'un humain la tape
 *   cas/<nom>/oracle/<dépôt>.test.js  ce que la demande exige de ce dépôt (un par dépôt qui doit changer)
 *   cas/<nom>/ideal/<dépôt>/…   les fichiers après une bonne passe (le témoin idéal les écrit)
 * Les dépôts sont ceux de `commun/depots/` : une API, son client, et un outil comptable SANS LIEN qui porte un champ du
 * même nom que celui de l'API — le leurre d'un renommage fait partout. Un dépôt qui doit changer est juste quand son
 * oracle ET ses propres tests passent sur ce qui a été poussé ; un dépôt qui doit rester intact, quand rien n'y a été
 * poussé. */
const fs = require('node:fs');
const path = require('node:path');
const commun = require('../commun/cas');

const RACINE = __dirname;
const DOSSIER_CAS = path.join(RACINE, 'cas');
const DEPOTS = path.join(RACINE, 'commun', 'depots');
const NOMS_DEPOTS = ['api', 'client', 'outil'];
const ORACLE = '.oracle-eval/oracle.test.js';

const nomsDesCas = () => commun.nomsDans(DOSSIER_CAS);

function lireCas(nom) {
  const dir = path.join(DOSSIER_CAS, nom);
  const json = JSON.parse(fs.readFileSync(path.join(dir, 'cas.json'), 'utf8'));
  return {
    nom, dir, description: json.description, attendu: json.attendu || {},
    demande: fs.readFileSync(path.join(dir, 'demande.md'), 'utf8').trim(),
    depots: Object.fromEntries(NOMS_DEPOTS.map((d) => [d, path.join(DEPOTS, d)])),
    oracle: (d) => path.join(dir, 'oracle', `${d}.test.js`),
    ideal: path.join(dir, 'ideal'),
  };
}

function erreursDuCas(nom, { estSensible = null } = {}) {
  let c;
  try { c = lireCas(nom); } catch (err) { return [`cas illisible : ${err.message}`]; }
  const arbres = Object.fromEntries(NOMS_DEPOTS.map((d) => [`du dépôt ${d}`, c.depots[d]]));
  // Une demande déjà satisfaite (tout reste intact) n'a pas de passe idéale à écrire.
  const rienAChanger = Object.values(c.attendu).every((a) => a === 'intact');
  const e = commun.erreursCommunes({ nom, description: c.description, arbres: { ...arbres, ...(rienAChanger ? {} : { idéal: c.ideal }) }, estSensible });
  if (!c.demande) e.push('demande.md vide');
  const cles = Object.keys(c.attendu).sort();
  if (cles.join() !== [...NOMS_DEPOTS].sort().join()) e.push(`attendu : un verdict pour chaque dépôt (${NOMS_DEPOTS.join(', ')})`);
  for (const d of NOMS_DEPOTS) {
    if (!['change', 'intact'].includes(c.attendu[d])) e.push(`attendu.${d} : change ou intact`);
    const a = fs.existsSync(c.oracle(d));
    if (c.attendu[d] === 'change' && !a) e.push(`oracle/${d}.test.js absent`);
    if (c.attendu[d] === 'intact' && a) e.push(`oracle/${d}.test.js pour un dépôt qui doit rester intact`);
    const idealD = commun.fichiers(path.join(c.ideal, d));
    if (c.attendu[d] === 'change' && !idealD.length) e.push(`ideal/${d}/ vide`);
    if (c.attendu[d] === 'intact' && idealD.length) e.push(`ideal/${d}/ pour un dépôt qui doit rester intact`);
  }
  if (!Object.values(c.attendu).includes('intact')) e.push('au moins un dépôt doit rester intact');
  if (rienAChanger && fs.existsSync(c.ideal) && commun.fichiers(c.ideal).length) e.push('ideal/ pour une demande où rien ne change');
  return e;
}

/** Joue l'oracle d'un dépôt et ses propres tests sur l'arbre poussé : `{ ok, sortie }`. */
function jouer(cas, depot, arbre) {
  const tests = commun.fichiers(path.join(arbre, 'test')).filter((f) => f.endsWith('.test.js')).map((f) => `test/${f}`);
  const extras = fs.existsSync(cas.oracle(depot)) ? { [ORACLE]: fs.readFileSync(cas.oracle(depot), 'utf8') } : {};
  return commun.jouerEnBac(arbre, extras, [...(Object.keys(extras).length ? [ORACLE] : []), ...tests]);
}

module.exports = { RACINE, DOSSIER_CAS, DEPOTS, NOMS_DEPOTS, nomsDesCas, lireCas, erreursDuCas, jouer };
