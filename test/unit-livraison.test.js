'use strict';
/* « DANS v4.1.0 » : LE PREMIER TAG QUI CONTIENT UNE MR MERGÉE (`notes/livraison.js`).
 *
 * Sur un vrai dépôt et son origine : un merge commit, un squash, une avance rapide, un tag léger, un tag
 * annoté, deux tags qui contiennent la même MR (le plus ancien gagne), un témoin absent du clone et une
 * branche jamais mergée (inconnu : NULL, jamais un « pas encore tagué » faux). Puis un tag poussé après
 * coup : le tour suivant le trouve, et ce qui était déjà tagué ne bouge pas.
 */

const { test, describe, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

process.env.MERGERIE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'livraison-'));

const BASE = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
};
let jour = 0;
// Chaque commande datée d'un jour de plus : l'ordre des tags par date de création est déterministe.
const g = (cwd, ...args) => {
  jour += 1;
  const date = new Date(Date.UTC(2026, 0, 1) + jour * 86400000).toISOString();
  return execFileSync('git', args, { cwd, env: { ...BASE, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }, encoding: 'utf8' }).trim();
};
const date = (cwd, sha) => g(cwd, 'log', '-1', '--format=%cI', sha);

describe('livraison · le premier tag qui contient une MR mergée', () => {
  let db; let livraison; let git; let cfg; let repo; let travail; let sha = {};
  const lire = (iid) => db.prepare('SELECT tag_livraison, tag_livraison_le FROM mr WHERE repo_id = ? AND iid = ?').get(repo.id, iid);
  const commit = (nom) => { fs.writeFileSync(path.join(travail, `${nom}.txt`), nom); g(travail, 'add', '.'); g(travail, 'commit', '-q', '-m', nom); return g(travail, 'rev-parse', 'HEAD'); };

  before(async () => {
    db = require('../src/db');
    livraison = require('../src/notes/livraison');
    git = require('../src/git/git');
    const racine = fs.mkdtempSync(path.join(os.tmpdir(), 'livraison-depot-'));
    const origine = path.join(racine, 'origine.git');
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origine]);
    travail = path.join(racine, 'travail');
    execFileSync('git', ['clone', '-q', origine, travail], { env: BASE });
    g(travail, 'checkout', '-q', '-b', 'main');
    commit('m1');
    // MR 1 : merge commit d'une branche, puis v1.0 (léger).
    g(travail, 'checkout', '-q', '-b', 'f1'); commit('f1');
    g(travail, 'checkout', '-q', 'main'); g(travail, 'merge', '-q', '--no-ff', '-m', 'merge f1', 'f1');
    sha.merge1 = g(travail, 'rev-parse', 'HEAD');
    g(travail, 'tag', 'v1.0');
    // MR 2 : un squash, puis v1.1 (annoté) et v1.2 : la plus ancienne gagne.
    sha.squash2 = commit('squash2');
    g(travail, 'tag', '-a', 'v1.1', '-m', 'release 1.1');
    commit('m2'); g(travail, 'tag', 'v1.2');
    // MR 3 : avance rapide après le dernier tag → pas encore tagué.
    sha.ff3 = commit('ff3');
    // MR 5 : une branche jamais mergée.
    g(travail, 'checkout', '-q', '-b', 'jamais'); sha.jamais5 = commit('jamais5'); g(travail, 'checkout', '-q', 'main');
    g(travail, 'push', '-q', 'origin', 'main', 'jamais', '--tags');

    cfg = { clone_path: path.join(racine, 'clones') };
    const id = db.prepare("INSERT INTO repo (project, url, enabled, forge) VALUES ('grp/app', ?, 1, 'gitlab')").run(origine).lastInsertRowid;
    repo = db.prepare('SELECT * FROM repo WHERE id = ?').get(id);
    const dir = git.cloneDirFor(cfg, repo);
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    execFileSync('git', ['clone', '-q', origine, dir]);
    const mr = db.prepare(`INSERT INTO mr (repo_id, iid, title, target_branch, merged_at, head_sha, merge_commit_sha, squash_commit_sha, closed_seen)
      VALUES (?, ?, ?, 'main', ?, ?, ?, ?, 1)`);
    mr.run(id, 1, 'merge', date(travail, sha.merge1), 'aaaa', sha.merge1, null);
    mr.run(id, 2, 'squash', date(travail, sha.squash2), 'bbbb', null, sha.squash2);
    mr.run(id, 3, 'avance rapide', date(travail, sha.ff3), sha.ff3, null, null);
    mr.run(id, 4, 'témoin absent', date(travail, sha.ff3), null, 'd'.repeat(40), null);
    mr.run(id, 5, 'jamais dans main', date(travail, sha.jamais5), sha.jamais5, null, null);
    db.prepare(`INSERT INTO mr (repo_id, iid, title, target_branch, head_sha, closed_seen) VALUES (?, 6, 'ouverte', 'main', ?, 0)`).run(id, sha.ff3);
  });

  test('merge, squash, avance rapide, tag annoté, plus ancien tag ; inconnu laissé à NULL', async () => {
    const bilan = await livraison.tour(cfg, { onLog: () => {} });
    assert.deepEqual(bilan, { depots: 1, tagues: 2, erreurs: 0 });
    assert.equal(lire(1).tag_livraison, 'v1.0');
    assert.ok(lire(1).tag_livraison_le, 'la date du tag est gardée');
    assert.equal(lire(2).tag_livraison, 'v1.1', 'le tag annoté, plus ancien que v1.2');
    assert.equal(lire(3).tag_livraison, '', 'dans main, aucun tag : pas encore tagué');
    assert.equal(lire(4).tag_livraison, null, 'témoin absent du clone : inconnu');
    assert.equal(lire(5).tag_livraison, null, 'hors de la branche cible : inconnu');
    assert.equal(lire(6).tag_livraison, null, 'une MR ouverte n\'est pas regardée');
  });

  test('un tag poussé après coup est trouvé au tour suivant ; un tag connu ne bouge plus', async () => {
    g(travail, 'tag', 'v2.0');
    g(travail, 'push', '-q', 'origin', 'v2.0');
    // Le fetch des tags n'a lieu qu'une fois par heure : on se place deux heures plus tard.
    const enAttente = db.prepare(`SELECT * FROM mr WHERE repo_id = ? AND merged_at IS NOT NULL AND COALESCE(tag_livraison, '') = '' ORDER BY id`).all(repo.id);
    const n = await livraison.depot(cfg, repo, enAttente, { maintenant: Date.now() + 2 * 3600 * 1000 });
    assert.equal(n, 1);
    assert.equal(lire(3).tag_livraison, 'v2.0');
    assert.equal(lire(1).tag_livraison, 'v1.0', 'le premier tag reste le premier');
    assert.equal(lire(4).tag_livraison, null);
  });

  test('rien n\'a bougé : le dépôt n\'est pas relu', async () => {
    const enAttente = db.prepare(`SELECT * FROM mr WHERE repo_id = ? AND merged_at IS NOT NULL AND COALESCE(tag_livraison, '') = '' ORDER BY id`).all(repo.id);
    db.prepare('UPDATE mr SET tag_livraison = NULL WHERE repo_id = ? AND iid = 3').run(repo.id);
    // La signature porte sur la liste passée, inchangée : aucun calcul, la valeur effacée reste effacée.
    assert.equal(await livraison.depot(cfg, repo, enAttente), 0);
    assert.equal(lire(3).tag_livraison, null);
  });
});
