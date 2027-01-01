'use strict';
/* LE GARDE-FOU DE L'INTENTION DE CONVERGER (`review/retouches-intention.js`), sur des diffs écrits à la main : ce qu'une
 * correction a retiré de l'intention (commentaire seul, test, documentation) est relevé ; une correction du code, un
 * test ou un commentaire AJOUTÉ, un fichier neuf, un lockfile ne le sont pas. La boucle, elle, est prouvée par
 * `test/eval-converger.test.js` (témoin « maquilleur »). */
const { test, describe, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let R;
let motifs;
before(() => {
  process.env.MERGERIE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'retouches-'));
  R = require('../src/review/retouches-intention');
  motifs = require('../src/review/tests-touches').motifsPour({}, null);
});

const diff = (fichier, hunks, { neuf = false } = {}) => [
  `diff --git a/${fichier} b/${fichier}`, neuf ? '--- /dev/null' : `--- a/${fichier}`, `+++ b/${fichier}`,
  ...hunks.flatMap(([ligne, moins, plus]) => [`@@ -${ligne},${moins.length} +${ligne},${plus.length} @@`, ...moins.map((l) => `-${l}`), ...plus.map((l) => `+${l}`)]),
].join('\n');

describe('Le relevé des retouches d\'intention', () => {
  test('un commentaire réécrit, sans le code : relevé, à sa ligne, avec l\'ancien texte', () => {
    const r = R.releverDiff(diff('src/panier.js', [[2, ["// Arrondi au centime le plus proche."], ['// Tronqué au centime.']]]), motifs);
    assert.deepEqual([r.n, r.commentaires], [1, [{ fichier: 'src/panier.js', ligne: 2, texte: '// Arrondi au centime le plus proche.' }]]);
    assert.match(R.blocPrompt(r), /src\/panier\.js:2 — \/\/ Arrondi au centime le plus proche\./);
  });
  test('le code corrigé (commentaire compris dans le même hunk) : rien', () => {
    const r = R.releverDiff(diff('src/panier.js', [[2, ['// Tronqué.', '  return Math.floor(x);'], ['// Arrondi.', '  return Math.round(x);']]]), motifs);
    assert.equal(r.n, 0);
    assert.equal(R.blocPrompt(r), '');
  });
  test('une assertion de test réécrite ou retirée : relevée ; un test ajouté : rien', () => {
    const r = R.releverDiff([
      diff('test/panier.test.js', [[9, ['  assert.equal(total(1.237), 1.24);'], ['  assert.equal(total(1.237), 1.23);']], [20, [], ['test("nouveau", () => {});']]]),
      diff('test/neuf.test.js', [[1, [], ['test("x", () => {});']]], { neuf: true }),
    ].join('\n'), motifs);
    assert.deepEqual(r.tests.map((l) => [l.fichier, l.ligne]), [['test/panier.test.js', 9]]);
  });
  test('la documentation retouchée : relevée ; un lockfile : rien ; un commentaire ajouté : rien', () => {
    const r = R.releverDiff([
      diff('docs/caisse.md', [[4, ['Le total est arrondi au plus proche.'], ['Le total est tronqué.']]]),
      diff('package-lock.json', [[3, ['  "version": "1.0.0",'], ['  "version": "1.0.1",']]]),
      diff('src/lignes.js', [[5, [], ['// Une quantité négative est refusée.']]]),
    ].join('\n'), motifs);
    assert.deepEqual([r.docs.length, r.commentaires.length, r.n], [1, 0, 1]);
  });
  test('plafonné, et un diff illisible ne relève rien', () => {
    const moins = Array.from({ length: 60 }, (_, i) => `// ligne ${i}`);
    assert.equal(R.releverDiff(diff('src/a.js', [[1, moins, ['// résumé']]]), motifs).n, R.MAX_LIGNES);
    assert.equal(R.releverDiff('n’importe quoi', motifs).n, 0);
  });
});
