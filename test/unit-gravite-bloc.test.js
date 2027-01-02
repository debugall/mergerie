'use strict';
/* Ce qu'un petit modèle écrit de travers : la fin d'un bloc, la gravité d'un constat, une ligne qui n'existe pas. */
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let refermer; let controle; let resolution;
before(() => {
  process.env.MERGERIE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gravite-'));
  /* eslint-disable global-require */
  ({ refermer } = require('../src/core/bloc'));
  controle = require('../src/review/controle-constats');
  resolution = require('../src/git/resolution');
});

test('la fin écrite à l’envers est acceptée, au bon nonce seulement ; un bloc tronqué reste tronqué', () => {
  const ligne = 'major | a.js | 3 | Titre';
  const bloc = (fin) => `# R\n<<<FINDINGS ab12\n${ligne}\n${fin}`;
  assert.equal(refermer(bloc('>>>FINDINGS ab12'), 'FINDINGS', 'ab12'), bloc('FINDINGS ab12>>>'));
  for (const fin of ['>>>FINDINGS zz99', '>>>FINDINGS', '<<<FINDINGS ab12x', 'et >>>FINDINGS ab12 au milieu', '']) {
    assert.equal(refermer(bloc(fin), 'FINDINGS', 'ab12'), bloc(fin), fin);
  }
  // L'ouverture répétée en dernière ligne vaut fin ; suivie d'autre chose, c'est un bloc recommencé.
  assert.equal(refermer(`${bloc('<<<FINDINGS ab12')}\n\n`, 'FINDINGS', 'ab12'), `${bloc('FINDINGS ab12>>>')}\n\n`);
  const recommence = `${bloc('<<<FINDINGS ab12')}\n${ligne}`;
  assert.equal(refermer(recommence, 'FINDINGS', 'ab12'), recommence);
  const juste = `${bloc('FINDINGS ab12>>>')}\n>>>FINDINGS ab12`;
  assert.equal(refermer(juste, 'FINDINGS', 'ab12'), juste, 'une vraie fin : rien n’est touché');
  const { markdown, block } = resolution.splitFindings(`${bloc('>>>FINDINGS ab12')}\nsuite`, 'ab12');
  assert.equal(block.trim(), ligne);
  assert.match(markdown, /suite/);
});

test('le contrôleur baisse une gravité, ne la relève jamais', () => {
  const findings = ['major', 'minor', 'blocker', 'major'].map((severity, i) => ({ fingerprint: `f${i}`, file: 'a.js', line: 1, severity, title: `T${i}` }));
  const v = controle.lireVerdicts('<<<VERDICTS n1\n1 | confirmed:minor | faible\n2 | confirmed:blocker | non\n3 | confirmed : major | trop\n4 | confirmed:énorme | x\n>>>VERDICTS n1', 'n1', 4);
  const r = controle.assembler(findings, new Map(), findings, v);
  assert.deepEqual(r.map((x) => [x.verdict, x.gravite]), [['confirmed', 'minor'], ['confirmed', undefined], ['confirmed', 'major'], ['confirmed', undefined]]);
  const p = controle.promptRevision({ verdicts: r, brouillonRel: 'b.md' });
  assert.match(p, /minor\] a\.js:1 — T0/);
  // Un bloquant que le contrôleur dit surclassé ne rend plus la note incohérente.
  assert.equal(controle.gardeFous([{ fingerprint: 'f2' }], r, 8).noteBloquant, false);
});

test('une ligne hors du fichier : réfutée par le contrôle, effacée quand le constat reste', async () => {
  const f = [{ fingerprint: 'x', file: 'a.js', line: 14, severity: 'blocker', title: 'Vrai défaut' }, { fingerprint: 'y', file: 'a.js', line: 2, severity: 'minor', title: 'B' }];
  const m = await controle.controleMecanique(f, async () => 'un\ndeux\n');
  assert.equal(m.get('x').verdict, 'refuted');
  assert.deepEqual(controle.sansLigneFausse(f, m).map((x) => x.line), [null, 2]);
});
