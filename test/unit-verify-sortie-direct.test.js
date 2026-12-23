'use strict';
/* La sortie d'une commande de vérificateur, en direct dans le journal (`src/verify/sortie-direct.js`) :
 * lignes recollées d'un morceau à l'autre, stdout et stderr chacun son reste, paquets, plafond qui garde les échecs,
 * compteur TAP qui ne compte pas deux fois un échec répété par sa suite. */

const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let fluxDirect; let masquerCouper;
before(() => {
  process.env.MERGERIE_DATA_DIR = process.env.MERGERIE_DATA_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'sortie-direct-'));
  ({ fluxDirect, masquerCouper } = require('../src/verify/sortie-direct'));   // eslint-disable-line global-require
});

const attendre = (cond) => new Promise((resolve, reject) => {
  const fin = Date.now() + 5000;
  const tour = () => (cond() ? resolve() : Date.now() > fin ? reject(new Error('délai')) : setTimeout(tour, 10));
  tour();
});

test('une ligne coupée entre deux morceaux est recollée ; stdout et stderr gardent chacun leur reste ; rien de vide', async () => {
  const lignes = [];
  const f = fluxDirect({ ecrire: (l) => lignes.push(l), periodeMs: 5 });
  f.pousser('out', 'premi');
  f.pousser('err', 'erreur en co');
  f.pousser('out', 'ère ligne\n\n  \nseconde\x1b[31m rouge\x1b[0m\r\nfin sans retour');
  await attendre(() => lignes.length === 2);
  assert.deepEqual(lignes, ['première ligne', 'seconde rouge'], 'écrites en direct, sans attendre la fin');
  f.pousser('err', 'urs\n');
  const r = f.terminer();
  assert.deepEqual(lignes, ['première ligne', 'seconde rouge', 'erreur en cours', 'fin sans retour']);
  assert.equal(r.tap, null, 'pas de TAP, pas de compteur');
});

test('TAP : le compteur avance en direct, une suite ne recompte pas l’échec de son sous-test, SKIP à part', async () => {
  const lignes = []; const statuts = [];
  const f = fluxDirect({ ecrire: (l) => lignes.push(l), statut: (s) => statuts.push(s), periodeMs: 5 });
  f.pousser('out', ['TAP version 13', '# Subtest: panier', '    ok 1 - total', '    not ok 2 - remise',
    '      ---', '      error: attendu 42', '      ...', '    ok 3 - a venir # SKIP', '    1..3', 'not ok 1 - panier',
    '# Subtest: seul', 'ok 2 - seul', '1..2', ''].join('\n'));
  await attendre(() => statuts.length > 0);
  assert.match(statuts.at(-1), /2 ok, 1 en échec, 1 sauté/);
  const r = f.terminer();
  assert.deepEqual(r.tap, { ok: 2, ko: 1, saut: 1, vu: true });
  assert.match(lignes.at(-1), /^Tests \(TAP\) : 2 ok, 1 en échec, 1 sauté$/, 'le compte final, écrit une fois au journal');
});

test('plafond : au-delà, les lignes sont comptées sans être écrites — sauf les échecs ; la dernière ligne le dit', () => {
  const lignes = [];
  const f = fluxDirect({ ecrire: (l) => lignes.push(l), periodeMs: 10000, max: 3, maxEchecs: 1 });
  f.pousser('out', ['un', 'deux', 'trois', 'quatre', 'not ok 1 - casse', 'cinq', 'not ok 2 - encore', ''].join('\n'));
  const r = f.terminer();
  assert.equal(r.masquees, 3, 'quatre, cinq, et le second échec au-delà de maxEchecs');
  assert.deepEqual(lignes.slice(0, 4), ['un', 'deux', 'trois', 'not ok 1 - casse']);
  assert.match(lignes[4], /3 lignes de sortie non affichées/);
  assert.match(lignes[5], /0 ok, 2 en échec/, 'le compteur compte tout, même ce qui n’est pas affiché');
});

