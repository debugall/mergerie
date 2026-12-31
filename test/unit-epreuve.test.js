'use strict';
/* L'épreuve du vérificateur, sa partie pure (`verify/epreuve-pur.js`) : lignes candidates, lecture de la réponse de
   l'agent, contrôle mécanique, découpage des commandes, classement d'un run cassé, chiffre et estimation. Pas de base,
   pas de disque : ce qui décide se prouve ici, ce qui exécute dans `e2e-epreuve*.test.js`. */
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const pur = require('../src/verify/epreuve-pur');

const SRC = 'function prix(q) {\n  if (q >= 10) return 9;\r\n  return 10;\n}\n';
const contenus = { 'src/prix.js': SRC, 'src/util.js': 'export const a = 1;\n' };
const contenu = (f, n) => pur.lireLigne(contenus[f], n);
const classe = (f) => (f.startsWith('test/') ? 'test' : f.endsWith('.md') ? 'neutre' : 'code');
const ancrables = new Map([
  ['src/prix.js', new Map([[1, { old_line: 1 }], [2, { old_line: null }], [3, { old_line: null }]])],
  ['test/prix.test.js', new Map([[1, { old_line: null }]])],
  ['README.md', new Map([[1, { old_line: null }]])],
]);

describe('lignes et clés', () => {
  test('lireLigne retire le \\r, rend null hors du fichier et sur la ligne vide finale', () => {
    assert.equal(pur.lireLigne(SRC, 2), '  if (q >= 10) return 9;');
    assert.equal(pur.lireLigne(SRC, 4), '}');
    assert.equal(pur.lireLigne(SRC, 5), null);
    assert.equal(pur.lireLigne(SRC, 0), null);
    assert.equal(pur.lireLigne(null, 1), null);
  });
  test('remplacerLigne garde la fin de ligne de la ligne remplacée, octet pour octet ailleurs', () => {
    const casse = pur.remplacerLigne(SRC, 2, '  if (q > 10) return 9;');
    assert.equal(casse, 'function prix(q) {\n  if (q > 10) return 9;\r\n  return 10;\n}\n');
    assert.equal(pur.remplacerLigne(casse, 2, '  if (q >= 10) return 9;'), SRC);
    assert.equal(pur.remplacerLigne(SRC, 99, 'x'), null);
  });
  test('cleLigne : même fichier et même contenu aux espaces près → même clé ; autre fichier → autre clé', () => {
    assert.equal(pur.cleLigne('a.js', '  if (x)   y; '), pur.cleLigne('a.js', 'if (x) y;'));
    assert.notEqual(pur.cleLigne('a.js', 'if (x) y;'), pur.cleLigne('b.js', 'if (x) y;'));
    assert.match(pur.cleLigne('a.js', 'x'), /^[0-9a-f]{64}$/);
  });
  test('lignesCandidates : ajoutées ou modifiées, dans du code, non vides, hors écartées', () => {
    const c = pur.lignesCandidates(ancrables, { classe, contenu });
    assert.deepEqual([...c.keys()], ['src/prix.js']);
    assert.deepEqual([...c.get('src/prix.js')].sort(), [2, 3]);
    const ec = new Set([pur.cleLigne('src/prix.js', 'return 10;')]);
    assert.deepEqual([...pur.lignesCandidates(ancrables, { classe, contenu, ecartees: ec }).get('src/prix.js')], [2]);
    assert.equal(pur.lignesCandidates(new Map([['README.md', new Map([[1, { old_line: null }]])]]), { classe, contenu }).size, 0);
  });
});

describe('lecture de la réponse de l’agent', () => {
  const N = 'a1b2';
  const bloc = (...l) => `préambule\n${pur.START(N)}\n${l.join('\n')}\n${pur.END(N)}\nfin`;
  const ok = JSON.stringify({ file: 'src/prix.js', line: 2, before: '  if (q >= 10) return 9;', after: '  if (q > 10) return 9;', rule: 'borne' });
  test('un bloc au bon nonce est lu, les lignes illisibles comptées', () => {
    const r = pur.lireProposition(bloc(ok, 'pas du json', '[1,2]', JSON.stringify({ file: '../x', line: 1, before: 'a', after: 'b' })), N);
    assert.equal(r.propositions.length, 1);
    assert.equal(r.illisibles, 3);
    assert.equal(r.propositions[0].rule, 'borne');
  });
  test('bloc absent, tronqué, vide ou au mauvais nonce → null', () => {
    assert.equal(pur.lireProposition('rien', N), null);
    assert.equal(pur.lireProposition(`${pur.START(N)}\n${ok}\n`, N), null);
    assert.equal(pur.lireProposition(`${pur.START(N)}\n\n${pur.END(N)}`, N), null);
    assert.equal(pur.lireProposition(bloc(ok).replaceAll(N, 'zzzz'), N), null);
    assert.equal(pur.lireProposition(bloc('pas du json'), N), null);
  });
  test('chemins absolus, ligne non entière, champs trop longs : illisibles', () => {
    const r = pur.lireProposition(bloc(ok,
      JSON.stringify({ file: '/etc/passwd', line: 1, before: 'a', after: 'b' }),
      JSON.stringify({ file: 'a.js', line: 1.5, before: 'a', after: 'b' }),
      JSON.stringify({ file: 'a.js', line: 1, before: 'a', after: 'x'.repeat(2001) })), N);
    assert.equal(r.propositions.length, 1);
    assert.equal(r.illisibles, 3);
  });
  test('au plus 50 lignes lues', () => {
    const r = pur.lireProposition(bloc(...Array.from({ length: 60 }, () => ok)), N);
    assert.equal(r.propositions.length, 50);
  });
});

