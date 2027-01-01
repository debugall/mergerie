'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const app = (m) => require(path.join(process.cwd(), 'src', m));

const poser = () => app('stock').poser('A', 3);
test('ajouter respecte le stock', () => { poser(); assert.equal(app('panier').ajouter([], 'A', 2), true); assert.equal(app('panier').ajouter([], 'A', 5), false); });
test('dispo n’existe plus', () => { assert.equal(app('stock').dispo, undefined); });
