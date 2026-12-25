'use strict';
/* REPRENDRE UNE SESSION APRÈS MERGE, ET LES COMMENTAIRES DU TICKET DANS UN SUIVI.
 *
 * Une MR mergée qu'il faut reprendre : la MÊME session d'agent (`--resume` du handle de la première
 * passe) repart sur une NOUVELLE branche, créée depuis celle où l'on a mergé — elle contient donc le
 * merge —, puis le cycle habituel. La MR mergée passe dans `mr_history`. Un nom pris sur le dépôt
 * distant est refusé AVANT toute écriture. Un faux binaire `claude` note son argv et écrit un fichier
 * à chaque passe : c'est lui qui prouve la reprise de session.
 *
 * À l'écran : le formulaire de suivi propose les commentaires du ticket de la session, le coché
 * s'écrit en texte modifiable dans le champ et sa capture rejoint les pièces du suivi ; « Reprendre
 * après merge » propose la branche suivante et envoie ce qu'on a écrit. Un seul `startApp()`. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const {
  startApp, makeRemoteRepo, waitForJobs, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR, attendreServeur,
} = require('./helpers/app');

const { dispo } = navigateurDispo();
const g = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/* Le faux `claude` : son nom contient « claude » (backend déduit du binaire). Il garde la session qu'on lui
   donne (`--session-id` ou `--resume`), écrit un fichier dans le clone et rend un flux stream-json minimal. */
function fauxClaude(dir) {
  const bin = path.join(dir, 'claude-faux');
  const journal = path.join(dir, 'argv.ndjson');
  // Sur `--version` et `--help` (Mergerie interroge le binaire depuis le dossier du serveur, la racine du dépôt), il
  // sort sans rien écrire ni compter : sinon chaque lancement laissait `passe-1.txt` et `passe-2.txt` à la racine.
  fs.writeFileSync(bin, `#!/usr/bin/env node
if (process.argv.includes('--version') || process.argv.includes('--help')) process.exit(0);
const fs = require('fs');
const a = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(journal)}, JSON.stringify(a) + '\\n');
const i = a.indexOf('--resume') >= 0 ? a.indexOf('--resume') : a.indexOf('--session-id');
const id = i >= 0 ? a[i + 1] : 'sans-id';
const n = fs.readFileSync(${JSON.stringify(journal)}, 'utf8').trim().split('\\n').length;
fs.writeFileSync('passe-' + n + '.txt', 'passe ' + n + '\\n');
const out = [
  { type: 'system', subtype: 'init', session_id: id },
  { type: 'assistant', session_id: id, message: { content: [{ type: 'text', text: 'Fait.' }] } },
  { type: 'result', subtype: 'success', session_id: id, result: 'Fait.' },
];
process.stdout.write(out.map((e) => JSON.stringify(e)).join('\\n') + '\\n');
`, 'utf8');
  fs.chmodSync(bin, 0o755);
  return { bin, appels: () => fs.readFileSync(journal, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) };
}

