'use strict';
/* RÉPONDRE AUX QUESTIONS DU RELEVÉ, DEPUIS UNE MERGE REQUEST. Une fois la réponse partie, la fenêtre ne propose plus ni
 * de répondre ni de relancer tant que le relevé tourne : elle montre la réponse envoyée. Le relevé s'arrête sans rien
 * rendre : le formulaire revient, avec la réponse déjà saisie. Il aboutit : les critères à valider. L'agent est le faux
 * (`question`, puis `delai` — il ne rend jamais la main — puis `bien`) : l'état « en cours » dure le temps du test. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  startApp, makeRemoteRepo, attendreServeur, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR,
} = require('./helpers/app');
const { creerFauxAgent } = require('./helpers/faux-agent');

const { dispo } = navigateurDispo();

describe('Critères d’une merge request · répondre puis attendre', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let nav; let page; let faux; let mrId;
  const erreurs = [];
  const vue = async () => (await app.api('GET', `/api/mrs/${mrId}/criteria`)).body;
  const calme = () => attendreServeur(async () => {
    const { body } = await app.api('GET', '/api/status');
    return !body.running && !body.queued;
  }, 'la file est vide', 60000);

  before(async () => {
    app = await startApp();
    const repo = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'crit-rep-')));
    await app.configure();
    await app.api('POST', '/api/repos', { url: repo.url, project: 'grp/rep' });
    process.env.COPILOT_DRY_RUN = '0';
    faux = creerFauxAgent(fs.mkdtempSync(path.join(app.dataDir, 'faux-agent-')));
    assert.equal((await app.api('PUT', '/api/config', { agent_bin: faux.bin })).status, 200);
    app.state.mrs['grp/rep'] = [{
      iid: 81, title: 'Remise', state: 'opened', source_branch: repo.branch, target_branch: 'main', description: 'Une remise.',
      web_url: 'https://gitlab.test/grp/rep/-/merge_requests/81', sha: repo.branchSha, created_at: new Date().toISOString(), author: { name: 'Bea' },
    }];
    await app.api('POST', '/api/discover');
    await calme();
    mrId = (await app.api('GET', '/api/mrs')).body.find((m) => m.iid === 81).id;
    faux.jouer('criteres=question>delai>bien,*=bien');
    assert.equal((await app.api('POST', `/api/mrs/${mrId}/criteria/releve`, { demande: 'Une remise.' })).status, 200);
    await calme();
    assert.equal((await vue()).brouillon.questions.length, 1);
    nav = await lancerNavigateur();
    page = await nav.newPage({ viewport: { width: 1400, height: 950 } });
    page.on('pageerror', (e) => erreurs.push(e.message));
    await page.goto(app.base);
    await page.waitForFunction(() => typeof ouvrirCriteresMr === 'function');
    await page.evaluate((id) => { ouvrirCriteresMr(id); }, mrId);
  });
  after(async () => {
    process.env.COPILOT_DRY_RUN = '1';
    if (nav) await nav.close();
    if (app) await app.stop();
  });

  // Le guide dit l'étape et quoi faire, pour l'état affiché.
  const guide = (cle) => page.waitForSelector(`#critBody [data-crit-guide="${cle}"] li[aria-current="step"]`);

  test('la réponse partie : plus de bouton ni de champ, la réponse se relit, un second envoi est refusé', async () => {
    await guide('questions');
    await page.locator('#critBody .sessions-crit-reponse').fill('dès 100 €');
    await page.locator('#critBody [data-crit-answer]').click();
    await page.waitForSelector('#critBody .sessions-crit-occupe');
    await guide('releve-cours');
    assert.equal(await page.locator('#critBody [data-crit-answer], #critBody .sessions-crit-reponse').count(), 0);
    assert.equal(await page.locator('#critBody .sessions-crit-envoyee').textContent(), 'dès 100 €');
    const v = await vue();
    assert.equal(v.releve_en_cours, true);
    const double = await app.api('POST', `/api/mrs/${mrId}/criteria/${v.brouillon.id}/answer`, { reponses: [{ id: 'q1', answer: 'autre' }] });
    assert.equal(double.status, 409, double.text);
    assert.equal((await vue()).brouillon.questions[0].answer, 'dès 100 €', 'la réponse partie n’a pas bougé');
  });

  test('le relevé arrêté : le formulaire revient avec la réponse ; renvoyée, elle donne les critères', async () => {
    await attendreServeur(async () => faux.appels().filter((a) => a.genre === 'criteres').length === 2, 'le second relevé a démarré');
    const job = app.db.prepare("SELECT id FROM job WHERE kind = 'criteria' ORDER BY id DESC LIMIT 1").get().id;
    assert.equal((await app.api('POST', '/api/jobs/stop', { job_id: job })).status, 200);
    await page.waitForSelector('#critBody [data-crit-answer]');
    assert.equal(await page.locator('#critBody .sessions-crit-reponse').inputValue(), 'dès 100 €');
    await page.locator('#critBody [data-crit-answer]').click();
    await page.waitForSelector('#critBody [data-crit-validate]:not([disabled])');
    await guide('liste');
    assert.equal(await page.locator('#critBody .sessions-crit-legende dt').count(), 3, 'les trois modes de preuve sont expliqués');
    assert.equal(await page.locator('#critBody .sessions-crit-occupe, #critBody [data-crit-answer]').count(), 0);
    assert.match(faux.appels().filter((a) => a.genre === 'criteres').pop().prompt, /dès 100 €/);
    assert.deepEqual(erreurs, []);
  });
});
