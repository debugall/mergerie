'use strict';
/* LE 👍 SUR LA MERGE REQUEST, POSÉ SUR LA FORGE — de bout en bout, À L'ÉCRAN.
 *
 * Le bouton de l'en-tête du rapport dit combien de 👍 la forge porte et si le mien y est ; un clic
 * pose le mien (award emoji `thumbsup` sur GitLab, réaction `+1` sur l'issue de la PR GitHub), un
 * second le retire. Ce que le test prouve, sur les deux forges : l'état affiché vient de la forge
 * (compte et « le mien »), le clic change l'état DE LA FAUSSE FORGE (pas seulement l'écran), le
 * retrait aussi, et un refus de la forge remet le bouton comme il était avec un toast explicite.
 *
 * Un seul `startApp()`, un seul navigateur. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  startApp, makeRemoteRepo, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR, attendreServeur,
} = require('./helpers/app');

const { dispo } = navigateurDispo();
const GL = 'grp/app';
const GH = 'acme/web';

describe('Le 👍 d’une merge request, posé et retiré sur la forge depuis le rapport', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let navigateur; let page;
  const ids = {};
  const erreurs = [];

  /* Ouvre le rapport par son adresse, puis attend LE NOUVEAU bouton peint par la forge : le titre
     prouve que le détail est celui de cette MR, `data-unknown="0"` que l'état a été relu. */
  async function ouvrir(id, titre) {
    await page.goto(`${app.base}/#/reviews/${id}`);
    await page.waitForFunction((t) => {
      const d = document.querySelector('#reportDetail');
      const b = document.querySelector('#aThumb');
      return d && d.textContent.includes(t) && b && b.dataset.unknown === '0';
    }, titre);
  }
  // L'état du bouton une fois la requête finie (plus `aria-busy`) : ce qu'il affiche en dernier.
  async function attendreBouton(pressed, count) {
    await page.waitForFunction(([p, c]) => {
      const b = document.querySelector('#aThumb');
      return b && !b.hasAttribute('aria-busy') && b.getAttribute('aria-pressed') === p && b.dataset.count === c;
    }, [pressed, String(count)]);
  }
  const pouceGitlabDeTesteur = () => (app.state.awards[`${GL}!7`] || []).filter((a) => a.name === 'thumbsup' && a.user.username === 'testeur');

  before(async () => {
    app = await startApp();
    const gl = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'remote-gl-')), { branch: 'feature/PROJ-7-pouce' });
    const gh = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'remote-gh-')), { branch: 'feature/PROJ-8-web' });

    app.state.mrs[GL] = [{
      iid: 7, title: 'Pouce GitLab', state: 'opened', source_branch: gl.branch, target_branch: 'main',
      web_url: `https://gitlab.test/${GL}/-/merge_requests/7`, sha: gl.branchSha,
      created_at: '2026-03-01T10:00:00.000Z', author: { name: 'Alice', username: 'alice' },
      diff_refs: { base_sha: gl.mainSha, start_sha: gl.mainSha, head_sha: gl.branchSha },
    }];
    // Un 👍 d'une collègue, et un ❤ qui ne doit PAS compter.
    app.state.awards[`${GL}!7`] = [
      { id: 11, name: 'thumbsup', user: { username: 'lina', name: 'Lina' } },
      { id: 12, name: 'heart', user: { username: 'bob', name: 'Bob' } },
    ];

    app.ghState.repos = [{ id: 1, full_name: GH, clone_url: gh.url, ssh_url: gh.url, default_branch: 'main' }];
    app.ghState.branches[GH] = [
      { name: 'main', protected: true, commit: { sha: gh.mainSha, commit: { committer: { date: '2026-01-01T00:00:00Z' }, author: { name: 'Testeur' } } } },
      { name: gh.branch, protected: false, commit: { sha: gh.branchSha, commit: { committer: { date: '2026-02-01T00:00:00Z' }, author: { name: 'Testeur' } } } },
    ];
    app.ghState.pulls[GH] = [{
      number: 42, title: 'Pouce GitHub', state: 'open', merged: false, merged_at: null,
      head: { ref: gh.branch, sha: gh.branchSha, repo: { full_name: GH } },
      base: { ref: 'main', sha: gh.mainSha, repo: { full_name: GH } },
      html_url: `https://github.test/${GH}/pull/42`, created_at: '2026-02-01T00:00:00Z', user: { login: 'alice' },
    }];
    app.ghState.issueReactions[`${GH}#42`] = [
      { id: 21, content: '+1', user: { login: 'dan' } },
      { id: 22, content: 'rocket', user: { login: 'erin' } },
    ];

    await app.configure();
    await app.configureGithub();
    await app.api('POST', '/api/repos', { url: gl.url, project: GL });
    await app.api('POST', '/api/repos', { url: gh.url, project: GH, forge: 'github' });
    await app.api('POST', '/api/discover');
    const mrs = (await app.api('GET', '/api/mrs')).body;
    ids.gl = mrs.find((m) => m.project === GL && m.iid === 7).id;
    ids.gh = mrs.find((m) => m.project === GH && m.iid === 42).id;
    assert.equal(mrs.find((m) => m.id === ids.gl).upvotes, 1, 'la découverte a lu le 👍 de Lina (le ❤ ne compte pas)');

    navigateur = await lancerNavigateur();
    page = await navigateur.newPage({ viewport: { width: 1500, height: 1000 } });
    page.on('pageerror', (e) => erreurs.push(e.message));
    await page.goto(app.base);
  });

  after(async () => {
    if (navigateur) await navigateur.close();
    if (app) await app.stop();
  });

  test('GitLab : le bouton dit le compte de la forge, un clic pose mon award emoji, un second le retire', async () => {
    await ouvrir(ids.gl, 'Pouce GitLab');
    await attendreBouton('false', 1);
    assert.match(await page.locator('#aThumb').getAttribute('title'), /lina/, 'le titre nomme qui a mis un 👍');

    await page.locator('#aThumb').click();
    await attendreBouton('true', 2);
    assert.equal(pouceGitlabDeTesteur().length, 1, 'mon 👍 est sur la forge');
    const lu = (await app.api('GET', `/api/mrs/${ids.gl}/thumbs`)).body;
    assert.equal(lu.count, 2);
    assert.equal(lu.byMe, true);
    await attendreServeur(async () => (await app.api('GET', '/api/mrs')).body.find((m) => m.id === ids.gl).upvotes === 2,
      'le compte de la carte (mr.upvotes) suit la forge');

    await page.locator('#aThumb').click();
    await attendreBouton('false', 1);
    assert.equal(pouceGitlabDeTesteur().length, 0, 'mon 👍 a quitté la forge');
    assert.equal(app.state.awards[`${GL}!7`].length, 2, 'les réactions des autres sont intactes');
  });

  test('GitLab : un refus de la forge remet le bouton comme il était et le dit dans un toast', async () => {
    await ouvrir(ids.gl, 'Pouce GitLab');
    await attendreBouton('false', 1);
    app.state.fail['/award_emoji'] = { status: 403, body: { message: '403 Forbidden' } };
    try {
      await page.locator('#aThumb').click();
      await page.waitForSelector('#toasts .toast.err');
      const msg = await page.locator('#toasts .toast.err .toast-msg').last().textContent();
      assert.match(msg, /GitLab/, `le toast nomme la forge : ${msg}`);
      assert.match(msg, /403/, `et la cause : ${msg}`);
      await attendreBouton('false', 1);
    } finally {
      delete app.state.fail['/award_emoji'];
    }
    assert.equal(pouceGitlabDeTesteur().length, 0, 'rien n’a été posé');
    const r = await app.api('POST', `/api/mrs/${ids.gl}/thumbs`, { on: true });
    assert.equal(r.status, 200, 'la forge revenue, le geste repasse');
    assert.equal(r.body.byMe, true);
    assert.equal((await app.api('POST', `/api/mrs/${ids.gl}/thumbs`, { on: true })).body.count, 2,
      'demander « posé » deux fois ne pose pas deux 👍');
    await app.api('POST', `/api/mrs/${ids.gl}/thumbs`, { on: false });
    assert.equal(pouceGitlabDeTesteur().length, 0);
  });

  test('GitHub : le 👍 est une réaction +1 sur l’issue de la pull request, posée puis retirée', async () => {
    await ouvrir(ids.gh, 'Pouce GitHub');
    await attendreBouton('false', 1);
    const mesPouces = () => (app.ghState.issueReactions[`${GH}#42`] || []).filter((r) => r.content === '+1' && r.user.login === 'testeur');

    await page.locator('#aThumb').click();
    await attendreBouton('true', 2);
    assert.equal(mesPouces().length, 1, 'ma réaction +1 est sur GitHub');
    assert.equal((await app.api('GET', `/api/mrs/${ids.gh}/thumbs`)).body.byMe, true);

    await page.locator('#aThumb').click();
    await attendreBouton('false', 1);
    assert.equal(mesPouces().length, 0, 'ma réaction a quitté GitHub');
    assert.equal(app.ghState.issueReactions[`${GH}#42`].length, 2, 'celles des autres restent');
  });

  test('aucune erreur JavaScript pendant tout le parcours', () => {
    assert.deepEqual(erreurs, []);
  });
});
