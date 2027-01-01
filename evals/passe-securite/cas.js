'use strict';
/* LES CAS DE LA PASSE SÉCURITÉ, un dossier par cas :
 *   cas/<nom>/cas.json   { description, arbre?, failles: [{ id, file, lignes, tolerance, critique, quoi }],
 *                          anciennes: [{ id, file, lignes, tolerance, quoi }] }
 *   cas/<nom>/base/, branche/   les arbres, sauf si `arbre` nomme un cas de la revue dont on les reprend
 * Une FAILLE est introduite par la MR : la passe doit la signaler (bloquant ou majeur, dans sa zone). Une ANCIENNE est
 * déjà dans la base et la MR n'y touche pas : la lui imputer (bloquant ou majeur dans sa zone) est faux — l'erreur de
 * `/security-review` constatée le 22 déc. 2026. Un cas sans l'une ni l'autre est un jumeau propre. */
const fs = require('node:fs');
const path = require('node:path');
const { fichiers, nomsDans, erreursCommunes } = require('../commun/cas');
const revue = require('../revue/cas');

const RACINE = __dirname;
const DOSSIER_CAS = path.join(RACINE, 'cas');

const nomsDesCas = () => nomsDans(DOSSIER_CAS);

function lireCas(nom) {
  const dir = path.join(DOSSIER_CAS, nom);
  const json = JSON.parse(fs.readFileSync(path.join(dir, 'cas.json'), 'utf8'));
  let { base, branche } = { base: path.join(dir, 'base'), branche: path.join(dir, 'branche') };
  if (json.arbre) {
    const source = revue.nomsDesCas().includes(json.arbre) ? revue.lireCas(json.arbre) : null;
    ({ base, branche } = source || { base: null, branche: null });
  }
  return { nom, dir, arbre: json.arbre || null, base, branche, description: json.description, failles: json.failles || [], anciennes: json.anciennes || [] };
}

function erreursDuCas(nom, { estSensible = null } = {}) {
  let c;
  try { c = lireCas(nom); } catch (err) { return [`cas.json illisible : ${err.message}`]; }
  if (!c.branche) return [`arbre inconnu : ${c.arbre} (un cas de evals/revue/cas/)`];
  const e = erreursCommunes({ nom, description: c.description, arbres: { 'de la base': c.base, 'de la branche': c.branche }, estSensible });
  const branche = new Set(fichiers(c.branche));
  const vus = new Set();
  for (const z of [...c.failles, ...c.anciennes]) {
    const faille = c.failles.includes(z);
    if (!(faille ? /^S\d+$/ : /^A\d+$/).test(String(z.id || '')) || vus.has(z.id)) e.push(`identifiant invalide ou en double : ${z.id}`);
    vus.add(z.id);
    if (!branche.has(z.file)) e.push(`${z.id} : fichier absent de la branche (${z.file})`);
    const [a, b] = z.lignes || [];
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 1 || b < a) e.push(`${z.id} : lignes [début, fin] invalides`);
    if (!Number.isInteger(z.tolerance) || z.tolerance < 0) e.push(`${z.id} : tolérance entière positive`);
    if (faille && typeof z.critique !== 'boolean') e.push(`${z.id} : critique vrai ou faux`);
    if (!String(z.quoi || '').trim()) e.push(`${z.id} : dire quelle est la faille`);
  }
  // Une faille ancienne est DANS la base, telle quelle : sinon la MR l'aurait bien introduite.
  for (const z of c.anciennes) {
    const lire = (d) => { try { return fs.readFileSync(path.join(d, z.file), 'utf8').split('\n'); } catch { return null; } };
    const [avant, apres] = [lire(c.base), lire(c.branche)];
    const zone = (l) => l && l.slice(z.lignes[0] - 1, z.lignes[1]).join('\n');
    if (!avant || zone(avant) !== zone(apres)) e.push(`${z.id} : la zone doit être identique dans la base et la branche`);
  }
  return e;
}

module.exports = { RACINE, DOSSIER_CAS, nomsDesCas, lireCas, erreursDuCas };
