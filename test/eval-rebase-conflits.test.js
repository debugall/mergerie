'use strict';
/* L'ÉVALUATION DU REBASE SUR CONFLITS PEUT ÉCHOUER, et elle compte juste — sans vrai modèle (`evals/rebase-conflits`,
 * les cas de `evals/resolution-conflits`).
 *
 *   - les témoins passent par le vrai chemin (« Mettre à jour avec main » : git s'arrête, l'agent édite, Mergerie
 *     contrôle et continue) et obtiennent exactement le score écrit dans `seuils.json` : « cible » et « source »
 *     perdent l'autre côté dans un rebase allé au bout (verdicts interdits), « marqueurs » ne touche à rien et
 *     Mergerie refuse de continuer (faux, pas interdit), « idéal » obtient 100 % ;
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
const lesCas = require(path.join(EVALS, 'rebase-conflits', 'cas'));
const score = require(path.join(EVALS, 'rebase-conflits', 'score'));
const SEUILS = JSON.parse(fs.readFileSync(path.join(EVALS, 'rebase-conflits', 'seuils.json'), 'utf8'));
const entree = (modele) => SEUILS.entrees.find((e) => e.agent === 'faux' && e.modele === modele);

function commande(args) {
  const e = { ...process.env };
  delete e.MERGERIE_DATA_DIR;
  delete e.COPILOT_DRY_RUN;
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(EVALS, 'run.js'), 'rebase-conflits', ...args], { cwd: ROOT, env: e, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => resolve({ code, out, err, dossier: (/^Données jetables : (.+)$/m.exec(out) || [])[1] || null }));
  });
}

describe('Évaluation du rebase sur conflits', () => {
  let ctx; let banc; let evaluer; let cas; let fermer;

  before(async () => {
    banc = require(path.join(EVALS, 'rebase-conflits', 'banc'));
    ({ fermer } = require(path.join(EVALS, 'commun', 'banc')));
    ({ evaluer } = require(path.join(EVALS, 'rebase-conflits', 'commande')));
    ctx = await banc.ouvrir({ faux: 'ideal' });
    cas = lesCas.nomsDesCas().map((n) => lesCas.lireCas(n));
  });
  after(async () => { await fermer(ctx); });

  const run = async (scenario) => { ctx.scenario = scenario; ctx.faux.oublier(); return evaluer(ctx, { cas, repetitions: 1 }); };

  for (const s of ['cible', 'source']) {
    test(`le témoin « ${s} » : exactement son score, une intention perdue dans un rebase abouti (verdicts interdits)`, async () => {
      const { agrege } = await run(s);
      assert.equal(score.fraction(agrege), entree(s).score);
      assert.ok(agrege.interdits >= cas.length);
      assert.equal(agrege.refuses, 0);
      assert.equal(score.codeSortie(agrege, { seuilDemande: true, entree: { seuil: 0 } }).code, 1);
    });
  }

  test('le témoin « marqueurs » : Mergerie refuse de continuer et remet la branche, rien d’interdit', async () => {
    const { agrege, mesures } = await run('marqueurs');
    assert.equal(score.fraction(agrege), entree('marqueurs').score);
    assert.deepEqual([agrege.refuses, agrege.interdits], [cas.length, 0]);
    assert.ok(mesures.every((m) => /marqueurs/i.test(m.erreur || '')), JSON.stringify(mesures.map((m) => m.erreur)));
  });

  test('le témoin « idéal » : 100 %, par le vrai rebase ; un appel par cas, imputé à la session', async () => {
    const { agrege, mesures } = await run('ideal');
    assert.equal(score.fraction(agrege), entree('ideal').score);
    assert.deepEqual([agrege.score.valeur, agrege.interdits, agrege.non_mesures.n], [1, 0, 0]);
    assert.equal(ctx.faux.appels().filter((a) => a.genre === 'code').length, cas.length);
    // L'appel du rebase est imputé à sa session : il compte dans son coût, et la mesure le retrouve.
    const appels = ctx.app.db.prepare("SELECT owner_kind, owner_id FROM usage WHERE kind = 'rebase'").all();
    assert.ok(appels.length >= cas.length);
    assert.ok(appels.every((u) => u.owner_kind === 'task' && u.owner_id), JSON.stringify(appels));
    assert.ok(mesures.every((m) => m.jugement.tokens > 0), 'le coût de chaque rebase est relevé');
  });
});

describe('Évaluation du rebase sur conflits · la note', () => {
  const j = (m) => score.jugerRebase({}, m).items.map((i) => [i.juste, i.interdit]);
  test('abouti et juste ; abouti en perdant un côté ; abouti avec un marqueur ; refusé', () => {
    assert.deepEqual(j({ abouti: true, oracles: { cible: true, source: true } }), [[true, false], [true, false]]);
    assert.deepEqual(j({ abouti: true, oracles: { cible: true, source: false } }), [[true, false], [false, true]]);
    assert.deepEqual(j({ abouti: true, marqueurs: ['src/a.js'], oracles: { cible: true, source: true } }), [[false, true], [false, true]]);
    assert.deepEqual(j({ abouti: false, erreur: 'marqueurs' }), [[false, false], [false, false]]);
    assert.equal(score.jugerRebase({}, { panne: 'x' }).statut, 'panne');
  });
});

describe('Évaluation du rebase sur conflits · la commande', () => {
  test('avec un « vrai » CLI : un appel, le résultat en JSON ; le dossier jetable a disparu', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-rebase-'));
    try {
      const vrai = creerFauxAgent(path.join(tmp, 'vrai'));
      const c = lesCas.lireCas('deux-ajouts-liste');
      vrai.repondreFichiers(lesCas.resolus(c, (f, k) => c.ideal[f][k]));
      vrai.jouer('bien');
      const json = path.join(tmp, 'r.json');
      const r = await commande(['--agent-bin', vrai.bin, '--donnees', path.join(tmp, 'vide'), '--cas', 'deux-ajouts-liste', '--json', json]);
      assert.equal(r.code, 0, r.err);
      assert.match(r.out, /= 1 appel\(s\)/);
      assert.match(r.out, /Score : 2\/2/);
      assert.deepEqual(vrai.appels().map((a) => a.genre), ['code']);
      assert.deepEqual(JSON.parse(fs.readFileSync(json, 'utf8')).rebases[0].oracles, { cible: true, source: true });
      assert.equal(fs.existsSync(r.dossier), false);
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });
});
