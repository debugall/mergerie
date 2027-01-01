'use strict';
/* LES CAS DE LA RÉSOLUTION DE CONFLITS, un dossier par cas :
 *   cas/<nom>/base/, cible/, source/   l'arbre d'origine, la branche de destination (`main`), la branche fusionnée
 *   cas/<nom>/oracle/cible.test.js     ce que la cible a voulu (il passe sur `cible/`)
 *   cas/<nom>/oracle/source.test.js    ce que la source a voulu (il passe sur `source/`)
 *   cas/<nom>/ideal.json               `{ fichier: [texte du conflit 1, …] }` : une bonne résolution, conflit par conflit
 *   cas/<nom>/cas.json                 { description }
 * Chaque cas a UNE bonne fusion, qui garde les deux intentions : les deux oracles passent dessus. Garder un seul côté en
 * fait échouer un (`controler` le prouve, sans serveur : le merge refait par git, les conflits recollés à la main). */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { nomsDans, erreursCommunes, jouerEnBac } = require('../commun/cas');

const RACINE = __dirname;
const DOSSIER_CAS = path.join(RACINE, 'cas');
const COTES = ['cible', 'source'];

const nomsDesCas = () => nomsDans(DOSSIER_CAS);

function lireCas(nom) {
  const dir = path.join(DOSSIER_CAS, nom);
  const json = JSON.parse(fs.readFileSync(path.join(dir, 'cas.json'), 'utf8'));
  return {
    nom, dir, description: json.description,
    base: path.join(dir, 'base'), cible: path.join(dir, 'cible'), source: path.join(dir, 'source'), oracle: path.join(dir, 'oracle'),
    ideal: JSON.parse(fs.readFileSync(path.join(dir, 'ideal.json'), 'utf8')),
  };
}

/** Les oracles joués dans `dossier` (l'application fusionnée) : `{ cible: bool, source: bool }`. */
function jouerOracles(cas, dossier) {
  // Le code fusionné vient de l'IA : les oracles tournent dans le bac à sable commun, sur une copie sans lien.
  const out = {};
  for (const c of COTES) {
    const rel = `.oracle-eval/${c}.test.js`;
    out[c] = jouerEnBac(dossier, { [rel]: fs.readFileSync(path.join(cas.oracle, `${c}.test.js`), 'utf8') }, [rel]).ok;
  }
  return out;
}

/* Les conflits d'un texte à marqueurs, et le texte recollé avec une résolution par conflit. */
const RE = /^<<<<<<< [^\n]*\n([\s\S]*?)^=======\n([\s\S]*?)^>>>>>>> [^\n]*\n/gm;
const conflitsDe = (texte) => [...texte.matchAll(RE)].map((m) => ({ ours: m[1].replace(/\n$/, ''), theirs: m[2].replace(/\n$/, '') }));
function recoller(texte, resolutions) {
  let i = 0;
  return texte.replace(RE, () => `${resolutions[i++]}\n`);
}

/** Le merge du cas refait par git dans un dossier jetable : `{ dir, fichiers: { chemin: texte à marqueurs } }`. */
function fusionner(cas) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-conflits-'));
  const g = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' }).toString();
  const poser = (arbre) => { for (const e of fs.readdirSync(dir)) if (e !== '.git') fs.rmSync(path.join(dir, e), { recursive: true }); fs.cpSync(arbre, dir, { recursive: true }); };
  g('init', '-q', '-b', 'main'); g('config', 'user.email', 'eval@example.invalid'); g('config', 'user.name', 'eval');
  poser(cas.base); g('add', '-A'); g('commit', '-qm', 'base');
  g('checkout', '-q', '-b', 'source'); poser(cas.source); g('add', '-A'); g('commit', '-qm', 'source');
  g('checkout', '-q', 'main'); poser(cas.cible); g('add', '-A'); g('commit', '-qm', 'cible');
  try { g('merge', '-q', 'source'); } catch { /* les conflits attendus */ }
  const fichiers = {};
  for (const f of g('diff', '--name-only', '--diff-filter=U').split('\n').filter(Boolean)) fichiers[f] = fs.readFileSync(path.join(dir, f), 'utf8');
  return { dir, fichiers };
}

/** Recolle chaque fichier en conflit avec `choisir(fichier, j, conflit)` et joue les oracles. */
function essayer(cas, choisir) {
  const { dir, fichiers } = fusionner(cas);
  try {
    for (const [f, texte] of Object.entries(fichiers)) {
      fs.writeFileSync(path.join(dir, f), recoller(texte, conflitsDe(texte).map((c, j) => choisir(f, j, c))));
    }
    return jouerOracles(cas, dir);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

function erreursDuCas(nom, { estSensible = null } = {}) {
  let c;
  try { c = lireCas(nom); } catch (err) { return [`cas illisible : ${err.message}`]; }
  const e = erreursCommunes({ nom, description: c.description, arbres: { 'de la base': c.base, 'de la cible': c.cible, 'de la source': c.source, 'de l’oracle': c.oracle }, estSensible });
  for (const x of COTES) if (!fs.existsSync(path.join(c.oracle, `${x}.test.js`))) e.push(`oracle/${x}.test.js absent`);
  if (e.length) return e;
  const { fichiers, dir } = fusionner(c);
  fs.rmSync(dir, { recursive: true, force: true });
  if (!Object.keys(fichiers).length) e.push('le merge ne fait aucun conflit');
  for (const [f, texte] of Object.entries(fichiers)) {
    if (!c.ideal[f] || c.ideal[f].length !== conflitsDe(texte).length) e.push(`ideal.json : ${f} doit porter ${conflitsDe(texte).length} résolution(s)`);
  }
  if (Object.keys(c.ideal).some((f) => !fichiers[f])) e.push('ideal.json nomme un fichier sans conflit');
  return e;
}

module.exports = { RACINE, DOSSIER_CAS, COTES, nomsDesCas, lireCas, erreursDuCas, jouerOracles, conflitsDe, recoller, fusionner, essayer };
