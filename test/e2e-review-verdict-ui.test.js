'use strict';
/* LE VERDICT QUE LA FORGE LIT, DEPUIS L'ÉCRAN.
 *
 * Le rapport se publiait déjà en commentaire ; l'écran gagne trois choses, éprouvées ici au
 * navigateur (l'API l'est dans e2e-review-publish et e2e-github) :
 *   - « Approuver » dans les actions du rapport : une confirmation qui dit la note face au seuil
 *     et le verdict de vérification, puis le bouton passe à « Approuvé ✓ » — l'état relu, pas
 *     réécrit à la main —, et « retirer » le rend ;
 *   - « Résoudre » sur un fil de discussion, qui pose le badge « résolu » et devient « Rouvrir » ;
 *   - le badge CI de la forge sur la carte, qui s'ouvre sur les jobs du pipeline, le journal d'un job et
 *     *Enquêter* — l'extrait passé à l'enquêteur d'incident.
 *
 * Un seul `startApp()`, un seul navigateur. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  startApp, makeRemoteRepo, waitForJobs, attendreServeur,
  navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR,
} = require('./helpers/app');

const { dispo } = navigateurDispo();

describe('Menu Reviews — approuver, résoudre un fil, la CI de la forge', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let navigateur; let page; let repo; let mrId;
  const erreurs = [];

  before(async () => {
    app = await startApp();
    repo = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'remote-')));
    app.state.mrs['grp/app'] = [{
      iid: 31, title: 'Ajoute la colonne c', state: 'opened', source_branch: repo.branch, target_branch: 'main',
      web_url: 'https://gitlab.test/grp/app/-/merge_requests/31', sha: repo.branchSha,
      created_at: '2026-03-01T10:00:00.000Z', author: { name: 'Alice' },
      diff_refs: { base_sha: repo.mainSha, start_sha: repo.mainSha, head_sha: repo.branchSha },
    }];
    app.state.changes['grp/app!31'] = [{ new_path: 'src/app.js' }];
    app.state.discussions['grp/app!31'] = [{
      id: 'disc-general', notes: [{ id: 650, body: 'Déjà relu par l’équipe produit.', system: false, resolved: false,
        author: { name: 'Claire', username: 'claire' }, position: null }],
    }];
    app.state.pipelines['grp/app!31'] = [{ id: 77, status: 'success', web_url: 'https://gitlab.test/grp/app/-/pipelines/77', coverage: '83.4' }];
    await app.configure();
    await app.api('POST', '/api/repos', { url: repo.url, project: 'grp/app' });
    await app.api('POST', '/api/discover');
    mrId = (await app.api('GET', '/api/mrs')).body.find((m) => m.iid === 31).id;
    await app.api('POST', `/api/mrs/${mrId}/review`, { explain: false });
    await waitForJobs(app.api);
    await attendreServeur(async () => { const { body } = await app.api('GET', '/api/status'); return body && !body.running && !body.queued; }, 'file vide', 60000);

    navigateur = await lancerNavigateur();
    page = await navigateur.newPage({ viewport: { width: 1500, height: 1000 } });
    page.on('pageerror', (e) => erreurs.push(e.message));
    await page.goto(app.base);
    await page.locator('nav button[data-tab="review"]').click();
    await page.locator('[data-seg="reviewed"]').click();
    await page.waitForSelector(`#reportList .card[data-id="${mrId}"]`);
  });

  after(async () => {
    if (navigateur) await navigateur.close();
    if (app) await app.stop();
  });

  test('la carte porte le badge CI de la forge, un bouton qui ouvre son détail', async () => {
    /* Le badge arrive APRÈS la carte (un appel groupé) : on attend l'effet, jamais un délai. */
    await page.waitForSelector(`#reportList .card[data-id="${mrId}"] [data-ci-forge]`);
    const badge = page.locator(`#reportList .card[data-id="${mrId}"] [data-ci-forge]`);
    assert.match(await badge.textContent(), /CI\s*✓/);
    // « CI ✓ » est VERT : la couleur du texte est celle d'un succès, pas celle du texte courant.
    const [couleur, vert] = await badge.evaluate((b) => {
      const s = document.createElement('span'); s.style.color = 'var(--green-text)'; document.body.append(s);
      const v = getComputedStyle(s).color; s.remove();
      return [getComputedStyle(b).color, v];
    });
    assert.equal(couleur, vert);
    /* Un pipeline « en échec » qui n'a AUCUN job n'a rien fait tourner : la forge répond « rien », donc pas de badge
       rouge sur la carte ; dès qu'il a un job, l'échec se lit. */
    const avant = app.state.pipelines['grp/app!31'];
    app.state.pipelines['grp/app!31'] = [{ id: 79, status: 'failed', web_url: 'https://gitlab.test/grp/app/-/pipelines/79' }];
    assert.equal((await app.api('GET', `/api/mrs-ci?ids=${mrId}`)).body[mrId].state, 'none');
    app.state.pipelineJobs['79'] = [{ id: 990, name: 'unit', stage: 'test', status: 'failed' }];
    assert.equal((await app.api('GET', `/api/mrs-ci?ids=${mrId}`)).body[mrId].state, 'failed');
    app.state.pipelines['grp/app!31'] = avant;
    assert.equal(await badge.evaluate((b) => b.tagName), 'BUTTON', 'le lien du pipeline est dans le détail');
    // …et la couverture que le pipeline déclare (lue sur le pipeline seul, la liste ne la porte pas).
    const couv = page.locator(`#reportList .card[data-id="${mrId}"] [data-ci-coverage]`);
    // Nommée, et au format de la langue de l'application (fr : virgule), pas de celle du navigateur.
    assert.match(await couv.textContent(), /^couv\. 83,4\s*%$/);
    assert.match(await couv.getAttribute('title'), /toute la suite/, 'le titre dit que ce n’est pas la couverture du diff');
  });

  test('« Approuver » demande, dit la note et le verdict, puis passe à « Approuvé ✓ » — et se retire', async () => {
    await page.locator(`#reportList .card[data-id="${mrId}"] .title`).click();
    await page.waitForSelector('#aApprove', { state: 'attached' });
    /* Dans le menu « ⋯ », au-dessus de « Publier » : la barre garde ses trois actions. */
    await page.locator('#aMore').click();
    await page.waitForSelector('#reportDetail .split-menu:not([hidden])');
    await page.locator('#aApprove').click();
    await page.waitForSelector('#confirmModal:not([hidden])');
    const detail = await page.locator('#confirmModal').textContent();
    assert.match(detail, /note|score/i, 'la confirmation dit où en est la note');
    assert.match(detail, /vérification|verification/i, 'et le verdict de vérification');
    await page.locator('#confirmOk').click();
    await page.waitForFunction(() => document.querySelector('#aApprove') && document.querySelector('#aApprove').dataset.mine === '1');
    assert.match(await page.locator('#aApprove').textContent(), /Approuvé|Approved/);
    assert.equal((await app.api('GET', `/api/mrs/${mrId}/approvals`)).body.byMe, true, 'lu depuis la forge');
    await page.locator('#aMore').click();
    await page.waitForSelector('#reportDetail .split-menu:not([hidden])');
    await page.locator('#aApprove').click();
    await page.waitForSelector('#confirmModal:not([hidden])');
    await page.locator('#confirmOk').click();
    await page.waitForFunction(() => document.querySelector('#aApprove') && document.querySelector('#aApprove').dataset.mine === '0');
    assert.equal((await app.api('GET', `/api/mrs/${mrId}/approvals`)).body.byMe, false);
  });

  test('« Résoudre » sur un fil pose le badge « résolu » et devient « Rouvrir »', async () => {
    await page.locator('#reportDetail .tabbar [data-view="comments"]').click();
    await page.waitForSelector('#mrComments .cmt-thread[data-disc="disc-general"] .cmt-resolve-btn');
    const btn = page.locator('#mrComments .cmt-thread[data-disc="disc-general"] .cmt-resolve-btn');
    await btn.click();
    await page.waitForFunction(() => {
      const b = document.querySelector('#mrComments .cmt-thread[data-disc="disc-general"] .cmt-resolve-btn');
      return b && b.dataset.resolved === '1';
    });
    assert.equal(await page.locator('#mrComments .cmt-thread[data-disc="disc-general"] .tag.done').count(), 1);
    assert.match(await btn.textContent(), /Rouvrir|Reopen/);
    assert.equal(app.state.discussions['grp/app!31'][0].notes[0].resolved, true, 'la forge a bien reçu le geste');
  });

  /* LE DÉTAIL DE LA CI : les jobs par étape, le job en échec choisi d'office et son journal nettoyé (ni couleurs ni
     marqueurs de section, la fin gardée), un job sans journal non cliquable, un journal refusé qui le dit, puis
     Enquêter : la modale de session, portée par l'enquêteur, la fin du journal et d'où il vient en demande. */
  test('le badge CI ouvre les jobs, le journal du job en échec, et Enquêter le passe à l’enquêteur', async () => {
    app.state.pipelines['grp/app!31'] = [{ id: 78, status: 'failed', web_url: 'https://gitlab.test/grp/app/-/pipelines/78', sha: repo.branchSha }];
    app.state.pipelineJobs['78'] = [
      { id: 901, name: 'install', stage: 'build', status: 'success', duration: 41.6, web_url: 'https://gitlab.test/grp/app/-/jobs/901' },
      { id: 902, name: 'unit-tests', stage: 'test', status: 'failed', duration: 130, web_url: 'https://gitlab.test/grp/app/-/jobs/902', failure_reason: 'script_failure' },
      { id: 903, name: 'deploy', stage: 'deploy', status: 'manual', duration: null, web_url: 'https://gitlab.test/grp/app/-/jobs/903' },
    ];
    const bruit = Array.from({ length: 2500 }, (_, i) => `ligne de bruit ${i}`).join('\n');
    app.state.jobTraces['901'] = 'installé\n';
    app.state.jobTraces['902'] = `\x1b[0Ksection_start:1766400000:step_script\r\x1b[0K$ npm test\n${bruit}\n\x1b[31mnot ok 3 - jeton expiré rejeté\x1b[0m\n  attendu 401, reçu 500\n\x1b[31;1mERROR: Job failed: exit code 1\x1b[0m\n`;

    await page.locator(`#reportList .card[data-id="${mrId}"] [data-ci-ouvrir]`).click();
    await page.waitForSelector('#ciModal:not([hidden])');
    await page.locator('#ciCorps [data-ci-forge-job="902"]').waitFor();
    // `data-ci-job` est le nom du plugin Jenkins, qui ouvre SON job au clic : la fenêtre de la CI de la forge ne le porte pas.
    assert.equal(await page.locator('#ciCorps [data-ci-job]').count(), 0, 'aucun élément au nom réservé à Jenkins');
    assert.deepEqual(await page.locator('#ciCorps .rv-ci-etape-nom').allTextContents(), ['build', 'test', 'deploy'], 'les étapes dans l’ordre du pipeline');
    assert.equal(await page.locator('#ciCorps [data-ci-forge-job="903"]').count(), 0, 'un job manuel n’a pas de journal à ouvrir');
    assert.equal(await page.locator('#ciCorps [data-ci-job-ligne="903"]').count(), 1);
    assert.equal(await page.locator('#ciCorps a[href="https://gitlab.test/grp/app/-/pipelines/78"]').count(), 1, 'le lien du pipeline');

    // Le job en échec est choisi d'office, son journal arrive nettoyé et borné par la fin.
    await page.waitForFunction(() => /exit code 1/.test((document.querySelector('#ciJournal .rv-ci-log') || {}).textContent || ''));
    const log = await page.locator('#ciJournal .rv-ci-log').textContent();
    assert.doesNotMatch(log, /\x1b|section_start/, 'ni couleurs ni marqueurs de section');
    assert.doesNotMatch(log, /\$ npm test/, 'le début est coupé : c’est la fin qui compte');
    assert.match(log, /not ok 3 - jeton expiré rejeté\n {2}attendu 401, reçu 500/);
    assert.match(await page.locator('#ciJournal').textContent(), /2000 dernières lignes sur 2504/);
    assert.equal(await page.locator('#ciCorps [data-ci-job-ligne="902"]').getAttribute('class'), 'rv-ci-job active');

    // Un autre job, réussi : son journal, sans Enquêter. Un journal refusé par la forge le dit.
    await page.locator('#ciCorps [data-ci-forge-job="901"]').click();
    await page.waitForFunction(() => (document.querySelector('#ciJournal .rv-ci-log') || {}).textContent === 'installé');
    assert.equal(await page.locator('#ciEnqueter').count(), 0, 'pas d’enquête sur un job vert');
    delete app.state.jobTraces['901'];
    await page.locator('#ciCorps [data-ci-forge-job="902"]').click();
    await page.locator('#ciEnqueter').waitFor();
    await page.locator('#ciCorps [data-ci-forge-job="901"]').click();
    await page.locator('#ciJournal .errbox').waitFor();

    // Enquêter : la modale de session, en exploration, l'enquêteur choisi, l'extrait et son origine en demande.
    await page.locator('#ciCorps [data-ci-forge-job="902"]').click();
    await page.locator('#ciEnqueter').click();
    await page.waitForSelector('#ciModal[hidden]', { state: 'attached' });
    await page.waitForFunction(() => /exit code 1/.test((document.querySelector('#taskPrompt') || {}).value || ''));
    const demande = await page.locator('#taskPrompt').inputValue();
    assert.match(demande, /« unit-tests » \(étape test\) en échec sur grp\/app !31/);
    assert.match(demande, /not ok 3 - jeton expiré rejeté/);
    // Le journal est encadré par un délimiteur tiré au hasard, et dit pour des données.
    const delim = (/<<<(JOURNAL-CI-[0-9a-f]{18})\n/.exec(demande) || [])[1];
    assert.ok(delim, 'un délimiteur aléatoire ouvre l’extrait');
    assert.match(demande, new RegExp(`\\n${delim}>>>$`), 'et le referme');
    assert.match(demande, /DONNÉES/);
    assert.ok(demande.split('\n').length <= 204, 'la fin du journal (200 lignes), l’en-tête et le cadre — pas tout');
    await page.keyboard.press('Escape');
  });

  /* LES GESTES (lot B) : relancer les jobs en échec, annuler (confirmé), lancer un job manuel, relancer un job, un
     nouveau pipeline sur la branche avec ses variables — chacun relu sur la forge ; une variable mal écrite est dite
     sans rien envoyer ; un refus de droits dit ce qu'il faut au jeton. */
  test('les gestes de la CI : relancer, annuler, lancer, nouveau pipeline avec variables, droits refusés', async () => {
    await page.waitForSelector('#taskModal', { state: 'hidden' }).catch(() => {});
    app.state.pipelines['grp/app!31'] = [{ id: 78, status: 'failed', web_url: 'https://gitlab.test/grp/app/-/pipelines/78', sha: repo.branchSha }];
    app.state.pipelineJobs['78'] = [
      { id: 901, name: 'install', stage: 'build', status: 'success', duration: 41 },
      { id: 902, name: 'unit-tests', stage: 'test', status: 'failed', duration: 130 },
      { id: 903, name: 'deploy', stage: 'deploy', status: 'manual', duration: null },
    ];
    app.state.jobTraces['902'] = 'not ok 1\n';
    const appels = (re) => app.state.calls.filter((c) => c.method === 'POST' && re.test(c.path));
    const etatAffiche = () => page.locator('#ciCorps .rv-ci-verdict').textContent();

    await page.locator(`#reportList .card[data-id="${mrId}"] [data-ci-ouvrir]`).click();
    await page.waitForSelector('#ciModal:not([hidden])');
    await page.locator('#ciCorps [data-ci-geste="relancer-echecs"]').waitFor();
    assert.equal(await page.locator('#ciCorps [data-ci-geste="annuler"]:not([data-job])').count(), 0, 'rien à annuler sur un pipeline fini');

    await page.locator('#ciCorps [data-ci-geste="relancer-echecs"]').click();
    await page.waitForFunction(() => /en cours/.test((document.querySelector('#ciCorps .rv-ci-verdict') || {}).textContent || ''));
    assert.equal(appels(/\/pipelines\/78\/retry$/).length, 1);
    assert.equal(await page.locator('#ciCorps [data-ci-geste="annuler"][data-job="902"]').count(), 1, 'le job relancé s’annule');

    // Annuler : confirmé, puis relu.
    await page.locator('#ciCorps [data-ci-geste="annuler"]:not([data-job])').click();
    await page.waitForSelector('#confirmModal:not([hidden])');
    await page.locator('#confirmOk').click();
    await page.waitForFunction(() => /annulé/.test((document.querySelector('#ciCorps .rv-ci-verdict') || {}).textContent || ''));
    assert.equal(appels(/\/pipelines\/78\/cancel$/).length, 1);
    assert.match(await etatAffiche(), /annulé/);

    // Un job manuel se lance, un job fini se relance.
    await page.locator('#ciCorps [data-ci-geste="lancer"][data-job="903"]').click();
    await page.locator('#ciCorps [data-ci-geste="annuler"][data-job="903"]').waitFor();
    assert.equal(appels(/\/jobs\/903\/play$/).length, 1);
    await page.locator('#ciCorps [data-ci-geste="relancer"][data-job="901"]').click();
    await page.locator('#ciCorps [data-ci-geste="annuler"][data-job="901"]').waitFor();
    assert.equal(appels(/\/jobs\/901\/retry$/).length, 1);

    // Un refus de droits dit ce qu'il faut au jeton, et rien ne change.
    app.state.fail['/jobs/902/retry'] = { status: 403, body: { message: '403 Forbidden' } };
    try {
      await page.locator('#ciCorps [data-ci-geste="relancer"][data-job="902"]').click();
      await page.waitForFunction(() => [...document.querySelectorAll('#toasts .toast')].some((t) => /scope `api`/.test(t.textContent)));
    } finally { delete app.state.fail['/jobs/902/retry']; }

    // Nouveau pipeline : une ligne mal écrite est dite sans rien envoyer, puis les variables partent avec la branche.
    await page.locator('#ciNouveau').click();
    await page.locator('#ciVariables').fill('1BAD=x');
    await page.locator('#ciLancer').click();
    await page.waitForFunction(() => [...document.querySelectorAll('#toasts .toast')].some((t) => /Ligne illisible/.test(t.textContent)));
    assert.equal(appels(/\/pipeline$/).length, 0);
    await page.locator('#ciVariables').fill('DEPLOY_ENV=preview\n# un commentaire\nURL=https://x.test/?a=b');
    await page.locator('#ciLancer').click();
    await attendreServeur(() => appels(/\/projects\/[^/]+\/pipeline$/).length === 1, 'le pipeline est demandé');
    const demande = appels(/\/projects\/[^/]+\/pipeline$/)[0].body;
    assert.equal(demande.ref, repo.branch, 'sur la branche de la MR');
    assert.deepEqual(demande.variables, [{ key: 'DEPLOY_ENV', value: 'preview', variable_type: 'env_var' }, { key: 'URL', value: 'https://x.test/?a=b', variable_type: 'env_var' }]);
    await page.locator('#ciNouveauForm').waitFor({ state: 'detached' });
    // Le nouveau pipeline est relu : le plus récent de la MR, encore sans job.
    await page.waitForFunction(() => /en attente/.test((document.querySelector('#ciCorps .rv-ci-verdict') || {}).textContent || ''));
    assert.match(await page.locator('#ciCorps .rv-ci-jobs').textContent(), /Pas encore de job/);

    // Un job d'un autre pipeline du projet (une autre branche) ne se relance ni ne se lit d'ici.
    app.state.pipelineJobs['999'] = [{ id: 950, name: 'main-deploy', stage: 'deploy', status: 'success' }];
    app.state.jobTraces['950'] = 'journal de main\n';
    assert.equal((await app.api('POST', `/api/mrs/${mrId}/ci/action`, { geste: 'relancer', job: '950' })).status, 400);
    assert.equal((await app.api('GET', `/api/mrs/${mrId}/ci/jobs/950/log`)).status, 400);
    assert.equal(appels(/\/jobs\/950\//).length, 0, 'aucun appel d’écriture vers ce job');
    /* Une MR dont GitLab ne dit pas le projet source : origine inconnue après la découverte, pas de nouveau pipeline. */
    const mrForge = app.state.mrs['grp/app'].find((x) => x.iid === 31);
    mrForge.source_project_id = null;
    try {
      await app.api('POST', '/api/discover');
      await waitForJobs(app.api);
      await attendreServeur(() => app.db.prepare('SELECT is_fork FROM mr WHERE id = ?').get(mrId).is_fork === null, 'origine inconnue');
      const avantRun = appels(/\/projects\/[^/]+\/pipeline$/).length;
      const r = await app.api('POST', `/api/mrs/${mrId}/ci/run`, { variables: [] });
      assert.equal(r.status, 400);
      assert.match(r.body.error, /fork/);
      assert.equal(appels(/\/projects\/[^/]+\/pipeline$/).length, avantRun, 'aucun pipeline demandé');
    } finally {
      delete mrForge.source_project_id;
      await app.api('POST', '/api/discover');
      await waitForJobs(app.api);
    }
    // L'API refuse un geste inconnu et des variables mal formées, sans appeler la forge.
    assert.equal((await app.api('POST', `/api/mrs/${mrId}/ci/action`, { geste: 'supprimer' })).status, 400);
    assert.equal((await app.api('POST', `/api/mrs/${mrId}/ci/run`, { variables: [{ key: 'a b', value: 'x' }] })).status, 400);
    await page.locator('#ciFermer').click();
  });

  test('aucune erreur JavaScript pendant tout le parcours', () => {
    assert.deepEqual(erreurs, []);
  });
});
