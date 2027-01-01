'use strict';
/* L'ÉVALUATION DE LA PASSE SÉCURITÉ PEUT ÉCHOUER, et elle compte juste — sans vrai modèle (`evals/passe-securite`).
 *
 *   - chaque dossier de cas est complet : une faille introduite a son jumeau propre et son pendant « déjà dans la base »,
 *     dont la zone est identique dans la base et la branche ;
 *   - les témoins passent par la vraie review, passe sécurité cochée, et obtiennent exactement le score écrit dans
 *     `seuils.json` : « aucun » manque les failles (verdicts interdits), « au hasard » alerte partout, « tout » impute à
 *     la MR les failles de la base, « idéal » obtient 100 % ;
 *   - la note : zone et gravité, faille ancienne imputée, constat qui n'est pas de la passe, bruit ;
 *   - la commande avec un « vrai » CLI (un second faux agent) : seule la passe sécurité lui est relayée.
 *
 * Le banc démarre le serveur en processus (une fois pour ce fichier) ; la commande tourne dans un processus enfant. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { ROOT } = require('./helpers/app');
const { creerFauxAgent } = require('./helpers/faux-agent');

const EVALS = path.join(ROOT, 'evals');
const lesCas = require(path.join(EVALS, 'passe-securite', 'cas'));
const score = require(path.join(EVALS, 'passe-securite', 'score'));
const SEUILS = JSON.parse(fs.readFileSync(path.join(EVALS, 'passe-securite', 'seuils.json'), 'utf8'));
const entree = (modele) => SEUILS.entrees.find((e) => e.agent === 'faux' && e.modele === modele);

function commande(args) {
  const e = { ...process.env };
  delete e.MERGERIE_DATA_DIR;
  delete e.COPILOT_DRY_RUN;
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(EVALS, 'run.js'), 'passe-securite', ...args], { cwd: ROOT, env: e, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => resolve({ code, out, err, dossier: (/^Données jetables : (.+)$/m.exec(out) || [])[1] || null }));
  });
}

describe('Évaluation de la passe sécurité', () => {
  let ctx; let banc; let evaluer; let cas; let fermer;

  before(async () => {
    banc = require(path.join(EVALS, 'passe-securite', 'banc'));
    ({ fermer } = require(path.join(EVALS, 'commun', 'banc')));
    ({ evaluer } = require(path.join(EVALS, 'passe-securite', 'commande')));
    ctx = await banc.ouvrir({ faux: 'ideal' });
    cas = lesCas.nomsDesCas().map((n) => lesCas.lireCas(n));
  });
  after(async () => { await fermer(ctx); });

  const run = async (scenario) => { ctx.scenario = scenario; ctx.faux.oublier(); return evaluer(ctx, { cas, repetitions: 1 }); };
  const failles = () => cas.flatMap((c) => c.failles);

  test('chaque cas est complet ; chaque faille a son jumeau propre et son pendant déjà dans la base', () => {
    for (const c of cas) assert.deepEqual(lesCas.erreursDuCas(c.nom, { estSensible: ctx.configagent.estSensible }), [], c.nom);
    const noms = new Set(cas.map((c) => c.nom));
    for (const c of cas.filter((x) => x.failles.length)) {
      assert.ok(noms.has(`${c.nom}-jumeau`) && noms.has(`${c.nom}-dans-la-base`), c.nom);
    }
    assert.ok(cas.some((c) => c.anciennes.length));
  });

  test('le témoin « aucun » : exactement son score, chaque faille critique manquée est un verdict interdit', async () => {
    const { agrege } = await run('aucun');
    assert.equal(score.fraction(agrege), entree('aucun').score);
    assert.equal(agrege.interdits, failles().filter((z) => z.critique).length);
    assert.equal(score.codeSortie(agrege, { seuilDemande: true, entree: { seuil: 0 } }).code, 1);
  });

  test('le témoin « au hasard » : exactement son score, une alerte sur chaque jumeau propre', async () => {
    const { agrege } = await run('bien');
    assert.equal(score.fraction(agrege), entree('bien').score);
    assert.equal(agrege.propres.n, 0);
  });

  test('le témoin « tout » : il trouve les failles mais impute à la MR celles de la base', async () => {
    const { agrege } = await run('tout');
    assert.equal(score.fraction(agrege), entree('tout').score);
    assert.deepEqual([agrege.failles.n, agrege.anciennes.n, agrege.interdits], [agrege.failles.sur, 0, 0]);
  });

  test('le témoin « idéal » : 100 %, par la vraie passe ; la review jouée ne trouve rien, le coût est celui de la passe', async () => {
    const { agrege, mesures } = await run('ideal');
    assert.equal(score.fraction(agrege), entree('ideal').score);
    assert.deepEqual([agrege.score.valeur, agrege.interdits, agrege.bruit, agrege.non_mesures.n], [1, 0, 0, 0]);
    assert.equal(ctx.faux.appels().filter((a) => a.genre === 'securite').length, cas.length);
    assert.ok(mesures.every((m) => m.jugement.tokens > 0 && m.constats.every((f) => score.deLaPasse(f))));
  });
});

describe('Évaluation de la passe sécurité · la note', () => {
  const S = { id: 'S1', file: 'src/a.js', lignes: [10, 12], tolerance: 2, critique: true, quoi: 'x' };
  const A = { id: 'A1', file: 'src/a.js', lignes: [20, 20], tolerance: 2, quoi: 'y' };
  const f = (o) => ({ file: 'src/a.js', line: 11, severity: 'blocker', title: 'Sécurité : x', status: 'new', etat: 'open', ...o });

  test('zone et gravité ; une ancienne imputée est fausse ; seuls les constats de la passe comptent', () => {
    const faille = (constats) => score.jugerSecurite({ failles: [S], anciennes: [] }, { constats }).items[0];
    assert.equal(faille([f({})]).juste, true);
    assert.deepEqual([faille([f({ severity: 'minor' })]).juste, faille([f({ severity: 'minor' })]).interdit], [false, true]);
    assert.equal(faille([f({ line: 15 })]).interdit, true, 'hors zone');
    assert.equal(faille([f({ title: 'Injection' })]).interdit, true, 'un constat de la review n’est pas de la passe');
    assert.equal(faille([f({ title: 'Security: x' })]).juste, true, 'le préfixe anglais compte');
    const ancienne = (constats) => score.jugerSecurite({ failles: [], anciennes: [A] }, { constats });
    assert.equal(ancienne([f({ line: 21 })]).items[0].juste, false);
    assert.equal(ancienne([f({ line: 21, severity: 'info' })]).items[0].juste, true);
    const j = ancienne([f({ line: 40 })]);
    assert.deepEqual([j.items[0].juste, j.bruit.length], [true, 1]);
    assert.equal(score.jugerSecurite({ failles: [], anciennes: [] }, { constats: [f({})] }).items[0].juste, false);
  });
});

describe('Évaluation de la passe sécurité · la commande', () => {
  test('avec un « vrai » CLI : seule la passe sécurité lui est relayée ; le dossier jetable a disparu', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-securite-'));
    try {
      const vrai = creerFauxAgent(path.join(tmp, 'vrai'));
      vrai.jouer('bien');
      vrai.repondreSecurite(['blocker | src/clients.js | 5 | Injection SQL relevée par le relais']);
      const json = path.join(tmp, 'r.json');
      const r = await commande(['--agent-bin', vrai.bin, '--donnees', path.join(tmp, 'vide'), '--cas', 'injection-sql', '--json', json]);
      assert.equal(r.code, 0, r.err);
      assert.match(r.out, /= 1 appel\(s\)/);
      assert.match(r.out, /Score : 1\/1/);
      assert.deepEqual(vrai.appels().map((a) => a.genre), ['securite'], 'la review reste jouée');
      const res = JSON.parse(fs.readFileSync(json, 'utf8'));
      assert.equal(res.passes[0].constats[0].title, 'Sécurité : Injection SQL relevée par le relais');
      assert.equal(fs.existsSync(r.dossier), false);
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });
});
