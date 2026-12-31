'use strict';
/* LES ANCIENS CONSTATS RELUS (`src/review/anciens.js`) : un bloquant ou un majeur que la nouvelle passe ne signale plus
 * est relu dans le code par le contrôleur, dans le même appel. Sur un vrai dépôt git, l'agent en dry-run et les
 * réponses du contrôleur choisies par le test :
 * - « toujours là » garde le constat ouvert et le rend à la réécriture ; « corrigé » ne résout rien sans git ;
 * - sans réponse, git décide seul ; une confirmation n'est pas redemandée ;
 * - l'écran dit l'état et la raison ; la réponse voyage dans le fichier partagé.
 * `src/` ne se charge qu'après `startApp()`. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { startApp, makeRemoteRepo, waitForJobs } = require('./helpers/app');

let chromium = null;
let dispo = false;
try {
  ({ chromium } = require('playwright'));
  dispo = fs.existsSync(chromium.executablePath());
} catch { /* playwright absent */ }

describe('Les anciens constats relus dans le code', () => {
  let app; let repo; let mrId; let resolution;
  const constats = async () => (await app.api('GET', `/api/mrs/${mrId}/findings`)).body.findings;
  const par = async (titre) => (await constats()).find((f) => f.title === titre);
  /* Une review ; `repondre(titre)` : la réponse du contrôleur à l'ancien constat de ce titre (rien : pas de ligne). */
  const review = async (repondre) => {
    const copilot = require('../src/agent/copilot');
    const ancien = copilot.runPrompt;
    const vus = { demandes: [], controles: 0, revision: '' };
    copilot.runPrompt = async (prompt, cwd, meta, onLog) => {
      const rendu = await ancien(prompt, cwd, meta, onLog);
      if (meta.kind === 'review') vus.revision = prompt;
      if (meta.kind !== 'check') return rendu;
      vus.controles += 1;
      const lignes = [...prompt.matchAll(/^A(\d+)\. \[\w+\] .*? — (.+)$/gm)].map(([, n, titre]) => { vus.demandes.push(titre); return [n, repondre(titre)]; });
      const sans = rendu.split('\n').filter((l) => !/^A\d+ \|/.test(l));
      sans.splice(-1, 0, ...lignes.filter(([, r]) => r).map(([n, r]) => `A${n} | ${r}`));
      return sans.join('\n');
    };
    try {
      await app.api('POST', `/api/mrs/${mrId}/review`);
      await waitForJobs(app.api);
    } finally { copilot.runPrompt = ancien; }
    return vus;
  };

  before(async () => {
    app = await startApp();
    repo = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'remote-')));
    app.state.mrs['grp/app'] = [{
      iid: 7, title: 'Ajout de b', state: 'opened', source_branch: repo.branch, target_branch: 'main',
      web_url: 'https://gitlab.test/grp/app/-/merge_requests/7', sha: repo.branchSha,
      created_at: new Date().toISOString(), author: { name: 'Alice' },
      diff_refs: { base_sha: repo.mainSha, start_sha: repo.mainSha, head_sha: repo.branchSha },
    }];
    app.state.changes['grp/app!7'] = [{ new_path: 'src/app.js' }, { new_path: 'db/migration.sql' }];
    await app.configure();
    await app.api('POST', '/api/repos', { url: repo.url, project: 'grp/app' });
    await app.api('POST', '/api/discover');
    mrId = (await app.api('GET', '/api/mrs')).body[0].id;
    resolution = require('../src/git/resolution');
    await review(() => '');
    // La première review avait vu cinq défauts de plus, que la suivante ne dira plus.
    const pose = app.db.prepare(`INSERT INTO finding (mr_id, version, fingerprint, file, line, severity, title, status, created_at)
      VALUES (?, 1, ?, ?, ?, ?, ?, 'new', ?)`);
    for (const [file, line, sev, titre] of [
      ['src/app.js', 2, 'blocker', 'Secret en clair'], ['src/app.js', 2, 'major', 'Valeur nulle'], ['src/app.js', 2, 'major', 'Boucle infinie'],
      ['db/migration.sql', 1, 'major', 'Index manquant'], ['src/app.js', 2, 'minor', 'Nom peu clair'],
    ]) pose.run(mrId, resolution.fingerprint(file, titre), file, line, sev, titre, new Date().toISOString());
    // …puis la ligne 2 de `src/app.js` change ; la migration, non.
    const g = (...a) => execFileSync('git', a, { cwd: repo.work, encoding: 'utf8' }).trim();
    g('checkout', '-q', repo.branch);
    fs.writeFileSync(path.join(repo.work, 'src/app.js'), 'const a = 1;\nconst b = 3;\nmodule.exports = { a, b };\n');
    g('commit', '-qam', 'fix: b'); g('push', '-q', 'origin', repo.branch);
    const sha = g('rev-parse', 'HEAD');
    Object.assign(app.state.mrs['grp/app'][0], { sha, diff_refs: { base_sha: repo.mainSha, start_sha: repo.mainSha, head_sha: sha } });
    await app.api('POST', '/api/discover');
  });
  after(async () => { if (app) await app.stop(); });

  test('toujours là : ouvert et remis au rapport ; corrigé : confirmé si git l’a vu changer, sinon « disparu »', async () => {
    const dit = { 'Secret en clair': 'present | app.js:2 le porte encore', 'Valeur nulle': 'fixed | app.js:2 vaut 3', 'Boucle infinie': 'unsure | rien ne le montre', 'Index manquant': 'fixed | vu ailleurs' };
    const vus = await review((x) => dit[x]);
    assert.equal(vus.controles, 1, 'le même appel, pas un de plus');
    assert.deepEqual(vus.demandes.sort(), Object.keys(dit).sort(), 'graves seulement : le mineur n’est pas demandé');
    assert.match(vus.revision, /Secret en clair/, 'la réécriture doit le remettre');
    assert.doesNotMatch(vus.revision, /Valeur nulle/);

    const lu = async (x) => { const f = await par(x); return [f.status, f.etat, f.recheck, f.raison]; };
    assert.deepEqual(await lu('Secret en clair'), ['persistent', 'open', 'present', 'app.js:2 le porte encore']);
    assert.deepEqual(await lu('Valeur nulle'), ['resolved', 'confirmed', 'fixed', 'app.js:2 vaut 3']);
    assert.deepEqual(await lu('Boucle infinie'), ['resolved', 'fixed', 'unsure', 'rien ne le montre']);
    assert.deepEqual(await lu('Index manquant'), ['disappeared', 'disappeared', 'fixed', 'vu ailleurs']);
    assert.deepEqual((await lu('Nom peu clair')).slice(0, 3), ['resolved', 'fixed', null]);

    const v = (await app.api('GET', `/api/mrs/${mrId}/versions`)).body[0];
    assert.equal(v.resolution.resolved, 3, 'les comptes sont ceux d’après la relecture');
    assert.equal(v.resolution.disappeared, 1);
    const md = fs.readFileSync(app.db.prepare('SELECT md_path FROM review WHERE mr_id = ?').get(mrId).md_path, 'utf8');
    assert.match(md, /oubliés par celle-ci, toujours dans le code\*\*\n\n- `src\/app\.js:2` — Secret en clair/);
  });

  test('la réponse voyage dans le fichier partagé, et une valeur inconnue n’entre pas', () => {
    const e = require('../src/data/store-registry').pour('review_version');
    const rv = app.db.prepare('SELECT * FROM review_version WHERE mr_id = ? AND version = 2').get(mrId);
    const doc = e.toFile(rv, require('../src/data/store').contexte());
    const f = doc.findings.find((x) => x.title === 'Valeur nulle');
    assert.deepEqual([f.recheck, f.recheck_reason], ['fixed', 'app.js:2 vaut 3']);
    assert.equal('recheck' in doc.findings.find((x) => x.title === 'Nom peu clair'), false);
    const lire = () => app.db.prepare("SELECT recheck, recheck_reason FROM finding WHERE mr_id = ? AND version = 2 AND title = 'Valeur nulle'").get(mrId);
    const poser = (items) => e.listes.find((l) => l.table === 'finding').remplace(app.db, { mr_id: mrId, version: 2 }, items);
    poser(doc.findings.map((x) => (x === f ? { ...x, recheck: '<img>', recheck_reason: 'y' } : x)));
    assert.equal(lire().recheck, null);
    poser(doc.findings);
    assert.deepEqual({ ...lire() }, { recheck: 'fixed', recheck_reason: 'app.js:2 vaut 3' });
  });

  test('à l’écran : l’état et sa raison au survol', { skip: dispo ? false : 'chromium absent' }, async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const erreurs = [];
      page.on('pageerror', (e) => erreurs.push(e.message));
      await page.goto(`${app.base}/#/reviews/${mrId}`);
      const etat = (titre) => page.locator('#findingsList .finding', { hasText: titre }).locator('[data-f-etat]');
      await etat('Valeur nulle').waitFor();
      assert.equal(await etat('Valeur nulle').innerText(), 'Résolu (relu)');
      assert.match(await etat('Valeur nulle').getAttribute('title'), /Aucun test ne le prouve\. — app\.js:2 vaut 3$/);
      assert.match(await etat('Secret en clair').getAttribute('title'), /toujours là\. — app\.js:2 le porte encore$/);
      assert.match(await etat('Index manquant').getAttribute('title'), /à toi de trancher\. — vu ailleurs$/);
      assert.deepEqual(erreurs, []);
    } finally { await browser.close(); }
  });

  test('passe suivante : une confirmation n’est pas redemandée ; sans réponse, git décide', async () => {
    const vus = await review(() => '');
    assert.deepEqual(vus.demandes, ['Secret en clair']);
    const f = await par('Secret en clair');
    assert.deepEqual([f.status, f.recheck], ['disappeared', null], 'le « toujours là » d’avant ne vaut plus');
    const i = await par('Index manquant');
    assert.deepEqual([i.status, i.recheck], ['disappeared', 'fixed']);
  });
});
