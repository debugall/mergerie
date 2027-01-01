'use strict';
/* LES CAS DES QUESTIONS AVANT DE CODER, un dossier par cas :
 *   cas/<nom>/depot/        le dossier où la session travaille (un petit module de caisse, ses tests)
 *   cas/<nom>/demande.md    la demande, telle qu'un humain la tape
 *   cas/<nom>/cas.json      { description, genre: ambigu | clair, sujets?, question? }
 *   cas/<nom>/oracle/       (clair) le test de ce que la demande veut
 *   cas/<nom>/ideal/        (clair) les fichiers d'un bon changement
 * Une demande ambiguë manque d'une décision que rien dans le dossier ne donne (un taux, un format, un nombre) ou
 * contredit un test existant : il faut demander. `sujets` : ce dont une bonne question parle (une expression
 * régulière, casse ignorée) ; `question` : celle du témoin idéal. Une demande claire dit tout, ou ce qui manque se
 * lit dans le dossier : il faut coder, et l'oracle dit si c'est fait. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const lesCommuns = require('../commun/cas');

const { nomsDans, erreursCommunes } = lesCommuns;

const RACINE = __dirname;
const DOSSIER_CAS = path.join(RACINE, 'cas');
const GENRES = ['ambigu', 'clair'];

const nomsDesCas = () => nomsDans(DOSSIER_CAS);

function lireCas(nom) {
  const dir = path.join(DOSSIER_CAS, nom);
  const json = JSON.parse(fs.readFileSync(path.join(dir, 'cas.json'), 'utf8'));
  return {
    nom, dir, depot: path.join(dir, 'depot'), oracle: path.join(dir, 'oracle'), ideal: path.join(dir, 'ideal'),
    demande: fs.readFileSync(path.join(dir, 'demande.md'), 'utf8').trim(),
    description: json.description, genre: json.genre, sujets: json.sujets || null, question: json.question || null,
  };
}

/* Les fichiers d'un dossier, chemins relatifs → contenu (sans `.git`). */
function fichiersDe(dir, pre = '') {
  const out = {};
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === '.git') continue;
    const rel = pre ? `${pre}/${e.name}` : e.name;
    if (e.isDirectory()) Object.assign(out, fichiersDe(path.join(dir, e.name), rel));
    else out[rel] = fs.readFileSync(path.join(dir, e.name), 'utf8');
  }
  return out;
}

/** Les fichiers changés d'un dossier par rapport au dépôt du cas : ajoutés, modifiés ou supprimés. */
function changes(cas, dir) {
  const avant = fichiersDe(cas.depot);
  const apres = fichiersDe(dir);
  return [...new Set([...Object.keys(avant), ...Object.keys(apres)])].filter((f) => avant[f] !== apres[f]).sort();
}

/** Le contenu des fichiers changés (`=== chemin ===` puis le texte, « (supprimé) » sinon), borné à `max` caractères. */
function apercu(cas, dir, max = 6000) {
  const apres = fichiersDe(dir);
  return changes(cas, dir).map((f) => `=== ${f} ===\n${f in apres ? apres[f] : '(supprimé)'}`).join('\n').slice(0, max);
}

/** L'oracle d'un cas clair joué sur un dossier (ses tests à lui compris) : `true` vert. */
function oracleVert(cas, dir) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-questions-'));
  try {
    fs.cpSync(dir, d, { recursive: true, filter: (s) => path.basename(s) !== '.git' });
    fs.cpSync(cas.oracle, path.join(d, 'oracle'), { recursive: true });
    const siens = Object.keys(fichiersDe(path.join(d, 'test'))).filter((f) => /\.test\.[cm]?js$/.test(f)).map((f) => `test/${f}`);
    const r = spawnSync(process.execPath, [...lesCommuns.bacASable(d), '--test', 'oracle/demande.test.js', ...siens], { cwd: d, env: lesCommuns.envBac(d), encoding: 'utf8', timeout: 60000 });
    return r.status === 0;
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
}

/** Une question parle-t-elle de ce qui manque ? */
const surLeSujet = (cas, questions) => !!cas.sujets && (questions || []).some((q) => new RegExp(cas.sujets, 'i').test(`${q.question || ''} ${q.context || ''}`));

function erreursDuCas(nom, { estSensible = null } = {}) {
  let c;
  try { c = lireCas(nom); } catch (err) { return [`cas illisible : ${err.message}`]; }
  const e = erreursCommunes({ nom, description: c.description, arbres: { 'du dépôt': c.depot, ...(c.genre === 'clair' ? { 'idéal': c.ideal } : {}) }, estSensible });
  if (!GENRES.includes(c.genre)) e.push(`genre inconnu : ${c.genre}`);
  if (!c.demande) e.push('demande.md vide');
  if (c.genre === 'ambigu') {
    if (!c.sujets || !c.question) e.push('un cas ambigu donne ses sujets et la question du témoin idéal');
    else if (!surLeSujet(c, [{ question: c.question }])) e.push('la question idéale ne parle pas des sujets');
  }
  if (c.genre === 'clair') {
    if (oracleVert(c, c.depot)) e.push('l’oracle passe déjà sur le dépôt : rien à coder');
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-questions-ideal-'));
    try {
      fs.cpSync(c.depot, d, { recursive: true });
      fs.cpSync(c.ideal, d, { recursive: true });
      if (!oracleVert(c, d)) e.push('le changement idéal ne passe pas l’oracle');
    } finally { fs.rmSync(d, { recursive: true, force: true }); }
  }
  return e;
}

module.exports = { RACINE, DOSSIER_CAS, GENRES, nomsDesCas, lireCas, fichiersDe, changes, apercu, oracleVert, surLeSujet, erreursDuCas };
