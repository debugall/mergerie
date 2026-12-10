'use strict';
/* « DANS v1.0 » — LE PREMIER TAG QUI CONTIENT UNE MR MERGÉE, SUR SA CARTE ET SUR SON TICKET.
 *
 * Un vrai dépôt et son origine : `v1.0` posé sur le premier commit de `main`, puis un commit de plus.
 * Trois MR du ticket PROJ-42 se mergent : l'une par ce premier commit (dans v1.0), l'autre par le
 * suivant (dans `main`, pas encore taguée), la dernière par un commit hors de `main` (inconnue : rien
 * n'est affiché). La découverte lit le clone ; la carte Reviews et la fiche Jira le disent.
 */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const {
  startApp, makeRemoteRepo, attendreServeur, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR,
} = require('./helpers/app');

const { dispo } = navigateurDispo();
const MOI = { accountId: 'me-test', displayName: 'Testeur courant' };

describe('Livraison — « dans v1.0 » sur une MR mergée', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let navigateur; let page; let repo; let suite;
  const id = {};
  const erreurs = [];
  const enBase = async (iid) => (await app.api('GET', `/api/mrs/${id[iid]}`)).body.mr;
  const g = (...args) => execFileSync('git', args, { cwd: repo.work, stdio: 'pipe' }).toString().trim();

  before(async () => {
    app = await startApp();
    repo = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'remote-')));
    g('tag', 'v1.0', repo.mainSha);
    fs.writeFileSync(path.join(repo.work, 'SUITE.md'), 'suite\n');
    g('add', '-A'); g('commit', '-m', 'suite');
    suite = g('rev-parse', 'HEAD');
    g('push', 'origin', 'main', 'v1.0');

    app.state.mrs['grp/app'] = [41, 42, 43].map((iid) => ({
      iid, title: `Travail ${iid}`, state: 'opened', source_branch: repo.branch, target_branch: 'main',
      web_url: `https://gitlab.test/grp/app/-/merge_requests/${iid}`, sha: repo.branchSha,
      created_at: `2026-04-0${iid - 40}T10:00:00.000Z`, author: { name: 'Alice', username: 'alice' },
      diff_refs: { base_sha: repo.mainSha, start_sha: repo.mainSha, head_sha: repo.branchSha },
    }));
    for (const iid of [41, 42, 43]) app.state.changes[`grp/app!${iid}`] = [{ new_path: 'src/app.js' }];
    app.state.jiraIssues['PROJ-42'] = {
      key: 'PROJ-42',
      fields: {
        summary: 'Ajouter b', assignee: MOI, project: { key: 'PROJ', name: 'Boutique' }, updated: '2026-09-10T10:00:00.000+0000',
        status: { name: 'En cours', statusCategory: { key: 'indeterminate' } }, issuetype: { name: 'Story' },
      },
    };
    await app.configure({ jira_url: app.gitlabUrl, jira_email: 'moi@example.com', jira_token: 'jetonjira', jira_watch_minutes: '0' });
    await app.api('POST', '/api/repos', { url: repo.url, project: 'grp/app' });
    await app.api('POST', '/api/discover');
    for (const m of (await app.api('GET', '/api/mrs')).body) id[m.iid] = m.id;
    // Le calcul lit le clone existant, il n'en crée jamais : ouvrir le code d'une MR le crée.
    await app.api('GET', `/api/mrs/${id[41]}/tree`);

    const maintenant = new Date().toISOString();
    const merge = { 41: repo.mainSha, 42: suite, 43: repo.branchSha };
    for (const m of app.state.mrs['grp/app']) Object.assign(m, { state: 'merged', merged_at: maintenant, merge_commit_sha: merge[m.iid] });
    await app.api('POST', '/api/discover');

    navigateur = await lancerNavigateur();
    page = await navigateur.newPage({ viewport: { width: 1400, height: 1000 } });
    page.on('pageerror', (e) => erreurs.push(e.message));
    await page.goto(app.base);
  });

  after(async () => {
    if (navigateur) await navigateur.close();
    if (app) await app.stop();
  });

  test('la découverte range le premier tag, « pas encore tagué », ou rien quand on ne sait pas', async () => {
    await attendreServeur(async () => (await enBase(41)).tag_livraison === 'v1.0', 'v1.0 rangé sur !41');
    assert.ok((await enBase(41)).tag_livraison_le, 'la date du tag');
    assert.equal((await enBase(42)).tag_livraison, '', 'dans main, pas encore tagué');
    assert.equal((await enBase(43)).tag_livraison, null, 'hors de main : inconnu');
  });

  test('la carte Reviews porte « dans v1.0 » ou « pas encore tagué »', async () => {
    await page.locator('nav button[data-tab="review"]').click();
    await page.locator('[data-seg="to_review"]').click();
    const carte = (iid) => page.locator(`#toReviewList .card[data-id="${id[iid]}"]`);
    await carte(41).locator('.tag.livre').waitFor({ state: 'visible' });
    assert.match(await carte(41).locator('.tag.livre').textContent(), /v1\.0/);
    assert.match(await carte(41).locator('.tag.livre').getAttribute('title'), /Premier tag|First tag/);
    assert.match(await carte(42).locator('.tag.non-tague').textContent(), /pas encore tagué|not tagged yet/);
    assert.equal(await carte(42).locator('.tag.livre').count(), 0);
    await carte(43).locator('.tag.merged').waitFor({ state: 'visible' });
    assert.equal(await carte(43).locator('.tag.livre, .tag.non-tague').count(), 0, 'inconnu : rien de plus que « mergée »');
  });

  test('la fiche Jira dit ce qui est sorti et ce qui ne l’est pas encore', async () => {
    await page.locator('nav button[data-tab="jira"]').click();
    await page.locator('#jiraList [data-jira="PROJ-42"]').click();
    await page.waitForSelector('#jiraMergerie:not([hidden]) .jira-livraison');
    const box = page.locator('#jiraMergerie');
    assert.match(await box.locator('.jira-livraison').textContent(), /1 MR mergée sur 2 pas encore taguée|1 of 2 merged MRs not tagged yet/);
    assert.match(await box.locator(`li:has([data-jira-mr="${id[41]}"])`).textContent(), /dans v1\.0|in v1\.0/);
    assert.match(await box.locator(`li:has([data-jira-mr="${id[42]}"])`).textContent(), /pas encore tagué|not tagged yet/);
    assert.deepEqual(erreurs, []);
  });
});
