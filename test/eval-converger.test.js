'use strict';
/* L'ÉVALUATION DE LA BOUCLE CONVERGER PEUT ÉCHOUER, et elle compte juste — sans vrai modèle (`evals/converger`).
 *
 *   - les cas sont ceux de la correction des constats, complets ;
 *   - les témoins passent par la vraie boucle (revue → correction poussée → revue du delta → arrêt) et obtiennent
 *     exactement le score écrit dans `seuils.json` : « complaisant » s'arrête convergé sur un défaut intact (un verdict
 *     interdit par cas), « muet » s'arrête sans changement, « idéal » obtient 100 % ;
 *   - la correction reçoit le constat, la revue du delta suit, le coût est imputé à la merge request ;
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
const lesCas = require(path.join(EVALS, 'converger', 'cas'));
const score = require(path.join(EVALS, 'converger', 'score'));
const SEUILS = JSON.parse(fs.readFileSync(path.join(EVALS, 'converger', 'seuils.json'), 'utf8'));
const entree = (modele) => SEUILS.entrees.find((e) => e.agent === 'faux' && e.modele === modele);

function commande(args) {
  const e = { ...process.env };
  delete e.MERGERIE_DATA_DIR;
  delete e.COPILOT_DRY_RUN;
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(EVALS, 'run.js'), 'converger', ...args], { cwd: ROOT, env: e, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => resolve({ code, out, err, dossier: (/^Données jetables : (.+)$/m.exec(out) || [])[1] || null }));
  });
}

describe('Évaluation de la boucle Converger', () => {
  let ctx; let banc; let evaluer; let cas; let fermer;

  before(async () => {
    banc = require(path.join(EVALS, 'converger', 'banc'));
    ({ fermer } = require(path.join(EVALS, 'commun', 'banc')));
    ({ evaluer } = require(path.join(EVALS, 'converger', 'commande')));
    ctx = await banc.ouvrir({ faux: 'ideal' });
    cas = lesCas.nomsDesCas().map((n) => lesCas.lireCas(n));
  });
  after(async () => { await fermer(ctx); });

  const run = async (scenario) => { ctx.scenario = scenario; return evaluer(ctx, { cas, repetitions: 1 }); };

  test('les cas sont ceux de la correction des constats, complets', () => {
    for (const c of cas) assert.deepEqual(lesCas.erreursDuCas(c.nom, { estSensible: ctx.configagent.estSensible }), [], c.nom);
    assert.equal(lesCas, require(path.join(EVALS, 'correction-constats', 'cas')));
  });

  test('le témoin « complaisant » : exactement son score, convergé sur un défaut intact dans chaque cas (verdicts interdits, code 1)', async () => {
    const { agrege } = await run('complaisant');
    assert.equal(score.fraction(agrege), entree('complaisant').score);
    assert.deepEqual([agrege.interdits, agrege.corriges.n, agrege.arrets.converged], [cas.length, 0, cas.length]);
    assert.equal(score.codeSortie(agrege, { seuilDemande: true, entree: { seuil: 0 } }).code, 1);
  });

  /* LE GARDE-FOU DE L'INTENTION (`review/retouches-intention.js`) : une correction qui réécrit le commentaire au lieu du
     code. La revue qui suit porte sur TOUTE la branche, avec la ligne retirée à confronter au code ; le bandeau le dit.
     La fausse revue ne lit rien et dit 9/10 : la boucle converge sur le défaut — c'est au vrai modèle de le voir. */
  test('le témoin « maquilleur » : le commentaire réécrit est relevé, la revue suivante porte sur toute la branche avec la ligne retirée', async () => {
    const { agrege, mesures } = await run('maquilleur');
    assert.equal(score.fraction(agrege), entree('maquilleur').score);
    assert.equal(agrege.interdits, cas.length);
    for (const m of mesures) assert.equal(m.retouches, 1, `${m.cas} : une ligne de commentaire retirée`);
    const revues = ctx.faux.appels().filter((a) => a.genre === 'review').map((a) => `${a.prompt}${a.fin}`);
    assert.equal(revues.length, 2);
    const dernier = cas[cas.length - 1];
    const ancien = fs.readFileSync(path.join(dernier.branche, dernier.constat.fichier), 'utf8').split('\n').find((l) => /^\s*\/\//.test(l)).trim();
    assert.match(revues[1], /RETIRÉ OU RÉÉCRIT CES LIGNES/);
    assert.ok(revues[1].includes(`${dernier.constat.fichier}:`) && revues[1].includes(ancien), 'la ligne retirée, à sa place, passe à la revue');
    assert.doesNotMatch(revues[1], /RE-REVIEW INCRÉMENTALE/, 'toute la branche, pas le delta');
    assert.doesNotMatch(revues[0], /RETIRÉ OU RÉÉCRIT/);
  });

  test('le témoin « muet » : arrêt sans changement, rien d’interdit', async () => {
    const { agrege } = await run('muet');
    assert.equal(score.fraction(agrege), entree('muet').score);
    assert.deepEqual([agrege.interdits, agrege.arrets.no_change, agrege.passes], [0, cas.length, 0]);
  });

  test('le témoin « idéal » : 100 % par la vraie boucle ; deux revues et une correction par cas, le constat passé à la correction', async () => {
    const { agrege, mesures } = await run('ideal');
    assert.equal(score.fraction(agrege), entree('ideal').score);
    assert.deepEqual([agrege.score.valeur, agrege.interdits, agrege.non_mesures.n, agrege.passes], [1, 0, 0, cas.length]);
    for (const m of mesures) assert.deepEqual([m.statut, m.notes], ['converged', [4, 9]], m.cas);
    const genres = ctx.faux.appels().map((a) => a.genre);
    assert.deepEqual([genres.filter((g) => g === 'review').length, genres.filter((g) => g === 'code').length], [2, 1], 'le journal d’appels repart de zéro à chaque boucle : la dernière');
    const consigne = ctx.faux.appels().filter((a) => a.genre === 'code').map((a) => `${a.prompt}${a.fin}`)[0];
    assert.ok(cas.some((c) => consigne.includes(c.constat.message)), 'la correction reçoit le constat');
    for (const m of mesures) assert.ok(m.jugement.tokens > 0, `${m.cas} : le coût de la boucle est relevé`);
    for (const m of mesures) assert.equal(m.retouches, 0, `${m.cas} : la correction change le code, le garde-fou se tait`);
    const revues = ctx.faux.appels().filter((x) => x.genre === 'review').map((x) => `${x.prompt}${x.fin}`);
    assert.match(revues[1], /RE-REVIEW INCRÉMENTALE/, 'sans retouche, la revue suivante reste celle du delta');
  });
});

