'use strict';
/* GIT → VÉRIFICATEUR : des préparations (dépôts sur une ref, vérificateurs en séquence) et leurs
 * lancements.
 *
 * Ce qui se prouve ici, sur de vrais dépôts et de vraies commandes :
 *   1. les vérificateurs tournent L'UN APRÈS L'AUTRE, chacun sur les refs choisies ;
 *   2. un vérificateur qui ne couvre pas tout le lot trouve les AUTRES dépôts sur leur ref, dans le
 *      clone local de l'utilisateur, le temps de son run — puis ce clone est remis où il était ;
 *   3. un rouge arrête la suite : les étapes restantes sont « non lancées », et chacune se lance seule ;
 *   4. l'écran compose une préparation, la lance, et montre les verdicts ;
 *   5. « Se positionner » met les clones locaux sur les refs de la préparation — un tag en HEAD
 *      détachée —, et un dépôt sans clone local est une ligne en échec, pas un refus.
 */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const {
  startApp, poserIdentiteGit, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR, afficherMenusOptionnels,
} = require('./helpers/app');

const git = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'pipe' }).toString().trim();

/* Un dépôt « distant » : main, plus une branche qui porte un commit de plus. */
function depot(prefixe, branche) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `${prefixe}-`));
  git(d, 'init', '-q', '-b', 'main');
  poserIdentiteGit(d);
  fs.writeFileSync(path.join(d, 'f.txt'), 'main\n');
  git(d, 'add', '-A'); git(d, 'commit', '-qm', 'main');
  git(d, 'checkout', '-q', '-b', branche);
  fs.writeFileSync(path.join(d, 'f.txt'), `${branche}\n`);
  git(d, 'add', '-A'); git(d, 'commit', '-qm', branche);
  const sha = git(d, 'rev-parse', 'HEAD');
  git(d, 'checkout', '-q', 'main');
  return { dir: d, sha };
}

