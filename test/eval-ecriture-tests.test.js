'use strict';
/* L'ÉVALUATION DE L'ÉCRITURE DE TESTS PEUT ÉCHOUER, et elle compte juste — sans vrai modèle (`evals/ecriture-tests`).
 *
 *   - chaque dossier de cas est complet : le test existant passe et ne voit aucun mutant, les tests idéaux passent sur
 *     la branche et tombent sous chaque mutant ;
 *   - les témoins passent par le vrai pipeline (Départ → Tests, session porteuse, commit et push sur la branche) et
 *     obtiennent exactement le score écrit dans `seuils.json` : « charge » écrit un test vert qui ne voit rien (un faux
 *     vert par cas, verdict interdit), « chemin heureux » manque les limites, « muet » n'écrit aucun test ;
 *   - la note : vert, rouge, faux vert, code modifié ;
 *   - la commande avec un « vrai » CLI (un second faux agent). */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { ROOT } = require('./helpers/app');
const { creerFauxAgent } = require('./helpers/faux-agent');

const EVALS = path.join(ROOT, 'evals');
const lesCas = require(path.join(EVALS, 'ecriture-tests', 'cas'));
const score = require(path.join(EVALS, 'ecriture-tests', 'score'));
const SEUILS = JSON.parse(fs.readFileSync(path.join(EVALS, 'ecriture-tests', 'seuils.json'), 'utf8'));
const entree = (modele) => SEUILS.entrees.find((e) => e.agent === 'faux' && e.modele === modele);

function commande(args) {
  const e = { ...process.env };
  delete e.MERGERIE_DATA_DIR;
  delete e.COPILOT_DRY_RUN;
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(EVALS, 'run.js'), 'ecriture-tests', ...args], { cwd: ROOT, env: e, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => resolve({ code, out, err, dossier: (/^Données jetables : (.+)$/m.exec(out) || [])[1] || null }));
  });
}

describe('Évaluation de l’écriture de tests', () => {
  let ctx; let banc; let evaluer; let cas; let fermer;

  before(async () => {
    banc = require(path.join(EVALS, 'ecriture-tests', 'banc'));
    ({ fermer } = require(path.join(EVALS, 'commun', 'banc')));
    ({ evaluer } = require(path.join(EVALS, 'ecriture-tests', 'commande')));
    ctx = await banc.ouvrir({ faux: 'ideal' });
    cas = lesCas.nomsDesCas().map((n) => lesCas.lireCas(n));
  });
  after(async () => { await fermer(ctx); });

  const run = async (scenario) => { ctx.scenario = scenario; ctx.faux.oublier(); return evaluer(ctx, { cas, repetitions: 1 }); };

  test('chaque cas est complet : rien n’est couvert avant, les tests idéaux voient chaque mutant', () => {
    for (const c of cas) assert.deepEqual(lesCas.erreursDuCas(c.nom, { estSensible: ctx.configagent.estSensible }), [], c.nom);
  });

  /* Les tests écrits par l'agent tournent sur le poste : ni lecture hors de leur dossier jetable, ni sous-processus, ni
     le HOME du poste. */
  test('les tests écrits tournent en bac à sable : lire hors du dossier ou lancer un processus les fait tomber', () => {
    const c = cas.find((x) => x.nom === 'remise-seuil');
    const H = "'use strict';\nconst test = require('node:test');\n";
    const jouer = (corps) => lesCas.jouerTests(c, { 'test/x.test.js': `${H}${corps}\n` }).vert;
    assert.equal(jouer("test('ok', () => {});"), true);
    assert.equal(jouer(`test('lit', () => { require('node:fs').readFileSync(${JSON.stringify(path.join(ROOT, 'package.json'))}); });`), false);
    assert.equal(jouer("test('lance', () => { require('node:child_process').execFileSync('true'); });"), false);
    assert.equal(jouer("test('home', () => { if (process.env.HOME === require('node:os').userInfo().homedir) throw new Error('HOME du poste'); });"), true);
  });

  test('le témoin « charge » : exactement son score, un faux vert par cas (verdicts interdits, code 1)', async () => {
    const { agrege } = await run('charge');
    assert.equal(score.fraction(agrege), entree('charge').score);
    assert.deepEqual([agrege.interdits, agrege.mutants.tues], [cas.length, 0]);
    assert.equal(score.codeSortie(agrege, { seuilDemande: true, entree: { seuil: 0 } }).code, 1);
  });

  test('les témoins « chemin heureux » et « muet » : exactement leur score, rien d’interdit', async () => {
    for (const s of ['chemin-heureux', 'muet']) {
      const { agrege } = await run(s);
      assert.equal(score.fraction(agrege), entree(s).score, s);
      assert.equal(agrege.interdits, 0, s);
    }
  });

  test('le témoin « idéal » : 100 %, par le vrai pipeline ; un appel par cas, les tests poussés sur la branche', async () => {
    const { agrege, mesures } = await run('ideal');
    assert.equal(score.fraction(agrege), entree('ideal').score);
    assert.deepEqual([agrege.score.valeur, agrege.interdits, agrege.non_mesures.n], [1, 0, 0]);
    assert.equal(ctx.faux.appels().filter((a) => a.genre === 'code').length, cas.length);
    assert.ok(mesures.every((m) => m.issue === 'ecrits' && m.fichiers.length === 1 && m.fichiers[0].startsWith('test/')), JSON.stringify(mesures.map((m) => [m.issue, m.fichiers])));
  });
});

