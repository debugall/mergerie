'use strict';
/* src/core/zip.js — le mode Unix par entrée (export-pipeline.md § 7.3) : `lancer.sh` d'un export en code sort
   exécutable de l'archive. Le répertoire central porte le mode dans ses attributs externes, avec « fait sous
   Unix » ; une entrée sans mode reste écrite comme avant (les .docx et les sauvegardes ne changent pas). */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { zipper } = require('../src/core/zip');

/* Les entrées du répertoire central : nom, « version d'écriture », attributs externes. */
function central(zip) {
  let fin = zip.length - 22;
  while (fin >= 0 && zip.readUInt32LE(fin) !== 0x06054b50) fin -= 1;
  const n = zip.readUInt16LE(fin + 10);
  let o = zip.readUInt32LE(fin + 16);
  const out = [];
  for (let i = 0; i < n; i += 1) {
    assert.equal(zip.readUInt32LE(o), 0x02014b50);
    const lNom = zip.readUInt16LE(o + 28);
    const lExtra = zip.readUInt16LE(o + 30);
    const lCom = zip.readUInt16LE(o + 32);
    out.push({ nom: zip.toString('utf8', o + 46, o + 46 + lNom), faitPar: zip.readUInt16LE(o + 4), externes: zip.readUInt32LE(o + 38) });
    o += 46 + lNom + lExtra + lCom;
  }
  return out;
}

test('un mode donné est porté dans les attributs externes, avec le type fichier et « fait sous Unix »', () => {
  const zip = zipper([
    { nom: 'x/lancer.sh', data: Buffer.from('#!/bin/sh\necho ok\n'), mode: 0o755 },
    { nom: 'x/README.md', data: Buffer.from('# x\n'), mode: 0o644 },
    { nom: 'x/sans-mode.txt', data: Buffer.from('a') },
  ]);
  const [sh, md, sans] = central(zip);
  assert.equal(sh.faitPar >> 8, 3);
  assert.equal(sh.externes >>> 16, 0o100755);
  assert.equal(md.externes >>> 16, 0o100644);
  assert.equal(sans.faitPar, 20, 'sans mode : comme avant');
  assert.equal(sans.externes, 0);
});

test('une archive sans mode ne change pas d’un octet', () => {
  const e = [{ nom: 'a.txt', data: Buffer.from('bonjour') }];
  assert.deepEqual(zipper(e), zipper(e.map((x) => ({ ...x, mode: undefined }))));
});

test('unzip extrait lancer.sh exécutable', { skip: spawnSync('unzip', ['-v']).status !== 0 && 'unzip absent' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zip-mode-'));
  try {
    fs.writeFileSync(path.join(dir, 'a.zip'), zipper([{ nom: 'x/lancer.sh', data: Buffer.from('#!/bin/sh\necho ok\n'), mode: 0o755 }, { nom: 'x/b.txt', data: Buffer.from('b'), mode: 0o644 }]));
    const r = spawnSync('unzip', ['-q', 'a.zip'], { cwd: dir });
    assert.equal(r.status, 0, String(r.stderr));
    assert.equal(fs.statSync(path.join(dir, 'x', 'lancer.sh')).mode & 0o777, 0o755);
    assert.equal(fs.statSync(path.join(dir, 'x', 'b.txt')).mode & 0o111, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
