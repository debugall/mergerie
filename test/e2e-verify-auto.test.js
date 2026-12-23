'use strict';
/* VÉRIFICATEURS AUTOMATIQUES : la batterie part toute seule sur une nouvelle merge request.
 *
 * Le geste manquant n'était pas la vérification — elle existe et fonctionne — mais son
 * DÉCLENCHEMENT : il fallait cliquer, donc y penser, donc avoir vu passer la MR. Une case sur
 * le vérificateur, et la découverte s'en charge.
 *
 * Ce que ce fichier surveille tient en trois points, et ce sont les trois qui coûtent cher :
 * seule une MR NOUVELLE déclenche (sinon chaque synchronisation relance la batterie sur tout
 * le monde), le PLAFOND tient (quinze MR un lundi matin sature la machine pour une heure), et
 * ce qu'il écarte se DIT (un plafond silencieux se lit comme « tout a été vérifié »).
 */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { startApp, poserIdentiteGit } = require('./helpers/app');

// Un dépôt git réel : la vérification monte de vrais worktrees sur de vrais commits.
function depot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-remote-'));
  const g = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
  g('init', '-q', '-b', 'main');
  poserIdentiteGit(dir);
  fs.writeFileSync(path.join(dir, 'a.txt'), 'base\n');
  g('add', '-A'); g('commit', '-qm', 'base');
  g('checkout', '-q', '-b', 'feature/x');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'tête\n');
  g('add', '-A'); g('commit', '-qm', 'tête');
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir }).toString().trim();
  g('checkout', '-q', 'main');
  return { dir, head };
}

