'use strict';
/* LA MATRICE DES ISSUES À JOUER (`scripts/couverture-issues.js`) — sur des types fabriqués, sans base : ce qu'elle
   exige, comment elle lit la trace de la suite (un paramètre absent vaut le défaut du champ), et ce que son contrôle
   statique refuse (un axe qui n'est pas un champ à choix, une exception qui ne désigne plus rien). Le traceur
   lui-même est éprouvé de bout en bout par `npm test`, qui échoue sur une combinaison jamais empruntée. */
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const couv = require('../scripts/couverture-issues');

const git = {
  type: 'git', issues: [{ cle: 'fait' }, { cle: 'echec' }],
  champs: [{ cle: 'variante', type: 'choix', choix: ['branche', 'tag'], defaut: 'branche' }, { cle: 'nom', type: 'texte' }],
};
const condition = { type: 'condition', issues: ['oui', 'non'], champs: [] };
const interne = { type: 'test.etape', test: true, issues: ['fait'], champs: [] };
const plugin = { type: 'jenkins.build', plugin: 'jenkins', issues: ['fait', 'echec'], champs: [] };
const trace = (...l) => l.map((x) => JSON.stringify(x)).join('\n');

describe('couverture des issues de nœuds', () => {
  test('la matrice : issues × valeurs du champ principal ; un type sans axe, ses issues seules ; ni nœud interne ni nœud de plugin', () => {
    assert.deepEqual(couv.combinaisons([git, condition, interne, plugin]).map((c) => c.cle),
      ['git|fait|branche', 'git|fait|tag', 'git|echec|branche', 'git|echec|tag', 'condition|oui|', 'condition|non|']);
  });

  test('la trace : un paramètre absent vaut le défaut du champ ; une ligne illisible ou un type inconnu ne compte pas', () => {
    const vu = couv.vues([git, condition], [
      trace({ type: 'git', issue: 'fait', params: {} }, { type: 'git', issue: 'echec', params: { variante: 'tag' } }, { type: 'condition', issue: 'oui', params: {} }),
      '{ pas du json', JSON.stringify({ type: 'inconnu', issue: 'fait', params: {} }), '',
    ].join('\n'));
    assert.deepEqual([...vu].sort(), ['condition|oui|', 'git|echec|tag', 'git|fait|branche']);
    assert.deepEqual(couv.manques([git, condition], vu), ['git|fait|tag', 'git|echec|branche', 'condition|non|']);
  });

  // Que chaque axe et chaque exception désignent le VRAI catalogue, `npm run check` (check-pipelines) le contrôle.
  test('les exceptions déclarées : une combinaison bien formée, et une vraie raison', () => {
    assert.ok(Object.keys(couv.AXES).length >= 10);
    for (const [k, raison] of Object.entries(couv.EXCEPTIONS)) {
      assert.match(k, /^[a-z_.]+\|[a-z_]+\|[a-z_]*$/, k);
      assert.ok(raison.length > 20, `${k} : une vraie raison`);
    }
  });

  test('le contrôle statique refuse un axe qui n’est pas un champ à choix, un type absent, une exception périmée', () => {
    const sansChoix = { ...git, type: 'review', champs: [{ cle: 'publier', type: 'texte' }] };
    const erreurs = couv.controleStatique([sansChoix, git]);
    assert.ok(erreurs.some((e) => /AXES\.review = « publier » : pas un champ à choix/.test(e)), erreurs.join('\n'));
    assert.ok(erreurs.some((e) => /AXES\.codage : aucun type « codage »/.test(e)), erreurs.join('\n'));
    assert.ok(erreurs.some((e) => /exception « verification\|base_cassee\|branche » : aucune combinaison/.test(e)), erreurs.join('\n'));
  });
});
