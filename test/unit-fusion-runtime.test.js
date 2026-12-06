'use strict';
/* LE MOTEUR DE FUSION À TROIS (`public/runtime/fusion-runtime.js`), partagé entre le navigateur et
 * Node. L'outil lui-même est prouvé dans un vrai navigateur par `e2e-git-atelier` ; ici, les règles
 * seules : ce qui est un conflit et ce qui n'en est pas, prendre un côté puis l'autre (« les deux »),
 * ignorer, la baguette, l'édition à la main qui recale les plages, l'annulation, et la
 * correspondance des lignes qui synchronise le défilement. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const F = require('../public/runtime/fusion-runtime.js');

const L = (...l) => `${l.join('\n')}\n`;
const BASE = L('a', 'b', 'c', 'd', 'e', 'f', 'g');

test('diff : les blocs différents, et rien quand les textes sont égaux', () => {
  assert.deepEqual(F.diff(['a', 'b', 'c'], ['a', 'b', 'c']), []);
  assert.deepEqual(F.diff(['a', 'b', 'c'], ['a', 'X', 'c']), [{ a0: 1, a1: 2, b0: 1, b1: 2 }]);
  assert.deepEqual(F.diff(['a', 'c'], ['a', 'b', 'c']), [{ a0: 1, a1: 1, b0: 1, b1: 2 }]);
  assert.deepEqual(F.diff(['a', '  b'], ['a', 'b ']), [{ a0: 1, a1: 2, b0: 1, b1: 2 }]);
  assert.deepEqual(F.diff(['a', '  b'], ['a', 'b '], { espaces: true }), [], 'en ignorant les espaces');
});

test('découper : d’un seul côté, des deux à l’identique, ou en conflit — et deux changements qui se touchent en font un', () => {
  const { changes } = F.decouper(BASE, L('a', 'B', 'c', 'd', 'e', 'f', 'g'), L('a', 'b', 'c', 'D', 'e', 'f', 'g'));
  assert.deepEqual(changes.map((c) => c.type), ['gauche', 'droite']);
  assert.deepEqual(F.decouper(BASE, L('a', 'X', 'c', 'd', 'e', 'f', 'g'), L('a', 'X', 'c', 'd', 'e', 'f', 'g')).changes.map((c) => c.type), ['deux']);
  const conflit = F.decouper(BASE, L('a', 'G', 'c', 'd', 'e', 'f', 'g'), L('a', 'D', 'c', 'd', 'e', 'f', 'g')).changes;
  assert.deepEqual(conflit.map((c) => [c.type, c.base, c.g, c.d]), [['conflit', [1, 2], [1, 2], [1, 2]]]);
  const contigus = F.decouper(BASE, L('a', 'B', 'c', 'd', 'e', 'f', 'g'), L('a', 'b', 'C', 'd', 'e', 'f', 'g')).changes;
  assert.deepEqual(contigus.map((c) => c.type), ['conflit'], 'des lignes voisines changées de chaque côté : un conflit, comme pour git');
  const ajouts = F.decouper(L('x'), L('x', 'y'), L('x', 'z')).changes;
  assert.deepEqual(ajouts.map((c) => [c.type, c.base, c.g, c.d]), [['conflit', [1, 1], [1, 2], [1, 2]]], 'deux ajouts au même endroit');
});

test('les plages restent justes après un changement qui ajoute des lignes', () => {
  const { changes } = F.decouper(BASE, L('a', 'b1', 'b2', 'b3', 'c', 'd', 'e', 'f', 'g'), L('a', 'b', 'c', 'd', 'e', 'F', 'g'));
  assert.deepEqual(changes.map((c) => [c.type, c.base, c.g, c.d]), [
    ['gauche', [1, 2], [1, 4], [1, 2]],
    ['droite', [5, 6], [7, 8], [5, 6]],
  ]);
});

test('le résultat part de l’ancêtre ; la baguette prend tout ce qui n’est pas en conflit', () => {
  const e = F.creer(BASE, L('A', 'b', 'c', 'G', 'e', 'f', 'g'), L('a', 'b', 'c', 'D', 'e', 'f', 'G'));
  assert.equal(F.texte(e), BASE);
  assert.deepEqual(F.compter(e), { changements: 2, conflits: 1 });
  assert.equal(F.appliquerSansConflit(e, 'g'), 1);
  assert.equal(F.texte(e), L('A', 'b', 'c', 'd', 'e', 'f', 'g'));
  assert.equal(F.appliquerSansConflit(e, 'tout'), 1);
  assert.equal(F.texte(e), L('A', 'b', 'c', 'd', 'e', 'f', 'G'));
  assert.deepEqual(F.compter(e), { changements: 0, conflits: 1 });
});

test('un conflit : prendre la gauche, puis la droite à la suite ; ou ignorer un côté', () => {
  const e = F.creer(L('a', 'b', 'c', 'z'), L('a', 'G1', 'G2', 'c', 'z'), L('a', 'D', 'c', 'Z'));
  const [c] = e.changes.filter((x) => x.type === 'conflit');
  assert.ok(F.accepter(e, c.id, 'g'));
  assert.equal(F.texte(e), L('a', 'G1', 'G2', 'c', 'z'));
  assert.ok(!F.resolu(c), 'un côté pris, l’autre pas encore tranché');
  assert.ok(F.accepter(e, c.id, 'd'));
  assert.equal(F.texte(e), L('a', 'G1', 'G2', 'D', 'c', 'z'), 'les deux, dans l’ordre');
  assert.ok(F.resolu(c));
  assert.ok(!F.accepter(e, c.id, 'd'), 'un côté ne se prend qu’une fois');
  // Le changement suivant a suivi : sa plage dans le résultat a glissé de deux lignes.
  const apres = e.changes.find((x) => x.type === 'droite');
  assert.deepEqual(apres.r, [5, 6]);
  F.accepter(e, apres.id, 'd');
  assert.equal(F.texte(e), L('a', 'G1', 'G2', 'D', 'c', 'Z'));

  const e2 = F.creer(L('a', 'b'), L('a', 'G'), L('a', 'D'));
  F.ignorer(e2, 0, 'g');
  F.accepter(e2, 0, 'd');
  assert.equal(F.texte(e2), L('a', 'D'), 'gauche ignorée : la droite remplace, sans s’ajouter');
  assert.ok(F.resolu(e2.changes[0]));
});

test('éditer à la main : la zone touchée passe « éditée », les plages d’après glissent', () => {
  const e = F.creer(L('a', 'b', 'c', 'd', 'e'), L('a', 'B', 'c', 'd', 'e'), L('a', 'b', 'c', 'd', 'E'));
  const [g, d] = e.changes;
  F.editer(e, L('a', 'b', 'c', 'insérée', 'd', 'e'));
  assert.deepEqual(g.r, [1, 2]); assert.ok(!g.edite);
  assert.deepEqual(d.r, [5, 6], 'une ligne insérée avant : la plage glisse');
  F.editer(e, L('a', 'b', 'c', 'insérée', 'd', 'à la main'));
  assert.ok(d.edite && F.resolu(d), 'éditer dans un changement le tranche');
  assert.deepEqual(F.compter(e), { changements: 1, conflits: 0 });
});

test('instantané et restauration : l’annulation revient à l’état exact', () => {
  const e = F.creer(L('a', 'b'), L('a', 'G'), L('a', 'D'));
  const snap = F.instantane(e);
  F.accepter(e, 0, 'g'); F.accepter(e, 0, 'd');
  F.restaurer(e, snap);
  assert.equal(F.texte(e), L('a', 'b'));
  assert.deepEqual(e.changes[0].pris, { g: null, d: null });
});

test('correspondance : 1 pour 1 hors des changements, en proportion dedans ; prochain changement non tranché', () => {
  const e = F.creer(L('a', 'b', 'c', 'd'), L('a', 'B1', 'B2', 'B3', 'B4', 'c', 'd'), L('a', 'b', 'c', 'd'));
  const [c] = e.changes;
  assert.deepEqual([c.g, c.r], [[1, 5], [1, 2]]);
  assert.equal(F.correspondance(e, 0, 'g', 'r'), 0);
  assert.equal(F.correspondance(e, 3, 'g', 'r'), 1.5);
  assert.equal(F.correspondance(e, 6, 'g', 'r'), 3, 'après le changement, l’écart de trois lignes est rattrapé');
  assert.equal(F.correspondance(e, 3, 'r', 'g'), 6);
  assert.equal(F.prochain(e, -1, 1), c);
  F.accepter(e, c.id, 'g');
  assert.equal(F.prochain(e, -1, 1), null);
});

test('un gros fichier sans rien en commun reste un seul bloc, sans exploser', () => {
  const a = Array.from({ length: 6000 }, (_, i) => `a${i}`);
  const b = Array.from({ length: 6000 }, (_, i) => `b${i}`);
  assert.deepEqual(F.diff(a, b), [{ a0: 0, a1: 6000, b0: 0, b1: 6000 }]);
});
