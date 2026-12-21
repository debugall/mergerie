'use strict';
/* L'INSTALLATION DE MERGERIE SOUS LA POLITIQUE (revue RSSI, B4) : écarts seulement, jamais un blocage, rien hors
   politique. Une copie modifiée change d'empreinte ; un dossier en lecture seule n'est pas « modifiable ». */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { preparerPolitique } = require('./helpers/politique');

describe('Installation de Mergerie sous la politique (B4)', () => {
  let pol; let politique; let installation; let racine; let node;
  const relire = (contenu) => { if (contenu === null) pol.retirer(); else pol.poser(contenu); return politique.relire(); };
  const ecrire = (rel, txt) => { fs.mkdirSync(path.dirname(path.join(racine, rel)), { recursive: true }); fs.writeFileSync(path.join(racine, rel), txt); };

  before(() => {
    process.env.MERGERIE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'installation-'));
    pol = preparerPolitique();
    /* eslint-disable global-require */
    politique = require('../src/core/politique');
    installation = require('../src/core/installation');
    /* eslint-enable global-require */
    racine = fs.mkdtempSync(path.join(os.tmpdir(), 'mergerie-code-'));
    ecrire('package.json', JSON.stringify({ name: 'mergerie', version: '1.2.3', files: ['bin', 'src'] }));
    ecrire('src/a.js', 'a');
    ecrire('bin/m.js', 'm');
    ecrire('src/node_modules/x.js', 'ignoré');
    ecrire('docs/hors-paquet.md', 'ignoré');
    node = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'node-')), 'node');
  });
  after(() => {
    for (const d of [racine, path.join(racine, 'src'), path.join(racine, 'bin'), path.dirname(node)]) { try { fs.chmodSync(d, 0o755); } catch { /* déjà retiré */ } }
    pol.retirer();
    politique.relire();
  });

  test('l’empreinte couvre le code publié, et une copie modifiée en change', async () => {
    assert.deepEqual(installation.fichiers(racine), ['bin/m.js', 'package.json', 'src/a.js']);
    const a = await installation.calculerEmpreinte(racine);
    assert.match(a.empreinte, /^[0-9a-f]{64}$/);
    assert.equal(a.fichiers, 3);
    assert.equal((await installation.calculerEmpreinte(racine)).empreinte, a.empreinte, 'stable');
    ecrire('docs/hors-paquet.md', 'changé');
    assert.equal((await installation.calculerEmpreinte(racine)).empreinte, a.empreinte, 'hors du paquet : sans effet');
    ecrire('src/a.js', 'a // politique ignorée');
    assert.notEqual((await installation.calculerEmpreinte(racine)).empreinte, a.empreinte, 'copie modifiée : autre empreinte');
    ecrire('src/a.js', 'a');
  });

  test('hors politique : aucun écart, aucun état — même installation modifiable et version ancienne', () => {
    relire(null);
    assert.deepEqual(installation.ecarts({ racine, node, version: '0.0.1', empreinte: 'f'.repeat(64) }), []);
    assert.equal(installation.etat(), null);
  });

  test('sous politique : installation modifiable, version_min, empreintes — des écarts, jamais un blocage', async () => {
    const { empreinte } = await installation.calculerEmpreinte(racine);
    relire({ installation: { version_min: '1.3.0', empreintes: ['0'.repeat(64)] } });
    assert.equal(politique.etat().etat, 'appliquee', 'la politique s’applique : rien n’est restreint');
    assert.deepEqual(installation.ecarts({ racine, node, version: '1.2.3', empreinte }),
      ['installation-modifiable', 'installation-version', 'installation-empreinte']);
    // Empreinte admise, version suffisante.
    relire({ installation: { version_min: '1.2.3', empreintes: [empreinte.toUpperCase()] } });
    assert.deepEqual(installation.ecarts({ racine, node, version: '1.2.3', empreinte }), ['installation-modifiable']);
    assert.equal(installation.versionInferieure('1.10.0', '1.9.9'), false);
    assert.equal(installation.versionInferieure('1.2.3-rc.1', '1.2.4'), true);
    // Code et Node en lecture seule (installation par la DSI) : plus d'écart. Root écrit partout : rien à prouver.
    if (process.getuid && process.getuid() !== 0) {
      for (const d of [path.join(racine, 'src'), racine, path.dirname(node)]) fs.chmodSync(d, 0o555);
      assert.deepEqual(installation.ecarts({ racine, node, version: '1.2.3', empreinte }), []);
    }
    // Le serveur, lui, publie son état (version, empreinte une fois calculée) dans la conformité.
    const e = installation.etat();
    assert.equal(e.racine, installation.RACINE);
    assert.match(e.version, /^\d+\.\d+\.\d+/);
  });

  test('schéma : une version ou une empreinte mal formées rendent la politique invalide', () => {
    for (const mauvais of [{ version_min: 'latest' }, { empreintes: ['abc'] }, { empreintes: [] }, { inconnue: 1 }]) {
      relire({ installation: mauvais });
      assert.equal(politique.etat().etat, 'restreint', JSON.stringify(mauvais));
    }
    relire(null);
  });
});
