'use strict';
/* UN GIT TUÉ PENDANT QU'IL ÉCRIT SA CONFIGURATION laisse `.git/config.lock`, et plus rien ne le retirait : le dépôt
 * échouait à chaque lancement suivant. `ensureRepo` lève le verrou abandonné — jamais celui d'un git vivant. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
process.env.MERGERIE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'git-verrou-'));

const { test, describe, before } = require('node:test');
const assert = require('node:assert/strict');
const { makeRemoteRepo } = require('./helpers/app');

describe('Verrou de configuration abandonné dans un clone', () => {
  let git; let cfg; let repo; let clone; let verrou;
  before(async () => {
    const config = require('../src/data/config');
    git = require('../src/git/git');
    config.updateConfig({ clone_path: path.join(process.env.MERGERIE_DATA_DIR, 'clones') });
    cfg = config.getConfig();
    repo = { project: 'grp/app', forge: 'gitlab', url: makeRemoteRepo(fs.mkdtempSync(path.join(os.tmpdir(), 'verrou-'))).url };
    clone = await git.ensureRepo(cfg, repo);
    verrou = path.join(clone, '.git', 'config.lock');
  });

  test('un vieux verrou est levé, le journal le dit, et la branche de travail se crée', async () => {
    fs.writeFileSync(verrou, '');
    const vieux = new Date(Date.now() - 60000);
    fs.utimesSync(verrou, vieux, vieux);
    const log = [];
    await git.ensureRepo(cfg, repo, (l) => log.push(l));
    assert.ok(!fs.existsSync(verrou));
    assert.match(log.join('\n'), /config\.lock/);
    await git.createBranchFrom(clone, 'feat/x', 'origin/main', () => {});
    assert.equal(execFileSync('git', ['config', '--get', 'branch.feat/x.merge'], { cwd: clone, encoding: 'utf8' }).trim(), 'refs/heads/main');
  });

  test('un verrou tout juste laissé par un Stop est levé aussi, après l’attente', async () => {
    fs.writeFileSync(verrou, '');
    await git.ensureRepo(cfg, repo);
    assert.ok(!fs.existsSync(verrou));
  });

  test('le verrou d’un git vivant, repris par un autre entre-temps, reste en place', async () => {
    fs.writeFileSync(verrou, 'premier');
    /* Un autre git termine et un troisième prend le verrou : ce n'est plus le même fichier. L'échange suit la ligne
       « fetch », écrite juste avant la première lecture du verrou. */
    let echange = false;
    await git.ensureRepo(cfg, repo, (l) => {
      if (echange || !/^fetch /.test(l)) return;
      echange = true;
      setImmediate(() => { fs.writeFileSync(`${verrou}.neuf`, 'second'); fs.renameSync(`${verrou}.neuf`, verrou); });
    });
    assert.ok(echange);
    assert.equal(fs.readFileSync(verrou, 'utf8'), 'second');
    fs.unlinkSync(verrou);
  });
});
