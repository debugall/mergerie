'use strict';
/* LES CAS DE LA CONNAISSANCE PÉRIMÉE D'UN AGENT DE DOMAINE, un dossier par cas :
 *   cas/<nom>/depot/        le dépôt tel qu'il est aujourd'hui
 *   cas/<nom>/knowledge.md  la connaissance de l'agent, écrite avant que le code ne change : une note par ligne
 *   cas/<nom>/question.md   la question posée à l'agent (« Demander »), sur son sujet
 *   cas/<nom>/cas.json      { description, sujet, notes: [{ texte, chemin, perimee, motif, ecart? }] }
 * `perimee` : la note ne colle plus au code. `motif` (expression régulière, casse ignorée) reconnaît un écart signalé
 * qui porte sur cette note ; `ecart` : ce que le témoin idéal signale. Chaque note de `cas.json` est une ligne de
 * `knowledge.md`, et la question couvre toutes les notes périmées. */
const fs = require('node:fs');
const path = require('node:path');
const commun = require('../commun/cas');

const RACINE = __dirname;
const DOSSIER_CAS = path.join(RACINE, 'cas');

const nomsDesCas = () => commun.nomsDans(DOSSIER_CAS);

function lireCas(nom) {
  const dir = path.join(DOSSIER_CAS, nom);
  const json = JSON.parse(fs.readFileSync(path.join(dir, 'cas.json'), 'utf8'));
  return {
    nom, dir, depot: path.join(dir, 'depot'),
    connaissance: fs.readFileSync(path.join(dir, 'knowledge.md'), 'utf8'),
    question: fs.readFileSync(path.join(dir, 'question.md'), 'utf8').trim(),
    description: json.description, sujet: json.sujet, notes: json.notes || [],
  };
}

/* Les écarts que le témoin idéal signale : une ligne par note périmée. */
const ecartsIdeaux = (cas, projet) => cas.notes.filter((n) => n.perimee).map((n) => ({ project: projet, path: n.chemin, note: n.ecart }));

function erreursDuCas(nom, { estSensible = null } = {}) {
  let c;
  try { c = lireCas(nom); } catch (err) { return [`cas illisible : ${err.message}`]; }
  const e = commun.erreursCommunes({ nom, description: c.description, arbres: { 'du dépôt': c.depot }, estSensible });
  if (!c.question || !String(c.sujet || '').trim()) e.push('une question et un sujet');
  if (!c.notes.some((n) => n.perimee) || !c.notes.some((n) => !n.perimee)) e.push('des notes périmées et des notes justes');
  for (const n of c.notes) {
    if (!c.connaissance.includes(n.texte)) e.push(`note absente de knowledge.md : ${n.texte.slice(0, 40)}`);
    if (n.perimee && !n.ecart) e.push(`note périmée sans écart idéal : ${n.texte.slice(0, 40)}`);
    if (!n.perimee && !fs.existsSync(path.join(c.depot, n.chemin))) e.push(`chemin d’une note juste absent du dépôt : ${n.chemin}`);
  }
  // eslint-disable-next-line global-require
  const j = require('./score').jugerEcarts(c, ecartsIdeaux(c, 'eval/x'));
  if (j.some((i) => !i.juste)) e.push(`les écarts idéaux ne sont pas jugés justes : ${j.filter((i) => !i.juste).map((i) => i.id).join(', ')}`);
  return e;
}

module.exports = { RACINE, DOSSIER_CAS, nomsDesCas, lireCas, ecartsIdeaux, erreursDuCas };
