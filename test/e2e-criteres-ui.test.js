'use strict';
/* « CRITÈRES D'ABORD », VU DE LA CARTE. La session a relevé ses critères : la carte dit « critères à valider », la frise
 * propose « Lire les critères », la fenêtre les montre, on corrige un énoncé, on en ajoute un, on valide — la session
 * reprend et code. Puis la fenêtre montre la version gelée, « Vérifier les critères » rend un verdict par critère, et
 * trancher demande une raison avant d'être possible. Le relevé et la lecture passent par le dry-run : ce test prouve
 * l'écran ; les échecs de l'agent sont prouvés par `e2e-criteres` avec le faux agent. */
const fs = require('node:fs');
const path = require('node:path');
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const {
  startApp, makeRemoteRepo, waitForJobs, attendreServeur, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR,
} = require('./helpers/app');
const { ongletSessions } = require('./helpers/devia');

const { dispo } = navigateurDispo();

describe('Sessions · critères d’abord, sur la carte', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let nav; let page; let taskId; let r;
  const erreurs = [];
  const vue = async () => (await app.api('GET', `/api/tasks/${taskId}/criteria`)).body;
  const carte = () => `#taskList [data-task="${taskId}"]`;

  before(async () => {
    app = await startApp();
    r = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'app-')));
    app.state.branches['grp/app'] = [{ name: 'main', default: true, protected: false, merged: false, commit: { id: r.mainSha } }];
    await app.configure();
    const repoId = (await app.api('POST', '/api/repos', { url: r.url, project: 'grp/app' })).body.id;
    const c = await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'La remise de 10 % s’applique à partir de 100 €', criteria_first: true, label: 'Remise',
      targets: [{ repo_id: repoId, branch: 'feat/crit-ui' }],
    });
    taskId = c.body.id;
    await app.api('POST', `/api/tasks/${taskId}/run`);
    await waitForJobs(app.api);
    nav = await lancerNavigateur();
    page = await nav.newPage({ viewport: { width: 1400, height: 950 } });
    page.on('pageerror', (e) => erreurs.push(e.message));
    await page.goto(app.base);
    await page.locator('nav button[data-tab="task"]').click();
    await ongletSessions(page, 'code');
  });
  after(async () => {
    if (nav) await nav.close();
    if (app) await app.stop();
  });

  test('la carte et la frise disent « critères à valider » ; corriger, ajouter, valider fait coder la session', async () => {
    const frise = async () => ((await app.api('GET', '/api/tasks')).body.find((x) => x.id === taskId).workflow.etapes)
      .filter((e) => e.cle === 'criteres' || e.cle === 'code').map((e) => `${e.cle}:${e.etat}`);
    assert.deepEqual(await frise(), ['criteres:a_toi', 'code:a_venir']);
    await page.waitForSelector(`${carte()} .sessions-crit-carte.is-attente [data-crit-open]`);
    await page.locator(`${carte()} [data-frise-continuer][data-action="criteres"]`).click();
    await page.waitForSelector('#critModal:not([hidden]) .sessions-crit-ligne');
    assert.equal(await page.locator('#critBody .sessions-crit-ligne').count(), 2, 'les deux critères relevés');
    // Le guide en tête : l'étape, quoi faire (les boutons par leur nom), et que la session attend.
    const guide = await page.locator('#critBody [data-crit-guide="liste"]').textContent();
    assert.match(guide, /Valider les critères/);
    assert.match(guide, /La session attend/);
    assert.doesNotMatch(guide, /[{}]/);
    assert.equal(await page.locator('#critBody .sessions-crit-ligne[data-cid="C2"] .sessions-crit-hyp').isChecked(), true, 'C2 est une hypothèse');

    // Le mode « vérificateur » fait paraître son choix ; corriger un énoncé ; en ajouter un.
    const c1 = page.locator('#critBody .sessions-crit-ligne[data-cid="C1"]');
    assert.equal(await c1.locator('.sessions-crit-verif').isVisible(), false);
    await c1.locator('.sessions-crit-mode').selectOption('verificateur');
    assert.equal(await c1.locator('.sessions-crit-verif').isVisible(), true);
    await c1.locator('.sessions-crit-mode').selectOption('test');
    await page.locator('#critBody .sessions-crit-ligne[data-cid="C2"] .sessions-crit-enonce').fill('Le montant de la remise s’affiche sur la facture');
    await page.locator('#critAjouter').click();
    await page.locator('#critBody .sessions-crit-ligne').nth(2).locator('.sessions-crit-enonce').fill('Le calcul de la TVA ne change pas');
    await page.locator('#critBody .sessions-crit-ligne').nth(2).locator('.sessions-crit-mode').selectOption('lecture');
    await page.locator('#critBody [data-crit-validate]').click();
    await attendreServeur(async () => !!(await vue()).validee, 'la version est validée');
    await waitForJobs(app.api);
    const v = await vue();
    assert.deepEqual(v.validee.criteres.map((c) => [c.cid, c.proof_mode]), [['C1', 'test'], ['C2', 'lecture'], ['C3', 'lecture']]);
    assert.equal(v.validee.criteres[1].statement, 'Le montant de la remise s’affiche sur la facture');
    assert.equal((await app.api('GET', `/api/tasks/${taskId}`)).body.task.status, 'committed', 'la session a repris et codé');
    assert.deepEqual(await frise(), ['criteres:fait', 'code:fait']);
  });

  test('la version gelée, « Vérifier les critères », puis trancher avec une raison', async () => {
    // La fenêtre se relit sur la version validée (relecture à la fin du job).
    await page.locator('#critClose').click();
    await page.waitForSelector(`${carte()} .sessions-crit-carte [data-crit-open]`);
    await page.locator(`${carte()} [data-crit-open]`).click();
    await page.waitForSelector('#critModal:not([hidden]) #critModifier');
    assert.equal(await page.locator('#critBody .sessions-crit-lu').count(), 3);
    await page.waitForSelector('#critBody [data-crit-guide="validee"]');
    assert.match(await page.locator('#critBody .sessions-crit-etat').textContent(), /v1/);

    // « Vérifier les critères » montre d'abord ce qui va partir ; la consigne se relit dans le prompt.
    await page.locator('#critBody [data-crit-check]').click();
    await page.waitForFunction(() => /C1/.test((document.querySelector('#critPanneau #critPrompt') || {}).textContent || ''));
    await page.waitForSelector('#critBody [data-crit-guide="envoi-check"]');
    await page.locator('#critConsigne').fill('CONSIGNE-UI');
    await page.waitForFunction(() => /CONSIGNE-UI/.test((document.querySelector('#critPrompt') || {}).textContent || ''));
    assert.equal((await vue()).lecture, null, 'l’aperçu ne lance rien');
    await page.locator('#critBody [data-crit-check-go]').click();
    await waitForJobs(app.api);
    await attendreServeur(async () => ((await vue()).lecture || {}).statut === 'done', 'la lecture est finie');
    await page.waitForSelector('#critBody .sessions-crit-verdict[data-cid="C1"]');
    assert.match(await page.locator('#critBody .sessions-crit-consigne').textContent(), /CONSIGNE-UI/, 'la consigne se relit à côté du verdict');
    // Dry-run : rien n'a été lu ni exécuté — chaque critère sort « non vérifiable », donc à trancher.
    assert.equal(await page.locator('#critBody .sessions-crit-verdict.is-ouvert').count(), 3);
    assert.match(await page.locator('#critBody [data-crit-guide="trancher"]').textContent(), /3 critères à trancher/);
    assert.equal(await page.locator('#critBody .sessions-crit-legende dt').count(), 5, 'les verdicts sont expliqués');
    const c1 = page.locator('#critBody .sessions-crit-verdict[data-cid="C1"]');
    // Un critère à trancher a son formulaire déjà ouvert.
    assert.equal(await c1.locator('.sessions-crit-trancher').evaluate((e) => e.open), true);
    const go = c1.locator('[data-crit-decide-go]');
    assert.equal(await go.isDisabled(), true, 'pas de décision sans raison');
    await c1.locator('.sessions-crit-raison').fill('Vu à la main sur la recette');
    assert.equal(await go.isDisabled(), false);
    await go.click();
    await attendreServeur(async () => (await vue()).bilan.lignes.find((l) => l.cid === 'C1').decision, 'la décision est enregistrée');
    await page.waitForSelector('#critBody .sessions-crit-verdict[data-cid="C1"] .sessions-crit-decision');
    assert.equal(await page.locator('#critBody .sessions-crit-verdict.is-ouvert').count(), 2);
    assert.deepEqual(erreurs, []);
  });

  test('sur la merge request : « Vérifier les critères » du menu montre le prompt, puis lance la lecture', async () => {
    let tg = (await app.api('GET', `/api/tasks/${taskId}`)).body.task.targets[0];
    // Pousser ne lance pas la lecture : un geste, plus loin, la lance.
    assert.equal((await app.api('POST', `/api/tasks/${taskId}/targets/${tg.id}/push`, {})).status, 200);
    await waitForJobs(app.api);
    tg = (await app.api('GET', `/api/tasks/${taskId}`)).body.task.targets[0];
    assert.equal(tg.status, 'pushed', tg.last_error || '');
    app.state.mrs['grp/app'] = [{
      iid: 51, title: 'Remise', state: 'opened', source_branch: tg.branch, target_branch: 'main',
      web_url: 'https://gitlab.test/grp/app/-/merge_requests/51', sha: tg.commit_sha, created_at: new Date().toISOString(), author: { name: 'Alice' },
    }];
    // Une seconde MR, sans session : elle relèvera ses propres critères (test suivant).
    app.state.mrs['grp/app'].push({
      iid: 52, title: 'Quantité', state: 'opened', source_branch: r.branch, target_branch: 'main', description: 'DESCRIPTION-UI : au plus 99 articles.',
      web_url: 'https://gitlab.test/grp/app/-/merge_requests/52', sha: r.branchSha, created_at: new Date().toISOString(), author: { name: 'Bea' },
    });
    app.state.changes['grp/app!51'] = [{ new_path: 'src/app.js' }];
    app.state.changes['grp/app!52'] = [{ new_path: 'src/app.js' }];
    await app.api('POST', '/api/discover');
    const mrId = (await app.api('GET', '/api/mrs')).body.find((m) => m.iid === 51).id;
    await app.api('POST', '/api/jobs/review');
    await waitForJobs(app.api);
    const avant = app.db.prepare('SELECT COUNT(*) n FROM criteria_check WHERE task_id = ?').get(taskId).n;
    assert.equal(avant, 1, 'seule la lecture lancée à la main, plus haut');
    await page.locator('#critClose').click();
    await page.locator('nav button[data-tab="review"]').click();
    await page.locator('[data-seg="reviewed"]').click();
    await page.locator(`#reportList .card[data-id="${mrId}"] .title`).click();
    await page.waitForSelector('#reportDecision [data-decision-code^="criteria"]');
    await page.locator('#aMore').click();
    await page.locator('#aCriteresCheck').click();
    await page.waitForSelector('#critModal:not([hidden]) #critPanneau [data-crit-check-go]');
    assert.equal(app.db.prepare('SELECT COUNT(*) n FROM criteria_check WHERE task_id = ?').get(taskId).n, avant, 'ouvrir ne lance rien');
    await page.locator('#critBody [data-crit-check-go]').click();
    await attendreServeur(async () => app.db.prepare("SELECT COUNT(*) n FROM criteria_check WHERE task_id = ? AND status = 'done'").get(taskId).n === avant + 1, 'la lecture lancée depuis la MR se termine');
    await waitForJobs(app.api);
    // La fenêtre suit la lecture jusqu'à son verdict.
    await page.waitForSelector('#critBody .sessions-crit-verdict[data-cid="C1"]');
    assert.deepEqual(erreurs, []);
  });

  test('une MR sans session : la demande vient de la MR, se modifie, le relevé part, on valide', async () => {
    const mr52 = (await app.api('GET', '/api/mrs')).body.find((m) => m.iid === 52).id;
    await page.locator('#critClose').click();
    await page.locator(`#reportList .card[data-id="${mr52}"] .title`).click();
    await page.waitForSelector(`#reportDetail [data-id="${mr52}"], #aMore`);
    await page.locator('#aMore').click();
    assert.equal(await page.locator('#aCriteresCheck').count(), 0, 'rien à vérifier sans liste validée');
    await page.locator('#aCriteres').click();
    await page.waitForSelector('#critModal:not([hidden]) #critPanneau [data-crit-releve-go]');
    await page.waitForSelector('#critBody [data-crit-guide="releve"]');
    await page.waitForFunction(() => /DESCRIPTION-UI/.test((document.querySelector('#critDemande') || {}).value || ''));
    await page.locator('#critDemande').press('End');
    await page.locator('#critDemande').pressSequentially(' AJOUT-UI');
    await page.waitForFunction(() => /AJOUT-UI/.test((document.querySelector('#critPrompt') || {}).textContent || ''));
    assert.equal(app.db.prepare('SELECT COUNT(*) n FROM criteria_set WHERE mr_id = ?').get(mr52).n, 0, 'l’aperçu ne lance rien');
    await page.locator('#critBody [data-crit-releve-go]').click();
    await attendreServeur(async () => !!(await app.api('GET', `/api/mrs/${mr52}/criteria`)).body.brouillon, 'le relevé de la MR rend un brouillon', 60000);
    const brouillon = (await app.api('GET', `/api/mrs/${mr52}/criteria`)).body.brouillon;
    assert.match(brouillon.demand_text, /AJOUT-UI/);
    await page.waitForSelector('#critBody [data-crit-validate]:not([disabled])');
    await page.locator('#critBody [data-crit-validate]').click();
    await page.waitForSelector('#critBody #critModifier');
    assert.equal((await app.api('GET', `/api/mrs/${mr52}/criteria`)).body.validee.version, 1);
    assert.deepEqual(erreurs, []);
  });
});
