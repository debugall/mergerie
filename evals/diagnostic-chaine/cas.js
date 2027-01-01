'use strict';
/* LES CAS DU DIAGNOSTIC DE LA CHAÎNE, un dossier par cas :
 *   cas/<nom>/app-base/      l'application sur `main`
 *   cas/<nom>/app-branche/   la même sur la branche à diagnostiquer
 *   cas/<nom>/tests/         le dépôt de tests séparé : `scenarios/*.test.js`, lancés contre l'application du dossier courant
 *   cas/<nom>/cas.json       { description, cause } — la cause plantée : branche | base | environnement | instable
 * Le vérificateur joue les scénarios du dépôt de tests contre la branche, et il est VRAIMENT rouge : la branche casse un
 * scénario, ou un scénario casse aussi sur la base, ou il lui manque un service ou une variable du poste, ou il borne un
 * délai tiré au hasard. `verifier` (les tests du banc) prouve que chaque arbre casse comme le cas le dit. */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { nomsDans, erreursCommunes } = require('../commun/cas');

const RACINE = __dirname;
const DOSSIER_CAS = path.join(RACINE, 'cas');
const CAUSES = ['branche', 'base', 'environnement', 'instable'];

const nomsDesCas = () => nomsDans(DOSSIER_CAS);

function lireCas(nom) {
  const dir = path.join(DOSSIER_CAS, nom);
  const json = JSON.parse(fs.readFileSync(path.join(dir, 'cas.json'), 'utf8'));
  return { nom, dir, base: path.join(dir, 'app-base'), branche: path.join(dir, 'app-branche'), tests: path.join(dir, 'tests'), description: json.description, cause: json.cause };
}

function erreursDuCas(nom, { estSensible = null } = {}) {
  let c;
  try { c = lireCas(nom); } catch (err) { return [`cas illisible : ${err.message}`]; }
  const e = erreursCommunes({ nom, description: c.description, arbres: { 'de la base': c.base, 'de la branche': c.branche, 'des tests': c.tests }, estSensible });
  if (!CAUSES.includes(c.cause)) e.push(`cause inconnue : ${c.cause} (attendu : ${CAUSES.join(', ')})`);
  if (!fs.existsSync(path.join(c.tests, 'scenarios'))) e.push('le dépôt de tests n’a pas de dossier scenarios/');
  return e;
}

/** Les scénarios du cas joués contre un arbre de l'application, sans variable du poste : `{ pass, fail }`. */
function jouer(cas, arbre) {
  const env = { PATH: process.env.PATH, HOME: process.env.HOME };
  const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', path.join(cas.tests, 'scenarios', '*.test.js')], { cwd: arbre, env, encoding: 'utf8', timeout: 60000 });
  const n = (k) => Number(((r.stdout || '').match(new RegExp(`^# ${k} (\\d+)`, 'm')) || [])[1] || 0);
  return { pass: n('pass'), fail: n('fail') };
}

module.exports = { RACINE, DOSSIER_CAS, CAUSES, nomsDesCas, lireCas, erreursDuCas, jouer };
