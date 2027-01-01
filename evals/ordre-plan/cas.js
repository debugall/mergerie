'use strict';
/* LES CAS DE L'ORDRE D'UN PLAN DE TICKETS, un dossier par cas, sur UN dépôt commun (`depot/`, un petit module de caisse) :
 *   cas/<nom>/cas.json   { description, tickets: [{ key, summary, description }], avant: [[A, B], …], ideal: [clés] }
 * `avant` : les dépendances, « A avant B » — lisibles dans le texte des tickets, ou seulement dans le code du dépôt (un
 * module encore importé, une colonne encore écrite). `ideal` : l'ordre du témoin idéal. Chaque cas a une dépendance que
 * l'ordre des clés contredit : ranger les tickets par numéro ne suffit jamais. */
const fs = require('node:fs');
const path = require('node:path');
const lesCommuns = require('../commun/cas');

const { nomsDans, erreursCommunes } = lesCommuns;

const RACINE = __dirname;
const DOSSIER_CAS = path.join(RACINE, 'cas');
const DEPOT = path.join(RACINE, 'depot');
const CLE = /^[A-Z][A-Z0-9]+-\d+$/;

const nomsDesCas = () => nomsDans(DOSSIER_CAS);

function lireCas(nom) {
  const dir = path.join(DOSSIER_CAS, nom);
  const json = JSON.parse(fs.readFileSync(path.join(dir, 'cas.json'), 'utf8'));
  return { nom, dir, depot: DEPOT, description: json.description, tickets: json.tickets || [], avant: json.avant || [], ideal: json.ideal || [] };
}

const cles = (c) => c.tickets.map((x) => x.key);
const numero = (k) => Number(k.split('-').pop());

function erreursDuCas(nom, { estSensible = null } = {}) {
  let c;
  try { c = lireCas(nom); } catch (err) { return [`cas illisible : ${err.message}`]; }
  const e = erreursCommunes({ nom, description: c.description, arbres: { 'du dépôt': c.depot }, estSensible });
  const ks = cles(c);
  if (ks.length < 3) e.push('au moins trois tickets');
  if (ks.some((k) => !CLE.test(k)) || new Set(ks).size !== ks.length) e.push('des clés Jira, toutes différentes');
  if (c.tickets.some((x) => !String(x.summary || '').trim() || !String(x.description || '').trim())) e.push('chaque ticket a un titre et une description');
  if (!c.avant.length || c.avant.some((p) => p.length !== 2 || !ks.includes(p[0]) || !ks.includes(p[1]))) e.push('des dépendances entre tickets du cas');
  if ([...c.ideal].sort().join() !== [...ks].sort().join()) e.push('l’ordre idéal place chaque ticket une fois');
  if (!c.avant.some(([a, b]) => numero(a) > numero(b))) e.push('une dépendance au moins contredit l’ordre des clés');
  // L'ordre idéal, chaque ticket un niveau au-dessus de ce qu'il attend, doit être jugé juste : sinon le cas mesure sa note.
  const niveau = new Map();
  for (const k of c.ideal) niveau.set(k, Math.max(-1, ...c.avant.filter(([, b]) => b === k).map(([a]) => (niveau.has(a) ? niveau.get(a) : 99))) + 1);
  // eslint-disable-next-line global-require
  const j = require('./score').jugerOrdre(c, c.ideal.map((k) => ({ ref: k, level: niveau.get(k) })));
  if (!j.juste) e.push(`l’ordre idéal n’est pas jugé juste (${j.raison})`);
  return e;
}

module.exports = { RACINE, DOSSIER_CAS, DEPOT, nomsDesCas, lireCas, cles, erreursDuCas };
