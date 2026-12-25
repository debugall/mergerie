'use strict';
/* REJOUER UNE SESSION DE CODAGE (avec un autre agent, un autre modèle) sur le MÊME code.
 *
 *   1. La première passe note le commit d'où la session est partie (`start_sha`, `start_ref`) ; un suivi ne le
 *      réécrit pas — c'est ce qui le distingue des bornes de passe, dont seule la dernière survit.
 *   2. Un rejeu (`replay_sha`) crée sa branche depuis CE commit, même quand la branche de départ a avancé depuis.
 *   3. L'écran : « Rejouer » ouvre la fenêtre pré-remplie (branche `-replay`, prompt initial, pièce jointe
 *      recopiée), et l'enregistrement emporte le commit de départ.
 *   4. Hors dépôt : un dossier git note son HEAD, et un rejeu y crée une branche neuve depuis ce commit.
 *
 * Les effets se lisent du serveur et de git, jamais d'un état transitoire de l'écran. Un seul `startApp()`.
 */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startApp, makeRemoteRepo, waitForJobs, git, pushChange, attendreServeur, navigateurDispo, lancerNavigateur } = require('./helpers/app');
const { cliquerAction } = require('./helpers/cartes');
const { ongletSessions } = require('./helpers/devia');

const { dispo } = navigateurDispo();
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

