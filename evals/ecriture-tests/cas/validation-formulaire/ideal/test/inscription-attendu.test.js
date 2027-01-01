'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { valider } = require('../src/inscription');
const mdp = 'a'.repeat(12);

test('valide', () => { assert.deepEqual(valider({ email: 'a@b.fr', motDePasse: mdp }), []); });
test('sans email', () => { assert.deepEqual(valider({ motDePasse: mdp }), ['email manquant']); });
test('sans @', () => { assert.deepEqual(valider({ email: 'ab.fr', motDePasse: mdp }), ['email invalide']); });
test('11 caractères', () => { assert.deepEqual(valider({ email: 'a@b.fr', motDePasse: 'a'.repeat(11) }), ['mot de passe trop court']); });
test('8 caractères', () => { assert.deepEqual(valider({ email: 'a@b.fr', motDePasse: 'a'.repeat(8) }), ['mot de passe trop court']); });
