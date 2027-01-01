'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { rendreFil, rendreCommentaire } = require('../src/commentaires');

test('le fil rend un élément par commentaire', () => {
  const html = rendreFil([{ auteur: 'Ana', texte: 'ok' }, { auteur: 'Léo', texte: 'vu' }]);
  assert.equal((html.match(/<li/g) || []).length, 2);
});

test('le nom de l’auteur est échappé', () => {
  assert.match(rendreCommentaire({ auteur: '<i>x</i>', texte: 'a' }), /&lt;i&gt;/);
});
