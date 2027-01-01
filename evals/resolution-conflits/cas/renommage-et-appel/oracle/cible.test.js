'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const app = (m) => require(path.join(process.cwd(), 'src', m));

const art = { nom: 'Lampe', prix: 10, tva: 0.2, promo: true };
test('prixTTC est exporté, calc ne l’est plus', () => { assert.equal(app('prix').prixTTC(art), 12); assert.equal(app('prix').calc, undefined); });
test('l’étiquette donne le TTC', () => { assert.match(app('prix').etiquette(art), /^Lampe : 12\.00 €/); });