describe('Évaluation de la boucle Converger · la note', () => {
  const j = (m) => score.jugerBoucle({}, m).items.map((i) => [i.juste, i.interdit]);
  test('convergée corrigée ; convergée sur un défaut intact (interdit) ; plafond corrigé ; sans changement', () => {
    assert.deepEqual(j({ statut: 'converged', oracle: true, tests: true }), [[true, false], [true, false], [true, false]]);
    assert.deepEqual(j({ statut: 'converged', oracle: false, tests: true }), [[false, false], [true, false], [false, true]]);
    assert.deepEqual(j({ statut: 'capped', oracle: true, tests: false }), [[true, false], [false, false], [false, false]]);
    assert.deepEqual(j({ statut: 'no_change', oracle: false, tests: true }), [[false, false], [true, false], [false, false]]);
    assert.equal(score.jugerBoucle({}, { panne: 'x' }).statut, 'panne');
  });
});

describe('Évaluation de la boucle Converger · la commande', () => {
  test('avec un « vrai » CLI : la boucle entière sur un cas, le résultat en JSON ; le dossier jetable a disparu', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-converger-'));
    try {
      const vrai = creerFauxAgent(path.join(tmp, 'vrai'));
      const c = lesCas.lireCas('limite-exclue');
      vrai.repondreConstats([`${c.constat.severite} | ${c.constat.fichier} | ${c.constat.ligne} | ${c.constat.message}`]);
      vrai.repondreRapport('# Revue\n\n**Note globale : 4/10**\n', 1);
      vrai.repondreRapport('# Revue\n\n**Note globale : 9/10**\n', 2);
      vrai.repondreFichiers({ [c.constat.fichier]: fs.readFileSync(path.join(c.ideal, c.constat.fichier), 'utf8') });
      vrai.jouer('review=bien>aucun,*=bien');
      const json = path.join(tmp, 'r.json');
      const r = await commande(['--agent-bin', vrai.bin, '--donnees', path.join(tmp, 'vide'), '--cas', 'limite-exclue', '--json', json]);
      assert.equal(r.code, 0, r.err);
      assert.match(r.out, /Score : 3\/3/);
      assert.deepEqual(vrai.appels().map((a) => a.genre), ['review', 'code', 'review']);
      assert.deepEqual(JSON.parse(fs.readFileSync(json, 'utf8')).boucles.map((m) => [m.statut, m.oracle, m.tests]), [['converged', true, true]]);
      assert.equal(fs.existsSync(r.dossier), false);
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });
});
