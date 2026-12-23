'use strict';
/* « Codage hors dépôt » AVEC une branche : le dossier de l'utilisateur reçoit la branche, le commit, le
   push, puis la merge request et la convergence quand Mergerie reconnaît son remote. Ce qui se vérifie
   ici est ce qui est VRAI d'un dépôt git à la fin — la branche courante du dossier, le commit, ce que
   le dépôt distant a reçu — pas ce que l'écran affiche. L'agent tourne en dry-run (il écrit un marqueur
   dans le dossier) ; git, lui, est le vrai. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const {
  startApp, waitForJobs, makeRemoteRepo, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR,
} = require('./helpers/app');
const { ongletSessions } = require('./helpers/devia');

const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

describe('Codage hors dépôt : branche, commit, push, merge request, convergence', () => {
  let app; let connu; let inconnu;

  const creer = async (corps) => (await app.api('POST', '/api/local-tasks', { prompt: 'Range les imports\nplus de détail', ...corps })).body;
  const lancer = async (id) => {
    await app.api('POST', `/api/local-tasks/${id}/run`);
    await waitForJobs(app.api);
    return (await app.api('GET', `/api/local-tasks/${id}`)).body.task;
  };
  const retourSurMain = (d) => git(d.work, ['checkout', 'main']);

  before(async () => {
    app = await startApp(); await app.configure();
    const racine = (n) => { const d = path.join(app.dataDir, n); fs.mkdirSync(d, { recursive: true }); return d; };
    connu = makeRemoteRepo(racine('connu'));       // son origin est un dépôt enregistré dans Mergerie
    inconnu = makeRemoteRepo(racine('inconnu'));   // son origin ne l'est pas
    await app.api('POST', '/api/repos', { project: 'grp/local-git', url: connu.bare });
    app.state.branches['grp/local-git'] = [{ name: 'main', default: true }];
  });
  after(async () => { await app.stop(); });

  test('une branche invalide est refusée avant que la session ne parte', async () => {
    const r = await app.api('POST', '/api/local-tasks', { prompt: 'x', dirs: [connu.work], branch: 'feature/a..b' });
    assert.equal(r.status, 400);
  });

  test('converger implique la MR, qui implique le push — décidé côté serveur, pas seulement à l’écran', async () => {
    const lt = await creer({ dirs: [connu.work], branch: 'feature/implique', converge_after: true });
    assert.equal(lt.create_mr, 1);
    assert.equal(lt.auto_push, 1);
    // …et sans branche, rien de tout cela n'a de sens : les cases sont ramenées à zéro.
    const sans = await creer({ dirs: [connu.work], branch: '', converge_after: true, auto_push: true });
    assert.equal(sans.converge_after, 0);
    assert.equal(sans.auto_push, 0);
  });

  test('sans push : la branche est créée et commitée dans le dossier, rien ne part', async () => {
    const lt = await creer({ dirs: [connu.work], branch: 'feature/local-seulement', commit_message: 'Range les imports' });
    const fin = await lancer(lt.id);
    assert.equal(fin.status, 'done');
    assert.equal(git(connu.work, ['rev-parse', '--abbrev-ref', 'HEAD']), 'feature/local-seulement');
    assert.equal(git(connu.work, ['log', '-1', '--format=%s']), 'Range les imports');
    assert.equal(fin.dirs[0].git_status, 'committed');
    assert.equal(fin.dirs[0].base_branch, 'main', 'la branche de départ est retenue : c’est la cible de la MR');
    assert.throws(() => git(connu.bare, ['rev-parse', '--verify', 'refs/heads/feature/local-seulement']), 'rien n’est poussé');
    retourSurMain(connu);
  });

  test('avec auto-push : le dépôt distant reçoit la branche, sans merge request', async () => {
    const lt = await creer({ dirs: [connu.work], branch: 'feature/poussee', auto_push: true });
    const fin = await lancer(lt.id);
    assert.equal(fin.dirs[0].git_status, 'pushed');
    assert.equal(git(connu.bare, ['rev-parse', 'refs/heads/feature/poussee']), git(connu.work, ['rev-parse', 'HEAD']));
    assert.equal(fin.dirs[0].mr_iid, null);
    // Le message par défaut est la première ligne du prompt, comme pour une session de codage.
    assert.equal(git(connu.work, ['log', '-1', '--format=%s']), 'Range les imports');
    retourSurMain(connu);
  });

  test('avec la MR : elle s’ouvre sur la forge du dépôt reconnu par son remote, vers la branche de départ', async () => {
    const lt = await creer({ dirs: [connu.work], branch: 'feature/avec-mr', create_mr: true });
    const fin = await lancer(lt.id);
    const d = fin.dirs[0];
    assert.equal(d.git_status, 'pushed', 'la MR lit la forge : il a fallu pousser');
    assert.ok(d.mr_iid, 'la MR est ouverte');
    const mr = (app.state.mrs['grp/local-git'] || []).find((m) => m.source_branch === 'feature/avec-mr');
    assert.ok(mr, 'la forge a bien reçu la demande');
    assert.equal(mr.target_branch, 'main');
    assert.equal(d.mr_iid, mr.iid);
    assert.ok(app.db.prepare('SELECT 1 FROM mr WHERE iid = ?').get(mr.iid), 'et la MR est connue de Mergerie');
    retourSurMain(connu);
  });

  /* LA MR MERGÉE D'UN CODAGE SUR DÉPÔT LOCAL. Elle est portée par le dossier (`local_task_dir`), pas par une
     `task_target` : la découverte ne la marquait jamais, et la ligne n'avait pas de « mergée ». Deux chemins :
     la MR connue de Mergerie qui quitte les ouvertes, et la vérification ciblée qui rattrape une MR mergée
     avant (ici : la marque effacée, la MR déjà vue fermée — seule la vérification ciblée peut la reposer). */
  test('la MR d’un dossier mergée sur la forge : la découverte la marque, et la ligne du dossier dit « mergée »', async (t) => {
    const lt = await creer({ dirs: [connu.work], branch: 'feature/a-merger', create_mr: true });
    const d = (await lancer(lt.id)).dirs[0];
    assert.ok(d.mr_iid, 'la MR est ouverte');
    assert.equal(d.mr_merged, 0);
    retourSurMain(connu);
    const mr = app.state.mrs['grp/local-git'].find((m) => m.iid === d.mr_iid);
    mr.state = 'merged'; mr.merged_at = '2026-12-01T10:00:00Z';
    await app.api('POST', '/api/discover');
    const lire = async () => (await app.api('GET', `/api/local-tasks/${lt.id}`)).body.task.dirs[0];
    assert.equal((await lire()).mr_merged, 1, 'marquée quand elle quitte les ouvertes');

    app.db.prepare('UPDATE local_task_dir SET mr_merged = 0 WHERE id = ?').run(d.id);
    const r = await app.api('POST', '/api/discover');
    assert.equal((await lire()).mr_merged, 1, 'rattrapée par la vérification ciblée');
    assert.ok(r.body.tasksMerged >= 1);

    if (!navigateurDispo().dispo) { t.skip(MSG_NAVIGATEUR); return; }
    const nav = await lancerNavigateur();
    const page = await nav.newPage({ viewport: { width: 1400, height: 950 } });
    const erreurs = [];
    page.on('pageerror', (e) => erreurs.push(e.message));
    try {
      await page.goto(app.base);
      await page.locator('nav button[data-tab="task"]').click();
      await ongletSessions(page, 'local');
      const carte = page.locator(`#taskList [data-local="${lt.id}"]`);
      await carte.waitFor();
      if (await carte.locator('.targets').isHidden()) await carte.locator('.targets-toggle').click();
      await carte.locator('.targets .tag.merged').waitFor();
      assert.match(await carte.locator('.targets .tag.merged').textContent(), /merg/i);
      assert.deepEqual(erreurs, []);
    } finally { await nav.close(); }
  });

  /* RELANCÉ SANS RIEN DE NEUF (après une édition de la session, par exemple) : le dossier finit « rien à commiter »,
     mais sa branche est sur la forge et sa MR ouverte — la frise garde push et merge request, elle s'arrêtait au
     commit. De bout en bout : deux vrais lancements, la frise lue dans la liste comme la carte la lit. */
  test('relancé sans rien de neuf : « rien à commiter », et la frise garde son push et sa MR', async () => {
    const lt = await creer({ dirs: [connu.work], branch: 'feature/relance', create_mr: true });
    const premier = (await lancer(lt.id)).dirs[0];
    assert.equal(premier.git_status, 'pushed');
    await app.api('PUT', `/api/local-tasks/${lt.id}`, { commit_message: 'feat: autre libellé' });
    /* L'agent du dry-run écrit à chaque passe : on lui fait « ne rien changer » en demandant à git d'ignorer ce
       qu'il réécrit — la relance n'a alors rien à commiter, comme un vrai agent qui n'a rien eu à faire. */
    git(connu.work, ['update-index', '--assume-unchanged', 'PROJ_LOCAL_DRYRUN.md']);
    const second = (await lancer(lt.id)).dirs[0];
    git(connu.work, ['update-index', '--no-assume-unchanged', 'PROJ_LOCAL_DRYRUN.md']);
    git(connu.work, ['checkout', '--', 'PROJ_LOCAL_DRYRUN.md']);
    assert.equal(second.git_status, 'unchanged', 'rien de neuf à commiter');
    assert.equal(second.mr_iid, premier.mr_iid, 'la MR reste la même');
    const wf = (await app.api('GET', '/api/local-tasks')).body.find((x) => x.id === lt.id).workflow;
    const etats = wf.etapes.map((e) => `${e.cle}:${e.etat}`);
    assert.deepEqual(etats, ['code:fait', 'commit:saute', 'push:fait', 'mr:fait']);
    retourSurMain(connu);
  });

  /* PLUSIEURS DOSSIERS, PLANIFIER D'ABORD : un dossier approuvé, codé et poussé a sa MR TOUT DE SUITE, sans
     attendre que les autres aient approuvé leur plan — sa frise s'arrêtait avant « Merge request », la
     session restant « plan à approuver ». Approuver le suivant ne rouvre ni ne reconverge le premier. */
  test('plusieurs dossiers, plan d’abord : la MR d’un dossier approuvé s’ouvre pendant que l’autre attend son plan', async () => {
    const lt = await creer({ dirs: [connu.work, inconnu.work], branch: 'feature/plan-mr', create_mr: true, plan_first: true });
    let t = await lancer(lt.id);
    assert.deepEqual(t.dirs.map((d) => d.status), ['planned', 'planned']);
    const [dc, di] = t.dirs;
    await app.api('POST', `/api/local-tasks/${lt.id}/approve-plan`, { dirs: [dc.id] });
    await waitForJobs(app.api);
    t = (await app.api('GET', `/api/local-tasks/${lt.id}`)).body.task;
    assert.equal(t.status, 'planned', 'l’autre dossier attend toujours son plan');
    assert.equal(t.dirs[1].status, 'planned');
    assert.equal(t.dirs[0].git_status, 'pushed');
    assert.ok(t.dirs[0].mr_iid, 'la MR du dossier approuvé est ouverte sans attendre l’autre');
    const mrs = () => (app.state.mrs['grp/local-git'] || []).filter((m) => m.source_branch === 'feature/plan-mr');
    assert.equal(mrs().length, 1);
    const frise = (await app.api('GET', '/api/local-tasks')).body.find((x) => x.id === lt.id).workflow.etapes
      .filter((e) => e.dir_id === dc.id && e.cle === 'mr');
    assert.deepEqual(frise.map((e) => e.etat), ['fait'], 'sa frise passe l’étape Merge request');

    await app.api('POST', `/api/local-tasks/${lt.id}/approve-plan`, { dirs: [di.id] });
    await waitForJobs(app.api);
    t = (await app.api('GET', `/api/local-tasks/${lt.id}`)).body.task;
    assert.equal(t.status, 'done');
    assert.equal(t.dirs[1].git_note, 'no-repo', 'le second dossier est publié à son tour');
    assert.equal(mrs().length, 1, 'la MR du premier n’est pas rouverte');
    retourSurMain(connu); retourSurMain(inconnu);
  });

  test('converger : la boucle tourne sur la MR ouverte', async () => {
    const lt = await creer({ dirs: [connu.work], branch: 'feature/converge', converge_after: true });
    const fin = await lancer(lt.id);
    assert.ok(fin.dirs[0].mr_iid, 'la MR est ouverte avant de converger');
    const run = app.db.prepare(`SELECT c.status FROM convergence_run c JOIN mr ON mr.id = c.mr_id
      WHERE mr.iid = ?`).get(fin.dirs[0].mr_iid);
    assert.ok(run, 'une convergence a été lancée sur cette MR');
    /* La convergence tourne DANS le job hors dépôt : il ne se dit terminé qu'après elle. Il le disait avant, et le
       journal affichait « terminé » pendant que la convergence faisait défiler ses commandes. */
    const conv = app.db.prepare(`SELECT c.finished_at FROM convergence_run c JOIN mr ON mr.id = c.mr_id WHERE mr.iid = ?
      ORDER BY c.id DESC`).get(fin.dirs[0].mr_iid);
    const job = app.db.prepare("SELECT id, finished_at FROM job WHERE kind = 'local' ORDER BY id DESC").get();
    assert.ok(conv.finished_at && job.finished_at >= conv.finished_at, `job fini à ${job.finished_at}, convergence à ${conv.finished_at}`);
    assert.match(app.db.prepare('SELECT text FROM job_log WHERE job_id = ? ORDER BY id DESC').get(job.id).text, /terminé|finished/, 'la dernière ligne du journal');
    retourSurMain(connu);
  });

  /* « CONVERGER » DEPUIS LA CARTE : la session a été codée et commitée sans push ni MR. La convergence
     ne recode pas ce qui est fait — elle pousse, ouvre la MR et boucle — et ne touche pas aux cases
     de la session : un « Relancer » ultérieur ne convergera pas de lui-même. */
  test('converger depuis la carte : une session commitée sans push est poussée, sa MR s’ouvre et converge', async () => {
    const lt = await creer({ dirs: [connu.work], branch: 'feature/converge-carte' });
    const codee = await lancer(lt.id);
    assert.equal(codee.dirs[0].git_status, 'committed');
    const passes = app.db.prepare("SELECT COUNT(*) c FROM agent_pass WHERE scope = 'local' AND task_id = ?").get(lt.id).c;

    const r = await app.api('POST', `/api/local-tasks/${lt.id}/converge`, { threshold: 7, maxPasses: 2 });
    assert.equal(r.status, 200);
    await waitForJobs(app.api);
    const fin = (await app.api('GET', `/api/local-tasks/${lt.id}`)).body.task;
    const d = fin.dirs[0];
    assert.equal(fin.status, 'done');
    assert.equal(d.git_status, 'pushed');
    assert.equal(git(connu.bare, ['rev-parse', 'refs/heads/feature/converge-carte']), git(connu.work, ['rev-parse', 'HEAD']));
    assert.ok(d.mr_iid, 'la MR est ouverte');
    const run = app.db.prepare(`SELECT c.threshold, c.max_passes FROM convergence_run c JOIN mr ON mr.id = c.mr_id
      WHERE mr.iid = ? ORDER BY c.id DESC`).get(d.mr_iid);
    assert.deepEqual([run.threshold, run.max_passes], [7, 2], 'la boucle a tourné avec le seuil et les passes choisis');
    assert.equal(app.db.prepare("SELECT COUNT(*) c FROM agent_pass WHERE scope = 'local' AND task_id = ?").get(lt.id).c, passes,
      'le dossier déjà codé ne repasse pas par l’agent');
    assert.deepEqual([fin.auto_push, fin.create_mr, fin.converge_after], [0, 0, 0], 'les cases de la session restent ce qu’elles étaient');
    // La frise de la carte : codage, commit, push, MR, puis la boucle — tout fait, rien à continuer.
    const wf = (await app.api('GET', '/api/local-tasks')).body.find((x) => x.id === lt.id).workflow;
    const cles = wf.etapes.map((e) => `${e.cle}${e.n == null ? '' : e.n}:${e.etat}`);
    assert.deepEqual(cles.slice(0, 5), ['code:fait', 'commit:fait', 'push:fait', 'mr:fait', 'review0:fait'], cles.join(' '));
    assert.ok(cles.includes('converge-fin:fait'), cles.join(' '));
    assert.equal(wf.courante, null);
    assert.equal(wf.continuer, null);
    retourSurMain(connu);
  });

  test('un dossier en échec : la frise s’arrête sur son codage, et « Continuer » le recode, lui seul', async () => {
    const lt = await creer({ dirs: [connu.work], branch: 'feature/frise-echec', auto_push: true });
    await lancer(lt.id);
    const dir = app.db.prepare('SELECT id FROM local_task_dir WHERE task_id = ?').get(lt.id).id;
    // Comme un agent qui a échoué sur ce dossier.
    app.db.prepare("UPDATE local_task_dir SET status = 'error', last_error = 'agent en échec', git_status = NULL, commit_sha = NULL WHERE id = ?").run(dir);
    app.db.prepare("UPDATE local_task SET status = 'error' WHERE id = ?").run(lt.id);
    const wf = (await app.api('GET', '/api/local-tasks')).body.find((x) => x.id === lt.id).workflow;
    assert.equal(wf.etapes[wf.courante].cle, 'code');
    assert.equal(wf.etapes[wf.courante].etat, 'echec');
    assert.match(wf.etapes[wf.courante].detail, /agent en échec/);
    assert.deepEqual(wf.continuer, { action: 'code', targets: [dir] });
    // « Continuer » : la route qu'appelle l'écran.
    assert.equal((await app.api('POST', `/api/local-tasks/${lt.id}/run`, { dirs: wf.continuer.targets })).status, 200);
    await waitForJobs(app.api);
    const apres = (await app.api('GET', '/api/local-tasks')).body.find((x) => x.id === lt.id).workflow;
    assert.deepEqual(apres.etapes.map((e) => `${e.cle}:${e.etat}`), ['code:fait', 'commit:fait', 'push:fait']);
    assert.equal(apres.continuer, null);
    retourSurMain(connu);
  });

  test('converger une session neuve la code d’abord ; sans branche, la convergence est refusée', async () => {
    const lt = await creer({ dirs: [connu.work], branch: 'feature/converge-neuve' });
    await app.api('POST', `/api/local-tasks/${lt.id}/converge`, {});
    await waitForJobs(app.api);
    const d = (await app.api('GET', `/api/local-tasks/${lt.id}`)).body.task.dirs[0];
    assert.equal(d.status, 'done');
    assert.equal(d.git_status, 'pushed');
    assert.ok(d.mr_iid);
    retourSurMain(connu);

    const sans = await creer({ dirs: [connu.work] });
    const r = await app.api('POST', `/api/local-tasks/${sans.id}/converge`, {});
    assert.equal(r.status, 400);
    assert.equal(app.db.prepare("SELECT COUNT(*) c FROM job WHERE status IN ('queued', 'running')").get().c, 0, 'aucun job lancé');
  });

  test('un remote que Mergerie ne connaît pas : la branche est poussée, la MR dit pourquoi elle manque', async () => {
    const lt = await creer({ dirs: [inconnu.work], branch: 'feature/orpheline', create_mr: true });
    const fin = await lancer(lt.id);
    const d = fin.dirs[0];
    assert.equal(fin.status, 'done', 'ce n’est pas un échec de la session');
    assert.equal(d.git_status, 'pushed');
    assert.equal(d.mr_iid, null);
    assert.equal(d.git_note, 'no-repo');
    assert.equal(git(inconnu.bare, ['rev-parse', 'refs/heads/feature/orpheline']), git(inconnu.work, ['rev-parse', 'HEAD']));
  });

  test('un dossier avec du travail non commité ne bloque pas : il reste en place, hors du commit de la session', async () => {
    retourSurMain(connu);
    const perso = path.join(connu.work, '.env');
    fs.writeFileSync(perso, 'SECRET=1\n');
    const lt = await creer({ dirs: [connu.work], branch: 'feature/sale', auto_push: true });
    const fin = await lancer(lt.id);
    assert.equal(fin.dirs[0].status, 'done');
    assert.equal(fin.dirs[0].git_status, 'pushed');
    assert.equal(git(connu.work, ['rev-parse', '--abbrev-ref', 'HEAD']), 'feature/sale');
    const commites = git(connu.work, ['show', '--name-only', '--format=', 'HEAD']).split('\n').filter(Boolean);
    assert.ok(commites.length > 0, 'ce que l’agent a écrit est commité');
    assert.ok(!commites.includes('.env'), 'le fichier de l’utilisateur n’est pas avalé');
    assert.equal(fs.readFileSync(perso, 'utf8'), 'SECRET=1\n', 'et il est intact');
    fs.rmSync(perso);
    retourSurMain(connu);
  });

  test('un dossier qui n’est pas un dépôt git est refusé, sans y toucher', async () => {
    const nu = fs.mkdtempSync(path.join(app.dataDir, 'nu-'));
    const lt = await creer({ dirs: [nu], branch: 'feature/nu' });
    const fin = await lancer(lt.id);
    assert.equal(fin.dirs[0].status, 'error');
    assert.match(fin.dirs[0].last_error, /git/);
    assert.deepEqual(fs.readdirSync(nu), [], 'l’agent n’a même pas été lancé');
  });

  test('sans branche, rien ne change : l’agent écrit en place et aucun commit n’est fait', async () => {
    retourSurMain(connu);
    const avant = git(connu.work, ['rev-parse', 'HEAD']);
    const fin = await lancer((await creer({ dirs: [connu.work] })).id);
    assert.equal(fin.status, 'done');
    assert.equal(git(connu.work, ['rev-parse', 'HEAD']), avant);
    assert.equal(fin.dirs[0].git_status, null);
    git(connu.work, ['checkout', '--', '.']); git(connu.work, ['clean', '-fd']);
  });

  test('l’édition relit puis modifie les choix git', async () => {
    const lt = await creer({ dirs: [connu.work], branch: 'feature/edit', auto_push: true });
    const r = await app.api('PUT', `/api/local-tasks/${lt.id}`, { create_mr: true });
    assert.equal(r.body.create_mr, 1);
    assert.equal(r.body.branch, 'feature/edit', 'absent du corps : on garde');
    const vide = await app.api('PUT', `/api/local-tasks/${lt.id}`, { branch: '' });
    assert.equal(vide.body.branch, null);
    assert.equal(vide.body.create_mr, 0, 'plus de branche, plus de MR');
  });

  /* PLUSIEURS DÉPÔTS : la carte dit sur quelle branche la session a eu lieu dans chacun — lue au
     lancement et FIGÉE (un checkout fait ensuite dans le dossier n'y change rien) ; avant toute passe,
     celle où elle tournera. Elle nomme aussi la branche de travail demandée. */
  test('la branche de chaque dépôt au moment de la session, et la branche de travail demandée', async (t) => {
    retourSurMain(connu);
    git(inconnu.work, ['checkout', '-B', 'release/2.1']);
    const sousDossier = path.join(inconnu.work, 'src');
    fs.mkdirSync(sousDossier, { recursive: true });
    const lt = await creer({ dirs: [connu.work, sousDossier] });
    const avant = (await app.api('GET', `/api/local-tasks/${lt.id}`)).body.task;
    assert.deepEqual(avant.dirs.map((d) => [d.branche_depot, d.branche_figee]), [['main', 0], ['release/2.1', 0]],
      'avant toute passe : la branche du dépôt, sous-dossier compris');
    const fin = await lancer(lt.id);
    assert.equal(fin.status, 'done');
    // Après la session, l'utilisateur change de branche dans les deux dossiers.
    git(connu.work, ['checkout', '-q', '-B', 'autre-chose']);
    git(inconnu.work, ['checkout', '-q', '-B', 'encore-autre']);
    const apres = (await app.api('GET', `/api/local-tasks/${lt.id}`)).body.task;
    assert.deepEqual(apres.dirs.map((d) => [d.branche_depot, d.branche_figee]), [['main', 1], ['release/2.1', 1]],
      'la branche de la session, pas celle d’aujourd’hui');
    const demandee = await creer({ dirs: [connu.work, sousDossier], branch: 'feature/affichage' });
    const seul = await creer({ dirs: [connu.work], branch: 'feature/seul' });
    // Une session lancée AVEC une branche de travail : partie de `autre-chose`, elle travaille sur la sienne.
    const lancee = await lancer((await creer({ dirs: [connu.work], branch: 'feature/lancee' })).id);
    assert.equal(lancee.status, 'done');
    if (!navigateurDispo().dispo) { t.skip(MSG_NAVIGATEUR); return; }
    const nav = await lancerNavigateur();
    const page = await nav.newPage({ viewport: { width: 1400, height: 950 } });
    const erreurs = [];
    page.on('pageerror', (e) => erreurs.push(e.message));
    try {
      await page.goto(app.base);
      await page.locator('nav button[data-tab="task"]').click();
      await ongletSessions(page, 'local');
      /* Les branches d'une carte, dossier par dossier : [départ, travail, à créer ?]. */
      const branches = async (id) => {
        const carte = page.locator(`#taskList [data-local="${id}"]`);
        await carte.waitFor();
        if (await carte.locator('.targets').isHidden()) await carte.locator('.targets-toggle').click();
        await carte.locator('.targets .sp-branche-depot').first().waitFor();
        assert.equal(await carte.locator('.title [class*="sp-branche"]').count(), 0, 'rien dans le titre : tout est sur la ligne du dossier');
        return carte.locator('.targets .sp-branche-depot').evaluateAll((els) => els.map((e) => {
          const dst = e.querySelector('.sp-branche-dst');
          return [(e.querySelector('.sp-branche-src') || {}).textContent || null, dst ? dst.textContent : null, !!(dst && dst.classList.contains('is-a-creer'))];
        }));
      };
      assert.deepEqual(await branches(lt.id), [['main', null, false], ['release/2.1', null, false]], 'sans branche de travail : la branche de la session, figée');
      /* Pas encore lancées : le départ est la branche où le dossier se trouve MAINTENANT — `feature/lancee`,
         que la session lancée vient d'y poser. */
      assert.deepEqual(await branches(demandee.id), [['feature/lancee', 'feature/affichage', true], ['encore-autre', 'feature/affichage', true]],
        'pas encore lancée : départ → branche à créer');
      assert.deepEqual(await branches(seul.id), [['feature/lancee', 'feature/seul', true]], 'un seul dossier aussi');
      assert.deepEqual(await branches(lancee.id), [['autre-chose', 'feature/lancee', false]], 'lancée : départ → branche de la session');
      // Un clic sur un nom le copie, comme dans l'onglet Codage (même chip) ; ⇧-clic, la commande de récupération.
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: app.base });
      const chip = page.locator(`#taskList [data-local="${lancee.id}"] .sp-branche-dst .branch-chip`);
      await chip.click();
      await page.waitForFunction(() => navigator.clipboard.readText().then((x) => x === 'feature/lancee'));
      await chip.click({ modifiers: ['Shift'] });
      await page.waitForFunction(() => navigator.clipboard.readText().then((x) => x === 'git fetch origin && git checkout feature/lancee'));
      assert.deepEqual(erreurs, []);
    } finally {
      await nav.close();
      for (const w of [connu.work, inconnu.work]) {
        git(w, ['checkout', '-q', '--', '.']); git(w, ['clean', '-fdq']); git(w, ['checkout', '-q', 'main']);
      }
    }
  });
});
