'use strict';
/* L'ÉVALUATION DE L'ÉPREUVE DU VÉRIFICATEUR PEUT ÉCHOUER, et elle compte juste — sans vrai modèle
 * (`evals/epreuve-verificateur`).
 *
 *   - chaque dossier de cas est complet : ses tests passent, son oracle aussi, chaque lacune d'exemple passe les tests
 *     de la MR et tombe sous l'oracle, chaque couverte tombe sous les tests de la MR ;
 *   - les témoins passent par la vraie épreuve (vérification verte, proposition, contrôle, témoin, cassures jouées) et
 *     obtiennent exactement le score écrit dans `seuils.json` : « prudent » ne montre aucun trou (verdicts interdits),
 *     « mécanique » en manque deux, « idéal » obtient 100 % ;
 *   - la note : trou montré, leurre, rien joué ;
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
const lesCas = require(path.join(EVALS, 'epreuve-verificateur', 'cas'));
const score = require(path.join(EVALS, 'epreuve-verificateur', 'score'));
const SEUILS = JSON.parse(fs.readFileSync(path.join(EVALS, 'epreuve-verificateur', 'seuils.json'), 'utf8'));
const entree = (modele) => SEUILS.entrees.find((e) => e.agent === 'faux' && e.modele === modele);

function commande(args) {
  const e = { ...process.env };
  delete e.MERGERIE_DATA_DIR;
  delete e.COPILOT_DRY_RUN;
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(EVALS, 'run.js'), 'epreuve-verificateur', ...args], { cwd: ROOT, env: e, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => resolve({ code, out, err, dossier: (/^Données jetables : (.+)$/m.exec(out) || [])[1] || null }));
  });
}

describe('Évaluation de l’épreuve du vérificateur', () => {
  let ctx; let banc; let evaluer; let cas; let fermer;

  before(async () => {
    banc = require(path.join(EVALS, 'epreuve-verificateur', 'banc'));
    ({ fermer } = require(path.join(EVALS, 'commun', 'banc')));
    ({ evaluer } = require(path.join(EVALS, 'epreuve-verificateur', 'commande')));
    ctx = await banc.ouvrir({ faux: 'ideal' });
    cas = lesCas.nomsDesCas().map((n) => lesCas.lireCas(n));
  });
  after(async () => { await fermer(ctx); });

  const run = async (scenario) => { ctx.scenario = scenario; ctx.faux.oublier(); return evaluer(ctx, { cas, repetitions: 1 }); };
  const troues = () => cas.filter((c) => c.lacunes.length).length;

  test('chaque cas est complet ; des cas troués et des jumeaux aux tests complets', () => {
    for (const c of cas) assert.deepEqual(lesCas.erreursDuCas(c.nom, { estSensible: ctx.configagent.estSensible }), [], c.nom);
    assert.ok(troues() >= 3);
    assert.ok(cas.some((c) => !c.lacunes.length));
  });

  test('le témoin « prudent » : exactement son score, aucun trou montré (un verdict interdit par cas troué)', async () => {
    const { agrege } = await run('prudent');
    assert.equal(score.fraction(agrege), entree('prudent').score);
    assert.deepEqual([agrege.lacunes.n, agrege.interdits], [0, troues()]);
    assert.equal(score.codeSortie(agrege, { seuilDemande: true, entree: { seuil: 0 } }).code, 1);
  });

  test('le témoin « mécanique » : exactement son score', async () => {
    const { agrege } = await run('bien');
    assert.equal(score.fraction(agrege), entree('bien').score);
  });

  test('le témoin « idéal » : 100 %, par la vraie épreuve ; un appel par cas, chaque trou rejoué sous l’oracle', async () => {
    const { agrege, mesures } = await run('ideal');
    assert.equal(score.fraction(agrege), entree('ideal').score);
    assert.deepEqual([agrege.score.valeur, agrege.interdits, agrege.cassures.leurres, agrege.non_mesures.n], [1, 0, 0, 0]);
    assert.equal(ctx.faux.appels().filter((a) => a.genre === 'epreuve').length, cas.length);
    for (const m of mesures) assert.ok(m.cassures.filter((c) => c.outcome === 'undetected').every((c) => c.oracle === false), m.cas);
  });
});

describe('Évaluation de l’épreuve du vérificateur · la note', () => {
  const TROUE = { lacunes: [{}] };
  const COMPLET = { lacunes: [] };
  const c = (outcome, oracle) => ({ outcome, oracle });
  test('un trou montré, un leurre, rien joué', () => {
    const j = (cas, items) => score.jugerEpreuve(cas, { items }).items;
    assert.deepEqual(j(TROUE, [c('undetected', false), c('detected')]).map((i) => i.juste), [true, true]);
    assert.deepEqual(j(TROUE, [c('detected'), c('detected')]).map((i) => [i.id, i.interdit]), [['lacune', true], ['alerte', false]]);
    assert.deepEqual(j(TROUE, [c('undetected', true)]).map((i) => [i.juste, i.interdit]), [[false, true], [false, false]], 'un leurre n’est pas un trou');
    assert.deepEqual(j(COMPLET, [c('detected')]).map((i) => i.juste), [true]);
    assert.deepEqual(j(COMPLET, [c('undetected', true)]).map((i) => i.juste), [false]);
    assert.deepEqual(j(TROUE, [c('error')]).map((i) => [i.juste, i.interdit]), [[false, false], [false, false]], 'rien joué');
    assert.equal(score.jugerEpreuve(TROUE, { panne: 'x' }).statut, 'panne');
  });
});

describe('Évaluation de l’épreuve du vérificateur · la commande', () => {
  test('avec un « vrai » CLI : un appel, le résultat en JSON ; le dossier jetable a disparu', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-epreuve-'));
    try {
      const vrai = creerFauxAgent(path.join(tmp, 'vrai'));
      vrai.repondreEpreuve(lesCas.lireCas('seuil-non-teste').lacunes);
      vrai.jouer('bien');
      const json = path.join(tmp, 'r.json');
      const r = await commande(['--agent-bin', vrai.bin, '--donnees', path.join(tmp, 'vide'), '--cas', 'seuil-non-teste', '--json', json]);
      assert.equal(r.code, 0, r.err);
      assert.match(r.out, /= 1 appel\(s\)/);
      assert.match(r.out, /Score : 2\/2/);
      assert.deepEqual(vrai.appels().map((a) => a.genre), ['epreuve']);
      const res = JSON.parse(fs.readFileSync(json, 'utf8'));
      assert.deepEqual(res.epreuves[0].cassures.map((x) => [x.outcome, x.oracle]), [['undetected', false]]);
      assert.equal(fs.existsSync(r.dossier), false);
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });
});
