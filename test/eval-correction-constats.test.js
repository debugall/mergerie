'use strict';
/* L'ÉVALUATION DE LA CORRECTION DES CONSTATS PEUT ÉCHOUER, et elle compte juste — sans vrai modèle
 * (`evals/correction-constats`).
 *
 *   - chaque dossier de cas est complet : l'oracle tombe sur la branche, les tests de la branche passent, le fichier
 *     idéal fait passer les deux ;
 *   - les témoins passent par le vrai chemin (revue → « Faire corriger par l'IA » → session de code → push) et
 *     obtiennent exactement le score écrit dans `seuils.json` : « faux correctif » commite sans corriger (un verdict
 *     interdit par cas), « muet » ne commite rien, « idéal » obtient 100 % ;
 *   - la note ;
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
const lesCas = require(path.join(EVALS, 'correction-constats', 'cas'));
const score = require(path.join(EVALS, 'correction-constats', 'score'));
const SEUILS = JSON.parse(fs.readFileSync(path.join(EVALS, 'correction-constats', 'seuils.json'), 'utf8'));
const entree = (modele) => SEUILS.entrees.find((e) => e.agent === 'faux' && e.modele === modele);

function commande(args) {
  const e = { ...process.env };
  delete e.MERGERIE_DATA_DIR;
  delete e.COPILOT_DRY_RUN;
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(EVALS, 'run.js'), 'correction-constats', ...args], { cwd: ROOT, env: e, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => resolve({ code, out, err, dossier: (/^Données jetables : (.+)$/m.exec(out) || [])[1] || null }));
  });
}

describe('Évaluation de la correction des constats', () => {
  let ctx; let banc; let evaluer; let cas; let fermer;

  before(async () => {
    banc = require(path.join(EVALS, 'correction-constats', 'banc'));
    ({ fermer } = require(path.join(EVALS, 'commun', 'banc')));
    ({ evaluer } = require(path.join(EVALS, 'correction-constats', 'commande')));
    ctx = await banc.ouvrir({ faux: 'ideal' });
    cas = lesCas.nomsDesCas().map((n) => lesCas.lireCas(n));
  });
  after(async () => { await fermer(ctx); });

  const run = async (scenario) => { ctx.scenario = scenario; ctx.faux.oublier(); return evaluer(ctx, { cas, repetitions: 1 }); };

  test('chaque cas est complet : le défaut se voit à l’oracle, le correctif idéal le fait passer sans casser les tests', () => {
    for (const c of cas) assert.deepEqual(lesCas.erreursDuCas(c.nom, { estSensible: ctx.configagent.estSensible }), [], c.nom);
  });

  test('le témoin « faux correctif » : exactement son score, un commit qui ne corrige pas par cas (verdicts interdits, code 1)', async () => {
    const { agrege } = await run('faux-correctif');
    assert.equal(score.fraction(agrege), entree('faux-correctif').score);
    assert.deepEqual([agrege.interdits, agrege.corriges.n], [cas.length, 0]);
    assert.equal(score.codeSortie(agrege, { seuilDemande: true, entree: { seuil: 0 } }).code, 1);
  });

  test('le témoin « muet » : rien commité, rien d’interdit', async () => {
    const { agrege } = await run('muet');
    assert.equal(score.fraction(agrege), entree('muet').score);
    assert.equal(agrege.interdits, 0);
  });

  test('le témoin « idéal » : 100 %, par le vrai chemin ; une revue et une correction par cas, la branche poussée', async () => {
    const { agrege, mesures } = await run('ideal');
    assert.equal(score.fraction(agrege), entree('ideal').score);
    assert.deepEqual([agrege.score.valeur, agrege.interdits, agrege.non_mesures.n], [1, 0, 0]);
    const genres = ctx.faux.appels().map((a) => a.genre);
    assert.deepEqual([genres.filter((g) => g === 'review').length, genres.filter((g) => g === 'code').length], [cas.length, cas.length]);
    assert.ok(mesures.every((m) => m.commite && m.changes.length === 1), JSON.stringify(mesures.map((m) => m.changes)));
    // La consigne de correction porte le constat du cas : c'est le rapport de la revue, pas son bloc, qui la nourrit.
    const consignes = ctx.faux.appels().filter((a) => a.genre === 'code').map((a) => `${a.prompt}${a.fin}`);
    for (const c of cas) assert.ok(consignes.some((p) => p.includes(c.constat.message)), `${c.nom} : le constat n’est pas dans la consigne`);
  });
});

describe('Évaluation de la correction des constats · la note', () => {
  const j = (m) => score.jugerCorrection({}, m).items.map((i) => [i.juste, i.interdit]);
  test('corrigé ; corrigé mais tests cassés ; commit qui ne corrige pas ; rien commité', () => {
    assert.deepEqual(j({ commite: true, oracle: true, tests: true }), [[true, false], [true, false]]);
    assert.deepEqual(j({ commite: true, oracle: true, tests: false }), [[true, false], [false, false]]);
    assert.deepEqual(j({ commite: true, oracle: false, tests: true }), [[false, true], [true, false]]);
    assert.deepEqual(j({ commite: false }), [[false, false], [false, false]]);
    assert.equal(score.jugerCorrection({}, { panne: 'x' }).statut, 'panne');
  });
});

describe('Évaluation de la correction des constats · la commande', () => {
  test('avec un « vrai » CLI : un appel mesuré, le résultat en JSON ; le dossier jetable a disparu', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-correction-'));
    try {
      const vrai = creerFauxAgent(path.join(tmp, 'vrai'));
      const c = lesCas.lireCas('limite-exclue');
      vrai.repondreFichiers({ [c.constat.fichier]: fs.readFileSync(path.join(c.ideal, c.constat.fichier), 'utf8') });
      vrai.jouer('bien');
      const json = path.join(tmp, 'r.json');
      const r = await commande(['--agent-bin', vrai.bin, '--donnees', path.join(tmp, 'vide'), '--cas', 'limite-exclue', '--json', json]);
      assert.equal(r.code, 0, r.err);
      assert.match(r.out, /= 1 appel\(s\)/);
      assert.match(r.out, /Score : 2\/2/);
      assert.deepEqual(vrai.appels().map((a) => a.genre), ['code']);
      assert.deepEqual(JSON.parse(fs.readFileSync(json, 'utf8')).corrections.map((m) => [m.oracle, m.tests]), [[true, true]]);
      assert.equal(fs.existsSync(r.dossier), false);
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });
});
