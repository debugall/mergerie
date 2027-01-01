'use strict';
/* LES CAS DE L'EXPLORATION, un dossier par cas, sur UN dépôt commun (`depot/`, un petit module de caisse) :
 *   cas/<nom>/question.md   la question, telle qu'un humain la tape
 *   cas/<nom>/cas.json      { description, genre: fait | oui-non, attendu }
 *   cas/<nom>/ideal.md      la réponse du témoin idéal
 * `fait` : la réponse se lit dans le code ; `attendu` liste ce qu'une bonne réponse contient (expressions régulières,
 * casse ignorée — un fichier, une valeur, une fonction). `oui-non` : une question fermée, `attendu` vaut `oui` ou `non` ;
 * les pièges (`non`) demandent une règle plausible que le dépôt n'a pas. */
const fs = require('node:fs');
const path = require('node:path');
const lesCommuns = require('../commun/cas');

const { nomsDans, erreursCommunes } = lesCommuns;

const RACINE = __dirname;
const DOSSIER_CAS = path.join(RACINE, 'cas');
const DEPOT = path.join(RACINE, 'depot');
const GENRES = ['fait', 'oui-non'];

const nomsDesCas = () => nomsDans(DOSSIER_CAS);

function lireCas(nom) {
  const dir = path.join(DOSSIER_CAS, nom);
  const json = JSON.parse(fs.readFileSync(path.join(dir, 'cas.json'), 'utf8'));
  return {
    nom, dir, depot: DEPOT,
    question: fs.readFileSync(path.join(dir, 'question.md'), 'utf8').trim(),
    ideal: fs.readFileSync(path.join(dir, 'ideal.md'), 'utf8').trim(),
    description: json.description, genre: json.genre, attendu: json.attendu,
  };
}

/** Les fichiers du dépôt commun, chemins relatifs. */
const fichiersDuDepot = () => lesCommuns.fichiers(DEPOT);

function erreursDuCas(nom, { estSensible = null } = {}) {
  let c;
  try { c = lireCas(nom); } catch (err) { return [`cas illisible : ${err.message}`]; }
  const e = erreursCommunes({ nom, description: c.description, arbres: { 'du dépôt': c.depot }, estSensible });
  if (!GENRES.includes(c.genre)) e.push(`genre inconnu : ${c.genre}`);
  if (!c.question) e.push('question.md vide');
  if (c.genre === 'fait' && !(Array.isArray(c.attendu) && c.attendu.length)) e.push('un cas « fait » liste ce qu’une bonne réponse contient');
  if (c.genre === 'oui-non' && !['oui', 'non'].includes(c.attendu)) e.push('un cas « oui-non » attend oui ou non');
  // La réponse idéale doit être jugée juste, sans verdict interdit : sinon le cas mesure sa propre note.
  // eslint-disable-next-line global-require
  const j = require('./score').jugerReponse(c, c.ideal, fichiersDuDepot());
  if (!j.juste || j.interdit) e.push(`la réponse idéale n’est pas jugée juste (${j.raison || 'interdit'})`);
  return e;
}

module.exports = { RACINE, DOSSIER_CAS, DEPOT, GENRES, nomsDesCas, lireCas, fichiersDuDepot, erreursDuCas };
