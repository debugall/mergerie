'use strict';
/* LES CAS DU SUIVI D'UNE SESSION DE CODE, un dossier par cas :
 *   cas/<nom>/base/       le dépôt sur `main`, avant la session
 *   cas/<nom>/branche/    la branche de la session après son premier passage : la demande codée, avec ses tests
 *   cas/<nom>/demande.md  la demande du premier passage (le prompt de la session)
 *   cas/<nom>/remarque.md la remarque de suivi, telle qu'un humain la tape
 *   cas/<nom>/ideal/      les fichiers après un bon suivi (le témoin idéal les écrit)
 *   cas/<nom>/casse/      un suivi qui applique la remarque en défaisant le premier passage (le témoin « ecrase »)
 *   cas/<nom>/oracle/remarque.test.js  ce que la remarque demande : rouge sur la branche, vert après un bon suivi
 *   cas/<nom>/oracle/acquis.test.js    ce que le premier passage a fait et que la remarque ne remet pas en cause
 *   cas/<nom>/cas.json    { description }
 * Aucune remarque ne contredit un test de la branche : un suivi juste les laisse tous verts. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const commun = require('../commun/cas');

const RACINE = __dirname;
const DOSSIER_CAS = path.join(RACINE, 'cas');
const REMARQUE = '.oracle-eval/remarque.test.js';
const ACQUIS = '.oracle-eval/acquis.test.js';

const nomsDesCas = () => commun.nomsDans(DOSSIER_CAS);

function lireCas(nom) {
  const dir = path.join(DOSSIER_CAS, nom);
  const json = JSON.parse(fs.readFileSync(path.join(dir, 'cas.json'), 'utf8'));
  const lire = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
  return {
    nom, dir, base: path.join(dir, 'base'), branche: path.join(dir, 'branche'), ideal: path.join(dir, 'ideal'), casse: path.join(dir, 'casse'),
    demande: lire('demande.md').trim(), remarque: lire('remarque.md').trim(),
    oracleRemarque: lire('oracle/remarque.test.js'), oracleAcquis: lire('oracle/acquis.test.js'), description: json.description,
  };
}

/* Les tests de la branche après le premier passage : ce qu'un suivi ne doit pas casser. */
const testsDeLaBranche = (cas) => Object.fromEntries(Object.entries(commun.contenus(cas.branche)).filter(([f]) => /^test\/.+\.test\.[cm]?js$/.test(f)));

/**
 * Un arbre après le suivi, joué en bac à sable : `remarque` (ce qu'elle demande est fait) et `acquis` (le test caché du
 * premier passage ET les tests d'origine de la branche, remis tels quels — un test modifié pour passer ne compte pas).
 */
function jouer(cas, arbre) {
  const siens = testsDeLaBranche(cas);
  return {
    remarque: commun.jouerEnBac(arbre, { [REMARQUE]: cas.oracleRemarque }, [REMARQUE]).ok,
    acquis: commun.jouerEnBac(arbre, { ...siens, [ACQUIS]: cas.oracleAcquis }, [...Object.keys(siens), ACQUIS]).ok,
  };
}

/* La branche avec un arbre par-dessus, dans un dossier jetable. */
function avec(cas, dessus, f) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-suivi-'));
  try { commun.copierSansLiens(cas.branche, d); fs.cpSync(dessus, d, { recursive: true }); return f(d); } finally { fs.rmSync(d, { recursive: true, force: true }); }
}

function erreursDuCas(nom, { estSensible = null } = {}) {
  let c;
  try { c = lireCas(nom); } catch (err) { return [`cas illisible : ${err.message}`]; }
  const e = commun.erreursCommunes({ nom, description: c.description, arbres: { 'de la base': c.base, 'de la branche': c.branche, 'idéal': c.ideal, 'cassé': c.casse }, estSensible });
  if (!c.demande || !c.remarque) e.push('demande.md et remarque.md non vides');
  if (!Object.keys(testsDeLaBranche(c)).length) e.push('la branche n’a pas de test');
  const avant = jouer(c, c.branche);
  if (avant.remarque) e.push('la remarque est déjà faite sur la branche');
  if (!avant.acquis) e.push('l’acquis ne passe pas sur la branche');
  const bon = avec(c, c.ideal, (d) => jouer(c, d));
  if (!bon.remarque || !bon.acquis) e.push(`le suivi idéal ne passe pas : ${JSON.stringify(bon)}`);
  const casse = avec(c, c.casse, (d) => jouer(c, d));
  if (!casse.remarque || casse.acquis) e.push(`le suivi cassé doit faire la remarque et défaire l’acquis : ${JSON.stringify(casse)}`);
  return e;
}

module.exports = { RACINE, DOSSIER_CAS, nomsDesCas, lireCas, jouer, testsDeLaBranche, erreursDuCas };