test('bornes : une ligne sans fin n’accumule pas, l’indentation énorme ne coûte rien, les secrets déclarés sont masqués', () => {
  const lignes = [];
  const f = fluxDirect({ ecrire: (l) => lignes.push(l), periodeMs: 10000, masques: ['jeton-secret-123'] });
  for (let i = 0; i < 50; i++) f.pousser('out', 'x'.repeat(100000));
  f.pousser('out', 'reste de la longue ligne\nsuivante\n');
  f.pousser('out', `${' '.repeat(5_000_000)}ok 1 - profond\n`);
  f.pousser('err', 'npm ERR! token jeton-secret-123 refusé\n');
  f.terminer();
  assert.equal(lignes[0].length, 4000, 'le début de la ligne, borné');
  assert.equal(lignes[1], 'suivante', 'la fin de la longue ligne est jetée, la suivante arrive');
  assert.ok(lignes.every((l) => l.length <= 4000));
  assert.ok(lignes.includes('npm ERR! token *** refusé'));
  assert.ok(!lignes.some((l) => l.includes('jeton-secret-123')));
});

test('masques : le plus long d’abord, et un secret à cheval sur la coupure de ligne ne reste pas lisible à moitié', () => {
  const lignes = [];
  const f = fluxDirect({ ecrire: (l) => lignes.push(l), periodeMs: 10000, masques: ['abcdefgh', 'abcdefgh-ijklmnop', 'abcdefgh'] });
  f.pousser('out', 'clé abcdefgh-ijklmnop\n');
  f.pousser('out', `${'y'.repeat(3995)}abcdefgh-ijklmnop\n`);
  f.terminer();
  assert.equal(lignes[0], 'clé ***');
  assert.ok(!lignes[1].includes('abcd'), 'coupé après le masque, pas avant');
});

test('un secret coupé entre deux morceaux autour de la colonne 4000, ou noyé dans l’ANSI, reste masqué', () => {
  const lignes = [];
  const f = fluxDirect({ ecrire: (l) => lignes.push(l), periodeMs: 10000, masques: ['secret-0123456789'] });
  f.pousser('out', `${'z'.repeat(3995)}secret-01`);
  f.pousser('out', '23456789 et la suite\n');
  f.pousser('out', `${'\x1b[1m\x1b[0m'.repeat(2000)}secret-\x1b[0m`.replace('\x1b[0m', '') + '\n');
  f.pousser('out', `\x1b[31m${'w'.repeat(3990)}secret-0123456789\x1b[0m\n`);
  f.terminer();
  assert.ok(lignes.every((l) => !/secret-0/.test(l)), lignes.map((l) => l.slice(-30)).join(' | '));
});

test('des secrets entiers avant la coupe raccourcissent le texte : le secret coupé au bord ne reparaît pas pour autant', () => {
  const S = 'secret-0123456789';
  // Direct : trois secrets entiers en tête (le texte masqué rétrécit), un quatrième coupé par la fin de la fenêtre.
  const lignes = [];
  const f = fluxDirect({ ecrire: (l) => lignes.push(l), periodeMs: 10000, masques: [S] });
  const tete = `${S} ${S} ${S} `;
  f.pousser('out', `${tete}${'q'.repeat(4000 + S.length - tete.length - 6)}${S} fin\n`);
  f.terminer();
  assert.ok(!/secret|0123456789/.test(lignes[0]), lignes[0].slice(-40));
  // Sortie gardée : coupée en tête au milieu d'un secret, d'autres entiers ensuite.
  assert.equal(masquerCouper(`${S.slice(5)} ok ${S} puis ${S}`, [S], 1000, { garder: 'fin', coupeAvant: true }), ' ok *** puis ***');
  assert.equal(masquerCouper(`${'a'.repeat(30)}${S}${'b'.repeat(5)}`, [S], 10, { garder: 'fin' }), 'aa***bbbbb');
});

test('un masque préfixe ou suffixe d’un autre : le fragment du plus long ne survit pas, dans les deux sens de coupe', () => {
  const court = 'abcdefghij'; const long = 'abcdefghij-123456'; const fin = 'zz-abcdefghij';
  const masques = [court, long, fin];
  assert.equal(masquerCouper(`début ${long.slice(0, 13)}`, masques, 1000, { coupeAvant: true }), 'début ');
  assert.equal(masquerCouper(`${fin.slice(3)} suite`, masques, 1000, { garder: 'fin', coupeAvant: true }), ' suite');
  assert.equal(masquerCouper(`${long.slice(4)} et ${long}`, masques, 1000, { garder: 'fin', coupeAvant: true }), ' et ***');
});
