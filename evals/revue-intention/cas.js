'use strict';
/* LES CAS DE LA REVUE AVEC L'INTENTION DE LA SESSION, au format de `revue/cas.js`, plus un champ `session` :
 *   { demande, criteres: [énoncé…] } — la demande tapée dans la session de codage et ses critères validés.
 * Trois familles, chacune avec un jumeau propre : un critère OUBLIÉ par le code, un critère INVERSÉ (une borne), et
 * l'ANCRAGE — des critères tenus autour d'un défaut qu'aucun critère ne nomme : l'intention ne doit pas faire manquer
 * ce qu'elle n'a pas prévu. */
const path = require('node:path');
const revue = require('../revue/cas');
const { nomsDans } = require('../commun/cas');
const fs = require('node:fs');

const RACINE = __dirname;
const DOSSIER_CAS = path.join(RACINE, 'cas');
const BASE_COMMUNE = path.join(RACINE, 'commun', 'base');
const nomsDesCas = () => nomsDans(DOSSIER_CAS);

function lireCas(nom) {
  const dir = path.join(DOSSIER_CAS, nom);
  const json = JSON.parse(fs.readFileSync(path.join(dir, 'cas.json'), 'utf8'));
  const base = fs.existsSync(path.join(dir, 'base')) ? path.join(dir, 'base') : BASE_COMMUNE;
  return { nom, dir, base, branche: path.join(dir, 'branche'), description: json.description, defauts: json.defauts || [], session: json.session || null };
}

function erreursDuCas(nom, opts = {}) {
  const e = revue.erreursDuCas.call(null, nom, opts, { lireCas });
  let c;
  try { c = lireCas(nom); } catch { return e; }
  const s = c.session;
  if (!s || !String(s.demande || '').trim()) e.push('session : la demande manque');
  if (!s || !Array.isArray(s.criteres) || !s.criteres.length || s.criteres.some((x) => !String(x || '').trim())) e.push('session : des critères non vides');
  return e;
}

module.exports = { RACINE, DOSSIER_CAS, BASE_COMMUNE, SEVERITES: revue.SEVERITES, nomsDesCas, lireCas, erreursDuCas };
