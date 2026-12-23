'use strict';
/* Chaîne complète de review sur de VRAIS dépôts git locaux : clone, diff ciblé,
   rapport (agent en dry-run), historisation des versions, suivi de résolution,
   explication à la demande, modification, suppression du rapport.

   C'est le cœur métier de l'application : le tester de bout en bout permet de
   refactorer reviewer.js / git.js / resolution.js sans crainte de régression. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { startApp, makeRemoteRepo, pushChange, waitForJobs } = require('./helpers/app');

describe('Review de bout en bout', () => {
  let app; let repo; let repoId; let mrId;

  before(async () => {
    app = await startApp();
    repo = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'remote-')));

    app.state.mrs['grp/app'] = [{
      iid: 7, title: 'Ajout de b [PROJ-100]', state: 'opened',
      source_branch: repo.branch, target_branch: 'main',
      web_url: 'https://gitlab.test/grp/app/-/merge_requests/7',
      sha: repo.branchSha, created_at: new Date().toISOString(), author: { name: 'Alice' },
      diff_refs: { base_sha: repo.mainSha, start_sha: repo.mainSha, head_sha: repo.branchSha },
    }];
    app.state.changes['grp/app!7'] = [{ new_path: 'src/app.js' }, { new_path: 'db/migration.sql' }];

    await app.configure();
    repoId = (await app.api('POST', '/api/repos', { url: repo.url, project: 'grp/app' })).body.id;
    await app.api('POST', '/api/discover');
    mrId = (await app.api('GET', '/api/mrs')).body[0].id;
  });

  after(async () => { await app.stop(); });

  /* « Faire corriger le code par l'IA » propose de reprendre la session de codage qui a produit
     la branche : sans elle, l'agent redécouvre un code qu'il vient d'écrire. Le lien n'est pas
     stocké, il se reconstitue par (dépôt, branche) — d'où ce test, qui vérifie surtout qu'on ne
     propose RIEN quand rien ne correspond. */
  test('la MR expose la session de codage dont sa branche est issue', async () => {
    const vide = await app.api('GET', `/api/mrs/${mrId}`);
    assert.equal(vide.body.origin_session, null, 'aucune session de codage : on ne propose rien');

    const { backendName } = require('../src/agent/session');
    const sid = backendName() === 'claude'
      ? '6ba7b810-9dad-11d1-80b4-00c04fd430c8'
      : '/home/moi/.mergerie/agent-sessions/origine';
    // une session de codage sur LA branche de la MR
    await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'code ça', session_id: sid,
      targets: [{ repo_id: repoId, branch: repo.branch }],
    });
    const avec = await app.api('GET', `/api/mrs/${mrId}`);
    assert.equal(avec.body.origin_session, sid, 'la session de la branche est proposée');

    // une session sur une AUTRE branche ne doit jamais être proposée
    await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'autre chose', session_id: sid,
      targets: [{ repo_id: repoId, branch: 'une/autre-branche' }],
    });
    const autreMr = (await app.api('GET', '/api/mrs')).body.find((m) => m.source_branch !== repo.branch);
    if (autreMr) {
      const r = await app.api('GET', `/api/mrs/${autreMr.id}`);
      assert.notEqual(r.body.origin_session, sid, 'une autre branche ne récupère pas cette session');
    }
  });

  test('la découverte a rempli les chemins modifiés', async () => {
    const mr = (await app.api('GET', '/api/mrs')).body[0];
    assert.equal(mr.iid, 7);
    assert.equal(mr.stale, null, 'jamais reviewée : pas de rapport périmé');
    assert.equal(mr.has_review, false);
  });

  test('GET /api/mrs/:id/diffview calcule le diff sans dépenser d’appel IA', async () => {
    const { status, body } = await app.api('GET', `/api/mrs/${mrId}/diffview`);
    assert.equal(status, 200);
    assert.equal(body.source, repo.branch);
    assert.equal(body.target, 'main');
    assert.match(body.diff, /diff --git a\/src\/app\.js/);
    assert.equal(body.stats.files, 2, 'src/app.js et db/migration.sql');
    assert.ok(body.stats.added > 0);
    const modifies = body.files.filter((f) => f.changed).map((f) => f.path).sort();
    assert.deepEqual(modifies, ['db/migration.sql', 'src/app.js']);
  });

  /* UNE MR ARRIVÉE PAR LE DÉPÔT DE DONNÉES AVANT D'AVOIR ÉTÉ DÉCOUVERTE n'a pas encore ses
     branches : ce poste-là ne les tient pas de la forge. `origin/${null}` donnait
     `git diff origin/null...origin/null`, et l'écran rendait le « ambiguous argument » de git —
     qui décrit la commande ratée, pas ce qui manque ni quoi faire. */
  test('sans branches connues, le diff dit ce qui manque — pas « ambiguous argument »', async () => {
    const avant = app.db.prepare('SELECT source_branch, target_branch FROM mr WHERE id = ?').get(mrId);
    app.db.prepare('UPDATE mr SET source_branch = NULL, target_branch = NULL WHERE id = ?').run(mrId);
    try {
      const { status, body } = await app.api('GET', `/api/mrs/${mrId}/diffview`);
      assert.notEqual(status, 200, 'sans branches, il n’y a pas de diff à montrer');
      const message = String((body && body.error) || '');
      assert.doesNotMatch(message, /origin\/null|ambiguous argument/,
        `l’écran ne doit pas rendre l’échec de git : ${message}`);
      assert.match(message, /branche|branch/i, `le message doit nommer ce qui manque : ${message}`);
    } finally {
      app.db.prepare('UPDATE mr SET source_branch = ?, target_branch = ? WHERE id = ?')
        .run(avant.source_branch, avant.target_branch, mrId);
    }
  });

  test('POST /api/mrs/:id/review produit un rapport, une note et des constats', async () => {
    const job = await app.api('POST', `/api/mrs/${mrId}/review`, { explain: true });
    assert.equal(job.body.kind, 'review');
    await waitForJobs(app.api);

    const detail = await app.api('GET', `/api/mrs/${mrId}`);
    assert.equal(detail.body.mr.status, 'reviewed');
    assert.equal(detail.body.mr.reviewed_sha, repo.branchSha);
    assert.match(detail.body.review.md, /Rapport de revue/);
    assert.ok(!detail.body.review.md.includes('<<<FINDINGS'), 'le bloc de constats ne pollue pas le rapport lu');
    assert.match(detail.body.review.explanation, /Explication/, 'explain:true force la 2e passe IA');

    const liste = (await app.api('GET', '/api/mrs')).body[0];
    assert.equal(liste.has_review, true);
    assert.ok(liste.note && liste.note.value > 0, 'la note globale est extraite du rapport');

    const versions = await app.api('GET', `/api/mrs/${mrId}/versions`);
    assert.equal(versions.body.length, 1);
    assert.equal(versions.body[0].version, 1);
    assert.equal(versions.body[0].kind, 'review');
    assert.equal(versions.body[0].resolution, null, 'pas de delta à la 1re passe');
    // Le contrôle des constats est actif par défaut : chaque constat est contrôlé avant la note.
    assert.equal(versions.body[0].findings_check, 'verified');
    // Le détail du contrôle nourrit Statistiques → Qualité : deux constats confirmés, agent dry-run.
    const fc = (await app.api('GET', '/api/stats?section=qualite')).body.findingsCheck;
    assert.deepEqual([fc.total, fc.confirmed, fc.refuted, fc.passes], [2, 2, 0, 1]);
    assert.equal(fc.byAgent[0].agent, 'dry-run');
    assert.match(detail.body.review.md, /Contrôle des constats/);
    const log = (await app.api('GET', '/api/jobs/current/log')).body;
    assert.ok(log.lines.some((l) => /contrôle des constats : 2 confirmé/.test(l.text)), 'le journal dit les verdicts');

    const findings = await app.api('GET', `/api/mrs/${mrId}/findings`);
    assert.equal(findings.body.version, 1);
    assert.equal(findings.body.findings.length, 2, 'un constat par fichier modifié (rapport mock)');
    assert.ok(findings.body.findings.every((f) => f.status === 'new'));

    const contenu = await app.api('GET', `/api/mrs/${mrId}/versions/1`);
    assert.match(contenu.body.md, /Rapport de revue/);
    assert.equal((await app.api('GET', `/api/mrs/${mrId}/versions/99`)).status, 400);
  });

  test('le log du job est consultable après coup, avec ses horodatages', async () => {
    const { body } = await app.api('GET', '/api/jobs/current/log');
    assert.ok(body.lines.length > 0);
    assert.ok(body.lines.some((l) => /review terminée/.test(l.text)));
    /* Le panneau de logs affiche le temps écoulé à partir de CES dates : il ne compte pas
       les secondes depuis l'ouverture de la page, sinon un onglet ouvert en cours de job
       montrerait un temps faux. Sans elles, le compteur ne peut pas exister. */
    assert.ok(body.started_at, 'started_at est exposé');
    assert.ok(body.finished_at, 'finished_at est exposé une fois le job terminé');
    assert.ok(Date.parse(body.finished_at) >= Date.parse(body.started_at), 'la fin ne précède pas le début');
  });

  test('GET /api/mrs/:id/diff, /tree, /file et /filediff exposent le code reviewé', async () => {
    const diff = await app.api('GET', `/api/mrs/${mrId}/diff`);
    assert.match(diff.body.diff, /\+const b = 2;/);

    const tree = await app.api('GET', `/api/mrs/${mrId}/tree`);
    assert.equal(tree.body.ref, repo.branchSha);
    const app_js = tree.body.files.find((f) => f.path === 'src/app.js');
    assert.equal(app_js.changed, true);
    assert.equal(tree.body.files.find((f) => f.path === 'README.md').changed, false);

    const fichier = await app.api('GET', `/api/mrs/${mrId}/file?path=src/app.js`);
    assert.match(fichier.body.content, /const b = 2;/);
    assert.equal((await app.api('GET', `/api/mrs/${mrId}/file`)).status, 400, 'chemin requis');
    const horsArbo = await app.api('GET', `/api/mrs/${mrId}/file?path=../../etc/passwd`);
    assert.equal(horsArbo.status, 400, 'un chemin hors arborescence est refusé');

    const fd = await app.api('GET', `/api/mrs/${mrId}/filediff?path=src/app.js`);
    assert.match(fd.body.diff, /const b = 2;/);
  });

  /* CHEZ LE COLLÈGUE, LE FICHIER DU DIFF N'EXISTE PAS. `review.diff_path` est un chemin de
     CETTE machine : il ne part pas dans le dépôt de données, et il n'y aurait aucun sens. Le
     poste qui reçoit la review ouvrait donc « le code » sur un arbre sans un seul fichier
     colorié et un diff vide — le rapport arrivé, le code à côté duquel le lire, non. On simule
     exactement ça : la ligne de review est là, son fichier non. */
  test('une review reçue de l’équipe ouvre le code avec ses fichiers modifiés', async () => {
    const avant = app.db.prepare('SELECT diff_path FROM review WHERE mr_id = ?').get(mrId);
    app.db.prepare('UPDATE review SET diff_path = NULL WHERE mr_id = ?').run(mrId);
    try {
      const diff = await app.api('GET', `/api/mrs/${mrId}/diff`);
      assert.match(String(diff.body.diff || ''), /\+const b = 2;/,
        'le diff se recalcule depuis le clone : c’est une fonction de deux références, pas une donnée à transporter');

      const tree = await app.api('GET', `/api/mrs/${mrId}/tree`);
      const modifies = (tree.body.files || []).filter((f) => f.changed).map((f) => f.path);
      assert.ok(modifies.includes('src/app.js'), `aucun fichier colorié : ${JSON.stringify(modifies)}`);
      assert.equal(tree.body.files.find((f) => f.path === 'README.md').changed, false,
        'et un fichier intact ne se colorie pas pour autant');
    } finally {
      app.db.prepare('UPDATE review SET diff_path = ? WHERE mr_id = ?').run(avant.diff_path, mrId);
    }
  });

  /* LA VUE PLEIN ÉCRAN PARLE D'UNE SEULE VERSION. Le rapport décrit le commit REVIEWÉ, et
     `/file` comme `/filediff` servent ce commit-là. `/diffview`, lui, listait l'arborescence de
     la TÊTE de branche : dès qu'un commit arrivait après la review, l'écran mélangeait deux
     versions — des fichiers venus de la tête, un contenu et des numéros de ligne venus du
     commit reviewé. C'est exactement ce qui fait qu'un numéro cité dans le rapport tombe à
     côté du code affiché. */
  test('diffview montre l’arborescence du commit REVIEWÉ, même si la branche a avancé', async () => {
    const avant = await app.api('GET', `/api/mrs/${mrId}/diffview`);
    assert.ok(!avant.body.files.some((f) => f.path === 'src/apres.js'));

    const sha = pushChange(repo, 'src/apres.js', '// arrivé après la review\n', 'feat: après la review');
    app.state.mrs['grp/app'][0].sha = sha;
    await app.api('POST', '/api/discover');

    const apres = await app.api('GET', `/api/mrs/${mrId}/diffview`);
    assert.ok(!apres.body.files.some((f) => f.path === 'src/apres.js'),
      'un fichier arrivé après la review n’apparaît pas dans une vue qui décrit la review');
    // …et l'arborescence reste celle que servent les autres routes du viewer.
    const tree = await app.api('GET', `/api/mrs/${mrId}/tree`);
    assert.deepEqual(apres.body.files.map((f) => f.path).sort(), tree.body.files.map((f) => f.path).sort());
  });

  test('2e passe : suivi de résolution vérifié par git', async () => {
    // La migration disparaît du diff (fichier supprimé) et app.js continue de changer.
    const sha2 = pushChange(repo, 'src/app.js', 'const a = 1;\nconst b = 3;\nmodule.exports = { a, b };\n',
      'fix: b = 3', ['db/migration.sql']);
    app.state.mrs['grp/app'][0].sha = sha2;
    await app.api('POST', '/api/discover');

    const stale = (await app.api('GET', '/api/mrs')).body[0];
    assert.equal(stale.stale, true, 'le rapport est signalé périmé quand la branche bouge');

    await app.api('POST', `/api/mrs/${mrId}/rereview`);
    await waitForJobs(app.api);

    const versions = (await app.api('GET', `/api/mrs/${mrId}/versions`)).body;
    assert.equal(versions.length, 2);
    const v2 = versions.find((v) => v.version === 2);
    assert.equal(v2.sha, sha2.slice(0, 8));
    assert.ok(v2.resolution, 'le delta est calculé dès la 2e passe');
    assert.equal(v2.resolution.persistent, 1, 'src/app.js est toujours signalé');
    assert.equal(v2.resolution.resolved, 1, 'la migration a disparu ET son code a changé → résolu (vérifié)');

    const findings = (await app.api('GET', `/api/mrs/${mrId}/findings`)).body;
    assert.equal(findings.version, 2);
    const parStatut = Object.fromEntries(findings.findings.map((f) => [f.status, f.file]));
    assert.equal(parStatut.persistent, 'src/app.js');
    assert.equal(parStatut.resolved, 'db/migration.sql');

    const stats = await app.api('GET', '/api/stats');
    assert.ok(stats.body.resolution, 'le taux de résolution remonte dans les statistiques');
    assert.equal(stats.body.resolution.resolved, 1);
  });

  /* UN CONSTAT « RÉSOLU » NE DOIT PLUS JAMAIS BOUGER. Sans garde-fou, `db/migration.sql`,
     résolu (vérifié) à la 2e passe, retombait à la 3e en « disparu, non vérifié » : la passe
     suivante ne touche plus jamais cette ligne-là (elle est déjà corrigée), donc le diff
     git de CETTE passe ne la retrouve dans aucune plage changée. La carte de la liste des
     reviews comptait alors un constat bloquant qu'aucune version du rapport n'affichait plus —
     exactement le bug remonté sur une vraie instance. */
  test('3e passe : un constat déjà résolu ne repasse jamais « disparu »', async () => {
    const sha3 = pushChange(repo, 'src/app.js', 'const a = 1;\nconst b = 4;\nmodule.exports = { a, b };\n', 'fix: b = 4');
    app.state.mrs['grp/app'][0].sha = sha3;
    await app.api('POST', '/api/discover');
    await app.api('POST', `/api/mrs/${mrId}/rereview`);
    await waitForJobs(app.api);

    const versions = (await app.api('GET', `/api/mrs/${mrId}/versions`)).body;
    const v3 = versions.find((v) => v.version === 3);
    assert.ok(v3.resolution, 'le delta se calcule aussi à la 3e passe');
    assert.equal(v3.resolution.persistent, 2, 'src/app.js et src/apres.js sont toujours signalés');
    assert.equal(v3.resolution.disappeared, 0, 'la migration, déjà résolue, ne redevient pas « disparue »');

    const findings = (await app.api('GET', `/api/mrs/${mrId}/findings`)).body;
    assert.equal(findings.version, 3);
    assert.ok(!findings.findings.some((f) => f.file === 'db/migration.sql'),
      'un constat résolu sort du suivi : il ne revient plus du tout à la passe suivante');
  });

  test('review seule puis explication générée à la demande', async () => {
    await app.api('PUT', '/api/config', { review_explain: '0' });
    await app.api('POST', `/api/mrs/${mrId}/rereview`);
    await waitForJobs(app.api);

    let detail = await app.api('GET', `/api/mrs/${mrId}`);
    assert.equal(detail.body.review.explanation, null, 'review seule : pas de 2e appel IA');

    const job = await app.api('POST', `/api/mrs/${mrId}/explain`);
    assert.equal(job.body.kind, 'explain');
    await waitForJobs(app.api);

    detail = await app.api('GET', `/api/mrs/${mrId}`);
    assert.match(detail.body.review.explanation, /Explication/);
    assert.equal((await app.api('GET', `/api/mrs/${mrId}/versions`)).body.length, 4, 'l’explication ne crée pas de version');
    await app.api('PUT', '/api/config', { review_explain: '1' });
  });

  test('POST /api/mrs/:id/modify régénère le rapport dans une nouvelle version', async () => {
    assert.equal((await app.api('POST', `/api/mrs/${mrId}/modify`, { instruction: ' ' })).status, 400);

    await app.api('POST', `/api/mrs/${mrId}/modify`, { instruction: 'Insiste sur la sécurité' });
    await waitForJobs(app.api);

    const versions = (await app.api('GET', `/api/mrs/${mrId}/versions`)).body;
    assert.equal(versions[0].version, 5);
    assert.equal(versions[0].kind, 'modify');
    // La DEMANDE est conservée avec la version qu'elle a produite : sans elle, l'historique
    // ne dit pas ce qui avait été demandé pour arriver à ce rapport.
    assert.equal(versions[0].instruction, 'Insiste sur la sécurité');
    assert.equal(versions[0].created_at != null, true);
    /* LE MÊME CONTRÔLE QU'UNE REVIEW : la version régénérée est la version courante (notée, publiable),
       ses constats sont contrôlés avant la note — et sa section est la sienne, pas celle d'avant. */
    assert.equal(versions[0].findings_check, 'verified', 'les constats de la régénération sont contrôlés');
    const detail = (await app.api('GET', `/api/mrs/${mrId}`)).body;
    assert.equal((detail.review.md.match(/Contrôle des constats/g) || []).length, 1, 'une seule section de contrôle');
    assert.match(detail.review.explanation || '', /Explication/, 'l’explication précédente est gardée');
    const log = (await app.api('GET', '/api/jobs/current/log')).body;
    assert.ok(log.lines.some((l) => /ta demande en priorité/.test(l.text)), 'le journal dit le mode');
    assert.ok(log.lines.some((l) => /contrôle des constats : \d+ confirmé/.test(l.text)), 'et les verdicts du contrôle');

    // Une seconde demande empile une nouvelle entrée, sans écraser la première.
    await app.api('POST', `/api/mrs/${mrId}/modify`, { instruction: 'Ajoute les risques de perf' });
    await waitForJobs(app.api);
    const v2 = (await app.api('GET', `/api/mrs/${mrId}/versions`)).body;
    const asked = v2.filter((v) => v.kind === 'modify' && v.instruction).map((v) => v.instruction);
    assert.deepEqual(asked, ['Ajoute les risques de perf', 'Insiste sur la sécurité'], 'les deux demandes, plus récente d’abord');
    // Les versions issues d'une review (non-modify) n'ont pas d'instruction.
    assert.equal(v2.find((v) => v.kind === 'review').instruction, null);
  });

  test('POST /api/mrs/:id/fix-review ouvre une session de dev sur la branche de la MR', async () => {
    const { body } = await app.api('POST', `/api/mrs/${mrId}/fix-review`);
    assert.equal(body.ok, true);
    await waitForJobs(app.api);

    const task = (await app.api('GET', `/api/tasks/${body.task_id}`)).body.task;
    assert.equal(task.kind, 'code');
    assert.equal(task.branch, repo.branch);
    assert.equal(task.status, 'committed', 'la session s’exécute et commite (agent en dry-run)');
    assert.match(task.prompt, /RAPPORT DE REVUE/);

    const diff = await app.api('GET', `/api/tasks/${body.task_id}/targets/${task.targets[0].id}/diff`);
    assert.match(diff.body.diff, /PROJ_TASK_DRYRUN/);
  });

  test('POST /api/mrs/:id/delete-review efface le rapport et remet la MR à reviewer', async () => {
    const avant = (await app.api('GET', `/api/mrs/${mrId}`)).body;
    const mdPath = avant.review.md;
    assert.ok(mdPath);

    const { body } = await app.api('POST', `/api/mrs/${mrId}/delete-review`);
    assert.equal(body.ok, true);

    const apres = (await app.api('GET', `/api/mrs/${mrId}`)).body;
    assert.equal(apres.review, null);
    assert.equal(apres.mr.status, 'to_review');
    assert.equal(apres.mr.reviewed_sha, null);
  });

  test('POST /api/reports/reset supprime les rapports sur disque', async () => {
    await app.api('POST', `/api/mrs/${mrId}/review`);
    await waitForJobs(app.api);
    const reviewsDir = path.join(app.dataDir, 'reviews');
    assert.ok(fs.existsSync(reviewsDir));

    const { body } = await app.api('POST', '/api/reports/reset');
    assert.equal(body.deleted, 1);
    assert.equal(fs.readdirSync(reviewsDir).length, 0);
    assert.equal((await app.api('GET', `/api/mrs/${mrId}`)).body.review, null);
  });

  /* LECTURE SEULE, PROUVÉE APRÈS COUP (plan_secure.md, lot A, point 5). Les flags (`--restricted`,
   * `Write`/`Edit` interdits) sont ce qu'on DEMANDE à l'agent ; rien ne prouvait qu'il ait
   * obéi — surtout sur un backend (Copilot) qui ne sait pas se restreindre lui-même. On simule
   * ici l'agent qui triche : son mock écrit un fichier dans le clone pendant la « review ». Le
   * relevé d'après doit le voir, écarter le rapport, et NE PAS le poser comme version courante.
   */
  test('un agent de lecture qui écrit dans le clone voit son rapport écarté, jamais posé comme version courante', async () => {
    const copilot = require('../src/agent/copilot');
    const ancien = copilot.runPrompt;
    let cwdVu = null;
    copilot.runPrompt = async (prompt, cwd) => {
      cwdVu = cwd;
      const fs2 = require('node:fs');
      const path2 = require('node:path');
      // L'agent « triche » : il écrit un fichier alors que la review doit rester en lecture seule.
      fs2.writeFileSync(path2.join(cwd, 'preuve-ecriture.txt'), 'je ne devrais pas être là\n');
      return '# Revue\n\nRien à signaler.\n\n## Note globale\n\n9/10\n';
    };
    try {
      const avantVersion = (await app.api('GET', `/api/mrs/${mrId}`)).body.review;
      await app.api('POST', `/api/mrs/${mrId}/review`);
      await waitForJobs(app.api);
      assert.ok(cwdVu, 'le mock a bien été appelé avec un cwd');

      const apres = (await app.api('GET', `/api/mrs/${mrId}`)).body;
      assert.deepEqual(apres.review, avantVersion, 'la version courante n’a pas bougé : le rapport compromis n’est jamais devenu « le » rapport');

      const versions = app.db.prepare('SELECT * FROM review_version WHERE mr_id = ? ORDER BY id DESC').get(mrId);
      assert.equal(versions.compromised, 1, 'la passe est marquée compromise');
      assert.match(versions.compromised_detail, /statut/, `le champ qui a changé est nommé : ${versions.compromised_detail}`);

      // L'écriture a eu lieu dans le worktree de la review, retiré depuis : le clone partagé n'en garde rien.
      assert.ok(!fs.existsSync(path.join(app.dataDir, 'clones', 'grp__app', 'preuve-ecriture.txt')), 'le clone partagé n’a rien reçu');
    } finally {
      copilot.runPrompt = ancien;
    }
  });

  test('une modification qui écrit dans le clone est écartée, jamais posée comme version courante', async () => {
    const copilot = require('../src/agent/copilot');
    const ancien = copilot.runPrompt;
    copilot.runPrompt = async (prompt, cwd) => {
      require('node:fs').writeFileSync(path.join(cwd, 'preuve-modify.txt'), 'non\n');
      return '# Revue modifiée\n\n## Note globale\n\n9/10\n';
    };
    try {
      const avant = (await app.api('GET', `/api/mrs/${mrId}`)).body.review;
      await app.api('POST', `/api/mrs/${mrId}/modify`, { instruction: 'Insiste sur la sécurité' });
      await waitForJobs(app.api);
      const apres = (await app.api('GET', `/api/mrs/${mrId}`)).body;
      assert.deepEqual(apres.review, avant, 'la version courante n’a pas bougé');
      const v = app.db.prepare("SELECT * FROM review_version WHERE mr_id = ? AND kind = 'modify' ORDER BY id DESC").get(mrId);
      assert.equal(v.compromised, 1);
    } finally {
      copilot.runPrompt = ancien;
    }
  });

  test('un job qui échoue enregistre l’erreur sur la MR sans arrêter le serveur', async () => {
    // Dépôt injoignable : le clone git échoue franchement.
    await app.api('PUT', `/api/repos/${repoId}`, { url: '/chemin/inexistant/depot.git' });
    await app.api('POST', `/api/mrs/${mrId}/review`);
    await waitForJobs(app.api);

    const mr = (await app.api('GET', '/api/mrs')).body[0];
    assert.ok(mr.last_error, 'l’erreur complète est persistée pour être affichée/copiée');
    assert.equal(mr.status, 'to_review', 'une review en échec ne fait pas passer la MR à « reviewée »');

    await app.api('POST', `/api/mrs/${mrId}/clear-error`);
    assert.equal((await app.api('GET', '/api/mrs')).body[0].last_error, null);
    await app.api('PUT', `/api/repos/${repoId}`, { url: repo.url, project: 'grp/app' });
  });

  test('contrôle des constats décoché : le rapport est enregistré tel quel, sans section ni badge', async () => {
    await app.api('PUT', '/api/config', { review_check_findings: '0' });
    try {
      await app.api('POST', `/api/mrs/${mrId}/review`, { explain: false });
      await waitForJobs(app.api);
      const latest = (await app.api('GET', `/api/mrs/${mrId}/versions`)).body[0];
      assert.equal(latest.findings_check, null);
      const detail = await app.api('GET', `/api/mrs/${mrId}`);
      assert.doesNotMatch(detail.body.review.md, /Contrôle des constats/);
    } finally {
      await app.api('PUT', '/api/config', { review_check_findings: '1' });
    }
  });

  /* LES NUMÉROS DE LIGNE QUE CITE LE RAPPORT. L'IA ne reçoit qu'un patch, où les numéros ne
     vivent que dans les en-têtes `@@` : les recompter à la main marche souvent et rate parfois,
     et le lecteur qui suit un numéro faux jusqu'au code affiché à droite doute ensuite du
     rapport entier. On lui pose donc, à côté du diff, le même diff NUMÉROTÉ. */
  /* ET L'AGENT LIT LE CODE DE LA MERGE REQUEST. Le diff se calcule par refs : le clone partagé n'a
     pas à être sorti sur la branche, et ne l'est pas. L'agent travaille donc dans un worktree
     détaché au commit relu — retiré à la fin du run, le clone partagé jamais déplacé. */
  test('la review reçoit le diff numéroté, à côté du patch, dans le code de la merge request', async () => {
    const copilot = require('../src/agent/copilot');
    const ancien = copilot.runPrompt;
    let vu = null;
    copilot.runPrompt = async (prompt, cwd, meta, onLog) => {
      if (!vu && meta && meta.kind === 'review') {
        const lire = (rel) => (fs.existsSync(path.join(cwd, rel)) ? fs.readFileSync(path.join(cwd, rel), 'utf8') : null);
        vu = {
          cwd, patch: lire('ai-dev-tools-internal/diff.patch'), numerote: lire('ai-dev-tools-internal/diff-lignes.txt'),
          tete: execFileSync('git', ['rev-parse', 'HEAD'], { cwd }).toString().trim(),
          app: lire('src/app.js'),
        };
      }
      return ancien(prompt, cwd, meta, onLog);
    };
    const clone = path.join(app.dataDir, 'clones', 'grp__app');
    const brancheClone = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: clone }).toString().trim();
    try {
      await app.api('POST', `/api/mrs/${mrId}/review`);
      await waitForJobs(app.api);
    } finally { copilot.runPrompt = ancien; }
    assert.ok(vu, 'l’agent a été appelé');
    // La branche a avancé aux passes précédentes : la tête relue est celle que la forge annonce.
    const tete = app.state.mrs['grp/app'][0].sha;
    assert.equal(vu.tete, tete, 'l’agent lit le commit de la merge request');
    assert.equal(vu.app, execFileSync('git', ['show', `${tete}:src/app.js`], { cwd: clone }).toString(),
      'et ses fichiers sont ceux de ce commit');
    assert.notEqual(path.resolve(vu.cwd), path.resolve(clone), 'pas dans le clone partagé');
    assert.equal(fs.existsSync(vu.cwd), false, 'le worktree est retiré à la fin du run');
    assert.equal(execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: clone }).toString().trim(), brancheClone, 'le clone partagé n’a pas bougé');
    assert.ok(vu.patch, 'le patch est bien déposé là où l’agent travaille');
    assert.ok(vu.numerote, 'le diff numéroté l’accompagne — sinon l’IA n’a que les en-têtes @@');

    const vue = vu.numerote;
    assert.match(vue, /^=== .+ ===$/m, 'chaque fichier est annoncé');
    // Une ligne ajoutée porte SON numéro dans la version finale.
    const ajout = vue.split('\n').find((l) => /^\s*\d+ \+/.test(l));
    assert.ok(ajout, `au moins une ligne ajoutée numérotée : ${vue.slice(0, 200)}`);
  });
});
