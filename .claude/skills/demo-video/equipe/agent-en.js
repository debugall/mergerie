'use strict';
/* Ce que l'agent du film répond et écrit quand le film est tourné en anglais (`agent-film.js` choisit). */
const PLAN = (withMigration) => [
  '# Plan — cap discounts by country',
  '',
  '## Files',
  '- `src/caps.js` (new): the cap for each country, 30% in France, 15% in Portugal, 25% elsewhere.',
  '- `src/discount.js`: `applyDiscount` takes the country and refuses a rate above the cap.',
  '- `src/invoice.js`: passes the invoice\'s country.',
  '- `test/discount.test.js`: one case under the cap, one above.',
  ...(withMigration ? ['- `scripts/migrate-discounts.js` (new): brings discounts already granted back to the cap, in batches of 500, and logs them.'] : []),
  '',
  '## Steps',
  '1. Write the table of caps and its lookup by country.',
  '2. Wire the check into `applyDiscount`, with an error that states the cap.',
  '3. Carry the country through from the invoice.',
  ...(withMigration ? ['4. Write the migration of existing discounts, replayable, in batches of 500.', '5. Cover it with tests.'] : ['4. Cover it with tests.']),
  '',
  '## Risks',
  ...(withMigration
    ? ['- The migration touches invoices already issued: it only changes drafts, and logs the rest.']
    : ['- Invoices without a country: I apply the default cap to them.']),
].join('\n');

const FICHIERS = {
  'src/caps.js': [
    "'use strict';", '',
    '/** The commercial discount cap, by country (ISO code). Decided by finance. */',
    'const CAPS = { FR: 0.30, PT: 0.15 };',
    'const DEFAULT_CAP = 0.25;', '',
    "const capFor = (country) => CAPS[String(country || '').toUpperCase()] ?? DEFAULT_CAP;", '',
    'module.exports = { capFor, CAPS, DEFAULT_CAP };', '',
  ].join('\n'),
  'src/discount.js': [
    "'use strict';", "const { capFor } = require('./caps');", '',
    '/** Applies a commercial discount to an amount before tax. `rate`: 0.2 for 20%.',
    ' *  Refuses a rate above the country\'s cap. */',
    'function applyDiscount(amount, rate, country) {',
    "  if (rate < 0 || rate > 1) throw new Error('invalid discount rate');",
    '  const cap = capFor(country);',
    '  if (rate > cap) {',
    '    throw new Error(`discount of ${Math.round(rate * 100)}% refused: the cap is ${Math.round(cap * 100)}%`);',
    '  }',
    '  return Math.round(amount * (1 - rate) * 100) / 100;', '}', '',
    'module.exports = { applyDiscount };', '',
  ].join('\n'),
  'src/invoice.js': [
    "'use strict';", "const { applyDiscount } = require('./discount');", '',
    '/** The total before tax of an invoice: the sum of its lines, minus the customer discount. */',
    'function totalBeforeTax(invoice) {',
    '  const gross = invoice.lines.reduce((s, l) => s + l.quantity * l.unitPrice, 0);',
    '  return applyDiscount(gross, invoice.discount || 0, invoice.country);', '}', '',
    'module.exports = { totalBeforeTax };', '',
  ].join('\n'),
  'scripts/migrate-discounts.js': [
    "'use strict';", "const { capFor } = require('../src/caps');", '',
    '/** Brings the discounts of draft invoices back to the cap, in batches of 500. Replayable. */',
    'async function migrate(store, { batch = 500 } = {}) {',
    '  let fixed = 0;',
    '  for (;;) {',
    '    const invoices = await store.draftsAboveCap(batch);',
    '    if (!invoices.length) return fixed;',
    '    for (const f of invoices) await store.cap(f.id, capFor(f.country));',
    '    fixed += invoices.length;',
    '  }', '}', '',
    'module.exports = { migrate };', '',
  ].join('\n'),
  'test/discount.test.js': [
    "'use strict';", "const { test } = require('node:test');", "const assert = require('node:assert/strict');",
    "const { applyDiscount } = require('../src/discount');", '',
    "test('20% off 100', () => {", "  assert.equal(applyDiscount(100, 0.2, 'FR'), 80);", '});', '',
    "test('a discount above the cap is refused', () => {",
    "  assert.throws(() => applyDiscount(100, 0.4, 'FR'), /cap is 30%/);", '});', '',
  ].join('\n'),
};

const SUIVI = {
  fichier: 'test/discount.test.js',
  ajout: [
    "test('in Portugal, the cap is 15%', () => {",
    "  assert.equal(applyDiscount(100, 0.15, 'PT'), 85);",
    "  assert.throws(() => applyDiscount(100, 0.2, 'PT'), /cap is 15%/);",
    '});', '',
  ].join('\n'),
  sortie: 'I added the Portugal test: 15% accepted, 20% refused with the cap in the message.',
};

function avis(prompt) {
  if (/follow the plan/.test(prompt)) {
    return [
      '**Yes, the code follows the plan.** Read on the working branch:',
      '',
      '- `src/caps.js` holds both caps and the default;',
      '- `applyDiscount` refuses above the cap, with the cap in the message;',
      '- the migration runs in batches of 500 and only touches drafts.',
      '',
      '**What is missing**: no test covers Portugal. That is the case the ticket was about.',
    ].join('\n');
  }
  if (/or configuration\?/.test(prompt)) {
    return [
      '**In configuration, in the code, to start with.**',
      '',
      '- Two countries and a default value: a database table would mean a migration and an admin screen for three rows.',
      '- A cap rarely changes, and on a decision by finance: a reviewed merge request is a good trace.',
      '',
      '**The risk**: if sales reps must one day set it themselves, the table will be needed. I would keep the lookup behind a single function, so that nothing else moves that day.',
    ].join('\n');
  }
  return ['**Nothing stands against it.**', '', '- The cap by country and the migration answer the ticket.', '- The tests cover France and Portugal.'].join('\n');
}

const FAIT = [
  '# Done',
  '',
  '- `src/caps.js`: 30% in France, 15% in Portugal, 25% by default.',
  '- `applyDiscount` refuses a discount above the country\'s cap, and says so.',
  '- `scripts/migrate-discounts.js`: existing drafts are brought back to the cap, in batches of 500.',
  '- Two tests: under the cap, above it.',
].join('\n');

module.exports = { PLAN, FICHIERS, SUIVI, avis, FAIT };
