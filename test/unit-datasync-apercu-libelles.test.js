'use strict';
/* L'APERÇU DU RATTACHEMENT NOMME CHAQUE FAMILLE. Il compte table par table ce qui partirait, sous
   la clé `datasync.apercu.<famille>` : une table partagée sans famille s'affichait sous son nom
   brut (« datasync.apercu.repo_group », « datasync.apercu.ticket_spec »…). Une table qui devient
   partagée doit donc arriver avec son libellé, dans les deux langues. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Rien de `src/` ne se charge avant : sans cette variable, ce serait la base vivante du poste.
process.env.MERGERIE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mergerie-apercu-'));

const store = require('../src/data/store');
const dict = require('../public/i18n/index.js');

test('chaque table partagée a un libellé d’aperçu, en français et en anglais', () => {
  const tables = store.tablesFichier();
  assert.ok(tables.includes('repo_group') && tables.includes('ticket_spec'), 'les tables du constat sont bien partagées');
  const manquants = [];
  for (const table of tables) {
    const cle = `datasync.apercu.${store.groupeApercu(table)}`;
    for (const lang of ['fr', 'en']) if (dict[lang][cle] == null) manquants.push(`${lang} ${cle} (${table})`);
  }
  assert.deepEqual(manquants, []);
});