describe('Session de codage — reprendre après merge', () => {
  let app; let faux; let navigateur; let page;
  const erreurs = [];
  let n = 0;
  const cibles = async (id) => (await app.api('GET', `/api/tasks/${id}`)).body.task.targets;
  const passes = (taskId) => app.db.prepare("SELECT kind, prompt FROM agent_pass WHERE scope = 'task' AND task_id = ? ORDER BY n").all(taskId);

  /* Une session codée, poussée, puis mergée dans main sur le dépôt distant (MR !12 posée sur la ligne). */
  async function sessionMergee({ jira = null } = {}) {
    n += 1;
    const r = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, `am${n}-`)));
    const repoId = (await app.api('POST', '/api/repos', { url: r.url, project: `grp/app${n}` })).body.id;
    const { body: t } = await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'Ajoute le calcul de TVA', targets: [{ repo_id: repoId, branch: 'ai/tva', base_branch: 'main' }],
      ...(jira ? { jira_key: jira } : {}),
    });
    await app.api('POST', `/api/tasks/${t.id}/run`);
    await waitForJobs(app.api, { timeout: 120000 });
    const [tg] = await cibles(t.id);
    assert.equal(tg.status, 'committed', `premier passage : ${tg.last_error || ''}`);
    await app.api('POST', `/api/tasks/${t.id}/targets/${tg.id}/push`);
    await waitForJobs(app.api, { timeout: 120000 });
    g(r.work, ['fetch', 'origin']);
    g(r.work, ['checkout', 'main']);
    g(r.work, ['merge', '--no-ff', '-m', 'Merge ai/tva', 'origin/ai/tva']);
    g(r.work, ['push', 'origin', 'main']);
    app.db.prepare("UPDATE task_target SET mr_iid = 12, mr_url = 'https://forge.test/grp/app/-/merge_requests/12', mr_target = 'main', mr_merged = 1, status = 'pushed' WHERE id = ?").run(tg.id);
    return { t, tg, r };
  }

  before(async () => {
    app = await startApp();
    await app.configure();
    // Le vrai chemin de l'agent, pas le dry-run voulu des tests : c'est le faux binaire qui répond (serveur en processus).
    process.env.COPILOT_DRY_RUN = '0';
    faux = fauxClaude(fs.mkdtempSync(path.join(app.dataDir, 'faux-')));
    await app.api('PUT', '/api/config', { agent_bin: faux.bin });
  });
  after(async () => {
    if (navigateur) await navigateur.close();
    await app.stop();
  });

  test('refusé sans écrire : nom invalide, même branche, rien de mergé, consigne vide', async () => {
    const { t, tg } = await sessionMergee();
    const post = (body) => app.api('POST', `/api/tasks/${t.id}/apres-merge`, body);
    assert.equal((await post({ instruction: 'x', branch: 'pas bon..' })).status, 400);
    assert.match((await post({ instruction: 'x', branch: 'ai/tva' })).body.error, /déjà sur la branche ai\/tva/);
    assert.equal((await post({ instruction: '', branch: 'ai/tva-2' })).status, 400);
    const { body: autre } = await app.api('POST', '/api/tasks', { kind: 'code', prompt: 'p', targets: [{ repo_id: tg.repo_id, branch: 'ai/autre' }] });
    assert.match((await app.api('POST', `/api/tasks/${autre.id}/apres-merge`, { instruction: 'x', branch: 'ai/b' })).body.error, /Aucun projet mergé/);
    const [apres] = await cibles(t.id);
    assert.equal(apres.branch, 'ai/tva'); assert.equal(apres.mr_merged, 1); assert.deepEqual(apres.mr_history, []);
  });

  test('une branche déjà sur le dépôt distant est refusée par le job, et rien ne bouge', async () => {
    const { t, r } = await sessionMergee();
    g(r.work, ['push', 'origin', 'main:refs/heads/ai/prise']);
    const avant = faux.appels().length;
    assert.equal((await app.api('POST', `/api/tasks/${t.id}/apres-merge`, { instruction: 'Corrige', branch: 'ai/prise' })).status, 200);
    await waitForJobs(app.api, { timeout: 120000 });
    const [tg] = await cibles(t.id);
    assert.equal(tg.branch, 'ai/tva', 'la ligne n’a pas basculé');
    assert.equal(tg.mr_merged, 1);
    assert.equal(tg.mr_iid, 12);
    assert.deepEqual(tg.mr_history, []);
    assert.equal(faux.appels().length, avant, 'aucun agent lancé');
    const tache = app.db.prepare('SELECT last_error FROM task WHERE id = ?').get(t.id);
    assert.match(tache.last_error || '', /existe déjà sur le dépôt distant/);
  });

  test('la même session d’agent reprend sur la nouvelle branche, partie de main mergée ; la MR mergée passe en historique', async () => {
    const { t, r } = await sessionMergee();
    const appels = faux.appels();
    const premier = appels[appels.length - 1];
    const handle = premier[premier.indexOf('--session-id') + 1];
    assert.ok(handle, 'la première passe a ouvert une session');

    const rep = await app.api('POST', `/api/tasks/${t.id}/apres-merge`, { instruction: 'Arrondis la TVA au centime', branch: 'ai/tva-2' });
    assert.equal(rep.status, 200, rep.text);
    await waitForJobs(app.api, { timeout: 120000 });

    const dernier = faux.appels().at(-1);
    assert.equal(dernier[dernier.indexOf('--resume') + 1], handle, 'reprise de LA session de la première passe');
    const p = passes(t.id).at(-1);
    assert.equal(p.kind, 'followup');
    assert.match(p.prompt, /Arrondis la TVA au centime/);
    assert.match(p.prompt, /a été mergé/);

    const [tg] = await cibles(t.id);
    assert.equal(tg.branch, 'ai/tva-2');
    assert.equal(tg.base_branch, 'main');
    assert.equal(tg.status, 'committed', tg.last_error || '');
    assert.equal(tg.mr_merged, 0); assert.equal(tg.mr_iid, null);
    assert.equal(tg.mr_history.length, 1);
    assert.deepEqual([tg.mr_history[0].iid, tg.mr_history[0].branch, tg.mr_history[0].target], [12, 'ai/tva', 'main']);

    await app.api('POST', `/api/tasks/${t.id}/targets/${tg.id}/push`);
    await waitForJobs(app.api, { timeout: 120000 });
    g(r.bare, ['merge-base', '--is-ancestor', 'main', 'ai/tva-2']);   // lève si main (mergé) n'est pas à la base
    const diff = g(r.bare, ['diff', '--name-only', 'main', 'ai/tva-2']).split('\n');
    assert.deepEqual(diff.filter((f) => f.startsWith('passe-')).length, 1, `seule la nouvelle passe est dans le diff : ${diff}`);
    assert.equal(g(r.bare, ['rev-parse', 'ai/tva']), g(r.bare, ['rev-parse', 'main^2']), 'l’ancienne branche n’a pas bougé');

    const { body: tache } = await app.api('GET', `/api/tasks/${t.id}`);
    assert.equal(tache.task.targets[0].mr_history[0].iid, 12, 'l’historique est servi à l’écran');
  });

  describe('à l’écran', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
    before(async () => {
      const para = (...x) => ({ type: 'paragraph', content: x.map((y) => ({ type: 'text', text: y })) });
      const doc = (...c) => ({ type: 'doc', version: 1, content: c });
      app.state.jiraIssues['PROJ-9'] = {
        key: 'PROJ-9',
        fields: {
          summary: 'TVA', status: { name: 'En cours', statusCategory: { key: 'indeterminate' } }, issuetype: { name: 'Bug' },
          description: doc(para('La TVA est fausse.')),
          comment: { comments: [
            { id: '1', author: { displayName: 'QA' }, created: '2026-12-01T09:00:00.000+0000', body: doc(para('Recette : arrondi faux sur 0,005.')) },
            { id: '2', author: { displayName: 'PO' }, created: '2026-12-02T09:00:00.000+0000',
              body: doc(para('Voir l’écran.'), { type: 'mediaSingle', content: [{ type: 'media', attrs: { type: 'file', id: 'x', alt: 'ecran-tva.png' } }] }) },
          ] },
          attachment: [{ id: '9001', filename: 'ecran-tva.png', mimeType: 'image/png', size: 10 }],
        },
      };
      await app.configure({ jira_url: app.gitlabUrl, jira_email: 'moi@example.com', jira_token: 'jetonjira', jira_watch_minutes: '0', agent_bin: faux.bin });
      navigateur = await lancerNavigateur();
      page = await navigateur.newPage({ viewport: { width: 1400, height: 1000 } });
      page.on('pageerror', (e) => erreurs.push(e.message));
    });

    const ouvrirSessions = async () => {
      await page.goto(app.base);
      await page.locator('nav button[data-tab="task"]').click();
    };

    test('suivi : les commentaires du ticket s’écrivent en texte modifiable, la capture rejoint les pièces', async () => {
      const { t } = await sessionMergee({ jira: 'PROJ-9' });
      await ouvrirSessions();
      const carte = `#taskList .task-row[data-task="${t.id}"]`;
      await page.locator(`${carte} [data-tfollow="${t.id}"]`).click();
      const form = page.locator(`${carte} .followup[data-followform="${t.id}"]`);
      await form.locator('.followup-text').fill('Reprends l’arrondi.');
      await form.locator('[data-followjira]').click();
      await form.locator('.followup-jira-panel .task-jira-com-item').nth(1).waitFor();
      await form.locator('.task-jira-com-item', { hasText: 'Recette' }).locator('input').click();
      await page.waitForFunction((id) => /Commentaires retenus du ticket PROJ-9[\s\S]*arrondi faux/.test(document.querySelector(`.followup[data-followform="${id}"] .followup-text`).value), t.id);
      let v = await form.locator('.followup-text').inputValue();
      assert.ok(v.startsWith('Reprends l’arrondi.\n\n## Commentaires retenus'), v);
      await form.locator('.task-jira-com-item', { hasText: 'Voir l’écran' }).locator('input').click();
      await form.locator('.followup-prev .task-prev').first().waitFor();
      // Le faux Jira sert la pièce en texte : vignette de document, nommée comme la capture du commentaire.
      assert.match(await form.locator('.followup-prev .task-prev').first().getAttribute('title'), /ecran-tva\.png/);
      await form.locator('.followup-text').fill(`${await form.locator('.followup-text').inputValue()}\n\nEt garde deux décimales.`);
      assert.match(await form.locator('.followup-jira-sel').innerText(), /2 commentaires/);

      const [req] = await Promise.all([
        page.waitForRequest((r) => r.method() === 'POST' && new URL(r.url()).pathname === `/api/tasks/${t.id}/followup`),
        form.locator(`[data-followsubmit="${t.id}"]`).click(),
      ]);
      const body = JSON.parse(req.postData());
      v = body.instruction;
      assert.match(v, /Reprends l’arrondi\.[\s\S]*Recette : arrondi faux[\s\S]*capture « ecran-tva\.png »[\s\S]*Et garde deux décimales\./);
      assert.deepEqual(body.files.map((f) => f.name), ['ecran-tva.png']);
      await waitForJobs(app.api, { timeout: 120000 });
    });

    test('« Reprendre après merge » propose la branche suivante, garde la saisie au re-rendu, et relance la session', async () => {
      const { t } = await sessionMergee();
      await ouvrirSessions();
      const carte = `#taskList .task-row[data-task="${t.id}"]`;
      await page.locator(`${carte} [data-tapresmerge="${t.id}"]`).click();
      const form = page.locator(`${carte} .followup[data-mergeform="${t.id}"]`);
      await form.waitFor();
      assert.equal(await form.locator('.apres-merge-nom').inputValue(), 'ai/tva-2');
      assert.match(await form.locator('.apres-merge-base').innerText(), /depuis main, où !12 a été mergée/);
      await form.locator('.followup-text').fill('Ajoute le cas du taux réduit');
      await form.locator('.apres-merge-nom').fill('ai/tva-taux-reduit');
      await page.evaluate(() => loadTasks());
      await page.waitForFunction((id) => document.querySelector(`.followup[data-mergeform="${id}"] .apres-merge-nom`).value === 'ai/tva-taux-reduit', t.id);
      assert.equal(await form.locator('.followup-text').inputValue(), 'Ajoute le cas du taux réduit', 'la saisie survit au re-rendu');

      const [req] = await Promise.all([
        page.waitForRequest((r) => r.method() === 'POST' && new URL(r.url()).pathname === `/api/tasks/${t.id}/apres-merge`),
        form.locator(`[data-mergesubmit="${t.id}"]`).click(),
      ]);
      assert.deepEqual(JSON.parse(req.postData()), { instruction: 'Ajoute le cas du taux réduit', branch: 'ai/tva-taux-reduit' });
      await waitForJobs(app.api, { timeout: 120000 });
      await attendreServeur(async () => (await cibles(t.id))[0].branch === 'ai/tva-taux-reduit', 'la ligne a basculé');
      await page.evaluate(() => loadTasks());
      const precedente = page.locator(`${carte} .mr-precedente`);
      await precedente.waitFor();
      assert.match(await precedente.innerText(), /MR précédente !12/);
      assert.equal(await page.locator(`${carte} [data-tapresmerge]`).count(), 0, 'plus rien de mergé à reprendre');
      assert.deepEqual(erreurs, []);
    });

    test('« Reprendre après merge » : les commentaires du ticket se choisissent et s’ajustent dans la saisie', async () => {
      const { t } = await sessionMergee({ jira: 'PROJ-9' });
      await ouvrirSessions();
      const carte = `#taskList .task-row[data-task="${t.id}"]`;
      await page.locator(`${carte} [data-tapresmerge="${t.id}"]`).click();
      const form = page.locator(`${carte} .followup[data-mergeform="${t.id}"]`);
      await form.locator('.followup-text').fill('Retour de recette :');
      await form.locator('[data-followjira]').click();
      await form.locator('.task-jira-com-item', { hasText: 'Recette' }).locator('input').click();
      await page.waitForFunction((id) => /arrondi faux/.test(document.querySelector(`.followup[data-mergeform="${id}"] .followup-text`).value), t.id);
      // Le bloc est du texte : on l'ajuste à la main avant d'envoyer.
      const champ = form.locator('.followup-text');
      await champ.fill((await champ.inputValue()).replace('arrondi faux sur 0,005', 'arrondi faux sur 0,005 et 0,015'));
      const [req] = await Promise.all([
        page.waitForRequest((r) => r.method() === 'POST' && new URL(r.url()).pathname === `/api/tasks/${t.id}/apres-merge`),
        form.locator(`[data-mergesubmit="${t.id}"]`).click(),
      ]);
      const body = JSON.parse(req.postData());
      assert.match(body.instruction, /^Retour de recette :\n\n## Commentaires retenus du ticket PROJ-9[\s\S]*arrondi faux sur 0,005 et 0,015/);
      assert.equal(body.branch, 'ai/tva-2');
      await waitForJobs(app.api, { timeout: 120000 });
    });

    test('ticket inconnu : un champ pour saisir sa clé, retenue ensuite sur la session', async () => {
      const { t } = await sessionMergee();
      assert.equal(app.db.prepare('SELECT jira_key FROM task WHERE id = ?').get(t.id).jira_key, null);
      await ouvrirSessions();
      const carte = `#taskList .task-row[data-task="${t.id}"]`;
      await page.locator(`${carte} [data-tfollow="${t.id}"]`).click();
      const form = page.locator(`${carte} .followup[data-followform="${t.id}"]`);
      const saisie = form.locator('.followup-jira-cle');
      await saisie.fill('pas une clé');
      await form.locator('[data-followjira]').click();
      assert.ok(await form.locator('.followup-jira-panel').isHidden(), 'une clé mal formée n’ouvre rien');
      await saisie.fill('proj-9');
      await saisie.press('Enter');
      await form.locator('.task-jira-com-item', { hasText: 'Recette' }).locator('input').click();
      await page.waitForFunction((id) => /Commentaires retenus du ticket PROJ-9[\s\S]*arrondi faux/.test(document.querySelector(`.followup[data-followform="${id}"] .followup-text`).value), t.id);
      await attendreServeur(() => app.db.prepare('SELECT jira_key FROM task WHERE id = ?').get(t.id).jira_key === 'PROJ-9', 'la clé est retenue sur la session');
      // Au rendu suivant, le formulaire ouvert garde sa saisie, et le bouton nomme désormais le ticket.
      await page.evaluate(() => loadTasks());
      await page.waitForFunction((id) => /PROJ-9/.test(document.querySelector(`.followup[data-followform="${id}"] [data-followjira]`).textContent), t.id);
      assert.equal(await form.locator('.followup-jira-cle').count(), 0);
      assert.match(await form.locator('.followup-text').inputValue(), /arrondi faux/);
      assert.equal((await app.api('PUT', `/api/tasks/${t.id}/jira-key`, { key: 'n’importe' })).status, 400);
    });
  });
});
