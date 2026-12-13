'use strict';
/* LE GRAPHE EN MÉMOIRE DE `gitgraph.chargerGraphe` RÉPOND COMME GIT.
 *
 * La Chronologie (Dépôt local) et l'Explorateur demandaient à git, paire de branches par paire, l'avance, le
 * retard, « contenue dans » et la base commune : neuf minutes sur un dépôt de 175 branches. Le graphe est
 * désormais lu une fois et chaque question se répond sur des ensembles d'ancêtres. Ce fichier prouve, sur un vrai
 * dépôt — merges, branche disjointe, merge croisé —, que chaque compte est celui de `git rev-list --count b..a` et
 * chaque « contient » celui de `git merge-base --is-ancestor`.
 */

const { test, describe, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

process.env.MERGERIE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'graphe-'));

const ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
};
const g = (cwd, ...args) => execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8' }).trim();
const ok = (cwd, ...args) => { try { g(cwd, ...args); return true; } catch { return false; } };

describe('gitgraph · le graphe en mémoire', () => {
  let gitgraph; let dir;
  const commit = (msg) => { fs.writeFileSync(path.join(dir, `${msg}.txt`), msg); g(dir, 'add', '.'); g(dir, 'commit', '-q', '-m', msg); };

  before(() => {
    gitgraph = require('../src/git/gitgraph');
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'graphe-depot-'));
    g(dir, 'init', '-q', '-b', 'main');
    commit('m1'); commit('m2');
    g(dir, 'checkout', '-q', '-b', 'feat'); commit('f1'); commit('f2');
    g(dir, 'checkout', '-q', 'main'); commit('m3');
    g(dir, 'merge', '-q', '--no-ff', '-m', 'merge feat', 'feat');
    g(dir, 'checkout', '-q', '-b', 'suite'); commit('s1');
    // Merge croisé : x et y se mergent l'une l'autre depuis deux pointes différentes → deux bases.
    g(dir, 'checkout', '-q', '-b', 'x', 'main'); commit('x1');
    g(dir, 'checkout', '-q', '-b', 'y', 'main'); commit('y1');
    const x1 = g(dir, 'rev-parse', 'x'); const y1 = g(dir, 'rev-parse', 'y');
    g(dir, 'checkout', '-q', 'x'); g(dir, 'merge', '-q', '--no-ff', '-m', 'y dans x', y1); commit('x2');
    g(dir, 'checkout', '-q', 'y'); g(dir, 'merge', '-q', '--no-ff', '-m', 'x dans y', x1); commit('y2');
    g(dir, 'checkout', '-q', '--orphan', 'disjointe'); g(dir, 'rm', '-rqf', '.'); commit('d1');
    g(dir, 'checkout', '-q', 'main');
  });

  test('chaque compte et chaque « contient » sont ceux de git', async () => {
    const G = await gitgraph.chargerGraphe(dir, ['refs/heads']);
    const refs = [...G.sommets.keys()];
    assert.equal(refs.length, 6);
    for (const a of refs) {
      for (const b of refs) {
        const sa = G.tip(a); const sb = G.tip(b);
        assert.equal(G.sauf(sa, sb), Number(g(dir, 'rev-list', '--count', `${b}..${a}`)), `${b}..${a}`);
        assert.equal(G.contient(sa, sb), ok(dir, 'merge-base', '--is-ancestor', sb, sa), `${b} dans ${a}`);
      }
    }
    assert.equal(G.tip('main'), g(dir, 'rev-parse', 'main'), 'un nom court se résout');
    assert.equal(G.tip('inconnue'), null);
  });

  test('l’analyse : avance, retard, contenue dans, origine', async () => {
    const brs = ['main', 'feat', 'suite', 'x', 'y', 'disjointe'].map((name) => ({ name, sha: g(dir, 'rev-parse', name), default: name === 'main' }));
    const lignes = await gitgraph.analyzeBranches(dir, { branches: brs, defaultBranch: 'main', refDe: (n) => `refs/heads/${n}`, local: true });
    const de = (n) => lignes.find((l) => l.name === n);
    assert.deepEqual([de('feat').ahead, de('feat').behind], [0, 2]);
    assert.deepEqual(de('feat').contained_in, ['main', 'suite', 'x', 'y']);
    assert.equal(de('feat').merged_into, 'main');
    assert.deepEqual([de('suite').ahead, de('suite').behind], [1, 0]);
    assert.equal(de('suite').origin, 'main');
    assert.deepEqual(de('disjointe').contained_in, []);
    assert.equal(de('disjointe').origin, null, 'aucune base commune : pas d’origine');
    assert.equal(de('disjointe').origin_confidence, 'unknown');
    // Merge croisé : x a en propre x2 et son merge par rapport à y (les communs sont x1, y1 et main).
    assert.equal(Number(g(dir, 'merge-base', '--all', 'x', 'y').split('\n').length), 2);
    assert.equal(de('x').origin, 'y');
    assert.equal(de('x').origin_confidence, 'inferred');
  });

  test('les branches distantes qui portent un commit : celles de `git branch -r --contains`', async () => {
    const git = require('../src/git/git');
    const clone = fs.mkdtempSync(path.join(os.tmpdir(), 'graphe-clone-'));
    g(clone, 'clone', '-q', '--no-checkout', dir, '.');
    const G = await gitgraph.chargerGraphe(clone, ['refs/remotes']);
    const shas = g(dir, 'rev-list', '--all').split('\n');
    assert.ok(shas.length > 10);
    for (const sha of [...shas, 'f'.repeat(40)]) {
      assert.deepEqual(gitgraph.branchesPortant(G, sha, 'main'), await git.branchesForCommit(clone, sha, 'main'), sha);
    }
  });
});
