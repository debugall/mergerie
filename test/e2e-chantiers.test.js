'use strict';
/* LES CHANTIERS (`workspace.md`) — un objectif d'équipe qui RELIE des objets existants.
 *
 * Ce qui se vérifie ici : la composition calculée (critères, périmètre qui RESTREINT, liens qui
 * complètent ou excluent), le journal de décisions (remplacer, abandonner, propositions d'agent),
 * le bloc envoyé aux agents sous un budget COMMUN à tous les chantiers d'une session, et le partage
 * (renommage à l'import, proposition jamais partagée).
 *
 * `src/` NE SE CHARGE QU'APRÈS `startApp()` : un require en tête viserait la base réelle.
 * Un seul `startApp()` pour tout le fichier.
 */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app');

// Les lignes de décision du bloc d'UN chantier : l'ordre du budget se lit chantier par chantier.
const lignesDe = (texte, nom) => {
  const i = texte.indexOf(`Chantier « ${nom} »`);
  const j = texte.indexOf('Chantier « ', i + 1);
  return texte.slice(i, j === -1 ? undefined : j).split('\n').filter((l) => l.startsWith('- '));
};

describe('Chantiers', () => {
  let app;
  let repoA;
  let repoB;
  let mrBranche;
  let mrCle;
  let mrHors;
  let mrAutreDepot;
  let decisions;
  let chantiers;

  before(async () => {
    app = await startApp();
    await app.configure();
    const d = app.db;
    repoA = d.prepare("INSERT INTO repo (project, forge, url, created_at) VALUES ('grp/api', 'gitlab', 'http://a', datetime('now'))").run().lastInsertRowid;
    repoB = d.prepare("INSERT INTO repo (project, forge, url, created_at) VALUES ('grp/web', 'gitlab', 'http://b', datetime('now'))").run().lastInsertRowid;
    const mr = (repo, iid, branche, cle = null) => d.prepare(`INSERT INTO mr (repo_id, iid, title, source_branch, target_branch, status, ticket_jira_key, updated_at)
      VALUES (?, ?, ?, ?, 'main', 'to_review', ?, datetime('now'))`).run(repo, iid, `MR ${iid}`, branche, cle).lastInsertRowid;
    mrBranche = mr(repoA, 501, 'feat/paiement-sepa');
    mrCle = mr(repoA, 502, 'fix/divers', 'PAY-12');
    mrHors = mr(repoA, 503, 'feat/autre-chose');
    mrAutreDepot = mr(repoB, 504, 'feat/paiement-ui');
    decisions = require('../src/notes/chantiers-decisions');
    chantiers = require('../src/notes/chantiers');
  });
  after(async () => { if (app) await app.stop(); });

  test('créer : critères nettoyés, nom unique sans tenir compte de la casse', async () => {
    const r = await app.api('POST', '/api/workspaces', {
      name: 'Paiement', goal: 'Livrer SEPA',
      criteria: { tickets: 'pay-12, PAY-12 n_importe', branches: ['feat/paiement'], repos: [] },
    });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.body.criteria.tickets, ['PAY-12'], 'clé en majuscules, doublon et clé invalide retirés');
    assert.deepEqual(r.body.criteria.branches, ['feat/paiement']);
    const doublon = await app.api('POST', '/api/workspaces', { name: 'paiement' });
    assert.equal(doublon.status, 409, doublon.text);
  });

  test('la composition : branche et clé de ticket attrapent, le périmètre restreint, les liens complètent', async () => {
    const ws = (await app.api('GET', '/api/workspaces')).body.find((w) => w.name === 'Paiement');
    let page = (await app.api('GET', `/api/workspaces/${ws.uid}`)).body;
    let ids = page.contenu.mrs.map((m) => m.id).sort();
    assert.deepEqual(ids, [mrBranche, mrCle, mrAutreDepot].sort());
    assert.equal(page.contenu.mrs.find((m) => m.id === mrCle).raison.critere, 'ticket', 'chaque ligne dit pourquoi elle est là');

    // Un périmètre de dépôts RESTREINT : la MR de l'autre dépôt sort, aucune MR de grp/api n'entre pour autant.
    await app.api('PUT', `/api/workspaces/${ws.uid}`, { criteria: { ...page.criteria, repos: ['gitlab/grp/api'] } });
    page = (await app.api('GET', `/api/workspaces/${ws.uid}`)).body;
    ids = page.contenu.mrs.map((m) => m.id).sort();
    assert.deepEqual(ids, [mrBranche, mrCle].sort());

    // Inclure ce qu'aucun critère n'attrape, exclure un faux positif.
    assert.equal((await app.api('POST', `/api/workspaces/${ws.uid}/links`, { kind: 'mr', id: mrHors })).status, 200);
    assert.equal((await app.api('POST', `/api/workspaces/${ws.uid}/links`, { kind: 'mr', id: mrCle, mode: 'exclude' })).status, 200);
    page = (await app.api('GET', `/api/workspaces/${ws.uid}`)).body;
    ids = page.contenu.mrs.map((m) => m.id).sort();
    assert.deepEqual(ids, [mrBranche, mrHors].sort());
    assert.equal(page.links[0].ref, 'gitlab/grp/api!503', 'un lien se note par clé naturelle, jamais par id local');

    // Retirer l'exclusion : la MR revient.
    await app.api('DELETE', `/api/workspaces/${ws.uid}/links/mr/${mrCle}`);
    page = (await app.api('GET', `/api/workspaces/${ws.uid}`)).body;
    assert.ok(page.contenu.mrs.some((m) => m.id === mrCle));
  });

  test('le journal : remplacer garde l’historique, abandonner retire du prompt', async () => {
    const ws = (await app.api('GET', '/api/workspaces')).body.find((w) => w.name === 'Paiement');
    const d1 = (await app.api('POST', `/api/workspaces/${ws.uid}/decisions`, { title: 'Pas de nouvelle dépendance', body: 'on garde la stack' })).body;
    const d2 = (await app.api('POST', `/api/workspace-decisions/${d1.uid}/replace`, { title: 'Une dépendance seulement si validée' })).body;
    const d3 = (await app.api('POST', `/api/workspaces/${ws.uid}/decisions`, { title: 'IBAN masqué dans les logs' })).body;
    await app.api('POST', `/api/workspace-decisions/${d3.uid}/abandon`);
    const journal = (await app.api('GET', `/api/workspaces/${ws.uid}`)).body.decisions;
    assert.equal(journal.find((x) => x.uid === d1.uid).status, 'remplacee');
    assert.equal(journal.find((x) => x.uid === d1.uid).replaced_by, d2.uid);
    assert.equal(journal.find((x) => x.uid === d3.uid).status, 'abandonnee');
    const r = await app.api('POST', `/api/workspace-decisions/${d3.uid}/abandon`);
    assert.equal(r.status, 400, 'une décision abandonnée ne s’abandonne pas deux fois');

    const bloc = decisions.blocPour('mr', mrBranche, { repoIds: [repoA] });
    assert.equal(bloc.n, 1);
    assert.match(bloc.texte, /Une dépendance seulement si validée/);
    assert.doesNotMatch(bloc.texte, /Pas de nouvelle dépendance|IBAN masqué/);
    assert.match(bloc.texte, /<<<DONNEE [0-9a-f]+ /, 'les décisions arrivent encadrées comme une donnée');
  });

  test('deux chantiers : les deux blocs, un seul budget, les plus récentes d’abord', async () => {
    const autre = (await app.api('POST', '/api/workspaces', { name: 'Refonte UI', criteria: { branches: ['feat/paiement-sepa'] } })).body;
    for (let i = 0; i < 6; i += 1) {
      await app.api('POST', `/api/workspaces/${autre.uid}/decisions`, { title: `Décision UI ${i} ${'x'.repeat(80)}` });
    }
    await app.api('PUT', '/api/config', { workspace_prompt_budget: '300' });
    const b = decisions.blocPour('mr', mrBranche, { repoIds: [repoA] });
    assert.equal(b.chantiers.length, 2, 'la MR est dans les deux chantiers');
    assert.match(b.texte, /Paiement/);
    assert.match(b.texte, /Refonte UI/);
    assert.ok(b.n < 7, `le budget commun coupe (${b.n} transmises)`);
    assert.match(b.texte, /Décision UI 5/, 'la plus récente passe d’abord');
    assert.match(b.texte, /non inclus/, 'une ligne dit combien sont restées de côté');
    await app.api('PUT', '/api/config', { workspace_prompt_budget: '2000' });
  });

  test('une décision portée par un dépôt ne vaut que pour lui', async () => {
    const ws = (await app.api('GET', '/api/workspaces')).body.find((w) => w.name === 'Paiement');
    await app.api('POST', `/api/workspaces/${ws.uid}/decisions`, { title: 'Front seulement', scope_repos: ['gitlab/grp/web'] });
    assert.doesNotMatch(decisions.blocPour('mr', mrBranche, { repoIds: [repoA] }).texte, /Front seulement/);
  });

  test('la page liste les dépôts du chantier, parmi lesquels une décision limite sa portée', async () => {
    const ws = (await app.api('GET', '/api/workspaces')).body.find((w) => w.name === 'Paiement');
    const p = (await app.api('GET', `/api/workspaces/${ws.uid}`)).body;
    assert.ok(p.depots.some((x) => x.ref === 'gitlab/grp/api' && x.project === 'grp/api'), 'le dépôt de ses MR');
    const d = (await app.api('POST', `/api/workspaces/${ws.uid}/decisions`, { title: 'API seulement', scope_repos: ['gitlab/grp/api'] })).body;
    assert.deepEqual(d.scope_repos, ['gitlab/grp/api']);
    assert.match(decisions.blocPour('mr', mrBranche, { repoIds: [repoA] }).texte, /API seulement/);
  });

  test('un chantier SANS décision n’ajoute rien au prompt : ni consigne, ni nom, ni but', async () => {
    const d = app.db;
    const ws = (await app.api('POST', '/api/workspaces', { name: 'Vide', goal: 'Un but', criteria: { branches: ['feat/vide'] } })).body;
    const taskId = d.prepare(`INSERT INTO task (uid, repo_id, branch, kind, prompt, status, created_at, updated_at)
      VALUES ('t-vide', ?, 'feat/vide-1', 'code', 'Coder', 'new', datetime('now'), datetime('now'))`).run(repoA).lastInsertRowid;
    d.prepare("INSERT INTO task_target (task_id, repo_id, branch, status) VALUES (?, ?, 'feat/vide-1', 'new')").run(taskId, repoA);
    assert.equal(decisions.apercu(ws.uid).texte, '');
    const prompt = require('../src/session/taskrunner').buildCodePrompt(d.prepare('SELECT * FROM task WHERE id = ?').get(taskId));
    assert.doesNotMatch(prompt, /DÉCISIONS DE CHANTIER|Vide|Un but|<<<DECISIONS/);
    // Une décision limitée à un AUTRE dépôt : rien non plus pour cette session.
    await app.api('POST', `/api/workspaces/${ws.uid}/decisions`, { title: 'Ailleurs', scope_repos: ['gitlab/grp/web'] });
    assert.equal(decisions.apercu(ws.uid, { repoIds: [repoA] }).texte, '');
    assert.doesNotMatch(require('../src/session/taskrunner').buildCodePrompt(d.prepare('SELECT * FROM task WHERE id = ?').get(taskId)), /DÉCISIONS DE CHANTIER/);
    d.prepare('DELETE FROM task_target WHERE task_id = ?').run(taskId);
    d.prepare('DELETE FROM task WHERE id = ?').run(taskId);
    await app.api('DELETE', `/api/workspaces/${ws.uid}`);
  });

  test('propositions d’agent : lues dans la sortie, jamais partagées ni transmises avant acceptation', async () => {
    const ws = (await app.api('GET', '/api/workspaces')).body.find((w) => w.name === 'Paiement');
    const sortie = `travail fait\n${decisions.DEBUT('n0nce')}\n- Montants en centimes | évite les flottants\n- Montants en centimes | doublon\n${decisions.FIN('n0nce')}`;
    assert.equal(decisions.enregistrerProposees('mr', mrBranche, sortie, 'n0nce', 'test'), 1 + 1, 'une par chantier de l’objet');
    assert.equal(decisions.enregistrerProposees('mr', mrBranche, sortie, 'autre', 'test'), 0, 'un nonce faux ne lit rien');
    const prop = decisions.lister(ws.uid).find((x) => x.status === 'proposee');
    assert.ok(prop);
    assert.doesNotMatch(decisions.blocPour('mr', mrBranche).texte, /Montants en centimes/);
    const reg = require('../src/data/store-registry').REGISTRE.find((e) => e.table === 'workspace_decision');
    assert.equal(reg.partageable(prop, { chantierPartage: () => true }), false, 'une proposition ne quitte pas le poste');
    await app.api('POST', `/api/workspace-decisions/${prop.uid}/accept`, {});
    assert.match(decisions.blocPour('mr', mrBranche).texte, /Montants en centimes/);
    // L'autre chantier refuse la sienne : elle disparaît.
    const autre = (await app.api('GET', '/api/workspaces')).body.find((w) => w.name === 'Refonte UI');
    const p2 = decisions.lister(autre.uid).find((x) => x.status === 'proposee');
    assert.equal((await app.api('POST', `/api/workspace-decisions/${p2.uid}/refuse`)).status, 200);
    assert.ok(!decisions.lister(autre.uid).some((x) => x.uid === p2.uid));
  });

  test('« Pas d’accord » sur un constat de review : la raison devient une décision de chaque chantier', async () => {
    const r = await app.api('POST', '/api/workspaces/disagree-finding', { mr_id: mrBranche, title: 'Requête N+1', reason: 'volume borné à 10 lignes' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.decisions.length, 2);
    assert.equal(r.body.decisions[0].source, 'review');
    assert.equal((await app.api('POST', '/api/workspaces/disagree-finding', { mr_id: mrBranche, title: 'x', reason: '' })).status, 400);
    assert.equal((await app.api('POST', '/api/workspaces/disagree-finding', { mr_id: mrHors + 999, reason: 'r' })).status, 400);
  });

  test('le prompt de codage reçoit les décisions et le nombre transmis est retenu', async () => {
    const d = app.db;
    const taskId = d.prepare(`INSERT INTO task (uid, repo_id, branch, kind, prompt, status, created_at, updated_at)
      VALUES ('t-chantier', ?, 'feat/paiement-sepa-2', 'code', 'Ajouter SEPA', 'new', datetime('now'), datetime('now'))`).run(repoA).lastInsertRowid;
    d.prepare("INSERT INTO task_target (task_id, repo_id, branch, status) VALUES (?, ?, 'feat/paiement-sepa-2', 'new')").run(taskId, repoA);
    const task = d.prepare('SELECT * FROM task WHERE id = ?').get(taskId);
    const prompt = require('../src/session/taskrunner').buildCodePrompt(task);
    assert.match(prompt, /DÉCISIONS DE CHANTIER/);
    assert.match(prompt, /Montants en centimes/);
    assert.match(prompt, /<<<DECISIONS [0-9a-f]+/, 'une passe qui code peut proposer');
    assert.ok(d.prepare('SELECT workspace_decisions_sent n FROM task WHERE id = ?').get(taskId).n > 0);
  });

  test('épinglée : toujours transmise et en tête, même au-delà du budget commun', async () => {
    const ws = (await app.api('GET', '/api/workspaces')).body.find((w) => w.name === 'Paiement');
    const vieille = (await app.api('POST', `/api/workspaces/${ws.uid}/decisions`, { title: `Épinglée ${'y'.repeat(150)}` })).body;
    app.db.prepare("UPDATE workspace_decision SET created_at = '2020-01-01T00:00:00.000Z', confirmed_at = NULL WHERE uid = ?").run(vieille.uid);
    await app.api('PUT', '/api/config', { workspace_prompt_budget: '200' });
    assert.doesNotMatch(decisions.blocPour('mr', mrBranche, { repoIds: [repoA] }).texte, /Épinglée/, 'la plus ancienne sort du budget');
    const r = await app.api('POST', `/api/workspace-decisions/${vieille.uid}/pin`, { pinned: true });
    assert.equal(r.body.pinned, 1);
    const b = decisions.blocPour('mr', mrBranche, { repoIds: [repoA] });
    assert.match(b.texte, /\[⚑\] Épinglée/, 'épinglée : passe malgré le budget');
    const lignes = lignesDe(b.texte, 'Paiement');
    assert.match(lignes[0], /Épinglée/, 'et passe en tête');
    // Le budget est COMMUN : la non épinglée qui passe encore, seule, est la plus récente de TOUS les chantiers.
    assert.equal(b.texte.split('\n').filter((l) => l.startsWith('- ') && !l.includes('[⚑]')).length, 1);
    await app.api('PUT', '/api/config', { workspace_prompt_budget: '2000' });
  });

  test('« Toujours valable » avance la date de dernière confirmation, qui ordonne le budget', async () => {
    const ws = (await app.api('GET', '/api/workspaces')).body.find((w) => w.name === 'Paiement');
    const d = (await app.api('POST', `/api/workspaces/${ws.uid}/decisions`, { title: 'Ancienne mais tenue' })).body;
    assert.ok(d.confirmed_at, 'une décision saisie est confirmée à sa création');
    app.db.prepare("UPDATE workspace_decision SET created_at = '2021-01-01T00:00:00.000Z', confirmed_at = '2021-01-01T00:00:00.000Z' WHERE uid = ?").run(d.uid);
    const c = (await app.api('POST', `/api/workspace-decisions/${d.uid}/confirm`)).body;
    assert.ok(c.confirmed_at > '2026-01-01', c.confirmed_at);
    const lignes = lignesDe(decisions.blocPour('mr', mrBranche, { repoIds: [repoA] }).texte, 'Paiement');
    const nonEpinglees = lignes.filter((l) => !l.includes('[⚑]'));
    assert.match(nonEpinglees[0], /Ancienne mais tenue/, 'reconfirmée : la plus fraîche des non épinglées');
    const doc = require('../src/data/store-registry').REGISTRE.find((e) => e.table === 'workspace_decision')
      .toFile(app.db.prepare('SELECT * FROM workspace_decision WHERE uid = ?').get(d.uid));
    assert.equal(doc.confirmed_at, c.confirmed_at, 'la confirmation voyage avec la décision');
  });

  test('décision de review : portée empreinte + fichier, réservée aux reviews, constat écarté et compté', async () => {
    const r = await app.api('POST', '/api/workspaces/disagree-finding', {
      mr_id: mrCle, title: 'Boucle sans borne', reason: 'la liste fait 3 éléments', fingerprint: 'fp-boucle', file: 'src/pay.js',
    });
    assert.equal(r.status, 200, r.text);
    const d = r.body.decisions[0];
    assert.equal(d.scope_fingerprint, 'fp-boucle');
    assert.equal(d.scope_file, 'src/pay.js');
    assert.deepEqual(d.scope_repos, ['gitlab/grp/api']);
    assert.match(decisions.blocPour('mr', mrCle, { repoIds: [repoA] }).texte, /\[src\/pay\.js · fp-boucle\] Constat écarté/);
    // Une session de codage n'a que faire d'un constat de review.
    const taskId = app.db.prepare("SELECT id FROM task WHERE uid = 't-chantier'").get().id;
    assert.doesNotMatch(decisions.blocPour('task', taskId, { repoIds: [repoA] }).texte, /Boucle sans borne/);
    const ec = decisions.ecartes(mrCle, [
      { fingerprint: 'fp-boucle', file: 'src/pay.js', title: 'Boucle sans borne' },
      { fingerprint: 'fp-boucle', file: 'src/autre.js', title: 'Même empreinte, autre fichier' },
      { fingerprint: 'fp-autre', file: 'src/pay.js', title: 'Autre constat' },
    ]);
    assert.deepEqual(ec.map((x) => x.file), ['src/pay.js'], 'même empreinte ET même fichier');
    // Le rapport lit les écartés sur la version.
    app.db.prepare(`INSERT INTO review_version (mr_id, version, md_path, kind, created_at, workspace_dismissed_json)
      VALUES (?, 1, '/tmp/x.md', 'review', datetime('now'), ?)`).run(mrCle, JSON.stringify(ec));
    const v = (await app.api('GET', `/api/mrs/${mrCle}/versions`)).body[0];
    assert.equal(v.ecartes_chantier.length, 1);
    assert.equal(typeof v.ecartes_chantier[0].workspace, 'string');
  });

  test('« Garder comme décision » sur une réponse, et le champ Chantier de la modale', async () => {
    const d = app.db;
    const taskId = d.prepare("SELECT id FROM task WHERE uid = 't-chantier'").get().id;
    const tg = d.prepare('SELECT id FROM task_target WHERE task_id = ?').get(taskId);
    d.prepare("UPDATE task_target SET status = 'needs_input', questions_json = ? WHERE id = ?").run(JSON.stringify([
      { id: 'q1', question: 'Quel format de date ?', options: [{ value: 'iso', label: 'ISO 8601' }, { value: 'fr', label: 'JJ/MM' }] },
      { id: 'q2', question: 'Logger le montant ?' },
    ]), tg.id);
    const r = await app.api('POST', `/api/tasks/${taskId}/targets/${tg.id}/answer`, { answers: { q1: 'iso', q2: 'non' }, keep: ['q1'] });
    assert.ok([200, 409].includes(r.status), r.text);
    const ws = (await app.api('GET', '/api/workspaces')).body.find((w) => w.name === 'Paiement');
    const q = decisions.lister(ws.uid).find((x) => x.source === 'question');
    assert.ok(q, 'la réponse cochée devient une décision');
    assert.equal(q.title, 'Quel format de date ?');
    assert.equal(q.body, 'ISO 8601', 'une option se lit par son libellé');
    assert.ok(!decisions.lister(ws.uid).some((x) => x.title === 'Logger le montant ?'), 'une réponse non cochée ne devient rien');

    // Le champ « Chantier » : un rattachement manuel posé à la création, dépôt comme hors dépôt.
    const lt = await app.api('POST', '/api/local-tasks', { prompt: 'Doc interne', dirs: [require('node:os').tmpdir()], workspace_uid: ws.uid });
    assert.equal(lt.status, 200, lt.text);
    const page = (await app.api('GET', `/api/workspaces/${ws.uid}`)).body;
    assert.ok(page.contenu.local_sessions.some((s) => s.id === lt.body.id), 'la session hors dépôt est dans le chantier');
    assert.equal(page.contenu.local_sessions.find((s) => s.id === lt.body.id).raison.critere, 'lien');
    const liste = (await app.api('GET', '/api/local-tasks')).body.find((x) => x.id === lt.body.id);
    assert.deepEqual(liste.chantiers.map((w) => w.uid), [ws.uid], 'la pastille de la carte');
  });

  test('partage : « Partager avec l’équipe » pose le chantier et ses décisions, « Ne plus partager » les retire', async () => {
    const store = require('../src/data/store');
    const ws = (await app.api('POST', '/api/workspaces', { name: 'Partage seul', criteria: {} })).body;
    assert.equal(ws.shared, false, 'un chantier se monte d’abord pour soi');
    const d = (await app.api('POST', `/api/workspaces/${ws.uid}/decisions`, { title: 'Une décision d’équipe' })).body;
    const ligneW = () => app.db.prepare('SELECT * FROM workspace WHERE uid = ?').get(ws.uid);
    const ligneD = () => app.db.prepare('SELECT * FROM workspace_decision WHERE uid = ?').get(d.uid);
    assert.equal(store.partageable('workspace', ligneW()), false);
    assert.equal(store.partageable('workspace_decision', ligneD()), false, 'la décision suit son chantier');
    const r = await app.api('POST', `/api/workspaces/${ws.uid}/share`, { shared: true });
    assert.equal(r.status, 200);
    assert.equal(r.body.shared, true);
    assert.equal(store.partageable('workspace', ligneW()), true);
    assert.equal(store.partageable('workspace_decision', ligneD()), true);
    const reg = require('../src/data/store-registry').REGISTRE.find((e) => e.table === 'workspace');
    assert.equal(reg.toFile(ligneW()).shared, undefined, '`shared` ne sort pas dans le fichier');
    assert.equal(reg.fromFile({ uid: 'R1', name: 'Reçu', created_at: 'c' }, { nomPris: () => false }).shared, 1, 'un chantier reçu est partagé');
    await app.api('POST', `/api/workspaces/${ws.uid}/share`, { shared: false });
    assert.equal(store.partageable('workspace_decision', ligneD()), false);
  });

  test('partage : un chantier reçu au nom déjà pris est renommé', () => {
    const reg = require('../src/data/store-registry').REGISTRE.find((e) => e.table === 'workspace');
    const pris = new Set(['paiement', 'paiement (équipe)']);
    const ctx = { nomPris: (table, col, nom) => pris.has(String(nom).toLowerCase()) };
    const r = reg.fromFile({ uid: 'X1', name: 'Paiement', status: 'bizarre', criteria: { epics: ['PAY-1'] }, links: [], created_at: 'c' }, ctx);
    assert.equal(r.name, 'Paiement (équipe) 2');
    assert.equal(r.status, 'actif');
    assert.deepEqual(JSON.parse(r.criteria_json), { epics: ['PAY-1'] });
    const doc = reg.toFile(app.db.prepare("SELECT * FROM workspace WHERE name = 'Paiement'").get());
    assert.equal(doc.name, 'Paiement');
    assert.ok(Array.isArray(doc.links));
  });

  test('un blocage accepté à la main ne compte plus ; une note plus basse le fait revenir ; rétablir l’annule', async () => {
    const ws = (await app.api('POST', '/api/workspaces', { name: 'Seuils', criteria: { branches: ['feat/seuil'] } })).body;
    const id = app.db.prepare(`INSERT INTO mr (repo_id, iid, title, source_branch, target_branch, status, updated_at)
      VALUES (?, 902, 'Note basse', 'feat/seuil-x', 'main', 'to_review', datetime('now'))`).run(repoA).lastInsertRowid;
    app.db.prepare("INSERT INTO review (mr_id, note_value, created_at, updated_at) VALUES (?, 0.55, datetime('now'), datetime('now'))").run(id);
    const page = async () => (await app.api('GET', `/api/workspaces/${ws.uid}`)).body;
    const bloque = (p) => p.blocages.some((b) => b.type === 'note' && b.id === id);
    const compte = async () => (await app.api('GET', '/api/workspaces')).body.find((w) => w.uid === ws.uid).blocages;
    assert.ok(bloque(await page()), '5,5/10 sous le seuil de 6 : ça bloque');
    assert.equal(await compte(), 1);

    const r = await app.api('POST', `/api/workspaces/${ws.uid}/blocages/accept`, { type: 'note', kind: 'mr', id });
    assert.equal(r.status, 200);
    let p = await page();
    assert.equal(bloque(p), false, 'accepté : il ne bloque plus');
    assert.equal(await compte(), 0, 'la liste des chantiers ne le compte plus');
    assert.equal(p.blocages_acceptes.length, 1);
    assert.match(p.blocages_acceptes[0].cle, /^note:mr:gitlab\/grp\/api!902$/, 'une clé naturelle, pas un id local');
    // Partagé avec le chantier : l'acceptation part dans le fichier et revient d'un fichier reçu.
    const reg = require('../src/data/store-registry').REGISTRE.find((e) => e.table === 'workspace');
    const doc = reg.toFile(app.db.prepare('SELECT * FROM workspace WHERE uid = ?').get(ws.uid));
    assert.equal(doc.accepted.length, 1);
    assert.deepEqual(JSON.parse(reg.fromFile({ ...doc, uid: 'R2', name: 'Reçu seuils' }, { nomPris: () => false }).accepted_json), doc.accepted);

    // Une review plus basse : ce n'est plus ce qu'on a accepté, le blocage revient.
    app.db.prepare('UPDATE review SET note_value = 0.4 WHERE mr_id = ?').run(id);
    assert.ok(bloque(await page()), '4/10 : pire que les 5,5 acceptés, ça bloque de nouveau');
    app.db.prepare('UPDATE review SET note_value = 0.55 WHERE mr_id = ?').run(id);
    assert.equal(bloque(await page()), false);

    // Accepter un blocage qui n'existe pas : refusé.
    assert.equal((await app.api('POST', `/api/workspaces/${ws.uid}/blocages/accept`, { type: 'conflit', kind: 'mr', id })).status, 404);
    // Rétablir.
    await app.api('POST', `/api/workspaces/${ws.uid}/blocages/restore`, { cle: p.blocages_acceptes[0].cle });
    p = await page();
    assert.ok(bloque(p), 'rétabli : il bloque de nouveau');
    assert.equal(p.blocages_acceptes.length, 0);
    await app.api('DELETE', `/api/workspaces/${ws.uid}`);
  });

  test('une chaîne en attention bloque ; retirée de la session, elle ne bloque plus', async () => {
    const d = app.db;
    const ws = (await app.api('POST', '/api/workspaces', { name: 'Chaîne retirée', criteria: { branches: ['feat/chaine'] } })).body;
    const taskId = d.prepare(`INSERT INTO task (uid, repo_id, branch, kind, prompt, status, verify_chain, created_at, updated_at)
      VALUES ('t-chaine', ?, 'feat/chaine-1', 'code', 'Coder', 'done', '[1]', datetime('now'), datetime('now'))`).run(repoA).lastInsertRowid;
    d.prepare("INSERT INTO task_target (task_id, repo_id, branch, status) VALUES (?, ?, 'feat/chaine-1', 'done')").run(taskId, repoA);
    d.prepare("INSERT INTO verif_chaine (task_id, steps_json, status, created_at, updated_at) VALUES (?, '[]', 'attention', datetime('now'), datetime('now'))").run(taskId);
    const bloque = async () => (await app.api('GET', `/api/workspaces/${ws.uid}`)).body.blocages.some((b) => b.type === 'chaine' && b.id === taskId);
    assert.equal(await bloque(), true, 'chaîne sur la session, en attention : elle bloque');
    // L'étape de validation retirée de la session (il ne reste que la convergence) : son dernier état reste en base.
    d.prepare('UPDATE task SET verify_chain = NULL WHERE id = ?').run(taskId);
    assert.equal(await bloque(), false, 'retirée : elle ne bloque plus');
    const compte = (await app.api('GET', '/api/workspaces')).body.find((w) => w.uid === ws.uid).blocages;
    assert.equal(compte, 0, 'ni dans la liste');
    d.prepare('DELETE FROM verif_chaine WHERE task_id = ?').run(taskId);
    d.prepare('DELETE FROM task_target WHERE task_id = ?').run(taskId);
    d.prepare('DELETE FROM task WHERE id = ?').run(taskId);
    await app.api('DELETE', `/api/workspaces/${ws.uid}`);
  });

  test('une MR fermée sans merge ne bloque plus et ne compte plus parmi les ouvertes', async () => {
    const ws = (await app.api('POST', '/api/workspaces', { name: 'Fermées', criteria: { branches: ['feat/fermee'] } })).body;
    const id = app.db.prepare(`INSERT INTO mr (repo_id, iid, title, source_branch, target_branch, status, has_conflicts, updated_at)
      VALUES (?, 901, 'Abandonnée', 'feat/fermee-x', 'main', 'to_review', 1, datetime('now'))`).run(repoA).lastInsertRowid;
    const page = async () => (await app.api('GET', `/api/workspaces/${ws.uid}`)).body;
    let p = await page();
    assert.ok(p.blocages.some((b) => b.kind === 'mr' && b.id === id && b.type === 'conflit'), 'ouverte et en conflit : elle bloque');
    assert.equal(p.avancement.mrs.ouvertes, 1);
    // La découverte ne la voit plus parmi les ouvertes : fermée sans merge (ni `merged_at`, ni `closed_at`).
    app.db.prepare('UPDATE mr SET closed_seen = 1 WHERE id = ?').run(id);
    p = await page();
    assert.equal(p.blocages.some((b) => b.kind === 'mr' && b.id === id), false, 'fermée : elle ne bloque plus');
    assert.equal(p.avancement.mrs.ouvertes, 0);
    assert.equal(p.avancement.mrs.total, 1, 'elle reste dans le contenu du chantier');
    await app.api('DELETE', `/api/workspaces/${ws.uid}`);
  });

  test('sortir un ticket de l’epic : il ne compte plus, ses MR sortent avec lui ; le remettre les ramène', async () => {
    const ws = (await app.api('POST', '/api/workspaces', { name: 'Tri epic', criteria: { epics: ['SRT-1'] } })).body;
    const tk = app.db.prepare(`INSERT INTO workspace_ticket (workspace_uid, ticket_key, summary, status, status_category, epic_key, fetched_at)
      VALUES (?, ?, ?, 'À faire', 'new', 'SRT-1', datetime('now'))`);
    tk.run(ws.uid, 'SRT-2', 'Garder');
    tk.run(ws.uid, 'SRT-3', 'Hors sujet');
    const mr = app.db.prepare(`INSERT INTO mr (repo_id, iid, title, source_branch, target_branch, status, ticket_jira_key, updated_at)
      VALUES (?, 950, 'Hors sujet', 'fix/srt-3', 'main', 'to_review', 'SRT-3', datetime('now'))`).run(repoA).lastInsertRowid;
    const page = async () => (await app.api('GET', `/api/workspaces/${ws.uid}`)).body;
    let p = await page();
    assert.equal(p.avancement.tickets.total, 2);
    assert.ok(p.contenu.mrs.some((m) => m.id === mr), 'la MR entre par la clé de son ticket');

    assert.equal((await app.api('POST', `/api/workspaces/${ws.uid}/tickets/exclude`, { key: 'srt-3' })).status, 200);
    p = await page();
    assert.deepEqual(p.tickets.map((x) => x.ticket_key), ['SRT-2'], 'le ticket sort de la liste');
    assert.equal(p.avancement.tickets.total, 1, 'ni dans l’avancement');
    assert.equal(p.contenu.mrs.some((m) => m.id === mr), false, 'sa MR sort avec lui');
    assert.equal(p.tickets_sortis[0].ticket_key, 'SRT-3');
    assert.equal(p.tickets_sortis[0].summary, 'Hors sujet', 'la photo le garde : rien à relire pour le remettre');
    assert.equal(app.db.prepare('SELECT COUNT(*) c FROM workspace_ticket WHERE workspace_uid = ?').get(ws.uid).c, 2);
    // Une epic des critères ne se sort pas : on la retire des critères.
    assert.equal((await app.api('POST', `/api/workspaces/${ws.uid}/tickets/exclude`, { key: 'SRT-1' })).status, 400);

    assert.equal((await app.api('POST', `/api/workspaces/${ws.uid}/tickets/restore`, { key: 'SRT-3' })).status, 200);
    p = await page();
    assert.equal(p.avancement.tickets.total, 2);
    assert.ok(p.contenu.mrs.some((m) => m.id === mr), 'remis : sa MR revient');
    assert.deepEqual(p.tickets_sortis, []);
    await app.api('DELETE', `/api/workspaces/${ws.uid}`);
  });

  test('fin proposée, jamais automatique ; archiver puis supprimer', async () => {
    const ws = (await app.api('GET', '/api/workspaces')).body.find((w) => w.name === 'Refonte UI');
    app.db.prepare(`INSERT INTO workspace_ticket (workspace_uid, ticket_key, summary, status, status_category, fetched_at)
      VALUES (?, 'UI-1', 'Boutons', 'Done', 'done', datetime('now'))`).run(ws.uid);
    app.db.prepare("UPDATE mr SET status = 'merged', merged_at = datetime('now') WHERE id = ?").run(mrBranche);
    const page = (await app.api('GET', `/api/workspaces/${ws.uid}`)).body;
    assert.equal(page.avancement.fin_proposee, true);
    assert.equal(page.status, 'actif', 'proposée seulement : rien ne change tout seul');
    const archive = (await app.api('PUT', `/api/workspaces/${ws.uid}`, { status: 'archive' })).body;
    assert.ok(archive.closed_at);
    assert.equal((await app.api('DELETE', `/api/workspaces/${ws.uid}`)).status, 200);
    assert.equal((await app.api('GET', `/api/workspaces/${ws.uid}`)).status, 404);
    assert.equal(chantiers.parUid(ws.uid), null);
  });
});