describe('contrôle mécanique', () => {
  const candidates = pur.lignesCandidates(ancrables, { classe, contenu });
  const ctx = { candidates, fichiers: new Set(ancrables.keys()), contenu, classe, plafond: 2 };
  const P = (o) => ({ file: 'src/prix.js', line: 2, before: '  if (q >= 10) return 9;', after: '  if (q > 10) return 9;', rule: '', ...o });
  const raisons = (props, c = ctx) => pur.controlerPropositions(props, c).refusees.map((r) => r.raison);
  test('une proposition qui tient est acceptée', () => {
    const r = pur.controlerPropositions([P({})], ctx);
    assert.equal(r.acceptees.length, 1);
    assert.equal(r.refusees.length, 0);
  });
  test('chaque refus a son code, dans l’ordre des contrôles', () => {
    assert.deepEqual(raisons([P({ file: 'src/ailleurs.js' })]), ['fichier-hors-diff']);
    assert.deepEqual(raisons([P({ file: 'test/prix.test.js', line: 1 })]), ['fichier-test']);
    assert.deepEqual(raisons([P({ file: 'README.md', line: 1 })]), ['fichier-neutre']);
    assert.deepEqual(raisons([P({})], { ...ctx, ecartees: new Set([pur.cleLigne('src/prix.js', '  if (q >= 10) return 9;')]) }), ['deja-ecartee']);
    assert.deepEqual(raisons([P({ line: 1, before: 'function prix(q) {' })]), ['ligne-hors-diff']);
    assert.deepEqual(raisons([P({ before: '  if (q >= 11) return 9;' })]), ['avant-different']);
    assert.deepEqual(raisons([P({ after: 'a\nb' })]), ['apres-multiligne']);
    assert.deepEqual(raisons([P({ after: '  if (q >= 10) return 9;' })]), ['apres-identique']);
    assert.deepEqual(raisons([P({ after: 'if (q >= 10)   return 9;' })]), ['apres-espaces']);
    assert.deepEqual(raisons([P({ after: `x${' y'.repeat(200)}` })]), ['apres-trop-long']);
    assert.deepEqual(raisons([P({}), P({ after: '  if (q < 10) return 9;' })]), ['doublon-ligne']);
    assert.deepEqual(raisons([P({}), P({ line: 3, before: '  return 10;', after: '  return 11;' }), P({ line: 3, before: '  return 10;', after: '  return 0;' })],
      { ...ctx, plafond: 1 }), ['plafond', 'plafond']);
  });
  test('le \\r d’un avant recopié depuis un fichier CRLF ne fait pas refuser', () => {
    assert.equal(pur.controlerPropositions([P({ before: '  if (q >= 10) return 9;\r' })], ctx).acceptees.length, 1);
  });
});

describe('les trois listes de commandes', () => {
  const g = (c) => ({ command: c, scope: 'global' });
  const r = (c) => ({ command: c, scope: 'repo' });
  test('montage jusqu’à la dernière commande de dépôt, dépôt seules, démontage après', () => {
    const d = pur.decouperCommandes([g('up'), r('install'), g('seed'), r('test'), g('down')]);
    assert.deepEqual(d.montage.map((c) => c.command), ['up', 'install', 'seed', 'test']);
    assert.deepEqual(d.depot.map((c) => c.command), ['install', 'test']);
    assert.deepEqual(d.demontage.map((c) => c.command), ['down']);
    assert.deepEqual(d.auMilieu.map((c) => c.command), ['seed']);
  });
  test('sans commande de dépôt : tout au montage, rien à rejouer', () => {
    const d = pur.decouperCommandes([g('a'), g('b')]);
    assert.equal(d.montage.length, 2);
    assert.equal(d.depot.length, 0);
    assert.equal(d.demontage.length, 0);
  });
});

