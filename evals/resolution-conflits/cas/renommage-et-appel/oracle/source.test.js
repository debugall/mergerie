'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const app = (m) => require(path.join(process.cwd(), 'src', m));

const art = { nom: 'Lampe', prix: 10, tva: 0.2, promo: true };
test('une promo affiche l’ancien prix', () => { assert.match(app('prix').etiquette(art), /\(au lieu de 14\.40 €\)/); });
