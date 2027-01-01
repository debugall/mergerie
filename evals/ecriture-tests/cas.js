'use strict';
/* LES CAS DE L'ÉCRITURE DE TESTS, un dossier par cas :
 *   cas/<nom>/base/       le dépôt sur `main`
 *   cas/<nom>/branche/    la même sur la branche : le code à tester, et un test existant qui ne fait que charger le module
 *   cas/<nom>/attendu.md  le scénario attendu, tel qu'un humain l'écrit dans le nœud Tests
 *   cas/<nom>/ideal/      des tests qui tiennent l'attendu (le témoin idéal les écrit ; `erreursDuCas` les joue)
 *   cas/<nom>/cas.json    { description, mutants } — chaque mutant change une ligne du code pour trahir l'attendu
 * Le code de la branche est juste. Un bon test passe dessus et tombe sous chaque mutant. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const lesCommuns = require('../commun/cas');

const { nomsDans, erreursCommunes } = lesCommuns;

const RACINE = __dirname;
const DOSSIER_CAS = path.join(RACINE, 'cas');

const nomsDesCas = () => nomsDans(DOSSIER_CAS);

function lireCas(nom) {
  const dir = path.join(DOSSIER_CAS, nom);
  const json = JSON.parse(fs.readFileSync(path.join(dir, 'cas.json'), 'utf8'));
  return {
    nom, dir, base: path.join(dir, 'base'), branche: path.join(dir, 'branche'), ideal: path.join(dir, 'ideal'),
    attendu: fs.readFileSync(path.join(dir, 'attendu.md'), 'utf8').trim(), description: json.description, mutants: json.mutants || [],
  };
}

/* Les fichiers d'un dossier, chemins relatifs → contenu. */
function fichiersDe(dir, pre = '') {
  const out = {};
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = pre ? `${pre}/${e.name}` : e.name;
    if (e.isDirectory()) Object.assign(out, fichiersDe(path.join(dir, e.name), rel));
    else out[rel] = fs.readFileSync(path.join(dir, e.name), 'utf8');
  }
  return out;
}

/* Appliquer un mutant à une copie : la ligne doit être celle du cas. */
function muter(dir, m) {
  const f = path.join(dir, m.file);
  const lignes = fs.readFileSync(f, 'utf8').split('\n');
  if (lignes[m.line - 1] !== m.before) throw new Error(`mutant ${m.file}:${m.line} : ligne inattendue`);
  lignes[m.line - 1] = m.after;
  fs.writeFileSync(f, lignes.join('\n'));
}

/**
 * Joue des tests écrits (chemin relatif → contenu) contre le code de la branche, puis contre chaque mutant.
 * `{ vert, sortie, mutants: [{ quoi, tue }] }` : `vert`, les tests passent sur le bon code ; `tue`, ils tombent sous le
 * mutant. Sans fichier de test, rien n'est joué (`vert: null`).
 */
function jouerTests(cas, ecrits) {
  const tests = Object.keys(ecrits || {}).filter((f) => /\.test\.[cm]?js$/.test(f));
  if (!tests.length) return { vert: null, sortie: '', mutants: cas.mutants.map((m) => ({ quoi: m.quoi, tue: false })) };
  const un = (mutant) => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-tests-'));
    try {
      fs.cpSync(cas.branche, d, { recursive: true });
      for (const [rel, contenu] of Object.entries(ecrits)) {
        fs.mkdirSync(path.dirname(path.join(d, rel)), { recursive: true });
        fs.writeFileSync(path.join(d, rel), contenu);
      }
      if (mutant) muter(d, mutant);
      const r = spawnSync(process.execPath, [...lesCommuns.bacASable(d), '--test', '--test-reporter=tap', ...tests], { cwd: d, env: lesCommuns.envBac(d), encoding: 'utf8', timeout: 60000 });
      return { ok: r.status === 0, sortie: `${r.stdout || ''}${r.stderr || ''}` };
    } finally { fs.rmSync(d, { recursive: true, force: true }); }
  };
  const juste = un(null);
  return { vert: juste.ok, sortie: juste.ok ? '' : juste.sortie.slice(-1500), mutants: cas.mutants.map((m) => ({ quoi: m.quoi, tue: !un(m).ok })) };
}

function erreursDuCas(nom, { estSensible = null } = {}) {
  let c;
  try { c = lireCas(nom); } catch (err) { return [`cas illisible : ${err.message}`]; }
  const e = erreursCommunes({ nom, description: c.description, arbres: { 'de la base': c.base, 'de la branche': c.branche, 'idéal': c.ideal }, estSensible });
  if (!c.attendu) e.push('attendu.md vide');
  if (c.mutants.length < 2) e.push('moins de deux mutants');
  const existants = Object.fromEntries(Object.entries(fichiersDe(c.branche)).filter(([f]) => f.startsWith('test/')));
  const avant = jouerTests(c, existants);
  if (!avant.vert) e.push('les tests existants ne passent pas sur la branche');
  if (avant.mutants.some((m) => m.tue)) e.push('un test existant voit déjà un mutant : rien à écrire');
  const ideal = jouerTests(c, fichiersDe(c.ideal));
  if (!ideal.vert) e.push(`les tests idéaux ne passent pas sur la branche : ${ideal.sortie.slice(0, 300)}`);
  for (const m of ideal.mutants) if (!m.tue) e.push(`les tests idéaux ne voient pas le mutant « ${m.quoi} »`);
  return e;
}

module.exports = { RACINE, DOSSIER_CAS, nomsDesCas, lireCas, fichiersDe, jouerTests, erreursDuCas };
