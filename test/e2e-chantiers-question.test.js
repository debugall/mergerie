'use strict';
/* DEMANDER À L'IA SUR DES ÉLÉMENTS D'UN CHANTIER — pages Confluence, sélection, questions de l'IA.
 *
 * Ce qui se vérifie ici :
 * - les pages Confluence d'un chantier : ajoutées par adresse, origine contrôlée, rien de lu à l'ajout ;
 * - la sélection d'une question : seul ce qui appartient au chantier passe, le contexte est lu UNE fois
 *   (un appel Jira, un appel par page), daté, figé dans `contexte-chantier.md`, et la question est rattachée ;
 * - l'IA qui demande une précision : `needs_input`, todo posée, réponses → la réponse arrive, la question
 *   d'origine reste dans le prompt, rien n'est relu.
 *
 * `src/` NE SE CHARGE QU'APRÈS `startApp()`. Un seul `startApp()` pour le fichier.
 */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startApp, waitForJobs } = require('./helpers/app');

const adf = (texte) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: texte }] }] });

describe('Chantier : demander à l’IA sur la sélection', () => {
  let app; let ws; let mrIn; let mrOut;
  const appels = (motif) => app.state.calls.filter((c) => motif.test(c.path));
  const pageUrl = (id) => `${app.gitlabUrl}/wiki/spaces/DEV/pages/${id}/Sequence`;

  before(async () => {
    app = await startApp();
    await app.configure({ jira_url: app.gitlabUrl, jira_email: 'moi@example.com', jira_token: 'jetonjira', jira_watch_minutes: '0' });
    const d = app.db;
    const repo = d.prepare("INSERT INTO repo (project, forge, url, created_at) VALUES ('grp/api', 'gitlab', 'http://a', datetime('now'))").run().lastInsertRowid;
    const mr = (iid, branche) => d.prepare(`INSERT INTO mr (repo_id, iid, title, source_branch, target_branch, status, updated_at)
      VALUES (?, ?, ?, ?, 'main', 'to_review', datetime('now'))`).run(repo, iid, `MR ${iid}`, branche).lastInsertRowid;
    mrIn = mr(701, 'feat/commande-flux');
    mrOut = mr(702, 'feat/ailleurs');
    // La review de la MR : un rapport et un diff sur disque, comme les laisse une vraie review.
    const dir = fs.mkdtempSync(path.join(app.dataDir, 'rv-'));
    fs.writeFileSync(path.join(dir, 'review.md'), 'RAPPORT-MARQUEUR : le flux de commande appelle le stock puis le paiement.');
    fs.writeFileSync(path.join(dir, 'diff.patch'), '+ DIFF-MARQUEUR stock.reserver(commande)\n+ paiement.debiter(commande)');
    d.prepare(`INSERT INTO review (mr_id, md_path, diff_path, note_value, created_at, updated_at)
      VALUES (?, ?, ?, 0.8, datetime('now'), '2026-12-01T10:00:00Z')`).run(mrIn, path.join(dir, 'review.md'), path.join(dir, 'diff.patch'));

    app.state.jiraIssues['PROJ-7'] = { key: 'PROJ-7', fields: {
      summary: 'Passer commande', status: { name: 'En cours', statusCategory: { key: 'indeterminate' } },
      issuetype: { name: 'Story' }, project: { key: 'PROJ', name: 'Boutique' }, description: adf('DESCRIPTION-MARQUEUR : réserver avant de débiter.'),
    } };
    app.state.confluencePages['4242'] = { title: 'Séquence commande', storage: '<p>PAGE-MARQUEUR</p><ac:structured-macro ac:name="plantuml"><ac:plain-text-body><![CDATA[@startuml\nClient -> Stock : reserver\nStock -> Paiement : debiter\nPaiement -> Client : confirmer\n@enduml]]></ac:plain-text-body></ac:structured-macro>' };

    ws = (await app.api('POST', '/api/workspaces', { name: 'Commande', goal: 'Flux de commande', criteria: { tickets: ['PROJ-7'], branches: ['feat/commande'] } })).body;
    await app.api('POST', `/api/workspaces/${ws.uid}/decisions`, { title: 'Réserver avant de débiter', body: 'Toujours le stock d’abord.' });
  });
  after(async () => { if (app) await app.stop(); });

  test('pages Confluence : adresse vérifiée, aucune lecture à l’ajout, retrait', async () => {
    const avant = appels(/\/wiki\//).length;
    const mauvaise = await app.api('POST', `/api/workspaces/${ws.uid}/pages`, { url: 'pas une adresse' });
    assert.equal(mauvaise.status, 400, mauvaise.text);
    const ailleurs = await app.api('POST', `/api/workspaces/${ws.uid}/pages`, { url: 'https://evil.example/wiki/spaces/X/pages/1/Y' });
    assert.equal(ailleurs.status, 400, 'les identifiants ne partent pas vers une autre origine');
    const ok = await app.api('POST', `/api/workspaces/${ws.uid}/pages`, { url: pageUrl(4242) });
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.body.confluence.length, 1);
    assert.equal(ok.body.confluence[0].title, 'Sequence', 'sans libellé, le bout lisible de l’adresse');
    await app.api('POST', `/api/workspaces/${ws.uid}/pages`, { url: pageUrl(5555), title: 'À retirer' });
    const retire = await app.api('DELETE', `/api/workspaces/${ws.uid}/pages`, { url: pageUrl(5555) });
    assert.deepEqual(retire.body.confluence.map((p) => p.url), [pageUrl(4242)]);
    assert.equal(appels(/\/wiki\//).length, avant, 'ajouter une page ne la lit pas');
    const page = (await app.api('GET', `/api/workspaces/${ws.uid}`)).body;
    assert.equal(page.confluence.length, 1, 'la page du chantier les porte');
  });

  test('la sélection ne garde que ce qui appartient au chantier, puis le contexte est lu une fois', async () => {
    const page = (await app.api('GET', `/api/workspaces/${ws.uid}`)).body;
    assert.ok(page.contenu.mrs.some((m) => m.id === mrIn), 'la MR de la branche est dans le chantier');
    const r = await app.api('POST', '/api/questions', {
      prompt: 'Le diagramme de séquence est-il entièrement couvert par ce qui a été implémenté ?',
      ask_questions: true,
      chantier_selection: { workspace_uid: ws.uid, mrs: [mrIn, mrOut], tickets: ['PROJ-7', 'AUTRE-1'], pages: [pageUrl(4242), pageUrl(9999)] },
    });
    assert.equal(r.status, 200, r.text);
    const q = r.body;
    assert.deepEqual(q.chantier_selection, { workspace_uid: ws.uid, mrs: [mrIn], tickets: ['PROJ-7'], pages: [pageUrl(4242)], plans: [] },
      'une MR, un ticket ou une page hors du chantier ne passe pas');
    assert.equal(q.ask_questions, 1);

    // Rattachée au chantier : elle apparaît dans ses « Échanges avec l'IA », sans compter dans l'avancement.
    const apres = (await app.api('GET', `/api/workspaces/${ws.uid}`)).body;
    assert.ok(apres.contenu.questions.some((x) => x.id === q.id));

    const jiraAvant = appels(/\/rest\/api\/3\/search/).length;
    const wikiAvant = appels(/\/wiki\//).length;
    await app.api('POST', `/api/questions/${q.id}/run`);
    await waitForJobs(app.api);

    const lu = (await app.api('GET', '/api/questions')).body.find((x) => x.id === q.id);
    assert.equal(lu.status, 'needs_input', 'en dry-run, l’IA demande d’abord une précision');
    assert.equal(lu.questions.length, 2);
    assert.equal(appels(/\/rest\/api\/3\/search/).length - jiraAvant, 1, 'un seul appel Jira pour les tickets');
    assert.equal(appels(/\/wiki\//).length - wikiAvant, 1, 'un appel par page');
    assert.equal(app.db.prepare("SELECT COUNT(*) n FROM todo WHERE auto_kind = 'ask_question'").get().n, 0,
      'aucune todo automatique : l’attente se lit sur la pastille et dans « À faire »');

    const ctx = fs.readFileSync(path.join(app.dataDir, 'tasks', 'ask', String(q.id), 'contexte-chantier.md'), 'utf8');
    for (const m of ['RAPPORT-MARQUEUR', 'DIFF-MARQUEUR', 'DESCRIPTION-MARQUEUR', 'PAGE-MARQUEUR', 'Stock -> Paiement : debiter']) {
      assert.ok(ctx.includes(m), `le contexte porte ${m}`);
    }
    assert.ok(!ctx.includes('MR 702'), 'la MR hors chantier n’y est pas');
    assert.match(ctx, /2026-12-01/, 'chaque élément est daté');

    // Les décisions du chantier suivent la question : le journal du job le dit.
    const logs = app.db.prepare('SELECT text FROM job_log ORDER BY id').all().map((x) => x.text).join('\n');
    assert.match(logs, /décision de chantier transmise|decision passed/);
  });

  test('répondre à l’IA : la réponse arrive, rien n’est relu', async () => {
    const q = (await app.api('GET', '/api/questions')).body.find((x) => x.status === 'needs_input');
    const wikiAvant = appels(/\/wiki\//).length;
    const vide = await app.api('POST', `/api/questions/${q.id}/answer`, { answers: {} });
    assert.equal(vide.status, 400, 'aucune réponse : refusé');
    const r = await app.api('POST', `/api/questions/${q.id}/answer`, {
      answers: { q1: 'decorator', q2: 'Non, rien à migrer.' }, keep: ['q2'],
    });
    assert.equal(r.status, 200, r.text);
    await waitForJobs(app.api);
    const lu = (await app.api('GET', '/api/questions')).body.find((x) => x.id === q.id);
    assert.equal(lu.status, 'done', lu.last_error || '');
    assert.equal(lu.questions[1].answer, 'Non, rien à migrer.', 'les réponses restent dans l’historique');
    assert.equal(appels(/\/wiki\//).length, wikiAvant, 'le contexte figé est réutilisé, pas relu');
    const md = (await app.api('GET', `/api/questions/${q.id}/md`)).body.md;
    assert.ok(md.startsWith('# Le diagramme de séquence'), 'la réponse porte la question posée, pas les réponses');
    // « Garder comme décision » : la réponse devient une décision du chantier.
    const dec = (await app.api('GET', `/api/workspaces/${ws.uid}`)).body.decisions;
    assert.ok(dec.some((x) => x.body === 'Non, rien à migrer.'), 'la réponse gardée devient une décision');
    // Répondre deux fois : refusé, la question n'attend plus.
    assert.equal((await app.api('POST', `/api/questions/${q.id}/answer`, { answers: { q1: 'x' } })).status, 400);
  });

  test('répondu ailleurs : l’attente se solde sans relancer', async () => {
    const q = (await app.api('POST', '/api/questions', { prompt: 'Autre question', ask_questions: true, workspace_uid: ws.uid })).body;
    await app.api('POST', `/api/questions/${q.id}/run`);
    await waitForJobs(app.api);
    assert.equal((await app.api('GET', `/api/questions/${q.id}`)).body.task.status, 'needs_input');
    const r = await app.api('POST', `/api/questions/${q.id}/answer`, { elsewhere: true });
    assert.equal(r.status, 200, r.text);
    assert.equal((await app.api('GET', `/api/questions/${q.id}`)).body.task.status, 'done');
    // Le champ « Chantier » rattache aussi une question sans sélection.
    const page = (await app.api('GET', `/api/workspaces/${ws.uid}`)).body;
    assert.ok(page.contenu.questions.some((x) => x.id === q.id));
  });

  test('un plan du chantier se coche aussi : sa version courante part dans le contexte, sans appel', async () => {
    const d = app.db;
    const plan = (label, cles) => d.prepare(`INSERT INTO jira_plan (uid, label, ticket_keys_json, status, created_at, updated_at)
      VALUES (?, ?, ?, 'done', datetime('now'), datetime('now'))`).run(`plan-${label}`, label, JSON.stringify(cles)).lastInsertRowid;
    const dedans = plan('Ordre commande', ['PROJ-7']);
    const dehors = plan('Ailleurs', ['AUTRE-1']);
    const vide = plan('Sans résultat', ['PROJ-7']);
    const dir = fs.mkdtempSync(path.join(app.dataDir, 'plan-'));
    const version = (id, n, texte) => {
      const f = path.join(dir, `p${id}-v${n}.md`);
      fs.writeFileSync(f, texte);
      d.prepare("INSERT INTO jira_plan_version (plan_id, version, origin, md_path, result_json, created_at) VALUES (?, ?, 'run', ?, '{}', '2026-12-02T09:00:00Z')").run(id, n, f);
    };
    version(dedans, 1, 'PLAN-ANCIEN');
    version(dedans, 2, 'PLAN-MARQUEUR : PROJ-7 en premier.');
    version(dehors, 1, 'PLAN-DEHORS');
    const page = (await app.api('GET', `/api/workspaces/${ws.uid}`)).body;
    assert.ok(page.contenu.plans.some((x) => x.id === dedans), 'le plan qui porte un ticket du chantier en fait partie');

    const r = await app.api('POST', '/api/questions', { prompt: 'Le plan est-il encore bon ?', chantier_selection: { workspace_uid: ws.uid, plans: [dedans, dehors, vide] } });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.body.chantier_selection, { workspace_uid: ws.uid, mrs: [], tickets: [], pages: [], plans: [dedans, vide] }, 'un plan hors du chantier ne passe pas');
    const jiraAvant = appels(/\/rest\/api\/3\/search/).length;
    await app.api('POST', `/api/questions/${r.body.id}/run`);
    await waitForJobs(app.api);
    assert.equal(appels(/\/rest\/api\/3\/search/).length, jiraAvant, 'un plan est déjà en base : aucun appel');
    const ctx = fs.readFileSync(path.join(app.dataDir, 'tasks', 'ask', String(r.body.id), 'contexte-chantier.md'), 'utf8');
    assert.ok(ctx.includes('PLAN-MARQUEUR'), 'la version courante');
    assert.ok(!ctx.includes('PLAN-ANCIEN') && !ctx.includes('PLAN-DEHORS'));
    assert.match(ctx, /Sans résultat/, 'un plan sans version est dit, pas ignoré');
    assert.match(ctx, /version 2/);

    const trop = await app.api('POST', '/api/questions', { prompt: 'x', chantier_selection: { workspace_uid: ws.uid, plans: [dedans, vide, plan('P3', ['PROJ-7']), plan('P4', ['PROJ-7'])] } });
    assert.equal(trop.status, 400, 'trois plans au plus');
  });

  test('sans « l’IA peut poser des questions », elle répond directement', async () => {
    const q = (await app.api('POST', '/api/questions', { prompt: 'Une question directe' })).body;
    await app.api('POST', `/api/questions/${q.id}/run`);
    await waitForJobs(app.api);
    assert.equal((await app.api('GET', `/api/questions/${q.id}`)).body.task.status, 'done');
  });
});
