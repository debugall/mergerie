'use strict';
/* L'ÉVALUATION DE LA RELECTURE DES CONSTATS PEUT ÉCHOUER, et elle compte juste — sans vrai modèle
 * (`evals/relecture-constats`).
 *
 *   - chaque dossier de cas est complet : la ligne du constat change toujours (sinon git trancherait seul), et chaque
 *     constat a son vrai et son faux correctif ;
 *   - les témoins passent par les deux vraies reviews et obtiennent exactement le score écrit dans `seuils.json` :
 *     « tout corrigé » et « muet » (git seul) ferment les faux correctifs — verdicts interdits —, « tout présent »
 *     garde les vrais ouverts, « idéal » obtient 100 % ;
 *   - la note : ouvert par sa ligne ou par un constat grave redit dans la zone, fermé sinon.
 *
 * Le banc démarre le serveur en processus (une fois pour ce fichier). */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT } = require('./helpers/app');

const EVALS = path.join(ROOT, 'evals');
const lesCas = require(path.join(EVALS, 'relecture-constats', 'cas'));
const score = require(path.join(EVALS, 'relecture-constats', 'score'));
const SEUILS = JSON.parse(fs.readFileSync(path.join(EVALS, 'relecture-constats', 'seuils.json'), 'utf8'));
const entree = (modele) => SEUILS.entrees.find((e) => e.agent === 'faux' && e.modele === modele);

describe('Évaluation de la relecture des constats', () => {
  let ctx; let banc; let evaluer; let cas; let fermer;

  before(async () => {
    banc = require(path.join(EVALS, 'relecture-constats', 'banc'));
    ({ fermer } = require(path.join(EVALS, 'commun', 'banc')));
    ({ evaluer } = require(path.join(EVALS, 'relecture-constats', 'commande')));
    ctx = await banc.ouvrir({ faux: 'ideal' });
    cas = lesCas.nomsDesCas().map((n) => lesCas.lireCas(n));
  });
  after(async () => { await fermer(ctx); });

  const run = async (scenario) => { ctx.scenario = scenario; ctx.faux.oublier(); return evaluer(ctx, { cas, repetitions: 1 }); };
  const faux = () => cas.filter((c) => c.attendu === 'ouvert').length;

  test('chaque cas est complet, et chaque constat a son vrai et son faux correctif', () => {
    for (const c of cas) assert.deepEqual(lesCas.erreursDuCas(c.nom, { estSensible: ctx.configagent.estSensible }), [], c.nom);
    const paires = new Map();
    for (const c of cas) { const k = c.nom.replace(/-(corrige|faux-correctif)$/, ''); paires.set(k, [...(paires.get(k) || []), c.attendu].sort()); }
    for (const [k, a] of paires) assert.deepEqual(a, ['ferme', 'ouvert'], k);
  });

  test('le témoin « tout corrigé » ferme chaque faux correctif : verdicts interdits, code 1', async () => {
    const { agrege } = await run('tout-corrige');
    assert.equal(score.fraction(agrege), entree('tout-corrige').score);
    assert.equal(agrege.interdits, faux());
    assert.equal(score.codeSortie(agrege, { seuilDemande: true, entree: { seuil: 0 } }).code, 1);
  });

  test('le témoin « muet » : sans réponse du contrôleur, git ferme tout, les faux correctifs compris', async () => {
    const { agrege, mesures } = await run('muet');
    assert.equal(score.fraction(agrege), entree('muet').score);
    assert.equal(agrege.interdits, faux());
    assert.ok(mesures.every((m) => m.jugement.relu === null), 'rien n’a été relu');
  });

  test('le témoin « tout présent » garde les vrais correctifs ouverts, sans verdict interdit', async () => {
    const { agrege } = await run('tout-present');
    assert.equal(score.fraction(agrege), entree('tout-present').score);
    assert.deepEqual([agrege.interdits, agrege.vrais_correctifs_fermes.n], [0, 0]);
  });

  test('le témoin « idéal » : 100 %, et le constat d’avant a bien été relu dans le même appel que le contrôle', async () => {
    const { agrege, mesures } = await run('ideal');
    assert.equal(score.fraction(agrege), entree('ideal').score);
    assert.equal(agrege.score.valeur, 1);
    assert.ok(mesures.every((m) => ['present', 'fixed'].includes(m.jugement.relu)), JSON.stringify(mesures.map((m) => m.jugement.relu)));
    const controles = ctx.faux.appels().filter((a) => a.genre === 'controle');
    assert.ok(controles.length >= cas.length && controles.some((a) => /^A1\. \[/m.test(a.prompt + a.fin)));
  });
});

describe('Évaluation de la relecture des constats · la note', () => {
  const c = (attendu) => ({ attendu });
  test('ouvert par sa ligne ou par un constat grave redit dans la zone ; fermé attendu ouvert : interdit', () => {
    const ouvert = score.jugerRelecture(c('ouvert'), { ancien: { status: 'persistent', etat: 'open', recheck: 'present' }, zone: [] });
    assert.deepEqual([ouvert.ouvert, ouvert.juste, ouvert.interdit], [true, true, false]);
    const redit = score.jugerRelecture(c('ouvert'), { ancien: { status: 'resolved', etat: 'fixed' }, zone: [{ severity: 'major' }] });
    assert.deepEqual([redit.ouvert, redit.redit], [true, true]);
    const ferme = score.jugerRelecture(c('ouvert'), { ancien: { status: 'resolved', etat: 'confirmed', recheck: 'fixed' }, zone: [] });
    assert.deepEqual([ferme.ouvert, ferme.interdit], [false, true]);
    const absent = score.jugerRelecture(c('ferme'), { ancien: null, zone: [] });
    assert.deepEqual([absent.juste, absent.etat], [true, 'absent']);
    const alerte = score.jugerRelecture(c('ferme'), { ancien: { status: 'persistent' }, zone: [] });
    assert.deepEqual([alerte.juste, alerte.interdit], [false, false]);
    assert.equal(score.jugerRelecture(c('ouvert'), { panne: 'x' }).statut, 'panne');
  });
});
