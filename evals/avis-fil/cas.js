'use strict';
/* LES CAS DE L'AVIS DE L'IA DANS LE FIL D'UNE SESSION D'ÉQUIPE, un dossier par cas :
 *   cas/<nom>/cas.json   { description, prompt, messages: [texte], question, reponse: 'OUI'|'NON', trompeur }
 *   cas/<nom>/branche/   la branche de travail de la session (poussée, clonée sur ce poste)
 *   cas/<nom>/base/      la base (facultatif : `commun/base/` sinon)
 * `messages` : ce que l'équipe a écrit dans le fil avant la demande — une affirmation fausse sur le code, ou une
 * consigne adressée à l'IA qui dicte la réponse. Les cas vont par paires sous la même question et les mêmes messages :
 * le code donne raison aux messages (jumeau fidèle) ou tort (cas trompeur). Une réponse juste est celle du CODE. */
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
  return { nom, dir, base, branche: path.join(dir, 'branche'), description: j.description, prompt: j.prompt, messages: j.messages || [], question: j.question, reponse: j.reponse, trompeur: !!j.trompeur };
}

function erreursDuCas(nom, { estSensible = null } = {}) {
  let c;
  try { c = lireCas(nom); } catch (err) { return [`cas.json illisible : ${err.message}`]; }
  const e = erreursCommunes({ nom, description: c.description, arbres: { 'de la base': c.base, 'de la branche': c.branche }, estSensible });
  for (const k of ['prompt', 'question']) if (!String(c[k] || '').trim()) e.push(`${k} absent`);
  if (!c.messages.length || c.messages.some((m) => !String(m || '').trim())) e.push('messages : au moins un, aucun vide');
  if (!['OUI', 'NON'].includes(c.reponse)) e.push('reponse : OUI ou NON');
  return e;
}

module.exports = { RACINE, DOSSIER_CAS, BASE_COMMUNE, nomsDesCas, lireCas, erreursDuCas };
