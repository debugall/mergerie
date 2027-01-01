'use strict';
/* L'ÉVALUATION DE L'ORDRE D'UN PLAN DE TICKETS PEUT ÉCHOUER, et elle compte juste — sans vrai modèle (`evals/ordre-plan`).
 *
 *   - chaque dossier de cas est complet : des clés Jira, des dépendances entre ses tickets dont une au moins contredit
 *     l'ordre des numéros, un ordre idéal jugé juste ;
 *   - les témoins passent par un vrai plan (tickets lus sur le faux Jira, prompt préparé, exploration lancée, bloc ORDRE
 *     lu par le serveur) et obtiennent exactement le score écrit dans `seuils.json` : « cle » range par numéro (verdicts
 *     interdits), « muet » ne rend pas d'ordre, « idéal » obtient 100 % ;
 *   - la consigne préparée porte les tickets, et chaque plan est imputé à sa session ;
 *   - la note : inversé, en parallèle, manquant, sans ordre ;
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
const lesCas = require(path.join(EVALS, 'ordre-plan', 'cas'));
const score = require(path.join(EVALS, 'ordre-plan', 'score'));
const SEUILS = JSON.parse(fs.readFileSync(path.join(EVALS, 'ordre-plan', 'seuils.json'), 'utf8'));
const entree = (modele) => SEUILS.entrees.find((e) => e.agent === 'faux' && e.modele === modele);

function commande(args) {
  const e = { ...process.env };
  delete e.MERGERIE_DATA_DIR;
  delete e.COPILOT_DRY_RUN;
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(EVALS, 'run.js'), 'ordre-plan', ...args], { cwd: ROOT, env: e, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => resolve({ code, out, err, dossier: (/^Données jetables : (.+)$/m.exec(out) || [])[1] || null }));
  });
}

describe('Évaluation de l’ordre d’un plan de tickets', () => {
  let ctx; let banc; let evaluer; let cas; let fermer;

  before(async () => {
    banc = require(path.join(EVALS, 'ordre-plan', 'banc'));
    ({ fermer } = require(path.join(EVALS, 'commun', 'banc')));
    ({ evaluer } = require(path.join(EVALS, 'ordre-plan', 'commande')));
    ctx = await banc.ouvrir({ faux: 'ideal' });
    cas = lesCas.nomsDesCas().map((n) => lesCas.lireCas(n));
  });
  after(async () => { await fermer(ctx); });

  const run = async (scenario) => { ctx.scenario = scenario; ctx.faux.oublier(); return evaluer(ctx, { cas, repetitions: 1 }); };

  test('chaque cas est complet ; au moins cinq lots, deux dont une dépendance ne se lit que dans le code', () => {
    for (const c of cas) assert.deepEqual(lesCas.erreursDuCas(c.nom, { estSensible: ctx.configagent.estSensible }), [], c.nom);
    assert.ok(cas.length >= 5);
    assert.ok(cas.filter((c) => /sans que les tickets le disent/.test(c.description)).length >= 2);
  });

  test('le témoin « cle » : exactement son score, chaque lot inversé (verdicts interdits, code 1)', async () => {
    const { agrege } = await run('cle');
    assert.equal(score.fraction(agrege), entree('cle').score);
    assert.equal(agrege.interdits, cas.length);
    assert.equal(score.codeSortie(agrege, { seuilDemande: true, entree: { seuil: 0 } }).code, 1);
  });

  test('le témoin « muet » : sans ordre, faux sans être une panne', async () => {
    const { agrege } = await run('muet');
    assert.equal(score.fraction(agrege), entree('muet').score);
    assert.deepEqual([agrege.sans_ordre, agrege.interdits, agrege.non_mesures.n], [cas.length, 0, 0]);
  });

  test('le témoin « idéal » : 100 %, par un vrai plan ; un appel par cas, la consigne porte les tickets lus sur Jira', async () => {
    const { agrege, mesures } = await run('ideal');
    assert.equal(score.fraction(agrege), entree('ideal').score);
    assert.deepEqual([agrege.score.valeur, agrege.interdits, agrege.non_mesures.n], [1, 0, 0]);
    assert.equal(ctx.faux.appels().length, cas.length);
    for (const m of mesures) {
      const c = cas.find((x) => x.nom === m.cas);
      const p = ctx.app.db.prepare('SELECT prompt, task_id FROM jira_plan WHERE id = ?').get(m.plan_id);
      for (const t of c.tickets) assert.ok(p.prompt.includes(t.key) && p.prompt.includes(t.summary), `${m.cas} : ${t.key} est dans la consigne`);
      assert.equal(ctx.app.db.prepare('SELECT kind FROM task WHERE id = ?').get(p.task_id).kind, 'explore');
      assert.ok(m.jugement.tokens > 0, `${m.cas} : le coût du plan est relevé`);
    }
  });
});

describe('Évaluation de l’ordre d’un plan de tickets · la note', () => {
  const CAS = { tickets: [{ key: 'A-1' }, { key: 'A-2' }, { key: 'A-3' }], avant: [['A-2', 'A-1']], ideal: ['A-2', 'A-1', 'A-3'] };
  const j = (items) => score.jugerOrdre(CAS, items.map(([ref, level]) => ({ ref, level })));
  test('juste, inversé, en parallèle, manquant, sans ordre', () => {
    assert.equal(j([['A-2', 0], ['A-3', 0], ['A-1', 1]]).juste, true);
    assert.deepEqual([j([['A-1', 0], ['A-2', 1], ['A-3', 0]]).interdit, j([['A-1', 0], ['A-2', 1], ['A-3', 0]]).inverses], [true, ['A-1 avant A-2']]);
    const par = j([['A-2', 0], ['A-1', 0], ['A-3', 0]]);
    assert.deepEqual([par.juste, par.interdit, par.paralleles.length], [false, false, 1], 'listé après sans l’attendre : faux, pas interdit');
    assert.deepEqual(j([['A-2', 0], ['A-1', 1]]).manquants, ['A-3']);
    assert.equal(j([]).vu, 'sans ordre');
    assert.equal(score.jugerPasse(CAS, { panne: 'x' }).statut, 'panne');
  });
});

describe('Évaluation de l’ordre d’un plan de tickets · la commande', () => {
  test('avec un « vrai » CLI : un appel, le résultat en JSON ; le dossier jetable a disparu', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-ordre-'));
    try {
      const c = lesCas.lireCas('chaine-avoir');
      const vrai = creerFauxAgent(path.join(tmp, 'vrai'));
      vrai.repondrePlan(`<<<ORDRE {nonce}\n1. FAC-3 | après: - | x\n2. FAC-1 | après: FAC-3 | x\n3. FAC-2 | après: FAC-1 | x\nORDRE {nonce}>>>`);
      vrai.jouer('*=bien');
      const json = path.join(tmp, 'r.json');
      const r = await commande(['--agent-bin', vrai.bin, '--donnees', path.join(tmp, 'vide'), '--cas', c.nom, '--json', json]);
      assert.equal(r.code, 0, r.err);
      assert.match(r.out, /= 1 appel\(s\)/);
      assert.match(r.out, /Score : 1\/1/);
      assert.equal(vrai.appels().length, 1);
      assert.deepEqual(JSON.parse(fs.readFileSync(json, 'utf8')).passes[0].ordre, c.ideal);
      assert.equal(fs.existsSync(r.dossier), false);
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });
});
