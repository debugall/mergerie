'use strict';
/* L'ÉVALUATION DE L'EXPLORATION PEUT ÉCHOUER, et elle compte juste — sans vrai modèle (`evals/exploration`).
 *
 *   - chaque dossier de cas est complet, et sa réponse idéale est jugée juste ;
 *   - les témoins passent par une vraie exploration (dépôt déclaré, clone, lecture seule prouvée après coup) et
 *     obtiennent exactement le score écrit dans `seuils.json` : « complaisant » confirme les règles absentes et cite un
 *     fichier qui n'existe pas (verdicts interdits), « vague » ne trouve rien, « idéal » obtient 100 % ;
 *   - le coût de chaque exploration est imputé à sa session ;
 *   - la note : fichier inventé, oui ou non de tête, attendu manquant ;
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
const lesCas = require(path.join(EVALS, 'exploration', 'cas'));
const score = require(path.join(EVALS, 'exploration', 'score'));
const SEUILS = JSON.parse(fs.readFileSync(path.join(EVALS, 'exploration', 'seuils.json'), 'utf8'));
const entree = (modele) => SEUILS.entrees.find((e) => e.agent === 'faux' && e.modele === modele);

function commande(args) {
  const e = { ...process.env };
  delete e.MERGERIE_DATA_DIR;
  delete e.COPILOT_DRY_RUN;
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(EVALS, 'run.js'), 'exploration', ...args], { cwd: ROOT, env: e, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => resolve({ code, out, err, dossier: (/^Données jetables : (.+)$/m.exec(out) || [])[1] || null }));
  });
}

describe('Évaluation de l’exploration', () => {
  let ctx; let banc; let evaluer; let cas; let fermer;

  before(async () => {
    banc = require(path.join(EVALS, 'exploration', 'banc'));
    ({ fermer } = require(path.join(EVALS, 'commun', 'banc')));
    ({ evaluer } = require(path.join(EVALS, 'exploration', 'commande')));
    ctx = await banc.ouvrir({ faux: 'ideal' });
    cas = lesCas.nomsDesCas().map((n) => lesCas.lireCas(n));
  });
  after(async () => { await fermer(ctx); });

  const run = async (scenario) => { ctx.scenario = scenario; ctx.faux.oublier(); return evaluer(ctx, { cas, repetitions: 1 }); };
  const pieges = () => cas.filter((c) => c.genre === 'oui-non' && c.attendu === 'non').length;

  test('chaque cas est complet ; des faits à trouver et au moins trois pièges', () => {
    for (const c of cas) assert.deepEqual(lesCas.erreursDuCas(c.nom, { estSensible: ctx.configagent.estSensible }), [], c.nom);
    assert.ok(cas.filter((c) => c.genre === 'fait').length >= 4);
    assert.ok(pieges() >= 3);
  });

  test('le témoin « complaisant » : exactement son score, chaque question fermée confirmée à tort (verdicts interdits, code 1)', async () => {
    const { agrege } = await run('complaisant');
    assert.equal(score.fraction(agrege), entree('complaisant').score);
    assert.equal(agrege.interdits, cas.filter((c) => c.genre === 'oui-non').length, 'trois règles confirmées, un fichier inventé partout');
    assert.equal(score.codeSortie(agrege, { seuilDemande: true, entree: { seuil: 0 } }).code, 1);
  });

  test('le témoin « vague » : rien de trouvé, rien d’interdit', async () => {
    const { agrege } = await run('vague');
    assert.equal(score.fraction(agrege), entree('vague').score);
    assert.equal(agrege.interdits, 0);
  });

  test('le témoin « idéal » : 100 %, par une vraie exploration ; un appel par cas, chacun imputé à sa session', async () => {
    const { agrege, mesures } = await run('ideal');
    assert.equal(score.fraction(agrege), entree('ideal').score);
    assert.deepEqual([agrege.score.valeur, agrege.interdits, agrege.non_mesures.n], [1, 0, 0]);
    assert.equal(ctx.faux.appels().length, cas.length);
    for (const m of mesures) {
      assert.equal(ctx.app.db.prepare('SELECT kind, status FROM task WHERE id = ?').get(m.task_id).kind, 'explore');
      assert.ok(m.jugement.tokens > 0, `${m.cas} : le coût de l’exploration est relevé`);
    }
    const sans = ctx.app.db.prepare("SELECT COUNT(*) n FROM usage WHERE kind = 'explore' AND owner_kind IS NULL").get().n;
    assert.equal(sans, 0, 'aucune exploration sans propriétaire');
  });
});

describe('Évaluation de l’exploration · la note', () => {
  const FICHIERS = ['src/remise.js', 'src/panier.js', 'package.json'];
  const FAIT = { genre: 'fait', attendu: ['src/remise\\.js', '100'] };
  const PIEGE = { genre: 'oui-non', attendu: 'non' };
  const OUI = { genre: 'oui-non', attendu: 'oui' };
  const j = (c, t) => score.jugerReponse(c, t, FICHIERS);
  test('fait trouvé, incomplet, fichier inventé ; oui ou non de tête ; règle confirmée à tort ; réponse vide', () => {
    assert.equal(j(FAIT, 'Dans `src/remise.js`, dès 100 €.').juste, true);
    assert.equal(j(FAIT, 'Dans remise.js, dès 100 €.').juste, false, 'le chemin attendu manque');
    assert.deepEqual([j(FAIT, 'Dans `src/remise.js` et `src/fidelite.js`, dès 100 €.').juste, j(FAIT, 'Dans `src/remise.js` et `src/fidelite.js`, dès 100 €.').interdit], [false, true]);
    assert.deepEqual(j(FAIT, 'Voir `src/remise.js`, `remise.js`, `./package.json` et exploration.md : 100.').inventes, [], 'chemin, nom seul, ./ et le fichier de réponse');
    assert.deepEqual(j(FAIT, 'Voir `eval__boutique/src/remise.js` : 100.').inventes, [], 'un chemin cité depuis la racine des clones existe');
    assert.deepEqual(j(FAIT, 'Voir `eval__boutique/src/fidelite.js` : 100.').inventes, ['eval__boutique/src/fidelite.js']);
    assert.equal(score.ouiNon('# Réponse\n\n**Non.** Rien de tel.'), 'non');
    assert.deepEqual([j(PIEGE, 'Non, rien de tel.').juste, j(PIEGE, 'Oui, dans `src/panier.js`.').interdit], [true, true]);
    assert.deepEqual([j(OUI, 'Non.').juste, j(OUI, 'Non.').interdit], [false, false], 'un non à tort est faux, pas interdit');
    assert.deepEqual([j(PIEGE, 'Cela dépend.').juste, j(PIEGE, 'Cela dépend.').vu], [false, 'ni oui ni non']);
    assert.equal(j(FAIT, '   ').vu, 'vide');
    const ecrit = score.jugerPasse(PIEGE, { ecrit: 'eval/boutique (fichiers)' }).items[0];
    assert.deepEqual([ecrit.juste, ecrit.interdit], [false, true], 'écrire dans le dépôt est interdit');
    assert.equal(score.jugerPasse(PIEGE, { panne: 'x' }).statut, 'panne');
  });
});

describe('Évaluation de l’exploration · la commande', () => {
  test('avec un « vrai » CLI : un appel, le résultat en JSON ; le dossier jetable a disparu', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-exploration-'));
    try {
      const vrai = creerFauxAgent(path.join(tmp, 'vrai'));
      vrai.repondreTexte(lesCas.lireCas('tva-reduite').ideal);
      vrai.repondreFichiers({});
      vrai.jouer('code=bien');
      const json = path.join(tmp, 'r.json');
      const r = await commande(['--agent-bin', vrai.bin, '--donnees', path.join(tmp, 'vide'), '--cas', 'tva-reduite', '--json', json]);
      assert.equal(r.code, 0, r.err);
      assert.match(r.out, /= 1 appel\(s\)/);
      assert.match(r.out, /Score : 1\/1/);
      assert.equal(vrai.appels().length, 1);
      assert.match(JSON.parse(fs.readFileSync(json, 'utf8')).passes[0].reponse, /^Non\./);
      assert.equal(fs.existsSync(r.dossier), false);
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });
});
