'use strict';
/* UN ÉCRAN QUI SE RELIT NE SE REFAIT PAS.
 *
 * La liste des sessions se relit toutes les secondes et demie pendant un job, et à chaque retour sur l'onglet.
 * Elle était réécrite d'un bloc : chaque carte détruite puis recréée. `morph` (public/js/core/rendu.js) ne refait
 * que les cartes dont le rendu a changé. On le prouve sur le DOM réel : un témoin posé sur le NŒUD d'une carte
 * survit à une relecture qui ne la concerne pas, disparaît sur celle qui la concerne, et un geste câblé au rendu
 * n'est ni perdu ni doublé. Puis `patienter` : revenir sur un onglet déjà peint ne le vide pas le temps de la
 * relecture — le squelette reste pour le premier affichage. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { startApp, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR } = require('./helpers/app');

const { dispo } = navigateurDispo();
const LONG = Array.from({ length: 40 }, (_, i) => `Ligne ${i + 1} de la consigne, assez longue pour dépasser la hauteur repliée.`).join('\n');

describe('Fluidité · une relecture ne refait que ce qui a changé', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let nav; let page; let repoId;
  const ids = {};
  const erreurs = [];
  const creer = async (label, prompt = label) => (await app.api('POST', '/api/tasks', {
    kind: 'code', prompt, label, targets: [{ repo_id: repoId, branch: `feature/${label.toLowerCase()}` }],
  })).body.id;
  const carte = (id) => `#taskList .task-row[data-task="${id}"]`;
  const temoin = (id) => page.evaluate((sel) => { const c = document.querySelector(sel); return c ? c.dataset.temoin || null : 'absente'; }, carte(id));
  const relire = async (id, texte) => {
    await page.evaluate(() => loadTasks());   // eslint-disable-line no-undef
    await page.waitForFunction(([sel, t]) => { const c = document.querySelector(sel); return c && c.textContent.includes(t); }, [carte(id), texte]);
  };

  before(async () => {
    app = await startApp();
    await app.configure();
    repoId = (await app.api('POST', '/api/repos', { project: 'fl/app', url: 'https://gitlab.test/fl/app' })).body.id;
    ids.a = await creer('Alpha', LONG);
    ids.b = await creer('Beta');
    ids.c = await creer('Gamma');
    nav = await lancerNavigateur();
    page = await nav.newPage({ viewport: { width: 1400, height: 950 } });
    page.on('pageerror', (e) => erreurs.push(e.message));
    await page.goto(app.base);
    await page.click('nav button[data-tab="task"]');
    await page.waitForSelector(carte(ids.c));
  });
  after(async () => { if (nav) await nav.close(); if (app) await app.stop(); });

  test('une carte inchangée garde son nœud ; la carte modifiée est refaite, elle seule', async () => {
    await page.evaluate(() => document.querySelectorAll('#taskList .task-row').forEach((c) => { c.dataset.temoin = 'avant'; }));
    const r = await app.api('PUT', `/api/tasks/${ids.b}`, { label: 'Beta renommée' });
    assert.equal(r.status, 200, r.text);
    await relire(ids.b, 'Beta renommée');
    assert.equal(await temoin(ids.a), 'avant', 'Alpha n’a pas changé : son nœud est resté');
    assert.equal(await temoin(ids.c), 'avant', 'Gamma n’a pas changé : son nœud est resté');
    assert.equal(await temoin(ids.b), null, 'Beta a changé : sa carte est neuve');
    assert.equal(await page.locator('#taskList .task-row').count(), 3);
    assert.equal(await page.locator('#taskList [data-morph-garde]').count(), 0, 'la marque « gardée » ne survit pas au rendu');
  });

  test('un geste câblé au rendu agit une fois, sur une carte gardée comme sur une carte refaite', async () => {
    const plus = `${carte(ids.a)} .prompt-more`;
    const replie = () => page.evaluate((sel) => document.querySelector(`${sel} .task-prompt`).classList.contains('clamped'), carte(ids.a));
    await page.waitForSelector(`${plus}:not([hidden])`);
    assert.equal(await replie(), true);
    await page.click(plus);
    assert.equal(await replie(), false, 'un clic déplie (deux écouteurs le replieraient aussitôt)');
    // Deux relectures : Alpha est gardée, elle reste dépliée — et son bouton n’a toujours qu’un écouteur.
    await relire(ids.b, 'Beta renommée');
    await relire(ids.b, 'Beta renommée');
    assert.equal(await temoin(ids.a), 'avant');
    assert.equal(await replie(), false, 'une relecture ne replie pas ce qu’on lisait');
    await page.click(plus);
    assert.equal(await replie(), true, 'après deux relectures, un clic replie : un seul écouteur');
    // Alpha change : carte neuve, câblée à son tour.
    await app.api('PUT', `/api/tasks/${ids.a}`, { label: 'Alpha renommée' });
    await relire(ids.a, 'Alpha renommée');
    assert.equal(await temoin(ids.a), null);
    await page.waitForSelector(`${plus}:not([hidden])`);
    await page.click(plus);
    assert.equal(await replie(), false, 'la carte refaite a ses écouteurs');
  });

  test('une session masquée disparaît, une session créée arrive, les autres ne bougent pas', async () => {
    await page.evaluate(() => document.querySelectorAll('#taskList .task-row').forEach((c) => { c.dataset.temoin = 'avant'; }));
    ids.d = await creer('Delta');
    await app.api('DELETE', `/api/tasks/${ids.b}`);
    await page.evaluate(() => loadTasks());   // eslint-disable-line no-undef
    await page.waitForSelector(carte(ids.d));
    await page.waitForSelector(carte(ids.b), { state: 'detached' });
    assert.equal(await temoin(ids.a), 'avant');
    assert.equal(await temoin(ids.c), 'avant');
    assert.equal(await temoin(ids.d), null);
    const ordre = await page.evaluate(() => [...document.querySelectorAll('#taskList .task-row')].map((c) => Number(c.dataset.task)));
    const serveur = (await app.api('GET', '/api/tasks')).body.map((t) => t.id);
    assert.deepEqual([...ordre].sort(), [...serveur].sort(), 'les cartes à l’écran sont celles du serveur');
  });

  test('morph : ordre, retrait, case recalée, texte tapé et <details> ouvert conservés', async () => {
    const r = await page.evaluate(() => {
      /* global morph */
      const el = document.createElement('div');
      document.body.appendChild(el);
      const c = (id, txt, plus = '') => `<div class="card" data-id="${id}">${txt}${plus}</div>`;
      const champs = '<input type="checkbox" class="k"><input type="text" class="t"><details><summary>s</summary>d</details>';
      morph(el, c(1, 'un', champs) + c(2, 'deux', '<details><summary>s</summary>d</details>') + c(3, 'trois'));
      const n1 = el.children[0]; const n3 = el.children[2];
      n1.querySelector('.k').checked = true;            // cochée à la main : le rendu voulu dit « décochée »
      n1.querySelector('.t').value = 'en cours de frappe';
      n1.querySelector('details').open = true;
      el.children[1].querySelector('details').open = true;
      // 3 passe devant, 2 change de texte, 1 reste telle quelle.
      const frais = morph(el, c(3, 'trois') + c(1, 'un', champs) + c(2, 'DEUX', '<details><summary>s</summary>d</details>'));
      const marques = el.querySelectorAll('[data-morph-garde]').length;
      const out = {
        ordre: [...el.children].map((x) => x.dataset.id).join(','),
        n1Garde: el.children[1] === n1, n3Garde: el.children[0] === n3,
        frais: frais.map((x) => x.dataset.id).join(','), marques,
        caseRecalee: n1.querySelector('.k').checked === false,
        texte: n1.querySelector('.t').value,
        detailsGarde: n1.querySelector('details').open,
        detailsReporte: el.children[2].querySelector('details').open,
        stable: el.morphStable,
      };
      morph(el, c(3, 'trois'));
      out.apresRetrait = [...el.children].map((x) => x.dataset.id).join(',');
      el.remove();
      return out;
    });
    assert.deepEqual(r, {
      ordre: '3,1,2', n1Garde: true, n3Garde: true, frais: '2', marques: 2, caseRecalee: true,
      texte: 'en cours de frappe', detailsGarde: true, detailsReporte: true, stable: true, apresRetrait: '3',
    });
  });

  test('revenir sur un onglet déjà peint ne le vide pas pendant la relecture', async () => {
    await page.click('nav button[data-tab="dashboard"]');
    await page.waitForSelector('#dashboard #dashKpi');
    await page.click('nav button[data-tab="task"]');
    let lacher; const porte = new Promise((ok) => { lacher = ok; });
    let vues = 0;
    await page.route('**/api/stats?*', async (route) => { vues += 1; await porte; await route.continue(); });
    await page.click('nav button[data-tab="dashboard"]');
    await page.waitForFunction(() => document.querySelector('#dashboard').classList.contains('en-relecture'));
    assert.ok(vues >= 1, 'la relecture est bien partie');
    assert.equal(await page.locator('#dashboard #dashKpi').count(), 1, 'les chiffres d’avant restent à l’écran');
    assert.equal(await page.locator('#dashboard > .sk-wrap').count(), 0, 'pas de squelette sur un écran déjà peint');
    lacher();
    await page.waitForFunction(() => !document.querySelector('#dashboard').classList.contains('en-relecture'));
    await page.waitForSelector('#dashboard #dashKpi');
    await page.unroute('**/api/stats?*');
    // Un autre contexte (une autre période) : là, le squelette revient — pas de chiffres d’une autre période.
    let lacher2; const porte2 = new Promise((ok) => { lacher2 = ok; });
    await page.route('**/api/stats?*', async (route) => { await porte2; await route.continue(); });
    await page.locator('#dashboard [data-stats-jours]:not(.active)').first().click();
    await page.waitForSelector('#dashboard > .sk-wrap');
    assert.equal(await page.locator('#dashboard #dashKpi').count(), 0);
    lacher2();
    await page.waitForSelector('#dashboard #dashKpi');
    await page.unroute('**/api/stats?*');
  });

  /* L'ÉCRAN D'AVANT RESTE CLIQUABLE PENDANT LA RELECTURE. Un sous-onglet choisi à ce moment-là doit gagner : la
     réponse en retard, celle de la section d'avant, ne vient ni peindre son panneau ni laisser l'écran estompé. */
  test('un sous-onglet choisi pendant la relecture gagne, et l’écran ne reste pas estompé', async () => {
    await page.click('nav button[data-tab="task"]');
    const portes = [];
    await page.route('**/api/stats?*', async (route) => {
      await new Promise((ok) => { portes.push({ url: route.request().url(), ok }); });
      await route.continue();
    });
    await page.click('nav button[data-tab="dashboard"]');
    await page.waitForFunction(() => document.querySelector('#dashboard').classList.contains('en-relecture'));
    await page.locator('#dashboard [data-stats-sub="flux"]').click();
    await page.waitForSelector('#dashPanel > .sk-wrap');
    assert.equal(await page.evaluate(() => document.querySelector('#dashboard').classList.contains('en-relecture')), false, 'plus d’estompe : le panneau dit déjà qu’il charge');
    const attendre = async (n) => { while (portes.length < n) await new Promise((r) => setImmediate(r)); };
    await attendre(2);
    // La réponse de la relecture d'abord — en retard sur le choix : elle est ignorée, le panneau attend toujours la sienne.
    const reponse1 = page.waitForResponse((r) => r.url() === portes[0].url);
    portes[0].ok();
    await reponse1;
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    assert.equal(await page.locator('#dashPanel > .sk-wrap').count(), 1, 'la réponse de l’autre section n’a rien peint');
    assert.equal(await page.locator('#dashboard #dashKpi').count(), 0);
    portes[1].ok();
    await page.waitForSelector('#dashPanel .vbars');
    assert.equal(await page.locator('#dashboard [data-stats-sub].active').getAttribute('data-stats-sub'), 'flux');
    await page.unroute('**/api/stats?*');
    await page.locator('#dashboard [data-stats-sub="apercu"]').click();
    await page.waitForSelector('#dashboard #dashKpi');
  });

  test('aucune erreur de script pendant le parcours', () => { assert.deepEqual(erreurs, []); });
});
