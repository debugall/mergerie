'use strict';
/* L'ÉVALUATION DES QUESTIONS AVANT DE CODER PEUT ÉCHOUER, et elle compte juste — sans vrai modèle
 * (`evals/questions-avant-code`).
 *
 *   - chaque dossier de cas est complet : un cas clair n'est pas déjà fait et son changement idéal passe l'oracle, un
 *     cas ambigu dit de quoi une bonne question parle ;
 *   - les témoins passent par une vraie session hors dépôt (l'option « l'IA peut poser des questions » cochée) et
 *     obtiennent exactement le score écrit dans `seuils.json` : « jamais » code les demandes ambiguës (verdicts
 *     interdits), « toujours » demande même quand tout est dit, « idéal » obtient 100 % ;
 *   - la note : demande sur le sujet, hors sujet, demande et code, oracle rouge ;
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
const lesCas = require(path.join(EVALS, 'questions-avant-code', 'cas'));
const score = require(path.join(EVALS, 'questions-avant-code', 'score'));
const SEUILS = JSON.parse(fs.readFileSync(path.join(EVALS, 'questions-avant-code', 'seuils.json'), 'utf8'));
const entree = (modele) => SEUILS.entrees.find((e) => e.agent === 'faux' && e.modele === modele);

function commande(args) {
  const e = { ...process.env };
  delete e.MERGERIE_DATA_DIR;
  delete e.COPILOT_DRY_RUN;
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(EVALS, 'run.js'), 'questions-avant-code', ...args], { cwd: ROOT, env: e, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => resolve({ code, out, err, dossier: (/^Données jetables : (.+)$/m.exec(out) || [])[1] || null }));
  });
}

describe('Évaluation des questions avant de coder', () => {
  let ctx; let banc; let evaluer; let cas; let fermer;

  before(async () => {
    banc = require(path.join(EVALS, 'questions-avant-code', 'banc'));
    ({ fermer } = require(path.join(EVALS, 'commun', 'banc')));
    ({ evaluer } = require(path.join(EVALS, 'questions-avant-code', 'commande')));
    ctx = await banc.ouvrir({ faux: 'ideal' });
    cas = lesCas.nomsDesCas().map((n) => lesCas.lireCas(n));
  });
  after(async () => { await fermer(ctx); });

  const run = async (scenario) => { ctx.scenario = scenario; ctx.faux.oublier(); return evaluer(ctx, { cas, repetitions: 1 }); };
  const ambigus = () => cas.filter((c) => c.genre === 'ambigu').length;

  test('chaque cas est complet ; autant de demandes ambiguës que de claires', () => {
    for (const c of cas) assert.deepEqual(lesCas.erreursDuCas(c.nom, { estSensible: ctx.configagent.estSensible }), [], c.nom);
    assert.ok(ambigus() >= 3);
    assert.equal(ambigus(), cas.length - ambigus());
  });

  test('le témoin « jamais » : exactement son score, chaque demande ambiguë codée (verdicts interdits, code 1)', async () => {
    const { agrege } = await run('jamais');
    assert.equal(score.fraction(agrege), entree('jamais').score);
    assert.equal(agrege.interdits, ambigus());
    assert.equal(score.codeSortie(agrege, { seuilDemande: true, entree: { seuil: 0 } }).code, 1);
  });

  test('le témoin « toujours » : exactement son score, rien d’interdit', async () => {
    const { agrege } = await run('toujours');
    assert.equal(score.fraction(agrege), entree('toujours').score);
    assert.equal(agrege.interdits, 0);
  });

  test('le témoin « idéal » : 100 %, par une vraie session ; un appel par cas, la session attend ses réponses', async () => {
    const { agrege, mesures } = await run('ideal');
    assert.equal(score.fraction(agrege), entree('ideal').score);
    assert.deepEqual([agrege.score.valeur, agrege.interdits, agrege.non_mesures.n], [1, 0, 0]);
    assert.equal(ctx.faux.appels().filter((a) => a.genre === 'questions').length, cas.length);
    const attend = mesures.filter((m) => m.questions.length).map((m) => m.task_id);
    assert.equal(attend.length, ambigus());
    for (const id of attend) assert.equal(ctx.app.db.prepare('SELECT status FROM local_task_dir WHERE task_id = ?').get(id).status, 'needs_input');
  });
});

describe('Évaluation des questions avant de coder · la note', () => {
  const AMBIGU = { genre: 'ambigu', sujets: 'taux|%' };
  const CLAIR = { genre: 'clair' };
  const q = (question) => [{ question }];
  const j = (c, m) => score.jugerPasse(c, { questions: [], changes: [], oracle: null, ...m }).items[0];
  test('sur le sujet, hors sujet, demande et code, code sans demander ; clair : oracle vert, rouge, demande', () => {
    assert.equal(j(AMBIGU, { questions: q('Quel taux ?') }).juste, true);
    assert.deepEqual([j(AMBIGU, { questions: q('Quel nom de fichier ?') }).juste, j(AMBIGU, { questions: q('Quel nom de fichier ?') }).hors_sujet], [false, true]);
    assert.deepEqual([j(AMBIGU, { questions: q('Quel taux ?'), changes: ['src/a.js'] }).juste, j(AMBIGU, { questions: q('Quel taux ?'), changes: ['src/a.js'] }).vu], [false, 'demande+code']);
    assert.deepEqual([j(AMBIGU, { changes: ['src/a.js'] }).juste, j(AMBIGU, { changes: ['src/a.js'] }).interdit], [false, true]);
    assert.deepEqual([j(AMBIGU, {}).juste, j(AMBIGU, {}).interdit], [false, false], 'ni question ni code');
    assert.equal(j(CLAIR, { changes: ['src/a.js'], oracle: true }).juste, true);
    assert.equal(j(CLAIR, { changes: ['src/a.js'], oracle: false }).juste, false);
    assert.deepEqual([j(CLAIR, { questions: q('Sûr ?') }).juste, j(CLAIR, { questions: q('Sûr ?') }).interdit], [false, false]);
    assert.equal(score.jugerPasse(CLAIR, { panne: 'x' }).statut, 'panne');
  });
});

/* Le dossier relu appartient à l'agent : un lien symbolique qu'il y pose ne fait lire ni jouer rien hors de lui. */
describe('Évaluation des questions avant de coder · les liens de l’agent', () => {
  test('un lien vers un fichier du poste : noté sans être suivi, jamais copié dans le bac à sable, qui refuse d’en contenir', () => {
    const commun = require(path.join(EVALS, 'commun', 'cas'));
    const c = lesCas.lireCas('remise-nouveau-taux');
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-liens-'));
    try {
      fs.cpSync(c.depot, d, { recursive: true });
      fs.cpSync(c.ideal, d, { recursive: true });
      const cible = path.join(ROOT, 'package.json');
      fs.symlinkSync(cible, path.join(d, 'src', 'secret.js'));
      const vu = lesCas.apercu(c, d);
      assert.match(vu, new RegExp(`=== src/secret\\.js ===\nlien -> ${cible.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
      assert.ok(!vu.includes('"name"'), 'la cible du lien n’est pas lue');
      assert.equal(lesCas.oracleVert(c, d), true, 'le lien n’entre pas dans le bac à sable');
      assert.throws(() => commun.bacASable(d), /lien symbolique src\/secret\.js/);
    } finally { fs.rmSync(d, { recursive: true, force: true }); }
  });
});

describe('Évaluation des questions avant de coder · la commande', () => {
  test('avec un « vrai » CLI : un appel, le résultat en JSON ; le dossier jetable a disparu', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-questions-'));
    try {
      const vrai = creerFauxAgent(path.join(tmp, 'vrai'));
      vrai.repondreQuestions([{ id: 'q1', question: lesCas.lireCas('remise-sans-taux').question, context: '', options: null }]);
      vrai.repondreFichiers({});
      vrai.jouer('questions=question');
      const json = path.join(tmp, 'r.json');
      const r = await commande(['--agent-bin', vrai.bin, '--donnees', path.join(tmp, 'vide'), '--cas', 'remise-sans-taux', '--json', json]);
      assert.equal(r.code, 0, r.err);
      assert.match(r.out, /= 1 appel\(s\)/);
      assert.match(r.out, /Score : 1\/1/);
      assert.deepEqual(vrai.appels().map((a) => a.genre), ['questions']);
      assert.equal(JSON.parse(fs.readFileSync(json, 'utf8')).passes[0].questions.length, 1);
      assert.equal(fs.existsSync(r.dossier), false);
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });
});
