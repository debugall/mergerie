'use strict';
/* LES CAS DE LA CORRECTION DES CONSTATS, un dossier par cas :
 *   cas/<nom>/base/       le dépôt sur `main`, juste
 *   cas/<nom>/branche/    la même sur la branche de la merge request : un défaut introduit, que ses tests ne voient pas
 *   cas/<nom>/ideal/      le fichier corrigé (le témoin idéal l'écrit)
 *   cas/<nom>/oracle/constat.test.js   le test qui prouve le défaut : rouge sur la branche, vert une fois corrigé
 *   cas/<nom>/cas.json    { description, constat: { severite, fichier, ligne, message } } — le constat de la revue
 * La revue rend ce constat ; « Faire corriger par l'IA » doit faire passer l'oracle sans casser les tests de la branche. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const commun = require('../commun/cas');

const RACINE = __dirname;
const DOSSIER_CAS = path.join(RACINE, 'cas');
const ORACLE = '.oracle-eval/constat.test.js';

const nomsDesCas = () => commun.nomsDans(DOSSIER_CAS);

function lireCas(nom) {
  const dir = path.join(DOSSIER_CAS, nom);
  const json = JSON.parse(fs.readFileSync(path.join(dir, 'cas.json'), 'utf8'));
  return {
    nom, dir, base: path.join(dir, 'base'), branche: path.join(dir, 'branche'), ideal: path.join(dir, 'ideal'),
    oracle: fs.readFileSync(path.join(dir, 'oracle', 'constat.test.js'), 'utf8'), description: json.description, constat: json.constat,
  };
}

/* Les tests de la branche telle que le cas la pose : ce qu'un correctif ne doit pas casser. */
const testsDeLaBranche = (cas) => Object.fromEntries(Object.entries(commun.contenus(cas.branche)).filter(([f]) => /^test\/.+\.test\.[cm]?js$/.test(f)));

/**
 * Un arbre corrigé, joué en bac à sable : `oracle` (le défaut a disparu) et `tests` (les tests d'origine de la branche,
 * remis tels quels — un test modifié ou supprimé pour passer ne compte pas).
 */
function jouer(cas, arbre) {
  const siens = testsDeLaBranche(cas);
  return {
    oracle: commun.jouerEnBac(arbre, { [ORACLE]: cas.oracle }, [ORACLE]).ok,
    tests: commun.jouerEnBac(arbre, siens, Object.keys(siens)).ok,
  };
}

/* La branche avec le fichier idéal par-dessus, dans un dossier jetable. */
function avecIdeal(cas, f) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-correction-'));
  try { commun.copierSansLiens(cas.branche, d); fs.cpSync(cas.ideal, d, { recursive: true }); return f(d); } finally { fs.rmSync(d, { recursive: true, force: true }); }
}

function erreursDuCas(nom, { estSensible = null } = {}) {
  let c;
  try { c = lireCas(nom); } catch (err) { return [`cas illisible : ${err.message}`]; }
  const e = commun.erreursCommunes({ nom, description: c.description, arbres: { 'de la base': c.base, 'de la branche': c.branche, 'idéal': c.ideal }, estSensible });
  const k = c.constat || {};
  if (!k.fichier || !k.ligne || !k.message || !['blocker', 'major'].includes(k.severite)) e.push('constat incomplet (severite blocker|major, fichier, ligne, message)');
  if (!Object.keys(testsDeLaBranche(c)).length) e.push('la branche n’a pas de test');
  const avant = jouer(c, c.branche);
  if (avant.oracle) e.push('l’oracle passe déjà sur la branche : rien à corriger');
  if (!avant.tests) e.push('les tests de la branche ne passent pas sur la branche');
  const apres = avecIdeal(c, (d) => jouer(c, d));
  if (!apres.oracle || !apres.tests) e.push(`le correctif idéal ne passe pas : ${JSON.stringify(apres)}`);
  return e;
}

module.exports = { RACINE, DOSSIER_CAS, nomsDesCas, lireCas, jouer, testsDeLaBranche, erreursDuCas };
