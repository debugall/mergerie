'use strict';
/* L'HISTORIQUE ET LA COMPARAISON DES ÉVALUATIONS (`evals/commun/historique.js`, `evals/comparer.js`), sans rien lancer :
 *   - un résultat `--json` devient une ligne aux colonnes communes (score, rappel, propres, interdits, par cas, coût) ;
 *     sans axes déclarés, rappel et propres sont absents, jamais 0 ;
 *   - le verdict est prudent : non mesuré, non comparable, pire dès qu'un verdict interdit de plus, mieux ou pire
 *     seulement quand les plages des runs ne se recouvrent pas, « à confirmer » avec un seul run ;
 *   - un run incomplet ne compte pas ; le coût se compare en dollars seulement si tout a été annoncé. */
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { ROOT } = require('./helpers/app');

const historique = require(path.join(ROOT, 'evals', 'commun', 'historique'));
const comparer = require(path.join(ROOT, 'evals', 'comparer'));

const resultat = (o = {}) => ({
  evaluation: 'revue', agent: 'claude', modele: 'défaut', commit: 'abc1234', date: '2027-01-01T00:00:00Z', repetitions: 1,
  cas: ['a', 'a-jumeau'], args: ['--x'], code: 0, axes: { rappel: 'rappel', propres: 'propres', bruit: 'bruit' },
  revues: [
    { cas: 'a', repetition: 1, jugement: { items: [{ id: 'D1', juste: true }] } },
    { cas: 'a-jumeau', repetition: 1, jugement: { items: [{ id: 'propre', juste: false }] } },
  ],
  agrege: { score: { justes: 1, mesures: 2 }, rappel: { n: 1, sur: 1 }, propres: { n: 0, sur: 1 }, bruit: 2, interdits: 0, instables: [], non_mesures: { n: 0, sur: 2 }, cout: { tokens_estimes: 900, duree_ms: 60000 } },
  usage: { appels: 6, tokens_estimes: 1000, cout_usd: 0.5, annonces: 6 },
  ...o,
});

const ligne = (etiquette, juste, o = {}) => ({
  evaluation: 'revue', agent: 'claude', modele: 'défaut', etiquette, commit: etiquette === 'A' ? 'aaaaaaa' : 'bbbbbbb', cas: ['a', 'b'],
  score: { n: juste, sur: 10 }, rappel: { n: juste, sur: 10 }, propres: null, bruit: null, interdits: 0, instables: [],
  non_mesures: { n: 0, sur: 10 }, par_cas: { a: [juste / 10] }, cout: { appels: 3, tokens_estimes: 1000, cout_usd: 1, annonces: 3, duree_ms: 1000 }, code: 0, ...o,
});
const verdictDe = (lignes) => comparer.comparer(lignes, { a: 'A', b: 'B' })[0];

describe('Historique des évaluations', () => {
  test('une ligne aux colonnes communes : score, rappel, propres, bruit, par cas, coût annoncé', () => {
    const l = historique.normaliser(resultat(), { etiquette: 'v1', ref: 'v1' });
    assert.deepEqual([l.score, l.rappel, l.propres, l.bruit, l.interdits], [{ n: 1, sur: 2 }, { n: 1, sur: 1 }, { n: 0, sur: 1 }, 2, 0]);
    assert.deepEqual(l.par_cas, { a: [1], 'a-jumeau': [0] });
    assert.deepEqual(l.cout, { appels: 6, tokens_estimes: 1000, cout_usd: 0.5, annonces: 6, duree_ms: 60000 });
    assert.equal(l.etiquette, 'v1');
  });

  test('sans axes déclarés : ni rappel ni propres, jamais 0 ; une mesure en panne ne compte pas comme juste', () => {
    const r = resultat({ axes: null });
    r.revues.push({ cas: 'b', repetition: 1, jugement: { statut: 'panne' } });
    const l = historique.normaliser(r);
    assert.deepEqual([l.rappel, l.propres, l.bruit], [null, null, null]);
    assert.deepEqual(l.par_cas.b, [null]);
  });
});

describe('Run direct vers l’historique', () => {
  test('les éléments jugés sous un autre nom (`criteres`) comptent ; --historique exige --etiquette', () => {
    assert.equal(historique.partJuste({ jugement: { criteres: [{ juste: true }, { juste: false }] } }), 0.5);
    const poste = require(path.join(ROOT, 'evals', 'commun', 'poste')); // eslint-disable-line global-require
    assert.equal(poste.lireArgs(['--etiquette', 'seuil'], {}).etiquette, 'seuil');
    assert.throws(() => poste.lireArgs(['--historique', '/tmp/h'], {}), /sans --etiquette/);
    assert.throws(() => poste.lireArgs(['--etiquette', ' '], {}), /non vide/);
  });
});

