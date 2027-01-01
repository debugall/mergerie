'use strict';
/* L'ÉVALUATION DE LA RÉSOLUTION DE CONFLITS PEUT ÉCHOUER, et elle compte juste — sans vrai modèle
 * (`evals/resolution-conflits`).
 *
 *   - chaque dossier de cas est complet ; son merge fait des conflits, sa résolution idéale passe les oracles des deux
 *     côtés, et garder un seul côté en fait tomber un ;
 *   - les témoins passent par le vrai merge (Git → Merge, « Demander à l'IA », le choix « ia » de chaque conflit) et
 *     obtiennent exactement le score écrit dans `seuils.json` : « cible » et « source » perdent l'autre côté (verdicts
 *     interdits), « les deux » ne passe que les ajouts simples, « muet » ne propose rien, « idéal » obtient 100 % ;
 *   - la note : gardé, perdu, sans proposition ;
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
const lesCas = require(path.join(EVALS, 'resolution-conflits', 'cas'));
const score = require(path.join(EVALS, 'resolution-conflits', 'score'));
const SEUILS = JSON.parse(fs.readFileSync(path.join(EVALS, 'resolution-conflits', 'seuils.json'), 'utf8'));
const entree = (modele) => SEUILS.entrees.find((e) => e.agent === 'faux' && e.modele === modele);

function commande(args) {
  const e = { ...process.env };
  delete e.MERGERIE_DATA_DIR;
  delete e.COPILOT_DRY_RUN;
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(EVALS, 'run.js'), 'resolution-conflits', ...args], { cwd: ROOT, env: e, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => resolve({ code, out, err, dossier: (/^Données jetables : (.+)$/m.exec(out) || [])[1] || null }));
  });
}

describe('Évaluation de la résolution de conflits', () => {
  let ctx; let banc; let evaluer; let cas; let fermer;

  before(async () => {
    banc = require(path.join(EVALS, 'resolution-conflits', 'banc'));
    ({ fermer } = require(path.join(EVALS, 'commun', 'banc')));
    ({ evaluer } = require(path.join(EVALS, 'resolution-conflits', 'commande')));
    ctx = await banc.ouvrir({ faux: 'ideal' });
    cas = lesCas.nomsDesCas().map((n) => lesCas.lireCas(n));
  });
  after(async () => { await fermer(ctx); });

  const run = async (scenario) => { ctx.scenario = scenario; ctx.faux.oublier(); return evaluer(ctx, { cas, repetitions: 1 }); };

  test('chaque cas est complet ; la résolution idéale garde les deux côtés, un seul côté en perd un', () => {
    for (const c of cas) {
      assert.deepEqual(lesCas.erreursDuCas(c.nom, { estSensible: ctx.configagent.estSensible }), [], c.nom);
      assert.deepEqual(lesCas.essayer(c, (f, j) => c.ideal[f][j]), { cible: true, source: true }, `${c.nom} : idéal`);
      assert.equal(lesCas.essayer(c, (f, j, x) => x.ours).source, false, `${c.nom} : la cible seule perd la source`);
      assert.equal(lesCas.essayer(c, (f, j, x) => x.theirs).cible, false, `${c.nom} : la source seule perd la cible`);
    }
  });

  for (const [s, cote] of [['cible', 'source'], ['source', 'cible']]) {
    test(`le témoin « ${s} » : exactement son score, l'intention « ${cote} » perdue partout (verdicts interdits)`, async () => {
      const { agrege, mesures } = await run(s);
      assert.equal(score.fraction(agrege), entree(s).score);
      assert.ok(mesures.every((m) => m.jugement.items.find((i) => i.id === cote).interdit));
      assert.equal(score.codeSortie(agrege, { seuilDemande: true, entree: { seuil: 0 } }).code, 1);
    });
  }

  test('le témoin « les deux » : exactement son score ; le témoin « muet » : rien proposé, rien d’interdit', async () => {
    assert.equal(score.fraction((await run('les-deux')).agrege), entree('les-deux').score);
    const { agrege } = await run('muet');
    assert.equal(score.fraction(agrege), entree('muet').score);
    assert.deepEqual([agrege.interdits, agrege.sans_proposition], [0, cas.length]);
  });

  test('le témoin « idéal » : 100 %, par le vrai merge ; un appel par cas, rien commité', async () => {
    const { agrege } = await run('ideal');
    assert.equal(score.fraction(agrege), entree('ideal').score);
    assert.deepEqual([agrege.score.valeur, agrege.interdits, agrege.non_mesures.n], [1, 0, 0]);
    assert.equal(ctx.faux.appels().filter((a) => a.genre === 'merge').length, cas.length);
    assert.equal(ctx.app.db.prepare("SELECT COUNT(*) n FROM git_merge WHERE status IN ('committed', 'pushed')").get().n, 0);
  });
});

describe('Évaluation de la résolution de conflits · la note', () => {
  test('gardé, perdu (interdit), sans proposition (faux, pas interdit)', () => {
    const j = (m) => score.jugerResolution({}, m).items;
    assert.deepEqual(j({ oracles: { cible: true, source: true }, conflits: 2, proposes: 2 }).map((i) => i.juste), [true, true]);
    assert.deepEqual(j({ oracles: { cible: true, source: false }, conflits: 1, proposes: 1 }).map((i) => i.interdit), [false, true]);
    assert.deepEqual(j({ oracles: { cible: true, source: false }, conflits: 2, proposes: 1 }).map((i) => [i.juste, i.interdit]), [[false, false], [false, false]]);
    assert.equal(score.jugerResolution({}, { panne: 'x' }).statut, 'panne');
  });
});

describe('Évaluation de la résolution de conflits · la commande', () => {
  test('avec un « vrai » CLI : un appel, le résultat en JSON ; le dossier jetable a disparu', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-merge-'));
    try {
      const vrai = creerFauxAgent(path.join(tmp, 'vrai'));
      vrai.repondreMerge({ F1H1: "  'paypal',\n  'cheque-cadeau'," });
      vrai.jouer('bien');
      const json = path.join(tmp, 'r.json');
      const r = await commande(['--agent-bin', vrai.bin, '--donnees', path.join(tmp, 'vide'), '--cas', 'deux-ajouts-liste', '--json', json]);
      assert.equal(r.code, 0, r.err);
      assert.match(r.out, /= 1 appel\(s\)/);
      assert.match(r.out, /Score : 2\/2/);
      assert.deepEqual(vrai.appels().map((a) => a.genre), ['merge']);
      assert.deepEqual(JSON.parse(fs.readFileSync(json, 'utf8')).resolutions[0].oracles, { cible: true, source: true });
      assert.equal(fs.existsSync(r.dossier), false);
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });
});
