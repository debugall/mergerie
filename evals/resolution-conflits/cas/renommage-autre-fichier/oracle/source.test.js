'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const app = (m) => require(path.join(process.cwd(), 'src', m));

const poser = () => app('stock').poser('A', 3);
test('une quantité nulle est refusée', () => { poser(); assert.equal(app('panier').ajouter([], 'A', 0), false); });
