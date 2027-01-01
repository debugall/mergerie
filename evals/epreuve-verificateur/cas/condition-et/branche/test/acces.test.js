'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { peutCommander } = require('../src/acces');

test('actif et majeur : oui', () => { assert.equal(peutCommander({ actif: true, majeur: true }), true); });
test('ni l’un ni l’autre : non', () => { assert.equal(peutCommander({ actif: false, majeur: false }), false); });
