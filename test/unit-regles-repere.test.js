'use strict';
/* Le repère d'une règle dans un constat, et son voyage entre postes. */
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let resolution; let mesure; let store; let db;
before(() => {
  process.env.MERGERIE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'regles-repere-'));
  /* eslint-disable global-require */
  db = require('../src/db');
  resolution = require('../src/git/resolution');
  mesure = require('../src/review/mesure-regles');
  store = require('../src/data/store-registry');
});

test('le repère est ôté du titre avant l’empreinte, sous toutes ses écritures ; seule une règle envoyée est crue', () => {
  const regles = new Map([[12, 'uid-12']]);
  const un = (titre) => resolution.parseFindings(`major | a.js | 3 | ${titre}`, { regles })[0];
  const nu = un('Valeur nulle');
  assert.equal(nu.rule_uid, undefined);
  for (const t of ['Valeur nulle [R12]', 'Valeur nulle (R12)', 'Valeur nulle | [R12]', 'Valeur nulle [R99] [R12]', 'Valeur nulle [R99], [R12]']) {
    assert.deepEqual([un(t).title, un(t).fingerprint, un(t).rule_uid], ['Valeur nulle', nu.fingerprint, 'uid-12'], t);
  }
  assert.equal(un('Valeur nulle [R99]').rule_uid, undefined);
  assert.equal(un('Lire tab[R12] hors bornes').title, 'Lire tab[R12] hors bornes', 'au milieu du titre, ce n’est pas un repère');
  assert.equal(resolution.parseFindings('major | a.js | 3 | Valeur nulle [R12]')[0].title, 'Valeur nulle', 'ôté même sans règle connue');
});

test('une ligne démesurée d’espaces, de barres ou de repères ne bloque pas la lecture', () => {
  for (const motif of [' ', ' | ', '[R1', ' [R1]']) {
    const t0 = process.hrtime.bigint();
    resolution.parseFindings(`major | a.js | 3 | Titre${motif.repeat(20000)}x`, { regles: new Map([[1, 'u']]) });
    resolution.parseFindings(`major | a.js | 3 | Titre${motif.repeat(20000)}`, { regles: new Map([[1, 'u']]) });
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    assert.ok(ms < 3000, `${JSON.stringify(motif)} : ${Math.round(ms)} ms`);
  }
});

test('une réécriture sans repère reprend la règle du même constat, jamais celle d’un autre', () => {
  const avant = [{ fingerprint: 'x', rule_uid: 'u1' }, { fingerprint: 'y' }];
  assert.deepEqual(mesure.heriter([{ fingerprint: 'x' }, { fingerprint: 'y' }, { fingerprint: 'x', rule_uid: 'u2' }], avant).map((f) => f.rule_uid), ['u1', undefined, 'u2']);
});

test('partage : rule_trial reste sur le poste, les colonnes de la base neuve sont là', () => {
  assert.equal(store.REGISTRE ? store.REGISTRE.find((e) => e.table === 'rule_trial').famille : 'L', 'L');
  const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  assert.ok(cols('finding').includes('rule_uid'));
  assert.ok(cols('review_version').includes('rules_json'));
});
