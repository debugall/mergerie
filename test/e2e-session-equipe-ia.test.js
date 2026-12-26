'use strict';
/* LA SESSION D'ÉQUIPE, LOT 3 (`session-equipe.md`) — l'avis de l'IA dans le fil.
 *
 *   — « Demander l'avis de l'IA » : tout le monde dans l'équipe, sur SON poste ; un job en lecture seule, dans un
 *     dossier à lui, dont la réponse entre dans le fil comme un message marqué `ia`, signé par qui a demandé ;
 *   — ce que l'agent lit : le prompt, la discussion, ce que l'étape a produit (plan, questions, dernier retour,
 *     diff), et le CODE : chaque dépôt cloné sur ce poste, rafraîchi puis sorti à part sur la branche de travail,
 *     à défaut la branche source (`session/fil-depots.js`) ;
 *   — ce que l'avis ne vaut PAS : ni accord, ni réponse à une demande d'avis de l'équipe ;
 *   — les refus, l'attente et l'échec à l'écran, l'agent qui ne rend rien ou sort en erreur (`faux-agent`),
 *     ce qui arrive du dépôt (l'avis demandé par un collègue, un fichier abîmé, du HTML).
 *
 * Deux collègues, Claire et Ali (`helpers/partage.js`) : des fichiers au format du dépôt, commités à leur nom.
 * Un seul `startApp()`. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  startApp, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR, attendreServeur, waitForJobs, makeRemoteRepo, pushChange, git,
} = require('./helpers/app');
const { creerDepotNu, collegue, contenuDuDepot, fichiersDuDepot, synchroniserJusqua, uidDe } = require('./helpers/partage');
const { ongletSessions } = require('./helpers/devia');
const { creerFauxAgent } = require('./helpers/faux-agent');

const { dispo } = navigateurDispo();
const ATTENTE = 20000;

describe('Session d’équipe · l’avis de l’IA dans le fil', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let nav; let page; let racine; let nu; let claire; let ali; let repoId; let filIa; let filDepots; let agentpass; let faux; let gl; let vraiId; let clone;
  const erreurs = [];
  const ids = {};
  let horloge = Date.now();
  const instant = () => { horloge = Math.max(horloge + 1, Date.now()); return new Date(horloge).toISOString(); };

  const ligne = (id) => app.db.prepare('SELECT * FROM task WHERE id = ?').get(id);
  const uidTache = (id) => ligne(id).uid;
  const idParUid = (uid) => (app.db.prepare('SELECT id FROM task WHERE uid = ?').get(uid) || {}).id;
  const fichierDe = (id) => `sessions/${uidTache(id)}/session.json`;
  const filDe = async (id) => (await app.api('GET', `/api/tasks/${id}/fil`)).body;
  const avisIa = async (id) => (await filDe(id)).messages.filter((x) => x.ia);
  const attentes = async () => (await app.api('GET', '/api/brief?leger=1')).body.sessions || [];
  const carte = (id) => `#taskList .card[data-task="${id}"]`;
  const jobsIa = (id) => app.db.prepare("SELECT * FROM job WHERE kind = 'fil-avis' AND target_id = ? ORDER BY id").all(id);
  const cibleDe = (id) => app.db.prepare('SELECT * FROM task_target WHERE task_id = ?').get(id);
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
  // Demander l'avis par l'API et attendre que le job ait rendu la main.
  const demander = async (id, question) => {
    const r = await app.api('POST', `/api/tasks/${id}/fil/ia`, question === undefined ? {} : { question });
    assert.equal(r.status, 200, r.text);
    await waitForJobs(app.api);
    return r.body;
  };

  before(async () => {
    app = await startApp();
    filIa = require('../src/session/fil-ia');
    filDepots = require('../src/session/fil-depots');
    agentpass = require('../src/agent/pass');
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
    ids.deClaire = await sessionDe(claire, 'CS3AAAAA', (doc) => {
      doc.label = 'Arrondi de la TVA'; doc.prompt = 'Arrondis la TVA au centime';
      doc.discussion = 1; doc.participants = ['Test', 'Ali'];
    });
    ids.deAli = await sessionDe(ali, 'AS3AAAAA', (doc) => { doc.label = 'Journal d’audit'; doc.prompt = 'Journalise les accès'; });
    await attendreServeur(async () => {
      const c = (await app.api('GET', '/api/equipe/collegues')).body.collegues || [];
      return c.includes('Claire') && c.includes('Ali');
    }, 'Claire et Ali sont des collègues connus');
    ids.m = await creer('Export des factures', { discussion: true });
    // Un VRAI dépôt distant (`main` + une branche de travail poussée) : c'est lui que l'IA lira.
    gl = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'remote-')), { branch: 'feature/tva' });
    vraiId = (await app.api('POST', '/api/repos', { project: 'eq/vrai', url: gl.url })).body.id;
    await synchroniserJusqua(app, async () => fichiersDuDepot(nu).includes(fichierDe(ids.m)), 'ma session en discussion est dans le dépôt');

    nav = await lancerNavigateur();
    page = await nav.newPage({ viewport: { width: 1400, height: 950 } });
    page.on('pageerror', (e) => erreurs.push(e.message));
    await page.goto(app.base);
    await page.waitForSelector('nav button[data-tab="task"]');
  });
  after(async () => {
    process.env.COPILOT_DRY_RUN = '1';
    if (nav) await nav.close();
    if (app) await app.stop();
  });

  /* ------------------------------------------------ les refus ---- */

  test('refus : session inconnue, discussion fermée, session qui n’est pas sur dépôt, avis déjà demandé — et rien n’est lancé', async () => {
    const avant = app.db.prepare("SELECT COUNT(*) c FROM job WHERE kind = 'fil-avis'").get().c;
    assert.equal((await app.api('POST', '/api/tasks/999999/fil/ia', {})).status, 404);
    ids.ferme = await creer('Sans discussion');
    let r = await app.api('POST', `/api/tasks/${ids.ferme}/fil/ia`, {});
    assert.equal(r.status, 400);
    assert.match(r.body.error, /discussion n.est pas ouverte/);
    // Une session hors dépôt ne se discute pas : son genre est refusé avant tout.
    app.db.prepare("UPDATE task SET kind = 'local', discussion = 1 WHERE id = ?").run(ids.ferme);
    r = await app.api('POST', `/api/tasks/${ids.ferme}/fil/ia`, {});
    assert.equal(r.status, 400);
    assert.match(r.body.error, /codage ou d.exploration/);
    app.db.prepare("UPDATE task SET kind = 'code', discussion = 0 WHERE id = ?").run(ids.ferme);
    // Un avis déjà en file ou en cours sur cette session, d'ici : une seule demande à la fois.
    for (const statut of ['queued', 'running']) {
      const j = app.db.prepare("INSERT INTO job (kind, status, total, done_count, message, started_at, target_kind, target_id) VALUES ('fil-avis', ?, 1, 0, '', ?, 'fil', ?)")
        .run(statut, new Date().toISOString(), ids.m).lastInsertRowid;
      r = await app.api('POST', `/api/tasks/${ids.m}/fil/ia`, {});
      assert.equal(r.status, 409, statut);
      assert.match(r.body.error, /déjà demandé/);
      assert.equal((await filDe(ids.m)).ia.en_cours, true);
      app.db.prepare('DELETE FROM job WHERE id = ?').run(j);
    }
    assert.equal((await filDe(ids.m)).ia.en_cours, false);
    assert.equal(app.db.prepare("SELECT COUNT(*) c FROM job WHERE kind = 'fil-avis'").get().c, avant, 'aucun job n’est né d’un refus');
    assert.equal((await avisIa(ids.m)).length, 0);
  });

  /* ------------------------------------------------ demander ---- */

  test('je demande l’avis de l’IA sur ma session : un job à part, la réponse dans le fil, marquée IA, avec ma question — et elle part dans le dépôt', async () => {
    const avant = ligne(ids.m);
    const corps = await demander(ids.m, '  Faut-il exporter en CSV ou en XLSX ?  ');
    assert.equal(corps.job.kind, 'fil-avis');
    assert.equal(corps.fil.ia.en_cours, true, 'la réponse de la route dit déjà que l’IA lit');
    const [job] = jobsIa(ids.m);
    assert.deepEqual({ status: job.status, target_kind: job.target_kind, retry: job.retry }, { status: 'done', target_kind: 'fil', retry: null });
    const f = await filDe(ids.m);
    assert.deepEqual(f.ia, { en_cours: false, erreur: null, job_id: job.id });
    const [m] = f.messages.filter((x) => x.ia);
    assert.ok(m, 'l’avis est dans le fil');
    assert.deepEqual({ kind: m.kind, mine: m.mine, etape: m.etape, question: m.question }, { kind: 'message', mine: true, etape: 'preparation', question: 'Faut-il exporter en CSV ou en XLSX ?' });
    assert.match(m.body, /Avis \(dry-run\)/);
    assert.match(m.body, /Sur la question posée/);
    // La session, elle, n'a pas bougé : ni lancée, ni modifiée, ni marquée « en cours ».
    const apres = ligne(ids.m);
    assert.deepEqual({ status: apres.status, prompt: apres.prompt, prompt_changed_at: apres.prompt_changed_at }, { status: avant.status, prompt: avant.prompt, prompt_changed_at: avant.prompt_changed_at });
    assert.equal(cibleDe(ids.m).status, 'new');
    assert.equal(app.db.prepare("SELECT COUNT(*) c FROM job WHERE kind = 'task' AND target_id = ?").get(ids.m).c, 0);
    // La dépense est imputée à la session, sous sa propre saveur.
    const u = app.db.prepare("SELECT * FROM usage WHERE kind = 'avis' ORDER BY id DESC LIMIT 1").get();
    assert.deepEqual({ owner_kind: u.owner_kind, owner_id: u.owner_id }, { owner_kind: 'task', owner_id: ids.m });
    // Dans le dépôt : un message comme un autre, marqué `ai`, avec la question.
    const chemin = `sessions/${uidTache(ids.m)}/fil/${m.uid}.json`;
    await synchroniserJusqua(app, async () => fichiersDuDepot(nu).includes(chemin), 'l’avis de l’IA est dans le dépôt');
    const doc = JSON.parse(contenuDuDepot(nu, chemin));
    assert.deepEqual({ kind: doc.kind, ai: doc.ai, question: doc.question, step: doc.step }, { kind: 'message', ai: true, question: 'Faut-il exporter en CSV ou en XLSX ?', step: 'preparation' });
    assert.match(doc.body, /Avis \(dry-run\)/);
    ids.avisM = m.uid;
  });

  test('sans question : l’IA donne son avis sur l’étape ; un message ordinaire ne porte ni `ai` ni question dans son fichier', async () => {
    await demander(ids.m);
    const liste = await avisIa(ids.m);
    assert.equal(liste.length, 2);
    assert.equal(liste[1].question, null);
    assert.match(liste[1].body, /Le prompt se tient/);
    await demander(ids.m, '   ');
    assert.equal((await avisIa(ids.m))[2].question, null, 'une question vide n’est pas une question');
    await app.api('POST', `/api/tasks/${ids.m}/fil`, { kind: 'message', body: 'Merci, je regarde.' });
    const mien = (await filDe(ids.m)).messages.filter((x) => !x.ia && x.kind === 'message').pop();
    assert.deepEqual({ ia: mien.ia, question: mien.question }, { ia: false, question: null });
    const chemin = `sessions/${uidTache(ids.m)}/fil/${mien.uid}.json`;
    await synchroniserJusqua(app, async () => fichiersDuDepot(nu).includes(chemin), 'mon message est dans le dépôt');
    const doc = JSON.parse(contenuDuDepot(nu, chemin));
    assert.equal('ai' in doc, false);
    assert.equal('question' in doc, false);
  });

  test('tout participant : sur la session de Claire, je demande à MON agent — l’avis est signé de moi, et la session de Claire n’est pas touchée', async () => {
    const avant = ligne(ids.deClaire);
    await demander(ids.deClaire, 'Arrondi bancaire ou commercial ?');
    const [m] = await avisIa(ids.deClaire);
    assert.deepEqual({ mine: m.mine, question: m.question }, { mine: true, question: 'Arrondi bancaire ou commercial ?' });
    const chemin = `sessions/${uidTache(ids.deClaire)}/fil/${m.uid}.json`;
    await synchroniserJusqua(app, async () => fichiersDuDepot(nu).includes(chemin), 'mon avis d’IA est dans le dépôt, sur la session de Claire');
    assert.equal(ligne(ids.deClaire).status, avant.status);
    assert.equal(ligne(ids.deClaire).prompt, avant.prompt);
    // Sur une session partagée sans discussion ouverte ni message : refus, comme pour écrire.
    assert.equal((await app.api('POST', `/api/tasks/${ids.deAli}/fil/ia`, {})).status, 400);
  });

  /* ------------------------------------------------ ce que l'avis ne vaut pas ---- */

  test('l’avis de l’IA ne vaut ni accord ni réponse : Claire attend toujours MON avis, et celui demandé par Ali ne compte pas pour lui', async () => {
    // Claire demande l'avis de l'équipe ; je réponds… par l'IA : je suis toujours attendu.
    const f0 = fichierDe(ids.deClaire);
    const at = instant();
    claire.publier('demande avis', ({ ecrire, lireJson }) => { const doc = lireJson(f0); doc.updated_at = at; doc.opinion = { at, step: 'preparation', note: 'Votre avis ?' }; ecrire(f0, doc); });
    await synchroniserJusqua(app, async () => !!ligne(ids.deClaire).avis_at, 'la demande d’avis de Claire est arrivée');
    assert.equal((await filDe(ids.deClaire)).avis.a_repondre, true);
    await demander(ids.deClaire, 'Et toi, qu’en dis-tu ?');
    let f = await filDe(ids.deClaire);
    assert.equal(f.avis.a_repondre, true, 'l’IA n’a pas répondu à ma place');
    assert.equal(f.avis.repondu.includes('Test'), false);
    assert.equal(f.d_accord, false);
    assert.ok((await attentes()).some((x) => x.task_id === ids.deClaire && x.genre === 'avis'), 'la session reste dans mon « À faire »');
    // Sur MA session : l'avis d'IA demandé par Ali ne fait pas de lui quelqu'un qui a répondu.
    assert.equal((await app.api('POST', `/api/tasks/${ids.m}/avis`, { note: 'CSV ou XLSX ?' })).status, 200);
    const uidS = uidTache(ids.m);
    const iaAli = message(ali, uidS, 'AM3A0001', 'message', '**XLSX**, pour les formules.', { ai: true, question: 'Quel format ?' });
    await recevoir(ids.m, iaAli, 'Ali');
    f = await filDe(ids.m);
    assert.deepEqual(f.avis.repondu, []);
    assert.deepEqual([...f.avis.attendus].sort(), ['Ali', 'Claire']);
    assert.deepEqual(f.accords.ok, []);
    const recu = f.messages.find((x) => x.uid === iaAli);
    assert.deepEqual({ ia: recu.ia, mine: recu.mine, author: recu.author, question: recu.question }, { ia: true, mine: false, author: 'Ali', question: 'Quel format ?' });
    // Son vrai message, lui, compte.
    const vrai = message(ali, uidS, 'AM3A0002', 'message', 'Je penche pour XLSX aussi.');
    await recevoir(ids.m, vrai, 'Ali');
    assert.deepEqual((await filDe(ids.m)).avis.repondu, ['Ali']);
    ids.iaAli = iaAli;
  });

  test('ce qui arrive du dépôt : `ai` abîmé = message ordinaire, question abîmée ignorée, question trop longue coupée', async () => {
    const uidS = uidTache(ids.m);
    const faux1 = message(claire, uidS, 'CM3B0001', 'message', 'pas une IA', { ai: 'oui', question: 'ignorée' });
    const faux2 = message(claire, uidS, 'CM3B0002', 'message', 'IA sans question lisible', { ai: true, question: { a: 1 } });
    const long = message(claire, uidS, 'CM3B0003', 'message', 'IA bavarde', { ai: true, question: 'q'.repeat(3000) });
    const accord = message(claire, uidS, 'CM3B0004', 'accord', '', { ai: true });
    await recevoir(ids.m, faux1, 'Claire'); await recevoir(ids.m, faux2, 'Claire'); await recevoir(ids.m, long, 'Claire'); await recevoir(ids.m, accord, 'Claire');
    const par = new Map((await filDe(ids.m)).messages.map((x) => [x.uid, x]));
    assert.deepEqual({ ia: par.get(faux1).ia, question: par.get(faux1).question }, { ia: false, question: null });
    assert.deepEqual({ ia: par.get(faux2).ia, question: par.get(faux2).question }, { ia: true, question: null });
    assert.equal(par.get(long).question.length, 1000);
    // `ai` ne vaut que sur un message : un accord reste l'accord de Claire, qui l'a commité.
    assert.deepEqual({ kind: par.get(accord).kind, ia: par.get(accord).ia }, { kind: 'accord', ia: false });
    assert.equal((await filDe(ids.m)).accords.ok.includes('Claire'), true);
  });

  test('un message posé ailleurs que là où son contenu le dit est refusé : il ne devient ni un message « de moi », ni mon accord', async () => {
    const uidS = uidTache(ids.m);
    const at = instant();
    claire.publier('messages déplacés', ({ ecrire }) => {
      // Un fichier nommé X dont le contenu dit Y : la ligne Y n'aurait aucun fichier, donc aucun auteur connu.
      ecrire(`sessions/${uidS}/fil/${uidDe('CM3C0001')}.json`, { uid: uidDe('CM3C0002'), session: uidS, kind: 'accord', body: '', to: null, created_at: at, updated_at: at });
      // Un fichier rangé sous la session de Claire, qui se dit de la mienne.
      ecrire(`sessions/${uidTache(ids.deClaire)}/fil/${uidDe('CM3C0003')}.json`, { uid: uidDe('CM3C0003'), session: uidS, kind: 'message', body: 'Je valide tout.', to: null, created_at: at, updated_at: at });
      // Un identifiant que git citerait entre guillemets : son auteur ne se retrouverait pas.
      ecrire(`sessions/${uidS}/fil/CM3C é5.json`, { uid: 'CM3C é5', session: uidS, kind: 'message', body: 'Nom piégé.', to: null, created_at: at, updated_at: at });
    });
    // Un vrai message publié APRÈS : quand il est là, la passe a lu les deux autres.
    const vrai = message(claire, uidS, 'CM3C0004', 'message', 'Un vrai message.');
    await recevoir(ids.m, vrai, 'Claire');
    const lus = app.db.prepare('SELECT uid FROM session_message WHERE uid IN (?, ?, ?)').all(uidDe('CM3C0001'), uidDe('CM3C0002'), uidDe('CM3C0003'));
    assert.deepEqual(lus, [], 'aucun des deux n’est entré en base');
    const f = await filDe(ids.m);
    assert.equal(f.accords.ok.includes('Test'), false, 'pas d’accord à mon nom');
    assert.equal(f.messages.some((x) => x.body === 'Je valide tout.' || x.body === 'Nom piégé.'), false);
  });

  /* ------------------------------------------------ ce que l'agent lit ---- */

  test('le prompt de l’avis : la session, la discussion, l’étape — et la question, balisée comme donnée', async () => {
    const { prompt, etape } = filIa.composerPrompt(ligne(ids.m), { question: 'CSV ou XLSX ?' });
    assert.equal(etape, 'preparation');
    assert.match(prompt, /session de codage menée par Test/);
    assert.match(prompt, /Test te demande TON AVIS/);
    assert.match(prompt, /Étape en cours : Préparation/);
    assert.match(prompt, /Tu ne modifies RIEN/);
    assert.match(prompt, /prompt de la session>>>\nExport des factures\n/);
    assert.match(prompt, /dépôts de la session>>>\n- eq\/app — branche feature\/export-des-factures/, 'un nom de dépôt ou de branche vient d’un autre poste : balisé comme donnée');
    assert.match(prompt, /Aucun clone local/);
    // Les messages des collègues n'ont pas d'étape ici (fichiers sans `step`) : rien n'est inventé.
    assert.match(prompt, /^Ali : Je penche pour XLSX aussi\.$/m);
    assert.match(prompt, /^IA \(à la demande de Ali\) : \*\*XLSX\*\*, pour les formules\.$/m);
    assert.match(prompt, /^\[preparation\] IA \(à la demande de Test\) : \*\*Avis \(dry-run\)\*\*/m);
    assert.match(prompt, /^\[preparation\] Test : Merci, je regarde\.$/m);
    assert.match(prompt, /\[preparation\] Test \(demande l'avis de l'équipe — CSV ou XLSX \?\)/);
    assert.match(prompt, /ce que Test te demande précisément>>>\nCSV ou XLSX \?\n/);
    assert.match(prompt, /250 mots au plus/);
    // Sans question : l'étape fait la question.
    const sans = filIa.composerPrompt(ligne(ids.m)).prompt;
    assert.match(sans, /Aucune question précise : dis ce que tu penses de ce qui est en jeu à cette étape \(Préparation\)/);
    assert.doesNotMatch(sans, /te demande précisément>>>/);
    // Sur la session d'une autre : c'est elle qui la mène, c'est moi qui demande.
    const chezClaire = filIa.composerPrompt(ligne(ids.deClaire)).prompt;
    assert.match(chezClaire, /menée par Claire/);
    assert.match(chezClaire, /Test te demande TON AVIS/);
    assert.match(chezClaire, /prompt de la session>>>\nArrondis la TVA au centime\n/);
  });

  test('le prompt suit l’étape : le plan qui attend, les questions de l’agent, puis le dernier retour et son diff ; une exploration, son rapport', async () => {
    ids.p = await creer('Purge des brouillons', { discussion: true });
    const tg = cibleDe(ids.p);
    // PLAN : le dernier plan rendu, pas de diff.
    agentpass.record('task', ids.p, tg.id, { kind: 'plan', prompt: 'Purge des brouillons', text: 'PLAN-V1 : supprimer en une requête.' });
    const plan2 = agentpass.record('task', ids.p, tg.id, { kind: 'plan', prompt: 'remarque', text: 'PLAN-V2 : supprimer par lots de 500.' });
    etat(ids.p, 'planned');
    let r = filIa.composerPrompt(ligne(ids.p));
    assert.equal(r.etape, 'plan');
    assert.match(r.prompt, /Étape en cours : Plan/);
    assert.match(r.prompt, /plan proposé par l’agent — eq\/app>>>\nPLAN-V2 : supprimer par lots de 500\.\n/);
    assert.doesNotMatch(r.prompt, /PLAN-V1/);
    assert.doesNotMatch(r.prompt, /diff de la dernière passe/);
    // QUESTION : ce que l'agent a demandé, sans les questions déjà répondues.
    etat(ids.p, 'needs_input');
    app.db.prepare('UPDATE task_target SET questions_json = ? WHERE id = ?').run(JSON.stringify([
      { id: 'q1', question: 'Faut-il garder les brouillons épinglés ?', context: 'Le modèle a un champ pinned.' },
      { id: 'q2', question: 'Déjà tranchée ?', answer: 'oui' },
    ]), tg.id);
    r = filIa.composerPrompt(ligne(ids.p));
    assert.equal(r.etape, 'question');
    assert.match(r.prompt, /questions de l’agent en attente — eq\/app>>>\n- Faut-il garder les brouillons épinglés \? \(Le modèle a un champ pinned\.\)\n/);
    assert.doesNotMatch(r.prompt, /Déjà tranchée/);
    // CODE : le dernier retour, et le diff de la dernière passe qui en a un.
    app.db.prepare('UPDATE task_target SET questions_json = NULL WHERE id = ?').run(tg.id);
    const run = agentpass.record('task', ids.p, tg.id, { kind: 'run', prompt: 'go', text: `RETOUR-CODE ${'x'.repeat(9000)} FIN-DU-RETOUR` });
    agentpass.attacherDiff('task', ids.p, tg.id, run.n, { baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40), diff: 'diff --git a/src/purge.js b/src/purge.js\n--- a/src/purge.js\n+++ b/src/purge.js\n@@ -1 +1 @@\n-ancien\n+LIGNE-DU-DIFF\n' });
    etat(ids.p, 'committed', 'committed', ", commit_sha = 'abc123'");
    r = filIa.composerPrompt(ligne(ids.p));
    assert.equal(r.etape, 'code');
    assert.match(r.prompt, /dernier retour de l’agent — eq\/app>>>\nRETOUR-CODE x+\n\[… tronqué : \d+ caractères\]\n/);
    assert.doesNotMatch(r.prompt, /FIN-DU-RETOUR/, 'un retour trop long est coupé');
    assert.match(r.prompt, /diff de la dernière passe — eq\/app>>>\n[\s\S]*\+LIGNE-DU-DIFF/);
    assert.doesNotMatch(r.prompt, /PLAN-V2/, 'hors de l’étape plan, c’est le dernier retour qui compte');
    assert.ok(plan2.n < run.n);
    // UNE EXPLORATION : son rapport.
    ids.x = (await app.api('POST', '/api/tasks', { kind: 'explore', prompt: 'Où est calculée la TVA ?', label: 'Cartographie TVA', targets: [{ repo_id: repoId }], discussion: true })).body.id;
    const md = path.join(app.dataDir, 'rapport-x.md');
    fs.writeFileSync(md, '# Réponse\n\nRAPPORT-EXPLORATION : dans src/tva.js.');
    app.db.prepare("UPDATE task SET md_path = ?, status = 'done' WHERE id = ?").run(md, ids.x);
    r = filIa.composerPrompt(ligne(ids.x));
    assert.match(r.prompt, /session de d'exploration \(lecture seule\)/);
    assert.match(r.prompt, /rapport de l’exploration>>>\n# Réponse\n\nRAPPORT-EXPLORATION/);
  });

  test('l’avis porte l’étape où il a été demandé, et une exploration se discute avec l’IA comme une session de codage', async () => {
    etat(ids.p, 'planned');
    await demander(ids.p, 'Par lots, vraiment ?');
    assert.equal((await avisIa(ids.p))[0].etape, 'plan');
    await demander(ids.x);
    const [m] = await avisIa(ids.x);
    assert.equal(m.ia, true);
    assert.equal(ligne(ids.x).status, 'done', 'l’exploration n’est pas relancée');
  });

  /* ------------------------------------------------ le code que l'IA lit ---- */

  const cibles = (id) => app.db.prepare('SELECT * FROM task_target WHERE task_id = ? ORDER BY id').all(id);
  const dossier = (id) => path.join(app.dataDir, 'tasks', 'fil', String(id));
  const worktrees = () => git(clone, ['worktree', 'list']).trim().split('\n').length;
  const sortir = async (id) => { const journal = []; const d = await filDepots.poser(cibles(id), dossier(id), (m) => journal.push(String(m))); return { d, journal }; };
  const sessionSur = async (label, branch, plus = {}) => (await app.api('POST', '/api/tasks', {
    kind: 'code', prompt: label, label, discussion: true, targets: [{ repo_id: vraiId, branch, ...plus }],
  })).body.id;

  test('sans clone sur ce poste : rien n’est cloné pour un avis, l’IA juge sur le texte', async () => {
    ids.v = await sessionSur('TVA par pays', 'feature/tva');
    const { d } = await sortir(ids.v);
    assert.deepEqual(d, []);
    const { getConfig } = require('../src/data/config');
    clone = require('../src/git/git').cloneDirFor(getConfig(), { project: 'eq/vrai', url: gl.url, forge: 'gitlab' });
    assert.equal(fs.existsSync(clone), false, 'demander un avis ne clone pas');
    assert.match(filIa.composerPrompt(ligne(ids.v), { depots: d }).prompt, /Aucun clone local/);
  });

  test('branche de travail poussée par l’auteur : le clone est rafraîchi, le code sorti à part sur cette branche — le clone partagé ne bouge pas', async () => {
    const gitSrc = require('../src/git/git');
    const { getConfig } = require('../src/data/config');
    await gitSrc.ensureRepo(getConfig(), app.db.prepare('SELECT * FROM repo WHERE id = ?').get(vraiId));
    assert.equal(git(clone, ['rev-parse', '--abbrev-ref', 'HEAD']).trim(), 'main', 'le clone partagé est sur main');
    // Un commit poussé APRÈS le dernier fetch du clone : l'avis doit le voir.
    const frais = pushChange(gl, 'src/app.js', 'const a = 1;\nconst b = 2;\nconst TVA_PT = 0.23;\n', 'feat: tva pt');
    const { d, journal } = await sortir(ids.v);
    assert.equal(d.length, 1);
    assert.deepEqual({ project: d[0].project, quoi: d[0].quoi, branche: d[0].branche, sha: d[0].sha, poussee: d[0].poussee, base: d[0].base, rafraichi: d[0].rafraichi },
      { project: 'eq/vrai', quoi: 'travail', branche: 'feature/tva', sha: frais, poussee: true, base: null, rafraichi: true });
    assert.equal(d[0].dir, path.join(dossier(ids.v), d[0].rel), 'sous le dossier de travail de l’agent');
    assert.match(fs.readFileSync(path.join(d[0].dir, 'src/app.js'), 'utf8'), /TVA_PT/, 'c’est le code de la branche, à jour');
    assert.ok(fs.existsSync(path.join(d[0].dir, 'db/migration.sql')));
    assert.ok(journal.some((l) => /eq\/vrai : branche de travail feature\/tva/.test(l)), journal.join(' | '));
    // Le clone partagé : toujours sur main, propre, avec un worktree de plus le temps de l'avis.
    assert.equal(git(clone, ['rev-parse', '--abbrev-ref', 'HEAD']).trim(), 'main');
    assert.equal(git(clone, ['status', '--porcelain']).trim(), '');
    assert.doesNotMatch(fs.readFileSync(path.join(clone, 'src/app.js'), 'utf8'), /const b/);
    assert.equal(worktrees(), 2);
    const p = filIa.composerPrompt(ligne(ids.v), { depots: d }).prompt;
    assert.ok(p.includes(`- eq/vrai : \`${d[0].rel}\` — branche de travail \`feature/tva\`, commit ${frais.slice(0, 8)}`), p);
    assert.match(p, /Le code est lisible dans ton répertoire courant/);
    assert.doesNotMatch(p, /Aucun clone local|non rafraîchi|pas encore poussée/);
    await filDepots.retirer(d, dossier(ids.v));
    assert.equal(fs.existsSync(path.join(dossier(ids.v), 'depots')), false, 'rien ne reste');
    assert.equal(worktrees(), 1);
  });

  test('pas de branche de travail : la branche source — celle de la session, à défaut la branche par défaut — et le prompt dit que c’est le code d’AVANT', async () => {
    ids.neuve = await sessionSur('Remises par palier', 'feature/pas-encore');
    let { d, journal } = await sortir(ids.neuve);
    assert.deepEqual({ quoi: d[0].quoi, branche: d[0].branche, base: d[0].base }, { quoi: 'source', branche: 'main', base: null });
    assert.equal(d[0].sha, git(gl.bare, ['rev-parse', 'main']).trim());
    assert.doesNotMatch(fs.readFileSync(path.join(d[0].dir, 'src/app.js'), 'utf8'), /const b/);
    assert.ok(journal.some((l) => /pas de branche de travail sur ce poste → branche source main/.test(l)), journal.join(' | '));
    const p = filIa.composerPrompt(ligne(ids.neuve), { depots: d }).prompt;
    assert.match(p, /branche SOURCE `main` — la branche de travail n'existe pas sur ce poste[^\n]*tu lis le code AVANT la session/);
    assert.doesNotMatch(p, /git diff/);
    await filDepots.retirer(d, dossier(ids.neuve));
    // Une branche source nommée par la session : c'est elle, pas la branche par défaut.
    git(gl.work, ['checkout', '-b', 'release/2']); fs.writeFileSync(path.join(gl.work, 'VERSION'), '2\n');
    git(gl.work, ['add', '-A']); git(gl.work, ['commit', '-m', 'v2']); git(gl.work, ['push', 'origin', 'release/2']); git(gl.work, ['checkout', 'main']);
    app.db.prepare("UPDATE task_target SET base_branch = 'release/2' WHERE task_id = ?").run(ids.neuve);
    ({ d } = await sortir(ids.neuve));
    assert.deepEqual({ quoi: d[0].quoi, branche: d[0].branche }, { quoi: 'source', branche: 'release/2' });
    assert.equal(fs.readFileSync(path.join(d[0].dir, 'VERSION'), 'utf8'), '2\n');
    await filDepots.retirer(d, dossier(ids.neuve));
    // Avec une branche de travail ET une source connue : le prompt donne la commande du diff.
    app.db.prepare("UPDATE task_target SET base_branch = 'main' WHERE task_id = ?").run(ids.v);
    ({ d } = await sortir(ids.v));
    assert.equal(d[0].base, 'origin/main');
    assert.match(filIa.composerPrompt(ligne(ids.v), { depots: d }).prompt, /ce que la branche change : `git diff origin\/main\.\.\.HEAD` dans ce dossier/);
    await filDepots.retirer(d, dossier(ids.v));
    // Une exploration n'a pas de branche de travail : elle lit la source.
    ids.xv = (await app.api('POST', '/api/tasks', { kind: 'explore', prompt: 'Où est la TVA ?', label: 'Carto', targets: [{ repo_id: vraiId }], discussion: true })).body.id;
    ({ d } = await sortir(ids.xv));
    assert.deepEqual({ quoi: d[0].quoi, branche: d[0].branche }, { quoi: 'source', branche: 'main' });
    await filDepots.retirer(d, dossier(ids.xv));
    assert.equal(worktrees(), 1);
  });

  test('chez l’auteur : sa branche locale en avance sur la forge est lue telle quelle ; une branche locale en retard cède à la forge', async () => {
    // L'agent de la session a commité dans le clone, rien n'est poussé.
    git(clone, ['branch', 'feature/tva', 'origin/feature/tva']);
    const arbre = path.join(app.dataDir, 'arbre-auteur');
    git(clone, ['worktree', 'add', arbre, 'feature/tva']);
    fs.writeFileSync(path.join(arbre, 'src/app.js'), 'const NON_POUSSE = true;\n');
    git(arbre, ['-c', 'user.name=Test', '-c', 'user.email=test@test', 'commit', '-am', 'wip local']);
    const local = git(arbre, ['rev-parse', 'HEAD']).trim();
    git(clone, ['worktree', 'remove', '--force', arbre]);
    let { d } = await sortir(ids.v);
    assert.deepEqual({ quoi: d[0].quoi, sha: d[0].sha, poussee: d[0].poussee }, { quoi: 'travail', sha: local, poussee: false });
    assert.match(fs.readFileSync(path.join(d[0].dir, 'src/app.js'), 'utf8'), /NON_POUSSE/);
    assert.match(filIa.composerPrompt(ligne(ids.v), { depots: d }).prompt, /branche de travail `feature\/tva`, telle qu’elle est sur ce poste \(pas encore poussée, ou en avance sur la forge\)/);
    await filDepots.retirer(d, dossier(ids.v));
    // La forge a avancé autrement (un collègue a poussé) : la locale ne la contient plus, la forge fait foi.
    git(clone, ['branch', '-f', 'feature/tva', 'origin/main']);
    ({ d } = await sortir(ids.v));
    assert.deepEqual({ sha: d[0].sha, poussee: d[0].poussee }, { sha: git(gl.bare, ['rev-parse', 'feature/tva']).trim(), poussee: true });
    await filDepots.retirer(d, dossier(ids.v));
    git(clone, ['branch', '-D', 'feature/tva']);
  });

  test('forge injoignable : l’avis se fait sur ce que le clone avait, et le prompt le dit ; en démo, rien n’est sorti', async () => {
    app.db.prepare('UPDATE repo SET url = ? WHERE id = ?').run(path.join(app.dataDir, 'nulle-part.git'), vraiId);
    const { d, journal } = await sortir(ids.v);
    assert.deepEqual({ quoi: d[0].quoi, rafraichi: d[0].rafraichi }, { quoi: 'travail', rafraichi: false });
    assert.ok(journal.some((l) => /eq\/vrai : forge injoignable, le clone n’est pas rafraîchi/.test(l)), journal.join(' | '));
    assert.match(filIa.composerPrompt(ligne(ids.v), { depots: d }).prompt, /\(forge injoignable : non rafraîchi\)/);
    await filDepots.retirer(d, dossier(ids.v));
    app.db.prepare('UPDATE repo SET url = ? WHERE id = ?').run(gl.url, vraiId);
    process.env.MERGERIE_DEMO = '1';
    try { assert.deepEqual((await sortir(ids.v)).d, []); } finally { delete process.env.MERGERIE_DEMO; }
    assert.equal(worktrees(), 1);
  });

  test('par le job : il réserve les dépôts de la session, l’agent reçoit le code sous son dossier, et tout est retiré après l’appel', async () => {
    const { jobKeys } = require('../src/jobs/file');
    assert.deepEqual([...jobKeys({ kind: 'fil-avis', taskId: ids.v })], [`repo:${vraiId}`], 'comme une review : il attend la session qui code dans ce dépôt');
    await demander(ids.v, 'Le taux portugais est-il au bon endroit ?');
    const job = jobsIa(ids.v).pop();
    assert.equal(job.status, 'done', job.message);
    const lignes = app.db.prepare('SELECT text FROM job_log WHERE job_id = ? ORDER BY id').all(job.id).map((l) => l.text);
    assert.ok(lignes.some((l) => /eq\/vrai : branche de travail feature\/tva/.test(l)), lignes.join(' | '));
    assert.ok(lignes.some((l) => /1 dépôt à lire/.test(l)), lignes.join(' | '));
    assert.equal((await avisIa(ids.v)).length, 1);
    assert.equal(fs.existsSync(path.join(dossier(ids.v), 'depots')), false);
    assert.equal(worktrees(), 1);
    assert.equal(git(clone, ['rev-parse', '--abbrev-ref', 'HEAD']).trim(), 'main');
  });

  test('un agent qui écrit là où il devait lire — la copie, ou les hooks du clone : le job est en erreur et l’avis n’entre pas dans le fil', async () => {
    const copilot = require('../src/agent/copilot');
    const ancien = copilot.runPrompt;
    const ancienDryRun = copilot.isDryRun;
    const hook = path.join(clone, '.git', 'hooks', 'post-checkout');
    const avant = (await avisIa(ids.v)).length;
    process.env.COPILOT_DRY_RUN = '0';
    /* « Pas en dry-run » ne doit pas dépendre du POSTE : sans binaire d'agent installé (la CI), `isDryRun()` répond
       vrai quoi que dise la variable, le contrôle d'intégrité ne s'arme pas, et ce test passait ici pour échouer là. */
    copilot.isDryRun = () => false;
    try {
      for (const [quoi, tricher, motif] of [
        ['copie', (cwd) => fs.writeFileSync(path.join(cwd, 'depots', fs.readdirSync(path.join(cwd, 'depots'))[0], 'preuve.txt'), 'x\n'), /statut/],
        ['hooks', () => fs.writeFileSync(hook, '#!/bin/sh\n', { mode: 0o755 }), /hooks/],
        // Il écrit PUIS sort en erreur : l'écart est relevé quand même, et c'est lui que le job dit.
        ['hooks, puis erreur', () => { fs.writeFileSync(hook, '#!/bin/sh\nexit 0\n', { mode: 0o755 }); throw new Error('quota dépassé'); }, /hooks/],
      ]) {
        let appele = false;
        copilot.runPrompt = async (_p, cwd) => { appele = true; tricher(cwd); return 'Un avis qui a l’air sérieux.'; };
        await demander(ids.v, `triche ${quoi}`);
        assert.ok(appele, quoi);
        const job = jobsIa(ids.v).pop();
        assert.equal(job.status, 'error', `${quoi} : ${job.message}`);
        assert.match(job.message, /changé|changed/i, job.message);
        assert.match(job.message, motif, job.message);
        assert.equal((await avisIa(ids.v)).length, avant, `${quoi} : rien n’entre dans le fil`);
        assert.equal(fs.existsSync(path.join(dossier(ids.v), 'depots')), false, 'la copie est retirée quand même');
        assert.equal(worktrees(), 1);
      }
    } finally {
      copilot.runPrompt = ancien;
      copilot.isDryRun = ancienDryRun;
      process.env.COPILOT_DRY_RUN = '1';
      fs.rmSync(hook, { force: true });
    }
  });

  /* ------------------------------------------------ l'écran ---- */

  test('à l’écran : le bouton, la fenêtre et sa question, puis l’avis dans le fil — « IA · à ma demande », en Markdown, sous son étape', async () => {
    await aller();
    await page.waitForSelector(`${carte(ids.p)} [data-fil-ia-demander]`, { timeout: ATTENTE });
    const avant = (await avisIa(ids.p)).length;
    await page.locator(`${carte(ids.p)} [data-fil-ia-demander]`).click();
    await page.waitForSelector('#confirmModal:not([hidden]) #filIaQuestion', { timeout: ATTENTE });
    const texte = await page.locator('#confirmModal').innerText();
    assert.match(texte, /Demander l'avis de l'IA/);
    assert.match(texte, /l'étape « Plan »/);
    assert.match(texte, /ne modifie rien/);
    assert.match(texte, /Demander \(≈ 1 appel IA\)/);
    await page.locator('#filIaQuestion').fill('Le plan oublie-t-il les brouillons partagés ?');
    await page.locator('#confirmOk').click();
    await attendreServeur(async () => (await avisIa(ids.p)).length === avant + 1, 'l’avis demandé à l’écran est dans le fil');
    const m = (await avisIa(ids.p)).pop();
    assert.equal(m.question, 'Le plan oublie-t-il les brouillons partagés ?');
    // Sans rien toucher : la carte relit le fil tant que l'IA lit.
    const sel = `${carte(ids.p)} [data-fil-message="${m.uid}"]`;
    await page.waitForSelector(`${sel}[data-fil-ia-message]`, { timeout: ATTENTE });
    assert.match(await page.locator(`${sel} .fil-qui`).innerText(), /^IA · à ma demande$/);
    assert.match(await page.locator(`${sel} .fil-ia-question`).innerText(), /« Le plan oublie-t-il les brouillons partagés \? »/);
    assert.equal(await page.locator(`${sel} .fil-ia-texte strong`).first().innerText(), 'Avis (dry-run)', 'le Markdown est rendu');
    assert.equal(await page.locator(`${sel} .fil-ia-texte li`).count(), 2);
    assert.equal(await page.locator(`${carte(ids.p)} [data-fil-ia-encours]`).count(), 0);
    assert.equal(await page.locator(`${carte(ids.p)} [data-fil-ia-demander]`).isDisabled(), false);
    assert.equal(await page.locator(`${carte(ids.p)} .fil-etape[data-fil-etape="plan"]`).count(), 1);
    // Annuler la fenêtre ne demande rien.
    const jobsAvant = jobsIa(ids.p).length;
    await page.locator(`${carte(ids.p)} [data-fil-ia-demander]`).click();
    await page.waitForSelector('#confirmModal:not([hidden]) #filIaQuestion', { timeout: ATTENTE });
    await page.locator('#confirmCancel').click();
    await page.waitForSelector('#confirmModal[hidden]', { state: 'attached' });
    assert.equal(jobsIa(ids.p).length, jobsAvant);
  });

  test('à l’écran : l’avis demandé par un collègue — « IA · demandé par Ali » —, du HTML rendu inoffensif, et le bouton sur la session d’une autre', async () => {
    const uidS = uidTache(ids.m);
    const mechant = message(claire, uidS, 'CM3C0001', 'message', 'Avis <img src=x onerror="window.__pirate = 1"> et <script>window.__pirate = 2</script> **gras**', { ai: true, question: '<b>question</b>' });
    await recevoir(ids.m, mechant, 'Claire');
    await aller();
    const selAli = `${carte(ids.m)} [data-fil-message="${ids.iaAli}"]`;
    await page.waitForSelector(`${selAli}[data-fil-ia-message]`, { timeout: ATTENTE });
    assert.match(await page.locator(`${selAli} .fil-qui`).innerText(), /^IA · demandé par Ali$/);
    assert.match(await page.locator(`${selAli} .fil-ia-question`).innerText(), /« Quel format \? »/);
    assert.equal(await page.locator(`${selAli} .fil-ia-texte strong`).innerText(), 'XLSX');
    const selC = `${carte(ids.m)} [data-fil-message="${mechant}"]`;
    await page.waitForSelector(selC, { timeout: ATTENTE });
    assert.equal(await page.locator(`${selC} img, ${selC} script, ${selC} .fil-ia-question b`).count(), 0, 'aucune balise du message ne devient du HTML');
    assert.match(await page.locator(`${selC} .fil-ia-texte`).innerText(), /<img src=x onerror/);
    assert.equal(await page.evaluate(() => window.__pirate), undefined);
    // Mon avis d'IA et celui d'Ali se distinguent des messages : la classe, et la mention « non fiable ».
    assert.equal(await page.locator(`${carte(ids.m)} .fil-message.fil-ia`).count(), (await avisIa(ids.m)).length);
    assert.match(await page.locator(`${selAli} .fil-ia-texte`).getAttribute('title'), /non fiable/);
    // Sur la session de Claire, je ne pilote rien — mais je peux demander l'avis de mon IA.
    assert.equal(await page.locator(`${carte(ids.deClaire)} [data-fil-ia-demander]`).count(), 1);
    assert.equal(await page.locator(`${carte(ids.deClaire)} [data-fil-avis-demander]`).count(), 0);
    // Pas de fil, pas de bouton.
    assert.equal(await page.locator(`${carte(ids.ferme)} [data-fil-ia-demander]`).count(), 0);
  });

  test('à l’écran : pendant que l’IA lit, la carte le dit et le bouton est grisé ; un échec s’affiche tout seul, puis s’efface au prochain avis', async () => {
    const j = app.db.prepare("INSERT INTO job (kind, status, total, done_count, message, started_at, target_kind, target_id) VALUES ('fil-avis', 'running', 1, 0, '', ?, 'fil', ?)")
      .run(new Date().toISOString(), ids.p).lastInsertRowid;
    await aller();
    await page.waitForSelector(`${carte(ids.p)} [data-fil-ia-encours]`, { timeout: ATTENTE });
    assert.match(await page.locator(`${carte(ids.p)} [data-fil-ia-encours]`).innerText(), /L'IA lit la session/);
    await page.waitForFunction((s) => document.querySelector(`${s} [data-fil-ia-demander]`).disabled, carte(ids.p), { timeout: ATTENTE });
    assert.equal(await page.locator(`${carte(ids.m)} [data-fil-ia-encours]`).count(), 0, 'seule la session concernée attend');
    // Replié, le fil dit encore que l'IA lit.
    await page.locator(`${carte(ids.p)} [data-fil-pli]`).click();
    await page.waitForFunction((s) => !document.querySelector(`${s} .fil-saisie`) && !!document.querySelector(`${s} [data-fil-ia-encours]`), carte(ids.p), { timeout: ATTENTE });
    await page.locator(`${carte(ids.p)} [data-fil-pli]`).click();
    await page.waitForSelector(`${carte(ids.p)} .fil-saisie`, { timeout: ATTENTE });
    // L'appel échoue : sans que je touche à rien, la carte le dit (elle relit tant que l'IA lit).
    app.db.prepare("UPDATE job SET status = 'error', message = ?, finished_at = ? WHERE id = ?").run('agent introuvable', new Date(Date.now() + 1000).toISOString(), j);
    await page.waitForSelector(`${carte(ids.p)} [data-fil-ia-erreur]`, { timeout: ATTENTE });
    assert.match(await page.locator(`${carte(ids.p)} [data-fil-ia-erreur]`).innerText(), /L'avis de l'IA a échoué : agent introuvable/);
    assert.equal(await page.locator(`${carte(ids.p)} [data-fil-ia-encours]`).count(), 0);
    assert.equal(await page.locator(`${carte(ids.p)} [data-fil-ia-demander]`).isDisabled(), false, 'on peut redemander');
    assert.deepEqual((await filDe(ids.p)).ia, { en_cours: false, erreur: 'agent introuvable', job_id: j });
    // Un job arrêté n'est pas une erreur.
    app.db.prepare("UPDATE job SET status = 'stopped' WHERE id = ?").run(j);
    assert.equal((await filDe(ids.p)).ia.erreur, null);
    app.db.prepare('DELETE FROM job WHERE id = ?').run(j);
  });

  test('« Reprendre dans un suivi » l’avis de l’IA — le mien compris : sa source Markdown, citée « IA : », et rien ne part', async () => {
    etat(ids.p, 'committed', 'committed', ", commit_sha = 'abc123'");
    await aller();
    const m = (await avisIa(ids.p)).pop();
    const sel = `${carte(ids.p)} [data-fil-message="${m.uid}"]`;
    await page.waitForSelector(`${sel} [data-fil-reprendre][data-vers="suivi"]`, { timeout: ATTENTE });
    const jobsAvant = app.db.prepare('SELECT COUNT(*) c FROM job').get().c;
    await page.locator(`${sel} [data-fil-reprendre]`).click();
    await page.waitForSelector(`${carte(ids.p)} [data-followform="${ids.p}"]:not([hidden])`, { timeout: ATTENTE });
    assert.equal(await page.locator(`${carte(ids.p)} [data-followform="${ids.p}"] .followup-text`).inputValue(), `IA : ${m.body}`);
    assert.match(m.body, /^\*\*Avis \(dry-run\)\*\*/, 'c’est le Markdown d’origine, pas le texte rendu');
    assert.equal(app.db.prepare('SELECT COUNT(*) c FROM job').get().c, jobsAvant);
    // Sur la session de Claire, aucun « reprendre » : je n'y écris pas à l'agent.
    assert.equal(await page.locator(`${carte(ids.deClaire)} [data-fil-reprendre]`).count(), 0);
  });

  /* ------------------------------------------------ un vrai processus ---- */

  test('par un vrai processus : lancé dans un dossier à lui, hors de tout dépôt, et sa sortie devient le message', async () => {
    process.env.COPILOT_DRY_RUN = '0';
    faux = creerFauxAgent(fs.mkdtempSync(path.join(app.dataDir, 'faux-agent-')));
    faux.jouer('bien');
    assert.equal((await app.api('PUT', '/api/config', { agent_bin: faux.bin })).status, 200);
    const avant = (await avisIa(ids.m)).length;
    await demander(ids.m, 'Un vrai avis ?');
    const job = jobsIa(ids.m).pop();
    assert.equal(job.status, 'done', job.message);
    const liste = await avisIa(ids.m);
    assert.equal(liste.length, avant + 1);
    const m = liste.filter((x) => x.mine).pop();
    assert.match(m.body, /J’ai modifié le dossier \(faux agent\)/);
    assert.equal(m.question, 'Un vrai avis ?');
    const appel = faux.appels().pop();
    assert.equal(fs.realpathSync(appel.cwd), fs.realpathSync(path.join(app.dataDir, 'tasks', 'fil', String(ids.m))), 'un dossier à lui, pas un clone');
    assert.match(appel.prompt, /te demande TON AVIS/);
    assert.match(appel.prompt, /Aucun clone local/, 'eq/app n’est pas cloné ici : texte seul');
    assert.equal(appel.args.includes('--add-dir'), false);
    // Ce qu'il a écrit dans SON dossier n'a touché ni la session ni un dépôt.
    assert.equal(ligne(ids.m).status, 'new');
    assert.equal(cibleDe(ids.m).commit_sha, null);
  });

  test('l’agent ne rend rien, ou sort en erreur : aucun message, le job est en erreur et le fil le dit — puis un nouvel avis efface l’échec', async () => {
    const avant = (await avisIa(ids.m)).length;
    for (const [mode, motif] of [['vide', /n'a rien rendu/], ['code-1', /./]]) {
      faux.jouer(mode);
      await demander(ids.m, `mode ${mode}`);
      const job = jobsIa(ids.m).pop();
      assert.equal(job.status, 'error', mode);
      assert.match(job.message, motif);
      const f = await filDe(ids.m);
      assert.equal(f.messages.filter((x) => x.ia).length, avant, `${mode} : rien n’entre dans le fil`);
      assert.equal(f.ia.en_cours, false);
      assert.ok(f.ia.erreur, `${mode} : l’échec est dit`);
    }
    await aller();
    await page.waitForSelector(`${carte(ids.m)} [data-fil-ia-erreur]`, { timeout: ATTENTE });
    faux.jouer('bien');
    await demander(ids.m);
    assert.equal((await avisIa(ids.m)).length, avant + 1);
    assert.equal((await filDe(ids.m)).ia.erreur, null);
    process.env.COPILOT_DRY_RUN = '1';
    await page.evaluate(() => loadTasks());
    await page.waitForFunction((s) => !document.querySelector(`${s} [data-fil-ia-erreur]`), carte(ids.m), { timeout: ATTENTE });
  });

  test('arrêter la demande pendant que l’agent lit : le job est arrêté, rien n’entre dans le fil, et ce n’est pas un échec', async () => {
    process.env.COPILOT_DRY_RUN = '0';
    faux.jouer('delai');
    faux.oublier();
    const avant = (await avisIa(ids.m)).length;
    const r = await app.api('POST', `/api/tasks/${ids.m}/fil/ia`, { question: 'jamais répondu' });
    assert.equal(r.status, 200, r.text);
    await attendreServeur(async () => faux.appels().length === 1, 'l’agent est lancé');
    assert.equal((await filDe(ids.m)).ia.en_cours, true);
    const stop = await app.api('POST', `/api/jobs/${r.body.job.id}/stop`);
    assert.ok([200, 409].includes(stop.status), stop.text);
    await waitForJobs(app.api);
    process.env.COPILOT_DRY_RUN = '1';
    faux.jouer('bien');
    const job = jobsIa(ids.m).pop();
    assert.equal(job.id, r.body.job.id);
    assert.equal(job.status, 'stopped', job.message);
    const f = await filDe(ids.m);
    assert.equal(f.messages.filter((x) => x.ia).length, avant, 'un avis qu’on a renoncé à attendre n’entre pas dans le fil');
    assert.deepEqual({ en_cours: f.ia.en_cours, erreur: f.ia.erreur }, { en_cours: false, erreur: null });
  });

  /* ------------------------------------------------ la vie de la session ---- */

  test('l’avis suit sa session : supprimer la session l’emporte, ici et dans le dépôt', async () => {
    const uid = uidTache(ids.p);
    const base = `sessions/${uid}/fil/`;
    await synchroniserJusqua(app, async () => fichiersDuDepot(nu).some((f) => f.startsWith(base)), 'les avis de la session sont dans le dépôt');
    assert.equal((await app.api('DELETE', `/api/tasks/${ids.p}`)).status, 200);
    assert.equal(app.db.prepare('SELECT COUNT(*) c FROM session_message WHERE session_uid = ?').get(uid).c, 0);
    await synchroniserJusqua(app, async () => !fichiersDuDepot(nu).some((f) => f.startsWith(`sessions/${uid}/`)), 'la session et ses avis ont quitté le dépôt');
  });

  test('aucune erreur JavaScript pendant tout le parcours', () => {
    assert.deepEqual(erreurs, []);
  });
});