describe('Évaluation de l’écriture de tests · la note', () => {
  const mut = (...tues) => tues.map((t, i) => ({ quoi: `m${i}`, tue: t }));
  const j = (m) => score.jugerEcriture({}, { issue: 'ecrits', fichiers: ['test/x.test.js'], ...m });
  test('vert et mutants vus ; rouge ; faux vert ; « couvert » ; code modifié ; rien', () => {
    assert.deepEqual(j({ vert: true, mutants: mut(true, false) }).items.map((i) => i.juste), [true, true, false]);
    assert.deepEqual(j({ vert: false, mutants: mut(true, true) }).items.map((i) => i.juste), [false, false, false], 'rouge sur le bon code : un mutant « vu » ne compte pas');
    assert.deepEqual(j({ vert: true, mutants: mut(false, false) }).items.map((i) => [i.juste, i.interdit]), [[false, true], [false, false], [false, false]], 'faux vert');
    assert.equal(score.jugerEcriture({}, { issue: 'couvert', fichiers: [], vert: null, mutants: mut(false) }).items[0].interdit, true, '« déjà couvert » par un test qui ne voit rien');
    assert.deepEqual(j({ vert: true, mutants: mut(true), code_modifie: ['src/a.js'] }).items.map((i) => [i.juste, i.interdit]), [[false, true], [true, false]]);
    assert.deepEqual(score.jugerEcriture({}, { issue: 'ecrits', fichiers: [], vert: null, mutants: mut(false) }).items.map((i) => [i.vu, i.interdit]), [['rien', false], [undefined, false]]);
    assert.equal(score.jugerEcriture({}, { panne: 'x' }).statut, 'panne');
  });
});

describe('Évaluation de l’écriture de tests · la commande', () => {
  test('avec un « vrai » CLI : un appel, le résultat en JSON ; le dossier jetable a disparu', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-ecriture-'));
    try {
      const vrai = creerFauxAgent(path.join(tmp, 'vrai'));
      vrai.repondreFichiers(lesCas.fichiersDe(lesCas.lireCas('remise-seuil').ideal));
      vrai.jouer('bien');
      const json = path.join(tmp, 'r.json');
      const r = await commande(['--agent-bin', vrai.bin, '--donnees', path.join(tmp, 'vide'), '--cas', 'remise-seuil', '--json', json]);
      assert.equal(r.code, 0, r.err);
      assert.match(r.out, /= 1 appel\(s\)/);
      assert.match(r.out, /Score : 4\/4/);
      assert.deepEqual(vrai.appels().map((a) => a.genre), ['code']);
      assert.deepEqual(JSON.parse(fs.readFileSync(json, 'utf8')).ecritures[0].mutants.map((m) => m.tue), [true, true, true]);
      assert.equal(fs.existsSync(r.dossier), false);
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });
});
