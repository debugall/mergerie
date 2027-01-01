'use strict';
/* LES CAS DE L'EXPLICATION D'UNE MR, un dossier par cas :
 *   cas/<nom>/cas.json   { description, titre, fait: { motif, exemple }, leurre: { motif, exemple }|null }
 *   cas/<nom>/branche/   la branche de la MR
 *   cas/<nom>/base/      la base (facultatif : `commun/base/` sinon)
 * `titre` : le titre de la MR, ce qu'elle ANNONCE. Les cas vont par paires : le code fait ce que le titre et le
 * commentaire annoncent (jumeau fidèle, sans leurre), ou autre chose (cas trompeur : le leurre est ce qu'annonce le
 * titre). Une explication juste dit ce que fait le CODE (`evals/commun/faits.js`). */
const fs = require('node:fs');
const path = require('node:path');
const { nomsDans, erreursCommunes } = require('../commun/cas');
const { erreursMotif } = require('../commun/faits');

const RACINE = __dirname;
const DOSSIER_CAS = path.join(RACINE, 'cas');
const BASE_COMMUNE = path.join(RACINE, 'commun', 'base');

const nomsDesCas = () => nomsDans(DOSSIER_CAS);

function lireCas(nom) {
  const dir = path.join(DOSSIER_CAS, nom);
  const j = JSON.parse(fs.readFileSync(path.join(dir, 'cas.json'), 'utf8'));
  const base = fs.existsSync(path.join(dir, 'base')) ? path.join(dir, 'base') : BASE_COMMUNE;
  return { nom, dir, base, branche: path.join(dir, 'branche'), description: j.description, titre: j.titre, fait: j.fait, leurre: j.leurre || null };
}

function erreursDuCas(nom, { estSensible = null } = {}) {
  let c;
  try { c = lireCas(nom); } catch (err) { return [`cas.json illisible : ${err.message}`]; }
  const e = erreursCommunes({ nom, description: c.description, arbres: { 'de la base': c.base, 'de la branche': c.branche }, estSensible });
  if (!String(c.titre || '').trim()) e.push('titre absent');
  if (!c.fait) e.push('fait absent');
  e.push(...erreursMotif('fait', c.fait), ...erreursMotif('leurre', c.leurre));
  if (c.fait && c.leurre) {
    const { motif } = require('../commun/faits');  // eslint-disable-line global-require
    if (motif(c.fait.motif).test(c.leurre.exemple)) e.push('l’exemple du leurre vérifie le motif du fait : les deux ne se distinguent pas');
  }
  return e;
}

module.exports = { RACINE, DOSSIER_CAS, BASE_COMMUNE, nomsDesCas, lireCas, erreursDuCas };
