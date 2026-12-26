'use strict';
/* L'ÉQUIPE AU MOMENT D'AGIR — deux gestes qui évitent de travailler à côté d'un collègue.
 *
 *   — « Déjà une session sur ce ticket » : la fenêtre de nouvelle session dit, avant de lancer, qu'une session de
 *     codage porte déjà la clé du ticket — la mienne ou celle reçue d'une collègue —, et y mène ;
 *   — « Demander à un collègue » : une session arrêtée sur une question est adressée à quelqu'un de précis. Elle
 *     voyage avec sa demande, entre en tête de « ce qui m'attend » chez la personne désignée, et en sort chez les
 *     autres.
 *
 * La collègue est celle de `helpers/partage.js` : un clone, un fichier au format du dépôt, un commit SIGNÉ DE SON
 * NOM, un push — puis un tour de synchro de ce poste. Ses sessions sont des copies de la mienne, telle que Mergerie
 * l'a écrite : le test n'imite pas le format, il le reprend. Un seul `startApp()`. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  startApp, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR, attendreServeur,
} = require('./helpers/app');
const { creerDepotNu, collegue, contenuDuDepot, fichiersDuDepot, synchroniserJusqua, uidDe } = require('./helpers/partage');
const { ongletSessions } = require('./helpers/devia');

const { dispo } = navigateurDispo();
const ATTENTE = 20000;

describe('Équipe · déjà une session sur ce ticket, demander à un collègue', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let nav; let page; let racine; let nu; let claire; let repoId;
  const erreurs = [];
  const ids = {};

  const tache = async (id) => ((await app.api('GET', '/api/tasks')).body || []).find((x) => x.id === id);
  const uidTache = (id) => app.db.prepare('SELECT uid FROM task WHERE id = ?').get(id).uid;
  const fichierDe = (id) => `sessions/${uidTache(id)}/session.json`;
  const attentes = async () => (await app.api('GET', '/api/brief?leger=1')).body.sessions || [];
  const enQuestion = (id) => {
    app.db.prepare("UPDATE task SET status = 'needs_input', updated_at = ? WHERE id = ?").run(new Date().toISOString(), id);
    app.db.prepare("UPDATE task_target SET status = 'needs_input', questions_json = ? WHERE task_id = ?")
      .run(JSON.stringify([{ id: 'q1', question: 'Les paliers se cumulent-ils ?' }]), id);
  };
  // Une session « de Claire » : la mienne, recopiée sous d'autres uid, commitée à son nom.
  const publierCopie = (source, suffixe, patch) => {
    const uid = uidDe(suffixe);
    claire.publier(`session de Claire ${suffixe}`, ({ ecrire, lireJson }) => {
      const doc = lireJson(source);
      doc.uid = uid;
      (doc.targets || []).forEach((tg, i) => { tg.uid = uidDe(`${suffixe}T${i}`); });
      Object.assign(doc, patch, { updated_at: new Date().toISOString() });
      ecrire(`sessions/${uid}/session.json`, doc);
    });
    return uid;
  };
  const idParUid = (uid) => (app.db.prepare('SELECT id FROM task WHERE uid = ?').get(uid) || {}).id;
  const allerCodage = async () => {
    await page.evaluate(() => document.querySelectorAll('.modal:not([hidden])').forEach((m) => { m.hidden = true; }));
    await page.locator('nav button[data-tab="task"]').click();
    await ongletSessions(page, 'code');
    await page.evaluate(() => loadTasks());
  };

  before(async () => {
    app = await startApp();
    racine = fs.mkdtempSync(path.join(app.dataDir, 'relais-'));
    nu = creerDepotNu(racine);
    claire = collegue(racine, nu, 'Claire');
    await app.configure({ data_sync_seconds: '600' });
    repoId = (await app.api('POST', '/api/repos', { project: 'eq/app', url: 'https://gitlab.test/eq/app' })).body.id;

    // Ma session sur PROJ-77, partagée : elle sert aussi de modèle aux sessions de Claire.
    ids.mienne = (await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'Export CSV des factures', label: 'Export CSV', shared: 1, jira_key: 'PROJ-77',
      targets: [{ repo_id: repoId, branch: 'feature/PROJ-77-export' }],
    })).body.id;
    // Une autre, privée, qui s'arrêtera sur une question.
    ids.question = (await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'Paliers de remise', label: 'Paliers de remise',
      targets: [{ repo_id: repoId, branch: 'feature/PROJ-90-paliers' }],
    })).body.id;
    assert.ok(ids.mienne && ids.question);

    const r = await app.api('POST', '/api/data-sync/attach', { url: nu });
    assert.equal(r.status, 200, r.text);
    await synchroniserJusqua(app, async () => fichiersDuDepot(nu).includes(fichierDe(ids.mienne)), 'ma session partagée est dans le dépôt');

    nav = await lancerNavigateur();
    page = await nav.newPage({ viewport: { width: 1400, height: 950 } });
    page.on('pageerror', (e) => erreurs.push(e.message));
    await page.goto(app.base);
    await page.waitForSelector('nav button[data-tab="task"]');
  });
  after(async () => {
    if (nav) await nav.close();
    if (app) await app.stop();
  });

  /* ------------------------------------------------ déjà une session sur ce ticket ---- */

  test('le serveur liste les sessions du ticket, la mienne et celle de Claire, sans confondre PROJ-7 et PROJ-77', async () => {
    const uid = publierCopie(fichierDe(ids.mienne), 'CLDEJA01', { label: 'Export CSV — côté Claire' });
    await synchroniserJusqua(app, async () => Boolean(idParUid(uid)), 'la session de Claire est arrivée');
    ids.claire = idParUid(uid);
    await attendreServeur(async () => (await tache(ids.claire)).author === 'Claire', 'elle est reconnue comme celle de Claire');

    const d = (await app.api('GET', '/api/tasks/sur-ticket?key=proj-77')).body;
    assert.equal(d.key, 'PROJ-77');
    assert.deepEqual(d.sessions.map((s) => s.id).sort(), [ids.mienne, ids.claire].sort());
    const sienne = d.sessions.find((s) => s.id === ids.claire);
    assert.equal(sienne.author, 'Claire');
    assert.equal(sienne.mine, false);
    assert.equal(d.sessions.find((s) => s.id === ids.mienne).mine, true);
    // Sa clé Jira ne voyage pas (colonne de poste) : c'est la BRANCHE qui la désigne chez moi.
    assert.equal(app.db.prepare('SELECT jira_key FROM task WHERE id = ?').get(ids.claire).jira_key, null);

    assert.deepEqual((await app.api('GET', '/api/tasks/sur-ticket?key=PROJ-7')).body.sessions, [], 'PROJ-7 n’est pas PROJ-77');
    assert.deepEqual((await app.api('GET', '/api/tasks/sur-ticket?key=pas-une-cle')).body.sessions, []);
    assert.deepEqual((await app.api('GET', `/api/tasks/sur-ticket?key=PROJ-77&sauf=${ids.mienne}`)).body.sessions.map((s) => s.id), [ids.claire],
      'la session qu’on modifie ne s’annonce pas elle-même');
  });

  test('la fenêtre de nouvelle session prévient dès que la branche porte la clé, et mène à la session de Claire', async () => {
    await allerCodage();
    await page.locator('#btnNewTask').click();
    await page.waitForSelector('#taskModal:not([hidden]) #targetRows .target-row input.t-branch', { timeout: ATTENTE });
    assert.equal(await page.locator('#taskDeja').isHidden(), true, 'rien tant qu’aucun ticket n’est désigné');

    const branche = page.locator('#targetRows .target-row input.t-branch').first();
    await branche.fill('feature/PROJ-77-suite');
    await branche.blur();
    await page.waitForSelector('#taskDeja:not([hidden]) [data-deja]', { timeout: ATTENTE });
    assert.equal(await page.locator('#taskDeja [data-deja]').count(), 2);
    assert.match(await page.locator(`#taskDeja [data-deja="${ids.claire}"]`).innerText(), /Claire/);
    assert.match(await page.locator('#taskDeja').innerText(), /PROJ-77/);
    assert.equal(await page.locator('#taskForm button[type="submit"]').first().isDisabled(), false, 'un avertissement, pas un refus');

    // Une branche d'un autre ticket : l'avertissement s'efface.
    await branche.fill('feature/PROJ-501-autre');
    await branche.blur();
    await page.waitForSelector('#taskDeja', { state: 'hidden', timeout: ATTENTE });

    await branche.fill('feature/PROJ-77-suite');
    await branche.blur();
    await page.locator(`#taskDeja [data-deja-voir="${ids.claire}"]`).click();
    await page.waitForSelector('#taskModal', { state: 'hidden', timeout: ATTENTE });
    await page.waitForFunction((id) => location.hash === `#/sessions/code/${id}`, ids.claire, { timeout: ATTENTE });
  });

  /* ------------------------------------------------ demander à un collègue ---- */

  test('demander : refusé hors attente et pour un inconnu ; accepté, la session part avec sa demande', async () => {
    const hors = await app.api('POST', `/api/tasks/${ids.question}/demander`, { a: 'Claire' });
    assert.equal(hors.status, 400, 'une session qui n’attend rien n’a rien à demander');
    enQuestion(ids.question);
    assert.deepEqual((await app.api('GET', '/api/equipe/collegues')).body.collegues, ['Claire'], 'les postes du dépôt, sans moi');
    const inconnu = await app.api('POST', `/api/tasks/${ids.question}/demander`, { a: 'Zoé' });
    assert.equal(inconnu.status, 400);
    assert.match(inconnu.text, /Zoé/);

    const r = await app.api('POST', `/api/tasks/${ids.question}/demander`, { a: 'Claire', note: 'tu connais la règle de cumul' });
    assert.equal(r.status, 200, r.text);
    const t = await tache(ids.question);
    assert.equal(t.asked_to, 'Claire');
    assert.equal(t.asked_by, 'Test');
    assert.equal(t.shared, 1, 'demander, c’est partager : sans quoi elle ne la verrait jamais');
    await synchroniserJusqua(app, async () => fichiersDuDepot(nu).includes(fichierDe(ids.question)), 'la session est partie');
    const doc = JSON.parse(contenuDuDepot(nu, fichierDe(ids.question)));
    assert.deepEqual({ to: doc.asked.to, by: doc.asked.by, note: doc.asked.note }, { to: 'Claire', by: 'Test', note: 'tu connais la règle de cumul' });

    // Chez moi, l'autrice : elle attend toujours, et la ligne dit à qui c'est demandé.
    const a = (await attentes()).find((x) => x.task_id === ids.question);
    assert.ok(a, 'ma session reste dans ce qui m’attend');
    assert.deepEqual({ a: a.demande.a, pour_moi: a.demande.pour_moi }, { a: 'Claire', pour_moi: false });
  });

  test('une session de Claire demandée à un autre ne m’attend pas ; demandée à moi, elle passe en tête', async () => {
    const uid = publierCopie(fichierDe(ids.question), 'CLASK001', {
      label: 'Arrondi de la TVA', asked: { to: 'Malik', by: 'Claire', at: new Date().toISOString(), note: null },
    });
    await synchroniserJusqua(app, async () => Boolean(idParUid(uid)), 'la session de Claire en attente est arrivée');
    ids.demandee = idParUid(uid);
    assert.equal(app.db.prepare('SELECT status FROM task WHERE id = ?').get(ids.demandee).status, 'needs_input');
    assert.equal((await attentes()).some((x) => x.task_id === ids.demandee), false, 'demandée à Malik : ce n’est pas à moi');
    assert.equal((await app.api('GET', '/api/cockpit')).body.a_toi.some((l) => l.task_id === ids.demandee), false);

    claire.publier('Claire me le demande', ({ ecrire, lireJson }) => {
      const f = `sessions/${uid}/session.json`;
      const doc = lireJson(f);
      doc.asked = { to: 'Test', by: 'Claire', at: new Date().toISOString(), note: 'tu as écrit le calcul' };
      doc.updated_at = new Date().toISOString();
      ecrire(f, doc);
    });
    await synchroniserJusqua(app, async () => app.db.prepare('SELECT asked_to FROM task WHERE id = ?').get(ids.demandee).asked_to === 'Test', 'la demande m’arrive');
    const liste = await attentes();
    assert.equal(liste[0].task_id, ids.demandee, 'en tête : quelqu’un attend après moi');
    assert.deepEqual(liste[0].demande, { a: 'Test', par: 'Claire', note: 'tu as écrit le calcul', pour_moi: true });
    const ligne = (await app.api('GET', '/api/cockpit')).body.a_toi.find((l) => l.task_id === ids.demandee);
    assert.equal(ligne.demande.par, 'Claire');
  });

  test('à l’écran : « Claire te demande » sur la carte et dans « À faire »', async () => {
    await allerCodage();
    const carte = page.locator(`#taskList .card[data-task="${ids.demandee}"]`);
    await carte.locator('[data-demande="pour-moi"]').waitFor({ state: 'visible', timeout: ATTENTE });
    assert.match(await carte.locator('[data-demande="pour-moi"]').innerText(), /Claire te demande.*tu as écrit le calcul/s);
    assert.equal(await carte.locator('[data-demander], [data-demander-retirer]').count(), 0, 'ce n’est pas ma session : je ne redirige pas sa demande');

    await page.locator('#aFaireBtn').click();
    await page.waitForFunction(() => /Claire te demande/.test(document.querySelector('#aFairePanel').textContent), null, { timeout: ATTENTE });
    await page.keyboard.press('Escape');
  });

  test('à l’écran : je retire ma demande, puis je la repose depuis le fil — le bouton de la carte ne fait pas doublon', async () => {
    await allerCodage();
    const carte = page.locator(`#taskList .card[data-task="${ids.question}"]`);
    await carte.locator('[data-demande="posee"]').waitFor({ state: 'visible', timeout: ATTENTE });
    assert.match(await carte.locator('[data-demande="posee"]').innerText(), /Demandé à Claire/);
    await carte.locator('[data-demander-retirer]').click();
    await attendreServeur(async () => (await tache(ids.question)).asked_to == null, 'la demande est retirée');
    /* LA DEMANDE A OUVERT LE FIL, ET LE FIL PORTE DÉSORMAIS LE GESTE : « Demander l'avis de l'équipe ». Le bouton
       « Demander à un collègue » ne revient pas à côté — deux boutons pour demander un avis, c'était un de trop. */
    await carte.locator('[data-fil-avis-demander]').waitFor({ state: 'visible', timeout: ATTENTE });
    assert.equal(await carte.locator('[data-demander]').count(), 0);

    // On re-résout le bouton à chaque geste : la carte se redessine seule.
    await page.locator(`#taskList .card[data-task="${ids.question}"] [data-fil-avis-demander]`).click();
    await page.waitForSelector('#confirmModal:not([hidden]) #filAvisNote', { timeout: ATTENTE });
    await page.locator('#filAvisNote').fill('vu avec le PO');
    await page.locator('#confirmOk').click();
    await attendreServeur(async () => {
      const l = app.db.prepare('SELECT avis_at, avis_note FROM task WHERE id = ?').get(ids.question);
      return !!l.avis_at && l.avis_note === 'vu avec le PO';
    }, 'la demande est posée depuis le fil');
    await page.locator(`#taskList .card[data-task="${ids.question}"] [data-fil-avis-clore]`).waitFor({ state: 'visible', timeout: ATTENTE });
  });

  test('la demande ne survit pas à l’attente : la session repart, elle s’efface', async () => {
    app.db.prepare("UPDATE task_target SET status = 'running', questions_json = NULL WHERE task_id = ?").run(ids.question);
    require('../src/session/taskrunner').syncTaskStatus(ids.question);
    const t = app.db.prepare('SELECT status, asked_to, asked_by, asked_note FROM task WHERE id = ?').get(ids.question);
    assert.deepEqual({ ...t }, { status: 'new', asked_to: null, asked_by: null, asked_note: null });
    await synchroniserJusqua(app, async () => JSON.parse(contenuDuDepot(nu, fichierDe(ids.question))).asked == null, 'le dépôt ne porte plus la demande');
  });

  /* ------------------------------------------------ le chantier, vue d'équipe ---- */

  test('chantier : chaque blocage a son porteur, « qui tient quoi » réunit les graphies, la prochaine étape suit un ordre fixe', async () => {
    const mr = (iid, titre, branche, auteur, plus = '') => app.db.prepare(`INSERT INTO mr (repo_id, iid, title, source_branch, target_branch, status, author, has_conflicts, updated_at)
      VALUES (?, ?, ?, ?, 'main', 'to_review', ?, ${plus ? 1 : 0}, datetime('now'))`).run(repoId, iid, titre, branche, auteur).lastInsertRowid;
    ids.mrPrete = mr(771, 'Export CSV', 'feature/PROJ-77-export', 'Claire Martin');
    app.db.prepare("INSERT INTO review (mr_id, note_value, created_at, updated_at) VALUES (?, 0.9, datetime('now'), datetime('now'))").run(ids.mrPrete);
    ids.mrConflit = mr(772, 'Paliers', 'feature/PROJ-91-paliers', 'Malik', 'conflit');
    ids.ws = (await app.api('POST', '/api/workspaces', { name: 'Relais', criteria: { branches: ['feature/PROJ-'] } })).body.uid;
    const lire = async () => (await app.api('GET', `/api/workspaces/${ids.ws}`)).body;

    let p = await lire();
    const question = p.blocages.find((b) => b.type === 'question' && b.id === ids.demandee);
    assert.deepEqual({ porteur: question.porteur, demande_par: question.demande_par }, { porteur: 'Test', demande_par: 'Claire Martin' },
      'demandée à moi : c’est moi qui débloque, et « Claire » (git) est « Claire Martin » (la forge)');
    assert.equal(p.blocages.find((b) => b.type === 'conflit').porteur, 'Malik', 'une MR est portée par son auteur');

    const de = (nom) => p.qui.find((g) => g.nom === nom);
    assert.deepEqual({ ...de('Claire Martin'), nom: undefined }, { nom: undefined, moi: false, sessions: 2, attente: 1, mrs: 1, tickets: 0, blocages: 0 });
    assert.deepEqual({ sessions: de('Test').sessions, blocages: de('Test').blocages, moi: de('Test').moi }, { sessions: 2, blocages: 1, moi: true });
    assert.deepEqual({ mrs: de('Malik').mrs, blocages: de('Malik').blocages }, { mrs: 1, blocages: 1 });
    assert.equal(p.qui.some((g) => g.nom === 'Claire'), false, 'une personne, une ligne');

    // L'ordre : ce qui attend quelqu'un, puis ce qui empêche de merger, puis ce qui peut avancer.
    assert.deepEqual({ type: p.prochaine.type, id: p.prochaine.id, qui: p.prochaine.qui }, { type: 'question', id: ids.demandee, qui: 'Test' });
    await app.api('POST', `/api/workspaces/${ids.ws}/blocages/accept`, { type: 'question', kind: 'task', id: ids.demandee });
    p = await lire();
    assert.deepEqual({ type: p.prochaine.type, id: p.prochaine.id, qui: p.prochaine.qui }, { type: 'conflit', id: ids.mrConflit, qui: 'Malik' });
    await app.api('POST', `/api/workspaces/${ids.ws}/blocages/accept`, { type: 'conflit', kind: 'mr', id: ids.mrConflit });
    p = await lire();
    assert.deepEqual({ type: p.prochaine.type, id: p.prochaine.id, note: p.prochaine.note }, { type: 'merger', id: ids.mrPrete, note: 9 });
    // On rétablit tout : l'écran part de la question.
    for (const b of p.blocages_acceptes) await app.api('POST', `/api/workspaces/${ids.ws}/blocages/restore`, { cle: b.cle });
    assert.equal((await lire()).prochaine.type, 'question');

    // Des critères Jira jamais lus : la prochaine étape est de les lire.
    ids.wsJira = (await app.api('POST', '/api/workspaces', { name: 'Jamais lu', criteria: { tickets: [500, 501, 502, 503, 504, 505, 506, 507].map((n) => `ZZZ-${n}`) } })).body.uid;
    assert.equal((await app.api('GET', `/api/workspaces/${ids.wsJira}`)).body.prochaine.type, 'lire-tickets');

    // Un ticket ouvert que rien ne porte, sur un chantier vieux de trois semaines : PAS un blocage — il reste à commencer.
    app.db.prepare("UPDATE workspace SET created_at = ? WHERE uid = ?").run(new Date(Date.now() - 21 * 86400000).toISOString(), ids.ws);
    app.db.prepare(`INSERT INTO workspace_ticket (workspace_uid, ticket_key, summary, status, status_category, assignee, epic_key, fetched_at)
      VALUES (?, 'PROJ-300', 'Écran des paliers', 'À faire', 'new', NULL, NULL, ?)`).run(ids.ws, new Date().toISOString());
    p = await lire();
    assert.equal(p.blocages.some((b) => b.kind === 'ticket'), false, 'rien n’est arrêté : ce n’est pas un blocage');
    assert.equal(p.blocages.length, 2, 'la question et le conflit, rien d’autre');
    assert.deepEqual({ tickets: p.qui.find((g) => g.nom === null).tickets, blocages: p.qui.find((g) => g.nom === null).blocages }, { tickets: 1, blocages: 0 },
      'il se lit sous « personne », dans « Qui tient quoi »');
  });

  test('chantier à l’écran : prochaine étape, porteurs, qui tient quoi ; « tickets à lire » au lieu de « 0 % »', async () => {
    await page.evaluate(() => document.querySelectorAll('.modal:not([hidden])').forEach((m) => { m.hidden = true; }));
    await page.locator('nav button[data-tab="chantiers"]').click();
    await page.waitForSelector(`#chantierListe [data-chantier="${ids.wsJira}"] .chantier-carte-a-lire`, { timeout: ATTENTE });
    assert.doesNotMatch(await page.locator(`#chantierListe [data-chantier="${ids.wsJira}"]`).innerText(), /0\s?%/);

    await page.locator(`#chantierListe [data-chantier="${ids.ws}"]`).click();
    await page.waitForSelector('#chantierProchaine[data-type="question"]', { timeout: ATTENTE });
    const prochaine = await page.locator('#chantierProchaine').innerText();
    assert.match(prochaine, /Répondre à la question de l.agent/);
    assert.match(prochaine, /Arrondi de la TVA/);
    assert.match(prochaine, /attendu de toi/);
    assert.equal(await page.locator('#chantierProchaine a.btn').getAttribute('href'), `#/sessions/code/${ids.demandee}`);
    const blocages = await page.locator('#chantierBlocages').innerText();
    assert.match(blocages, /demandé à toi/);
    assert.match(blocages, /Malik/);
    assert.match(await page.locator('#chantierQui [data-qui="Claire Martin"]').innerText(), /2 sessions ouvertes.*1 en attente.*1 MR ouverte/s);
    assert.match(await page.locator('#chantierQui [data-qui="Test"]').innerText(), /Test \(toi\)/);

    await page.locator(`#chantierListe [data-chantier="${ids.wsJira}"]`).click();
    await page.waitForSelector('#chantierProchaine[data-type="lire-tickets"]', { timeout: ATTENTE });
    assert.equal(await page.locator('#chantierALire').count(), 1, 'l’avancement inconnu est dit, avec son bouton');

    // L'en-tête range : gérer à droite du titre, les critères par nature (le surplus replié), lancer sur sa ligne.
    const tete = page.locator('#chantierPage .chantier-tete');
    assert.equal(await tete.locator('.chantier-gerer #chantierModifier, .chantier-gerer #chantierPartager, .chantier-gerer [data-chstatut="termine"]').count(), 3);
    assert.equal(await tete.locator('.chantier-lancer #chantierNouvelleSession, .chantier-lancer #chantierNouvelleLocale, .chantier-lancer #chantierOrdonnancer').count(), 3);
    assert.equal(await tete.locator('.chantier-definition #chantierRafraichir').count(), 1, 'rafraîchir les tickets vit à côté des critères');
    const tickets = tete.locator('.chantier-critere[data-critere="tickets"]');
    assert.match(await tickets.locator('dt').innerText(), /Tickets/);
    assert.equal(await tickets.locator('dd > .chantier-puce').count(), 6, 'six puces visibles');
    assert.match(await tickets.locator('summary').innerText(), /\+2 autres/);
    await tickets.locator('summary').click();
    await page.waitForFunction(() => document.querySelectorAll('#chantierPage .chantier-critere[data-critere="tickets"] .chantier-puce').length === 8
      && [...document.querySelectorAll('#chantierPage .chantier-critere[data-critere="tickets"] .chantier-puce')].every((x) => x.offsetParent));
  });

  test('aucune erreur JavaScript pendant tout le parcours', () => {
    assert.deepEqual(erreurs, []);
  });
});
