'use strict';
/* METTRE LA BRANCHE DE TRAVAIL À JOUR AVEC LA BRANCHE DE DÉPART.
 *
 * Le cas : la session a produit sa branche et sa merge request, la branche de départ a avancé,
 * et la forge affiche des conflits. On rejoue nos commits par-dessus la branche de départ à
 * jour — un `rebase`, pas un `merge` : l'historique de la branche de départ est CONSERVÉ tel
 * quel, nos changements repassent au-dessus.
 *
 * Ce fichier vérifie surtout ce qui doit être VRAI D'UN DÉPÔT GIT à la fin, pas ce que dit
 * l'écran : c'est un outil qui réécrit des branches. Quatre invariants :
 *
 *   1. l'historique de la branche de départ est intact, et nos commits sont AU-DESSUS ;
 *   2. rien n'est poussé — le rebase réécrit, et réécrire chez les autres se décide ;
 *   3. quand les conflits ne peuvent pas être tranchés, la branche est remise EXACTEMENT
 *      comme elle était : un rebase laissé en plan bloquerait le clone pour tout le reste ;
 *   4. une branche déjà à jour ne se fait pas rejouer pour rien.
 */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const {
  startApp, poserIdentiteGit, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR, attendreServeur,
} = require('./helpers/app');

const { dispo } = navigateurDispo();