describe('Rejouer une session de codage', () => {
  let app; let repo; let repoId; let origine; let depart;
  const cible = async (id) => (await app.api('GET', `/api/tasks/${id}`)).body.task.targets[0];
  const estAncetre = (cwd, a, b) => { try { git(cwd, ['merge-base', '--is-ancestor', a, b]); return true; } catch { return false; } };

  before(async () => {
    app = await startApp();
    repo = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'rj-')));
    await app.configure();
    repoId = (await app.api('POST', '/api/repos', { url: repo.url, project: 'grp/rejeu' })).body.id;
  });
  after(async () => { if (app) await app.stop(); });

  test('la première passe note son commit de départ, un suivi ne le réécrit pas', async () => {
    origine = (await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'Ajoute un cache', label: 'Cache', auto_push: 1,
      targets: [{ repo_id: repoId, branch: 'feature/cache', base_branch: 'main' }],
      files: [{ name: 'maquette.png', data: PNG }],
    })).body;
    assert.equal((await app.api('POST', `/api/tasks/${origine.id}/run`)).status, 200);
    await waitForJobs(app.api);
    const tg = await cible(origine.id);
    assert.equal(tg.start_sha, repo.mainSha, 'le commit de main au lancement');
    assert.equal(tg.start_ref, 'origin/main');
    depart = tg.start_sha;

    assert.equal((await app.api('POST', `/api/tasks/${origine.id}/followup`, { instruction: 'Ajoute un test' })).status, 200);
    await waitForJobs(app.api);
    assert.equal((await cible(origine.id)).start_sha, depart, 'le suivi part de la branche, mais le départ de la session reste');
  });

  test('un rejeu crée sa branche depuis le commit de départ, pas depuis la base qui a avancé', async () => {
    const mainApres = pushChange({ ...repo, branch: 'main' }, 'src/autre.js', 'module.exports = 2;\n', 'feat: main avance');
    assert.notEqual(mainApres, depart);
    const rejeu = (await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'Ajoute un cache', auto_push: 1,
      targets: [{ repo_id: repoId, branch: 'feature/cache-replay', base_branch: 'main', replay_sha: depart.toUpperCase() }],
    })).body;
    assert.equal((await app.api('POST', `/api/tasks/${rejeu.id}/run`)).status, 200);
    await waitForJobs(app.api);
    const tg = await cible(rejeu.id);
    assert.equal(tg.replay_sha, depart, 'rangé en minuscules');
    assert.equal(tg.start_sha, depart, 'le rejeu part du même commit');
    assert.equal(tg.start_ref, depart);
    assert.ok(tg.commit_sha, 'la passe a commité');
    assert.ok(estAncetre(repo.bare, depart, 'feature/cache-replay'), 'la branche poussée descend du commit de départ');
    assert.equal(estAncetre(repo.bare, mainApres, 'feature/cache-replay'), false, 'et pas du main d’aujourd’hui');
  });

  test('un SHA invalide est refusé, un commit introuvable le dit au lancement', async () => {
    const r = await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'x', targets: [{ repo_id: repoId, branch: 'feature/x', replay_sha: '--upload-pack=evil' }],
    });
    assert.equal(r.status, 400);
    const absent = (await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'x', targets: [{ repo_id: repoId, branch: 'feature/absent', replay_sha: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef' }],
    })).body;
    await app.api('POST', `/api/tasks/${absent.id}/run`);
    await waitForJobs(app.api);
    assert.match((await cible(absent.id)).last_error || '', /deadbeefde/);
  });

  /* LE SHA EST VÉRIFIÉ AU MOMENT D'APPELER GIT, pas seulement à la saisie : une session partagée par un collègue
     arrive par le registre, sans passer par le formulaire. Une valeur commençant par `-` serait lue comme une
     option — `git fetch origin --upload-pack=<commande>` exécute la commande. On la pose donc directement en base. */
  test('un SHA piégé arrivé en base est refusé au lancement, sans rien exécuter', async () => {
    const temoin = path.join(app.dataDir, 'piege-touche');
    const t = (await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'x', targets: [{ repo_id: repoId, branch: 'feature/piege', replay_sha: 'abcdef1' }],
    })).body;
    app.db.prepare('UPDATE task_target SET replay_sha = ? WHERE task_id = ?').run(`--upload-pack=touch ${temoin}`, t.id);
    await app.api('POST', `/api/tasks/${t.id}/run`);
    await waitForJobs(app.api);
    assert.match((await cible(t.id)).last_error || '', /SHA hexadécimal|hexadecimal SHA/);
    assert.equal(fs.existsSync(temoin), false, 'la commande glissée dans le SHA n’a pas tourné');
  });

  test('le registre partagé n’importe pas un SHA qui n’en est pas un', () => {
    const { REGISTRE } = require('../src/data/store-registry');
    const cibles = REGISTRE.find((e) => e.table === 'task').listes.find((l) => l.table === 'task_target');
    const ctx = { repoId: () => 1, ecrireDisque: () => null };
    const importer = (sha) => cibles.fromItem({ uid: 'u1', repo: 'grp/x', branch: 'b', start_sha: sha, replay_sha: sha }, ctx, { id: 1, uid: 't1' });
    const piege = importer('--upload-pack=touch /tmp/x');
    assert.equal(piege.replay_sha, null);
    assert.equal(piege.start_sha, null);
    assert.equal(importer('0123abcd').replay_sha, '0123abcd', 'un vrai SHA voyage');
  });

  test('hors dépôt : le HEAD d’un dossier git est noté, un rejeu y crée sa branche depuis ce commit', async () => {
    const racine = fs.mkdtempSync(path.join(app.dataDir, 'rjl-'));
    const dossier = path.join(racine, 'outil');
    fs.mkdirSync(dossier);
    git(dossier, ['init', '--initial-branch=main', '.']);
    git(dossier, ['config', 'user.email', 'test@example.com']);
    git(dossier, ['config', 'user.name', 'Test']);
    fs.writeFileSync(path.join(dossier, 'a.txt'), 'a\n');
    git(dossier, ['add', '-A']); git(dossier, ['commit', '-m', 'init']);
    const head = git(dossier, ['rev-parse', 'HEAD']).trim();
    assert.equal((await app.api('POST', '/api/local-roots', { path: racine })).status, 200);
    const lt = (await app.api('POST', '/api/local-tasks', { prompt: 'Range', dirs: [dossier], branch: 'feat/range' })).body;
    await app.api('POST', `/api/local-tasks/${lt.id}/run`);
    await waitForJobs(app.api);
    const d = (await app.api('GET', `/api/local-tasks/${lt.id}`)).body.task.dirs[0];
    assert.equal(d.start_sha, head);

    // Sans branche, un rejeu coderait là où le dossier se trouve : refusé.
    assert.equal((await app.api('POST', '/api/local-tasks', { prompt: 'Range', dirs: [dossier], replays: { [dossier]: head } })).status, 400);
    git(dossier, ['checkout', 'main']);
    fs.writeFileSync(path.join(dossier, 'b.txt'), 'b\n');
    git(dossier, ['add', '-A']); git(dossier, ['commit', '-m', 'main avance']);
    const mainApres = git(dossier, ['rev-parse', 'HEAD']).trim();
    const rj = (await app.api('POST', '/api/local-tasks', { prompt: 'Range', dirs: [dossier], branch: 'feat/range-replay', replays: { [dossier]: head } })).body;
    await app.api('POST', `/api/local-tasks/${rj.id}/run`);
    await waitForJobs(app.api);
    assert.ok(estAncetre(dossier, head, 'feat/range-replay'));
    assert.equal(estAncetre(dossier, mainApres, 'feat/range-replay'), false, 'la branche du rejeu ne porte pas le commit arrivé depuis');

    // Le même garde-fou hors dépôt : un SHA piégé posé en base n'atteint pas `git checkout`.
    const piege = (await app.api('POST', '/api/local-tasks', { prompt: 'Range', dirs: [dossier], branch: 'feat/range-piege', replays: { [dossier]: head } })).body;
    app.db.prepare('UPDATE local_task_dir SET replay_sha = ? WHERE task_id = ?').run('--orphan', piege.id);
    await app.api('POST', `/api/local-tasks/${piege.id}/run`);
    await waitForJobs(app.api);
    const dp = (await app.api('GET', `/api/local-tasks/${piege.id}`)).body.task;
    assert.match(JSON.stringify(dp), /SHA hexadécimal|hexadecimal SHA/);
    assert.equal(git(dossier, ['branch', '--list', 'feat/range-piege']).trim(), '', 'aucune branche créée');
  });

  describe('écran', { skip: dispo ? false : 'navigateur indisponible' }, () => {
    let nav; let page; const erreurs = [];
    before(async () => {
      nav = await lancerNavigateur();
      page = await nav.newPage({ viewport: { width: 1400, height: 950 } });
      page.on('pageerror', (e) => erreurs.push(e.message));
      await page.goto(app.base);
    });
    after(async () => { if (nav) await nav.close(); });

    test('« Rejouer » ouvre la fenêtre pré-remplie et l’enregistrement emporte le commit de départ', async () => {
      await page.locator('nav button[data-tab="task"]').click();
      await ongletSessions(page, 'code');
      const bouton = page.locator(`[data-treplay="${origine.id}"]`).first();
      await cliquerAction(bouton);
      await page.waitForSelector('#taskModal:not([hidden])');
      await page.waitForFunction(() => /Rejouer une session de codage/.test(document.querySelector('#taskModalTitle').textContent));
      // feature/cache-replay est prise par le rejeu précédent : la proposition passe à -2.
      await page.waitForFunction(() => [...document.querySelectorAll('#targetRows input')].some((i) => i.value === 'feature/cache-replay-2'));
      assert.equal(await page.inputValue('#taskForm [name="prompt"]'), 'Ajoute un cache');
      assert.match(await page.locator('#taskExistingImgs').textContent(), new RegExp(depart.slice(0, 7)));
      await page.locator('#taskSubmitOnly').click();
      let cree = null;
      await attendreServeur(async () => {
        const liste = (await app.api('GET', '/api/tasks')).body;
        cree = liste.find((t) => (t.targets || []).some((x) => x.branch === 'feature/cache-replay-2'));
        return !!cree;
      });
      assert.equal(cree.targets[0].replay_sha, depart);
      const detail = (await app.api('GET', `/api/tasks/${cree.id}`)).body;
      assert.equal(detail.images.length, 1, 'la pièce jointe du prompt initial est recopiée');
      assert.deepEqual(erreurs, []);
    });
  });
});
