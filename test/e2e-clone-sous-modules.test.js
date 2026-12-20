'use strict';
/* LE CLONE DE MERGERIE ET LES SOUS-MODULES (`ensureRepo` → `updateSubmodules`, `src/git/git.js`).
 *
 *   — un dépôt AVEC un `.gitmodules` : son sous-module de premier niveau est récupéré au clonage ;
 *   — un dépôt SANS : ni `submodule sync` ni `submodule update` ne sont lancés (ils coûtaient ~270 ms à chaque
 *     clone ou fetch, les trois quarts du temps git d'une chaîne de validation) — prouvé par la trace git
 *     (`GIT_TRACE2_EVENT`), que Mergerie transmet à ses commandes git comme toute variable `GIT_*`. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { startApp, makeRemoteRepo, poserIdentiteGit } = require('./helpers/app');

const git = (cwd, ...a) => execFileSync('git', ['-c', 'protocol.file.allow=always', ...a], { cwd, stdio: 'pipe' }).toString().trim();

describe('Clone de Mergerie : les sous-modules, seulement quand il y en a', () => {
  let app; let racine; let trace;
  before(async () => {
    trace = fs.mkdtempSync(path.join(os.tmpdir(), 'trace2-'));
    app = await startApp();
    await app.configure();
    racine = fs.mkdtempSync(path.join(app.dataDir, 'sm-'));
  });
  after(async () => {
    delete process.env.GIT_TRACE2_EVENT;
    if (app) await app.stop();
  });

  // Les commandes `submodule` lancées pendant `fn`, d'après la trace git.
  async function sousCommandesPendant(fn) {
    fs.rmSync(trace, { recursive: true, force: true });
    fs.mkdirSync(trace);
    process.env.GIT_TRACE2_EVENT = trace;
    try { await fn(); } finally { delete process.env.GIT_TRACE2_EVENT; }
    const vues = [];
    for (const f of fs.readdirSync(trace)) {
      for (const l of fs.readFileSync(path.join(trace, f), 'utf8').split('\n')) {
        if (!l.includes('"event":"start"')) continue;
        const argv = JSON.parse(l).argv || [];
        const i = argv.indexOf('submodule');
        if (i !== -1 && argv[i + 1] && !argv[i + 1].startsWith('-')) vues.push(argv[i + 1]);
      }
    }
    return vues;
  }

  test('un dépôt sans .gitmodules : cloné, sans aucune commande submodule', async () => {
    const r = makeRemoteRepo(path.join(racine, 'simple'));
    const id = (await app.api('POST', '/api/repos', { url: r.url, project: 'grp/simple' })).body.id;
    let reponse;
    const vues = await sousCommandesPendant(async () => { reponse = await app.api('POST', `/api/repos/${id}/reclone`); });
    assert.equal(reponse.status, 200, JSON.stringify(reponse.body));
    assert.ok(fs.existsSync(path.join(reponse.body.dir, 'README.md')), 'le clone est là');
    assert.deepEqual(vues.filter((v) => ['sync', 'update'].includes(v)), [], 'aucun submodule sync / update');
  });

  /* Un job, la relecture des retouches en arrière-plan et la visionneuse appellent `ensureRepo` sur le même clone
     sans se connaître : deux `remote set-url` simultanés se disputaient `.git/config.lock`, et le second échouait
     (« could not lock config file .git/config: File exists »), mettant un projet de session en erreur. */
  test('plusieurs ensureRepo simultanés sur le même clone : tous réussissent, l’un après l’autre', async () => {
    const git = require('../src/git/git');
    const { getConfig } = require('../src/data/config');
    const r = makeRemoteRepo(path.join(racine, 'course'));
    const id = (await app.api('POST', '/api/repos', { url: r.url, project: 'grp/course' })).body.id;
    assert.equal((await app.api('POST', `/api/repos/${id}/reclone`)).status, 200);
    const repo = app.db.prepare('SELECT * FROM repo WHERE id = ?').get(id);
    const issues = await Promise.allSettled(Array.from({ length: 12 }, () => git.ensureRepo(getConfig(), repo, () => {})));
    const echecs = issues.filter((x) => x.status === 'rejected').map((x) => String(x.reason && x.reason.message).split('\n')[0]);
    assert.deepEqual(echecs, [], 'aucun appel ne bute sur le verrou de .git/config');
  });

  test('un dépôt avec un sous-module : le sous-module est récupéré au clonage', async () => {
    const lib = makeRemoteRepo(path.join(racine, 'lib'), { mainFile: 'lib.js' });
    const sup = makeRemoteRepo(path.join(racine, 'sup'));
    git(sup.work, 'submodule', 'add', '-q', lib.bare, 'vendor/lib');
    git(sup.work, 'commit', '-qm', 'ajoute le sous-module');
    git(sup.work, 'push', '-q', 'origin', 'main');
    poserIdentiteGit(sup.work);
    const id = (await app.api('POST', '/api/repos', { url: sup.url, project: 'grp/sup' })).body.id;
    let reponse;
    const vues = await sousCommandesPendant(async () => { reponse = await app.api('POST', `/api/repos/${id}/reclone`); });
    assert.equal(reponse.status, 200, JSON.stringify(reponse.body));
    assert.ok(vues.includes('sync') && vues.includes('update'), `submodule sync puis update lancés (vus : ${vues.join(', ')})`);
    assert.ok(fs.existsSync(path.join(reponse.body.dir, '.gitmodules')));
  });
});
