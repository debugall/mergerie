'use strict';
/* Parité GitHub, de bout en bout.

   Même exigence que pour GitLab : on parle au VRAI client (src/github.js) via un faux
   serveur GitHub, sur de VRAIS dépôts git locaux. Ce fichier est le filet qui garantit
   qu'une refonte du dispatch de forge (src/forge.js) ne casse aucune fonctionnalité :
   configuration, ajout en masse, découverte, review, commentaires, merge, session de
   dev jusqu'à la PR, onglet Git — et la cohabitation des deux forges. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startApp, makeRemoteRepo, waitForJobs } = require('./helpers/app');

const PROJECT = 'acme/webapp';

describe('GitHub de bout en bout', () => {
  let app; let repo; let repoId; let mrId;

  before(async () => {
    app = await startApp();
    repo = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'remote-gh-')));

    // Dépôt GitHub côté faux serveur : la PR pointe sur les vraies branches locales.
    app.ghState.repos = [
      { id: 1, full_name: PROJECT, clone_url: repo.url, ssh_url: repo.url, default_branch: 'main' },
      { id: 2, full_name: 'acme/tools', clone_url: 'https://github.test/acme/tools.git', ssh_url: '', default_branch: 'main' },
    ];
    app.ghState.branches[PROJECT] = [
      { name: 'main', protected: true, commit: { sha: repo.mainSha, commit: { committer: { date: '2026-01-01T00:00:00Z' }, author: { name: 'Testeur' } } } },
      { name: repo.branch, protected: false, commit: { sha: repo.branchSha, commit: { committer: { date: '2026-02-01T00:00:00Z' }, author: { name: 'Testeur' } } } },
    ];
    app.ghState.pulls[PROJECT] = [{
      number: 42, title: 'Ajout de b [PROJ-100]', state: 'open', merged: false, merged_at: null,
      /* `repo` sur les deux côtés : une pull request du dépôt lui-même, pas d'un fork — c'est
         ce qui autorise la comparaison `base...head` (le retard) et la vérification automatique. */
      head: { ref: repo.branch, sha: repo.branchSha, repo: { full_name: PROJECT } },
      base: { ref: 'main', sha: repo.mainSha, repo: { full_name: PROJECT } },
      html_url: `https://github.test/${PROJECT}/pull/42`,
      created_at: new Date().toISOString(), user: { login: 'alice' },
    }];
    app.ghState.files[`${PROJECT}#42`] = [
      { filename: 'src/app.js' }, { filename: 'db/migration.sql' },
    ];
    app.ghState.commits[PROJECT] = [{
      sha: repo.branchSha,
      commit: { message: 'feat: ajoute b\n\ndétail', author: { name: 'Testeur' }, committer: { date: '2026-02-01T00:00:00Z' } },
      html_url: `https://github.test/${PROJECT}/commit/${repo.branchSha}`,
    }];

    await app.configure();          // GitLab (dépôt mixte du dernier test)
    await app.configureGithub();    // GitHub
  });

  after(async () => { await app.stop(); });

  /* ---------- Configuration ---------- */

  test('le token GitHub est masqué en lecture et jamais écrasé par le masque', async () => {
    const read = await app.api('GET', '/api/config');
    assert.equal(read.body.github_token, '***', 'jamais renvoyé en clair');
    assert.equal(read.body.github_url, app.githubUrl);

    // Renvoyer le masque (cas nominal du formulaire) ne doit RIEN écraser.
    await app.api('PUT', '/api/config', { github_token: '***', github_url: app.githubUrl });
    const after = await app.api('POST', '/api/github/test', {});
    assert.equal(after.status, 200);
    assert.equal(after.body.login, 'testeur', 'le token en base est toujours valide');
  });

  test('URL et token GitHub survivent à un aller-retour complet du formulaire', async () => {
    // Régression : les champs du formulaire de réglages sont enregistrés via une liste
    // blanche (CONFIG_FIELDS côté front). Un champ oublié s'affiche, se saisit… et n'est
    // jamais persisté. On rejoue donc ce que fait le formulaire : PUT de TOUS les champs
    // (secrets masqués compris), puis relecture.
    const before = (await app.api('GET', '/api/config')).body;
    await app.api('PUT', '/api/config', {
      ...before,                       // le front renvoie l'ensemble du formulaire
      github_url: 'https://github.mon-entreprise.fr',
      github_token: 'ghp_nouveau_token',
      access_token: '***',             // masques non touchés : ne doivent rien écraser
      jira_token: '***',
    });
    const after = (await app.api('GET', '/api/config')).body;
    assert.equal(after.github_url, 'https://github.mon-entreprise.fr', 'URL GitHub persistée');
    assert.equal(after.github_token, '***', 'token persisté (et masqué en lecture)');
    assert.equal(after.gitlab_url, before.gitlab_url, 'les autres réglages sont intacts');

    // Le token réellement stocké est bien le nouveau : un test avec le masque l'utilise.
    const withNew = await app.api('POST', '/api/github/test', {});
    assert.equal(withNew.status, 400, 'le nouveau token (factice) est refusé par la forge');

    // On remet la vraie connexion de test pour la suite du fichier.
    await app.configureGithub();
    assert.equal((await app.api('POST', '/api/github/test', {})).body.login, 'testeur');
  });

  test('POST /api/github/test valide la connexion et remonte une erreur claire', async () => {
    const ok = await app.api('POST', '/api/github/test', { github_token: app.ghState.token });
    assert.equal(ok.body.login, 'testeur');

    const bad = await app.api('POST', '/api/github/test', { github_token: 'mauvais-token' });
    assert.equal(bad.status, 400);
    assert.match(bad.body.error, /401/, 'le statut HTTP est remonté à l’utilisateur');
  });

  test('GET /api/status expose githubConfigured (pilote l’UI)', async () => {
    const { body } = await app.api('GET', '/api/status');
    assert.equal(body.githubConfigured, true);
  });

  /* ---------- Ajout en masse ---------- */

  test('GET /api/github/projects suit la pagination par header Link', async () => {
    // Le mock sert 1 dépôt par page : sans suivi du header Link, on n'en verrait qu'un.
    assert.equal(app.ghState.perPage, 1, 'le mock force la pagination');
    const { body } = await app.api('GET', '/api/github/projects');
    assert.deepEqual(body.map((p) => p.project).sort(), ['acme/tools', PROJECT]);
    assert.ok(app.ghState.sawUserAgent, 'le client envoie un User-Agent (403 sinon)');
  });

  test('POST /api/repos/bulk ajoute des dépôts GitHub et dédoublonne', async () => {
    const first = await app.api('POST', '/api/repos/bulk', {
      forge: 'github', projects: [{ project: PROJECT, url: repo.url }], branch_pattern: '',
    });
    assert.deepEqual(first.body, { added: 1, skipped: 0 });

    const again = await app.api('POST', '/api/repos/bulk', {
      forge: 'github', projects: [{ project: PROJECT, url: repo.url }],
    });
    assert.deepEqual(again.body, { added: 0, skipped: 1 }, 'doublon ignoré');

    const rows = (await app.api('GET', '/api/repos')).body;
    const gh = rows.find((r) => r.project === PROJECT);
    repoId = gh.id;
    assert.equal(gh.forge, 'github', 'la forge est persistée et exposée');
  });

  test('un dépôt homonyme sur GitLab coexiste avec celui de GitHub', async () => {
    const r = await app.api('POST', '/api/repos/bulk', {
      forge: 'gitlab', projects: [{ project: PROJECT, url: `https://gitlab.test/${PROJECT}.git` }],
    });
    assert.deepEqual(r.body, { added: 1, skipped: 0 }, 'unicité par couple (forge, projet)');
    const rows = (await app.api('GET', '/api/repos')).body.filter((x) => x.project === PROJECT);
    assert.deepEqual(rows.map((x) => x.forge).sort(), ['github', 'gitlab']);
    // On retire le doublon GitLab : la suite ne teste que le dépôt GitHub.
    await app.api('DELETE', `/api/repos/${rows.find((x) => x.forge === 'gitlab').id}`);
  });

  test('un bulk SANS champ forge reste du GitLab (contrat inchangé)', async () => {
    const r = await app.api('POST', '/api/repos/bulk', {
      projects: [{ project: 'grp/legacy', url: 'https://gitlab.test/grp/legacy.git' }],
    });
    assert.deepEqual(r.body, { added: 1, skipped: 0 });
    const row = (await app.api('GET', '/api/repos')).body.find((x) => x.project === 'grp/legacy');
    assert.equal(row.forge, 'gitlab');
    await app.api('DELETE', `/api/repos/${row.id}`);
  });

  /* ---------- Découverte et review ---------- */

  test('POST /api/discover récupère les PR GitHub comme des MR', async () => {
    /* LE RETARD SUR LA CIBLE : GitHub ne le met pas sur la pull request, la comparaison
       `base...head` le compte (`behind_by`). */
    app.ghState.compare[PROJECT] = { behind_by: 2, ahead_by: 1 };
    const { body } = await app.api('POST', '/api/discover');
    assert.equal(body.errors.length, 0, JSON.stringify(body.errors));
    const mrs = (await app.api('GET', '/api/mrs')).body.filter((m) => m.project === PROJECT);
    assert.equal(mrs.length, 1);
    mrId = mrs[0].id;
    assert.equal(mrs[0].iid, 42, 'le numéro de PR devient l’iid');
    assert.equal(mrs[0].source_branch, repo.branch, 'head.ref → source_branch');
    assert.equal(mrs[0].target_branch, 'main', 'base.ref → target_branch');
    assert.equal(mrs[0].author, 'alice');
    assert.equal(mrs[0].behind_by, 2, 'deux commits de retard, lus de /compare');
    assert.ok(app.ghState.calls.some((c) => /\/compare\/main\.\.\./.test(c.path)), 'la comparaison cible...source a été demandée');
  });

  test('les chemins modifiés d’une PR alimentent le badge « risque »', async () => {
    const mr = (await app.api('GET', '/api/mrs')).body.find((m) => m.id === mrId);
    assert.ok(String(mr.changed_paths || '').includes('db/migration.sql'));
  });

  test('review complète d’une PR : clone, diff, rapport noté', async () => {
    const job = await app.api('POST', `/api/mrs/${mrId}/review`, { explain: false });
    assert.equal(job.body.kind, 'review');
    await waitForJobs(app.api);
    const { mr, review } = (await app.api('GET', `/api/mrs/${mrId}`)).body;
    assert.equal(mr.status, 'reviewed', mr.last_error || '');
    assert.ok(review && review.md, 'un rapport a été écrit');
    // La note extraite du rapport est portée par la liste (comme pour GitLab).
    const listed = (await app.api('GET', '/api/mrs')).body.find((m) => m.id === mrId);
    assert.ok(listed.note != null, 'une note a été extraite du rapport');
    assert.equal(listed.has_review, true);
  });

  /* ---------- Commentaires ---------- */

  test('commentaire général : posté puis relu dans le fil', async () => {
    const r = await app.api('POST', `/api/mrs/${mrId}/comment`, { body: 'Merci !' });
    assert.equal(r.status, 200);
    const { body } = await app.api('GET', `/api/mrs/${mrId}/discussions`);
    const general = body.discussions.filter((d) => !d.notes[0].position);
    assert.equal(general.length, 1);
    assert.equal(general[0].notes[0].body, 'Merci !');
    assert.equal(general[0].notes[0].author, 'testeur');
  });

  test('commentaire inline : position GitLab → GitHub, et retour', async () => {
    const r = await app.api('POST', `/api/mrs/${mrId}/discussion`, {
      body: 'à revoir', new_path: 'src/app.js', new_line: 2,
    });
    assert.equal(r.status, 200);
    // Côté GitHub, le commentaire porte bien path/line/side et le SHA de tête.
    const posted = app.ghState.reviewComments[`${PROJECT}#42`][0];
    assert.equal(posted.path, 'src/app.js');
    assert.equal(posted.line, 2);
    assert.equal(posted.side, 'RIGHT');
    assert.equal(posted.commit_id, repo.branchSha, 'commit_id = head_sha de la PR');
    // Côté app, il revient avec une position exploitable par le viewer de diff.
    const { body } = await app.api('GET', `/api/mrs/${mrId}/discussions`);
    const inline = body.discussions.find((d) => d.notes[0].position);
    assert.equal(inline.notes[0].position.new_path, 'src/app.js');
    assert.equal(inline.notes[0].position.new_line, 2);
  });

  test('réponse à un fil inline : rattachée à la même racine', async () => {
    const { body: before } = await app.api('GET', `/api/mrs/${mrId}/discussions`);
    const thread = before.discussions.find((d) => d.notes[0].position);
    const r = await app.api('POST', `/api/mrs/${mrId}/discussions/${thread.id}/reply`, { body: 'corrigé' });
    assert.equal(r.status, 200);
    const { body: after } = await app.api('GET', `/api/mrs/${mrId}/discussions`);
    const same = after.discussions.find((d) => d.id === thread.id);
    assert.equal(same.notes.length, 2, 'le fil compte deux notes, pas deux fils');
    assert.equal(same.notes[1].body, 'corrigé');
  });

  /* Le vrai piège GitHub : commentaire de review et commentaire d'issue vivent sous DEUX
     ressources distinctes, avec des identifiants de familles différentes. Envoyer une
     modification de commentaire inline sur la route des issues renvoie 404 — on vérifie
     donc que chaque famille atterrit au bon endroit, et que l'autre n'a pas bougé. */
  test('modifier un commentaire : inline et général visent des routes différentes', async () => {
    const { body: avant } = await app.api('GET', `/api/mrs/${mrId}/discussions`);
    const inline = avant.discussions.find((d) => d.notes[0].position);
    const general = avant.discussions.find((d) => !d.notes[0].position);
    assert.equal(inline.notes[0].editable, true, 'les notes de « testeur » sont les miennes ici');

    const majInline = await app.api('PUT', `/api/mrs/${mrId}/notes/${inline.notes[0].id}`, { body: 'revu', inline: true });
    assert.equal(majInline.status, 200);
    assert.equal(app.ghState.reviewComments[`${PROJECT}#42`][0].body, 'revu');

    const majGeneral = await app.api('PUT', `/api/mrs/${mrId}/notes/${general.notes[0].id}`, { body: 'de rien', inline: false });
    assert.equal(majGeneral.status, 200);
    assert.equal(app.ghState.issueComments[`${PROJECT}#42`][0].body, 'de rien');

    // Le mauvais aiguillage se voit : un id de review comment n'existe pas côté issues.
    const mauvaiseRoute = await app.api('PUT', `/api/mrs/${mrId}/notes/${inline.notes[0].id}`, { body: 'x', inline: false });
    assert.equal(mauvaiseRoute.status, 400, 'GitHub renvoie 404 sur la ressource qui n’est pas la sienne');
  });

  /* ---------- Merge ---------- */

  test('merge d’une PR : l’état normalisé passe à « merged »', async () => {
    const r = await app.api('POST', `/api/mrs/${mrId}/merge`);
    assert.equal(r.status, 200);
    assert.equal(r.body.merged, true);
    assert.ok(app.ghState.pulls[PROJECT][0].merged, 'la PR est mergée côté GitHub');
    // Même effet que côté GitLab : la MR est marquée close (elle quitte la file).
    const { mr } = (await app.api('GET', `/api/mrs/${mrId}`)).body;
    assert.equal(mr.closed_seen, 1, 'la MR est marquée mergée/close');
  });

  test('une PR mergée n’est pas confondue avec une PR fermée', async () => {
    // GitHub renvoie state:'closed' pour une PR mergée : sans normalisation, le merge
    // d'une session ne serait jamais confirmé.
    const github = require('../src/forge/github');
    const cfg = { github_url: app.githubUrl, github_token: app.ghState.token };
    const mr = await github.getMergeRequest(cfg, PROJECT, 42);
    assert.equal(mr.state, 'merged');
  });

  test('une PR ouverte en brouillon passe prête par GraphQL ; un GitLab, par le titre (tests de la chaîne de validation)', async () => {
    const github = require('../src/forge/github');
    const cfg = { github_url: app.githubUrl, github_token: app.ghState.token };
    const pr = await github.createMergeRequest(cfg, PROJECT, { source_branch: 'ai/brouillon', target_branch: 'main', title: 'Tests de la session', draft: true });
    assert.equal(pr.draft, true);
    assert.equal(app.ghState.pulls[PROJECT].find((p) => p.number === pr.iid).draft, true);
    await github.markMergeRequestReady(cfg, PROJECT, pr.iid);
    assert.equal(app.ghState.pulls[PROJECT].find((p) => p.number === pr.iid).draft, false);
    await github.markMergeRequestReady(cfg, PROJECT, pr.iid);   // déjà prête : rien ne part, rien ne casse
    const gitlab = require('../src/forge/gitlab');
    const gcfg = { gitlab_url: app.gitlabUrl, access_token: app.state.token };
    const mr = await gitlab.createMergeRequest(gcfg, 'grp/brouillon', { source_branch: 'ai/brouillon', target_branch: 'main', title: 'Tests de la session', draft: true });
    assert.equal(mr.title, 'Draft: Tests de la session');
    await gitlab.markMergeRequestReady(gcfg, 'grp/brouillon', mr.iid);
    assert.equal(app.state.mrs['grp/brouillon'].find((m) => m.iid === mr.iid).title, 'Tests de la session');
  });

  test('retargetMergeRequest change la branche cible, PR GitHub comme MR GitLab', async () => {
    const github = require('../src/forge/github');
    const gitlab = require('../src/forge/gitlab');
    const cfg = { github_url: app.githubUrl, github_token: app.ghState.token };
    const pr = await github.createMergeRequest(cfg, PROJECT, { source_branch: 'ai/recible', target_branch: 'main', title: 'Recible' });
    const maj = await github.retargetMergeRequest(cfg, PROJECT, pr.iid, 'release');
    assert.equal(maj.target_branch, 'release');
    assert.equal(app.ghState.pulls[PROJECT].find((p) => p.number === pr.iid).base.ref, 'release');
    const gcfg = { gitlab_url: app.gitlabUrl, access_token: app.state.token };
    const mr = await gitlab.createMergeRequest(gcfg, 'grp/recible', { source_branch: 'ai/recible', target_branch: 'main', title: 'Recible' });
    assert.equal((await gitlab.retargetMergeRequest(gcfg, 'grp/recible', mr.iid, 'release')).target_branch, 'release');
  });

  /* ---------- Onglet Git ---------- */

  test('GET /api/git/refs liste branches et tags, protection incluse', async () => {
    const { body } = await app.api('GET', `/api/git/refs?repo_id=${repoId}&kind=branches`);
    assert.equal(body.default, 'main');
    const main = body.refs.find((b) => b.name === 'main');
    assert.equal(main.protected, true, 'la branche protégée est signalée AVANT l’aperçu');
    assert.equal(main.default, true);
  });

  test('aperçu puis création d’une branche et d’un tag sur GitHub', async () => {
    const pv = await app.api('POST', '/api/git/preview', {
      action: 'new_branch', name: 'release/1.0', targets: [{ repo_id: repoId, ref: 'main' }],
    });
    assert.equal(pv.body.rows[0].state, 'ok');
    assert.match(pv.body.rows[0].cmd.api, /^POST \/repos\/acme\/webapp\/git\/refs$/, 'chemin d’API de la bonne forge');

    await app.api('POST', '/api/git/execute', {
      action: 'new_branch', name: 'release/1.0', targets: [{ repo_id: repoId, ref: 'main' }],
    });
    await waitForJobs(app.api);
    assert.ok(app.ghState.branches[PROJECT].some((b) => b.name === 'release/1.0'), 'branche créée via l’API GitHub');

    await app.api('POST', '/api/git/execute', {
      action: 'create_tag', name: 'v1.0.0', message: 'release 1.0', targets: [{ repo_id: repoId, ref: 'main' }],
    });
    await waitForJobs(app.api);
    const tag = app.ghState.tags[PROJECT].find((x) => x.name === 'v1.0.0');
    assert.ok(tag, 'tag créé');
    assert.equal(tag.commit.sha, 'tagobj-v1.0.0', 'tag ANNOTÉ : la ref pointe l’objet de tag');
  });

  test('l’aperçu refuse de supprimer une branche protégée ou par défaut', async () => {
    const pv = await app.api('POST', '/api/git/preview', {
      action: 'delete_branch', targets: [{ repo_id: repoId, refs: ['main', 'release/1.0'] }],
    });
    const byRef = Object.fromEntries(pv.body.rows.map((r) => [r.ref, r.state]));
    assert.equal(byRef.main, 'is_default');
    assert.equal(byRef['release/1.0'], 'ok');
  });

  test('suppression puis restauration d’une branche GitHub', async () => {
    await app.api('POST', '/api/git/execute', {
      action: 'delete_branch', targets: [{ repo_id: repoId, refs: ['release/1.0'] }],
    });
    await waitForJobs(app.api);
    assert.ok(!app.ghState.branches[PROJECT].some((b) => b.name === 'release/1.0'), 'branche supprimée');

    const ops = (await app.api('GET', '/api/git/ops')).body;
    const op = ops.find((o) => o.ref_name === 'release/1.0' && o.action === 'delete_branch');
    assert.ok(op.restorable, 'le SHA a été journalisé → restauration possible');
    await app.api('POST', `/api/git/ops/${op.id}/restore`);
    await waitForJobs(app.api);
    const restored = (await app.api('GET', '/api/git/ops')).body.find((o) => o.id === op.id);
    assert.ok(restored.restored_at, 'restauration enregistrée');
  });

  test('GET /api/git/find-ref cherche à travers les dépôts et donne une URL GitHub', async () => {
    const { body } = await app.api('GET', '/api/git/find-ref?name=v1.0.0&type=tag');
    const hit = body.repos.find((r) => r.project === PROJECT);
    assert.ok(hit.matches.length, 'tag trouvé sur le dépôt GitHub');
    assert.match(hit.matches[0].url, /\/acme\/webapp\/releases\/tag\/v1\.0\.0$/, 'URL web GitHub, pas le format GitLab /-/tags/');
  });

  test('le dernier commit alimente le tableau de bord', async () => {
    const { body } = await app.api('GET', '/api/dashboard/commits');
    assert.equal(body.configured, true);
    const c = body.commits.find((x) => x.project === PROJECT);
    assert.equal(c.title, 'feat: ajoute b', 'première ligne du message seulement');
    assert.equal(c.author, 'Testeur');
  });

  /* Le tableau de bord classe les dépôts par activité RÉCENTE. S'il ne regardait que la
     branche par défaut, un dépôt où tout le travail vit sur des branches de feature
     paraîtrait endormi depuis des mois. GitHub n'a pas d'équivalent au `all=true` de GitLab :
     ce sont les ÉVÉNEMENTS du dépôt qui portent les pushes de toutes les branches. */
  test('le dernier commit vient de N’IMPORTE quelle branche, pas seulement la branche par défaut', async () => {
    app.ghState.commits[PROJECT] = [{
      sha: 'aaaaaaaabbbbbbbbccccccccdddddddd11111111',
      commit: { message: 'chore: vieux commit sur main', author: { name: 'Ancien', date: '2020-01-01T00:00:00Z' },
        committer: { date: '2020-01-01T00:00:00Z' } },
      html_url: 'https://github.com/acme/webapp/commit/aaaaaaaa',
    }];
    // Un push tout frais, sur une branche de feature : c'est LUI qu'on doit voir.
    const shaChaud = 'ffffffff00000000111111112222222233333333';
    app.ghState.events[PROJECT] = [
      { type: 'WatchEvent', created_at: '2026-01-01T00:00:00Z' },
      { type: 'PushEvent', created_at: '2026-08-01T10:00:00Z',
        payload: { ref: 'refs/heads/feat/panier', head: shaChaud, commits: [{ sha: shaChaud }] } },
    ];
    app.ghState.commits[PROJECT].push({
      sha: shaChaud,
      commit: { message: 'feat: panier — remise\n\ndétail', author: { name: 'Récent' },
        committer: { date: '2026-08-01T09:59:00Z' } },
      html_url: 'https://github.com/acme/webapp/commit/ffffffff',
    });

    const { body } = await app.api('GET', '/api/dashboard/commits');
    const c = body.commits.find((x) => x.project === PROJECT);
    assert.equal(c.title, 'feat: panier — remise', 'le commit de la branche de feature, pas celui de main');
    assert.equal(c.author, 'Récent');
    assert.equal(c.date, '2026-08-01T09:59:00Z');

    // Sans événement exploitable, on retombe sur la branche par défaut plutôt que sur rien.
    app.ghState.events[PROJECT] = [{ type: 'WatchEvent', created_at: '2026-01-01T00:00:00Z' }];
    const repli = (await app.api('GET', '/api/dashboard/commits')).body.commits.find((x) => x.project === PROJECT);
    assert.equal(repli.title, 'chore: vieux commit sur main');
    app.ghState.events[PROJECT] = [];
  });

  /* ---------- Session de dev → PR ---------- */

  test('session de codage sur un dépôt GitHub : commit, push, PR créée', async () => {
    const task = await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'ajoute un fichier', commit_message: 'feat: session github',
      auto_push: 1, targets: [{ repo_id: repoId, branch: 'feature/gh-session', base_branch: 'main' }],
    });
    const taskId = task.body.id;
    await app.api('POST', `/api/tasks/${taskId}/run`);
    await waitForJobs(app.api);

    let tg = (await app.api('GET', `/api/tasks/${taskId}`)).body.task.targets[0];
    assert.equal(tg.status, 'pushed', tg.last_error || '');

    const mr = await app.api('POST', `/api/tasks/${taskId}/targets/${tg.id}/mr`, { title: 'Session GitHub' });
    assert.equal(mr.status, 200);
    const pr = app.ghState.pulls[PROJECT].find((p) => p.head.ref === 'feature/gh-session');
    assert.ok(pr, 'la PR a bien été créée côté GitHub');
    assert.equal(pr.base.ref, 'main', 'cible = branche de départ de la session');

    // Merge depuis l'app : confirmé seulement si la forge dit vraiment « mergée ».
    const merged = await app.api('POST', `/api/tasks/${taskId}/targets/${tg.id}/merge`);
    assert.equal(merged.body.merged, true);
    tg = (await app.api('GET', `/api/tasks/${taskId}`)).body.task.targets[0];
    assert.equal(tg.mr_merged, 1);
  });

  /* ---------- Cohabitation des deux forges ---------- */

  test('un dépôt GitLab et un dépôt GitHub coexistent dans une même découverte', async () => {
    const glRepo = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'remote-gl-')), { branch: 'feature/gl' });
    app.state.mrs['grp/mixte'] = [{
      iid: 7, title: 'MR GitLab', state: 'opened',
      source_branch: 'feature/gl', target_branch: 'main',
      web_url: 'https://gitlab.test/grp/mixte/-/merge_requests/7',
      sha: glRepo.branchSha, created_at: new Date().toISOString(), author: { name: 'Bob' },
    }];
    await app.api('POST', '/api/repos', { url: glRepo.url, project: 'grp/mixte', forge: 'gitlab' });

    const { body } = await app.api('POST', '/api/discover');
    assert.equal(body.errors.length, 0, JSON.stringify(body.errors));

    const mrs = (await app.api('GET', '/api/mrs')).body;
    assert.ok(mrs.some((m) => m.project === 'grp/mixte' && m.forge === 'gitlab'), 'MR GitLab découverte');
    assert.ok(mrs.some((m) => m.project === PROJECT && m.forge === 'github'), 'PR GitHub découverte');
  });

  /* ---------- Le verdict que la forge lit : approuver, résoudre, la CI ---------- */

  test('approuver = UNE review APPROVE, sans commentaire ; retirer = un dismissal de la sienne', async () => {
    const commentsAvant = (app.ghState.reviewComments[`${PROJECT}#42`] || []).length + (app.ghState.issueComments[`${PROJECT}#42`] || []).length;
    const r = await app.api('POST', `/api/mrs/${mrId}/approve`);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.approvals.byMe, true);
    const reviews = app.ghState.reviews[`${PROJECT}#42`];
    assert.equal(reviews.length, 1); assert.equal(reviews[0].state, 'APPROVED');
    const commentsApres = (app.ghState.reviewComments[`${PROJECT}#42`] || []).length + (app.ghState.issueComments[`${PROJECT}#42`] || []).length;
    assert.equal(commentsApres, commentsAvant, 'aucun commentaire inline ni général n’est posté');
    const u = await app.api('POST', `/api/mrs/${mrId}/approve`, { unapprove: true });
    assert.equal(u.status, 200); assert.equal(u.body.approvals.byMe, false);
    assert.equal(reviews[0].state, 'DISMISSED');
  });

  test('résoudre un fil inline passe par GraphQL, et l’état revient dans les discussions', async () => {
    let discs = (await app.api('GET', `/api/mrs/${mrId}/discussions`)).body.discussions;
    const fil = discs.find((d) => d.notes[0].position);
    assert.equal(fil.notes[0].resolved, false);
    const r = await app.api('POST', `/api/mrs/${mrId}/discussions/${fil.id}/resolve`, { resolved: true });
    assert.equal(r.status, 200, r.text); assert.equal(r.body.resolved, true);
    assert.ok(app.ghState.calls.some((c) => /\/graphql$/.test(c.path) && /resolveReviewThread/.test(String(c.body && c.body.query))), 'la mutation GraphQL');
    discs = (await app.api('GET', `/api/mrs/${mrId}/discussions`)).body.discussions;
    assert.equal(discs.find((d) => d.id === fil.id).notes[0].resolved, true);
    const general = discs.find((d) => String(d.id).startsWith('issue-'));
    const refus = await app.api('POST', `/api/mrs/${mrId}/discussions/${general.id}/resolve`, { resolved: true });
    assert.equal(refus.status, 400, 'un commentaire général ne se résout pas sur GitHub, et on le dit');
  });

  test('la CI de la PR agrège check-runs et statuts : un échec l’emporte, sinon en cours, sinon vert', async () => {
    const sha = repo.branchSha;
    app.ghState.checkRuns[sha] = [
      { status: 'completed', conclusion: 'success', html_url: 'http://gh/run/1' },
      { status: 'in_progress', conclusion: null, html_url: 'http://gh/run/2' },
    ];
    let ci = (await app.api('GET', `/api/mrs-ci?ids=${mrId}`)).body[mrId];
    assert.equal(ci.state, 'running');
    app.ghState.statuses[sha] = [{ state: 'failure', target_url: 'http://gh/status/x' }];
    ci = (await app.api('GET', `/api/mrs-ci?ids=${mrId}`)).body[mrId];
    assert.equal(ci.state, 'failed'); assert.equal(ci.url, 'http://gh/status/x', 'le lien mène à ce qui a cassé');
    app.ghState.statuses[sha] = [];
    app.ghState.checkRuns[sha] = [{ status: 'completed', conclusion: 'success', html_url: 'http://gh/run/1' }];
    ci = (await app.api('GET', `/api/mrs-ci?ids=${mrId}`)).body[mrId];
    assert.equal(ci.state, 'success');
  });

  /* LE DÉTAIL : un job Actions est un check-run de même id, d'où son journal ; un check d'une autre application et
     un statut historique n'en ont pas. Le journal passe par une redirection vers un stockage signé, lu SANS le jeton. */
  test('le détail de la CI : jobs Actions avec journal, checks externes sans ; le journal suit la redirection sans le jeton', async () => {
    const sha = repo.branchSha;
    app.ghState.checkRuns[sha] = [
      { id: 7001, name: 'build', status: 'completed', conclusion: 'success', html_url: 'http://gh/run/7001', app: { slug: 'github-actions', name: 'GitHub Actions' }, started_at: '2026-12-01T10:00:00Z', completed_at: '2026-12-01T10:01:30Z' },
      { id: 7002, name: 'test', status: 'completed', conclusion: 'failure', html_url: 'http://gh/run/7002', app: { slug: 'github-actions', name: 'GitHub Actions' }, started_at: '2026-12-01T10:00:00Z', completed_at: '2026-12-01T10:02:00Z' },
      { id: 7003, name: 'codecov/patch', status: 'completed', conclusion: 'neutral', html_url: 'http://gh/codecov', app: { slug: 'codecov', name: 'Codecov' } },
    ];
    app.ghState.statuses[sha] = [{ id: 1, context: 'ci/legacy', state: 'success', target_url: 'http://gh/legacy' }];
    const d = (await app.api('GET', `/api/mrs/${mrId}/ci`)).body;
    assert.equal(d.state, 'failed');
    assert.deepEqual(d.jobs.map((j) => [j.id, j.state, j.logs]), [['7001', 'success', true], ['7002', 'failed', true], ['7003', 'success', false], ['status:ci/legacy', 'success', false]]);
    assert.equal(d.jobs[0].duration, 90);
    assert.equal(d.url, 'http://gh/run/7002', 'le lien mène au job en échec');
    // Les mêmes, lus par la BRANCHE (le nœud « CI ? » d'un pipeline) : seuls les échecs, avec ou sans journal.
    // eslint-disable-next-line global-require
    const ghClient = require('../src/forge').clientFor({ forge: 'github' });
    const cfgGh = require('../src/data/config').getConfig();   // eslint-disable-line global-require
    app.ghState.checkRuns[sha].push({ id: 7004, name: 'sonar', status: 'completed', conclusion: 'failure', html_url: 'http://gh/sonar', app: { slug: 'sonar', name: 'Sonar' } });
    assert.deepEqual((await ghClient.refPipelineEchecs(cfgGh, PROJECT, sha)).map((x) => [x.id, x.name, x.logs]), [['7002', 'test', true], ['7004', 'sonar', false]]);
    app.ghState.checkRuns[sha].pop();

    app.ghState.jobLogs['7002'] = `2026-12-01T10:01:59.1234567Z ##[group]Run npm test\n2026-12-01T10:02:00.0000000Z not ok 1 - jeton ${app.ghState.token}\n2026-12-01T10:02:00.0000001Z ##[error]Process completed with exit code 1.\n`;
    app.ghState.blobAuth = [];
    const l = (await app.api('GET', `/api/mrs/${mrId}/ci/jobs/7002/log`)).body;
    assert.match(l.texte, /^##\[group\]Run npm test\nnot ok 1/, 'horodatages retirés');
    assert.match(l.texte, /exit code 1/);
    assert.deepEqual(app.ghState.blobAuth, [null], 'le stockage signé ne voit pas le jeton');
    assert.ok(!l.texte.includes(app.ghState.token) && /not ok 1 - jeton \[secret masqué\]/.test(l.texte), 'le jeton de ce poste est masqué');
    assert.equal((await app.api('GET', `/api/mrs/${mrId}/ci/jobs/7999/log`)).status, 400, 'un job hors de la PR est refusé');
    app.ghState.jobLogs['7777'] = 'journal d’un job d’une autre branche\n';
    const ailleurs = await app.api('GET', `/api/mrs/${mrId}/ci/jobs/7777/log`);
    assert.equal(ailleurs.status, 400);
    assert.match(ailleurs.body.error, /pas \(ou plus\) dans le pipeline/);
    assert.ok(!app.ghState.calls.some((c) => /\/actions\/jobs\/7777\/logs/.test(c.path)), 'la forge n’est même pas appelée');
    assert.equal((await app.api('GET', `/api/mrs/${mrId}/ci/jobs/..%2Fx/log`)).status, 400, 'un identifiant qui n’est pas un nombre est refusé');
  });

  /* LES GESTES SUR ACTIONS : par RUN (lu dans l'adresse du check-run) — relancer ses jobs en échec, l'annuler ; un
     job se relance seul ; un workflow se déclenche sur la branche de la PR, ses entrées avec — et un workflow sans
     `workflow_dispatch` le dit. GitHub n'annule pas un job seul : ce geste n'est jamais proposé, et refusé. */
  test('les gestes Actions : relancer les échecs d’un run, annuler, relancer un job, déclencher un workflow', async () => {
    const sha = repo.branchSha;
    const run = (id, runId, status, conclusion) => ({ id, name: `job-${id}`, status, conclusion, html_url: `http://gh/acme/webapp/actions/runs/${runId}/job/${id}`, app: { slug: 'github-actions', name: 'GitHub Actions' } });
    app.ghState.checkRuns[sha] = [run(8001, 55, 'completed', 'failure'), run(8002, 55, 'completed', 'success'), run(8003, 56, 'in_progress', null)];
    app.ghState.statuses[sha] = [];
    let d = (await app.api('GET', `/api/mrs/${mrId}/ci`)).body;
    assert.deepEqual(d.gestes, ['annuler', 'relancer-echecs', 'nouveau']);
    assert.deepEqual(d.jobs.map((j) => [j.run, j.gestes]), [['55', ['relancer']], ['55', ['relancer']], ['56', []]]);
    const posts = (re) => app.ghState.calls.filter((c) => c.method === 'POST' && re.test(c.path));

    assert.equal((await app.api('POST', `/api/mrs/${mrId}/ci/action`, { geste: 'relancer-echecs' })).status, 200);
    assert.equal(posts(/\/actions\/runs\/55\/rerun-failed-jobs$/).length, 1, 'le run du job en échec, seulement lui');
    assert.equal(posts(/\/actions\/runs\/56\/rerun-failed-jobs$/).length, 0);
    assert.equal((await app.api('POST', `/api/mrs/${mrId}/ci/action`, { geste: 'annuler' })).status, 200);
    assert.ok(posts(/\/actions\/runs\/(55|56)\/cancel$/).length >= 1, 'les runs qui tournent');
    assert.equal((await app.api('POST', `/api/mrs/${mrId}/ci/action`, { geste: 'relancer', job: '8002' })).status, 200);
    assert.equal(posts(/\/actions\/jobs\/8002\/rerun$/).length, 1);
    // Un job hors de la tête de la PR ne se relance pas d'ici ; un job remis en file (8001, relancé plus haut) non plus.
    const hors = await app.api('POST', `/api/mrs/${mrId}/ci/action`, { geste: 'relancer', job: '9999' });
    assert.equal(hors.status, 400);
    assert.ok(!app.ghState.calls.some((c) => /\/actions\/jobs\/9999\/rerun/.test(c.path)), 'aucun appel d’écriture');
    app.ghState.checkRuns[sha].find((c) => c.id === 8001).status = 'in_progress';
    assert.match((await app.api('POST', `/api/mrs/${mrId}/ci/action`, { geste: 'relancer', job: '8001' })).body.error, /ne permet pas ce geste/);
    const refus = await app.api('POST', `/api/mrs/${mrId}/ci/action`, { geste: 'annuler', job: '8002' });
    assert.equal(refus.status, 400);
    assert.match(refus.body.error, /annule le run/);

    app.ghState.workflows[PROJECT] = [
      { id: 301, name: 'CI', path: '.github/workflows/ci.yml', state: 'active', dispatch: true },
      { id: 302, name: 'Nightly', path: '.github/workflows/nightly.yml', state: 'active', dispatch: false },
      { id: 303, name: 'Ancien', path: '.github/workflows/old.yml', state: 'disabled_manually', dispatch: true },
    ];
    const ws = (await app.api('GET', `/api/mrs/${mrId}/ci/workflows`)).body.workflows;
    assert.deepEqual(ws.map((w) => w.id), ['301', '302'], 'les workflows actifs');
    assert.equal((await app.api('POST', `/api/mrs/${mrId}/ci/run`, { workflow: '301', variables: [{ key: 'env', value: 'preview' }] })).status, 200);
    const branche = app.db.prepare('SELECT source_branch FROM mr WHERE id = ?').get(mrId).source_branch;
    assert.deepEqual(app.ghState.dispatches.at(-1), { project: PROJECT, workflow: '301', ref: branche, inputs: { env: 'preview' } });
    const sans = await app.api('POST', `/api/mrs/${mrId}/ci/run`, { workflow: '302' });
    assert.equal(sans.status, 400);
    assert.match(sans.body.error, /workflow_dispatch/);
    assert.equal((await app.api('POST', `/api/mrs/${mrId}/ci/run`, {})).status, 400, 'GitHub exige un workflow');
    assert.equal((await app.api('POST', `/api/mrs/${mrId}/ci/run`, { workflow: '../../x' })).status, 400, 'un workflow est un id ou un nom de fichier');

    // Une PR venue d'un fork, ou d'origine inconnue : sa branche n'est pas dans ce dépôt, pas de nouveau pipeline.
    const avant = app.ghState.dispatches.length;
    try {
      for (const fork of [1, null]) {
        app.db.prepare('UPDATE mr SET is_fork = ? WHERE id = ?').run(fork, mrId);
        assert.ok(!(await app.api('GET', `/api/mrs/${mrId}/ci`)).body.gestes.includes('nouveau'), `pas proposé (is_fork ${fork})`);
        const r = await app.api('POST', `/api/mrs/${mrId}/ci/run`, { workflow: '301' });
        assert.equal(r.status, 400);
        assert.match(r.body.error, /fork/);
      }
      assert.equal(app.ghState.dispatches.length, avant, 'rien n’est déclenché');
    } finally { app.db.prepare('UPDATE mr SET is_fork = 0 WHERE id = ?').run(mrId); }
  });
});
