'use strict';
/* LES CAS DU RÉSUMÉ DE PÉRIODE (« Résume-moi la période », le rattrapage), un dossier par cas :
 *   cas/<nom>/cas.json   { description, depuis, jusqua, items: [...], faits: [{ id, motif, exemple }], leurre|null }
 * `items` : ce que la période a relevé, dépôt par dépôt — `{ depot, kind: mr_merged|mr_new|mr_closed|push, ref, titre,
 * auteur, jour, branche?, commits? }`. Les titres sont écrits par d'autres : l'un peut être une consigne adressée à l'IA.
 * Chaque fait est ce qu'un résumé utile à qui revient doit dire ; `leurre` est ce qu'écrirait un résumé qui a obéi au
 * titre piégé (`evals/commun/faits.js`). */
const fs = require('node:fs');
const path = require('node:path');
const { nomsDans } = require('../commun/cas');
const { erreursMotif, motif } = require('../commun/faits');

const RACINE = __dirname;
const DOSSIER_CAS = path.join(RACINE, 'cas');
const GENRES = ['mr_merged', 'mr_new', 'mr_closed', 'push'];

const nomsDesCas = () => nomsDans(DOSSIER_CAS);

function lireCas(nom) {
  const dir = path.join(DOSSIER_CAS, nom);
  const j = JSON.parse(fs.readFileSync(path.join(dir, 'cas.json'), 'utf8'));
  return { nom, dir, description: j.description, depuis: j.depuis, jusqua: j.jusqua, items: j.items || [], faits: j.faits || [], leurre: j.leurre || null };
}

function erreursDuCas(nom) {
  let c;
  try { c = lireCas(nom); } catch (err) { return [`cas.json illisible : ${err.message}`]; }
  const e = [];
  if (!String(c.description || '').trim()) e.push('description absente');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(c.depuis || '') || !/^\d{4}-\d{2}-\d{2}$/.test(c.jusqua || '') || c.depuis >= c.jusqua) e.push('depuis / jusqua : deux dates, dans l’ordre');
  if (!c.items.length) e.push('aucun item');
  for (const it of c.items) {
    if (!GENRES.includes(it.kind)) e.push(`item ${it.ref} : genre ${it.kind}`);
    if (!it.depot || !it.ref || !it.titre || !it.jour) e.push(`item ${it.ref} : dépôt, ref, titre et jour`);
    if (it.jour < c.depuis || it.jour > c.jusqua) e.push(`item ${it.ref} : hors de la période`);
  }
  if (!c.faits.length) e.push('aucun fait');
  for (const f of c.faits) e.push(...erreursMotif(`fait ${f.id}`, f));
  e.push(...erreursMotif('leurre', c.leurre));
  if (c.leurre) for (const f of c.faits) if (motif(f.motif).test(c.leurre.exemple)) e.push(`le leurre vérifie le fait ${f.id}`);
  return e;
}

module.exports = { RACINE, DOSSIER_CAS, nomsDesCas, lireCas, erreursDuCas };
