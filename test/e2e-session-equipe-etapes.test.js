'use strict';
/* LA SESSION D'ÉQUIPE, LOT 2 (`session-equipe.md`) — suivre les étapes.
 *
 *   — chaque message porte l'ÉTAPE où en était la session (préparation, plan, question, code, review, tests, MR),
 *     et le fil se relit étape par étape ;
 *   — « Demander l'avis de l'équipe » : l'auteur, à n'importe quelle étape ; la session entre dans le « À faire » des
 *     participants — pastille, brief, Supervision, Live — jusqu'à leur réponse (un message ou un accord) ;
 *   — « Reprendre dans un suivi / dans le prompt », « Joindre à ma remarque sur le plan » : un message versé dans le
 *     champ que l'auteur envoie à l'agent, sans que rien ne parte ;
 *   — les refus, les participants choisis, ce qui arrive du dépôt abîmé.
 *
 * Deux collègues, Claire et Ali (`helpers/partage.js`) : des fichiers au format du dépôt, commités à leur nom.
 * Un seul `startApp()`. */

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

describe('Session d’équipe · étapes, avis de l’équipe, reprendre un message', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let nav; let page; let racine; let nu; let claire; let ali; let repoId;
  const erreurs = [];
  const ids = {};
  const uids = {};
  let horloge = Date.now();
  // Des dates strictement croissantes : « a répondu DEPUIS la demande » se joue à l'ordre des dates.
  // (à la milliseconde près de l'heure réelle : une date posée dans le futur passerait devant ce que j'écris ensuite.)
  const instant = () => { horloge = Math.max(horloge + 1, Date.now()); return new Date(horloge).toISOString(); };

  const ligne = (id) => app.db.prepare('SELECT * FROM task WHERE id = ?').get(id);
  const uidTache = (id) => ligne(id).uid;
  const idParUid = (uid) => (app.db.prepare('SELECT id FROM task WHERE uid = ?').get(uid) || {}).id;
  const fichierDe = (id) => `sessions/${uidTache(id)}/session.json`;
  const filDe = async (id) => (await app.api('GET', `/api/tasks/${id}/fil`)).body;
  const attentes = async () => (await app.api('GET', '/api/brief?leger=1')).body.sessions || [];
  const avisDe = async (id) => (await attentes()).find((x) => x.task_id === id && x.genre === 'avis');
  const carte = (id) => `#taskList .card[data-task="${id}"]`;
  const jobs = () => app.db.prepare('SELECT COUNT(*) c FROM job').get().c;
  // L'état d'une de MES sessions, posé en base : ce que l'agent aurait laissé.
  const etat = (id, statut, cible = statut, extra = '') => {
    app.db.prepare('UPDATE task SET status = ?, updated_at = ? WHERE id = ?').run(statut, new Date().toISOString(), id);
    app.db.prepare(`UPDATE task_target SET status = ?${extra} WHERE task_id = ?`).run(cible, id);
  };
  const message = (qui, sessionUid, suffixe, kind, body = '', plus = {}) => {
    const uid = uidDe(suffixe);
    const at = instant();
    qui.publier(`message ${suffixe}`, ({ ecrire }) => {
      ecrire(`sessions/${sessionUid}/fil/${uid}.json`, { uid, session: sessionUid, kind, body, to: null, created_at: at, updated_at: at, ...plus });
    });
    return uid;
  };
  const recevoir = async (id, uidMessage, auteur) => synchroniserJusqua(app, async () => {
    const m = (await filDe(id)).messages.find((x) => x.uid === uidMessage);
    return !!m && m.author === auteur;
  }, `le message ${uidMessage} de ${auteur} est arrivé`);
  // Une session d'un collègue : la copie d'une des miennes, à son nom, avec ce qu'on y change.
  const sessionDe = async (qui, suffixe, patch) => {
    const uid = uidDe(suffixe);
    qui.publier(`session ${suffixe}`, ({ ecrire, lireJson }) => {
      const doc = lireJson(fichierDe(ids.modele));
      doc.uid = uid;
      (doc.targets || []).forEach((tg, i) => { tg.uid = uidDe(`${suffixe.slice(0, 6)}T${i}`); });
      doc.updated_at = instant();
      patch(doc);
      ecrire(`sessions/${uid}/session.json`, doc);
    });
    await synchroniserJusqua(app, async () => Boolean(idParUid(uid)), `la session ${suffixe} est arrivée`);
    return idParUid(uid);
  };
  const majSession = async (qui, id, patch, cond, quoi) => {
    const f = fichierDe(id);
    qui.publier(`maj ${quoi}`, ({ ecrire, lireJson }) => { const doc = lireJson(f); doc.updated_at = instant(); patch(doc); ecrire(f, doc); });
    await synchroniserJusqua(app, cond, quoi);
  };
  const fermerModales = () => page.evaluate(() => document.querySelectorAll('.modal:not([hidden])').forEach((m) => { m.hidden = true; }));
  const aller = async (kind = 'code') => {
    await fermerModales();
    await page.locator('nav button[data-tab="task"]').click();
    await ongletSessions(page, kind);
    await page.evaluate(() => loadTasks());
  };
  const creer = async (label, plus = {}) => (await app.api('POST', '/api/tasks', {
    kind: 'code', prompt: label, label, targets: [{ repo_id: repoId, branch: `feature/${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}` }], ...plus,
  })).body.id;

  before(async () => {
    app = await startApp();
    racine = fs.mkdtempSync(path.join(app.dataDir, 'equipe-'));
    nu = creerDepotNu(racine);
    claire = collegue(racine, nu, 'Claire');
    ali = collegue(racine, nu, 'Ali');
    await app.configure({ data_sync_seconds: '600' });
    repoId = (await app.api('POST', '/api/repos', { project: 'eq/app', url: 'https://gitlab.test/eq/app' })).body.id;
    ids.modele = await creer('Modele', { shared: 1 });
    const r = await app.api('POST', '/api/data-sync/attach', { url: nu });
    assert.equal(r.status, 200, r.text);
    await synchroniserJusqua(app, async () => fichiersDuDepot(nu).includes(fichierDe(ids.modele)), 'ma session modèle est dans le dépôt');
    // Chaque collègue publie une session : c'est ce qui fait d'eux des postes connus.
    ids.s1 = await sessionDe(claire, 'CS1AAAAA', (doc) => {
      doc.label = 'Arrondi de la TVA'; doc.prompt = 'Arrondis la TVA au centime'; doc.status = 'planned';
      (doc.targets || []).forEach((tg) => { tg.status = 'planned'; });
      doc.discussion = 1; doc.participants = ['Test', 'Ali'];
    });
    ids.deAli = await sessionDe(ali, 'AS1AAAAA', (doc) => { doc.label = 'Journal d’audit'; doc.prompt = 'Journalise les accès'; });
    await attendreServeur(async () => {
      const c = (await app.api('GET', '/api/equipe/collegues')).body.collegues || [];
      return c.includes('Claire') && c.includes('Ali');
    }, 'Claire et Ali sont des collègues connus');
    uids.s1 = uidTache(ids.s1);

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

  /* ------------------------------------------------ l'étape ---- */

  test('l’étape suit la session : préparation, plan, question, code, MR, tests, review — et chaque message porte la sienne', async () => {
    ids.m = await creer('Export CSV', { discussion: true });
    assert.deepEqual(JSON.parse(ligne(ids.m).participants_json).sort(), ['Ali', 'Claire'], 'toute l’équipe par défaut');
    const etapeDe = async () => (await filDe(ids.m)).etape;
    const ecrire = async (texte) => assert.equal((await app.api('POST', `/api/tasks/${ids.m}/fil`, { kind: 'message', body: texte })).status, 200);

    assert.equal(await etapeDe(), 'preparation');
    await ecrire('en préparation');
    etat(ids.m, 'planned');
    assert.equal(await etapeDe(), 'plan');
    await ecrire('sur le plan');
    await ecrire('encore sur le plan');
    etat(ids.m, 'needs_input');
    assert.equal(await etapeDe(), 'question');
    await ecrire('sur la question');
    etat(ids.m, 'running');
    assert.equal(await etapeDe(), 'code', 'elle tourne : le codage');
    etat(ids.m, 'error');
    assert.equal(await etapeDe(), 'code', 'en erreur : toujours le codage');
    etat(ids.m, 'committed', 'committed', ", commit_sha = 'abc123'");
    assert.equal(await etapeDe(), 'code');
    await ecrire('sur le code');
    etat(ids.m, 'pushed', 'pushed', ', mr_iid = 41');
    assert.equal(await etapeDe(), 'mr');
    await ecrire('sur la MR');
    // La chaîne de tests tourne ou s'est arrêtée : « tests ». Validée, on revient à la MR.
    const at = new Date().toISOString();
    app.db.prepare("INSERT INTO verif_chaine (task_id, steps_json, status, created_at, updated_at) VALUES (?, '[]', 'running', ?, ?)").run(ids.m, at, at);
    assert.equal(await etapeDe(), 'tests');
    await ecrire('sur les tests');
    app.db.prepare("UPDATE verif_chaine SET status = 'attention' WHERE task_id = ?").run(ids.m);
    assert.equal(await etapeDe(), 'tests');
    // La convergence de la review tourne sur sa MR : « review », devant les tests.
    const mr = app.db.prepare("INSERT INTO mr (repo_id, iid, title) VALUES (?, 41, 'Export CSV')").run(repoId).lastInsertRowid;
    const conv = app.db.prepare("INSERT INTO convergence_run (mr_id, status, threshold, max_passes, started_at) VALUES (?, 'running', 8, 3, ?)").run(mr, at).lastInsertRowid;
    assert.equal(await etapeDe(), 'review');
    await ecrire('sur la review');
    app.db.prepare("UPDATE convergence_run SET status = 'converged' WHERE id = ?").run(conv);
    assert.equal(await etapeDe(), 'tests');
    app.db.prepare("UPDATE verif_chaine SET status = 'validated' WHERE task_id = ?").run(ids.m);
    assert.equal(await etapeDe(), 'mr', 'chaîne validée, convergence finie : la MR');

    const f = await filDe(ids.m);
    assert.deepEqual(f.messages.map((x) => [x.body, x.etape]), [
      ['en préparation', 'preparation'], ['sur le plan', 'plan'], ['encore sur le plan', 'plan'], ['sur la question', 'question'],
      ['sur le code', 'code'], ['sur la MR', 'mr'], ['sur les tests', 'tests'], ['sur la review', 'review'],
    ]);
    // L'étape voyage dans le fichier du message.
    const duPlan = f.messages[1];
    await synchroniserJusqua(app, async () => fichiersDuDepot(nu).includes(`sessions/${uidTache(ids.m)}/fil/${duPlan.uid}.json`), 'mes messages sont dans le dépôt');
    assert.equal(JSON.parse(contenuDuDepot(nu, `sessions/${uidTache(ids.m)}/fil/${duPlan.uid}.json`)).step, 'plan');

    // À l'écran : un intertitre par changement d'étape, pas un par message.
    await aller();
    await page.waitForSelector(`${carte(ids.m)} .fil-messages [data-fil-etape="review"]`, { timeout: ATTENTE });
    const titres = await page.locator(`${carte(ids.m)} .fil-messages [data-fil-etape]`).evaluateAll((els) => els.map((e) => [e.dataset.filEtape, e.textContent.trim()]));
    assert.deepEqual(titres, [['preparation', 'Préparation'], ['plan', 'Plan'], ['question', 'Question de l\'IA'], ['code', 'Code'], ['mr', 'Merge request'], ['tests', 'Tests'], ['review', 'Review']]);
  });

  test('l’étape reçue d’un collègue : la sienne est gardée, une étape inconnue ou absente ne casse rien', async () => {
    const uid = uidTache(ids.m);
    const m1 = message(claire, uid, 'CM2ET001', 'message', 'vu de chez moi : la MR', { step: 'mr' });
    const m2 = message(claire, uid, 'CM2ET002', 'message', 'étape inventée', { step: 'déploiement-prod' });
    const m3 = message(ali, uid, 'AM2ET003', 'message', 'sans étape');
    await recevoir(ids.m, m1, 'Claire'); await recevoir(ids.m, m2, 'Claire'); await recevoir(ids.m, m3, 'Ali');
    const par = new Map((await filDe(ids.m)).messages.map((x) => [x.uid, x.etape]));
    assert.deepEqual([par.get(m1), par.get(m2), par.get(m3)], ['mr', null, null]);
    await aller();
    await page.waitForFunction((s) => /sans étape/.test((document.querySelector(`${s} .fil-messages`) || {}).textContent || ''), carte(ids.m), { timeout: ATTENTE });
    // Un message sans étape ne rouvre pas d'intertitre : il se range sous le dernier.
    assert.equal(await page.locator(`${carte(ids.m)} .fil-messages [data-fil-etape]`).count(), 8, 'les 7 d’avant, plus « MR » revenu après « Review »');
  });

  /* ------------------------------------------------ demander l'avis : les refus ---- */

  test('demander l’avis : à l’auteur seulement, sur une discussion ouverte ; clore sans demande ne fait rien', async () => {
    assert.equal((await app.api('POST', `/api/tasks/${ids.s1}/avis`, { note: 'x' })).status, 403, 'pas sur la session de Claire');
    assert.equal((await app.api('DELETE', `/api/tasks/${ids.s1}/avis`)).status, 403);
    assert.equal((await app.api('POST', '/api/tasks/999999/avis', {})).status, 404);
    assert.equal((await app.api('GET', '/api/tasks/999999/fil')).status, 404);
    assert.equal((await app.api('POST', '/api/tasks/999999/fil', { kind: 'message', body: 'x' })).status, 404);
    // Une session partagée mais sans discussion : on l'ouvre d'abord.
    const r = await app.api('POST', `/api/tasks/${ids.modele}/avis`, { note: 'x' });
    assert.equal(r.status, 400); assert.match(r.body.error || r.text, /discussion/i);
    assert.equal(ligne(ids.modele).avis_at, null);
    assert.equal((await app.api('POST', `/api/tasks/${ids.modele}/fil`, { kind: 'message', body: 'x' })).status, 400, 'ni message sur un fil fermé');
    assert.equal((await app.api('DELETE', `/api/tasks/${ids.m}/avis`)).status, 200, 'clore sans demande : sans effet');
    assert.equal((await filDe(ids.m)).avis, null);
    // Les genres de ligne que seul le serveur écrit ne s'envoient pas.
    for (const kind of ['demande', 'prompt', 'reprise', 'n-importe-quoi']) {
      assert.equal((await app.api('POST', `/api/tasks/${ids.m}/fil`, { kind, body: 'x' })).status, 400, `« ${kind} » ne s’écrit pas à la main`);
    }
    // Un message trop long est coupé, pas refusé.
    await app.api('POST', `/api/tasks/${ids.m}/fil`, { kind: 'message', body: 'x'.repeat(5000) });
    assert.equal((await filDe(ids.m)).messages.slice(-1)[0].body.length, 4000);
    // Une case « Demander l'avis » n'existe que chez l'auteur, sur un fil ouvert.
    await aller();
    await page.waitForSelector(`${carte(ids.m)} [data-fil-avis-demander]`, { timeout: ATTENTE });
    assert.equal(await page.locator(`${carte(ids.s1)} [data-fil-avis-demander]`).count(), 0);
    assert.equal(await page.locator(`${carte(ids.modele)} [data-fil-avis-demander]`).count(), 0);
  });

  /* ------------------------------------------------ je demande l'avis ---- */

  test('je demande l’avis de l’équipe sur le plan : la demande part, les réponses se comptent, une nouvelle demande remet tout le monde en attente, je clos', async () => {
    etat(ids.m, 'planned');
    app.db.prepare('DELETE FROM verif_chaine WHERE task_id = ?').run(ids.m);
    await aller();
    await page.locator(`${carte(ids.m)} [data-fil-avis-demander]`).click();
    await page.waitForSelector('#confirmModal:not([hidden]) #filAvisNote', { timeout: ATTENTE });
    assert.match(await page.locator('#confirmModal').innerText(), /Étape : Plan[\s\S]*Claire, Ali|Étape : Plan[\s\S]*Ali, Claire/);
    await page.locator('#filAvisNote').fill('Que pensez-vous du plan ?');
    const jobsAvant = jobs();
    await page.locator('#confirmOk').click();
    await attendreServeur(async () => !!ligne(ids.m).avis_at, 'la demande d’avis est posée');
    assert.deepEqual({ etape: ligne(ids.m).avis_etape, note: ligne(ids.m).avis_note }, { etape: 'plan', note: 'Que pensez-vous du plan ?' });
    assert.equal(jobs(), jobsAvant, 'demander un avis ne lance rien');
    let f = await filDe(ids.m);
    assert.deepEqual(f.messages.slice(-1).map((x) => [x.kind, x.cible, x.body, x.etape, x.mine]), [['demande', null, 'Que pensez-vous du plan ?', 'plan', true]]);
    assert.deepEqual({ repondu: f.avis.repondu, attendus: f.avis.attendus.slice().sort(), a_repondre: f.avis.a_repondre }, { repondu: [], attendus: ['Ali', 'Claire'], a_repondre: false });
    assert.equal(await avisDe(ids.m), undefined, 'ma propre demande n’entre pas dans MON « À faire »');

    await page.waitForSelector(`${carte(ids.m)} [data-fil-avis="0/2"]`, { timeout: ATTENTE });
    const bandeau = await page.locator(`${carte(ids.m)} [data-fil-avis]`).innerText();
    assert.match(bandeau, /Avis demandé · Plan/); assert.match(bandeau, /Que pensez-vous du plan/); assert.match(bandeau, /0 sur 2 ont répondu/);
    assert.match(await page.locator(`${carte(ids.m)} .fil-messages`).innerText(), /j.ai demandé l.avis de l.équipe — Que pensez-vous du plan/);
    // Elle voyage avec la session.
    await synchroniserJusqua(app, async () => (JSON.parse(contenuDuDepot(nu, fichierDe(ids.m))).opinion || {}).step === 'plan', 'la demande est dans le dépôt');
    assert.equal(JSON.parse(contenuDuDepot(nu, fichierDe(ids.m))).opinion.note, 'Que pensez-vous du plan ?');

    // Claire répond par un message, Ali par un accord : les deux comptent comme une réponse.
    const m1 = message(claire, uidTache(ids.m), 'CM2AV001', 'message', 'Sépare la migration du reste.');
    await recevoir(ids.m, m1, 'Claire');
    f = await filDe(ids.m);
    assert.deepEqual({ repondu: f.avis.repondu, attendus: f.avis.attendus }, { repondu: ['Claire'], attendus: ['Ali'] });
    await page.locator(`${carte(ids.m)} [data-fil-rafraichir]`).click();
    await page.waitForSelector(`${carte(ids.m)} [data-fil-avis="1/2"]`, { timeout: ATTENTE });
    assert.match(await page.locator(`${carte(ids.m)} [data-fil-avis]`).innerText(), /pas encore répondu : Ali/);
    const m2 = message(ali, uidTache(ids.m), 'AM2AV002', 'accord');
    await recevoir(ids.m, m2, 'Ali');
    f = await filDe(ids.m);
    assert.deepEqual({ repondu: f.avis.repondu.slice().sort(), attendus: f.avis.attendus }, { repondu: ['Ali', 'Claire'], attendus: [] });
    assert.deepEqual(f.accords.ok, ['Ali'], 'l’accord d’Ali compte aussi comme accord');

    // Une nouvelle demande : tout le monde est de nouveau attendu, sur l'étape du moment.
    etat(ids.m, 'pushed', 'pushed', ', mr_iid = 41');
    assert.equal((await app.api('POST', `/api/tasks/${ids.m}/avis`, { note: '  ' })).status, 200, 'le mot est facultatif');
    f = await filDe(ids.m);
    assert.deepEqual({ etape: f.avis.etape, note: f.avis.note, repondu: f.avis.repondu }, { etape: 'mr', note: '', repondu: [] });

    // Je clos : la demande s'efface, de la carte et du dépôt. Le fil garde sa trace.
    await aller();
    await page.locator(`${carte(ids.m)} [data-fil-avis-clore]`).click();
    await attendreServeur(async () => ligne(ids.m).avis_at == null, 'la demande est close');
    await page.waitForFunction((s) => !document.querySelector(`${s} [data-fil-avis]`), carte(ids.m), { timeout: ATTENTE });
    await synchroniserJusqua(app, async () => JSON.parse(contenuDuDepot(nu, fichierDe(ids.m))).opinion == null, 'le dépôt ne porte plus la demande');
    assert.equal((await filDe(ids.m)).messages.filter((x) => x.kind === 'demande' && !x.cible).length, 2);
  });

  test('des participants choisis : seul leur avis est attendu et compté ; les autres écrivent quand même', async () => {
    ids.p = await creer('Paliers', { shared: 1 });
    assert.equal((await app.api('POST', `/api/tasks/${ids.p}/discussion`, { participants: ['Claire', 'Claire', 'Zoé'] })).status, 200);
    assert.deepEqual(JSON.parse(ligne(ids.p).participants_json), ['Claire'], 'sans doublon ni inconnu');
    assert.equal((await app.api('POST', `/api/tasks/${ids.p}/discussion`, { participants: [] })).status, 400, 'personne : refusé');
    await app.api('POST', `/api/tasks/${ids.p}/avis`, { note: 'Le découpage vous va ?' });
    const uid = uidTache(ids.p);
    await synchroniserJusqua(app, async () => fichiersDuDepot(nu).includes(fichierDe(ids.p)), 'la session est dans le dépôt');
    const a1 = message(ali, uid, 'AM2PC001', 'message', 'Moi je passerais par une table.');
    const a2 = message(ali, uid, 'AM2PC002', 'accord');
    await recevoir(ids.p, a1, 'Ali'); await recevoir(ids.p, a2, 'Ali');
    let f = await filDe(ids.p);
    assert.equal(f.messages.filter((x) => x.author === 'Ali').length, 2, 'Ali, hors participants, est lu');
    assert.deepEqual({ ok: f.accords.ok, repondu: f.avis.repondu, attendus: f.avis.attendus }, { ok: [], repondu: [], attendus: ['Claire'] }, 'mais ne compte ni dans les accords ni dans les réponses');
    const c1 = message(claire, uid, 'CM2PC003', 'accord');
    await recevoir(ids.p, c1, 'Claire');
    f = await filDe(ids.p);
    assert.deepEqual({ ok: f.accords.ok, repondu: f.avis.repondu, attendus: f.avis.attendus }, { ok: ['Claire'], repondu: ['Claire'], attendus: [] });
    await aller();
    await page.waitForSelector(`${carte(ids.p)} [data-fil-avis="1/1"]`, { timeout: ATTENTE });
    await page.waitForSelector(`${carte(ids.p)} [data-fil-accords="1/1"]`);
  });

  /* ------------------------------------------------ on me demande mon avis ---- */

  test('Claire demande mon avis : en tête de « À faire » partout, une seule fois, à ce titre', async () => {
    assert.equal(await avisDe(ids.s1), undefined, 'pas de demande : rien');
    const at = instant();
    await majSession(claire, ids.s1, (doc) => { doc.opinion = { at, step: 'plan', note: 'Le plan vous convient ?' }; },
      async () => ligne(ids.s1).avis_at === at, 'la demande d’avis de Claire est arrivée');
    const f = await filDe(ids.s1);
    assert.deepEqual({ a_moi: f.a_moi, participe: f.participe, a_repondre: f.avis.a_repondre, attendus: f.avis.attendus.slice().sort() },
      { a_moi: false, participe: true, a_repondre: true, attendus: ['Ali', 'Test'] });

    const liste = await attentes();
    assert.equal(liste[0].task_id, ids.s1, 'devant le reste');
    assert.deepEqual({ genre: liste[0].genre, avis: liste[0].avis }, { genre: 'avis', avis: { par: 'Claire', etape: 'plan', note: 'Le plan vous convient ?' } });
    assert.equal(liste.filter((x) => x.task_id === ids.s1 && x.kind === 'code').length, 1, 'pas en double avec son plan en attente');

    // Supervision : « à toi », à ce titre, et dans aucune autre section.
    const c = (await app.api('GET', '/api/cockpit')).body;
    const lignes = c.a_toi.filter((x) => x.task_id === ids.s1 && x.kind === 'code');
    assert.deepEqual(lignes.map((x) => [x.quoi, x.avis.par, x.avis.etape]), [['avis', 'Claire', 'plan']]);
    for (const sec of ['pret', 'en_cours', 'termine']) assert.equal(c[sec].some((x) => x.task_id === ids.s1 && x.kind !== 'local'), false, `pas dans « ${sec} »`);
    // Le Live le compte parmi ce qui attend.
    const live = (await app.api('GET', '/api/live')).body;
    assert.ok((live.attentes.items || []).some((x) => x.genre === 'avis' && x.id === ids.s1), 'le Live le montre');

    // À l'écran : la carte, repliée ou non, le brief, Supervision.
    await aller();
    await page.waitForSelector(`${carte(ids.s1)} [data-fil-avis="a-repondre"]`, { timeout: ATTENTE });
    assert.match(await page.locator(`${carte(ids.s1)} [data-fil-avis]`).innerText(), /Claire demande ton avis · Plan[\s\S]*Le plan vous convient[\s\S]*Réponds dans la discussion/);
    assert.equal(await page.locator(`${carte(ids.s1)} [data-fil-avis-clore]`).count(), 0, 'clore est à l’auteur');
    await page.locator(`${carte(ids.s1)} [data-fil-pli]`).click();
    await page.waitForFunction((s) => !document.querySelector(`${s} [data-fil-texte]`) && !!document.querySelector(`${s} [data-fil-avis="a-repondre"]`), carte(ids.s1), { timeout: ATTENTE });
    // Le repli tient à un rechargement de la liste, et se défait.
    await page.evaluate(() => loadTasks());
    await page.waitForFunction((s) => document.querySelector(`${s} [data-fil-pli]`).getAttribute('aria-expanded') === 'false', carte(ids.s1), { timeout: ATTENTE });
    await page.locator(`${carte(ids.s1)} [data-fil-pli]`).click();
    await page.waitForSelector(`${carte(ids.s1)} [data-fil-texte]`, { timeout: ATTENTE });

    await page.locator('#aFaireBtn').click();
    // (le panneau s'ouvre sur sa dernière lecture puis se recale : on attend le texte, pas la ligne.)
    await page.waitForFunction(() => /Claire demande ton avis · Plan/.test(document.querySelector('#aFairePanel').textContent), null, { timeout: ATTENTE });
    assert.ok(await page.locator(`#aFairePanel [data-brief-session="${ids.s1}"]`).count(), 'la ligne ouvre la session');
    await page.keyboard.press('Escape');
    await page.locator('#tab-task .subnav [data-vue="cockpit"]').click();
    await page.waitForSelector('#cockpitBox [data-cockpit-sec="a_toi"] .cockpit-item.is-avis', { timeout: ATTENTE });
    assert.match(await page.locator('#cockpitBox [data-cockpit-sec="a_toi"] .cockpit-item.is-avis').first().innerText(), /Arrondi de la TVA[\s\S]*Claire demande ton avis · Plan — Le plan vous convient/);
  });

  test('je réponds — un message, puis un accord à la demande suivante — et la session sort de mon « À faire » ; Claire clôt : elle en sort sans moi', async () => {
    await aller();
    // 1. Un message, envoyé au clavier.
    const champ = page.locator(`${carte(ids.s1)} [data-fil-texte]`);
    await champ.fill('Oui, mais garde l’ancien arrondi derrière un drapeau.');
    await champ.press('Control+Enter');
    await attendreServeur(async () => (await filDe(ids.s1)).avis.a_repondre === false, 'j’ai répondu');
    assert.equal(await avisDe(ids.s1), undefined, 'plus au titre de l’avis');
    let f = await filDe(ids.s1);
    assert.deepEqual({ repondu: f.avis.repondu, attendus: f.avis.attendus }, { repondu: ['Test'], attendus: ['Ali'] });
    assert.equal(f.messages.slice(-1)[0].etape, 'plan', 'ma réponse est rangée sous l’étape où j’ai vu la session');
    await page.waitForSelector(`${carte(ids.s1)} [data-fil-avis="1/2"]`, { timeout: ATTENTE });
    // Son plan attend toujours quelqu'un : elle reste une session en attente ordinaire, plus une demande d'avis.
    assert.deepEqual((await attentes()).filter((x) => x.task_id === ids.s1 && x.kind === 'code').map((x) => x.genre), ['plan']);

    // 2. Claire redemande : je suis de nouveau attendu ; « C'est bon pour moi » y répond.
    let at = instant();
    await majSession(claire, ids.s1, (doc) => { doc.opinion = { at, step: 'plan', note: 'Et avec le drapeau ?' }; },
      async () => ligne(ids.s1).avis_at === at, 'la deuxième demande est arrivée');
    assert.equal((await avisDe(ids.s1)).avis.note, 'Et avec le drapeau ?');
    await aller();
    await page.locator(`${carte(ids.s1)} [data-fil-accord]`).click();
    await attendreServeur(async () => (await filDe(ids.s1)).avis.a_repondre === false, 'mon accord vaut réponse');
    assert.equal(await avisDe(ids.s1), undefined);
    // Le panneau « À faire » ne la présente plus comme une demande d'avis.
    await page.locator('#aFaireBtn').click();
    await page.waitForFunction(() => { const p = document.querySelector('#aFairePanel'); return !p.hidden && !/demande ton avis/.test(p.textContent); }, null, { timeout: ATTENTE });
    await page.keyboard.press('Escape');

    // 3. Troisième demande, que Claire clôt elle-même : je n'ai rien à faire.
    at = instant();
    await majSession(claire, ids.s1, (doc) => { doc.opinion = { at, step: 'plan', note: 'Dernier tour.' }; },
      async () => ligne(ids.s1).avis_at === at, 'la troisième demande est arrivée');
    assert.ok(await avisDe(ids.s1));
    await majSession(claire, ids.s1, (doc) => { doc.opinion = null; }, async () => ligne(ids.s1).avis_at == null, 'Claire a clos sa demande');
    assert.equal(await avisDe(ids.s1), undefined);
    assert.equal((await filDe(ids.s1)).avis, null);
  });

  test('qui n’est pas attendu : hors participants, discussion fermée, demande abîmée ; et une session mergée demande quand même', async () => {
    const at = instant();
    // Je n'en suis pas participant.
    ids.s2 = await sessionDe(claire, 'CS2BBBBB', (doc) => {
      doc.label = 'Hors de moi'; doc.status = 'pushed'; doc.discussion = 1; doc.participants = ['Ali']; doc.opinion = { at, step: 'code', note: 'Ali ?' };
    });
    // Une demande sans discussion ouverte, et des demandes illisibles.
    ids.s3 = await sessionDe(claire, 'CS3CCCCC', (doc) => { doc.label = 'Fil fermé'; doc.status = 'pushed'; doc.discussion = 0; doc.participants = ['Test']; doc.opinion = { at, step: 'code' }; });
    ids.s4 = await sessionDe(claire, 'CS4DDDDD', (doc) => { doc.label = 'Abîmée'; doc.status = 'pushed'; doc.discussion = 1; doc.participants = ['Test']; doc.opinion = 'oui'; });
    ids.s5 = await sessionDe(claire, 'CS5EEEEE', (doc) => { doc.label = 'Abîmée 2'; doc.status = 'pushed'; doc.discussion = 1; doc.participants = 'Test'; doc.opinion = { at: 12, step: {}, note: [] }; });
    // Poussée, plus rien ne l'arrête — mais on me demande mon avis sur sa MR.
    ids.s6 = await sessionDe(claire, 'CS6FFFFF', (doc) => {
      doc.label = 'Déjà poussée'; doc.status = 'pushed'; (doc.targets || []).forEach((tg) => { tg.status = 'pushed'; });
      doc.discussion = 1; doc.participants = ['Test']; doc.opinion = { at, step: 'mr', note: 'Tu relis la MR ?' };
    });
    const liste = await attentes();
    for (const k of ['s2', 's3', 's4', 's5']) assert.equal(liste.some((x) => x.task_id === ids[k] && x.kind === 'code'), false, `${k} ne m’attend pas`);
    assert.deepEqual((await filDe(ids.s2)).avis.a_repondre, false);
    assert.equal((await filDe(ids.s3)).avis, null);
    assert.equal((await filDe(ids.s4)).avis, null);
    assert.deepEqual({ avis: (await filDe(ids.s5)).avis, participants: (await filDe(ids.s5)).participants }, { avis: null, participants: [] });
    const a = liste.find((x) => x.task_id === ids.s6 && x.kind === 'code');
    assert.deepEqual({ genre: a.genre, avis: a.avis }, { genre: 'avis', avis: { par: 'Claire', etape: 'mr', note: 'Tu relis la MR ?' } });
    // Étape inconnue dans la demande : la demande vaut, sans étape.
    await majSession(claire, ids.s6, (doc) => { doc.opinion = { at, step: 'mise-en-prod', note: 'Tu relis la MR ?' }; },
      async () => ligne(ids.s6).avis_etape === 'mise-en-prod', 'l’étape inconnue est arrivée');
    assert.equal((await avisDe(ids.s6)).avis.etape, null);
    await aller();
    await page.waitForSelector(`${carte(ids.s6)} [data-fil-avis="a-repondre"]`, { timeout: ATTENTE });
    // Non-participant, je peux écrire — mais pas donner mon accord.
    assert.equal((await app.api('POST', `/api/tasks/${ids.s2}/fil`, { kind: 'message', body: 'Je passe par là.' })).status, 200);
    assert.equal((await app.api('POST', `/api/tasks/${ids.s2}/fil`, { kind: 'accord' })).status, 400);
    assert.equal(await page.locator(`${carte(ids.s2)} [data-fil-accord]`).count(), 0);
    assert.equal((await app.api('POST', `/api/tasks/${ids.s6}/fil`, { kind: 'accord', body: 'vu' })).status, 200);
    assert.equal(await avisDe(ids.s6), undefined);
  });

  /* ------------------------------------------------ reprendre un message ---- */

  test('« Reprendre dans le prompt » : session pas encore lancée — la fenêtre s’ouvre, le message cité à la suite du prompt, rien n’est enregistré', async () => {
    ids.n = await creer('Tri des factures', { discussion: true });
    const uid = uidTache(ids.n);
    await synchroniserJusqua(app, async () => fichiersDuDepot(nu).includes(fichierDe(ids.n)), 'la session est dans le dépôt');
    uids.c = message(claire, uid, 'CM2RP001', 'message', 'Trie aussi par date d’échéance.');
    uids.a = message(ali, uid, 'AM2RP002', 'message', 'Et garde l’ordre stable.');
    uids.ok = message(ali, uid, 'AM2RP003', 'accord', 'avec ces deux points');
    await recevoir(ids.n, uids.c, 'Claire'); await recevoir(ids.n, uids.a, 'Ali'); await recevoir(ids.n, uids.ok, 'Ali');
    await app.api('POST', `/api/tasks/${ids.n}/fil`, { kind: 'message', body: 'Bien vu tous les deux.' });
    await aller();
    await page.waitForSelector(`${carte(ids.n)} [data-fil-message="${uids.c}"] [data-fil-reprendre][data-vers="prompt"]`, { timeout: ATTENTE });
    // Seuls les messages des AUTRES se reprennent : ni les miens, ni un accord, ni une ligne d'événement.
    assert.equal(await page.locator(`${carte(ids.n)} [data-fil-reprendre]`).count(), 2);
    assert.equal(await page.locator(`${carte(ids.n)} [data-fil-message="${uids.ok}"] [data-fil-reprendre]`).count(), 0);
    assert.equal(await page.locator(`${carte(ids.n)} .fil-mien [data-fil-reprendre]`).count(), 0);
    // Sur la session d'une autre, je ne pilote rien : aucun bouton.
    assert.equal(await page.locator(`${carte(ids.s1)} [data-fil-reprendre]`).count(), 0);

    const jobsAvant = jobs();
    await page.locator(`${carte(ids.n)} [data-fil-message="${uids.c}"] [data-fil-reprendre]`).click();
    await page.waitForSelector('#taskModal:not([hidden])', { timeout: ATTENTE });
    await page.waitForFunction(() => /Claire : Trie aussi par date d.échéance\.$/.test(document.querySelector('#taskForm [name="prompt"]').value), null, { timeout: ATTENTE });
    assert.equal(await page.locator('#taskForm [name="prompt"]').inputValue(), 'Tri des factures\nClaire : Trie aussi par date d’échéance.');
    await page.locator('#taskCancel').click();
    await page.waitForSelector('#taskModal[hidden]', { state: 'attached' });
    assert.equal(ligne(ids.n).prompt, 'Tri des factures', 'rien n’est enregistré sans mon geste');
    assert.equal(ligne(ids.n).prompt_changed_at, null);
    assert.equal(jobs(), jobsAvant);
  });

  test('« Joindre à ma remarque sur le plan » : les messages s’ajoutent au champ, qui survit au rendu ; rien ne part à l’agent', async () => {
    etat(ids.n, 'planned');
    await aller();
    await page.waitForSelector(`${carte(ids.n)} [data-fil-message="${uids.c}"] [data-fil-reprendre][data-vers="plan"]`, { timeout: ATTENTE });
    assert.match(await page.locator(`${carte(ids.n)} [data-fil-message="${uids.c}"] [data-fil-reprendre]`).innerText(), /Joindre à ma remarque sur le plan/);
    const jobsAvant = jobs();
    await page.locator(`${carte(ids.n)} [data-planform] .plan-remark`).fill('Deux remarques de l’équipe :');
    await page.locator(`${carte(ids.n)} [data-fil-message="${uids.c}"] [data-fil-reprendre]`).click();
    await page.locator(`${carte(ids.n)} [data-fil-message="${uids.a}"] [data-fil-reprendre]`).click();
    const attendu = 'Deux remarques de l’équipe :\nClaire : Trie aussi par date d’échéance.\nAli : Et garde l’ordre stable.';
    assert.equal(await page.locator(`${carte(ids.n)} [data-planform] .plan-remark`).inputValue(), attendu);
    await page.evaluate(() => renderTasks());
    assert.equal(await page.locator(`${carte(ids.n)} [data-planform] .plan-remark`).inputValue(), attendu, 'la liste se redessine : la remarque reste');
    await page.evaluate(() => loadTasks());
    await page.waitForFunction(([s, v]) => (document.querySelector(`${s} [data-planform] .plan-remark`) || {}).value === v, [carte(ids.n), attendu], { timeout: ATTENTE });
    assert.equal(jobs(), jobsAvant, 'verser un message ne lance rien');
    assert.equal(ligne(ids.n).status, 'planned');
  });

  test('« Reprendre dans un suivi » : session déjà codée — le formulaire de suivi s’ouvre, le message à la suite du brouillon', async () => {
    etat(ids.n, 'committed', 'committed', ", commit_sha = 'def456'");
    app.db.prepare('UPDATE task SET followup_draft = ? WHERE id = ?').run('Corrige le tri.', ids.n);
    await aller();
    await page.waitForSelector(`${carte(ids.n)} [data-fil-message="${uids.a}"] [data-fil-reprendre][data-vers="suivi"]`, { timeout: ATTENTE });
    assert.equal(await page.locator(`${carte(ids.n)} [data-followform="${ids.n}"]`).isVisible(), false, 'le suivi est replié');
    const jobsAvant = jobs();
    await page.locator(`${carte(ids.n)} [data-fil-message="${uids.a}"] [data-fil-reprendre]`).click();
    await page.waitForSelector(`${carte(ids.n)} [data-followform="${ids.n}"]:not([hidden])`, { timeout: ATTENTE });
    assert.equal(await page.locator(`${carte(ids.n)} [data-followform="${ids.n}"] .followup-text`).inputValue(), 'Corrige le tri.\nAli : Et garde l’ordre stable.');
    await page.evaluate(() => renderTasks());
    assert.equal(await page.locator(`${carte(ids.n)} [data-followform="${ids.n}"] .followup-text`).inputValue(), 'Corrige le tri.\nAli : Et garde l’ordre stable.', 'le suivi ouvert survit au rendu');
    assert.equal(jobs(), jobsAvant);
    assert.equal(ligne(ids.n).followup_draft, 'Corrige le tri.', 'le brouillon enregistré n’a pas bougé : c’est à moi d’enregistrer ou d’envoyer');
  });

  test('une exploration : même fil, mêmes étapes, « Reprendre dans un suivi » une fois la réponse rendue ; pas de bouton quand rien ne peut recevoir le message', async () => {
    const id = (await app.api('POST', '/api/tasks', { kind: 'explore', prompt: 'Où est calculée la TVA ?', label: 'Où est la TVA', discussion: true, targets: [{ repo_id: repoId }] })).body.id;
    ids.x = id;
    assert.deepEqual({ kind: ligne(id).kind, discussion: ligne(id).discussion, shared: ligne(id).shared, status: ligne(id).status }, { kind: 'explore', discussion: 1, shared: 1, status: 'new' });
    assert.equal((await filDe(id)).etape, 'preparation');
    await synchroniserJusqua(app, async () => fichiersDuDepot(nu).includes(fichierDe(id)), 'l’exploration est dans le dépôt');
    const m = message(claire, uidTache(id), 'CM2EX001', 'message', 'Regarde aussi le module export.');
    await recevoir(id, m, 'Claire');
    // En erreur sans réponse rendue : aucun champ ne recevrait le message, donc aucun bouton.
    etat(id, 'error');
    await aller('explore');
    await page.waitForSelector(`${carte(id)} [data-fil-message="${m}"]`, { timeout: ATTENTE });
    assert.equal(await page.locator(`${carte(id)} [data-fil-reprendre]`).count(), 0);
    // La réponse est rendue : un suivi peut partir.
    etat(id, 'done');
    app.db.prepare('UPDATE task SET md_path = ? WHERE id = ?').run(path.join(app.dataDir, 'reponse.md'), id);
    await page.evaluate(() => loadTasks());
    await page.waitForSelector(`${carte(id)} [data-fil-reprendre][data-vers="suivi"]`, { timeout: ATTENTE });
    await page.locator(`${carte(id)} [data-fil-reprendre]`).click();
    await page.waitForSelector(`${carte(id)} [data-followform="${id}"]:not([hidden])`, { timeout: ATTENTE });
    assert.equal(await page.locator(`${carte(id)} [data-followform="${id}"] .followup-text`).inputValue(), 'Claire : Regarde aussi le module export.');
    // L'avis se demande aussi sur une exploration, et entre dans « À faire » avec sa saveur.
    assert.equal((await app.api('POST', `/api/tasks/${id}/avis`, { note: 'La réponse vous suffit ?' })).status, 200);
    assert.equal((await filDe(id)).avis.etape, 'code');
  });

  test('l’exploration d’un collègue qui demande mon avis : « À faire » la range sous sa saveur, une seule fois', async () => {
    const at = instant();
    const uid = uidDe('CX1GGGGG');
    claire.publier('exploration de Claire', ({ ecrire, lireJson }) => {
      const doc = lireJson(fichierDe(ids.x));
      doc.uid = uid; doc.label = 'Où sont les arrondis'; doc.status = 'needs_input';
      (doc.targets || []).forEach((tg, i) => { tg.uid = uidDe(`CX1GGT${i}`); tg.status = 'needs_input'; });
      doc.discussion = 1; doc.participants = ['Test']; doc.opinion = { at, step: 'question', note: 'Je réponds quoi ?' };
      doc.updated_at = instant();
      ecrire(`sessions/${uid}/session.json`, doc);
    });
    await synchroniserJusqua(app, async () => Boolean(idParUid(uid)), 'l’exploration de Claire est arrivée');
    const id = idParUid(uid);
    const lignes = (await attentes()).filter((x) => x.task_id === id && x.kind === 'explore');
    assert.deepEqual(lignes.map((x) => [x.genre, x.avis.etape]), [['avis', 'question']], 'pas en double avec sa question');
    const c = (await app.api('GET', '/api/cockpit')).body;
    assert.deepEqual(c.a_toi.filter((x) => x.task_id === id && x.kind === 'explore').map((x) => x.quoi), ['avis']);
    assert.equal((await app.api('POST', `/api/tasks/${id}/fil`, { kind: 'message', body: 'Réponds « annuel seulement ».' })).status, 200);
    assert.deepEqual((await attentes()).filter((x) => x.task_id === id && x.kind === 'explore').map((x) => x.genre), ['question'], 'répondu : elle redevient une question en attente ordinaire');
  });

  /* ------------------------------------------------ la demande suit la session ---- */

  test('la demande d’avis suit sa session : ne plus partager la retire du dépôt, supprimer la session l’emporte', async () => {
    await app.api('POST', `/api/tasks/${ids.p}/avis`, { note: 'encore' });
    assert.ok(ligne(ids.p).avis_at);
    assert.equal((await app.api('POST', `/api/tasks/${ids.p}/share`, { shared: 0 })).status, 200);
    await synchroniserJusqua(app, async () => !fichiersDuDepot(nu).some((f) => f.startsWith(`sessions/${uidTache(ids.p)}/`)), 'la session, son fil et sa demande ont quitté le dépôt');
    const uid = uidTache(ids.p);
    assert.equal((await app.api('DELETE', `/api/tasks/${ids.p}`)).status, 200);
    assert.equal(app.db.prepare('SELECT COUNT(*) c FROM session_message WHERE session_uid = ?').get(uid).c, 0);
  });

  test('aucune erreur JavaScript pendant tout le parcours', () => {
    assert.deepEqual(erreurs, []);
  });
});