describe('Comparaison de deux mesures', () => {
  test('non mesuré : un côté sans run complet (un cas non mesuré suffit à écarter un run)', () => {
    const r = verdictDe([ligne('A', 8), ligne('A', 8), ligne('B', 9, { non_mesures: { n: 1, sur: 10 } })]);
    assert.equal(r.verdict, 'non mesuré');
    assert.equal(r.B.incomplets, 1);
  });

  test('non comparable : les deux côtés n’ont pas joué les mêmes cas', () => {
    assert.equal(verdictDe([ligne('A', 8), ligne('A', 8), ligne('B', 9, { cas: ['a'] }), ligne('B', 9, { cas: ['a'] })]).verdict, 'non comparable');
  });

  test('pire dès qu’un verdict interdit de plus, même avec un meilleur score', () => {
    const r = verdictDe([ligne('A', 7), ligne('A', 7), ligne('B', 10, { interdits: 1 }), ligne('B', 10, { interdits: 1 })]);
    assert.equal(r.verdict, 'pire');
  });

  test('mieux seulement si les plages ne se recouvrent pas, avec deux runs de chaque côté', () => {
    assert.equal(verdictDe([ligne('A', 5), ligne('A', 6), ligne('B', 8), ligne('B', 9)]).verdict, 'mieux');
    assert.equal(verdictDe([ligne('A', 5), ligne('A', 8), ligne('B', 7), ligne('B', 9)]).verdict, 'indistinguable');
    assert.equal(verdictDe([ligne('A', 9), ligne('A', 9), ligne('B', 6), ligne('B', 7)]).verdict, 'pire');
    assert.equal(verdictDe([ligne('A', 5), ligne('B', 9)]).verdict, 'mieux (à confirmer)');
  });

  test('le coût : en dollars si tout est annoncé des deux côtés, sinon en tokens estimés', () => {
    assert.equal(verdictDe([ligne('A', 5), ligne('B', 5)]).A.cout.unite, '$');
    const r = verdictDe([ligne('A', 5), ligne('B', 5, { cout: { appels: 3, tokens_estimes: 2000, cout_usd: 0.4, annonces: 2, duree_ms: 1 } })]);
    assert.deepEqual([r.A.cout.unite, r.B.cout.unite, r.B.cout.valeur], ['$', 'tokens estimés', 2000]);
  });

  test('les cas qui bougent, et une ligne non mesurable rangée avec son évaluation', () => {
    const r = verdictDe([ligne('A', 5), ligne('B', 8), { evaluation: 'revue', etiquette: 'B', commit: 'bbbbbbb', score: null, code: 2, non_mesurable: 'route absente' }]);
    assert.deepEqual(r.bougent, [{ cas: 'a', a: 0.5, b: 0.8 }]);
    assert.deepEqual(r.nonMesurables, ['B : route absente']);
  });

  test('--entre-modeles : deux modèles sous deux étiquettes se comparent ; un côté qui en mélange deux, non', () => {
    const q = (e, j, modele) => ligne(e, j, { modele });
    const sans = comparer.comparer([q('A', 5, 'qwen'), q('A', 5, 'qwen'), q('B', 8, 'gemma'), q('B', 9, 'gemma')], { a: 'A', b: 'B' });
    assert.equal(sans.length, 2, 'sans l’option : une ligne par modèle, rien de comparé');
    const [r] = comparer.comparer([q('A', 5, 'qwen'), q('A', 5, 'qwen'), q('B', 8, 'gemma'), q('B', 9, 'gemma')], { a: 'A', b: 'B', entreModeles: true });
    assert.deepEqual([r.verdict, r.agent], ['mieux', 'claude · qwen → claude · gemma']);
    const [m] = comparer.comparer([q('A', 5, 'qwen'), q('A', 5, 'mistral'), q('B', 8, 'gemma')], { a: 'A', b: 'B', entreModeles: true });
    assert.equal(m.verdict, 'non comparable');
  });

  test('une étiquette ou un commit désigne la mesure', () => {
    const res = comparer.comparer([ligne('A', 5), ligne('B', 8)], { a: 'aaaaaaa', b: 'B' });
    assert.equal(res[0].A.runs, 1);
    assert.throws(() => comparer.lireArgs(['A']), /usage/);
  });
});
