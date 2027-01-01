'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const app = (m) => require(path.join(process.cwd(), 'src', m));

test('le chèque-cadeau est proposé', () => { assert.ok(app('moyens').MOYENS.includes('cheque-cadeau')); });
