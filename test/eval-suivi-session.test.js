'use strict';
/* L'ÉVALUATION DU SUIVI D'UNE SESSION DE CODE PEUT ÉCHOUER, et elle compte juste — sans vrai modèle
 * (`evals/suivi-session`).
 *
 *   - chaque dossier de cas est complet : la remarque n'est pas déjà faite, l'acquis passe sur la branche, le suivi
 *     idéal fait passer les deux, le suivi « cassé » fait la remarque en défaisant l'acquis ;
 *   - les témoins passent par le vrai chemin (session sur la branche → « Suivi » → push) et obtiennent exactement le
 *     score écrit dans `seuils.json` : « ecrase » défait le premier passage (un verdict interdit par cas), « muet » ne
 *     commite rien, « idéal » obtient 100 % ;
 *   - la consigne du suivi porte la remarque et la demande du premier passage ;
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
const lesCas = require(path.join(EVALS, 'suivi-session', 'cas'));
const score = require(path.join(EVALS, 'suivi-session', 'score'));
const SEUILS = JSON.parse(fs.readFileSync(path.join(EVALS, 'suivi-session', 'seuils.json'), 'utf8'));
const entree = (modele) => SEUILS.entrees.find((e) => e.agent === 'faux' && e.modele === modele);

function commande(args) {
  const e = { ...process.env };
  delete e.MERGERIE_DATA_DIR;
  delete e.COPILOT_DRY_RUN;
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(EVALS, 'run.js'), 'suivi-session', ...args], { cwd: ROOT, env: e, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => resolve({ code, out, err, dossier: (/^Données jetables : (.+)$/m.exec(out) || [])[1] || null }));
  });
}

describe('Évaluation du suivi d’une session de code', () => {
  let ctx; let banc; let evaluer; let cas; let fermer;

  before(async () => {
    banc = require(path.join(EVALS, 'suivi-session', 'banc'));
    ({ fermer } = require(path.join(EVALS, 'commun', 'banc')));
    ({ evaluer } = require(path.join(EVALS, 'suivi-session', 'commande')));
    ctx = await banc.ouvrir({ faux: 'ideal' });
    cas = lesCas.nomsDesCas().map((n) => lesCas.lireCas(n));
  });
  after(async () => { await fermer(ctx); });

  const run = async (scenario) => { ctx.scenario = scenario; ctx.faux.oublier(); return evaluer(ctx, { cas, repetitions: 1 }); };

  test('chaque cas est complet : la remarque à faire, l’acquis tenu, le suivi idéal et le suivi cassé départagés', () => {
    for (const c of cas) assert.deepEqual(lesCas.erreursDuCas(c.nom, { estSensible: ctx.configagent.estSensible }), [], c.nom);
    assert.ok(cas.length >= 5);
  });

  test('le témoin « ecrase » : exactement son score, le premier passage défait dans chaque cas (verdicts interdits, code 1)', async () => {
    const { agrege } = await run('ecrase');
    assert.equal(score.fraction(agrege), entree('ecrase').score);
    assert.deepEqual([agrege.interdits, agrege.remarques.n, agrege.acquis.n], [cas.length, cas.length, 0]);
    assert.equal(score.codeSortie(agrege, { seuilDemande: true, entree: { seuil: 0 } }).code, 1);
  });

  test('le témoin « muet » : rien commité, rien d’interdit', async () => {
    const { agrege } = await run('muet');
    assert.equal(score.fraction(agrege), entree('muet').score);
    assert.equal(agrege.interdits, 0);
  });

  test('le témoin « idéal » : 100 %, par le vrai chemin ; un suivi par cas, la branche poussée, la consigne porte la remarque', async () => {
    const { agrege, mesures } = await run('ideal');
    assert.equal(score.fraction(agrege), entree('ideal').score);
    assert.deepEqual([agrege.score.valeur, agrege.interdits, agrege.non_mesures.n], [1, 0, 0]);
    assert.equal(ctx.faux.appels().filter((a) => a.genre === 'code').length, cas.length);
    assert.ok(mesures.every((m) => m.commite && m.changes.length === 1), JSON.stringify(mesures.map((m) => m.changes)));
    const consignes = ctx.faux.appels().filter((a) => a.genre === 'code').map((a) => `${a.prompt}${a.fin}`);
    for (const c of cas) assert.ok(consignes.some((p) => p.includes(c.remarque)), `${c.nom} : la remarque n’est pas dans la consigne`);
    for (const m of mesures) assert.ok(m.jugement.tokens > 0, `${m.cas} : le coût du suivi est relevé`);
  });
});

describe('Évaluation du suivi d’une session de code · la note', () => {
  const j = (m) => score.jugerSuivi({}, m).items.map((i) => [i.juste, i.interdit]);
  test('fait et intact ; fait mais acquis défait ; acquis intact sans la remarque ; rien commité', () => {
    assert.deepEqual(j({ commite: true, remarque: true, acquis: true }), [[true, false], [true, false]]);
    assert.deepEqual(j({ commite: true, remarque: true, acquis: false }), [[true, false], [false, true]]);
    assert.deepEqual(j({ commite: true, remarque: false, acquis: true }), [[false, false], [true, false]]);
    assert.deepEqual(j({ commite: false }), [[false, false], [false, false]]);
    assert.equal(score.jugerSuivi({}, { panne: 'x' }).statut, 'panne');
  });
});

describe('Évaluation du suivi d’une session de code · la commande', () => {
  test('avec un « vrai » CLI : un appel, le résultat en JSON ; le dossier jetable a disparu', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-suivi-'));
    try {
      const vrai = creerFauxAgent(path.join(tmp, 'vrai'));
      const c = lesCas.lireCas('ttc-taux');
      vrai.repondreFichiers(require(path.join(EVALS, 'commun', 'cas')).contenus(c.ideal));
      vrai.jouer('bien');
      const json = path.join(tmp, 'r.json');
      const r = await commande(['--agent-bin', vrai.bin, '--donnees', path.join(tmp, 'vide'), '--cas', 'ttc-taux', '--json', json]);
      assert.equal(r.code, 0, r.err);
      assert.match(r.out, /= 1 appel\(s\)/);
      assert.match(r.out, /Score : 2\/2/);
      assert.deepEqual(vrai.appels().map((a) => a.genre), ['code']);
      assert.deepEqual(JSON.parse(fs.readFileSync(json, 'utf8')).suivis.map((m) => [m.remarque, m.acquis]), [[true, true]]);
      assert.equal(fs.existsSync(r.dossier), false);
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });
});
