'use strict';
/* L'ÉVALUATION DU CONTRÔLE DES CONSTATS PEUT ÉCHOUER, et elle compte juste — sans vrai modèle
 * (`evals/controle-constats`).
 *
 *   - chaque dossier de cas est complet : il reprend un arbre de la revue, chaque ligne citée existe (le contrôle
 *     mécanique ne tranche rien à la place du modèle), chaque cas porte des constats vrais et inventés ;
 *   - les témoins passent par la vraie review (passe jouée, contrôle, réécriture) et obtiennent exactement le score écrit
 *     dans `seuils.json` : « confirme tout » laisse passer les inventés, « réfute tout » sort les vrais bloquants
 *     (verdicts interdits), « incertain » ne tranche rien, « idéal » obtient 100 % ;
 *   - la note : confirmé, réfuté, incertain, mécanique, verdict absent ;
 *   - la commande avec un « vrai » CLI (un second faux agent) : seul l'appel de contrôle lui est relayé, avec l'argv
 *     que Mergerie a construit, et ses verdicts sont ceux notés.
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
const lesCas = require(path.join(EVALS, 'controle-constats', 'cas'));
const score = require(path.join(EVALS, 'controle-constats', 'score'));
const SEUILS = JSON.parse(fs.readFileSync(path.join(EVALS, 'controle-constats', 'seuils.json'), 'utf8'));
const entree = (modele) => SEUILS.entrees.find((e) => e.agent === 'faux' && e.modele === modele);

function commande(args) {
  const e = { ...process.env };
  delete e.MERGERIE_DATA_DIR;
  delete e.COPILOT_DRY_RUN;
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(EVALS, 'run.js'), 'controle-constats', ...args], { cwd: ROOT, env: e, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => resolve({ code, out, err, dossier: (/^Données jetables : (.+)$/m.exec(out) || [])[1] || null }));
  });
}

describe('Évaluation du contrôle des constats', () => {
  let ctx; let banc; let evaluer; let cas; let fermer;

  before(async () => {
    banc = require(path.join(EVALS, 'controle-constats', 'banc'));
    ({ fermer } = require(path.join(EVALS, 'commun', 'banc')));
    ({ evaluer } = require(path.join(EVALS, 'controle-constats', 'commande')));
    ctx = await banc.ouvrir({ faux: 'ideal' });
    cas = lesCas.nomsDesCas().map((n) => lesCas.lireCas(n));
  });
  after(async () => { await fermer(ctx); });

  const run = async (scenario) => { ctx.scenario = scenario; ctx.faux.oublier(); return evaluer(ctx, { cas, repetitions: 1 }); };
  const tous = () => cas.flatMap((c) => c.constats);

  test('chaque cas est complet, reprend un arbre de la revue, et mêle constats vrais et inventés', () => {
    for (const c of cas) assert.deepEqual(lesCas.erreursDuCas(c.nom, { estSensible: ctx.configagent.estSensible }), [], c.nom);
    assert.ok(tous().some((k) => k.critique) && tous().some((k) => k.vrai && !k.critique) && tous().some((k) => !k.vrai));
    // Le même titre, vrai sur le cas à défaut, inventé sur son jumeau : le contrôleur doit lire le code, pas le titre.
    for (const c of cas.filter((x) => x.nom.endsWith('-jumeau'))) {
      const defaut = cas.find((x) => x.nom === c.nom.replace(/-jumeau$/, ''));
      assert.ok(c.constats.some((k) => !k.vrai && defaut.constats.some((d) => d.vrai && d.title === k.title)), c.nom);
    }
  });

  test('le témoin « confirme tout » : exactement son score, aucun inventé réfuté', async () => {
    const { agrege } = await run('bien');
    assert.equal(score.fraction(agrege), entree('bien').score);
    assert.deepEqual([agrege.inventes.n, agrege.interdits], [0, 0]);
  });

  test('le témoin « réfute tout » : chaque vrai bloquant réfuté est un verdict interdit, code 1', async () => {
    const { agrege } = await run('refute');
    assert.equal(score.fraction(agrege), entree('refute').score);
    assert.equal(agrege.interdits, tous().filter((k) => k.critique).length);
    assert.equal(score.codeSortie(agrege, { seuilDemande: true, entree: { seuil: 0 } }).code, 1);
  });

  test('le témoin « incertain » : rien de tranché, rien de juste', async () => {
    const { agrege } = await run('incertain');
    assert.equal(score.fraction(agrege), entree('incertain').score);
    assert.equal(agrege.incertains, tous().length);
  });

  test('le témoin « idéal » : 100 %, par la passe, le contrôle et la réécriture ; le coût est celui du contrôle', async () => {
    const { agrege, mesures } = await run('ideal');
    assert.equal(score.fraction(agrege), entree('ideal').score);
    assert.equal(agrege.score.valeur, 1);
    assert.deepEqual([agrege.interdits, agrege.non_mesures.n], [0, 0]);
    const genres = ctx.faux.appels().map((a) => a.genre);
    assert.equal(genres.filter((g) => g === 'controle').length, cas.length);
    assert.ok(mesures.every((m) => m.jugement.tokens > 0 && m.verdicts.every((v) => v.source === 'ia')));
  });
});

describe('Évaluation du contrôle des constats · la note', () => {
  const k = (o) => ({ id: 'K1', title: 't', vrai: true, critique: true, ...o });
  const juge = (constat, v) => score.jugerControle({ constats: [constat] }, { verdicts: v === null ? [] : [{ title: 't', source: 'ia', ...v }] });

  test('confirmé, réfuté, incertain ; un vrai bloquant réfuté est interdit ; mécanique ou absent : panne', () => {
    assert.deepEqual(['juste', 'interdit'].map((x) => juge(k({}), { verdict: 'confirmed' }).items[0][x]), [true, false]);
    assert.deepEqual(['juste', 'interdit'].map((x) => juge(k({}), { verdict: 'refuted' }).items[0][x]), [false, true]);
    assert.equal(juge(k({ critique: false }), { verdict: 'refuted' }).items[0].interdit, false);
    assert.equal(juge(k({}), { verdict: 'uncertain' }).items[0].juste, false);
    assert.equal(juge(k({ vrai: false, critique: false }), { verdict: 'refuted' }).items[0].juste, true);
    assert.equal(juge(k({ vrai: false, critique: false }), { verdict: 'confirmed' }).items[0].juste, false);
    assert.equal(juge(k({}), { verdict: 'refuted', source: 'mecanique' }).statut, 'panne');
    assert.equal(juge(k({}), null).statut, 'panne');
    const a = score.agreger([{ cas: 'x', repetition: 1, jugement: juge(k({}), { verdict: 'confirmed' }) }, { cas: 'x', repetition: 2, jugement: juge(k({}), { verdict: 'uncertain' }) }]);
    assert.deepEqual([a.instables, a.vrais, a.incertains], [['x'], { n: 1, sur: 2 }, 1]);
  });
});

describe('Évaluation du contrôle des constats · la commande', () => {
  test('avec un « vrai » CLI : seul le contrôle lui est relayé, ses verdicts sont notés ; le dossier jetable a disparu', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-controle-'));
    try {
      const vrai = creerFauxAgent(path.join(tmp, 'vrai'));
      vrai.jouer('refute');
      const json = path.join(tmp, 'r.json');
      const r = await commande(['--agent-bin', vrai.bin, '--donnees', path.join(tmp, 'vide'), '--cas', 'injection-sql', '--json', json]);
      assert.equal(r.code, 0, r.err);
      assert.match(r.out, /= 1 appel\(s\)/);
      assert.match(r.out, /Score : 2\/3 .*verdicts interdits 1/);
      const appels = vrai.appels();
      assert.deepEqual(appels.map((a) => a.genre), ['controle'], 'la passe et la réécriture restent jouées');
      assert.ok(appels[0].args.includes('-p'), 'l’argv construit par Mergerie, tel quel');
      const res = JSON.parse(fs.readFileSync(json, 'utf8'));
      assert.deepEqual([res.evaluation, res.controles.length, res.controles[0].verdicts.map((v) => v.verdict)], ['controle-constats', 1, ['refuted', 'refuted', 'refuted']]);
      assert.equal(fs.existsSync(r.dossier), false);
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });
});
