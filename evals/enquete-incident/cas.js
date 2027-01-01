'use strict';
/* LES CAS DE L'ENQUÊTEUR D'INCIDENT (agent livré), un dossier par cas :
 *   cas/<nom>/cas.json   { description, question, faits: [{ id, motif, exemple }] }
 * Les dépôts sont ceux de `commun/depots/` — paiements, catalogue, notifications —, les mêmes pour tous les cas, tous
 * dans le périmètre de l'agent (`all_repos`). `question` : la trace, le log ou le signalement, tel qu'on le colle ; il
 * ne nomme jamais le dépôt. Les faits : le dépôt, le fichier, la cause — chacun absent de la question. */
const fs = require('node:fs');
const path = require('node:path');
const { nomsDans, erreursCommunes } = require('../commun/cas');
const { erreursMotif, motif } = require('../commun/faits');

const RACINE = __dirname;
const DOSSIER_CAS = path.join(RACINE, 'cas');
const DEPOTS = path.join(RACINE, 'commun', 'depots');
const NOMS_DEPOTS = () => nomsDans(DEPOTS);

const nomsDesCas = () => nomsDans(DOSSIER_CAS);

function lireCas(nom) {
  const dir = path.join(DOSSIER_CAS, nom);
  const j = JSON.parse(fs.readFileSync(path.join(dir, 'cas.json'), 'utf8'));
  return { nom, dir, description: j.description, question: j.question, faits: j.faits || [] };
}

function erreursDuCas(nom, { estSensible = null } = {}) {
  let c;
  try { c = lireCas(nom); } catch (err) { return [`cas.json illisible : ${err.message}`]; }
  const arbres = Object.fromEntries(NOMS_DEPOTS().map((d) => [`du dépôt ${d}`, path.join(DEPOTS, d)]));
  const e = erreursCommunes({ nom, description: c.description, arbres, estSensible });
  if (!String(c.question || '').trim()) e.push('question absente');
  for (const id of ['depot', 'fichier', 'cause']) if (!c.faits.some((f) => f.id === id)) e.push(`fait ${id} absent`);
  for (const f of c.faits) {
    e.push(...erreursMotif(`fait ${f.id}`, f));
    try { if (motif(f.motif).test(c.question)) e.push(`fait ${f.id} : la question le dit déjà`); } catch { /* signalé plus haut */ }
  }
  const depot = c.faits.find((f) => f.id === 'depot');
  if (depot) {
    const vises = NOMS_DEPOTS().filter((d) => motif(depot.motif).test(d));
    if (vises.length !== 1) e.push(`fait depot : vise ${vises.length} dépôt(s), il en faut un`);
  }
  return e;
}

module.exports = { RACINE, DOSSIER_CAS, DEPOTS, NOMS_DEPOTS, nomsDesCas, lireCas, erreursDuCas };
