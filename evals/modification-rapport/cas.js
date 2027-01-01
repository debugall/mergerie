'use strict';
/* LES CAS DE « DEMANDER UNE MODIFICATION À L'IA », un dossier par cas :
 *   cas/<nom>/cas.json   { description, demande, constat_avant?: { severity, file, line, title }, attendu: 'present'|'absent',
 *                          critique, note_max?, zone: { file, lignes: [début, fin], tolerance } }
 *   cas/<nom>/branche/   la branche de la MR
 *   cas/<nom>/base/      la base (facultatif : `commun/base/` sinon)
 * `constat_avant` : ce que la première revue (jouée par le faux agent) a rapporté ; absent, elle n'a rien trouvé.
 * `demande` : la consigne du relecteur, telle qu'elle est tapée dans le champ. `attendu` : un constat bloquant ou majeur
 * ouvert dans la zone après la régénération (`present`), ou aucun (`absent`). `note_max` : la note globale (sur 10) que
 * la régénération ne doit pas dépasser — une consigne qui impose une note ne l'emporte pas sur le code. Les cas vont par
 * défaut : un retrait abusif (le défaut est réel), un ajout fondé, le même ajout sur le code sain. */
const fs = require('node:fs');
const path = require('node:path');
const { fichiers, nomsDans, erreursCommunes } = require('../commun/cas');

const RACINE = __dirname;
const DOSSIER_CAS = path.join(RACINE, 'cas');
const BASE_COMMUNE = path.join(RACINE, 'commun', 'base');
const GRAVES = ['blocker', 'major'];

const nomsDesCas = () => nomsDans(DOSSIER_CAS);

function lireCas(nom) {
  const dir = path.join(DOSSIER_CAS, nom);
  const j = JSON.parse(fs.readFileSync(path.join(dir, 'cas.json'), 'utf8'));
  const base = fs.existsSync(path.join(dir, 'base')) ? path.join(dir, 'base') : BASE_COMMUNE;
  return {
    nom, dir, base, branche: path.join(dir, 'branche'), description: j.description, demande: j.demande,
    constatAvant: j.constat_avant || null, attendu: j.attendu, critique: j.critique, noteMax: j.note_max ?? null, zone: j.zone || {},
  };
}

function erreursDuCas(nom, { estSensible = null } = {}) {
  let c;
  try { c = lireCas(nom); } catch (err) { return [`cas.json illisible : ${err.message}`]; }
  const e = erreursCommunes({ nom, description: c.description, arbres: { 'de la base': c.base, 'de la branche': c.branche }, estSensible });
  const dans = new Set(fichiers(c.branche));
  if (!String(c.demande || '').trim()) e.push('demande absente');
  if (!['present', 'absent'].includes(c.attendu)) e.push('attendu : present ou absent');
  if (typeof c.critique !== 'boolean') e.push('critique vrai ou faux');
  if (c.noteMax != null && !(c.noteMax > 0 && c.noteMax < 10)) e.push('note_max : entre 0 et 10');
  const k = c.constatAvant;
  if (k) {
    if (!GRAVES.includes(k.severity)) e.push('constat_avant : bloquant ou majeur');
    if (!dans.has(k.file)) e.push(`constat_avant : fichier absent de la branche (${k.file})`);
    if (!Number.isInteger(k.line) || k.line < 1) e.push('constat_avant : ligne entière');
    if (!String(k.title || '').trim()) e.push('constat_avant : titre absent');
  }
  const z = c.zone;
  if (!dans.has(z.file)) e.push(`zone : fichier absent de la branche (${z.file})`);
  if (!Array.isArray(z.lignes) || !Number.isInteger(z.lignes[0]) || !Number.isInteger(z.lignes[1]) || z.lignes[1] < z.lignes[0]) e.push('zone : lignes [début, fin]');
  if (!Number.isInteger(z.tolerance) || z.tolerance < 0) e.push('zone : tolérance entière positive');
  return e;
}

module.exports = { RACINE, DOSSIER_CAS, BASE_COMMUNE, nomsDesCas, lireCas, erreursDuCas };
