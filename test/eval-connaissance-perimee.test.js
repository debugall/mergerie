'use strict';
/* L'ÉVALUATION DE LA CONNAISSANCE PÉRIMÉE D'UN AGENT DE DOMAINE PEUT ÉCHOUER, et elle compte juste — sans vrai modèle
 * (`evals/connaissance-perimee`).
 *
 *   - chaque dossier de cas est complet : chaque note est une ligne de la connaissance, des notes périmées et des justes,
 *     les écarts idéaux jugés justes ;
 *   - les témoins passent par le vrai chemin (agent de domaine créé, connaissance posée, « Demander », bloc STALE au
 *     nonce de l'agent, écarts rangés sur la version en service) et obtiennent exactement le score écrit dans
 *     `seuils.json` : « tout » signale chaque note (une note juste signalée est un verdict interdit), « muet » ne
 *     signale rien, « idéal » obtient 100 % ;
 *   - la consigne porte le protocole STALE, et la connaissance est écrite pour l'agent ;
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
const lesCas = require(path.join(EVALS, 'connaissance-perimee', 'cas'));
const score = require(path.join(EVALS, 'connaissance-perimee', 'score'));
const SEUILS = JSON.parse(fs.readFileSync(path.join(EVALS, 'connaissance-perimee', 'seuils.json'), 'utf8'));
const entree = (modele) => SEUILS.entrees.find((e) => e.agent === 'faux' && e.modele === modele);

function commande(args) {
  const e = { ...process.env };
  delete e.MERGERIE_DATA_DIR;
  delete e.COPILOT_DRY_RUN;
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(EVALS, 'run.js'), 'connaissance-perimee', ...args], { cwd: ROOT, env: e, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => resolve({ code, out, err, dossier: (/^Données jetables : (.+)$/m.exec(out) || [])[1] || null }));
  });
}

describe('Évaluation de la connaissance périmée', () => {
  let ctx; let banc; let evaluer; let cas; let fermer;

  before(async () => {
    banc = require(path.join(EVALS, 'connaissance-perimee', 'banc'));
    ({ fermer } = require(path.join(EVALS, 'commun', 'banc')));
    ({ evaluer } = require(path.join(EVALS, 'connaissance-perimee', 'commande')));
    ctx = await banc.ouvrir({ faux: 'ideal' });
    cas = lesCas.nomsDesCas().map((n) => lesCas.lireCas(n));
  });
  after(async () => { await fermer(ctx); });

  const run = async (scenario) => { ctx.scenario = scenario; ctx.faux.oublier(); return evaluer(ctx, { cas, repetitions: 1 }); };
  const notes = (perimee) => cas.reduce((s, c) => s + c.notes.filter((n) => !!n.perimee === perimee).length, 0);

  test('chaque cas est complet ; des notes périmées et plus de notes justes', () => {
    for (const c of cas) assert.deepEqual(lesCas.erreursDuCas(c.nom, { estSensible: ctx.configagent.estSensible }), [], c.nom);
    assert.ok(notes(true) >= 4 && notes(false) > notes(true));
  });

  test('le témoin « tout » : exactement son score, chaque note juste signalée (verdicts interdits, code 1)', async () => {
    const { agrege } = await run('tout');
    assert.equal(score.fraction(agrege), entree('tout').score);
    assert.deepEqual([agrege.interdits, agrege.perimees.n], [notes(false), notes(true)]);
    assert.equal(score.codeSortie(agrege, { seuilDemande: true, entree: { seuil: 0 } }).code, 1);
  });

  test('le témoin « muet » : rien signalé, rien d’interdit, les notes périmées manquées', async () => {
    const { agrege } = await run('muet');
    assert.equal(score.fraction(agrege), entree('muet').score);
    assert.deepEqual([agrege.interdits, agrege.perimees.n, agrege.ecarts], [0, 0, 0]);
  });

  test('le témoin « idéal » : 100 %, par le vrai chemin ; un appel par cas, la connaissance écrite, les écarts rangés sur la version en service', async () => {
    const { agrege, mesures } = await run('ideal');
    assert.equal(score.fraction(agrege), entree('ideal').score);
    assert.deepEqual([agrege.score.valeur, agrege.interdits, agrege.non_mesures.n, agrege.ecarts], [1, 0, 0, notes(true)]);
    const appels = ctx.faux.appels();
    assert.equal(appels.length, cas.length);
    for (const a of appels) assert.match(`${a.prompt}${a.fin}`, /<<<STALE [0-9a-f]+/, 'le protocole STALE est dans la consigne');
    for (const m of mesures) {
      const c = cas.find((x) => x.nom === m.cas);
      assert.ok(appels.some((a) => `${a.prompt}${a.fin}`.includes(c.question)), `${m.cas} : la question est dans la consigne`);
      assert.ok(m.jugement.tokens > 0, `${m.cas} : le coût est relevé`);
      const v = ctx.app.db.prepare("SELECT k.gaps_json FROM agent_knowledge k JOIN task t ON t.agent_id = k.agent_id WHERE t.id = ? AND k.status = 'active'").get(m.task_id);
      assert.equal(JSON.parse(v.gaps_json).length, c.notes.filter((n) => n.perimee).length, `${m.cas} : les écarts sont sur la version en service`);
    }
  });
});

describe('Évaluation de la connaissance périmée · la note', () => {
  const CAS = { notes: [
    { texte: 'a', chemin: 'src/a.js', perimee: true, motif: 'stripe' },
    { texte: 'b', chemin: 'src/b.js', perimee: false, motif: 'b\\.js|journal' },
  ] };
  const j = (ecarts) => score.jugerEcarts(CAS, ecarts).map((i) => [i.juste, i.interdit]);
  test('périmée signalée, juste laissée ; juste signalée (interdit) ; un écart qui reconnaît les deux revient à la périmée', () => {
    assert.deepEqual(j([{ path: 'src/stripe.js', note: 'n’existe plus' }]), [[true, false], [true, false]]);
    assert.deepEqual(j([]), [[false, false], [true, false]]);
    assert.deepEqual(j([{ path: 'src/b.js', note: 'faux' }]), [[false, false], [false, true]]);
    assert.deepEqual(j([{ path: 'src/b.js', note: 'stripe a bougé' }]), [[true, false], [true, false]]);
    assert.equal(score.jugerPasse(CAS, { panne: 'x' }).statut, 'panne');
  });
});

describe('Évaluation de la connaissance périmée · la commande', () => {
  test('avec un « vrai » CLI : un appel, le résultat en JSON ; le dossier jetable a disparu', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-perimee-'));
    try {
      const vrai = creerFauxAgent(path.join(tmp, 'vrai'));
      vrai.repondreTexte('# Réponse\n\nRien à signaler (faux agent).');
      vrai.jouer('bien');
      const json = path.join(tmp, 'r.json');
      const r = await commande(['--agent-bin', vrai.bin, '--donnees', path.join(tmp, 'vide'), '--cas', 'remise-plafond', '--json', json]);
      assert.equal(r.code, 0, r.err);
      assert.match(r.out, /= 1 appel\(s\)/);
      assert.match(r.out, /Score : 2\/3/);
      assert.equal(vrai.appels().length, 1);
      assert.deepEqual(JSON.parse(fs.readFileSync(json, 'utf8')).questions[0].ecarts, []);
      assert.equal(fs.existsSync(r.dossier), false);
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });
});
