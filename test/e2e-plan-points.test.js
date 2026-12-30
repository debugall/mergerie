'use strict';
/* LES POINTS D'UN PLAN DE TICKETS — valider un à un, figer, lancer, traiter, rendre compte.
 *
 * Ce qui se vérifie ici, par le VRAI chemin (un faux agent dont le test écrit la réponse, pas le dry-run) :
 * - valider suppose ses prérequis validés ; dévalider un prérequis d'un point validé est refusé ;
 * - un suivi où l'agent RÉÉCRIT un point validé (texte, prérequis) ou le RETIRE : la version rangée le garde tel
 *   quel, et le journal le dit ; ce que l'agent propose APRÈS un point figé passe ;
 * - une relance complète du plan et le suivi reçoivent la liste des points figés et le résultat des traités ;
 * - « traité » à la main ; un résultat écrit ou déposé ; le résultat de la session lancée depuis le point ;
 * - un ticket à créer se relie à un ticket Jira existant, et à lui seul ;
 * - une session créée avec `plan_item` s'affiche sur le point.
 *
 * `src/` NE SE CHARGE QU'APRÈS `startApp()`. Un seul `startApp()` pour le fichier. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startApp, makeRemoteRepo, attendreServeur, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR } = require('./helpers/app');
const { creerFauxAgent } = require('./helpers/faux-agent');

const { dispo } = navigateurDispo();
const adf = (texte) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: texte }] }] });
const TICKETS = '[{"key":"PAN-1","summary":"Socle","statusCategory":"new"},{"key":"PAN-2","summary":"Panier","statusCategory":"new"},{"key":"PAN-3","summary":"Paiement","statusCategory":"new"}]';

describe('Plan de tickets : valider point par point', () => {
  let app; let ws; let faux; let plan; let dryAvant; let idRacine;
  const lire = async () => (await app.api('GET', `/api/jira/plans/${plan.id}`)).body;
  const point = (v, ref) => v.items.find((x) => x.ref === ref);
  const etat = (ref, state) => app.api('POST', `/api/jira/plans/${plan.id}/items/${ref}/state`, { state });
  /* Une passe qui échoue se lit tout de suite : attendre 90 s une version qui ne viendra pas ne dit rien. */
  const fini = async (n) => attendreServeur(async () => {
    const v = await lire();
    if (v.status === 'error') throw new Error(`le plan est en erreur : ${v.last_error}`);
    return v.version === n && v.status === 'done';
  }, `la version ${n} du plan`, 90000);
  const bloc = (nom, corps, arg = '') => `<<<${nom} {nonce}${arg ? ` ${arg}` : ''}\n${corps}\n${nom} {nonce}>>>`;

  before(async () => {
    app = await startApp();
    await app.configure({ jira_url: app.gitlabUrl, jira_email: 'moi@example.com', jira_token: 'jetonjira', jira_watch_minutes: '0' });
    const racine = fs.mkdtempSync(path.join(app.dataDir, 'plan-points-'));
    const locaux = path.join(racine, 'projets');
    fs.mkdirSync(path.join(locaux, 'api', '.git'), { recursive: true });
    idRacine = (await app.api('POST', '/api/local-roots', { path: locaux })).body.id;
    ws = (await app.api('POST', '/api/workspaces', { name: 'Panier', goal: 'x', criteria: { tickets: ['PAN-1'] } })).body;
    faux = creerFauxAgent(path.join(racine, 'faux-agent'));
    dryAvant = process.env.COPILOT_DRY_RUN;
    process.env.COPILOT_DRY_RUN = '0';
    await app.api('PUT', '/api/config', { agent_bin: faux.bin });
    faux.jouer('*=bien');
    plan = (await app.api('POST', '/api/jira/plans', { label: 'Panier', ticket_keys: ['PAN-1', 'PAN-2', 'PAN-3'], repo_ids: [], workspace_uid: ws.uid,
      local_dirs: [{ root_id: idRacine, name: 'api' }], ask_questions: false })).body;
    // Le prompt porte la balise attendue, comme celui que « Préparer le prompt » compose : le faux agent y lit le nonce.
    app.db.prepare("UPDATE jira_plan SET prompt = ?, nonce = 'ab12cd', tickets_json = ? WHERE id = ?")
      .run('Ordonne ces tickets.\nRends <<<ORDRE ab12cd … ORDRE ab12cd>>>.', TICKETS, plan.id);
  });
  after(async () => {
    if (dryAvant === undefined) delete process.env.COPILOT_DRY_RUN; else process.env.COPILOT_DRY_RUN = dryAvant;
    if (app) await app.stop();
  });

  test('la première version : des prérequis, deux points en parallèle, tout « proposé »', async () => {
    faux.repondrePlan([
      bloc('ORDRE', '1. PAN-1 | après: - | le socle\n2. NOUVEAU-1 | après: PAN-1 | contrat d’API\n3. PAN-2 | après: PAN-1 | en parallèle du contrat\n4. PAN-3 | après: PAN-2, NOUVEAU-1 | à la fin'),
      bloc('COMPLEMENT', 'Préciser la durée du panier.', 'PAN-1'),
      bloc('NOUVEAU', 'Contrat d’API\nDécrire le contrat.', 'NOUVEAU-1'),
      bloc('SYNTHESE', 'Chemin critique : PAN-1.'),
    ].join('\n\n'));
    const lance = await app.api('POST', `/api/jira/plans/${plan.id}/run`, {});
    assert.equal(lance.status, 200, lance.text);
    await fini(1);
    const v = await lire();
    assert.deepEqual(v.levels, [['PAN-1'], ['NOUVEAU-1', 'PAN-2'], ['PAN-3']]);
    assert.deepEqual(v.items.map((x) => x.state), ['proposed', 'proposed', 'proposed', 'proposed']);
    assert.deepEqual(point(v, 'PAN-3').after, ['PAN-2', 'NOUVEAU-1']);
    assert.equal(point(v, 'NOUVEAU-1').title, 'Contrat d’API');
    assert.equal(point(v, 'PAN-1').complement, 'Préciser la durée du panier.');
    assert.equal(point(v, 'PAN-1').title, 'Socle', 'le libellé vient de Jira');
  });

  test('valider suppose ses prérequis ; dévalider un prérequis d’un validé est refusé ; un point inconnu : 404', async () => {
    const tropTot = await etat('PAN-3', 'validated');
    assert.equal(tropTot.status, 400, tropTot.text);
    assert.match(tropTot.text, /PAN-2/);
    assert.equal((await etat('PAN-9', 'validated')).status, 404);
    assert.equal((await etat('PAN-1', 'nimporte')).status, 400);
    assert.equal((await etat('PAN-1', 'validated')).status, 200);
    const v = (await etat('NOUVEAU-1', 'validated')).body;
    assert.equal(point(v, 'NOUVEAU-1').state, 'validated', 'un ticket à créer se valide comme un autre');
    assert.deepEqual(v.item_counts, { proposed: 2, validated: 2, done: 0 });
    const refus = await etat('PAN-1', 'proposed');
    assert.equal(refus.status, 400, 'NOUVEAU-1, validé, dépend de PAN-1');
    assert.match(refus.text, /NOUVEAU-1/);
  });

  test('un suivi où l’agent réécrit, déplace et retire des points validés : ils reviennent tels quels, la suite passe', async () => {
    faux.oublier();
    faux.repondrePlan([
      // PAN-1 passe après PAN-2 et perd son complément ; NOUVEAU-1 est retiré ; un NOUVEAU-2 naît après PAN-1.
      bloc('ORDRE', '1. PAN-2 | après: - | d’abord, finalement\n2. PAN-1 | après: PAN-2 | réécrit\n3. NOUVEAU-2 | après: PAN-1 | migration rendue nécessaire\n4. PAN-3 | après: NOUVEAU-2 | à la fin'),
      bloc('COMPLEMENT', 'Complément réécrit par l’agent.', 'PAN-1'),
      bloc('NOUVEAU', 'Migration\nMigrer les paniers.', 'NOUVEAU-2'),
      bloc('SYNTHESE', 'Revu.'),
    ].join('\n\n'));
    const suivi = await app.api('POST', `/api/jira/plans/${plan.id}/followup`, { instruction: 'Revois la suite.' });
    assert.equal(suivi.status, 200, suivi.text);
    // Pendant la passe, on ne valide rien : elle est partie avec la liste des points figés.
    const pendant = await etat('PAN-2', 'validated');
    assert.ok([409, 400].includes(pendant.status), `refusé pendant la passe : ${pendant.status}`);
    await fini(2);
    const v = await lire();
    assert.deepEqual(point(v, 'PAN-1').after, [], 'le prérequis ajouté à un point validé est écarté');
    assert.equal(point(v, 'PAN-1').why, 'le socle');
    assert.equal(point(v, 'PAN-1').complement, 'Préciser la durée du panier.');
    assert.equal(point(v, 'PAN-1').state, 'validated');
    assert.ok(point(v, 'NOUVEAU-1'), 'le point validé que l’agent avait retiré revient');
    assert.equal(point(v, 'NOUVEAU-1').markdown, 'Décrire le contrat.');
    assert.deepEqual(point(v, 'NOUVEAU-1').after, ['PAN-1']);
    assert.deepEqual(point(v, 'NOUVEAU-2').after, ['PAN-1'], 'un nouveau point APRÈS un validé passe');
    assert.equal(point(v, 'NOUVEAU-2').state, 'proposed');
    assert.deepEqual(point(v, 'PAN-3').after, ['NOUVEAU-2'], 'ce qui n’est pas validé suit l’agent');
    assert.match(v.markdown, /Préciser la durée du panier\./, 'le document rangé porte le texte figé');
    // L'agent a reçu les points figés, et le numéro du prochain ticket à créer.
    const appel = faux.appels().filter((a) => a.genre === 'plan').at(-1);
    assert.match(appel.fin, /PAN-1 — ?.*validé|PAN-1 · validé/);
    assert.match(appel.fin, /NOUVEAU-1 — Contrat d’API · validé · après : PAN-1/);
    assert.match(appel.fin, /NOUVEAU-2/, 'numéroter à partir de NOUVEAU-2');
    const logs = app.db.prepare('SELECT text FROM job_log ORDER BY id').all().map((x) => x.text).join('\n');
    assert.match(logs, /repris tels quels|kept as they were/);
  });

  test('« traité » à la main, un résultat écrit et un fichier ; le suivi suivant les donne à l’agent', async () => {
    assert.equal((await etat('PAN-1', 'done')).status, 200);
    const vide = await app.api('POST', `/api/jira/plans/${plan.id}/items/PAN-1/results`, { body: '   ' });
    assert.equal(vide.status, 400);
    const ecrit = await app.api('POST', `/api/jira/plans/${plan.id}/items/PAN-1/results`, { body: 'ETUDE-MARQUEUR : le socle tient, mais il faut un cache.' });
    assert.equal(ecrit.status, 200, ecrit.text);
    const depose = await app.api('POST', `/api/jira/plans/${plan.id}/items/PAN-1/results`, {
      file: { name: 'etude.md', data: `data:text/markdown;base64,${Buffer.from('FICHIER-MARQUEUR : mesures').toString('base64')}` } });
    assert.equal(depose.status, 200, depose.text);
    const mauvais = await app.api('POST', `/api/jira/plans/${plan.id}/items/PAN-1/results`, { file: { name: 'x.exe', data: 'data:application/octet-stream;base64,AAAA' } });
    assert.equal(mauvais.status, 400, 'les extensions sont celles des pièces jointes');
    const v = await lire();
    assert.equal(point(v, 'PAN-1').state, 'done');
    assert.equal(point(v, 'PAN-1').results.length, 2);
    const fichier = point(v, 'PAN-1').results.find((r) => r.file_name);
    const servi = await app.api('GET', `/api/jira/plans/${plan.id}/results/${fichier.id}/file`);
    assert.equal(servi.status, 200);
    assert.match(servi.text, /FICHIER-MARQUEUR/);

    faux.oublier();
    faux.repondrePlan([
      bloc('ORDRE', '1. PAN-1 | après: - | x\n2. NOUVEAU-1 | après: PAN-1 | x\n3. NOUVEAU-3 | après: PAN-1 | un cache, vu le résultat\n4. PAN-2 | après: NOUVEAU-3 | x\n5. PAN-3 | après: PAN-2 | x'),
      bloc('NOUVEAU', 'Cache\nPoser un cache.', 'NOUVEAU-3'),
      bloc('SYNTHESE', 'Tenu compte du résultat.'),
    ].join('\n\n'));
    assert.equal((await app.api('POST', `/api/jira/plans/${plan.id}/followup`, { instruction: 'Voici le résultat de PAN-1, mets la suite à jour.' })).status, 200);
    await fini(3);
    const appel = faux.appels().filter((a) => a.genre === 'plan').at(-1);
    assert.match(appel.fin, /PAN-1.*traité/);
    assert.match(appel.fin, /ETUDE-MARQUEUR/, 'le résultat écrit part');
    assert.match(appel.fin, /FICHIER-MARQUEUR/, 'un fichier texte est lu');
    const apres = await lire();
    assert.deepEqual(point(apres, 'NOUVEAU-3').after, ['PAN-1'], 'un nouveau point après un traité');
    assert.equal(point(apres, 'PAN-1').state, 'done', 'un traité reste traité');
    assert.equal(point(apres, 'PAN-1').results.length, 2, 'ses résultats aussi');
    // Un traité revient à validé, à la main ; son résultat se retire.
    assert.equal(point((await etat('PAN-1', 'validated')).body, 'PAN-1').state, 'validated');
    const retire = await app.api('DELETE', `/api/jira/plans/${plan.id}/results/${fichier.id}`);
    assert.equal(point(retire.body, 'PAN-1').results.length, 1);
    assert.equal((await app.api('GET', `/api/jira/plans/${plan.id}/results/${fichier.id}/file`)).status, 404);
  });

  test('une relance complète garde ce qui est validé', async () => {
    faux.oublier();
    faux.repondrePlan([bloc('ORDRE', '1. PAN-3 | après: - | tout à l’envers\n2. PAN-2 | après: PAN-3 | x\n3. PAN-1 | après: PAN-2 | x'), bloc('SYNTHESE', 'Relancé.')].join('\n\n'));
    const relance = await app.api('POST', `/api/jira/plans/${plan.id}/run`, {});
    assert.equal(relance.status, 200, relance.text);
    await fini(4);
    const v = await lire();
    assert.deepEqual(point(v, 'PAN-1').after, [], 'PAN-1, validé, ne passe pas après PAN-2');
    assert.ok(point(v, 'NOUVEAU-1'), 'le ticket à créer validé est toujours là');
    assert.equal(point(v, 'NOUVEAU-1').title, 'Contrat d’API');
    assert.ok(v.levels, 'un ordre sans cycle');
    const appel = faux.appels().filter((a) => a.genre === 'plan').at(-1);
    assert.match(appel.fin, /Ordonne ces tickets\./, 'le prompt du plan');
    assert.match(appel.fin, /NOUVEAU-1 — Contrat d’API · validé/, 'suivi des points figés');
  });

  test('un ticket terminé dans Jira est traité d’office, sans ses prérequis, et ne se rouvre pas', async () => {
    // PAN-2 dépend de PAN-3, pas validé : Jira le dit terminé (la photo du plan, comme après « Relire Jira »).
    const photo = JSON.parse(TICKETS).map((x) => (x.key === 'PAN-2' ? { ...x, status: 'Terminé', statusCategory: 'done' } : x));
    app.db.prepare('UPDATE jira_plan SET tickets_json = ? WHERE id = ?').run(JSON.stringify(photo), plan.id);
    const v = await lire();
    assert.equal(point(v, 'PAN-2').state, 'done');
    assert.equal(point(v, 'PAN-2').jira_done, true);
    assert.equal(point(v, 'PAN-2').state_by, 'Jira');
    assert.equal(point(v, 'PAN-3').state, 'proposed', 'son prérequis n’est pas validé pour autant');
    for (const etatVoulu of ['validated', 'proposed']) {
      const refus = await etat('PAN-2', etatVoulu);
      assert.equal(refus.status, 400, refus.text);
      assert.match(refus.text, /Jira/);
    }
    // Jira le rouvre : le point reste traité (figé), mais redevient modifiable à la main.
    app.db.prepare('UPDATE jira_plan SET tickets_json = ? WHERE id = ?').run(TICKETS, plan.id);
    assert.equal(point(await lire(), 'PAN-2').state, 'done');
    assert.equal(point((await etat('PAN-2', 'validated')).body, 'PAN-2').state, 'validated');
    assert.equal(point((await etat('PAN-2', 'proposed')).body, 'PAN-2').state, 'proposed');
  });

  test('relier un ticket à créer à un ticket Jira existant, et à lui seul', async () => {
    app.state.jiraIssues['PAN-50'] = { key: 'PAN-50', fields: { summary: 'Contrat d’API (créé)', status: { name: 'À faire', statusCategory: { key: 'new' } },
      issuetype: { name: 'Story' }, project: { key: 'PAN', name: 'Panier' }, description: adf('x') } };
    const lien = (ref, key) => app.api('POST', `/api/jira/plans/${plan.id}/items/${ref}/link`, { key });
    assert.equal((await lien('PAN-2', 'PAN-50')).status, 400, 'un ticket Jira du plan ne se relie pas');
    assert.equal((await lien('NOUVEAU-1', 'pas une clé')).status, 400);
    assert.equal((await lien('NOUVEAU-1', 'PAN-404')).status, 404, 'la clé est vérifiée dans Jira');
    const ok = await lien('NOUVEAU-1', 'pan-50');
    assert.equal(ok.status, 200, ok.text);
    const p = point(ok.body, 'NOUVEAU-1');
    assert.equal(p.jira.key, 'PAN-50');
    assert.equal(p.jira.summary, 'Contrat d’API (créé)');
    assert.equal(p.state, 'validated', 'le lien ne change pas l’état');
    const brief = (await app.api('GET', `/api/jira/plans/${plan.id}/items/NOUVEAU-1/brief`)).body;
    assert.equal(brief.jira_key, 'PAN-50', 'la session lancée portera le ticket relié');
    assert.match(brief.prompt, /Décrire le contrat\./);
    assert.equal(point((await lien('NOUVEAU-1', '')).body, 'NOUVEAU-1').jira, null, 'une clé vide retire le lien');
  });

  test('une session créée depuis un point s’affiche sur lui ; son résultat suit le point traité', async () => {
    const brief = (await app.api('GET', `/api/jira/plans/${plan.id}/items/PAN-1/brief`)).body;
    assert.match(brief.prompt, /PAN-1/);
    assert.match(brief.prompt, /Préciser la durée du panier\./, 'le complément du plan');
    // Titre Jira et texte de l'IA sont des DONNÉES pour la session lancée : dans le bloc non fiable, pas dans la consigne.
    const [consigne, ...reste] = brief.prompt.split('\n\n');
    assert.doesNotMatch(consigne, /Socle|Préciser/);
    assert.match(reste.join('\n\n'), /Socle[\s\S]*Préciser la durée du panier\./);
    const dossier = path.join(app.dataDir, 'plan-points-local');
    fs.mkdirSync(path.join(dossier, '.git'), { recursive: true });
    const cree = await app.api('POST', '/api/local-tasks', { prompt: brief.prompt, label: 'PAN-1 à la main', dirs: [dossier], plan_item: { plan_id: plan.id, ref: 'PAN-1' } });
    assert.equal(cree.status, 200, cree.text);
    const v = await lire();
    assert.deepEqual(point(v, 'PAN-1').sessions.map((s) => [s.kind, s.id, s.label]), [['local_task', cree.body.id, 'PAN-1 à la main']]);
    // Un point inconnu ou un plan inconnu : la session est créée quand même, sans lien.
    const sans = await app.api('POST', '/api/local-tasks', { prompt: 'x', dirs: [dossier], plan_item: { plan_id: plan.id, ref: 'PAN-999' } });
    assert.equal(sans.status, 200, sans.text);
    assert.equal(app.db.prepare('SELECT COUNT(*) c FROM jira_plan_item_session WHERE plan_id = ?').get(plan.id).c, 1);
    // La saveur « codage sur dépôt » a sa propre route : le lien s'y pose aussi, et la MR de la session suit.
    const distant = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'points-depot-')));
    app.state.branches['grp/points'] = [{ name: 'main', default: true, protected: false, merged: false, commit: { id: distant.mainSha } }];
    const repo = (await app.api('POST', '/api/repos', { url: distant.url, project: 'grp/points' })).body.id;
    const code = await app.api('POST', '/api/tasks', { kind: 'code', prompt: brief.prompt, label: 'PAN-1 codé', targets: [{ repo_id: repo, branch: 'ai/pan-1' }],
      plan_item: { plan_id: plan.id, ref: 'PAN-1' } });
    assert.equal(code.status, 200, code.text);
    app.db.prepare("UPDATE task_target SET mr_url = 'https://forge.example/grp/points/-/merge_requests/7', mr_iid = 7 WHERE task_id = ?").run(code.body.id);
    const avecCode = point(await lire(), 'PAN-1').sessions.find((s) => s.kind === 'task');
    assert.deepEqual([avecCode.id, avecCode.label, avecCode.mrs.map((m) => m.iid)], [code.body.id, 'PAN-1 codé', [7]]);
    await etat('PAN-1', 'done');
    const planPoints = require('../src/session/plan-points');
    assert.match(planPoints.resultatSession(plan.id, 'PAN-1'), /PAN-1 codé[\s\S]*merge_requests\/7/, 'la dernière session, avec sa MR');
    app.db.prepare('DELETE FROM jira_plan_item_session WHERE plan_id = ? AND kind = ?').run(plan.id, 'task');
    assert.match(planPoints.resultatSession(plan.id, 'PAN-1'), /PAN-1 à la main/);
    assert.match(planPoints.blocPourAgent(app.db.prepare('SELECT * FROM jira_plan WHERE id = ?').get(plan.id)), /PAN-1 à la main/);
  });

  test('à l’écran : le graphe par étapes, valider dans l’ordre, traiter, joindre un résultat, lancer une session', { skip: dispo ? false : MSG_NAVIGATEUR }, async () => {
    await app.api('POST', `/api/workspaces/${ws.uid}/local-dirs`, { root_id: idRacine, name: 'api' });
    const nav = await lancerNavigateur();
    try {
      const page = await nav.newPage({ viewport: { width: 1500, height: 1000 } });
      const erreurs = [];
      page.on('pageerror', (e) => erreurs.push(e.message));
      await page.goto(app.base);
      await page.locator('nav button[data-tab="chantiers"]').click();
      await page.click(`#chantierListe [data-chantier="${ws.uid}"]`);
      await page.locator('#chantierPage [data-chonglet="plan"]').click();
      const noeud = (ref) => page.locator(`#jiraPlanPoints .plan-noeud[data-point="${ref}"]`);
      await noeud('PAN-1').waitFor();
      // Traité : vert, coché, et DIT — la couleur seule ne suffit pas.
      assert.match(await noeud('PAN-1').getAttribute('class'), /is-done/);
      assert.match(await noeud('PAN-1').getAttribute('aria-label'), /traité/i);
      assert.equal(await noeud('PAN-1').locator('svg').count(), 1, 'un traité porte la coche');
      assert.match(await noeud('NOUVEAU-1').getAttribute('class'), /is-validated/);
      assert.match(await noeud('PAN-2').getAttribute('class'), /is-proposed/);
      assert.ok(await page.locator('#jiraPlanPoints .plan-etape').count() >= 2, 'une colonne par étape');
      assert.equal(await page.locator('#jiraPlanResult .jira-plan-order').count(), 0, 'pas de tableau en double du graphe');

      // PAN-2 dépend de PAN-3, pas encore validé : le bouton le dit et ne part pas.
      await noeud('PAN-2').click();
      const valider2 = page.locator('#jiraPlanPointDetail [data-point-state="PAN-2|validated"]');
      await valider2.waitFor();
      assert.equal(await valider2.isDisabled(), true);
      assert.match(await valider2.getAttribute('title'), /PAN-3/);
      // PAN-3 : valider, puis traiter.
      await noeud('PAN-3').click();
      await page.locator('#jiraPlanPointDetail [data-point-state="PAN-3|validated"]').click();
      await page.locator('#jiraPlanPoints .plan-noeud[data-point="PAN-3"].is-validated').waitFor();
      assert.equal(point(await lire(), 'PAN-3').state, 'validated');
      await page.locator('#jiraPlanPointDetail [data-point-state="PAN-3|done"]').click();
      await page.locator('#jiraPlanPoints .plan-noeud[data-point="PAN-3"].is-done').waitFor();
      // Un résultat écrit à la main.
      await page.fill('#jiraPlanPointDetail [data-point-res-form] textarea', 'ECRAN-MARQUEUR : étude rendue.');
      await page.locator('#jiraPlanPointDetail [data-point-res-form] button[type="submit"]').click();
      await page.locator('#jiraPlanPointDetail .plan-point-resultat', { hasText: 'ECRAN-MARQUEUR' }).waitFor();
      assert.equal(point(await lire(), 'PAN-3').results.length, 1);

      // « Lancer sur dépôt local » : la fenêtre de session, pré-remplie ; la session créée s'affiche sur le point.
      await page.locator('#jiraPlanPointDetail [data-point-lancer="PAN-3|local"]').click();
      await page.locator('#taskChantierSelection:not([hidden])').waitFor();
      assert.match(await page.locator('#taskChantierSelection').textContent(), /PAN-3/);
      assert.match(await page.locator('#taskForm [name="prompt"]').inputValue(), /PAN-3 — Paiement/);
      assert.match(await page.locator('#taskForm [name="label"]').inputValue(), /^PAN-3/);
      await page.click('#taskSubmit');
      const lien = () => app.db.prepare("SELECT * FROM jira_plan_item_session WHERE plan_id = ? AND ref = 'PAN-3'").get(plan.id);
      await attendreServeur(async () => Boolean(lien()), 'la session liée au point');
      assert.equal(lien().kind, 'local_task');
      // De retour sur le chantier : le point resté choisi est relu, la session y est.
      await page.locator('nav button[data-tab="chantiers"]').click();
      await page.locator(`#jiraPlanPointDetail [data-point-session="local_task|${lien().session_id}"]`).waitFor();
      assert.deepEqual(erreurs, []);
    } finally { await nav.close(); }
  });

  test('supprimer le plan emporte ses points, ses liens et ses fichiers', async () => {
    const uid = app.db.prepare('SELECT uid FROM jira_plan WHERE id = ?').get(plan.id).uid;
    assert.equal((await app.api('DELETE', `/api/jira/plans/${plan.id}`)).status, 200);
    for (const table of ['jira_plan_item', 'jira_plan_item_session', 'jira_plan_item_result']) {
      assert.equal(app.db.prepare(`SELECT COUNT(*) c FROM ${table} WHERE plan_id = ?`).get(plan.id).c, 0, table);
    }
    assert.ok(!fs.existsSync(path.join(app.dataDir, 'plans', uid, 'resultats')));
  });
});
