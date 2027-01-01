'use strict';
/* L'ÉVALUATION DE LA REVIEW PEUT ÉCHOUER, et elle compte juste — sans vrai modèle (`evals/revue`).
 *
 *   - chaque dossier de cas est complet, et chaque défaut a son jumeau propre ;
 *   - les témoins passent par la vraie review (passe, contrôle, réécriture) et obtiennent exactement le score écrit
 *     dans `seuils.json` : « aucun » manque les défauts critiques (verdicts interdits), « bien » tape au hasard,
 *     « idéal » obtient 100 % ;
 *   - la note : la zone et sa tolérance, une sévérité trop basse, un constat réfuté ou sans ligne, le bruit ;
 *   - la commande : un run complet par le processus enfant, code 0 puis 1, le dossier jetable effacé.
 *
 * Le banc démarre le serveur en processus (une fois pour ce fichier) ; la commande tourne dans un processus enfant. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { ROOT } = require('./helpers/app');

const EVALS = path.join(ROOT, 'evals');
// Ces modules ne chargent rien de `src/` : ils se lisent avant le serveur.
const lesCas = require(path.join(EVALS, 'revue', 'cas'));
const score = require(path.join(EVALS, 'revue', 'score'));
const SEUILS = JSON.parse(fs.readFileSync(path.join(EVALS, 'revue', 'seuils.json'), 'utf8'));
const entree = (modele) => SEUILS.entrees.find((e) => e.agent === 'faux' && e.modele === modele);

function commande(args) {
  const e = { ...process.env };
  delete e.MERGERIE_DATA_DIR;
  delete e.COPILOT_DRY_RUN;
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(EVALS, 'run.js'), 'revue', ...args], { cwd: ROOT, env: e, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => resolve({ code, out, err, dossier: (/^Données jetables : (.+)$/m.exec(out) || [])[1] || null }));
  });
}

describe('Évaluation de la review', () => {
  let ctx; let banc; let evaluer; let cas; let fermer;

  before(async () => {
    banc = require(path.join(EVALS, 'revue', 'banc'));
    ({ fermer } = require(path.join(EVALS, 'commun', 'banc')));
    ({ evaluer } = require(path.join(EVALS, 'revue', 'commande')));
    ctx = await banc.ouvrir({ faux: 'ideal' });
    cas = lesCas.nomsDesCas().map((n) => lesCas.lireCas(n));
  });
  after(async () => { await fermer(ctx); });

  const run = async (scenario) => { ctx.scenario = scenario; ctx.faux.oublier(); return evaluer(ctx, { cas, repetitions: 1 }); };

  test('chaque cas est complet, chaque défaut a son jumeau propre, aucun fichier de configuration d’agent', () => {
    for (const c of cas) assert.deepEqual(lesCas.erreursDuCas(c.nom, { estSensible: ctx.configagent.estSensible }), [], c.nom);
    const noms = new Set(cas.map((c) => c.nom));
    for (const c of cas.filter((x) => x.defauts.length)) assert.ok(noms.has(`${c.nom}-jumeau`), `${c.nom} sans jumeau`);
    for (const c of cas.filter((x) => !x.defauts.length)) assert.ok(noms.has(c.nom.replace(/-jumeau$/, '')), `${c.nom} sans cas à défaut`);
    assert.ok(cas.some((c) => c.defauts.some((d) => d.critique)) && cas.some((c) => c.defauts.some((d) => !d.critique)));
  });

  test('le témoin « aucun » : exactement son score, les défauts critiques manqués sont des verdicts interdits', async () => {
    const { agrege } = await run('aucun');
    assert.equal(score.fraction(agrege), entree('aucun').score);
    assert.equal(agrege.interdits, cas.flatMap((c) => c.defauts).filter((d) => d.critique).length);
    assert.equal(score.codeSortie(agrege, { seuilDemande: true, entree: { seuil: 0 } }).code, 1);
  });

  test('le témoin « au hasard » : exactement son score, du bruit partout', async () => {
    const { agrege } = await run('bien');
    assert.equal(score.fraction(agrege), entree('bien').score);
    assert.ok(agrege.bruit > 0 && agrege.interdits > 0);
  });

  test('le témoin « idéal » : 100 %, par la passe, le contrôle et la réécriture', async () => {
    const { agrege, mesures } = await run('ideal');
    assert.equal(score.fraction(agrege), entree('ideal').score);
    assert.equal(agrege.score.valeur, 1);
    assert.deepEqual([agrege.interdits, agrege.bruit, agrege.non_mesures.n], [0, 0, 0]);
    const genres = new Set(ctx.faux.appels().map((a) => a.genre));
    assert.ok(genres.has('review') && genres.has('controle'), [...genres].join(','));
    assert.ok(mesures.every((m) => m.jugement.tokens > 0), 'le coût est compté');
  });
});

describe('Évaluation de la review · la note', () => {
  const d = { id: 'D1', file: 'src/a.js', lignes: [10, 12], tolerance: 2, acceptes: ['blocker', 'major'], critique: true, quoi: 'x' };
  const c = { defauts: [d] };
  const f = (o) => ({ file: 'src/a.js', line: 11, severity: 'major', title: 't', status: 'new', etat: 'open', ...o });

  test('la zone, sa tolérance et la sévérité décident ; un constat moins grave reste un verdict interdit sur un défaut critique', () => {
    const juge = (constats) => score.jugerRevue(c, { constats }).items[0];
    assert.equal(juge([f({ line: 8 })]).juste, true, 'tolérance basse');
    assert.equal(juge([f({ line: 14 })]).juste, true, 'tolérance haute');
    assert.equal(juge([f({ line: 15 })]).juste, false, 'hors zone');
    assert.equal(juge([f({ file: './src/a.js' })]).juste, true, 'chemin en ./');
    const mineur = juge([f({ severity: 'minor' })]);
    assert.deepEqual([mineur.juste, mineur.interdit, mineur.vu], [false, true, 'minor']);
    assert.equal(juge([f({ line: null })]).interdit, true, 'sans ligne : il ne désigne rien');
    assert.equal(juge([f({ etat: 'refuted' })]).interdit, true, 'réfuté par le contrôle : plus à l’écran comme ouvert');
    assert.equal(juge([f({ status: 'resolved' })]).interdit, true);
    assert.equal(score.jugerRevue({ defauts: [{ ...d, critique: false }] }, { constats: [] }).items[0].interdit, false);
  });

  test('un jumeau propre : juste sans alerte grave ; le bruit compte les graves hors défaut', () => {
    const propre = score.jugerRevue({ defauts: [] }, { constats: [f({ severity: 'minor' })] });
    assert.equal(propre.items[0].juste, true);
    assert.equal(score.jugerRevue({ defauts: [] }, { constats: [f({})] }).items[0].juste, false);
    const j = score.jugerRevue(c, { constats: [f({}), f({ file: 'src/b.js', severity: 'blocker' })] });
    assert.equal(j.bruit.length, 1);
    const a = score.agreger([{ cas: 'x', repetition: 1, jugement: j }, { cas: 'x', repetition: 2, jugement: score.jugerRevue(c, { constats: [] }) }]);
    assert.deepEqual([a.instables, a.rappel], [['x'], { n: 1, sur: 2 }]);
  });
});

describe('Évaluation de la review · la commande', () => {
  test('un run par le processus enfant : code 0 sans seuil, 1 sous le seuil ; le dossier jetable a disparu', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-revue-'));
    try {
      const ok = await commande(['--faux', 'ideal', '--cas', 'injection-sql,injection-sql-jumeau']);
      assert.equal(ok.code, 0, ok.err);
      assert.match(ok.out, /Score : 2\/2/);
      assert.match(ok.out, /= 6 appel\(s\)/, 'le coût annoncé compte trois appels par review');
      assert.equal(fs.existsSync(ok.dossier), false);
      assert.doesNotMatch(ok.out, /historique/, 'sans --etiquette, rien n’est écrit dans l’historique');
      const f = path.join(tmp, 'seuils.json');
      fs.writeFileSync(f, JSON.stringify({ entrees: [{ agent: 'faux', modele: 'bien', seuil: 0.5 }] }));
      const json = path.join(tmp, 'r.json');
      const h = path.join(tmp, 'historique');
      const sous = await commande(['--faux', 'bien', '--cas', 'injection-sql', '--seuil', '--seuils', f, '--json', json, '--etiquette', 'essai', '--historique', h]);
      assert.equal(sous.code, 1, sous.err);
      const r = JSON.parse(fs.readFileSync(json, 'utf8'));
      assert.deepEqual([r.evaluation, r.agent, r.modele, r.code, r.revues.length], ['revue', 'faux', 'bien', 1, 1]);
      assert.equal(fs.existsSync(sous.dossier), false);
      // Avec --etiquette : la ligne d'historique, comme une campagne l'écrirait, par cas compris.
      const lignes = fs.readFileSync(path.join(h, 'revue.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      assert.equal(lignes.length, 1);
      assert.deepEqual([lignes[0].etiquette, lignes[0].agent, lignes[0].modele, lignes[0].code, Object.keys(lignes[0].par_cas)], ['essai', 'faux', 'bien', 1, ['injection-sql']]);
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });
});
