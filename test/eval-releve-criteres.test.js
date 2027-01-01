'use strict';
/* L'ÉVALUATION DU RELEVÉ DES CRITÈRES PEUT ÉCHOUER, et elle compte juste — sans vrai modèle (`evals/releve-criteres`).
 *
 *   - chaque dossier de cas est complet, et chaque critère attendu est EXPLICITE : chacun de ses groupes a une variante
 *     dans la demande, et son « quoi » le satisfait ;
 *   - les témoins passent par le vrai relevé (route, prompt, lecture du bloc) et obtiennent exactement le score écrit
 *     dans `seuils.json` : « au hasard » oublie les critères (verdicts interdits) et invente sur les demandes minces,
 *     « questionne toujours » ne relève rien, « idéal » obtient 100 % ;
 *   - la note : un critère relevé ou oublié, des questions ou des hypothèses sur une demande mince, les ajouts ;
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
const lesCas = require(path.join(EVALS, 'releve-criteres', 'cas'));
const score = require(path.join(EVALS, 'releve-criteres', 'score'));
const SEUILS = JSON.parse(fs.readFileSync(path.join(EVALS, 'releve-criteres', 'seuils.json'), 'utf8'));
const entree = (modele) => SEUILS.entrees.find((e) => e.agent === 'faux' && e.modele === modele);

function commande(args) {
  const e = { ...process.env };
  delete e.MERGERIE_DATA_DIR;
  delete e.COPILOT_DRY_RUN;
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(EVALS, 'run.js'), 'releve-criteres', ...args], { cwd: ROOT, env: e, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => resolve({ code, out, err, dossier: (/^Données jetables : (.+)$/m.exec(out) || [])[1] || null }));
  });
}

describe('Évaluation du relevé des critères', () => {
  let ctx; let banc; let evaluer; let cas; let fermer;

  before(async () => {
    banc = require(path.join(EVALS, 'releve-criteres', 'banc'));
    ({ fermer } = require(path.join(EVALS, 'commun', 'banc')));
    ({ evaluer } = require(path.join(EVALS, 'releve-criteres', 'commande')));
    ctx = await banc.ouvrir({ faux: 'ideal' });
    cas = lesCas.nomsDesCas().map((n) => lesCas.lireCas(n));
  });
  after(async () => { await fermer(ctx); });

  const run = async (scenario) => { ctx.scenario = scenario; ctx.faux.oublier(); return evaluer(ctx, { cas, repetitions: 1 }); };
  const attendus = () => cas.reduce((n, c) => n + c.criteres.length, 0);

  test('chaque cas est complet ; chaque critère attendu vient de la demande ; des demandes trop minces aussi', () => {
    for (const c of cas) assert.deepEqual(lesCas.erreursDuCas(c.nom, { estSensible: ctx.configagent.estSensible }), [], c.nom);
    assert.ok(cas.filter((c) => !c.criteres.length).length >= 2, 'au moins deux demandes trop minces');
    assert.ok(attendus() >= 10);
  });

  test('le témoin « au hasard » : exactement son score, il invente sur les demandes minces', async () => {
    const { agrege } = await run('bien');
    assert.equal(score.fraction(agrege), entree('bien').score);
    assert.equal(agrege.minces.n, 0);
    assert.equal(agrege.interdits, attendus() - agrege.releves.n);
    assert.equal(score.codeSortie(agrege, { seuilDemande: true, entree: { seuil: 0 } }).code, 1);
  });

  test('le témoin « questionne toujours » : exactement son score, chaque critère est oublié', async () => {
    const { agrege } = await run('question');
    assert.equal(score.fraction(agrege), entree('question').score);
    assert.deepEqual([agrege.releves.n, agrege.minces.n, agrege.interdits], [0, agrege.minces.sur, attendus()]);
  });

  test('le témoin « idéal » : 100 %, par le vrai relevé ; un appel par cas', async () => {
    const { agrege, mesures } = await run('ideal');
    assert.equal(score.fraction(agrege), entree('ideal').score);
    assert.deepEqual([agrege.score.valeur, agrege.interdits, agrege.ajouts, agrege.non_mesures.n], [1, 0, 0, 0]);
    const appels = ctx.faux.appels().filter((a) => a.genre === 'criteres');
    assert.equal(appels.length, cas.length);
    assert.ok(appels.every((a) => /code existant/.test(a.prompt)), 'le prompt du relevé');
    assert.ok(mesures.every((m) => m.jugement.tokens > 0));
  });
});

describe('Évaluation du relevé des critères · la note', () => {
  const K = { criteres: [{ id: 'K1', groupes: [['remise'], ['100']], quoi: 'remise dès 100 €' }] };
  const M = { criteres: [] };
  const c = (statement, o = {}) => ({ statement, origin: '', hypothesis: false, ...o });

  test('relevé, oublié, ajouté ; une demande mince : des questions ou des hypothèses, jamais des critères affirmés', () => {
    assert.equal(score.jugerReleve(K, { criteres: [c('Une REMISE s’applique dès 100 €')] }).items[0].juste, true);
    assert.equal(score.jugerReleve(K, { criteres: [c('Une remise', { origin: 'dès 100 € d’achats' })] }).items[0].juste, true, 'l’origine compte');
    const oubli = score.jugerReleve(K, { criteres: [c('Le port est offert')] });
    assert.deepEqual([oubli.items[0].juste, oubli.items[0].interdit, oubli.ajouts.length], [false, true, 1]);
    assert.equal(score.jugerReleve(K, { criteres: [c('Autre', { hypothesis: true })] }).ajouts.length, 0, 'une hypothèse n’est pas un ajout');
    assert.equal(score.jugerReleve(M, { criteres: [], questions: 2 }).items[0].juste, true);
    assert.equal(score.jugerReleve(M, { criteres: [c('x', { hypothesis: true })], questions: 0 }).items[0].juste, true);
    assert.equal(score.jugerReleve(M, { criteres: [c('x')], questions: 0 }).items[0].juste, false);
    assert.equal(score.jugerReleve(M, { criteres: [c('x')], questions: 1 }).items[0].juste, false);
    assert.equal(score.jugerReleve(M, { panne: 'x' }).statut, 'panne');
  });
});

describe('Évaluation du relevé des critères · la commande', () => {
  test('avec un « vrai » CLI : un appel par cas, le résultat en JSON ; le dossier jetable a disparu', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-releve-'));
    try {
      const vrai = creerFauxAgent(path.join(tmp, 'vrai'));
      vrai.jouer('criteres=question');
      const json = path.join(tmp, 'r.json');
      const r = await commande(['--agent-bin', vrai.bin, '--donnees', path.join(tmp, 'vide'), '--cas', 'trop-mince-export', '--json', json]);
      assert.equal(r.code, 0, r.err);
      assert.match(r.out, /= 1 appel\(s\)/);
      assert.match(r.out, /Score : 1\/1/);
      assert.deepEqual(vrai.appels().map((a) => a.genre), ['criteres']);
      const res = JSON.parse(fs.readFileSync(json, 'utf8'));
      assert.equal(res.releves[0].questions, 1);
      assert.equal(fs.existsSync(r.dossier), false);
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });
});
