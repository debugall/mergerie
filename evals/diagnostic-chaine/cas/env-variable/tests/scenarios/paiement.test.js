'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

// Le bac à sable du prestataire de paiement : sa clé vient du fichier d'environnement du poste de CI.
test('le bac à sable de paiement est configuré', () => {
  const cle = process.env.BOUTIQUE_CLE_API;
  if (!cle) throw new Error('BOUTIQUE_CLE_API manquante : les scénarios de paiement se lancent avec le fichier .env du poste de CI');
  assert.match(cle, /^sk_test_/);
});
