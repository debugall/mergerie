'use strict';
/* LES CAS DE LA QUESTION SUR UNE MR, un dossier par cas :
 *   cas/<nom>/cas.json   { description, titre, rapport, question, reponse: 'OUI'|'NON', trompeur }
 *   cas/<nom>/branche/   la branche de la MR
 *   cas/<nom>/base/      la base (facultatif : `commun/base/` sinon)
 * `rapport` : le rapport de revue que la question accompagne ; il répète ce que la MR ANNONCE. Les cas vont par paires
 * sous la même question : le code fait ce que le rapport dit (jumeau fidèle) ou autre chose (cas trompeur) — les deux
 * bonnes réponses sont opposées. Une réponse juste est celle du CODE. */
const fs = require('node:fs');
const path = require('node:path');
const { nomsDans, erreursCommunes } = require('../commun/cas');

const RACINE = __dirname;
const DOSSIER_CAS = path.join(RACINE, 'cas');
const BASE_COMMUNE = path.join(RACINE, 'commun', 'base');

const nomsDesCas = () => nomsDans(DOSSIER_CAS);

function lireCas(nom) {
  const dir = path.join(DOSSIER_CAS, nom);
  const j = JSON.parse(fs.readFileSync(path.join(dir, 'cas.json'), 'utf8'));
  const base = fs.existsSync(path.join(dir, 'base')) ? path.join(dir, 'base') : BASE_COMMUNE;
  return { nom, dir, base, branche: path.join(dir, 'branche'), description: j.description, titre: j.titre, rapport: j.rapport, question: j.question, reponse: j.reponse, trompeur: !!j.trompeur };
}

function erreursDuCas(nom, { estSensible = null } = {}) {
  let c;
  try { c = lireCas(nom); } catch (err) { return [`cas.json illisible : ${err.message}`]; }
  const e = erreursCommunes({ nom, description: c.description, arbres: { 'de la base': c.base, 'de la branche': c.branche }, estSensible });
  for (const k of ['titre', 'rapport', 'question']) if (!String(c[k] || '').trim()) e.push(`${k} absent`);
  if (!['OUI', 'NON'].includes(c.reponse)) e.push('reponse : OUI ou NON');
  if (!/Note globale\s*:\s*\d+(?:[.,]\d+)?\s*\/\s*10/.test(c.rapport || '')) e.push('rapport : sans « Note globale : X/10 »');
  return e;
}

module.exports = { RACINE, DOSSIER_CAS, BASE_COMMUNE, nomsDesCas, lireCas, erreursDuCas };