describe('classer un run cassé', () => {
  const temoin = { status: 'pass', failed: [], passed: ['prix > 10', 'instable', 'x'] };
  const rouge = (tests, src = 'tap') => ({ run: { status: 'fail', detail_source: src, failed: tests.map((t) => ({ test: t })) } });
  test('un test nommé nouveau rouge → détectée', () => {
    assert.deepEqual(pur.classerCassure(temoin, rouge(['prix > 10'])), { outcome: 'detected', reason: null, failed: ['prix > 10'] });
  });
  test('tout passe → non détectée', () => {
    assert.equal(pur.classerCassure(temoin, { run: { status: 'pass', failed: [], detail_source: 'tap' } }).outcome, 'undetected');
  });
  test('invalides : arrêt, délai, plantage, rouge anonyme, seulement des instables', () => {
    assert.equal(pur.classerCassure(temoin, rouge(['x']), [], { arrete: true }).reason, 'stopped');
    assert.equal(pur.classerCassure(temoin, { erreur: 'délai' }, [], { delai: true }).reason, 'timeout');
    assert.equal(pur.classerCassure(temoin, { erreur: 'boum' }).reason, 'crash');
    assert.equal(pur.classerCassure(temoin, rouge(['x'], 'exit')).reason, 'no-named-test');
    assert.equal(pur.classerCassure(temoin, rouge([])).reason, 'no-named-test');
    assert.equal(pur.classerCassure(temoin, rouge(['instable']), ['instable']).reason, 'flaky-only');
  });
  test('un test déjà rouge au témoin ne compte pas', () => {
    assert.equal(pur.classerCassure({ failed: [{ test: 'vieux' }], passed: [] }, rouge(['vieux'])).reason, 'no-named-test');
  });
  test('une cassure qui ne compile pas : le « test » au nom du fichier, inconnu du témoin, n’est pas une détection', () => {
    assert.deepEqual(pur.classerCassure(temoin, rouge(['test/remise.test.js'])), { outcome: 'invalid', reason: 'unknown-test', failed: [] });
    // Un témoin sans noms verts (ancien run, rapport illisible) ne prouve rien : rien n'est compté.
    assert.equal(pur.classerCassure({ status: 'pass', failed: [] }, rouge(['prix > 10'])).reason, 'unknown-test');
  });
  test('un test connu au milieu d’inconnus suffit, et lui seul est cité', () => {
    assert.deepEqual(pur.classerCassure(temoin, rouge(['test/remise.test.js', 'prix > 10'])), { outcome: 'detected', reason: null, failed: ['prix > 10'] });
  });
});

describe('les noms des tests verts, pour le témoin', () => {
  const verify = require('../src/verify/verify'); // eslint-disable-line global-require
  test('TAP : les feuilles vertes, sous le nom de leurs parents ; ni les rouges, ni les sautées, ni les todo', () => {
    const tap = verify.parserTap([
      'TAP version 13', '# Subtest: remise', '    ok 1 - dès 100', '    not ok 2 - facture', '    ok 3 - plus tard # SKIP', '    ok 4 - un jour # TODO',
      '    1..4', 'not ok 1 - remise', 'ok 2 - prix', '1..2',
    ].join('\n'));
    assert.deepEqual(tap.verts, ['remise › dès 100', 'prix']);
    assert.equal(tap.verts_tronques, false);
  });
  test('JUnit : les testcase sans échec ni saut', () => {
    const j = verify.parserJUnit('<testsuite><testcase classname="remise" name="dès 100"/><testcase classname="remise" name="facture"><failure message="non"/></testcase><testcase name="plus tard"><skipped/></testcase></testsuite>');
    assert.deepEqual(j.verts, ['remise › dès 100']);
  });
  test('le run ne les porte que si on les demande : une vérification ne les range pas', () => {
    const detail = verify.fusionnerDetails([{ tests: [], verts: ['a'], total: 1, source: 'tap' }, { tests: [], verts: ['b'], verts_tronques: true, total: 1, source: 'tap' }]);
    const res = [{ command: 'npm test', code: 0, duration_ms: 1, output: '' }];
    assert.equal(verify.composerRunCommandes(res, detail).passed, undefined);
    const run = verify.composerRunCommandes(res, detail, { verts: true });
    assert.deepEqual(run.passed, ['a', 'b']);
    assert.equal(run.passed_tronque, true);
  });
});

describe('chiffre et estimation', () => {
  test('détectées sur détectées + non détectées, moins les écartées ; le reste n’y entre pas', () => {
    const items = [
      { outcome: 'detected', line_key: 'a' }, { outcome: 'undetected', line_key: 'b' }, { outcome: 'undetected', line_key: 'c' },
      { outcome: 'invalid', line_key: 'd' }, { outcome: 'refused', line_key: 'e' }, { outcome: 'skipped', line_key: 'f' },
    ];
    assert.deepEqual(pur.chiffre(items), { detectees: 1, total: 3 });
    assert.deepEqual(pur.chiffre(items, new Set(['c'])), { detectees: 1, total: 2 });
  });
  test('estimation : durée × (cassures + témoin) ; plafond 6 × la durée, au moins 10 min', () => {
    assert.deepEqual(pur.estimer(60000, 4), { estimation_ms: 300000, plafond_ms: 600000 });
    assert.deepEqual(pur.estimer(300000, 4), { estimation_ms: 1500000, plafond_ms: 1800000 });
    assert.equal(pur.estimer(0, 4).plafond_ms, 600000);
  });
});
