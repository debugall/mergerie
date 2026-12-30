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

  /* Le verrou tenu par UN AUTRE que `ensureRepo` — un `git push -u` de session écrit le suivi de la branche dans
     `.git/config` : le `remote set-url` de la relecture des retouches échouait dessus, et le projet tombait en
     erreur (vu sur la CI). `origin` inchangé n'est plus réécrit ; changé, l'écriture patiente sur le verrou. */
  test('ensureRepo pendant qu’un autre git tient le verrou de .git/config : il réussit, sans réécrire un origin inchangé', async () => {
    const git = require('../src/git/git');
    const { getConfig } = require('../src/data/config');
    const repo = app.db.prepare("SELECT * FROM repo WHERE project = 'grp/course'").get();
    const dir = git.cloneDirFor(getConfig(), repo);
    const verrou = path.join(dir, '.git', 'config.lock');
    fs.writeFileSync(verrou, '');
    try {
      await git.ensureRepo(getConfig(), repo, () => {});   // origin inchangé : aucune écriture, le verrou ne gêne pas
    } finally { fs.rmSync(verrou, { force: true }); }
    // origin à réécrire, verrou tenu 300 ms : l'écriture attend et passe.
    const { execFileSync } = require('node:child_process');
    const url = execFileSync('git', ['config', '--get', 'remote.origin.url'], { cwd: dir, encoding: 'utf8' }).trim();
    execFileSync('git', ['remote', 'set-url', 'origin', `${url}-ancien`], { cwd: dir });
    fs.writeFileSync(verrou, '');
    setTimeout(() => fs.rmSync(verrou, { force: true }), 300);
    await git.ensureRepo(getConfig(), repo, () => {});
    assert.equal(execFileSync('git', ['config', '--get', 'remote.origin.url'], { cwd: dir, encoding: 'utf8' }).trim(), url);
  });

  /* Même verrou, autre écrivain : `checkout -B <branche> origin/<base>` écrit le suivi de la branche. Verrou tenu par
     un autre git, la session tombait en erreur au lieu d'attendre (vu sur la CI). */
  test('créer la branche de travail pendant qu’un autre git tient le verrou de .git/config : la création attend et passe', async () => {
    const git = require('../src/git/git');
    const { getConfig } = require('../src/data/config');
    const { execFileSync } = require('node:child_process');
    const repo = app.db.prepare("SELECT * FROM repo WHERE project = 'grp/course'").get();
    const dir = git.cloneDirFor(getConfig(), repo);
    const verrou = path.join(dir, '.git', 'config.lock');
    const base = execFileSync('git', ['rev-parse', '--abbrev-ref', 'origin/HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
    fs.writeFileSync(verrou, '');
    setTimeout(() => fs.rmSync(verrou, { force: true }), 300);
    try { await git.createBranchFrom(dir, 'feat/verrou', base, () => {}); } finally { fs.rmSync(verrou, { force: true }); }
    assert.equal(execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim(), 'feat/verrou');
    assert.equal(execFileSync('git', ['config', '--get', 'branch.feat/verrou.merge'], { cwd: dir, encoding: 'utf8' }).trim().length > 0, true, 'le suivi est écrit');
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

  /* LE WORKTREE D'UN VÉRIFICATEUR A SES SOUS-MODULES : Mergerie les prépare (son certificat, son jeton), la commande
     du vérificateur n'a rien à cloner. Elle n'avait que son environnement réduit, et le clonage échouait sur un
     certificat d'entreprise ou faute de jeton. */
  test('un vérificateur en worktree trouve les sous-modules déjà préparés', async (t) => {
    const id = app.db.prepare("SELECT id FROM repo WHERE project = 'grp/sup'").get().id;
    /* Le sous-module est ici un chemin local : git refuse ce transport pour un sous-module (un `git clone` à part, qui
       ne lit que la config globale). Une config globale de test l'autorise, le temps de ce test — en vrai, c'est du
       https ou du ssh. */
    const globale = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sm-gitconfig-')), 'gitconfig');
    fs.writeFileSync(globale, '[protocol "file"]\n\tallow = always\n');
    const avant = process.env.GIT_CONFIG_GLOBAL;
    process.env.GIT_CONFIG_GLOBAL = globale;
    t.after(() => { if (avant === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = avant; });
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-verif-'));
    const script = path.join(bin, 'v.sh');
    fs.writeFileSync(script, '#!/bin/sh\ntest -f vendor/lib/lib.js || { echo "sous-module absent"; exit 1; }\n', { mode: 0o755 });
    const v = (await app.api('POST', '/api/verifiers', {
      name: 'sm', kind: 'commands', commands: [script], timeout_s: 60, run_base: 0, repos: [{ repo_id: id, mode: 'worktree' }],
    })).body;
    const r = await app.api('POST', '/api/verify/branches', { verifier_id: v.id, targets: [{ repo_id: id, branch: 'main' }] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    let d;
    for (let i = 0; i < 600; i += 1) {
      d = (await app.api('GET', `/api/verifications/${r.body.verification.id}`)).body;
      if (d.status === 'done' || d.status === 'error') break;
      await new Promise((ok) => setTimeout(ok, 100));
    }
    assert.equal(d.verdict, 'verified_pass', d.log_excerpt || d.error || '');
  });

  /* LA BRANCHE VÉRIFIÉE NE CHOISIT PAS CE QUE LE JETON VA CHERCHER : un sous-module qu'elle ajoute (ou dont elle change
     l'adresse) n'existe pas tel quel sur la branche par défaut — Mergerie ne le prépare pas, le journal le dit. */
  test('un sous-module ajouté par la branche vérifiée n’est pas préparé par Mergerie', async (t) => {
    const globale = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sm-gitconfig-')), 'gitconfig');
    fs.writeFileSync(globale, '[protocol "file"]\n\tallow = always\n');
    const avant = process.env.GIT_CONFIG_GLOBAL;
    process.env.GIT_CONFIG_GLOBAL = globale;
    t.after(() => { if (avant === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = avant; });
    const autre = makeRemoteRepo(path.join(racine, 'autre'), { mainFile: 'secret.txt' });
    const sup = path.join(racine, 'sup', 'work');
    git(sup, 'checkout', '-qb', 'ajout');
    git(sup, 'submodule', 'add', '-q', autre.bare, 'vendor/autre');
    git(sup, 'commit', '-qm', 'un sous-module de plus');
    git(sup, 'push', '-q', 'origin', 'ajout');
    const id = app.db.prepare("SELECT id FROM repo WHERE project = 'grp/sup'").get().id;
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-verif2-'));
    const script = path.join(bin, 'v.sh');
    fs.writeFileSync(script, '#!/bin/sh\ntest -f vendor/lib/lib.js || exit 1\ntest -f vendor/autre/secret.txt && { echo "autre préparé"; exit 1; }\nexit 0\n', { mode: 0o755 });
    const v = (await app.api('POST', '/api/verifiers', {
      name: 'sm2', kind: 'commands', commands: [script], timeout_s: 60, run_base: 0, repos: [{ repo_id: id, mode: 'worktree' }],
    })).body;
    const r = await app.api('POST', '/api/verify/branches', { verifier_id: v.id, targets: [{ repo_id: id, branch: 'ajout' }] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    let d;
    for (let i = 0; i < 600; i += 1) {
      d = (await app.api('GET', `/api/verifications/${r.body.verification.id}`)).body;
      if (d.status === 'done' || d.status === 'error') break;
      await new Promise((ok) => setTimeout(ok, 100));
    }
    assert.equal(d.verdict, 'verified_pass', d.log_excerpt || d.error || '');
    assert.match(d.log_excerpt || '', /vendor\/autre/, 'le journal nomme le sous-module écarté');
  });

  /* LA SÉLECTION NE SE LAISSE PAS TROMPER : une clé `url` répétée (git prend la dernière), un chemin déplacé, deux
     déclarations sur le même chemin — et sans `origin/HEAD`, pas d'ancre de confiance : rien n'est retenu. */
  test('sous-modules approuvés : clé répétée, chemin déplacé, chemin partagé, ancre absente — tous écartés', async () => {
    const g = require('../src/git/git');
    const bare = path.join(racine, 'sup', 'origin.git');
    const clone = path.join(racine, 'clone-ancre');
    git(racine, 'clone', '-q', bare, clone);
    const copie = path.join(racine, 'copie-ancre');
    git(racine, 'clone', '-q', bare, copie);
    const url = git(copie, 'config', '-f', '.gitmodules', '--get', 'submodule.vendor/lib.url');
    assert.deepEqual(await g.sousModulesApprouves(copie, clone), { chemins: ['vendor/lib'], ecartes: [] }, 'identique : retenu');
    const ecrire = (txt) => fs.writeFileSync(path.join(copie, '.gitmodules'), txt);
    ecrire(`[submodule "vendor/lib"]\n\tpath = vendor/lib\n\turl = ${url}\n\turl = https://forge.test/autre/projet.git\n`);
    assert.deepEqual((await g.sousModulesApprouves(copie, clone)).chemins, [], 'url répétée');
    ecrire(`[submodule "vendor/lib"]\n\tpath = ailleurs\n\turl = ${url}\n`);
    assert.deepEqual((await g.sousModulesApprouves(copie, clone)).chemins, [], 'chemin déplacé');
    ecrire(`[submodule "vendor/lib"]\n\tpath = vendor/lib\n\turl = ${url}\n[submodule "x"]\n\tpath = vendor/lib\n\turl = https://forge.test/x.git\n`);
    assert.deepEqual((await g.sousModulesApprouves(copie, clone)).chemins, [], 'chemin déclaré deux fois');
    git(copie, 'checkout', '-q', '--', '.gitmodules');
    git(clone, 'remote', 'set-head', 'origin', '-d');
    assert.deepEqual((await g.sousModulesApprouves(copie, clone)).chemins, [], 'sans origin/HEAD : rien');
  });

  test('les adresses de sous-modules se lisent en -z : un nom avec espace et barre garde son adresse', () => {
    const { entreesUrl } = require('../src/git/git');
    const brut = 'submodule.lib a/b c.url\nhttps://forge.test/x/y.git\0submodule.z.url\n../z.git\0';
    assert.deepEqual(entreesUrl(brut), [{ nom: 'lib a/b c', url: 'https://forge.test/x/y.git' }, { nom: 'z', url: '../z.git' }]);
    assert.throws(() => entreesUrl('submodule.x.url sans saut\0'));
  });
});