describe('Rattraper la branche de départ', () => {
  let app; let repoId; let distant; let navigateur; let page;
  const git = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'pipe' }).toString().trim();

  before(async () => {
    app = await startApp();
    distant = fs.mkdtempSync(path.join(os.tmpdir(), 'depot-'));
    git(distant, 'init', '-q', '-b', 'main');
    poserIdentiteGit(distant);
    fs.writeFileSync(path.join(distant, 'a.txt'), 'ligne 1\n');
    fs.writeFileSync(path.join(distant, 'b.txt'), 'intact\n');
    git(distant, 'add', '-A'); git(distant, 'commit', '-qm', 'base');
    await app.configure();
    repoId = (await app.api('POST', '/api/repos', { project: 'grp/app', url: distant })).body.id;
  });
  after(async () => {
    if (navigateur) await navigateur.close();
    await app.stop();
  });

  /** Une session dont la branche existe côté distant, comme après un run + push.
      `conflits` reproduit ce que la découverte aura relevé sur la forge : 1 = la merge request
      est en conflit (le seul cas où le bouton s'affiche), 0 = non, null = pas encore su. */
  async function sessionPoussee(branche, { fichier = 'b.txt', contenu = 'travail de la session\n', conflits = 1 } = {}) {
    git(distant, 'checkout', '-q', 'main');
    git(distant, 'checkout', '-q', '-b', branche);
    fs.writeFileSync(path.join(distant, fichier), contenu);
    git(distant, 'add', '-A'); git(distant, 'commit', '-qm', `travail sur ${branche}`);
    git(distant, 'checkout', '-q', 'main');
    const id = (await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'p', targets: [{ repo_id: repoId, branch: branche }],
    })).body.id;
    app.db.prepare("UPDATE task_target SET status = 'pushed', base_branch = 'main', mr_conflicts = ? WHERE task_id = ?")
      .run(conflits, id);
    app.db.prepare("UPDATE task SET status = 'pushed' WHERE id = ?").run(id);
    const tg = app.db.prepare('SELECT id FROM task_target WHERE task_id = ?').get(id);
    return { taskId: id, targetId: tg.id };
  }

  /** Fait avancer `main` côté distant. */
  function mainAvance(fichier, contenu, message) {
    git(distant, 'checkout', '-q', 'main');
    fs.writeFileSync(path.join(distant, fichier), contenu);
    git(distant, 'add', '-A'); git(distant, 'commit', '-qm', message);
    return git(distant, 'rev-parse', 'HEAD');
  }

  async function lancer(taskId, targetId) {
    const r = await app.api('POST', `/api/tasks/${taskId}/targets/${targetId}/update-base`);
    for (let i = 0; i < 900; i += 1) {
      const { body: st } = await app.api('GET', '/api/status');
      if (!st.running && !st.queued) break;
      await new Promise((res) => setTimeout(res, 50));
    }
    return r;
  }
  const cible = (id) => app.db.prepare('SELECT * FROM task_target WHERE id = ?').get(id);
  const nbJobsTask = () => app.db.prepare("SELECT COUNT(*) n FROM job WHERE kind = 'task'").get().n;
  const clone = () => {
    const repo = app.db.prepare('SELECT * FROM repo WHERE id = ?').get(repoId);
    return require('../src/git/git').cloneDirFor(app.db.prepare('SELECT * FROM config WHERE id = 1').get(), repo);
  };

  test('les commits de la session repassent AU-DESSUS de la branche de départ', async () => {
    // `b.txt` d'un côté, `c.txt` de l'autre : aucun conflit, le rebase doit passer seul.
    const { taskId, targetId } = await sessionPoussee('feature/rebase-simple');
    const shaMain = mainAvance('c.txt', 'nouveauté de main\n', 'main avance');
    const r = await lancer(taskId, targetId);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(cible(targetId).last_error, null, 'le rebase doit aboutir');

    const cwd = clone();
    const journal = git(cwd, 'log', '--format=%H %s', 'feature/rebase-simple');
    const lignes = journal.split('\n');
    assert.match(lignes[0], /travail sur feature\/rebase-simple/, 'notre commit est en tête');
    assert.ok(journal.includes(shaMain), 'et l’historique de main est conservé, tel quel, en dessous');
    // Le contenu apporté par main est bien là, à côté du nôtre.
    assert.equal(fs.readFileSync(path.join(cwd, 'c.txt'), 'utf8'), 'nouveauté de main\n');
    assert.equal(fs.readFileSync(path.join(cwd, 'b.txt'), 'utf8'), 'travail de la session\n');
  });

  test('rien n’est poussé : la branche revient « à pousser »', async () => {
    const { taskId, targetId } = await sessionPoussee('feature/rebase-nopush');
    mainAvance('d.txt', 'encore\n', 'main avance encore');
    const avant = git(distant, 'rev-parse', 'feature/rebase-nopush');
    await lancer(taskId, targetId);
    const tg = cible(targetId);
    assert.equal(tg.status, 'committed', 'le bouton « Pousser » doit reprendre la main');
    assert.match(tg.push_command, /--force-with-lease/, 'réécrire une branche poussée demande un push forcé');
    assert.equal(git(distant, 'rev-parse', 'feature/rebase-nopush'), avant,
      'la branche DISTANTE ne doit pas avoir bougé — réécrire chez les autres se décide');
  });

  test('déjà à jour : on le dit, on ne rejoue rien', async () => {
    const { taskId, targetId } = await sessionPoussee('feature/rebase-ajour');
    const cwdAvant = clone();
    await lancer(taskId, targetId);
    const r2 = await lancer(taskId, targetId);   // deux fois : la seconde n'a rien à faire
    assert.equal(r2.status, 200);
    assert.equal(cible(targetId).last_error, null);
    assert.ok(fs.existsSync(cwdAvant), 'le clone reste utilisable');
  });

  test('conflit insoluble : la branche est remise EXACTEMENT comme elle était', async () => {
    /* Sans agent (dry-run), personne ne peut trancher. Ce qui compte alors n'est pas le message
       d'erreur mais l'état laissé derrière : un rebase en plan bloquerait ce clone pour tout le
       reste — plus un seul checkout ne passerait. */
    const { taskId, targetId } = await sessionPoussee('feature/rebase-conflit', { fichier: 'a.txt', contenu: 'version session\n' });
    mainAvance('a.txt', 'version main\n', 'main touche le même fichier');
    await lancer(taskId, targetId);

    const tg = cible(targetId);
    assert.ok(tg.last_error, 'l’échec doit se voir sur la ligne du projet');
    assert.match(tg.last_error, /conflit|conflict/i);

    const cwd = clone();
    const gitDir = path.join(cwd, '.git');
    assert.ok(!fs.existsSync(path.join(gitDir, 'rebase-merge')) && !fs.existsSync(path.join(gitDir, 'rebase-apply')),
      'aucun rebase ne doit rester en cours');
    // La preuve que le clone est utilisable : un checkout passe encore.
    git(cwd, 'checkout', '-q', 'feature/rebase-conflit');
    assert.equal(git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD'), 'feature/rebase-conflit');
  });

  test('un projet qui n’a pas encore tourné ne propose pas le rattrapage', async () => {
    const id = (await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'p', targets: [{ repo_id: repoId, branch: 'feature/jamais-lancee' }],
    })).body.id;
    const tg = app.db.prepare('SELECT id FROM task_target WHERE task_id = ?').get(id);
    const r = await app.api('POST', `/api/tasks/${id}/targets/${tg.id}/update-base`);
    assert.equal(r.status, 400, 'il n’y a pas de branche à rattraper');
  });

  /* --------------------------------------------------------------- l'écran ---- */

  /* Une route qui répond ne prouve pas qu'un bouton l'appelle. Et celui-ci réécrit une branche :
     s'il partait sur un clic isolé, on l'apprendrait sur une vraie merge request. */
  describe('le bouton', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
    let taskId; let targetId;

    before(async () => {
      ({ taskId, targetId } = await sessionPoussee('feature/rebase-ui'));
      mainAvance('e.txt', 'ui\n', 'main avance pour l’écran');
      navigateur = await lancerNavigateur();
      page = await navigateur.newPage({ viewport: { width: 1400, height: 1000 } });
      await page.goto(app.base);
      await page.locator('nav button[data-tab="task"]').click();
      await page.waitForSelector(`#taskList .card[data-task="${taskId}"]`, { state: 'visible' });
    });

    test('il est là, il nomme la branche de départ, et il DEMANDE avant de réécrire', async () => {
      const b = page.locator(`#taskList [data-tgrebase="${targetId}"]`);
      await b.waitFor();
      assert.match(await b.innerText(), /main/, 'le bouton nomme la branche qu’on rattrape');
      await b.click();
      await page.locator('#confirmModal:not([hidden])').waitFor();
      assert.match(await page.locator('#confirmText').innerText(), /RÉÉCRIT|forcé/,
        'la confirmation doit dire que l’historique est réécrit');
      const jobsAvant = nbJobsTask();
      await page.locator('#confirmCancel').click();
      await page.locator('#confirmModal:not([hidden])').waitFor({ state: 'detached' });
      /* Prouver qu'il ne s'est RIEN passé demande de laisser sa chance à ce qui aurait pu se
         passer : on surveille la file pendant trois secondes. Un bouton qui lancerait malgré
         l'annulation créerait sa ligne de job dans la milliseconde. */
      for (let i = 0; i < 30; i += 1) {
        assert.equal(nbJobsTask(), jobsAvant, 'annuler ne doit rien avoir lancé');
        await new Promise((r) => setTimeout(r, 100));
      }
      assert.equal(cible(targetId).commit_sha, null);
    });

    test('la confirmation de push porte la case « forcer », décochée par défaut', async () => {
      /* Le forçage est une décision : il se prend dans la confirmation, pas dans un bouton à
         part, et surtout pas à la place de l'utilisateur. */
      const propre = await sessionPoussee('feature/case-decochee', { conflits: 0 });
      app.db.prepare("UPDATE task_target SET status = 'committed' WHERE id = ?").run(propre.targetId);
      await page.reload();
      await page.locator('nav button[data-tab="task"]').click();
      await page.locator(`#taskList [data-tgpush="${propre.targetId}"]`).waitFor({ state: 'visible', timeout: 20000 });
      await page.locator(`#taskList [data-tgpush="${propre.targetId}"]`).click();
      await page.locator('#confirmModal:not([hidden])').waitFor();
      assert.equal(await page.locator('#confirmCheckRow').isVisible(), true, 'la case doit être là');
      assert.equal(await page.locator('#confirmCheck').isChecked(), false, 'décochée par défaut');
      assert.match(await page.locator('#confirmCheckRow').innerText(), /force-with-lease/);
      await page.locator('#confirmCancel').click();
      await page.locator('#confirmModal:not([hidden])').waitFor({ state: 'detached' });
    });

    test('après un rattrapage, la case arrive PRÉ-COCHÉE — le push normal serait refusé', async () => {
      const rattrapee = await sessionPoussee('feature/case-prechochee');
      mainAvance('j.txt', 'main bouge\n', 'main avance pour la case');
      await lancer(rattrapee.taskId, rattrapee.targetId);
      await page.reload();
      await page.locator('nav button[data-tab="task"]').click();
      await page.locator(`#taskList [data-tgpush="${rattrapee.targetId}"]`).waitFor({ state: 'visible', timeout: 20000 });
      await page.locator(`#taskList [data-tgpush="${rattrapee.targetId}"]`).click();
      await page.locator('#confirmModal:not([hidden])').waitFor();
      assert.equal(await page.locator('#confirmCheck').isChecked(), true,
        'on SAIT que le push normal sera refusé : laisser la case vide enverrait dans le mur');

      // Et cocher la case fait bien partir un push forcé, qui aboutit.
      const avant = git(distant, 'rev-parse', 'feature/case-prechochee');
      await page.locator('#confirmOk').click();
      for (let i = 0; i < 900; i += 1) {
        const { body: st } = await app.api('GET', '/api/status');
        if (!st.running && !st.queued) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.equal(cible(rattrapee.targetId).last_error, null);
      assert.notEqual(git(distant, 'rev-parse', 'feature/case-prechochee'), avant);
    });

    test('décocher la case pré-cochée envoie bien un push NORMAL — qui se fait refuser', async () => {
      /* C'est la seule chose qui distingue « la case décide » de « on force toujours » : sans
         ce test, un client qui enverrait `force: true` quoi qu'il arrive passerait inaperçu. */
      const t2 = await sessionPoussee('feature/case-decochee-main');
      mainAvance('k.txt', 'main bouge\n', 'main avance encore');
      await lancer(t2.taskId, t2.targetId);
      const avant = git(distant, 'rev-parse', 'feature/case-decochee-main');

      await page.reload();
      await page.locator('nav button[data-tab="task"]').click();
      await page.locator(`#taskList [data-tgpush="${t2.targetId}"]`).waitFor({ state: 'visible', timeout: 20000 });
      await page.locator(`#taskList [data-tgpush="${t2.targetId}"]`).click();
      await page.locator('#confirmModal:not([hidden])').waitFor();
      assert.equal(await page.locator('#confirmCheck').isChecked(), true);
      await page.locator('#confirmCheck').uncheck();
      await page.locator('#confirmOk').click();
      for (let i = 0; i < 900; i += 1) {
        const { body: st } = await app.api('GET', '/api/status');
        if (!st.running && !st.queued) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.ok(cible(t2.targetId).last_error, 'sans la case, la forge refuse — et on le dit');
      assert.equal(git(distant, 'rev-parse', 'feature/case-decochee-main'), avant,
        'la branche distante est intacte : décocher veut dire décocher');
    });

    test('confirmer lance vraiment le rattrapage', async () => {
      await page.locator(`#taskList [data-tgrebase="${targetId}"]`).click();
      await page.locator('#confirmModal:not([hidden])').waitFor();
      await page.locator('#confirmOk').click();
      // L'effet côté serveur, pas le libellé : le projet doit repasser « commité », rebasé.
      for (let i = 0; i < 900; i += 1) {
        const { body: st } = await app.api('GET', '/api/status');
        if (!st.running && !st.queued) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      const tg = cible(targetId);
      assert.equal(tg.status, 'committed');
      assert.equal(tg.last_error, null, JSON.stringify(tg.last_error));
      /* LE CONFLIT VENAIT DE LA FORGE, LE RATTRAPAGE EST LOCAL — sans ce reset, le tag « en
         conflit » et le bouton restaient affichés indéfiniment après un rattrapage réussi,
         jusqu'au push ET au prochain passage de la découverte. */
      assert.equal(tg.mr_conflicts, 0, 'le rattrapage vient de résoudre ce que la forge signalait');
      await page.reload();
      await page.locator('nav button[data-tab="task"]').click();
      await page.waitForSelector('#taskList .card');
      const carte = page.locator(`#taskList .card[data-task="${taskId}"]`);
      assert.equal(await carte.locator(`[data-tgrebase="${targetId}"]`).count(), 0,
        'rien à rattraper de plus : le bouton ne se repropose pas tout seul');
      assert.equal(await carte.locator('.tag.conflict-info').count(), 0,
        'le tag ne doit pas survivre à son propre remède');
    });

    /* LE JOB TOURNE EN TÂCHE DE FOND : sans repli, la seule preuve d'un rattrapage réussi
       était de remarquer, sur une carte qui se redessine toute seule, qu'un bouton avait changé
       de libellé. Un toast le dit maintenant explicitement — succès compris le geste qui suit
       (pousser en forçant). Le rattrapage précédent a déjà résolu et remis `mr_conflicts` à 0
       (test ci-dessus) : on fait à nouveau prendre du retard à la branche, et on refait
       flaguer un conflit comme la forge le ferait, pour prouver que le toast suit CE job-là. */
    test('un rattrapage réussi le dit, et qu’il faut maintenant pousser en forçant', async () => {
      mainAvance('e.txt', 'ui, encore\n', 'main avance encore pour l’écran');
      app.db.prepare('UPDATE task_target SET mr_conflicts = 1 WHERE id = ?').run(targetId);
      await page.reload();
      await page.locator('nav button[data-tab="task"]').click();
      await page.locator(`#taskList [data-tgrebase="${targetId}"]`).click();
      await page.locator('#confirmModal:not([hidden])').waitFor();
      await page.locator('#confirmOk').click();
      // « réécrit » (l'historique) est le mot distinctif du toast de fin — pas celui de départ.
      await page.waitForFunction(() => [...document.querySelectorAll('#toasts .toast-msg')]
        .some((el) => /réécrit/i.test(el.textContent)), null, { timeout: 15000 });
      assert.equal(cible(targetId).mr_conflicts, 0, 'résolu à nouveau, le drapeau retombe encore');
    });
  });

  /* ------------------------------------------- quand le bouton s'affiche ---- */

  /* IL NE S'AFFICHE QUE SI LA MERGE REQUEST EST EN CONFLIT. Un bouton qui réécrit une branche
     n'a pas à être proposé en permanence : la plupart du temps il n'y a rien à rattraper, et
     le proposer quand même invite à rebaser pour rien. */
  describe('l’affichage suit la forge', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
    const boutonPour = async (targetId) => {
      await page.reload();
      await page.locator('nav button[data-tab="task"]').click();
      await page.waitForSelector(`#taskList [data-tgpush], #taskList [data-tgrebase], #taskList .card`, { state: 'visible' });
      return page.locator(`#taskList [data-tgrebase="${targetId}"]`).count();
    };

    test('pas de conflit : pas de bouton', async () => {
      const { targetId } = await sessionPoussee('feature/sans-conflit', { conflits: 0 });
      assert.equal(await boutonPour(targetId), 0);
    });

    test('conflit inconnu (la forge n’a pas tranché) : pas de bouton non plus', async () => {
      // GitHub calcule `mergeable` en différé. On s'abstient plutôt que de deviner.
      const { targetId } = await sessionPoussee('feature/conflit-inconnu', { conflits: null });
      assert.equal(await boutonPour(targetId), 0);
    });

    test('conflit avéré : le bouton apparaît', async () => {
      const { targetId } = await sessionPoussee('feature/avec-conflit', { conflits: 1 });
      assert.equal(await boutonPour(targetId), 1);
    });

    // Le même tag que sur la file des merge requests : un conflit se voit avant de cliquer.
    test('conflit avéré : le tag « en conflit » apparaît aussi, pas seulement le bouton', async () => {
      const { taskId, targetId } = await sessionPoussee('feature/avec-conflit-tag', { conflits: 1 });
      await boutonPour(targetId);
      const carte = page.locator(`#taskList .card[data-task="${taskId}"]`);
      await carte.locator('.tag.conflict-info').waitFor();
      assert.match(await carte.locator('.tag.conflict-info').textContent(), /conflit/i);
    });

    test('conflit inconnu ou absent : pas de tag « en conflit »', async () => {
      const { taskId, targetId } = await sessionPoussee('feature/tag-sans-conflit', { conflits: 0 });
      await boutonPour(targetId);
      const carte = page.locator(`#taskList .card[data-task="${taskId}"]`);
      await carte.locator('.target-line').first().waitFor();
      assert.equal(await carte.locator('.tag.conflict-info').count(), 0);
    });
  });

  /* -------------------------------------- ce que la découverte relève ---- */

  test('la découverte lit le conflit sur la forge, sans appel d’API de plus', async () => {
    /* L'appel `getMergeRequest` est DÉJÀ fait par la découverte pour savoir si la MR est
       mergée : on lit la réponse au passage. C'est ce qui rend le bouton gratuit. */
    const { taskId } = await sessionPoussee('feature/decouverte', { conflits: null });
    const tg = app.db.prepare('SELECT * FROM task_target WHERE task_id = ?').get(taskId);
    app.db.prepare('UPDATE task_target SET mr_iid = 77 WHERE id = ?').run(tg.id);
    app.state.mrs['grp/app'] = [{
      iid: 77, title: 'X', state: 'opened', source_branch: 'feature/decouverte',
      target_branch: 'main', web_url: 'http://x/77', sha: 'abc',
      created_at: new Date().toISOString(), author: { name: 'A' },
      has_conflicts: true, diverged_commits_count: 4,
    }];
    app.state.projects = [{ id: 1, path_with_namespace: 'grp/app', http_url_to_repo: distant }];
    const appels = app.state.calls.length;
    await app.api('POST', '/api/discover');
    assert.equal(app.db.prepare('SELECT mr_conflicts c FROM task_target WHERE id = ?').get(tg.id).c, 1);
    /* LE RETARD SUR LA CIBLE vient du même détail (`include_diverged_commits_count`) : écrit sur
       la merge request, rendu par la liste. */
    const lu = () => (app.db.prepare('SELECT behind_by b FROM mr WHERE repo_id = (SELECT repo_id FROM task_target WHERE id = ?) AND iid = 77').get(tg.id) || {}).b;
    assert.equal(lu(), 4, 'quatre commits de retard, relevés à la découverte');
    assert.equal((await app.api('GET', '/api/mrs')).body.find((m) => m.iid === 77).behind_by, 4);

    // Et l'inverse se relit aussi : une MR redevenue mergeable éteint le bouton.
    app.state.mrs['grp/app'][0].has_conflicts = false;
    app.state.mrs['grp/app'][0].diverged_commits_count = 0;
    await app.api('POST', '/api/discover');
    assert.equal(app.db.prepare('SELECT mr_conflicts c FROM task_target WHERE id = ?').get(tg.id).c, 0);
    assert.equal(lu(), 0, 'rattrapée : zéro, pas « pas encore su »');
    // La forge qui ne le dit pas laisse la valeur connue, jamais un zéro inventé.
    app.state.mrs['grp/app'][0].diverged_commits_count = 2;
    await app.api('POST', '/api/discover');
    delete app.state.mrs['grp/app'][0].diverged_commits_count;
    await app.api('POST', '/api/discover');
    assert.equal(lu(), 2);
    assert.ok(app.state.calls.length > appels, 'la découverte a bien interrogé la forge');
  });

  /* ------------------------------------ la modale de merge ---- */

  /* ON EST À UN CLIC D'UN MERGE. « Elle est en conflit » doit se lire là, pas dans le refus
     qui suivrait — et quand la merge request vient d'une session, la modale porte de quoi y
     remédier. La forge est interrogée à l'ouverture : c'est le moment où l'appel se justifie. */
  describe('la modale de merge dit le conflit', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
    let taskId; let targetId;

    const ouvrirLaModale = async () => {
      await page.reload();
      await page.locator('nav button[data-tab="task"]').click();
      await page.locator(`#taskList [data-tgmerge="${targetId}"]`).waitFor({ state: 'visible', timeout: 20000 });
      await page.locator(`#taskList [data-tgmerge="${targetId}"]`).click();
      await page.locator('#mergeModal:not([hidden])').waitFor();
    };

    before(async () => {
      ({ taskId, targetId } = await sessionPoussee('feature/modale-merge', { conflits: 1 }));
      app.db.prepare('UPDATE task_target SET mr_iid = 88 WHERE id = ?').run(targetId);
      app.state.mrs['grp/app'] = [{
        iid: 88, title: 'X', state: 'opened', source_branch: 'feature/modale-merge',
        target_branch: 'main', web_url: 'http://x/88', sha: 'abc',
        created_at: new Date().toISOString(), author: { name: 'A' }, has_conflicts: true,
      }];
      await app.api('POST', '/api/discover');
    });

    test('conflit : la modale le dit, et propose le rattrapage', async () => {
      await ouvrirLaModale();
      const note = page.locator('#mergeConflictNote');
      await note.waitFor({ state: 'visible', timeout: 20000 });
      assert.match(await note.innerText(), /CONFLIT|CONFLICT/, 'le mot doit y être, en clair');
      assert.match(await note.innerText(), /main/, 'et la branche avec laquelle ça coince');
      const b = page.locator('#mergeRebase');
      await b.waitFor({ state: 'visible' });
      assert.match(await b.innerText(), /main/, 'le bouton nomme la branche à rattraper');
      await page.locator('#mergeCancel').click();
    });

    test('le bouton de la modale lance bien le rattrapage, APRÈS confirmation', async () => {
      /* Le même geste que depuis la ligne du projet doit demander la même chose : il réécrit
         l'historique de la branche. L'endroit du clic ne change pas l'engagement. */
      await ouvrirLaModale();
      await page.locator('#mergeRebase').waitFor({ state: 'visible', timeout: 20000 });
      const avant = nbJobsTask();
      await page.locator('#mergeRebase').click();
      await page.locator('#confirmModal:not([hidden])').waitFor({ timeout: 10000 });
      assert.match(await page.locator('#confirmText').innerText(), /RÉÉCRIT|réécrit/,
        'la confirmation doit dire que l’historique est réécrit');
      await page.locator('#confirmOk').click();
      await page.locator('#mergeModal:not([hidden])').waitFor({ state: 'detached' });
      for (let i = 0; i < 200 && nbJobsTask() === avant; i += 1) {
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.equal(nbJobsTask(), avant + 1, 'un job de session doit être parti');
    });

    test('depuis la file, le conflit se dit AUSSI — mais sans rattrapage', async () => {
      /* Une merge request de la file n'est pas forcément issue d'une session : il n'y a alors
         aucune branche à rejouer. Le conflit, lui, se dit quand même — c'est l'information qui
         évite de cliquer « Merger » pour rien. */
      await page.reload();
      await page.locator('nav button[data-tab="review"]').click();
      await page.locator('[data-seg="to_review"]').click();
      const mrId = (await app.api('GET', '/api/mrs')).body.find((m) => m.iid === 88).id;
      /* « Merger » est une action secondaire de la carte : elle vit dans le menu « ⋯ », que
         l'utilisateur ouvre avant de la cliquer. */
      const carte = page.locator(`#toReviewList .card[data-id="${mrId}"]`);
      await carte.locator('[data-more]').click();
      await page.locator(`#toReviewList [data-merge="${mrId}"]`).click();
      await page.locator('#mergeModal:not([hidden])').waitFor();
      await page.locator('#mergeConflictNote').waitFor({ state: 'visible', timeout: 20000 });
      assert.equal(await page.locator('#mergeRebase').isVisible(), false,
        'pas de session, donc rien à rattraper — proposer le bouton mènerait à une erreur');
      await page.locator('#mergeCancel').click();
    });

    test('la note d’une merge request ne survit pas à la modale suivante', async () => {
      /* Sans remise à zéro à la fermeture, la note de conflit resterait affichée sur la merge
         request d'après, qui n'a rien demandé. On enchaîne donc les deux SANS recharger. */
      await page.reload();
      await page.locator('nav button[data-tab="task"]').click();
      await page.locator(`#taskList [data-tgmerge="${targetId}"]`).waitFor({ state: 'visible', timeout: 20000 });
      await page.locator(`#taskList [data-tgmerge="${targetId}"]`).click();
      await page.locator('#mergeConflictNote').waitFor({ state: 'visible', timeout: 20000 });
      await page.locator('#mergeCancel').click();
      await page.locator('#mergeModal:not([hidden])').waitFor({ state: 'detached' });

      // Une autre merge request, celle-là sans conflit connu et sans `check`.
      const propre = await sessionPoussee('feature/sans-note', { conflits: 0 });
      await page.locator('nav button[data-tab="task"]').click();
      await page.waitForFunction(
        (id) => !!document.querySelector(`#taskList .card[data-task="${id}"]`),
        propre.taskId, { timeout: 20000 },
      );
      await page.evaluate((ctx) => window.openMergeModal({
        url: '/x', label: '!0', target: 'main', forge: 'gitlab',
      }), null);
      assert.equal(await page.locator('#mergeConflictNote').isVisible(), false,
        'la note de la merge request précédente ne doit pas reparaître ici');
      await page.locator('#mergeCancel').click();
    });

    test('plus de conflit : ni note ni bouton — et la note ne survit pas à la modale d’avant', async () => {
      app.state.mrs['grp/app'][0].has_conflicts = false;
      await ouvrirLaModale();
      /* On attend un aller-retour COMPLET avec la forge avant de conclure à l'absence : le
         serveur vient de réécrire le drapeau, c'est lui qui fait foi. */
      await attendreServeur(async () => {
        const id = (await app.api('GET', '/api/mrs')).body.find((m) => m.iid === 88).id;
        return (await app.api('GET', `/api/mrs/${id}/merge-check`)).body.has_conflicts === false;
      }, 'la forge ne signale plus de conflit');
      /* La modale relève aussi le retard : GitLab le rend avec le détail déjà lu. */
      app.state.mrs['grp/app'][0].diverged_commits_count = 5;
      const id88 = (await app.api('GET', '/api/mrs')).body.find((m) => m.iid === 88).id;
      assert.equal((await app.api('GET', `/api/mrs/${id88}/merge-check`)).body.behind_by, 5);
      assert.equal(app.db.prepare('SELECT behind_by b FROM mr WHERE id = ?').get(id88).b, 5, 'écrit sur la merge request');
      assert.equal(await page.locator('#mergeConflictNote').isVisible(), false);
      assert.equal(await page.locator('#mergeRebase').isVisible(), false);
      await page.locator('#mergeCancel').click();
    });
  });

  /* ------------------------------------------- pousser après coup ---- */

  /* LE POINT D'ARRIVÉE DE TOUT LE PARCOURS. Le rattrapage réécrit l'historique : le push qui
     suit est refusé par la forge, et l'utilisateur se retrouve devant un échec sans savoir
     quoi faire. C'est ce que ces tests empêchent de revenir. */

  test('après un rattrapage, pousser passe — et la branche distante prend la nouvelle histoire', async () => {
    const { taskId, targetId } = await sessionPoussee('feature/push-apres-rebase');
    /* La branche existe DÉJÀ dans le dépôt distant — `sessionPoussee` l'y crée, comme après un
       run suivi d'un push. C'est ce qui rend le push d'après le rebase non fast-forward. */
    const avant = git(distant, 'rev-parse', 'feature/push-apres-rebase');
    mainAvance('f.txt', 'main bouge\n', 'main avance avant le push');

    await lancer(taskId, targetId);
    assert.equal(cible(targetId).force_push, 1, 'le rattrapage doit retenir qu’un push forcé s’impose');

    const r = await app.api('POST', `/api/tasks/${taskId}/targets/${targetId}/push`, { force: true });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    for (let i = 0; i < 900; i += 1) {
      const { body: st } = await app.api('GET', '/api/status');
      if (!st.running && !st.queued) break;
      await new Promise((res) => setTimeout(res, 50));
    }
    const tg = cible(targetId);
    assert.equal(tg.last_error, null, `le push ne doit plus être refusé : ${tg.last_error}`);
    assert.equal(tg.status, 'pushed');
    assert.notEqual(git(distant, 'rev-parse', 'feature/push-apres-rebase'), avant,
      'la branche distante doit porter l’histoire rejouée');
    assert.equal(tg.force_push, 0, 'le drapeau décrit l’état de la branche : une fois poussée, il tombe');
  });

  test('sans rattrapage, le push reste un push normal', async () => {
    /* Le forçage doit rester l'exception : un push ordinaire qui se mettrait à forcer
       écraserait un jour le travail de quelqu'un sans que personne l'ait demandé. */
    const { targetId } = await sessionPoussee('feature/push-normal');
    assert.ok(!cible(targetId).force_push);
  });

  test('le push forcé REFUSE d’écraser un commit apparu entre-temps', async () => {
    /* C'est tout l'écart entre `--force-with-lease` et `--force`. Un collègue pousse sur la
       branche pendant qu'on rattrape : `--force` effacerait son commit sans un mot, le bail
       refuse. Ce test est la seule chose qui distingue les deux — et la seule qui empêche de
       « simplifier » un jour en `--force`. */
    const { taskId, targetId } = await sessionPoussee('feature/push-concurrent');
    mainAvance('g.txt', 'main bouge\n', 'main avance');
    await lancer(taskId, targetId);
    assert.equal(cible(targetId).force_push, 1);

    // Quelqu'un d'autre pousse sur la MÊME branche, après notre dernier fetch.
    git(distant, 'checkout', '-q', 'feature/push-concurrent');
    fs.writeFileSync(path.join(distant, 'collegue.txt'), 'travail d’un collègue\n');
    git(distant, 'add', '-A'); git(distant, 'commit', '-qm', 'commit d’un collègue');
    const duCollegue = git(distant, 'rev-parse', 'HEAD');
    git(distant, 'checkout', '-q', 'main');

    await app.api('POST', `/api/tasks/${taskId}/targets/${targetId}/push`, { force: true });
    for (let i = 0; i < 900; i += 1) {
      const { body: st } = await app.api('GET', '/api/status');
      if (!st.running && !st.queued) break;
      await new Promise((res) => setTimeout(res, 50));
    }
    assert.ok(cible(targetId).last_error, 'le push doit être REFUSÉ, pas passé en force');
    assert.equal(git(distant, 'rev-parse', 'feature/push-concurrent'), duCollegue,
      'le commit du collègue doit être intact — c’est exactement ce que --force détruirait');
  });

  test('l’auto-push d’un suivi force aussi, et le drapeau retombe', async () => {
    /* L'autre chemin de push. Une branche rattrapée reste réécrite tant qu'elle n'a pas été
       repoussée : un suivi qui commite par-dessus et pousse tout seul se ferait refuser comme
       le bouton, et l'échec serait d'autant plus opaque que personne ne l'a demandé. */
    const { taskId, targetId } = await sessionPoussee('feature/push-auto');
    app.db.prepare('UPDATE task SET auto_push = 1 WHERE id = ?').run(taskId);
    mainAvance('h.txt', 'main bouge\n', 'main avance encore');
    await lancer(taskId, targetId);
    assert.equal(cible(targetId).force_push, 1);

    const avant = git(distant, 'rev-parse', 'feature/push-auto');
    await app.api('POST', `/api/tasks/${taskId}/followup`, { instruction: 'ajoute une ligne' });
    for (let i = 0; i < 1800; i += 1) {
      const { body: st } = await app.api('GET', '/api/status');
      if (!st.running && !st.queued) break;
      await new Promise((res) => setTimeout(res, 50));
    }
    const tg = cible(targetId);
    assert.equal(tg.last_error, null, `l’auto-push ne doit pas être refusé : ${tg.last_error}`);
    assert.equal(tg.status, 'pushed');
    assert.equal(tg.force_push, 0, 'poussée, la branche n’a plus besoin d’être forcée');
    assert.notEqual(git(distant, 'rev-parse', 'feature/push-auto'), avant);
  });

  test('sans cocher la case, le push d’une branche rattrapée est refusé — et le dit', async () => {
    /* Le forçage appartient à celui qui pousse. Ne pas le demander doit donner le refus de la
       forge, clairement, sur la ligne du projet — pas un forçage décidé à sa place. */
    const { taskId, targetId } = await sessionPoussee('feature/push-sans-case');
    mainAvance('i.txt', 'main bouge\n', 'main avance');
    await lancer(taskId, targetId);
    const avant = git(distant, 'rev-parse', 'feature/push-sans-case');

    await app.api('POST', `/api/tasks/${taskId}/targets/${targetId}/push`, { force: false });
    for (let i = 0; i < 900; i += 1) {
      const { body: st } = await app.api('GET', '/api/status');
      if (!st.running && !st.queued) break;
      await new Promise((res) => setTimeout(res, 50));
    }
    assert.ok(cible(targetId).last_error, 'le refus doit s’afficher là où l’on a cliqué');
    assert.equal(git(distant, 'rev-parse', 'feature/push-sans-case'), avant,
      'la branche distante est intacte : rien n’a été forcé sans qu’on le demande');
  });

  test('une branche déjà sur la distante au clone se repousse forcée après le rattrapage — et le bail tient toujours', async () => {
    /* La branche de suivi d'une branche présente AU CLONE n'a pas de reflog : `--force-if-includes` refusait alors
       tout push forcé (« remote ref updated since checkout »), et « Pousser » échouait toujours après le rattrapage —
       clone recréé, autre poste, branche d'un collègue. Mesuré par `evals/rebase-conflits`. */
    const d2 = fs.mkdtempSync(path.join(os.tmpdir(), 'depot-clone-tardif-'));
    git(d2, 'init', '-q', '-b', 'main');
    poserIdentiteGit(d2);
    fs.writeFileSync(path.join(d2, 'a.txt'), 'ligne 1\n');
    git(d2, 'add', '-A'); git(d2, 'commit', '-qm', 'base');
    for (const b of ['feature/tardive', 'feature/tardive-collegue']) {
      git(d2, 'checkout', '-q', '-b', b, 'main');
      fs.writeFileSync(path.join(d2, 'b.txt'), `travail de ${b}\n`);
      git(d2, 'add', '-A'); git(d2, 'commit', '-qm', `travail sur ${b}`);
    }
    git(d2, 'checkout', '-q', 'main');
    fs.writeFileSync(path.join(d2, 'c.txt'), 'main avance\n');
    git(d2, 'add', '-A'); git(d2, 'commit', '-qm', 'main avance');
    // Le dépôt n'est connu de Mergerie qu'ici : son clone est fait alors que les deux branches existent déjà.
    const repo2 = (await app.api('POST', '/api/repos', { project: 'grp/clone-tardif', url: d2 })).body.id;
    const session = async (b) => {
      const id = (await app.api('POST', '/api/tasks', { kind: 'code', prompt: 'p', targets: [{ repo_id: repo2, branch: b }] })).body.id;
      app.db.prepare("UPDATE task_target SET status = 'pushed', base_branch = 'main', mr_conflicts = 1 WHERE task_id = ?").run(id);
      app.db.prepare("UPDATE task SET status = 'pushed' WHERE id = ?").run(id);
      return { taskId: id, targetId: app.db.prepare('SELECT id FROM task_target WHERE task_id = ?').get(id).id };
    };
    const pousser = async (s) => {
      await app.api('POST', `/api/tasks/${s.taskId}/targets/${s.targetId}/push`, { force: true });
      for (let i = 0; i < 900; i += 1) {
        const { body: st } = await app.api('GET', '/api/status');
        if (!st.running && !st.queued) break;
        await new Promise((res) => setTimeout(res, 50));
      }
    };

    const s = await session('feature/tardive');
    await lancer(s.taskId, s.targetId);
    assert.equal(cible(s.targetId).last_error, null);
    const local = cible(s.targetId).commit_sha;
    await pousser(s);
    assert.equal(cible(s.targetId).last_error, null, `le push forcé doit passer : ${cible(s.targetId).last_error}`);
    assert.equal(git(d2, 'rev-parse', 'feature/tardive'), local, 'la branche rattrapée est sur la distante');

    // Le bail, lui, tient toujours : un commit poussé par un autre après notre fetch n'est pas écrasé.
    const s2 = await session('feature/tardive-collegue');
    await lancer(s2.taskId, s2.targetId);
    git(d2, 'checkout', '-q', 'feature/tardive-collegue');
    fs.writeFileSync(path.join(d2, 'collegue.txt'), 'travail d’un collègue\n');
    git(d2, 'add', '-A'); git(d2, 'commit', '-qm', 'commit d’un collègue');
    const duCollegue = git(d2, 'rev-parse', 'HEAD');
    git(d2, 'checkout', '-q', 'main');
    await pousser(s2);
    assert.ok(cible(s2.targetId).last_error, 'le push doit être refusé');
    assert.equal(git(d2, 'rev-parse', 'feature/tardive-collegue'), duCollegue, 'le commit du collègue est intact');
  });
});
