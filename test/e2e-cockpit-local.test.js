'use strict';
/* LA SUPERVISION SUIT AUSSI LE HORS DÉPÔT. Elle ne lisait que les sessions sur dépôt : une session sur des
 * dossiers locaux qui attendait son plan, ou dont un dossier avait échoué, n'y apparaissait nulle part — ni
 * dans « À toi », ni dans la pastille du menu. On prouve qu'elle y est rangée par les mêmes règles, dossier
 * par dossier (un dossier en échec se dit même quand un autre attend son plan), qu'une session enregistrée
 * sans être lancée est « prête à lancer », que la pastille la compte, et qu'à l'écran sa ligne porte sa frise
 * et ouvre sa carte dans « Codage sur dépôt local ».
 */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  startApp, waitForJobs, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR,
} = require('./helpers/app');
const { ongletSessions } = require('./helpers/devia');

const { dispo } = navigateurDispo();

describe('Supervision : les sessions hors dépôt', () => {
  let app; let a; let b; let planId; let pretId;
  const cockpit = async () => (await app.api('GET', '/api/cockpit')).body;
  const locales = (lignes) => lignes.filter((l) => l.kind === 'local');
  const dirs = async (id) => (await app.api('GET', `/api/local-tasks/${id}`)).body.task.dirs;

  before(async () => {
    app = await startApp();
    await app.configure();
    const racine = fs.mkdtempSync(path.join(app.dataDir, 'sup-'));
    [a, b] = ['front', 'back'].map((n) => { const d = path.join(racine, n); fs.mkdirSync(d); return d; });
    await app.api('POST', '/api/local-roots', { path: racine });
  });
  after(async () => { if (app) await app.stop(); });

  test('un plan qui attend est « à toi » ; un dossier en échec se dit à côté, et la pastille compte la session', async () => {
    planId = (await app.api('POST', '/api/local-tasks', { prompt: 'Migration PHP', label: 'Migration', dirs: [a, b], plan_first: true })).body.id;
    await app.api('POST', `/api/local-tasks/${planId}/run`);
    await waitForJobs(app.api);
    let d = await cockpit();
    let l = locales(d.a_toi).find((x) => x.local_id === planId);
    assert.ok(l, 'la session hors dépôt est dans « À toi »');
    assert.equal(l.quoi, 'plan');
    assert.deepEqual(l.projets.map((p) => p.project), ['front', 'back']);
    assert.deepEqual(l.workflow.etapes.filter((e) => e.cle === 'plan').map((e) => e.etat), ['a_toi', 'a_toi'], 'sa frise par dossier');
    assert.equal((await app.api('GET', '/api/status')).body.tasksAToi, d.a_toi.length, 'la pastille la compte');

    // Le dossier « back » disparaît, puis on approuve son plan : il échoue, « front » attend toujours.
    fs.rmSync(b, { recursive: true });
    const [, db] = await dirs(planId);
    await app.api('POST', `/api/local-tasks/${planId}/approve-plan`, { dirs: [db.id] });
    await waitForJobs(app.api);
    d = await cockpit();
    l = locales(d.a_toi).find((x) => x.local_id === planId);
    assert.equal(l.quoi, 'plan', 'le plan de « front » attend encore');
    assert.deepEqual(l.erreurs.map((x) => x.dossier), ['back'], 'et le dossier en échec est nommé');
    assert.match(l.erreurs[0].detail, /introuvable/);
    assert.equal((await app.api('GET', '/api/status')).body.tasksAToi, d.a_toi.length);
  });

  test('enregistrée sans être lancée : « prête à lancer » ; lancée et finie : « terminé »', async () => {
    pretId = (await app.api('POST', '/api/local-tasks', { prompt: 'Range le front', dirs: [a] })).body.id;
    assert.ok(locales((await cockpit()).pret).some((x) => x.local_id === pretId));
    await app.api('POST', `/api/local-tasks/${pretId}/run`);
    await waitForJobs(app.api);
    const d = await cockpit();
    assert.ok(locales(d.termine).some((x) => x.local_id === pretId), 'finie depuis moins de 24 h');
    assert.ok(!locales(d.pret).some((x) => x.local_id === pretId));
  });

  describe('à l’écran', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
    let nav; let page; const erreurs = [];
    before(async () => {
      nav = await lancerNavigateur();
      page = await nav.newPage({ viewport: { width: 1400, height: 950 } });
      page.on('pageerror', (e) => erreurs.push(e.message));
      await page.goto(app.base);
      await page.locator('nav button[data-tab="task"]').click();
      await page.locator('#tab-task .subnav [data-vue="cockpit"]').click();
    });
    after(async () => { if (nav) await nav.close(); });

    test('la ligne hors dépôt : son étiquette, le dossier en échec, sa frise ; elle ouvre sa carte', async () => {
      const ligne = page.locator(`#cockpitBox [data-cockpit-sec="a_toi"] [data-cockpit-local="${planId}"]`);
      await ligne.waitFor();
      assert.match(await ligne.locator('.cockpit-titre').textContent(), /dépôt local[\s\S]*Migration/);
      assert.match(await ligne.textContent(), /Un plan attend ton approbation/);
      assert.match(await ligne.textContent(), /back en erreur : .*introuvable/);
      assert.equal(await ligne.locator(`.frise[data-frise="local-${planId}"]`).count(), 1, 'sa frise, dossier par dossier');
      assert.equal(await page.locator(`#cockpitBox [data-cockpit-sec="termine"] [data-cockpit-local="${pretId}"]`).count(), 1);
      // Une session dont le seul dossier a échoué : l'erreur dite une fois, par son dossier.
      const seul = (await app.api('POST', '/api/local-tasks', { prompt: 'Dans le vide', dirs: [a] })).body.id;
      fs.rmSync(a, { recursive: true });
      await app.api('POST', `/api/local-tasks/${seul}/run`);
      await waitForJobs(app.api);
      const enErreur = page.locator(`#cockpitBox [data-cockpit-sec="a_toi"] [data-cockpit-local="${seul}"]`);
      await enErreur.waitFor();
      assert.deepEqual(await enErreur.locator('.cockpit-pourquoi').allTextContents(), ['front en erreur : Dossier introuvable']);
      await ligne.locator('[data-cockpit-open]').click();
      await page.locator(`#taskList [data-local="${planId}"]`).waitFor();
      assert.equal(await page.locator('#tab-task .subnav [data-kind="code"].active').count(), 1, 'dans « Codage sur dépôt local »');
      assert.deepEqual(erreurs, []);
    });
  });

  /* « DEPUIS » AVANCE. Une carte de Codage sur dépôt local ne se redessine que quand son état change : la
     pastille « en cours · depuis 1 min » restait figée pendant que l'étape tournait. Un plan qui attend porte
     aussi sa durée (il n'en avait pas). Horloge du navigateur
     avancée de deux heures, sans aucun changement côté serveur : le texte suit. */
  describe('la durée sur la carte', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
    let nav; let page;
    before(async () => {
      nav = await lancerNavigateur();
      page = await nav.newPage({ viewport: { width: 1400, height: 950 } });
      await page.clock.install();
      await page.goto(app.base);
      await page.locator('nav button[data-tab="task"]').click();
      await ongletSessions(page, 'local');
    });
    after(async () => { if (nav) await nav.close(); });

    test('« depuis » se recalcule sans redessin de la carte', async () => {
      const depuis = page.locator(`#taskList [data-local="${planId}"] .frise-statut [data-frise-depuis]`).first();
      await depuis.waitFor({ state: 'attached' });   // la ligne du dossier peut être repliée : le texte suit quand même
      const avant = await depuis.textContent();
      assert.doesNotMatch(avant, /2 h/);
      await page.clock.fastForward('02:00:00');
      await page.waitForFunction((id) => /2 h/.test((document.querySelector(`#taskList [data-local="${id}"] .frise-statut [data-frise-depuis]`) || {}).textContent || ''), planId);
    });
  });
});
