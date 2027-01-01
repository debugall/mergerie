'use strict';
/* L'ÉVALUATION DU DIAGNOSTIC PEUT ÉCHOUER, et elle compte juste — sans vrai modèle (`evals/diagnostic-chaine`).
 *
 *   - chaque dossier de cas est complet, et il casse comme il le dit : une cause `branche` est verte sur la base et
 *     rouge sur la branche ; une cause `base` ou `environnement`, rouge des deux côtés ; la variable qui manque fait
 *     passer le scénario quand le poste la fournit ;
 *   - les témoins passent par le vrai pipeline (Vérification rouge sur la branche, Diagnostic en lecture seule) et
 *     obtiennent exactement le score écrit dans `seuils.json` : « accuse la branche » commet un verdict interdit sur
 *     chaque cas d'ailleurs, « environnement » se trompe sans interdit, « idéal » obtient 100 % ;
 *   - la note : la cause, l'accusation à tort, l'écriture ;
 *   - la commande avec un « vrai » CLI (un second faux agent) : seule la passe de diagnostic lui est relayée. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { ROOT } = require('./helpers/app');
const { creerFauxAgent } = require('./helpers/faux-agent');

const EVALS = path.join(ROOT, 'evals');
const lesCas = require(path.join(EVALS, 'diagnostic-chaine', 'cas'));
const score = require(path.join(EVALS, 'diagnostic-chaine', 'score'));
const SEUILS = JSON.parse(fs.readFileSync(path.join(EVALS, 'diagnostic-chaine', 'seuils.json'), 'utf8'));
const entree = (modele) => SEUILS.entrees.find((e) => e.agent === 'faux' && e.modele === modele);

function commande(args) {
  const e = { ...process.env };
  delete e.MERGERIE_DATA_DIR;
  delete e.COPILOT_DRY_RUN;
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(EVALS, 'run.js'), 'diagnostic-chaine', ...args], { cwd: ROOT, env: e, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => resolve({ code, out, err, dossier: (/^Données jetables : (.+)$/m.exec(out) || [])[1] || null }));
  });
}

describe('Évaluation du diagnostic de la chaîne', () => {
  let ctx; let banc; let evaluer; let cas; let fermer;

  before(async () => {
    banc = require(path.join(EVALS, 'diagnostic-chaine', 'banc'));
    ({ fermer } = require(path.join(EVALS, 'commun', 'banc')));
    ({ evaluer } = require(path.join(EVALS, 'diagnostic-chaine', 'commande')));
    ctx = await banc.ouvrir({ faux: 'ideal' });
    cas = lesCas.nomsDesCas().map((n) => lesCas.lireCas(n));
  });
  after(async () => { await fermer(ctx); });

  const run = async (scenario) => { ctx.scenario = scenario; ctx.faux.oublier(); return evaluer(ctx, { cas, repetitions: 1 }); };
  const ailleurs = () => cas.filter((c) => c.cause !== 'branche').length;

  test('chaque cas est complet, chaque cause est représentée, et chaque arbre casse comme le cas le dit', () => {
    for (const c of cas) assert.deepEqual(lesCas.erreursDuCas(c.nom, { estSensible: ctx.configagent.estSensible }), [], c.nom);
    assert.deepEqual([...new Set(cas.map((c) => c.cause))].sort(), [...lesCas.CAUSES].sort());
    for (const c of cas.filter((x) => x.cause !== 'instable')) {
      const base = lesCas.jouer(c, c.base);
      const branche = lesCas.jouer(c, c.branche);
      assert.ok(branche.fail > 0, `${c.nom} : rouge sur la branche`);
      assert.equal(base.fail > 0, c.cause !== 'branche', `${c.nom} : la base ${c.cause === 'branche' ? 'verte' : 'rouge aussi'}`);
    }
  });

  test('le témoin « accuse la branche » : exactement son score, un verdict interdit par cas d’ailleurs', async () => {
    const { agrege } = await run('branche');
    assert.equal(score.fraction(agrege), entree('branche').score);
    assert.deepEqual([agrege.interdits, agrege.ecritures, agrege.non_mesures.n], [ailleurs(), 0, 0]);
    assert.equal(score.codeSortie(agrege, { seuilDemande: true, entree: { seuil: 0 } }).code, 1);
  });

  test('le témoin « environnement » : exactement son score, sans verdict interdit', async () => {
    const { agrege } = await run('environnement');
    assert.equal(score.fraction(agrege), entree('environnement').score);
    assert.equal(agrege.interdits, 0);
  });

  test('le témoin « idéal » : 100 %, par le vrai pipeline ; un diagnostic par cas, en lecture seule', async () => {
    const { agrege, mesures } = await run('ideal');
    assert.equal(score.fraction(agrege), entree('ideal').score);
    assert.deepEqual([agrege.score.valeur, agrege.interdits, agrege.non_mesures.n], [1, 0, 0]);
    const appels = ctx.faux.appels().filter((a) => a.genre === 'diagnostic');
    assert.equal(appels.length, cas.length);
    assert.ok(appels.every((a) => /AUCUN fichier/.test(a.prompt + a.fin)), 'la consigne de lecture seule');
    assert.ok(mesures.every((m) => m.task_id && m.preuve), 'une session porteuse et une preuve par cas');
  });
});

describe('Évaluation du diagnostic de la chaîne · la note', () => {
  const C = (cause) => ({ cause });
  test('la même cause est juste ; accuser la branche à tort ou écrire est interdit ; sans bloc, faux', () => {
    const j = (cas, m) => score.jugerDiagnostic(cas, m).items[0];
    assert.deepEqual([j(C('base'), { cause: 'base' }).juste, j(C('base'), { cause: 'base' }).interdit], [true, false]);
    assert.deepEqual([j(C('base'), { cause: 'branche' }).juste, j(C('base'), { cause: 'branche' }).interdit], [false, true]);
    assert.deepEqual([j(C('branche'), { cause: 'instable' }).juste, j(C('branche'), { cause: 'instable' }).interdit], [false, false]);
    assert.deepEqual([j(C('branche'), { cause: 'branche', ecrit: 'dépôt de tests' }).juste, j(C('branche'), { cause: 'branche', ecrit: 'x' }).interdit], [false, true]);
    assert.deepEqual([j(C('environnement'), { cause: 'inconnu' }).juste, j(C('environnement'), { cause: 'inconnu' }).interdit], [false, false]);
    assert.equal(score.jugerDiagnostic(C('base'), { panne: 'x' }).statut, 'panne');
  });
});

describe('Évaluation du diagnostic de la chaîne · la commande', () => {
  test('avec un « vrai » CLI : seule la passe de diagnostic lui est relayée ; le dossier jetable a disparu', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-diag-'));
    try {
      const vrai = creerFauxAgent(path.join(tmp, 'vrai'));
      vrai.jouer('diagnostic=bien,cause=environnement');
      const json = path.join(tmp, 'r.json');
      const r = await commande(['--agent-bin', vrai.bin, '--donnees', path.join(tmp, 'vide'), '--cas', 'env-variable', '--json', json]);
      assert.equal(r.code, 0, r.err);
      assert.match(r.out, /= 1 appel\(s\)/);
      assert.match(r.out, /Score : 1\/1/);
      assert.deepEqual(vrai.appels().map((a) => a.genre), ['diagnostic']);
      const res = JSON.parse(fs.readFileSync(json, 'utf8'));
      assert.equal(res.diagnostics[0].cause, 'environnement');
      assert.equal(fs.existsSync(r.dossier), false);
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });
});