describe('Vérificateurs automatiques sur les nouvelles MR', () => {
  let app; let repoId; let d; let script;

  const mrApi = (iid) => ({
    iid, title: `MR ${iid}`, state: 'opened', source_branch: 'feature/x', target_branch: 'main',
    web_url: `https://gitlab.test/grp/app/-/merge_requests/${iid}`,
    sha: d.head, created_at: new Date().toISOString(),
    // L'utilisateur du faux GitLab : par défaut, seules SES merge requests partent toutes seules.
    author: { name: 'Testeur', username: 'testeur' },
  });
  const verifications = () => app.db.prepare('SELECT * FROM verification ORDER BY id').all();

  before(async () => {
    app = await startApp();
    d = depot();
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-bin-'));
    script = path.join(bin, 'v.sh');
    fs.writeFileSync(script, '#!/bin/sh\ncat > /dev/null\necho \'{"version":1,"status":"pass"}\'\n');
    fs.chmodSync(script, 0o755);

    await app.configure({ clone_path: fs.mkdtempSync(path.join(os.tmpdir(), 'auto-clones-')) });
    app.state.projects = [{ id: 1, path_with_namespace: 'grp/app', http_url_to_repo: d.dir }];
    repoId = (await app.api('POST', '/api/repos', { project: 'grp/app', url: d.dir })).body.id;
  });
  /* ON VIDE LA FILE AVANT DE COUPER. Ces tests mettent de vraies vérifications en attente :
     arrêter le serveur pendant qu'elles montent des worktrees laisse des processus git
     derrière, et le fichier de test ne rend jamais la main. Borné : si ça ne se vide pas, on
     coupe quand même — un test qui traîne vaut mieux qu'une suite bloquée. */
  after(async () => {
    for (let i = 0; i < 200; i += 1) {
      const { body } = await app.api('GET', '/api/status');
      if (!body.running && !body.queued) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    await app.stop();
  });

  const poserVerificateur = (nom, auto) => app.api('POST', '/api/verifiers', {
    name: nom, kind: 'commands', commands: [script], timeout_s: 60, run_base: false, auto_on_mr: auto ? 1 : 0,
    repos: [{ repo_id: repoId, mode: 'worktree' }],
  });

  /* La case doit franchir l'aller-retour complet : envoyée, écrite, relue. Un réglage accepté
     mais jamais rendu s'affiche décoché au rechargement, et le premier « Enregistrer » l'efface. */
  test('la case « automatique » s’enregistre et se relit', async () => {
    const { body: v } = await poserVerificateur('auto-1', true);
    assert.equal(v.auto_on_mr, 1);
    const relu = (await app.api('GET', '/api/verifiers')).body.find((x) => x.id === v.id);
    assert.equal(relu.auto_on_mr, 1, 'la liste rend l’option — c’est elle que l’écran affiche');

    const { body: modifie } = await app.api('PUT', `/api/verifiers/${v.id}`, { auto_on_mr: 0 });
    assert.equal(modifie.auto_on_mr, 0, 'et elle se décoche');
    await app.api('PUT', `/api/verifiers/${v.id}`, { auto_on_mr: 1 });
  });

  test('une MR nouvelle déclenche le vérificateur qui couvre son dépôt', async () => {
    app.state.mrs['grp/app'] = [mrApi(10)];
    const { body: r } = await app.api('POST', '/api/discover');
    assert.equal(r.created, 1);
    assert.equal(r.auto_verify.lancees, 1, 'la découverte dit ce qu’elle a lancé');

    const v = verifications();
    assert.equal(v.length, 1, 'une vérification est en file');
    const cibles = JSON.parse(v[0].targets_json);
    assert.equal(cibles[0].repo_id, repoId);
    assert.ok(cibles[0].mr_id, 'elle porte bien la MR découverte');
  });

  /* LE POINT QUI COÛTE LE PLUS CHER SI ON SE TROMPE. Une MR déjà connue est revue à chaque
     découverte : la relancer à chaque fois ferait tourner la batterie sur tout le monde en
     permanence, sans que personne ne comprenne pourquoi la machine rame. */
  test('la même MR redécouverte ne relance rien', async () => {
    const avant = verifications().length;
    const { body: r } = await app.api('POST', '/api/discover');
    assert.equal(r.created, 0, 'rien de neuf');
    assert.equal(r.auto_verify.lancees, 0);
    assert.equal(verifications().length, avant, 'aucune vérification de plus');
  });

  test('un vérificateur non coché ne part pas tout seul', async () => {
    await poserVerificateur('manuel', false);
    const avant = verifications().length;
    app.state.mrs['grp/app'] = [mrApi(10), mrApi(11)];
    const { body: r } = await app.api('POST', '/api/discover');
    assert.equal(r.auto_verify.lancees, 1, 'seul l’automatique part — le manuel attend son clic');
    assert.equal(verifications().length, avant + 1);
  });

  /* LE PLAFOND, ET CE QU'IL DIT. Quinze batteries fonctionnelles saturent la machine pour une
     heure ; mais un plafond qui se tait se lit comme « tout a été vérifié ». */
  test('au-delà du plafond, rien ne part de plus — et la découverte le dit', async () => {
    const avant = verifications().length;
    app.state.mrs['grp/app'] = Array.from({ length: 12 }, (_, i) => mrApi(100 + i));
    const { body: r } = await app.api('POST', '/api/discover');
    assert.equal(r.created, 12, 'les douze MR sont bien enregistrées : le plafond ne porte que sur les vérifications');

    assert.equal(r.auto_verify.lancees, 5, 'cinq au maximum par tour de découverte');
    assert.equal(r.auto_verify.plafonnees, 7, '…et les sept autres sont comptées, pas oubliées');
    assert.equal(verifications().length, avant + 5);
  });

  /* LE PLAFOND SE RÈGLE. Cinq est un défaut, pas une vérité : il dépend de la machine et de la
     durée des suites. Et `0` doit vouloir dire « sans limite » — sinon il se lirait comme
     « aucune vérification », ce qui est exactement l'inverse. */
  test('le plafond vient des réglages, et 0 signifie « sans limite »', async () => {
    await app.api('PUT', '/api/config', { verif_auto_max: 2 });
    let avant = verifications().length;
    app.state.mrs['grp/app'] = Array.from({ length: 6 }, (_, i) => mrApi(300 + i));
    let { body: r } = await app.api('POST', '/api/discover');
    assert.equal(r.auto_verify.lancees, 2, 'le réglage prime sur le défaut');
    assert.equal(r.auto_verify.plafonnees, 4);
    assert.equal(verifications().length, avant + 2);

    await app.api('PUT', '/api/config', { verif_auto_max: 0 });
    avant = verifications().length;
    app.state.mrs['grp/app'] = Array.from({ length: 6 }, (_, i) => mrApi(400 + i));
    ({ body: r } = await app.api('POST', '/api/discover'));
    assert.equal(r.auto_verify.plafonnees, 0, '0 = aucune limite, rien n’est écarté');
    assert.equal(verifications().length, avant + 6);

    await app.api('PUT', '/api/config', { verif_auto_max: 5 });   // on rend l'état aux suivants
  });

  /* LE CODE DE QUI S'EXÉCUTE ICI SANS UN CLIC. Une vérification lance les commandes du projet
     sur la branche : c'est le code de son auteur qui tourne sur ce poste. Par défaut, seulement
     le mien — reconnu par l'identifiant, pas par le nom affiché, qu'on imite en deux clics.
     Brouillon et fork ne partent jamais tout seuls, même « tous les auteurs » coché. */
  test('l’auteur, le brouillon et le fork décident de ce qui part tout seul', async () => {
    const lancees = async (mrs) => {
      app.state.mrs['grp/app'] = mrs;
      return (await app.api('POST', '/api/discover')).body.auto_verify.lancees;
    };
    const autre = { ...mrApi(501), author: { name: 'Testeur', username: 'imposteur' } };
    assert.equal(await lancees([autre]), 0, 'un autre auteur qui prend mon nom affiché ne passe pas');

    const reglage = await app.api('PUT', '/api/config', { verif_auto_authors: 'all' });
    assert.equal(reglage.status, 200, reglage.text);
    assert.equal((await app.api('GET', '/api/config')).body.verif_auto_authors, 'all', 'le choix se relit');
    assert.equal(await lancees([{ ...mrApi(502), author: { name: 'B', username: 'b' } }]), 1, '« tous les auteurs » : choisi, il part');

    assert.equal(await lancees([{ ...mrApi(503), draft: true }]), 0, 'un brouillon attend son clic');
    assert.equal(await lancees([{ ...mrApi(504), source_project_id: 99, target_project_id: 1 }]), 0,
      'le code d’un fork ne s’exécute pas sans qu’on le veuille');
    assert.equal(await lancees([{ ...mrApi(505), source_project_id: null }]), 0,
      'une origine inconnue non plus : fermé par défaut');

    await app.api('PUT', '/api/config', { verif_auto_authors: 'mine' });
  });

  /* UN RUN PARTI TOUT SEUL NE VOIT PAS LE VRAI HOME : ni ~/.ssh, ni ~/.npmrc, ni ~/.aws à portée
     du code de la branche. On lit le HOME que la commande a reçu, une fois le run terminé. */
  test('une vérification automatique tourne avec un HOME jetable', async () => {
    const marque = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'home-vu-')), 'home.txt');
    const espion = path.join(path.dirname(script), 'home.sh');
    fs.writeFileSync(espion, `#!/bin/sh\necho "$HOME" > ${marque}\n`);
    fs.chmodSync(espion, 0o755);
    const { body: v } = await app.api('POST', '/api/verifiers', {
      name: 'espion-home', kind: 'commands', commands: [espion], run_base: false, auto_on_mr: 1,
      repos: [{ repo_id: repoId, mode: 'worktree' }],
    });
    app.state.mrs['grp/app'] = [mrApi(800)];
    await app.api('POST', '/api/discover');
    const fin = Date.now() + 60000;
    while (!fs.existsSync(marque) && Date.now() < fin) await new Promise((r) => setTimeout(r, 100));
    const vu = fs.readFileSync(marque, 'utf8').trim();
    assert.notEqual(vu, os.homedir(), 'pas le vrai HOME');
    assert.match(vu, /verif-home-/, `un dossier jetable : ${vu}`);
    await app.api('PUT', `/api/verifiers/${v.id}`, { auto_on_mr: 0 });
  });

  /* RELANCER QUAND LE VERDICT SE PÉRIME. Un vert rendu sur des commits qui ne sont plus les
     derniers ne vaut rien. Mais c'est un appétit DIFFÉRENT de « vérifier à l'arrivée » : sur
     une branche qui bouge dix fois par jour, ça fait dix batteries. D'où deux cases. */
  test('une MR qui reçoit de nouveaux commits relance le vérificateur qui le demande', async () => {
    await app.api('POST', '/api/verifiers', {
      name: 'sur-peremption', kind: 'commands', commands: [script], run_base: false,
      auto_on_stale: 1, repos: [{ repo_id: repoId, mode: 'worktree' }],
    });
    // Une MR NOUVELLE ne le concerne pas : il n'a que la case « périmée ».
    app.state.mrs['grp/app'] = [mrApi(700)];
    let { body: r } = await app.api('POST', '/api/discover');
    assert.equal(r.auto_verify_stale.lancees, 0, 'à l’arrivée, ce vérificateur-là ne bouge pas');

    // Même SHA : rien ne se périme, donc rien ne repart.
    ({ body: r } = await app.api('POST', '/api/discover'));
    assert.equal(r.auto_verify_stale.lancees, 0, 'une MR qui ne bouge pas ne relance rien');

    // Le SHA change : le verdict rendu ne vaut plus rien, la vérification repart.
    const avant = verifications().length;
    app.state.mrs['grp/app'] = [{ ...mrApi(700), sha: 'ffffffffffffffffffffffffffffffffffffffff' }];
    ({ body: r } = await app.api('POST', '/api/discover'));
    assert.equal(r.auto_verify_stale.lancees, 1, 'le SHA a bougé : on revérifie');
    assert.equal(verifications().length, avant + 1);
  });

  /* UN VÉRIFICATEUR NE PART QUE SUR LES DÉPÔTS QU'IL COUVRE. Déclarer un dépôt, c'est dire
     « je sais le tester » : lancer une batterie sur un dépôt qu'elle ne connaît pas produirait
     un rouge qui ne veut rien dire, et le pire moment pour le découvrir est en automatique. */
  test('une MR d’un dépôt non couvert ne déclenche rien', async () => {
    const autre = depot();
    app.state.projects.push({ id: 2, path_with_namespace: 'grp/autre', http_url_to_repo: autre.dir });
    await app.api('POST', '/api/repos', { project: 'grp/autre', url: autre.dir });
    app.state.mrs['grp/autre'] = [{
      iid: 900, title: 'Ailleurs', state: 'opened', source_branch: 'feature/x', target_branch: 'main',
      web_url: 'https://gitlab.test/grp/autre/-/merge_requests/900',
      sha: autre.head, created_at: new Date().toISOString(), author: { name: 'B' },
    }];
    // Le vérificateur automatique existant ne couvre que `grp/app`.
    await app.api('PUT', `/api/verifiers/${(await app.api('GET', '/api/verifiers')).body[0].id}`, { auto_on_mr: 1 });
    app.state.mrs['grp/app'] = [];

    const avant = verifications().length;
    const { body: r } = await app.api('POST', '/api/discover');
    assert.equal(r.created, 1, 'la MR de l’autre dépôt est bien découverte');
    assert.equal(r.auto_verify.lancees, 0, '…mais aucune batterie ne part sur un dépôt non couvert');
    assert.equal(verifications().length, avant);
  });

  /* LA ROUTE DE LA MODALE. Depuis que des vérificateurs partent tout seuls, une MR peut en
     avoir plusieurs : le badge n'en montre qu'un. La liste doit donc rendre UN bloc par
     vérificateur — et le plus récent de chacun, pas trois passages du même. */
  test('la MR expose le résultat de CHAQUE vérificateur, le plus récent de chacun', async () => {
    const mr = (await app.api('GET', '/api/mrs')).body.find((m) => m.iid === 10);
    const cible = JSON.stringify([{ repo_id: repoId, mr_id: mr.id, head_sha: d.head, branch: 'feature/x', mode: 'worktree' }]);
    const ins = app.db.prepare(`INSERT INTO verification
      (verifier_id, verifier_name, status, verdict, targets_json, head_run_json, created_at)
      VALUES (?, ?, 'done', ?, ?, ?, ?)`);
    const run = JSON.stringify({ status: 'pass', commands: [{ command: 'npm test', code: 0, duration_ms: 12, output_tail: 'ok' }] });
    // Les identifiants viennent de vrais vérificateurs : la table porte une clé étrangère.
    const idA = (await poserVerificateur('batterie A', false)).body.id;
    const idB = (await poserVerificateur('batterie B', false)).body.id;
    ins.run(idA, 'batterie A', 'verified_pass', cible, run, 'now');
    ins.run(idB, 'batterie B', 'verified_fail', cible, run, 'now');
    ins.run(idA, 'batterie A', 'verified_fail', cible, run, 'now');   // passage PLUS RÉCENT de A

    const { body: liste } = await app.api('GET', `/api/mrs/${mr.id}/verifications`);
    const noms = liste.map((v) => v.verifier_name);
    assert.equal(new Set(noms).size, noms.length, 'un seul bloc par vérificateur');
    const a = liste.find((v) => v.verifier_name === 'batterie A');
    assert.equal(a.verdict, 'verified_fail', 'et c’est le passage le plus RÉCENT qui est rendu');
    assert.ok(a.head_run.commands.length, 'les commandes et leurs sorties voyagent avec — c’est ce que la modale affiche');
  });

  test('une MR sans vérification rend une liste vide plutôt qu’une erreur', async () => {
    // Choisie sur les FAITS : une MR qu'aucune vérification ne cite. L'ordre des tests
    // précédents ne décide donc pas de celle-ci.
    const citees = new Set();
    for (const v of verifications()) {
      try { for (const c of JSON.parse(v.targets_json || '[]')) citees.add(c.mr_id); } catch { /* illisible */ }
    }
    const vierge = (await app.api('GET', '/api/mrs')).body.find((m) => !citees.has(m.id));
    assert.ok(vierge, 'le décor doit comporter au moins une MR jamais vérifiée');
    const { status, body } = await app.api('GET', `/api/mrs/${vierge.id}/verifications`);
    assert.equal(status, 200);
    assert.deepEqual(body, []);
  });

  /* Sans vérificateur automatique, la découverte doit se comporter EXACTEMENT comme avant :
     c'est le chemin le plus emprunté de l'outil, une régression y coûterait cher. */
  test('sans aucun vérificateur automatique, la découverte ne change pas', async () => {
    for (const v of (await app.api('GET', '/api/verifiers')).body) {
      await app.api('PUT', `/api/verifiers/${v.id}`, { auto_on_mr: 0 });
    }
    const avant = verifications().length;
    app.state.mrs['grp/app'] = [mrApi(200)];
    const { body: r } = await app.api('POST', '/api/discover');
    assert.equal(r.created, 1);
    /* `services_arretes` est arrivé avec le pré-vol Docker : une vérification automatique ne
       part plus quand les services du répertoire « in place » sont à l'arrêt — un run les
       aurait comptés comme des tests cassés. Ici, il n'y a rien à lancer : le compte est à zéro
       comme les autres. */
    assert.deepEqual(r.auto_verify, { lancees: 0, ignorees: 0, plafonnees: 0, services_arretes: 0 });
    assert.equal(verifications().length, avant, 'aucune vérification créée');
  });

  /* A28 — LE PRÉ-VOL DES SERVICES. L'état des services compose d'un répertoire est le service `docker.dirState` du plugin Docker : sans lui (absent ou
     désactivé), il n'y a rien à dire et la vérification part ; avec lui, des services arrêtés la retiennent ; un plugin qui échoue ne bloque rien. */
  test('le pré-vol passe par le service docker.dirState du plugin, et ne bloque que sur une certitude', async () => {
    const { servicesPretsPour } = require('../src/app/lib/decouverte');
    const repoId = app.db.prepare('SELECT id FROM repo ORDER BY id LIMIT 1').get().id;
    const vid = app.db.prepare("INSERT INTO verifier (name, command, created_at) VALUES ('pre-vol', '', datetime('now'))").run().lastInsertRowid;
    app.db.prepare("INSERT INTO verifier_repo (verifier_id, repo_id, mode, workdir, checkout_allowed) VALUES (?, ?, 'in_place', '/chantier/compose', 1)").run(vid, repoId);
    const v = { id: vid, name: 'pre-vol' };
    const dits = [];
    const log = (m) => dits.push(m);

    assert.equal(await servicesPretsPour(v, log), true, 'sans le service, on lance comme avant');
    const registre = require('../src/plugins/registre');
    registre.registerService('coeur', 'docker.dirState', async ({ dir }) => ({ found: true, dir, project: 'chantier', services: [{ name: 'db', state: 'exited' }, { name: 'api', state: 'running' }] }));
    assert.equal(await servicesPretsPour(v, log), false, 'des services déclarés et arrêtés retiennent la vérification');
    assert.match(dits.join('\n'), /db/);
    assert.ok(!/api/.test(dits.join('\n')), 'seul ce qui est arrêté est nommé');
    registre.oublier('coeur');
    registre.registerService('coeur', 'docker.dirState', async () => ({ found: true, project: 'chantier', services: [{ name: 'db', state: 'running' }] }));
    assert.equal(await servicesPretsPour(v, log), true, 'tout tourne : on lance');
    registre.oublier('coeur');
    registre.registerService('coeur', 'docker.dirState', async () => { throw new Error('plugin en panne'); });
    assert.equal(await servicesPretsPour(v, log), true, 'un plugin qui échoue est une incertitude : on lance');
    registre.oublier('coeur');
  });
});
