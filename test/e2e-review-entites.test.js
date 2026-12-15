'use strict';
/* LA CARTE DES ENTITÉS (sem) DANS LA REVIEW, de bout en bout, avec un FAUX `sem` : un script qui
   répond comme le binaire d'Ataraxy Labs et note où et comment on l'a appelé. On prouve :
   - le réglage s'enregistre, « Tester » refuse le `sem` de GNU Parallel ;
   - la carte est calculée sur la plage du diff, dans un worktree détaché sur la tête, supprimé après ;
   - elle part dans le prompt, se range avec SA version et s'affiche dans l'onglet Entités ;
   - un sem en échec ou trop lent ne casse pas la review ; décoché, il n'est jamais appelé. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  startApp, makeRemoteRepo, waitForJobs, git, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR,
} = require('./helpers/app');

process.env.MERGERIE_SEM_TIMEOUT_MS = '1500';

describe('Review : la carte des entités (sem)', () => {
  let app; let repo; let mrId; let bins; let trace;

  /* Les faux binaires. `trace` reçoit une ligne par appel : sous-commande | cwd | HEAD du cwd | args. */
  function ecrireBins(dir) {
    trace = path.join(dir, 'trace.txt');
    const diffJson = JSON.stringify({
      summary: { total: 2 },
      changes: [
        { entityId: 'src/app.js::function::calcul', changeType: 'modified', entityType: 'function', entityName: 'calcul', startLine: 2, endLine: 4, filePath: 'src/app.js', structuralChange: true },
        { entityId: 'README.md::heading::Projet', changeType: 'modified', entityType: 'heading', entityName: 'Projet', startLine: 1, endLine: 1, filePath: 'README.md', structuralChange: true },
        { entityId: 'src/app.js::function::cosmetique', changeType: 'modified', entityType: 'function', entityName: 'cosmetique', startLine: 9, endLine: 9, filePath: 'src/app.js', structuralChange: false },
      ],
      binaryChanges: [],
    });
    const impact = JSON.stringify({
      entity: { file: 'src/app.js', name: 'calcul', type: 'function', lines: [2, 4] },
      dependents: [
        { file: 'src/facture.js', name: 'facturer', type: 'function', lines: [12, 30] },
        { file: 'test/app.test.js', name: 'calcule juste', type: 'test', lines: [3, 9] },
      ],
      callersComplete: false, possibleCallers: [{}, {}], tests: [],
    });
    const sem = path.join(dir, 'sem');
    fs.writeFileSync(sem, `#!/bin/sh
if [ "$1" = "--version" ]; then echo "sem 0.30.1"; exit 0; fi
echo "$1|$(pwd)|$(git rev-parse HEAD)|$*" >> "${trace}"
if [ "$1" = "diff" ]; then echo '${diffJson}'; exit 0; fi
if [ "$1" = "impact" ]; then echo '${impact}'; exit 0; fi
exit 2
`);
    const gnu = path.join(dir, 'sem-gnu');
    fs.writeFileSync(gnu, '#!/bin/sh\necho "GNU parallel 20240122"\n');
    const ko = path.join(dir, 'sem-ko');
    fs.writeFileSync(ko, '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "sem 0.30.1"; exit 0; fi\necho "boom: graphe illisible" >&2\nexit 3\n');
    const lent = path.join(dir, 'sem-lent');
    fs.writeFileSync(lent, '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "sem 0.30.1"; exit 0; fi\nsleep 10\n');
    /* Un faux agent qui garde le prompt reçu : le journal du job le tronque, ce fichier non. */
    const agent = path.join(dir, 'agent');
    const prompt = path.join(dir, 'prompt.txt');
    fs.writeFileSync(agent, `#!/usr/bin/env node
require('fs').writeFileSync(${JSON.stringify(prompt)}, process.argv.slice(2).join('\\n'));
process.stdout.write('# Revue\\n\\nRien à signaler.\\n\\nNote : 8/10\\n');
`);
    /* Un sem qui ne rend jamais la main, et lance lui-même un enfant : le Stop doit tuer les deux. */
    const bloque = path.join(dir, 'sem-bloque');
    const pids = path.join(dir, 'pids.txt');
    fs.writeFileSync(bloque, `#!/bin/sh
if [ "$1" = "--version" ]; then echo "sem 0.30.1"; exit 0; fi
sleep 120 &
echo "$$ $!" > "${pids}"
wait
`);
    /* Une MR qui ne touche que la doc : sem répond, mais sans aucune fonction de code. */
    const doc = path.join(dir, 'sem-doc');
    const docJson = JSON.stringify({ summary: { total: 1 }, changes: [{ entityId: 'README.md::heading::Projet', changeType: 'modified', entityType: 'heading', entityName: 'Projet', startLine: 1, endLine: 1, filePath: 'README.md', structuralChange: true }], binaryChanges: [] });
    fs.writeFileSync(doc, `#!/bin/sh
if [ "$1" = "--version" ]; then echo "sem 0.30.1"; exit 0; fi
if [ "$1" = "diff" ]; then echo '${docJson}'; exit 0; fi
exit 2
`);
    for (const f of [sem, gnu, ko, lent, agent, bloque, doc]) fs.chmodSync(f, 0o755);
    return { sem, gnu, ko, lent, agent, prompt, bloque, pids, doc };
  }
  const appels = () => (fs.existsSync(trace) ? fs.readFileSync(trace, 'utf8').trim().split('\n').filter(Boolean) : []);
  const journal = async () => ((await app.api('GET', '/api/jobs/current/log')).body.lines || []).map((l) => l.text).join('\n');
  async function reviewer() {
    const r = await app.api('POST', `/api/mrs/${mrId}/review`, {});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    await waitForJobs(app.api);
    return (await app.api('GET', `/api/mrs/${mrId}/versions`)).body[0].version;
  }

  before(async () => {
    app = await startApp();
    bins = ecrireBins(fs.mkdtempSync(path.join(app.dataDir, 'bins-')));
    repo = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'remote-')));
    app.state.mrs['grp/app'] = [{
      iid: 7, title: 'Ajout de b', state: 'opened',
      source_branch: repo.branch, target_branch: 'main',
      web_url: 'https://gitlab.test/grp/app/-/merge_requests/7',
      sha: repo.branchSha, created_at: new Date().toISOString(), author: { name: 'Alice' },
      diff_refs: { base_sha: repo.mainSha, start_sha: repo.mainSha, head_sha: repo.branchSha },
    }];
    app.state.changes['grp/app!7'] = [{ new_path: 'src/app.js' }, { new_path: 'db/migration.sql' }];
    await app.configure({ review_explain: '0' });
    await app.api('POST', '/api/repos', { url: repo.url, project: 'grp/app' });
    await app.api('POST', '/api/discover');
    mrId = (await app.api('GET', '/api/mrs')).body[0].id;
  });

  after(async () => { await app.stop(); });

  test('décochée d’office : la review ne l’appelle pas et le rapport n’a pas de carte', async () => {
    const c = (await app.api('GET', '/api/config')).body;
    assert.equal(c.sem_enabled, '0');
    assert.equal(c.scopes.sem_bin, 'poste', 'le chemin du binaire est de ce poste');
    await app.api('PUT', '/api/config', { sem_bin: bins.sem });
    await reviewer();
    assert.equal(appels().length, 0, 'sem jamais appelé tant que la case est décochée');
    assert.equal((await app.api('GET', `/api/mrs/${mrId}`)).body.review.entities, null);
  });

  test('« Tester » accepte sem, refuse le sem de GNU Parallel et un chemin vide', async () => {
    const ok = (await app.api('POST', '/api/config/sem-test', { bin: bins.sem })).body;
    assert.equal(ok.ok, true);
    assert.match(ok.version, /^sem 0\.30/);
    const gnu = (await app.api('POST', '/api/config/sem-test', { bin: bins.gnu })).body;
    assert.equal(gnu.ok, false);
    assert.match(gnu.error, /GNU parallel/);
    assert.equal((await app.api('POST', '/api/config/sem-test', { bin: '' })).body.ok, false);
  });

  let vCarte;
  test('cochée : la carte suit la plage du diff, dans un worktree sur la tête, et part dans le prompt', async () => {
    await app.api('PUT', '/api/config', { sem_enabled: '1', sem_bin: bins.sem, agent_bin: bins.agent, agent_backend: 'generic' });
    process.env.COPILOT_DRY_RUN = '0';
    try { vCarte = await reviewer(); } finally { process.env.COPILOT_DRY_RUN = '1'; }
    const a = appels();
    assert.deepEqual(a.map((l) => l.split('|')[0]), ['diff', 'impact']);
    for (const l of a) {
      const [, cwd, head] = l.split('|');
      assert.equal(head, repo.branchSha, 'le worktree est sur la tête de la MR');
      assert.ok(!fs.existsSync(cwd), `le worktree ${cwd} est supprimé après le calcul`);
    }
    assert.match(a[0], new RegExp(`--from ${repo.mainSha} --to ${repo.branchSha}`), 'diff sur merge-base..tête');
    assert.match(a[1], new RegExp(`--diff ${repo.mainSha}\\.\\.${repo.branchSha}`), 'impact sur la même plage');
    const clone = fs.readdirSync(path.join(app.dataDir, 'clones'), { recursive: true }).map(String).find((p) => p.endsWith(path.join('ai-dev-tools-internal', 'entites.md')));
    assert.ok(clone, 'entites.md est déposé dans le clone, à côté du diff');
    const md = fs.readFileSync(path.join(app.dataDir, 'clones', clone), 'utf8');
    assert.match(md, /`facturer` — `src\/facture\.js:12`/);
    const wt = git(path.dirname(path.dirname(path.join(app.dataDir, 'clones', clone))), ['worktree', 'list']).trim().split('\n');
    assert.equal(wt.length, 1, `plus aucun worktree de calcul : ${wt.join(' / ')}`);

    assert.match(await journal(), /carte des entités : 1 entité, 1 appelant/);
    const prompt = fs.readFileSync(bins.prompt, 'utf8');
    assert.match(prompt, /CARTE DES ENTITÉS — le fichier `ai-dev-tools-internal\/entites\.md`/, 'le bloc est dans le prompt');
  });

  test('la carte est rangée avec SA version : titres, cosmétique et tests écartés', async () => {
    const carte = (await app.api('GET', `/api/mrs/${mrId}`)).body.review.entities;
    assert.ok(carte);
    assert.equal(carte.base, repo.mainSha);
    assert.equal(carte.head, repo.branchSha);
    assert.deepEqual(carte.entities.map((e) => e.name), ['calcul'], 'ni le titre Markdown ni le changement cosmétique');
    const e = carte.entities[0];
    assert.deepEqual(e.callers_outside.map((c) => c.file), ['src/facture.js']);
    assert.deepEqual(e.tests.map((x) => x.file), ['test/app.test.js'], 'un dépendant dans un test est un test');
    assert.equal(e.possible_callers, 2);
    assert.deepEqual(carte.summary, { entities: 1, with_outside_callers: 1, outside_callers: 1, untested: 0 });
    assert.ok((await app.api('GET', `/api/mrs/${mrId}/versions/${vCarte}`)).body.entities);
  });

  test('depuis l’écran : l’onglet Entités montre la carte et ouvre la visionneuse sur l’appelant', async (t) => {
    if (!navigateurDispo().dispo) { t.skip(MSG_NAVIGATEUR); return; }
    const nav = await lancerNavigateur();
    const page = await nav.newPage({ viewport: { width: 1400, height: 950 } });
    const erreurs = [];
    page.on('pageerror', (e) => erreurs.push(e.message));
    try {
      await page.goto(app.base);
      await page.locator('nav button[data-tab="review"]').click();
      await page.locator('[data-seg="reviewed"]').click();
      await page.locator(`#reportList .card[data-id="${mrId}"] .title`).click();
      const onglet = page.locator('#reportDetail .tabbar button[data-view="entities"]');
      await onglet.waitFor({ state: 'visible' });
      await onglet.click();
      await page.waitForSelector('#mdView .rev-entites');
      assert.match(await page.locator('#mdView .rev-ent-resume').textContent(), /1/);
      await page.locator('#mdView [data-ent-file="src/facture.js"]').click();
      await page.waitForFunction(() => !document.querySelector('#splitView').hidden);
      assert.equal(erreurs.length, 0, `aucune erreur JS : ${erreurs.join(' | ')}`);
    } finally { await nav.close(); }
  });

  test('un sem en échec ou trop lent : la review aboutit sans carte, et le journal dit pourquoi', async () => {
    await app.api('PUT', '/api/config', { sem_bin: bins.ko });
    const v1 = await reviewer();
    assert.ok(v1 > vCarte, 'une version de plus');
    assert.match(await journal(), /carte des entités impossible \(boom: graphe illisible\)/);
    assert.equal((await app.api('GET', `/api/mrs/${mrId}`)).body.review.entities, null);

    await app.api('PUT', '/api/config', { sem_bin: bins.lent });
    const v2 = await reviewer();
    assert.ok(v2 > v1);
    assert.match(await journal(), /sem n’a pas répondu en 1\.5 s/);
    // La version qui en avait une la garde.
    assert.ok((await app.api('GET', `/api/mrs/${mrId}/versions/${vCarte}`)).body.entities);
  });

  const vivant = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

  test('« Stop » pendant sem : sem et ce qu’il a lancé sont tués, le worktree est rangé', async () => {
    process.env.MERGERIE_SEM_TIMEOUT_MS = '60000';
    try {
      await app.api('PUT', '/api/config', { sem_bin: bins.bloque });
      fs.rmSync(bins.pids, { force: true });
      const r = await app.api('POST', `/api/mrs/${mrId}/review`, {});
      assert.equal(r.status, 200, JSON.stringify(r.body));
      for (let i = 0; i < 300 && !(fs.existsSync(bins.pids) && fs.readFileSync(bins.pids, 'utf8').trim()); i++) await new Promise((ok) => { setTimeout(ok, 50); });
      const [pidSem, pidEnfant] = fs.readFileSync(bins.pids, 'utf8').trim().split(/\s+/).map(Number);
      assert.ok(vivant(pidSem) && vivant(pidEnfant), 'sem tourne au moment du Stop');
      const stop = await app.api('POST', '/api/jobs/stop', {});
      assert.ok([200, 409].includes(stop.status), JSON.stringify(stop.body));
      await waitForJobs(app.api);
      for (let i = 0; i < 100 && (vivant(pidSem) || vivant(pidEnfant)); i++) await new Promise((ok) => { setTimeout(ok, 50); });
      assert.equal(vivant(pidSem), false, 'sem tué');
      assert.equal(vivant(pidEnfant), false, 'son enfant aussi : c’est le groupe qui est tué');
      const md = fs.readdirSync(path.join(app.dataDir, 'clones'), { recursive: true }).map(String).find((p) => p.endsWith(path.join('ai-dev-tools-internal', 'entites.md')));
      const wt = git(path.dirname(path.dirname(path.join(app.dataDir, 'clones', md))), ['worktree', 'list']).trim().split('\n');
      assert.equal(wt.length, 1, `le ménage s’est fait malgré le Stop : ${wt.join(' / ')}`);
    } finally { process.env.MERGERIE_SEM_TIMEOUT_MS = '1500'; }
  });

  test('git.run borne une commande ET ses enfants quand on lui donne un délai', async () => {
    // eslint-disable-next-line global-require
    const gitMod = require('../src/git/git');
    const debut = Date.now();
    await assert.rejects(gitMod.run('sh', ['-c', 'sleep 30 & wait'], { timeoutMs: 300 }), (e) => e.code === 'ETIMEDOUT');
    assert.ok(Date.now() - debut < 10000, `rendu en ${Date.now() - debut} ms`);
  });

  test('une MR sans fonction de code : la carte vide le dit, sans parler d’appelants', async (t) => {
    await app.api('PUT', '/api/config', { sem_bin: bins.doc });
    const v = await reviewer();
    const carte = (await app.api('GET', `/api/mrs/${mrId}/versions/${v}`)).body.entities;
    assert.ok(carte, 'la carte est rangée même vide');
    assert.equal(carte.entities.length, 0);
    if (!navigateurDispo().dispo) { t.skip(MSG_NAVIGATEUR); return; }
    const nav = await lancerNavigateur();
    const page = await nav.newPage({ viewport: { width: 1400, height: 950 } });
    try {
      await page.goto(app.base);
      await page.locator('nav button[data-tab="review"]').click();
      await page.locator('[data-seg="reviewed"]').click();
      await page.locator(`#reportList .card[data-id="${mrId}"] .title`).click();
      const onglet = page.locator('#reportDetail .tabbar button[data-view="entities"]');
      await onglet.waitFor({ state: 'visible' });
      await onglet.click();
      await page.waitForFunction(() => /aucune fonction de code modifiée/.test(document.querySelector('#mdView').textContent));
      assert.doesNotMatch(await page.locator('#mdView').textContent(), /appelant hors diff/i);
    } finally { await nav.close(); }
  });

  test('un clone partiel (blobless) : sem n’est pas lancé, le journal dit pourquoi', async () => {
    await app.api('PUT', '/api/config', { sem_bin: bins.sem });
    const md = fs.readdirSync(path.join(app.dataDir, 'clones'), { recursive: true }).map(String).find((p) => p.endsWith(path.join('ai-dev-tools-internal', 'entites.md')));
    const clone = path.dirname(path.dirname(path.join(app.dataDir, 'clones', md)));
    git(clone, ['config', 'extensions.partialclone', 'origin']);
    try {
      const avant = appels().length;
      const v = await reviewer();
      assert.ok(v, 'la review aboutit');
      assert.equal(appels().length, avant, 'sem n’est pas appelé');
      assert.match(await journal(), /clone partiel \(blobless\)/);
      assert.equal((await app.api('GET', `/api/mrs/${mrId}/versions/${v}`)).body.entities, null);
    } finally { git(clone, ['config', '--unset', 'extensions.partialclone']); }
  });

  test('Réglages : sem et clone partiel cochés ensemble → un avertissement, qui suit les cases', async (t) => {
    if (!navigateurDispo().dispo) { t.skip(MSG_NAVIGATEUR); return; }
    await app.api('PUT', '/api/config', { sem_enabled: '1', clone_blobless: '1' });
    const nav = await lancerNavigateur();
    const page = await nav.newPage({ viewport: { width: 1400, height: 950 } });
    const ouvrir = async (sub) => {
      await page.click(`button[data-sub="${sub}"]`);
      await page.waitForFunction((s) => document.querySelector(`#sub-${s}`).classList.contains('active'), sub);
    };
    try {
      await page.goto(app.base);
      await page.click('nav button[data-tab="admin"]');
      await ouvrir('mr');
      await page.locator('#semBlobless').waitFor({ state: 'visible' });
      // Décocher le clone partiel (onglet Git) : l'avertissement s'en va, sans enregistrer.
      await ouvrir('gitcfg');
      await page.locator('input[form="configForm"][name="clone_blobless"]').click();
      await ouvrir('mr');
      await page.locator('#semBlobless').waitFor({ state: 'hidden' });
      // Le recocher le ramène ; décocher sem le retire.
      await ouvrir('gitcfg');
      await page.locator('input[form="configForm"][name="clone_blobless"]').click();
      await ouvrir('mr');
      await page.locator('#semBlobless').waitFor({ state: 'visible' });
      await page.locator('input[form="configForm"][name="sem_enabled"]').click();
      await page.locator('#semBlobless').waitFor({ state: 'hidden' });
    } finally {
      await nav.close();
      await app.api('PUT', '/api/config', { clone_blobless: '0' });
    }
  });
});
