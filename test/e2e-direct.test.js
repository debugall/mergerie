'use strict';
/* LE DIRECT — DEUX POSTES, POUR DE VRAI, ET PERSONNE NE CLIQUE « SYNCHRONISER ».
 *
 * Les deux postes sont réglés sur une cadence de 600 s : pendant le test, le tour périodique ne bat jamais. Tout ce
 * qui passe d'un poste à l'autre passe donc par ce que ce fichier prouve (`src/data/datasync.js`, « Le direct ») :
 *   — un commit groupé part aussitôt (une session partagée arrive dans le dépôt sans tour demandé) ;
 *   — hors discussion, rien n'écoute (`vif: false`) ; un fil affiché ou écrit réveille la sonde ;
 *   — pendant une discussion, le message de Claire arrive ICI sans qu'on le demande, puis s'affiche sur la carte
 *     ouverte, sans rechargement. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  startApp, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR, attendreServeur,
} = require('./helpers/app');
const { lancerCollegue } = require('./helpers/synchro-collegue');
const { creerDepotNu, fichiersDuDepot, synchroniserJusqua } = require('./helpers/partage');

const { dispo } = navigateurDispo();

describe('Le direct · ce qu’on écrit part aussitôt, une discussion se suit sans cliquer', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let claire; let nu; let racine; let repoId; let nav; let page;
  let idDiscussion; let idChezClaire;
  const erreurs = [];
  const ok = (r) => { assert.equal(r.status, 200, r.text); return r.body; };
  const pouls = async (q = '') => ok(await app.api('GET', `/api/data-sync/pouls${q}`));
  const monFil = async () => (ok(await app.api('GET', `/api/tasks/${idDiscussion}/fil`)).messages || []).map((m) => m.body);

  before(async () => {
    app = await startApp();
    racine = fs.mkdtempSync(path.join(app.dataDir, 'direct-'));
    nu = creerDepotNu(racine);
    await app.configure({ data_sync_seconds: '600' });
    repoId = ok(await app.api('POST', '/api/repos', { project: 'dr/app', url: 'https://gitlab.test/dr/app' })).id;
    ok(await app.api('POST', '/api/data-sync/attach', { url: nu }));
    claire = await lancerCollegue({ nom: 'Claire', racine });
    await claire.rattacher(nu);
    const rc = ok(await claire.api('POST', '/api/repos', { project: 'dr/app', url: 'https://gitlab.test/dr/app' })).id;
    // Claire publie une session : c'est ce qui fait d'elle une collègue connue de ce poste (sans quoi, pas de discussion).
    ok(await claire.api('POST', '/api/tasks', { kind: 'code', prompt: 'Arrondis la TVA', label: 'TVA', shared: 1, targets: [{ repo_id: rc, branch: 'feature/tva' }] }));
    await synchroniserJusqua(app, async () => {
      await claire.synchroniser();
      return ((ok(await app.api('GET', '/api/equipe/collegues')).collegues) || []).includes('Claire');
    }, 'Claire est une collègue connue', 60000);
    /* On laisse retomber ce que la préparation a mis en route, et on repart d'un poste qui n'écoute pas. */
    await attendreServeur(async () => ok(await app.api('GET', '/api/data-sync')).enAvance === 0, 'rien n’attend d’être envoyé');
  });
  after(async () => {
    if (nav) await nav.close();
    if (claire) await claire.stop();
    if (app) await app.stop();
  });

  test('hors discussion, rien n’écoute le dépôt de près', async () => {
    assert.equal((await pouls()).vif, false);
    assert.equal(ok(await app.api('GET', '/api/status')).syncVif, false);
    assert.equal(ok(await app.api('GET', '/api/data-sync')).vif, false);
  });

  test('une session partagée part dans le dépôt sans tour demandé', async () => {
    const avant = new Set(fichiersDuDepot(nu));
    ok(await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'Journalise les accès', label: 'Journal', shared: 1, targets: [{ repo_id: repoId, branch: 'feature/journal' }],
    }));
    await attendreServeur(async () => fichiersDuDepot(nu).some((f) => !avant.has(f) && f.startsWith('sessions/')),
      'la session est dans le dépôt, sans « Synchroniser »', 30000);
    assert.equal((await pouls()).vif, false, 'une écriture ordinaire ne lance pas l’écoute');
  });

  test('un fil affiché réveille l’écoute ; le message de Claire arrive sans qu’on le demande', async () => {
    idDiscussion = ok(await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'Ajoute un plafond de remise', label: 'Plafond de remise', discussion: true,
      targets: [{ repo_id: repoId, branch: 'feature/plafond' }],
    })).id;
    // Claire reçoit la session (elle, on la synchronise à la main : c’est MON poste qu’on observe).
    await attendreServeur(async () => {
      await claire.synchroniser();
      const t = (ok(await claire.api('GET', '/api/tasks')) || []).find((x) => x.label === 'Plafond de remise');
      if (t) idChezClaire = t.id;
      return Boolean(t);
    }, 'Claire a reçu la session', 40000).catch(async (e) => {
      const chez = (ok(await claire.api('GET', '/api/tasks')) || []).map((x) => x.label);
      throw new Error(`${e.message} — dépôt : ${fichiersDuDepot(nu).filter((f) => f.startsWith('sessions/')).join(', ')} ; chez Claire : ${chez.join(', ')} ; moi : ${JSON.stringify((({ erreur, enAvance, enRetard, vif, dernierPush }) => ({ erreur, enAvance, enRetard, vif, dernierPush }))(ok(await app.api('GET', '/api/data-sync'))))} ; ma tâche : ${JSON.stringify((({ shared, discussion, uid }) => ({ shared, discussion, uid }))(ok(await app.api('GET', '/api/tasks')).find((x) => x.id === idDiscussion) || {}))} ; journal : ${require('node:child_process').execFileSync('git', ['log', '--oneline', '--name-only', '-5'], { cwd: path.join(app.dataDir, 'shared'), encoding: 'utf8' })}`);
    });

    assert.equal((await pouls('?fil=1')).vif, true, 'un fil est à l’écran : on écoute');
    ok(await claire.api('POST', `/api/tasks/${idChezClaire}/fil`, { kind: 'message', body: 'Plafonne plutôt à 30 %' }));
    await attendreServeur(async () => (await monFil()).includes('Plafonne plutôt à 30 %'),
      'le message de Claire est arrivé ici, sans « Synchroniser »', 40000);
    assert.equal(ok(await app.api('GET', '/api/status')).syncVif, true);
  });

  test('à l’écran : la réponse de Claire s’affiche sur la carte ouverte, sans rechargement', async () => {
    nav = await lancerNavigateur();
    page = await nav.newPage({ viewport: { width: 1400, height: 950 } });
    page.on('pageerror', (e) => erreurs.push(e.message));
    await page.goto(app.base);
    await page.click('nav button[data-tab="task"]');
    const fil = `#taskList .task-row[data-task="${idDiscussion}"] [data-fil-messages]`;
    await page.waitForFunction((sel) => { const el = document.querySelector(sel); return el && el.textContent.includes('Plafonne plutôt à 30 %'); }, fil);
    ok(await claire.api('POST', `/api/tasks/${idChezClaire}/fil`, { kind: 'message', body: 'Et un test sur le cas à 0 %' }));
    await page.waitForFunction((sel) => { const el = document.querySelector(sel); return el && el.textContent.includes('Et un test sur le cas à 0 %'); }, fil, { timeout: 40000 });
    assert.deepEqual(erreurs, []);
  });

  test('ma réponse part sans attendre : Claire la reçoit à sa prochaine lecture', async () => {
    ok(await app.api('POST', `/api/tasks/${idDiscussion}/fil`, { kind: 'message', body: 'D’accord pour 30 %' }));
    await attendreServeur(async () => {
      await claire.synchroniser();
      const m = (ok(await claire.api('GET', `/api/tasks/${idChezClaire}/fil`)).messages || []).map((x) => x.body);
      return m.includes('D’accord pour 30 %');
    }, 'Claire a ma réponse', 40000);
  });
});