describe('Git → Vérificateur', () => {
  let app; let bin; let A; let B; let aId; let bId; let cloneB; let trace;

  before(async () => {
    app = await startApp();
    bin = fs.mkdtempSync(path.join(os.tmpdir(), 'pv-bin-'));
    A = depot('pv-a', 'develop');
    B = depot('pv-b', 'feature/b');
    await app.configure();
    aId = (await app.api('POST', '/api/repos', { project: 'grp/a', url: A.dir })).body.id;
    bId = (await app.api('POST', '/api/repos', { project: 'grp/b', url: B.dir })).body.id;
    // Le clone LOCAL de B, dans un répertoire local déclaré : c'est là que B sera mis sur sa ref.
    const racine = fs.mkdtempSync(path.join(os.tmpdir(), 'pv-racine-'));
    cloneB = path.join(racine, 'b');
    execFileSync('git', ['clone', '-q', B.dir, cloneB], { stdio: 'pipe' });
    assert.equal((await app.api('POST', '/api/local-roots', { path: racine })).status, 200);
    trace = path.join(bin, 'trace');
  });
  after(async () => { await app.stop(); });

  const script = (nom, corps) => {
    const p = path.join(bin, `${nom}.sh`);
    fs.writeFileSync(p, `#!/bin/sh\n${corps}\n`, { mode: 0o755 });
    return p;
  };
  async function verificateur(nom, corps, repoIds) {
    const r = await app.api('POST', '/api/verifiers', {
      name: nom, kind: 'commands', commands: [script(nom, corps)], timeout_s: 60, run_base: 0,
      repos: repoIds.map((id) => ({ repo_id: id, mode: 'worktree' })),
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body;
  }
  /* Jusqu'à ce que le dernier lancement n'ait plus rien en file, en cours ou en attente — puis que
     la file de jobs soit vide : c'est elle qui tient le verrou des vérifications. */
  async function attendreFin(planId) {
    for (let i = 0; i < 1200; i += 1) {
      const plan = (await app.api('GET', '/api/verif-plans')).body.find((p) => p.id === planId);
      const run = plan.runs[0];
      if (run && !run.steps.some((s) => ['queued', 'running', 'pending'].includes(s.etat))) {
        for (let j = 0; j < 600; j += 1) {
          const { body: st } = await app.api('GET', '/api/status');
          if (!st.running && !st.queued) break;
          await new Promise((r) => setTimeout(r, 50));
        }
        return (await app.api('GET', '/api/verif-plans')).body.find((p) => p.id === planId);
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('le lancement ne se termine pas');
  }

  test('en séquence, et un dépôt non couvert est mis sur sa ref dans le clone local, puis remis', async () => {
    // V1 ne couvre que A : pendant son run, il lit où est le clone local de B.
    const v1 = await verificateur('pv-v1', `git -C '${cloneB}' rev-parse HEAD > '${trace}'`, [aId]);
    const v2 = await verificateur('pv-v2', `date +%s%N >> '${trace}.v2'`, [aId, bId]);
    const cree = await app.api('POST', '/api/verif-plans', {
      name: 'Recette A + B',
      targets: [{ repo_id: aId, branch: 'develop' }, { repo_id: bId, branch: 'feature/b' }],
      verifier_ids: [v1.id, v2.id],
    });
    assert.equal(cree.status, 200, JSON.stringify(cree.body));
    assert.deepEqual(cree.body.verifiers.map((v) => v.name), ['pv-v1', 'pv-v2']);
    assert.equal(cree.body.name, 'Recette A + B');

    const lance = await app.api('POST', `/api/verif-plans/${cree.body.id}/run`);
    assert.equal(lance.status, 200, JSON.stringify(lance.body));
    assert.equal(lance.body.runs[0].steps[1].etat, 'pending', 'le second attend la fin du premier');

    const plan = await attendreFin(cree.body.id);
    const [e1, e2] = plan.runs[0].steps;
    assert.equal(e1.verification.verdict, 'verified_pass');
    assert.equal(e2.verification.verdict, 'verified_pass', 'le second est parti après le premier, vert');
    assert.ok(e2.verification.id > e1.verification.id);
    assert.equal(fs.readFileSync(trace, 'utf8').trim(), B.sha, 'pendant le run de V1, le clone local de B était sur feature/b');
    assert.equal(git(cloneB, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main', 'puis remis sur sa branche');

    const d1 = (await app.api('GET', `/api/verifications/${e1.verification.id}`)).body;
    assert.deepEqual(d1.targets.map((c) => [c.repo_id, c.branch, c.head_sha]), [[aId, 'develop', A.sha]], 'V1 vérifie A, sur develop');
    assert.match(d1.log_excerpt || '', /grp\/b \(non couvert par ce vérificateur\)/);
    assert.equal(d1.restore_error, null);
    const d2 = (await app.api('GET', `/api/verifications/${e2.verification.id}`)).body;
    assert.deepEqual(d2.targets.map((c) => c.head_sha).sort(), [A.sha, B.sha].sort(), 'V2 couvre les deux : chacun sur sa ref');
  });

  test('un rouge arrête la suite ; une étape non lancée se lance seule', async () => {
    const rouge = await verificateur('pv-rouge', 'exit 1', [aId]);
    const apres = await verificateur('pv-apres', 'exit 0', [aId]);
    const plan = (await app.api('POST', '/api/verif-plans', {
      name: 'Rouge puis vert', targets: [{ repo_id: aId, branch: 'develop' }], verifier_ids: [rouge.id, apres.id],
    })).body;
    await app.api('POST', `/api/verif-plans/${plan.id}/run`);
    let fin = await attendreFin(plan.id);
    assert.equal(fin.runs[0].steps[0].verification.verdict, 'verified_fail');
    assert.equal(fin.runs[0].steps[1].etat, 'not_run', 'la suite s’arrête au rouge');
    assert.equal(fin.runs[0].steps[1].verification, null);

    const seule = await app.api('POST', `/api/verif-plan-runs/${fin.runs[0].id}/steps/1/run`);
    assert.equal(seule.status, 200, JSON.stringify(seule.body));
    fin = await attendreFin(plan.id);
    assert.equal(fin.runs.length, 1, 'la même exécution, pas un nouveau lancement');
    assert.equal(fin.runs[0].steps[1].verification.verdict, 'verified_pass');
    // Une étape VERTE ne se relance pas à la main : c'est « Lancer » qui refait la séquence.
    assert.equal((await app.api('POST', `/api/verif-plan-runs/${fin.runs[0].id}/steps/1/run`)).status, 400);
    // Une étape ROUGE, si : une nouvelle vérification prend sa place, la suivante n'est pas touchée.
    const avantRouge = fin.runs[0].steps[0].verification.id;
    const relance = await app.api('POST', `/api/verif-plan-runs/${fin.runs[0].id}/steps/0/run`);
    assert.equal(relance.status, 200, JSON.stringify(relance.body));
    fin = await attendreFin(plan.id);
    assert.ok(fin.runs[0].steps[0].verification.id > avantRouge, 'une nouvelle vérification');
    assert.equal(fin.runs[0].steps[0].verification.verdict, 'verified_fail');
    assert.equal(fin.runs[0].steps[1].verification.verdict, 'verified_pass', 'la suivante garde son verdict');

    // Relancer : un second lancement, le premier passe à l'historique.
    await app.api('POST', `/api/verif-plans/${plan.id}/run`);
    fin = await attendreFin(plan.id);
    assert.equal(fin.runs.length, 2);
    assert.equal(fin.runs[1].steps[1].verification.verdict, 'verified_pass', 'l’historique garde le lancement précédent');
  });

  test('un vérificateur se lance seul : un nouveau lancement où lui seul part, hors séquence', async () => {
    const premier = await verificateur('pv-premier', `echo x >> '${trace}.premier'`, [aId]);
    const second = await verificateur('pv-second', 'exit 0', [aId]);
    const troisieme = await verificateur('pv-troisieme', `echo x >> '${trace}.premier'`, [aId]);
    const plan = (await app.api('POST', '/api/verif-plans', {
      name: 'Un par un', targets: [{ repo_id: aId, branch: 'develop' }], verifier_ids: [premier.id, second.id, troisieme.id],
    })).body;
    const r = await app.api('POST', `/api/verif-plans/${plan.id}/run`, { index: 1 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const fin = await attendreFin(plan.id);
    assert.deepEqual(fin.runs[0].steps.map((s) => s.etat), ['not_run', 'done', 'not_run'], 'ni avant, ni après');
    assert.equal(fin.runs[0].steps[1].verification.verdict, 'verified_pass');
    assert.equal(fs.existsSync(`${trace}.premier`), false, 'ni le premier ni le troisième n’ont tourné');
    assert.equal((await app.api('POST', `/api/verif-plans/${plan.id}/run`, { index: 3 })).status, 400, 'hors de la liste');
  });

  /* LA DERNIÈRE EXÉCUTION DE CHAQUE VÉRIFICATEUR, pas le seul dernier lancement : « Lancer seul » ouvre un
     lancement où les autres sont « non lancés », et la carte les disait jamais lancés. Chacun montre son
     dernier statut et sa date de lancement ; un vérificateur qui n'a jamais tourné le dit. */
  test('chaque vérificateur montre son dernier statut et sa date, tous lancements confondus', async (t) => {
    if (!navigateurDispo().dispo) { t.skip(MSG_NAVIGATEUR); return; }
    const un = await verificateur('pv-der-un', 'exit 0', [aId]);
    const deux = await verificateur('pv-der-deux', 'exit 1', [aId]);
    const trois = await verificateur('pv-der-trois', 'exit 0', [aId]);
    const plan = (await app.api('POST', '/api/verif-plans', {
      name: 'Dernières exécutions', targets: [{ repo_id: aId, branch: 'develop' }], verifier_ids: [un.id, deux.id, trois.id],
    })).body;
    assert.equal((await app.api('POST', `/api/verif-plans/${plan.id}/run`, { index: 0 })).status, 200);
    await attendreFin(plan.id);
    assert.equal((await app.api('POST', `/api/verif-plans/${plan.id}/run`, { index: 1 })).status, 200);
    const fin = await attendreFin(plan.id);
    assert.equal(fin.runs.length, 2);
    assert.deepEqual(fin.runs[0].steps.map((s) => s.etat), ['not_run', 'done', 'not_run'], 'le dernier lancement ne porte que le deuxième');
    assert.ok(fin.runs[1].steps[0].lance_at, 'une étape partie a sa date de lancement');
    assert.equal(fin.runs[0].steps[0].lance_at, null, 'une étape non lancée n’en a pas');
    const finie = fin.runs[1].steps[0];
    assert.ok(finie.termine_at && new Date(finie.termine_at) >= new Date(finie.lance_at), 'une étape finie a sa fin : sa durée se calcule');

    const nav = await lancerNavigateur();
    const page = await nav.newPage({ viewport: { width: 1400, height: 950 } });
    const erreurs = [];
    page.on('pageerror', (e) => erreurs.push(e.message));
    try {
      await afficherMenusOptionnels(page);
      await page.goto(app.base);
      await page.locator('nav button[data-tab="git"]').click();
      await page.locator('#tab-git .subnav [data-gsub="verif"]').click();
      const lignes = page.locator(`#planVerifList .pv-card[data-plan="${plan.id}"] .pv-courant .pv-row`);
      await lignes.first().waitFor();
      assert.equal(await lignes.count(), 3, 'une ligne par vérificateur, rien de plus');
      // Le premier a tourné dans le lancement d'AVANT : vert, avec sa date — plus « non lancé ».
      await lignes.nth(0).locator('.tag.verify.ok').waitFor();
      assert.equal(await lignes.nth(0).locator('.pv-date').count(), 1, 'la date du premier');
      assert.equal(await lignes.nth(1).locator('.pv-date').count(), 1, 'la date du deuxième');
      // Et la durée d'exécution de chacun, à côté de sa date.
      assert.match(await lignes.nth(0).locator('.pv-duree').innerText(), /\d+ s/);
      assert.match(await lignes.nth(1).locator('.pv-duree').innerText(), /\d+ s/);
      assert.equal(await lignes.nth(2).locator('.pv-duree').count(), 0, 'pas de durée sans exécution');
      assert.equal(await lignes.nth(1).locator('.tag.verify.ok').count(), 0, 'le deuxième est rouge');
      // Le troisième n'a jamais tourné : il le dit, sans date.
      assert.equal(await lignes.nth(2).locator('.pv-jamais').count(), 1);
      assert.equal(await lignes.nth(2).locator('.pv-date').count(), 0);
      assert.deepEqual(erreurs, []);
    } finally { await nav.close(); }
  });

  /* MASQUER, CHERCHER. Une préparation masquée sort de la liste et revient par « Afficher les masquées » ;
     la recherche porte sur le nom, les dépôts, les refs et les vérificateurs, et masque sans rien retirer. */
  test('masquer et afficher une préparation, et la retrouver par la recherche', async (t) => {
    if (!navigateurDispo().dispo) { t.skip(MSG_NAVIGATEUR); return; }
    const v = await verificateur('pv-cherche-zebre', 'exit 0', [aId]);
    const p = (await app.api('POST', '/api/verif-plans', { name: 'Recette du mardi', targets: [{ repo_id: aId, branch: 'develop' }], verifier_ids: [v.id] })).body;
    assert.equal(p.hidden, false, 'affichée à la création');
    assert.equal((await app.api('POST', '/api/verif-plans/99999/hidden', { hidden: true })).status, 400);

    const nav = await lancerNavigateur();
    const page = await nav.newPage({ viewport: { width: 1400, height: 950 } });
    const erreurs = [];
    page.on('pageerror', (e) => erreurs.push(e.message));
    try {
      await afficherMenusOptionnels(page);
      await page.goto(app.base);
      await page.evaluate(() => localStorage.removeItem('mergerie_pv_masquees'));
      await page.locator('nav button[data-tab="git"]').click();
      await page.locator('#tab-git .subnav [data-gsub="verif"]').click();
      const carte = page.locator(`#planVerifList .pv-card[data-plan="${p.id}"]`);
      await carte.waitFor();
      assert.equal(await page.locator('#planVerifMasqueesRow').isHidden(), true, 'rien de masqué : pas de case');

      // La recherche, par le nom d'un vérificateur : seule cette préparation reste.
      await page.locator('#planVerifFiltre').fill('ZEBRE');
      await page.waitForFunction((id) => [...document.querySelectorAll('#planVerifList .pv-card')].every((c) => c.dataset.plan === String(id)), p.id);
      await page.locator('#planVerifFiltre').fill('aucune-preparation-ne-porte-ce-nom');
      await page.locator('#planVerifList .empty').waitFor();
      await page.locator('#planVerifFiltre').fill('');
      await carte.waitFor();

      // Masquer : la carte sort de la liste, et le serveur le garde.
      await carte.locator('[data-pvhide]').click();
      await carte.waitFor({ state: 'detached' });
      assert.equal((await app.api('GET', '/api/verif-plans')).body.find((x) => x.id === p.id).hidden, true);
      assert.equal(await page.locator('#planVerifMasqueesN').innerText(), '1');

      // « Afficher les masquées » la rend, marquée ; le choix survit au rechargement.
      await page.locator('#planVerifMasquees').click();
      await carte.locator('.pv-tag-masquee').waitFor();
      await page.reload();
      await page.locator('nav button[data-tab="git"]').click();
      await page.locator('#tab-git .subnav [data-gsub="verif"]').click();
      await carte.locator('.pv-tag-masquee').waitFor();

      // Et le bouton de la carte l'affiche de nouveau pour de bon.
      await carte.locator('[data-pvhide]').click();
      await page.waitForFunction((id) => !document.querySelector(`#planVerifList .pv-card[data-plan="${id}"] .pv-tag-masquee`), p.id);
      assert.equal((await app.api('GET', '/api/verif-plans')).body.find((x) => x.id === p.id).hidden, false);
      assert.equal(await page.locator('#planVerifMasqueesRow').isHidden(), true);
      assert.deepEqual(erreurs, []);
    } finally { await nav.close(); }
  });

  test('une préparation se refuse sans dépôt, sans vérificateur, ou avec un vérificateur qui n’en couvre aucun', async () => {
    const seulB = await verificateur('pv-seul-b', 'exit 0', [bId]);
    const tente = (corps) => app.api('POST', '/api/verif-plans', { name: 'refusée', ...corps });
    const sansNom = await tente({ name: '  ', targets: [{ repo_id: bId, branch: 'main' }], verifier_ids: [seulB.id] });
    assert.equal(sansNom.status, 400, 'un nom est exigé');
    assert.match(sansNom.body.error, /nom/);
    assert.equal((await tente({ targets: [], verifier_ids: [seulB.id] })).status, 400);
    assert.equal((await tente({ targets: [{ repo_id: aId, branch: 'develop' }], verifier_ids: [] })).status, 400);
    const r = await tente({ targets: [{ repo_id: aId, branch: 'develop' }], verifier_ids: [seulB.id] });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /pv-seul-b/);
    assert.equal((await tente({ targets: [{ repo_id: aId, branch: '--upload-pack=x' }], verifier_ids: [seulB.id] })).status, 400, 'une ref qui serait une option');
  });

  test('le nom se change, et la liste est rangée par date de création, la plus récente d’abord', async () => {
    const v = await verificateur('pv-nom', 'exit 0', [aId]);
    const corps = { targets: [{ repo_id: aId, branch: 'develop' }], verifier_ids: [v.id] };
    const p = (await app.api('POST', '/api/verif-plans', { ...corps, name: 'zz provisoire' })).body;
    const renomme = await app.api('PUT', `/api/verif-plans/${p.id}`, { ...corps, name: 'Zzz nocturne' });
    assert.equal(renomme.status, 200, JSON.stringify(renomme.body));
    assert.equal(renomme.body.name, 'Zzz nocturne');
    const liste = (await app.api('GET', '/api/verif-plans')).body;
    assert.equal(liste[0].id, p.id, 'la dernière créée ouvre la liste, quel que soit son nom');
    const dates = liste.map((x) => x.created_at);
    assert.deepEqual(dates, [...dates].sort().reverse(), 'rangées par date de création décroissante');
  });

  test('un dépôt non couvert sans clone local arrête le run en le disant', async () => {
    const c = depot('pv-c', 'dev');
    const cId = (await app.api('POST', '/api/repos', { project: 'grp/c', url: c.dir })).body.id;
    const v = await verificateur('pv-sans-clone', 'exit 0', [aId]);
    const plan = (await app.api('POST', '/api/verif-plans', {
      name: 'Sans clone', targets: [{ repo_id: aId, branch: 'develop' }, { repo_id: cId, branch: 'dev' }], verifier_ids: [v.id],
    })).body;
    await app.api('POST', `/api/verif-plans/${plan.id}/run`);
    const fin = await attendreFin(plan.id);
    assert.equal(fin.runs[0].steps[0].verification.verdict, 'verify_error');
    const d = (await app.api('GET', `/api/verifications/${fin.runs[0].steps[0].verification.id}`)).body;
    assert.match(d.log_excerpt || '', /grp\/c n'a pas de clone/);
  });

  let planPos;
  test('« Se positionner » : chaque clone local sur la ref de la préparation, sans remise en place', async () => {
    git(B.dir, 'tag', 'v1-b', B.sha);
    const v = await verificateur('pv-pos', 'exit 0', [bId]);
    planPos = (await app.api('POST', '/api/verif-plans', {
      name: 'Positionner B', targets: [{ repo_id: aId, branch: 'develop' }, { repo_id: bId, tag: 'v1-b' }], verifier_ids: [v.id],
    })).body;
    const r = await app.api('POST', `/api/verif-plans/${planPos.id}/position`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const par = Object.fromEntries(r.body.results.map((x) => [x.project, x]));
    assert.equal(par['grp/a'].state, 'error', 'A n’a pas de clone local : une ligne en échec');
    assert.match(par['grp/a'].error, /grp\/a/);
    assert.equal(par['grp/b'].state, 'done');
    assert.equal(par['grp/b'].tag, 'v1-b');
    assert.equal(par['grp/b'].from, 'main');
    assert.deepEqual(r.body.counts, { done: 1, dirty: 0, failed: 1 });
    // Sur le disque : le tag, en HEAD détachée — et il y RESTE, c'est tout le propos.
    assert.equal(git(cloneB, 'rev-parse', 'HEAD'), B.sha);
    assert.equal(git(cloneB, 'rev-parse', '--abbrev-ref', 'HEAD'), 'HEAD', 'HEAD détachée');
    const encore = await app.api('POST', `/api/verif-plans/${planPos.id}/position`);
    assert.equal(encore.body.results.find((x) => x.project === 'grp/b').state, 'already', 'déjà en place : dit tel quel');

    // Une branche, avec une modification locale : positionné quand même, et rien n'est jeté.
    await app.api('PUT', `/api/verif-plans/${planPos.id}`, { name: 'Positionner B', targets: [{ repo_id: bId, branch: 'main' }], verifier_ids: [v.id] });
    fs.writeFileSync(path.join(cloneB, 'brouillon.txt'), 'note\n');
    const br = (await app.api('POST', `/api/verif-plans/${planPos.id}/position`)).body.results[0];
    assert.equal(br.state, 'done_dirty');
    assert.deepEqual(br.files.map((x) => x.file), ['brouillon.txt']);
    assert.equal(git(cloneB, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
    assert.ok(fs.existsSync(path.join(cloneB, 'brouillon.txt')));
    fs.rmSync(path.join(cloneB, 'brouillon.txt'));

    // Un tag qui n'existe pas : l'échec est dans le bilan, le clone ne bouge pas.
    await app.api('PUT', `/api/verif-plans/${planPos.id}`, { name: 'Positionner B', targets: [{ repo_id: bId, tag: 'v9-absent' }], verifier_ids: [v.id] });
    const absent = (await app.api('POST', `/api/verif-plans/${planPos.id}/position`)).body.results[0];
    assert.equal(absent.state, 'error');
    assert.match(absent.error, /v9-absent/);
    assert.equal(git(cloneB, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
    await app.api('PUT', `/api/verif-plans/${planPos.id}`, { name: 'Positionner B', targets: [{ repo_id: bId, tag: 'v1-b' }], verifier_ids: [v.id] });
    assert.equal((await app.api('POST', '/api/verif-plans/99999/position')).status, 400);
  });

  test('depuis l’écran : préparer, lancer, voir les verdicts', async (t) => {
    if (!navigateurDispo().dispo) { t.skip(MSG_NAVIGATEUR); return; }
    app.state.branches['grp/a'] = [
      { name: 'main', default: true, protected: false, merged: false, commit: { id: git(A.dir, 'rev-parse', 'main') } },
      { name: 'develop', default: false, protected: false, merged: false, commit: { id: A.sha } },
    ];
    const v = await verificateur('pv-ecran', 'exit 0', [aId]);
    const nav = await lancerNavigateur();
    const page = await nav.newPage({ viewport: { width: 1400, height: 950 } });
    const erreurs = [];
    page.on('pageerror', (e) => erreurs.push(e.message));
    try {
      await afficherMenusOptionnels(page);   // Git est un menu optionnel : masqué d'office
      await page.goto(app.base);
      await page.locator('nav button[data-tab="git"]').click();
      await page.locator('#tab-git .subnav [data-gsub="verif"]').click();
      // Des cartes des tests précédents, ou l'état vide si le test tourne seul.
      await page.waitForSelector('#planVerifList .pv-card, #planVerifList .empty');
      const avant = await page.locator('#planVerifList .pv-card').count();

      await page.locator('#planVerifNew').click();
      await page.waitForSelector('#planVerifModal:not([hidden]) .pv-repo-row');
      await page.locator('#planVerifName').fill('Recette écran');
      // Le filtre masque sans décocher ; on coche grp/a, sa branche par défaut arrive d'elle-même.
      await page.locator('#planVerifRepos .pv-search').fill('grp/a');
      assert.equal(await page.locator('#planVerifRepos .pv-repo-row[data-repo="' + bId + '"]').isHidden(), true);
      const ligne = page.locator(`#planVerifRepos .pv-repo-row[data-repo="${aId}"]`);
      await ligne.locator('.pv-pick').click();
      await page.waitForFunction((id) => (document.querySelector(`#planVerifRepos .pv-repo-row[data-repo="${id}"] .cb-search`) || {}).value === 'main', aId);
      // La branche se choisit dans le sélecteur à recherche.
      await ligne.locator('.cb-search').fill('dev');
      await page.locator('.combo-options:not([hidden]) .combo-opt', { hasText: 'develop' }).first().click();
      // Le vérificateur qui ne couvre que grp/b est grisé ; celui de l'écran se coche, rang 1.
      const ligneV = page.locator('#planVerifVerifiers .pv-verif-row', { hasText: 'pv-ecran' });
      await ligneV.locator('.pv-vpick').click();
      await page.waitForFunction(() => [...document.querySelectorAll('#planVerifVerifiers .pv-verif-row')]
        .some((l) => l.textContent.includes('pv-ecran') && l.querySelector('.pv-rang').textContent === '1.'));
      assert.equal(await page.locator('#planVerifVerifiers .pv-verif-row', { hasText: 'pv-seul-b' }).locator('.pv-vpick').isDisabled(), true);
      await page.locator('#planVerifSave').click();
      await page.waitForFunction((n) => document.querySelectorAll('#planVerifList .pv-card').length === n + 1, avant);

      const plan = (await app.api('GET', '/api/verif-plans')).body.find((x) => x.name === 'Recette écran');
      assert.deepEqual(plan.targets.map((c) => [c.repo_id, c.branch]), [[aId, 'develop']]);
      assert.deepEqual(plan.verifiers.map((x) => x.id), [v.id]);

      const carte = page.locator(`#planVerifList .pv-card[data-plan="${plan.id}"]`);
      assert.equal((await carte.locator('.pv-name').textContent()).trim(), 'Recette écran', 'la carte porte le nom');
      // Les dépôts : un tableau Dépôt · Branche, replié derrière leur nombre ; « Copier » le met au presse-papiers.
      const depots = carte.locator('details.pv-depots');
      assert.equal(await depots.evaluate((d) => d.open), false, 'replié par défaut');
      assert.equal((await depots.locator('summary').textContent()).trim(), '1 projet');
      await depots.locator('summary').click();
      assert.deepEqual(await depots.locator('thead th').allTextContents(), ['Dépôt', 'Branche']);
      assert.deepEqual((await depots.locator('tbody td').allInnerTexts()).map((x) => x.trim()), ['grp/a', 'develop']);
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: app.base });
      await depots.locator('[data-pvcopy]').click();
      // Une boucle côté test : `waitForFunction` ne sait pas attendre un prédicat asynchrone.
      let colle = '';
      for (let i = 0; i < 50 && colle !== 'Dépôt\tBranche\ngrp/a\tdevelop'; i++) {
        colle = await page.evaluate(() => navigator.clipboard.readText());
        if (colle !== 'Dépôt\tBranche\ngrp/a\tdevelop') await new Promise((r) => setTimeout(r, 100));
      }
      assert.equal(colle, 'Dépôt\tBranche\ngrp/a\tdevelop', 'le tableau, en texte tabulé');
      // Modifier rouvre la modale sur ce nom.
      await carte.locator('[data-pvedit]').click();
      await page.waitForFunction(() => document.querySelector('#planVerifName').value === 'Recette écran');
      await page.locator('#planVerifCancel').click();
      await carte.locator('[data-pvrun]').click();
      // Le verdict arrive sur la carte, sans recharger : l'écran relit tant que ça tourne.
      await carte.locator('.pv-step .tag.verify.ok').waitFor();
      assert.equal(await carte.locator('details.pv-depots').evaluate((d) => d.open), true, 'la relecture ne referme pas le tableau');
      assert.equal(await carte.locator('[data-pvstep]').count(), 0, 'une étape verte n’a pas de bouton');
      // Chaque vérificateur de la préparation a son propre « Lancer » : un nouveau lancement.
      await carte.locator('[data-pvone]').waitFor({ state: 'visible' });
      await page.waitForFunction((id) => !document.querySelector(`.pv-card[data-plan="${id}"] [data-pvone]`).disabled, plan.id);
      await carte.locator('[data-pvone]').click();
      assert.equal((await attendreFin(plan.id)).runs.length, 2, 'lancé seul depuis l’écran');

      // Une étape rouge porte « Relancer » ; le clic lance une nouvelle vérification de cette étape.
      const rouge = (await app.api('GET', '/api/verif-plans')).body.find((x) => x.name === 'Rouge puis vert');
      const etape = page.locator(`#planVerifList .pv-card[data-plan="${rouge.id}"] .pv-run`).first().locator('.pv-step').first();
      const idRouge = rouge.runs[0].steps[0].verification.id;
      await etape.locator('[data-pvstep]', { hasText: 'Relancer' }).click();
      await attendreFin(rouge.id);
      const apres = (await app.api('GET', '/api/verif-plans')).body.find((x) => x.id === rouge.id).runs[0].steps[0].verification.id;
      assert.ok(apres > idRouge, 'relancée depuis l’écran');

      // « Se positionner » sur la carte : le bilan s'y affiche, et le clone local est sur le tag.
      const cartePos = page.locator(`#planVerifList .pv-card[data-plan="${planPos.id}"]`);
      await cartePos.locator('[data-pvpos]').click();
      await cartePos.locator('.pv-pos tbody tr').waitFor();
      assert.match(await cartePos.locator('.pv-pos tbody tr').innerText(), /grp\/b\s+v1-b Tag\s+positionné/);
      assert.equal(git(cloneB, 'rev-parse', 'HEAD'), B.sha);
      await cartePos.locator('[data-pvposclose]').click();
      await cartePos.locator('.pv-pos').waitFor({ state: 'detached' });
      git(cloneB, 'checkout', '-q', 'main');
      assert.equal(erreurs.length, 0, `aucune erreur JS : ${erreurs.join(' | ')}`);
    } finally { await nav.close(); }
  });
});
