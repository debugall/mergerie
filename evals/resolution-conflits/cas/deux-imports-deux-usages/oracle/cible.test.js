'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const app = (m) => require(path.join(process.cwd(), 'src', m));

const cmd = { id: 7, express: true, lignes: [{ prix: 30, quantite: 2 }] };
test('le résumé annonce la livraison', () => { assert.match(app('commande').resumer(cmd), /Livraison sous 1 jour/); });
