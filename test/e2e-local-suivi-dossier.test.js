'use strict';
/* SUIVI D'UN SEUL DOSSIER, hors dépôt — comme « Demander une correction » sur un projet de codage.
   Sur une session à plusieurs dossiers, la remarque vaut presque toujours pour un seul : la passer à
   tous coûtait une passe d'agent par dossier et faisait repasser l'agent sur du travail qu'on ne
   voulait plus voir toucher. On le prouve par l'API, par la ligne du dossier sur la carte, et par la
   vue « Retour de l'IA » ouverte sur un dossier. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  startApp, waitForJobs, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR,
} = require('./helpers/app');
const { ongletSessions } = require('./helpers/devia');

const { dispo } = navigateurDispo();

describe('Hors dépôt — suivi d’un seul dossier', () => {
  let app; let navigateur; let page;
  const mkdir = () => fs.mkdtempSync(path.join(app.dataDir, 'lsuivi-'));
  const passes = (taskId, dirId) => app.db
    .prepare("SELECT kind, prompt FROM agent_pass WHERE scope = 'local' AND task_id = ? AND unit_id = ? ORDER BY n").all(taskId, dirId);
  // Une session à deux dossiers, déjà traités tous les deux.
  async function sessionDeux(prompt) {
    const { body: lt } = await app.api('POST', '/api/local-tasks', { prompt, dirs: [mkdir(), mkdir()] });
    await app.api('POST', `/api/local-tasks/${lt.id}/run`);
    await waitForJobs(app.api);
    const dirs = (await app.api('GET', `/api/local-tasks/${lt.id}`)).body.task.dirs;
    assert.ok(dirs.every((d) => d.status === 'done'), 'les deux dossiers ont tourné');
    return { lt, dirs };
  }

  const dossiers = async (id) => (await app.api('GET', `/api/local-tasks/${id}`)).body.task.dirs;
  /* Un suivi qui ÉCHOUE dans le second dossier, comme un push refusé après la passe : le dossier a
     disparu le temps du suivi, puis revient. */
  async function suiviEchoue(lt, d, instruction) {
    const ailleurs = `${d.path}-parti`;
    fs.renameSync(d.path, ailleurs);
    await app.api('POST', `/api/local-tasks/${lt.id}/followup`, { instruction, dirs: [d.id] });
    await waitForJobs(app.api);
    fs.renameSync(ailleurs, d.path);
  }

  before(async () => { app = await startApp(); await app.configure(); });
  after(async () => {
    if (navigateur) await navigateur.close();
    await app.stop();
  });

  test('par l’API : `dirs` restreint le suivi, sans lui tous les dossiers repassent', async () => {
    const { lt, dirs } = await sessionDeux('Range les imports');
    const r = await app.api('POST', `/api/local-tasks/${lt.id}/followup`, { instruction: 'Trie aussi les exports', dirs: [dirs[1].id] });
    assert.equal(r.status, 200);
    await waitForJobs(app.api);
    assert.deepEqual(passes(lt.id, dirs[0].id).map((p) => p.kind), ['run'], 'le premier dossier n’a pas retravaillé');
    assert.deepEqual(passes(lt.id, dirs[1].id).map((p) => p.kind), ['run', 'followup']);
    assert.match(passes(lt.id, dirs[1].id)[1].prompt, /Trie aussi les exports/);

    const inconnu = await app.api('POST', `/api/local-tasks/${lt.id}/followup`, { instruction: 'x', dirs: [999999] });
    assert.equal(inconnu.status, 400, 'un dossier inconnu est refusé, pas un suivi lancé partout');

    await app.api('POST', `/api/local-tasks/${lt.id}/followup`, { instruction: 'Partout' });
    await waitForJobs(app.api);
    assert.equal(passes(lt.id, dirs[0].id).length, 2, 'sans `dirs`, le suivi vaut toujours pour tous');
    assert.equal(passes(lt.id, dirs[1].id).length, 3);
  });

  /* UN SUIVI QUI A ÉCHOUÉ SE REJOUE. Le brouillon de la session est vidé au lancement : sans la consigne
     gardée sur le dossier, un push refusé après la passe faisait perdre le texte, et le dossier en erreur
     n'offrait plus de suivi du tout. */
  test('un suivi en échec garde sa consigne sur le dossier, et se rejoue dans ce dossier seul', async () => {
    const { lt, dirs } = await sessionDeux('Range les imports');
    await suiviEchoue(lt, dirs[1], 'Trie aussi les exports');
    await app.api('PUT', `/api/local-tasks/${lt.id}/followup-draft`, { instruction: 'Brouillon de la session' });
    let d = await dossiers(lt.id);
    assert.equal(d[1].status, 'error');
    assert.equal(d[1].followup_failed, 'Trie aussi les exports');
    assert.equal(d[0].followup_failed, null, 'l’autre dossier n’a rien à rejouer');

    const rien = await app.api('POST', `/api/local-tasks/${lt.id}/dirs/${dirs[0].id}/followup/replay`);
    assert.equal(rien.status, 400, 'un dossier sans suivi en échec n’a rien à rejouer');

    const r = await app.api('POST', `/api/local-tasks/${lt.id}/dirs/${dirs[1].id}/followup/replay`);
    assert.equal(r.status, 200);
    await waitForJobs(app.api);
    d = await dossiers(lt.id);
    assert.equal(d[1].status, 'done');
    assert.equal(d[1].followup_failed, null, 'rejoué avec succès : plus rien à rejouer');
    assert.deepEqual(passes(lt.id, dirs[1].id).map((p) => p.kind), ['run', 'followup']);
    assert.match(passes(lt.id, dirs[1].id)[1].prompt, /Trie aussi les exports/);
    assert.deepEqual(passes(lt.id, dirs[0].id).map((p) => p.kind), ['run'], 'l’autre dossier n’a pas bougé');
    const brouillon = (await app.api('GET', `/api/local-tasks/${lt.id}`)).body.task.followup_draft;
    assert.equal(brouillon, 'Brouillon de la session', 'rejouer ne touche pas au brouillon de la session');

    // Relancé par « Lancer » et en échec à nouveau : ce n'était pas un suivi, il n'y a rien à rejouer.
    fs.renameSync(dirs[1].path, `${dirs[1].path}-parti`);
    await app.api('POST', `/api/local-tasks/${lt.id}/run`, { dirs: [dirs[1].id] });
    await waitForJobs(app.api);
    fs.renameSync(`${dirs[1].path}-parti`, dirs[1].path);
    d = await dossiers(lt.id);
    assert.equal(d[1].status, 'error');
    assert.equal(d[1].followup_failed, null);
  });

  /* LES SUIVIS ENREGISTRÉS PAR DOSSIER : écrits pendant qu'un autre dossier travaille, ils attendent sur leur ligne
     et partent un job chacun — d'eux-mêmes à la fin du travail en cours si leur case est cochée. Un suivi ciblé
     envoyé avec son texte ne consomme plus le brouillon de la session. */
  test('un suivi enregistré sur un dossier part à la fin du travail en cours, ou à la main ; celui de la session reste', async () => {
    const { lt, dirs } = await sessionDeux('Range les imports');
    const brouillon = (id) => app.db.prepare('SELECT followup_draft d, followup_auto a FROM local_task_dir WHERE id = ?').get(id);
    let r = await app.api('PUT', `/api/local-tasks/${lt.id}/dirs/${dirs[1].id}/followup-draft`, { instruction: 'Trie aussi les exports', auto: true });
    assert.equal(r.status, 200);
    assert.deepEqual(brouillon(dirs[1].id), { d: 'Trie aussi les exports', a: 1 });
    await app.api('PUT', `/api/local-tasks/${lt.id}/followup-draft`, { instruction: 'Brouillon de la session' });

    await app.api('POST', `/api/local-tasks/${lt.id}/followup`, { instruction: 'Ajoute un en-tête', dirs: [dirs[0].id] });
    await waitForJobs(app.api);
    for (let i = 0; i < 100 && passes(lt.id, dirs[1].id).length < 2; i += 1) {
      await new Promise((res) => { setTimeout(res, 100); });
      await waitForJobs(app.api);
    }
    assert.deepEqual(passes(lt.id, dirs[1].id).map((p) => p.kind), ['run', 'followup'], 'le suivi armé est parti à la fin');
    assert.match(passes(lt.id, dirs[1].id)[1].prompt, /Trie aussi les exports/);
    assert.deepEqual(brouillon(dirs[1].id), { d: null, a: 0 }, 'parti une fois, pas en boucle');
    assert.equal(passes(lt.id, dirs[0].id).length, 2);
    assert.equal((await app.api('GET', `/api/local-tasks/${lt.id}`)).body.task.followup_draft, 'Brouillon de la session',
      'un suivi ciblé avec son texte laisse le brouillon de la session');

    // Sans case : il attend qu'on l'envoie.
    await app.api('PUT', `/api/local-tasks/${lt.id}/dirs/${dirs[0].id}/followup-draft`, { instruction: 'Et les commentaires' });
    await app.api('POST', `/api/local-tasks/${lt.id}/followup`, { instruction: 'Encore', dirs: [dirs[1].id] });
    await waitForJobs(app.api);
    assert.equal(passes(lt.id, dirs[0].id).length, 2, 'sans case, rien ne part tout seul');
    r = await app.api('POST', `/api/local-tasks/${lt.id}/followup-drafts/send`, {});
    assert.equal(r.status, 200);
    assert.equal(r.body.jobs.length, 1);
    await waitForJobs(app.api);
    assert.match(passes(lt.id, dirs[0].id)[2].prompt, /Et les commentaires/);
    assert.equal(brouillon(dirs[0].id).d, null);
    r = await app.api('POST', `/api/local-tasks/${lt.id}/followup-drafts/send`, {});
    assert.equal(r.status, 400, 'plus rien à envoyer');
  });

  /* « VOIR LE DIFF » D'UN DOSSIER : toute la session, pas la dernière itération — les deux passes
     écrivent ici chacune une ligne `## …` dans le même fichier, le diff doit porter les deux. */
  test('« Voir le diff » d’un dossier : tout ce que la session y a changé, de la première passe à la dernière', async () => {
    const { lt, dirs } = await sessionDeux('Range les imports');
    fs.writeFileSync(path.join(dirs[0].path, 'intact.js'), 'x\n');
    await app.api('POST', `/api/local-tasks/${lt.id}/followup`, { instruction: 'Encore', dirs: [dirs[0].id] });
    await waitForJobs(app.api);
    const d0 = (await app.api('GET', `/api/local-tasks/${lt.id}`)).body.task.dirs[0];
    assert.equal(d0.has_diff, 1);

    const dv = (await app.api('GET', `/api/local-tasks/${lt.id}/dirs/${d0.id}/diffview`)).body;
    assert.equal(dv.project, d0.path);
    const ajouts = dv.diff.split('\n').filter((l) => l.startsWith('+## '));
    assert.equal(ajouts.length, 2, 'les deux passes, pas seulement la dernière');
    assert.ok(dv.files.some((f) => f.path === 'PROJ_LOCAL_DRYRUN.md' && f.changed));
    const f = await app.api('GET', `/api/local-tasks/${lt.id}/dirs/${d0.id}/filediff?path=PROJ_LOCAL_DRYRUN.md`);
    assert.equal(f.status, 200);

    // Jamais lancé : rien à montrer, et la route le dit au lieu d'ouvrir une vue vide.
    const { body: neuf } = await app.api('POST', '/api/local-tasks', { prompt: 'plus tard', dirs: [mkdir()] });
    assert.equal(neuf.dirs[0].has_diff, 0);
    const r = await app.api('GET', `/api/local-tasks/${neuf.id}/dirs/${neuf.dirs[0].id}/diffview`);
    assert.equal(r.status, 400);
  });

  describe('à l’écran', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
    const erreurs = [];
    async function ouvrirListe() {
      await page.goto(app.base);
      await page.locator('nav button[data-tab="task"]').click();
      await ongletSessions(page, 'local');
      await page.waitForSelector('#taskList .card');
    }
    async function deplier(carte) {
      if (await carte.locator('.targets').isHidden()) await carte.locator('[data-tfold]').click();
      await carte.locator('.targets').waitFor();
    }
    before(async () => {
      navigateur = await lancerNavigateur();
      page = await navigateur.newPage({ viewport: { width: 1400, height: 900 } });
      page.on('pageerror', (e) => erreurs.push(e.message));
    });

    test('« Demander une correction » sur la ligne d’un dossier ne relance que lui', async () => {
      const { lt, dirs } = await sessionDeux('Ajoute un en-tête');
      await ouvrirListe();
      const carte = page.locator(`#taskList .card[data-local="${lt.id}"]`);
      await deplier(carte);
      assert.equal(await carte.locator('[data-ldfollow]').count(), 2, 'un bouton par dossier traité');

      await carte.locator(`[data-ldfollow="${dirs[0].id}"]`).click();
      const form = carte.locator(`.followup[data-lfollowform="d${dirs[0].id}"]`);
      await form.waitFor();
      await form.locator('.followup-text').fill('Mets l’année dans l’en-tête');
      await form.locator(`[data-lfollowdir="${dirs[0].id}"]`).click();

      // Le job peut ne pas encore exister au clic : on attend que le serveur tienne la passe.
      for (let i = 0; i < 300 && passes(lt.id, dirs[0].id).length < 2; i += 1) {
        await new Promise((r) => { setTimeout(r, 100); });
      }
      await waitForJobs(app.api);
      assert.deepEqual(passes(lt.id, dirs[0].id).map((p) => p.kind), ['run', 'followup']);
      assert.match(passes(lt.id, dirs[0].id)[1].prompt, /l’année/);
      assert.deepEqual(passes(lt.id, dirs[1].id).map((p) => p.kind), ['run'], 'l’autre dossier n’a pas bougé');
    });

    test('la carte montre la frise, dossier par dossier ; un dossier en échec se recode d’un clic sur « Continuer », lui seul', async () => {
      const { lt, dirs } = await sessionDeux('Ajoute un sommaire');
      // Comme un agent qui a échoué sur le second dossier.
      app.db.prepare("UPDATE local_task_dir SET status = 'error', last_error = 'agent en échec' WHERE id = ?").run(dirs[1].id);
      app.db.prepare("UPDATE local_task SET status = 'error' WHERE id = ?").run(lt.id);
      await ouvrirListe();
      const carte = page.locator(`#taskList .card[data-local="${lt.id}"]`);
      // Repliée, la carte propose déjà « Continuer » ; les frises sont sur les lignes.
      await carte.locator('.frise-ou [data-frise-continuer]').waitFor();
      // Repliée : un aperçu, une ligne par dossier, la phase où il en est ; il s'efface quand les lignes se déplient.
      assert.equal(await carte.locator('.frise-apercu-l').count(), 2);
      assert.match(await carte.locator('.frise-apercu-l').nth(1).textContent(), /Codage[\s\S]*en échec/);
      await deplier(carte);
      await carte.locator('.frise-apercu').waitFor({ state: 'hidden' });
      assert.equal(await carte.locator('.targets .frise-cible .frise-phases').first().evaluate((e) => getComputedStyle(e).flexDirection), 'row', 'sur la ligne d’un dossier, le rail est horizontal');
      const phase = carte.locator('.frise-phase.is-courante');
      await phase.waitFor();
      assert.match(await phase.getAttribute('class'), /is-echec/);
      assert.match(await phase.textContent(), /agent en échec|Codage/);
      // Une frise par dossier, sur sa ligne (« Replier les projets ») : l'étape en échec est dans celle du second.
      assert.equal(await carte.locator('.targets .frise-cible').count(), 2, 'une frise par dossier');
      assert.equal(await carte.locator('.targets .frise-cible').nth(1).locator('.frise-etape.is-courante').count(), 1);
      assert.equal(await carte.locator('.frise-etape').count(), 2, 'un codage par dossier');
      await carte.locator(`[data-frise-continuer="${lt.id}"][data-kind="local"][data-action="code"]`).click();
      for (let i = 0; i < 300 && passes(lt.id, dirs[1].id).length < 2; i += 1) {
        await new Promise((r) => { setTimeout(r, 100); });
      }
      await waitForJobs(app.api);
      assert.deepEqual(passes(lt.id, dirs[1].id).map((p) => p.kind), ['run', 'run'], 'le dossier en échec est recodé');
      assert.deepEqual(passes(lt.id, dirs[0].id).map((p) => p.kind), ['run'], 'l’autre n’a pas bougé');
      await page.waitForFunction((id) => {
        const c = document.querySelector(`#taskList .card[data-local="${id}"]`);
        return c && c.querySelectorAll('.frise-etape.is-fait').length === 2 && !c.querySelector('[data-frise-continuer]');
      }, lt.id);
      assert.deepEqual(erreurs, []);
    });

    test('« Voir le diff » sur la ligne d’un dossier ouvre la vue de diff de ce dossier', async () => {
      const { lt, dirs } = await sessionDeux('Ajoute un pied de page');
      await ouvrirListe();
      const carte = page.locator(`#taskList .card[data-local="${lt.id}"]`);
      await deplier(carte);
      assert.equal(await carte.locator('[data-lddiff]').count(), 2);
      await carte.locator(`[data-lddiff="${dirs[1].id}"]`).click();
      await page.waitForSelector('#splitView:not([hidden])');
      assert.equal(await page.locator('#splitTitle').innerText(), dirs[1].path, 'pas de « — » sans branche');
      await page.locator('#splitView').getByText('PROJ_LOCAL_DRYRUN.md').first().waitFor();
      await page.locator('#splitClose').click();
    });

    test('un dossier dont le suivi a échoué : « Rejouer le suivi » et « Envoyer un suivi » repartent de sa consigne', async () => {
      const { lt, dirs } = await sessionDeux('Ajoute un bandeau');
      await suiviEchoue(lt, dirs[1], 'Mets le bandeau en haut');
      await ouvrirListe();
      const carte = page.locator(`#taskList .card[data-local="${lt.id}"]`);
      await deplier(carte);
      assert.equal(await carte.locator('[data-ldreplay]').count(), 1, 'seul le dossier en échec a un suivi à rejouer');
      // Le suivi reste proposé sur le dossier en échec, prérempli de la consigne qui a échoué.
      await carte.locator(`[data-ldfollow="${dirs[1].id}"]`).click();
      const form = carte.locator(`.followup[data-lfollowform="d${dirs[1].id}"]`);
      await form.waitFor();
      assert.equal(await form.locator('.followup-text').inputValue(), 'Mets le bandeau en haut');
      await form.locator(`[data-lfollowcancel="d${dirs[1].id}"]`).click();

      await carte.locator(`[data-ldreplay="${dirs[1].id}"]`).click();
      for (let i = 0; i < 300 && passes(lt.id, dirs[1].id).length < 2; i += 1) {
        await new Promise((r) => { setTimeout(r, 100); });
      }
      await waitForJobs(app.api);
      assert.deepEqual(passes(lt.id, dirs[1].id).map((p) => p.kind), ['run', 'followup']);
      assert.match(passes(lt.id, dirs[1].id)[1].prompt, /le bandeau en haut/);
      assert.deepEqual(passes(lt.id, dirs[0].id).map((p) => p.kind), ['run'], 'l’autre dossier n’a pas bougé');
      await page.waitForFunction((id) => {
        const c = document.querySelector(`#taskList .card[data-local="${id}"]`);
        return c && !c.querySelector('[data-ldreplay]');
      }, lt.id);
      assert.deepEqual(erreurs, []);
    });

    test('pendant qu’un dossier travaille, l’autre reçoit un suivi enregistré, puis envoyé depuis la carte', async () => {
      const { lt, dirs } = await sessionDeux('Ajoute une licence');
      // Comme une passe en cours sur le premier dossier.
      app.db.prepare("UPDATE local_task SET status = 'running' WHERE id = ?").run(lt.id);
      app.db.prepare("UPDATE local_task_dir SET status = 'running' WHERE id = ?").run(dirs[0].id);
      await ouvrirListe();
      const carte = page.locator(`#taskList .card[data-local="${lt.id}"]`);
      await deplier(carte);
      // Le dossier qui travaille : le suivi se prépare seulement.
      await carte.locator(`[data-ldfollow="${dirs[0].id}"]`).click();
      const form0 = carte.locator(`.followup[data-lfollowform="d${dirs[0].id}"]`);
      await form0.waitFor();
      assert.equal(await form0.locator('[data-lfollowsubmit]').count(), 0, 'pas d’envoi sur le dossier qui travaille');
      await form0.locator(`[data-lfollowcancel="d${dirs[0].id}"]`).click();

      await carte.locator(`[data-ldfollow="${dirs[1].id}"]`).click();
      const form = carte.locator(`.followup[data-lfollowform="d${dirs[1].id}"]`);
      await form.waitFor();
      await form.locator('.followup-text').fill('Mets la licence en MIT');
      await form.locator('.followup-auto').check();
      await form.locator(`[data-ldfollowsave="${dirs[1].id}"]`).click();
      for (let i = 0; i < 300; i += 1) {
        const d = app.db.prepare('SELECT followup_draft d, followup_auto a FROM local_task_dir WHERE id = ?').get(dirs[1].id);
        if (d.d) { assert.deepEqual(d, { d: 'Mets la licence en MIT', a: 1 }); break; }
        await new Promise((r) => { setTimeout(r, 100); });
      }
      await carte.locator(`[data-ldfollowdraft="${dirs[1].id}"]`).waitFor();
      assert.match(await carte.locator(`[data-ldfollowdraft="${dirs[1].id}"]`).textContent(), /Mets la licence en MIT/);
      // Dans le bloc de SON dossier, sous sa ligne.
      assert.equal(await carte.locator(`[data-ldfollowdraft="${dirs[1].id}"]`)
        .evaluate((el) => el.closest('.target-bloc').querySelector('.local-dir-path').textContent), dirs[1].path);

      // Le travail en cours s'est arrêté sans finir : on l'envoie à la main, depuis la carte.
      app.db.prepare("UPDATE local_task SET status = 'done' WHERE id = ?").run(lt.id);
      app.db.prepare("UPDATE local_task_dir SET status = 'done' WHERE id = ?").run(dirs[0].id);
      await page.evaluate(() => loadTasks());
      await carte.locator(`[data-lunitsend="${lt.id}"]`).click();
      for (let i = 0; i < 300 && passes(lt.id, dirs[1].id).length < 2; i += 1) {
        await new Promise((r) => { setTimeout(r, 100); });
      }
      await waitForJobs(app.api);
      assert.match(passes(lt.id, dirs[1].id)[1].prompt, /licence en MIT/);
      assert.deepEqual(passes(lt.id, dirs[0].id).map((p) => p.kind), ['run'], 'l’autre dossier n’a pas bougé');
      await carte.locator(`[data-ldfollowdraft="${dirs[1].id}"]`).waitFor({ state: 'detached' });
      assert.deepEqual(erreurs, []);
    });

    test('un seul dossier : pas de bouton par dossier, le suivi de la carte suffit', async () => {
      const { body: lt } = await app.api('POST', '/api/local-tasks', { prompt: 'Seul', dirs: [mkdir()] });
      await app.api('POST', `/api/local-tasks/${lt.id}/run`);
      await waitForJobs(app.api);
      await ouvrirListe();
      const carte = page.locator(`#taskList .card[data-local="${lt.id}"]`);
      await carte.locator('[data-lfollow]').waitFor();
      assert.equal(await carte.locator('[data-ldfollow]').count(), 0);
    });

    test('depuis « Retour de l’IA » ouvert sur un dossier, le suivi ne part que dans ce dossier', async () => {
      const { lt, dirs } = await sessionDeux('Documente les fonctions');
      await ouvrirListe();
      const carte = page.locator(`#taskList .card[data-local="${lt.id}"]`);
      await deplier(carte);
      await carte.locator(`[data-ldout="${dirs[1].id}"]`).click();
      await page.waitForSelector('#taskMdView:not([hidden])');
      await page.locator('#taskMdFollowToggle').click();
      await page.locator('#taskMdFollowText').fill('Ajoute des exemples');
      await page.locator('#taskMdFollowSend').click();
      await page.waitForFunction(() => document.querySelector('#taskMdFollow').hidden === true);
      await waitForJobs(app.api);
      assert.deepEqual(passes(lt.id, dirs[1].id).map((p) => p.kind), ['run', 'followup']);
      assert.deepEqual(passes(lt.id, dirs[0].id).map((p) => p.kind), ['run'], 'l’autre dossier n’a pas bougé');
      await page.locator('#taskMdClose').click();
      assert.deepEqual(erreurs, []);
    });
  });
});
