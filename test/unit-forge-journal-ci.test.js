'use strict';
/* Le journal d'un job de CI tel qu'on le lit dans Mergerie (`src/forge/journal-ci.js`) : couleurs, sections GitLab,
   retours chariot et horodatages GitHub retirés ; la FIN gardée dans une borne de lignes et d'octets ; les jetons
   de ce poste et ce qui ressemble à un secret masqués. Pur : rien de `src/` qui touche une base. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { nettoyerJournal, etatJobGitlab, MAX_LIGNES } = require('../src/forge/journal-ci');

test('couleurs, sections, retours chariot et horodatages retirés', () => {
  const r = nettoyerJournal('\x1b[0Ksection_start:1766400000:prepare[collapsed=true]\r\x1b[0KPréparation\n'
    + '2026-12-01T10:00:00.1234567Z bonjour\n10%\r55%\r100%\r\n\x1b[31;1mERREUR\x1b[0m\nsection_end:1766400001:prepare\r\x1b[0K\n');
  assert.equal(r.texte, 'Préparation\nbonjour\n100%\nERREUR\n');
  assert.equal(r.tronque, false);
});

test('la fin est gardée, bornée en lignes puis en octets', () => {
  const r = nettoyerJournal(Array.from({ length: MAX_LIGNES + 500 }, (_, i) => `l${i}`).join('\n'));
  assert.equal(r.tronque, true);
  assert.equal(r.lignes, MAX_LIGNES + 500);
  assert.equal(r.montrees, MAX_LIGNES);
  assert.match(r.texte, /^l500\n/);
  assert.match(r.texte, /l2499$/);
  const gros = nettoyerJournal(Array.from({ length: 300 }, (_, i) => `${i} ${'x'.repeat(2000)}`).join('\n'));
  assert.equal(gros.tronque, true);
  assert.ok(Buffer.byteLength(gros.texte) <= 400 * 1024);
  assert.match(gros.texte, /^\d+ x/, 'coupé sur une frontière de ligne');
  assert.match(gros.texte, /299 x+$/);
});

test('les valeurs exactes données et les motifs de jetons sont masqués', () => {
  const r = nettoyerJournal('echo s3cr3t-du-poste-42\ntoken=glpat-abcdefghijklmnopqrstuvwx fin\ncourt=abc\n', { masques: ['s3cr3t-du-poste-42', 'abc'] });
  assert.equal(r.texte, 'echo [secret masqué]\ntoken=[secret masqué] fin\ncourt=abc');
});

test('une clé privée est masquée en entier — bloc complet, bloc sans fin, fin orpheline après la coupe', () => {
  const bloc = '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\nqwerty\n-----END RSA PRIVATE KEY-----';
  assert.equal(nettoyerJournal(`avant\n${bloc}\naprès\n`).texte, 'avant\n[clé privée masquée]\naprès');
  assert.equal(nettoyerJournal('x\n-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXk\nsuite\n').texte, 'x\n[clé privée masquée]');
  // Le début du bloc est parti avec la coupe des 2 000 lignes : son corps et sa fin restent, et sont masqués.
  const orpheline = Array.from({ length: MAX_LIGNES + 10 }, (_, i) => `k${i}`).join('\n') + '\n-----END PRIVATE KEY-----\nfin\n';
  assert.equal(nettoyerJournal(`-----BEGIN PRIVATE KEY-----\n${orpheline}`.replace('-----BEGIN PRIVATE KEY-----\n', 'pas une clé\n')).texte.split('\n')[0], '[clé privée masquée]');
});

test('un brut énorme est coupé à sa fin avant tout traitement, sans inventer le total, et reste rapide', () => {
  const debut = Date.now();
  const r = nettoyerJournal(`${'section_start:1:a['.padEnd(5000, 'x')}\n`.repeat(1000) + 'dernière\n');
  assert.ok(Date.now() - debut < 2000);
  assert.equal(r.tronque, true);
  assert.equal(r.lignes, null, 'le total n’est pas connu');
  assert.match(r.texte, /dernière$/);
});

test('l’état d’un job GitLab sur le vocabulaire commun', () => {
  assert.deepEqual(['success', 'failed', 'running', 'created', 'waiting_for_resource', 'manual', 'skipped', 'canceling', ''].map(etatJobGitlab),
    ['success', 'failed', 'running', 'pending', 'pending', 'manual', 'skipped', 'canceled', 'pending']);
});
