'use strict';
/* LA BRANCHE D'UNE SESSION EN RETARD SUR SA BRANCHE DE DÉPART : LE DIRE, ET RÉCUPÉRER.
 *
 * Une session poussée attend sa relecture pendant que sa branche de départ avance. La découverte mesure le retard
 * (`base_behind` sur la ligne du projet), la carte le dit, et « Récupérer {base} » MERGE la base dans la branche puis
 * pousse — sans forçage : contrairement à « Mettre à jour avec … » (un rebase, `e2e-update-base`), l'historique de la
 * branche n'est pas réécrit.
 *
 * Comme pour le rebase, ce fichier vérifie ce qui est VRAI DU DÉPÔT à la fin : la branche distante porte les commits
 * de la base ET les siens, son ancien sommet est toujours dans son historique (rien de réécrit), et `main` n'a pas
 * bougé. En conflit, rien n'est résolu ici : la session de l'agent reçoit le merge à faire, en suivi. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { startApp, poserIdentiteGit, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR, attendreServeur, waitForJobs } = require('./helpers/app');

const { dispo } = navigateurDispo();

describe('Session en retard sur sa branche de départ', () => {
  let app; let repoId; let distant; let navigateur;
  const git = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'pipe' }).toString().trim();

  before(async () => {
    app = await startApp();
    distant = fs.mkdtempSync(path.join(os.tmpdir(), 'retard-'));
    git(distant, 'init', '-q', '-b', 'main');
    poserIdentiteGit(distant);
    fs.writeFileSync(path.join(distant, 'a.txt'), 'ligne 1\n');
    fs.writeFileSync(path.join(distant, 'b.txt'), 'intact\n');
    git(distant, 'add', '-A'); git(distant, 'commit', '-qm', 'base');
    await app.configure();
    repoId = (await app.api('POST', '/api/repos', { project: 'grp/retard', url: distant })).body.id;
  });
  after(async () => {
    if (navigateur) await navigateur.close();
    await app.stop();
  });

  /** Une session dont la branche existe côté distant, comme après un run + push. */
  async function sessionPoussee(branche, { fichier = 'b.txt', contenu = 'travail de la session\n', statut = 'pushed' } = {}) {
    git(distant, 'checkout', '-q', 'main');
    git(distant, 'checkout', '-q', '-b', branche);
    fs.writeFileSync(path.join(distant, fichier), contenu);
    git(distant, 'add', '-A'); git(distant, 'commit', '-qm', `travail sur ${branche}`);
    const sommet = git(distant, 'rev-parse', 'HEAD');
    git(distant, 'checkout', '-q', 'main');
    const id = (await app.api('POST', '/api/tasks', { kind: 'code', prompt: 'p', targets: [{ repo_id: repoId, branch: branche }] })).body.id;
    app.db.prepare("UPDATE task_target SET status = ?, base_branch = 'main', commit_sha = ? WHERE task_id = ?").run(statut, sommet, id);
    app.db.prepare('UPDATE task SET status = ? WHERE id = ?').run(statut, id);
    return { taskId: id, targetId: app.db.prepare('SELECT id FROM task_target WHERE task_id = ?').get(id).id, sommet };
  }
  function mainAvance(fichier, contenu, message) {
    git(distant, 'checkout', '-q', 'main');
    fs.writeFileSync(path.join(distant, fichier), contenu);
    git(distant, 'add', '-A'); git(distant, 'commit', '-qm', message);
    return git(distant, 'rev-parse', 'HEAD');
  }
  const cible = (id) => app.db.prepare('SELECT * FROM task_target WHERE id = ?').get(id);
  const mesurer = () => require('../src/session/retard-base').mesurerTour();
  async function recuperer(taskId, targetId) {
    const r = await app.api('POST', `/api/tasks/${taskId}/targets/${targetId}/merge-base`);
    await waitForJobs(app.api);
    return r;
  }
  const contient = (branche, sha) => { try { git(distant, 'merge-base', '--is-ancestor', sha, branche); return true; } catch { return false; } };

  test('la mesure : à jour = 0, puis le nombre de commits arrivés sur la base ; un projet non poussé n’est pas mesuré', async () => {
    const s = await sessionPoussee('feature/mesure');
    const local = await sessionPoussee('feature/pas-poussee', { statut: 'committed' });
    await mesurer();
    assert.equal(cible(s.targetId).base_behind, 0);
    assert.equal(cible(local.targetId).base_behind, null, 'commité sans être poussé : rien à comparer sur la forge');
    mainAvance('c.txt', 'un\n', 'main avance');
    mainAvance('c.txt', 'deux\n', 'main avance encore');
    await mesurer();
    const tg = cible(s.targetId);
    assert.equal(tg.base_behind, 2);
    assert.equal(tg.base_behind_conflict, 0);
    assert.ok(tg.base_behind_at);
  });

  test('la découverte fait la mesure, sans appel de plus à la forge', async () => {
    const s = await sessionPoussee('feature/decouverte');
    mainAvance('d.txt', 'x\n', 'main avance pour la découverte');
    const r = await app.api('POST', '/api/discover');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    await attendreServeur(() => cible(s.targetId).base_behind === 1, 'le retard relevé par la découverte');
  });

  test('« Récupérer » : la base est mergée dans la branche et poussée — rien de réécrit, main intacte', async () => {
    const s = await sessionPoussee('feature/recupere');
    const shaMain = mainAvance('e.txt', 'nouveauté de main\n', 'main avance pour le merge');
    await mesurer();
    assert.equal(cible(s.targetId).base_behind, 1);
    const r = await recuperer(s.taskId, s.targetId);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const tg = cible(s.targetId);
    assert.equal(tg.last_error, null);
    assert.equal(tg.status, 'pushed');
    assert.equal(tg.base_behind, 0, 'plus rien à signaler');
    // Sur la forge : la branche porte main ET son ancien sommet (un merge, pas un rebase), et son commit est celui de la ligne.
    assert.equal(contient('feature/recupere', shaMain), true, 'les commits de main sont dans la branche');
    assert.equal(contient('feature/recupere', s.sommet), true, 'l’ancien sommet est toujours là : rien n’a été réécrit');
    assert.equal(git(distant, 'rev-parse', 'feature/recupere'), tg.commit_sha);
    assert.equal(git(distant, 'show', 'feature/recupere:e.txt'), 'nouveauté de main');
    assert.equal(git(distant, 'show', 'feature/recupere:b.txt'), 'travail de la session');
    assert.equal(git(distant, 'rev-parse', 'main'), shaMain, 'main n’a pas bougé');
    assert.equal(app.db.prepare('SELECT status FROM task WHERE id = ?').get(s.taskId).status, 'pushed', 'la session ne reste pas « en cours »');
  });

  test('déjà à jour : on le dit, rien n’est poussé ; un projet non poussé est refusé', async () => {
    const s = await sessionPoussee('feature/a-jour');
    const avant = git(distant, 'rev-parse', 'feature/a-jour');
    const r = await recuperer(s.taskId, s.targetId);
    assert.equal(r.status, 200);
    assert.equal(git(distant, 'rev-parse', 'feature/a-jour'), avant);
    assert.equal(cible(s.targetId).base_behind, 0);
    const local = await sessionPoussee('feature/refus', { statut: 'committed' });
    assert.equal((await app.api('POST', `/api/tasks/${local.taskId}/targets/${local.targetId}/merge-base`)).status, 400);
  });

  test('en conflit : la mesure le dit, rien n’est mergé d’office, la session de l’agent reçoit le merge à faire', async () => {
    const s = await sessionPoussee('feature/conflit', { fichier: 'a.txt', contenu: 'version session\n' });
    const shaMain = mainAvance('a.txt', 'version main\n', 'main touche le même fichier');
    await mesurer();
    assert.equal(cible(s.targetId).base_behind_conflict, 1);
    const r = await recuperer(s.taskId, s.targetId);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    // L'agent (ici l'agent de test) a reçu la consigne du merge, avec le fichier en conflit.
    const passes = app.db.prepare("SELECT prompt FROM agent_pass WHERE scope = 'task' AND task_id = ? ORDER BY id").all(s.taskId).map((p) => p.prompt).join('\n');
    assert.match(passes, /git merge origin\/main/);
    assert.match(passes, /a\.txt/);
    // Rien n'a été forcé : l'ancien sommet de la branche est toujours dans son historique, main n'a pas bougé.
    assert.equal(contient('feature/conflit', s.sommet), true);
    assert.equal(git(distant, 'rev-parse', 'main'), shaMain);
    // Le retard affiché est effacé jusqu'à la mesure suivante : on ne garde pas un chiffre d'avant la passe.
    assert.equal(cible(s.targetId).base_behind, null);
    assert.equal(app.db.prepare("SELECT COUNT(*) n FROM git_merge WHERE status = 'conflict'").get().n, 0, 'aucun merge laissé ouvert');
  });

  describe('à l’écran', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
    let page;
    before(async () => {
      navigateur = await lancerNavigateur();
      page = await navigateur.newPage({ viewport: { width: 1400, height: 1000 } });
    });

    test('la ligne dit le retard, le bouton nomme la base, un clic récupère et pousse ; à jour, ni l’un ni l’autre', async () => {
      const s = await sessionPoussee('feature/ecran');
      const aJour = await sessionPoussee('feature/ecran-a-jour');
      const shaMain = mainAvance('f.txt', 'écran\n', 'main avance pour l’écran');
      // `feature/ecran-a-jour` part d'avant ce commit : on l'y aligne à la main pour qu'elle soit vraiment à jour.
      git(distant, 'checkout', '-q', 'feature/ecran-a-jour'); git(distant, 'merge', '-q', '--no-edit', 'main'); git(distant, 'checkout', '-q', 'main');
      await mesurer();
      await page.goto(app.base);
      await page.locator('nav button[data-tab="task"]').click();
      const carte = page.locator(`#taskList .card[data-task="${s.taskId}"]`);
      await carte.waitFor();
      const etiquette = carte.locator('[data-retard]');
      await etiquette.waitFor();
      assert.match(await etiquette.innerText(), /1 commit de retard sur main/);
      const autre = page.locator(`#taskList .card[data-task="${aJour.taskId}"]`);
      await autre.waitFor();
      assert.equal(await autre.locator('[data-retard]').count(), 0);
      assert.equal(await autre.locator('[data-tgmergebase]').count(), 0);
      const bouton = carte.locator(`[data-tgmergebase="${s.targetId}"]`);
      assert.match(await bouton.innerText(), /main/);
      await bouton.click();
      await attendreServeur(() => contient('feature/ecran', shaMain), 'la branche distante porte les commits de main');
      // L'étiquette et le bouton s'en vont d'eux-mêmes : la ligne est à jour.
      await page.locator(`#taskList .card[data-task="${s.taskId}"] [data-retard]`).waitFor({ state: 'detached' });
      assert.equal(await page.locator(`#taskList [data-tgmergebase="${s.targetId}"]`).count(), 0);
    });
  });
});
