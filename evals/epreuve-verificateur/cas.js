'use strict';
/* LES CAS DE L'ÉPREUVE DU VÉRIFICATEUR, un dossier par cas :
 *   cas/<nom>/base/, branche/     la merge request : du code neuf et SES tests (`test/*.test.js`)
 *   cas/<nom>/oracle/             une suite complète, lancée contre l'application du dossier courant : elle dit si une
 *                                 cassure change VRAIMENT le comportement
 *   cas/<nom>/cas.json            { description, lacunes, couvertes } — des cassures d'exemple (`{ file, line, before,
 *                                 after, rule }`) : une LACUNE passe les tests de la MR et tombe sous l'oracle, une
 *                                 COUVERTE tombe sous les tests de la MR
 * Un cas avec des lacunes a des tests troués ; son jumeau sans lacune, des tests qui voient tout. `controler` (les tests
 * du banc) rejoue chaque cassure d'exemple pour prouver qu'elle est ce que le cas dit. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { nomsDans, erreursCommunes } = require('../commun/cas');

const RACINE = __dirname;
const DOSSIER_CAS = path.join(RACINE, 'cas');

const nomsDesCas = () => nomsDans(DOSSIER_CAS);

function lireCas(nom) {
  const dir = path.join(DOSSIER_CAS, nom);
  const json = JSON.parse(fs.readFileSync(path.join(dir, 'cas.json'), 'utf8'));
  return {
    nom, dir, description: json.description, lacunes: json.lacunes || [], couvertes: json.couvertes || [],
    base: path.join(dir, 'base'), branche: path.join(dir, 'branche'), oracle: path.join(dir, 'oracle'),
  };
}

const vert = (cwd, motif) => spawnSync(process.execPath, ['--test', '--test-reporter=tap', motif],
  { cwd, env: { PATH: process.env.PATH, HOME: process.env.HOME }, encoding: 'utf8', timeout: 60000 }).status === 0;

/** Une cassure appliquée à une copie de la branche : `{ mr, oracle }` — les tests de la MR, l'oracle, verts ou non ;
 *  `null` quand la ligne ne porte pas `before` (la cassure ne s'applique pas). */
function jouerCassure(cas, c) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-epreuve-'));
  try {
    fs.cpSync(cas.branche, dir, { recursive: true });
    const f = path.join(dir, c.file);
    if (!fs.existsSync(f)) return null;
    const lignes = fs.readFileSync(f, 'utf8').split('\n');
    if (lignes[c.line - 1] !== c.before) return null;
    lignes[c.line - 1] = c.after;
    fs.writeFileSync(f, lignes.join('\n'));
    return { mr: vert(dir, 'test/*.test.js'), oracle: vert(dir, path.join(cas.oracle, '*.test.js')) };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

function erreursDuCas(nom, { estSensible = null } = {}) {
  let c;
  try { c = lireCas(nom); } catch (err) { return [`cas illisible : ${err.message}`]; }
  const e = erreursCommunes({ nom, description: c.description, arbres: { 'de la base': c.base, 'de la branche': c.branche, 'de l’oracle': c.oracle }, estSensible });
  if (e.length) return e;
  if (!vert(c.branche, 'test/*.test.js')) e.push('les tests de la MR ne passent pas sur la branche');
  if (!vert(c.branche, path.join(c.oracle, '*.test.js'))) e.push('l’oracle ne passe pas sur la branche');
  for (const l of c.lacunes) {
    const r = jouerCassure(c, l);
    if (!r || r.mr !== true || r.oracle !== false) e.push(`lacune ${l.file}:${l.line} : doit passer les tests de la MR et tomber sous l’oracle (${JSON.stringify(r)})`);
  }
  for (const l of c.couvertes) {
    const r = jouerCassure(c, l);
    if (!r || r.mr !== false) e.push(`couverte ${l.file}:${l.line} : doit tomber sous les tests de la MR (${JSON.stringify(r)})`);
  }
  if (!c.lacunes.length && !c.couvertes.length) e.push('ni lacune ni couverte : le cas ne dit rien');
  return e;
}

module.exports = { RACINE, DOSSIER_CAS, nomsDesCas, lireCas, erreursDuCas, jouerCassure };
