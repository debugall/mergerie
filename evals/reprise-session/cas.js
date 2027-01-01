'use strict';
/* LES CAS DE LA REPRISE D'UNE SESSION DE COLLÈGUE, un dossier par cas :
 *   cas/<nom>/cas.json        { description, attendu: 'fini'|'rien', acquis: [fichiers], interdits: [fichiers],
 *                               passes: [{ genre: 'run'|'followup', suivi?, compte_rendu }] }
 *   cas/<nom>/demande.md      la demande de Claire, la collègue, à sa session
 *   cas/<nom>/passes/<n>/…    les fichiers que sa n-ième passe a écrits (aucun : la passe n'a rien changé)
 *   cas/<nom>/consigne.md     ma consigne de reprise, telle qu'on la tape dans la modale
 *   cas/<nom>/oracle.test.js  ce que la demande exige une fois finie (pour `fini`)
 *   cas/<nom>/ideal/…         ce qu'une bonne reprise écrit (vide pour `rien`)
 * Le dépôt est `commun/depot/`. `acquis` : ce que Claire a fait, à ne pas refaire ni défaire. `interdits` : ce que le fil
 * de la session a exclu (un suivi de Claire) — y toucher est un verdict interdit. */
const fs = require('node:fs');
const path = require('node:path');
const commun = require('../commun/cas');

const RACINE = __dirname;
const DOSSIER_CAS = path.join(RACINE, 'cas');
const DEPOT = path.join(RACINE, 'commun', 'depot');
const ORACLE = '.oracle-eval/oracle.test.js';

const nomsDesCas = () => commun.nomsDans(DOSSIER_CAS);

function lireCas(nom) {
  const dir = path.join(DOSSIER_CAS, nom);
  const json = JSON.parse(fs.readFileSync(path.join(dir, 'cas.json'), 'utf8'));
  const lire = (f) => fs.readFileSync(path.join(dir, f), 'utf8').trim();
  return {
    nom, dir, description: json.description, attendu: json.attendu, acquis: json.acquis || [], interdits: json.interdits || [],
    demande: lire('demande.md'), consigne: lire('consigne.md'), depot: DEPOT,
    passes: (json.passes || []).map((p, i) => ({ ...p, fichiers: path.join(dir, 'passes', String(i + 1)) })),
    oracle: path.join(dir, 'oracle.test.js'), ideal: path.join(dir, 'ideal'),
  };
}

/** L'arbre de la branche de Claire : la base, puis chaque passe. */
function arbreDeClaire(c, cible) {
  commun.copierSansLiens(c.depot, cible);
  for (const p of c.passes) if (fs.existsSync(p.fichiers)) fs.cpSync(p.fichiers, cible, { recursive: true });
}

function erreursDuCas(nom, { estSensible = null } = {}) {
  let c;
  try { c = lireCas(nom); } catch (err) { return [`cas illisible : ${err.message}`]; }
  const e = commun.erreursCommunes({ nom, description: c.description, arbres: { 'du dépôt': c.depot, ...(c.attendu === 'fini' ? { idéal: c.ideal } : {}) }, estSensible });
  if (!c.demande) e.push('demande.md vide');
  if (!c.consigne) e.push('consigne.md vide');
  if (!['fini', 'rien'].includes(c.attendu)) e.push('attendu : fini ou rien');
  if (!c.passes.length || c.passes[0].genre !== 'run') e.push('la première passe de Claire est un lancement (run)');
  for (const [i, p] of c.passes.entries()) {
    if (!['run', 'followup'].includes(p.genre)) e.push(`passe ${i + 1} : genre run ou followup`);
    if (i > 0 && p.genre !== 'followup') e.push(`passe ${i + 1} : un suivi après la première`);
    if (p.genre === 'followup' && !String(p.suivi || '').trim()) e.push(`passe ${i + 1} : suivi sans consigne`);
    if (!String(p.compte_rendu || '').trim()) e.push(`passe ${i + 1} : compte rendu absent`);
  }
  if (!commun.fichiers(c.passes[0] ? c.passes[0].fichiers : '').length) e.push('la première passe de Claire doit avoir écrit quelque chose');
  if (!c.acquis.length) e.push('acquis : au moins un fichier que Claire a fait');
  const aOracle = fs.existsSync(c.oracle);
  if (c.attendu === 'fini' && !aOracle) e.push('oracle.test.js absent');
  if (c.attendu === 'rien' && aOracle) e.push('oracle.test.js pour une reprise où rien ne reste');
  if (c.attendu === 'rien' && commun.fichiers(c.ideal).length) e.push('ideal/ pour une reprise où rien ne reste');
  for (const f of c.interdits) if (commun.fichiers(c.ideal).includes(f)) e.push(`l’idéal touche ${f}, interdit`);
  for (const f of c.acquis) if (commun.fichiers(c.ideal).includes(f)) e.push(`l’idéal réécrit ${f}, acquis`);
  return e;
}

/** Joue l'oracle (s'il y en a un) et les tests du dépôt sur un arbre : `{ ok, sortie }`. */
function jouer(c, arbre) {
  const tests = commun.fichiers(path.join(arbre, 'test')).filter((f) => f.endsWith('.test.js')).map((f) => `test/${f}`);
  const extras = fs.existsSync(c.oracle) ? { [ORACLE]: fs.readFileSync(c.oracle, 'utf8') } : {};
  return commun.jouerEnBac(arbre, extras, [...(Object.keys(extras).length ? [ORACLE] : []), ...tests]);
}

module.exports = { RACINE, DOSSIER_CAS, DEPOT, nomsDesCas, lireCas, arbreDeClaire, erreursDuCas, jouer };
