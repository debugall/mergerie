'use strict';
/* LA SESSION D'ÉQUIPE (`session-equipe.md`, lot 1) — discuter autour d'une session, du prompt au lancement.
 *
 *   — « En discuter avec l'équipe » à la création : la session naît partagée, son fil ouvert, et n'est PAS lancée ;
 *   — le fil : j'écris depuis la carte, Claire écrit depuis son poste, chacun voit l'autre avec son nom ;
 *   — les accords : « c'est bon pour moi », périmés dès que le prompt change, et qui n'empêchent jamais de lancer ;
 *   — « Ouvrir la discussion » sur une session existante ; « Demander à un collègue » qui se répond DANS le fil ;
 *   — après une reprise : la ligne dans le fil d'origine, « Laisser la main », « Reprendre la main ».
 *
 * Claire est celle de `helpers/partage.js` : un clone, des fichiers au format du dépôt, un commit à son nom, un push.
 * Un seul `startApp()`. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  startApp, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR, attendreServeur, waitForJobs,
} = require('./helpers/app');
const { creerDepotNu, collegue, contenuDuDepot, fichiersDuDepot, synchroniserJusqua, uidDe } = require('./helpers/partage');
const { ongletSessions } = require('./helpers/devia');

const { dispo } = navigateurDispo();
const ATTENTE = 20000;

describe('Session d’équipe · le fil, les accords, la demande d’avis, laisser la main', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let nav; let page; let racine; let nu; let claire; let repoId;
  const erreurs = [];
  const ids = {};

  const tache = async (id) => ((await app.api('GET', '/api/tasks')).body || []).find((x) => x.id === id);
  const ligne = (id) => app.db.prepare('SELECT * FROM task WHERE id = ?').get(id);
  const uidTache = (id) => ligne(id).uid;
  const idParUid = (uid) => (app.db.prepare('SELECT id FROM task WHERE uid = ?').get(uid) || {}).id;
  const fichierDe = (id) => `sessions/${uidTache(id)}/session.json`;
  const filDe = async (id) => (await app.api('GET', `/api/tasks/${id}/fil`)).body;
  const attentes = async () => (await app.api('GET', '/api/brief?leger=1')).body.sessions || [];
  const carte = (id) => `#taskList .card[data-task="${id}"]`;
  const enQuestion = (id) => {
    app.db.prepare("UPDATE task SET status = 'needs_input', updated_at = ? WHERE id = ?").run(new Date().toISOString(), id);
    app.db.prepare("UPDATE task_target SET status = 'needs_input', questions_json = ? WHERE task_id = ?")
      .run(JSON.stringify([{ id: 'q1', question: 'Les paliers se cumulent-ils ?' }]), id);
  };
  // Un message de Claire dans le fil d'une session : le fichier que son Mergerie écrirait, commité à son nom.
  const messageDeClaire = (sessionUid, suffixe, kind, body = '', to = null) => {
    const uid = uidDe(suffixe);
    const at = new Date().toISOString();
    claire.publier(`message ${suffixe}`, ({ ecrire }) => {
      ecrire(`sessions/${sessionUid}/fil/${uid}.json`, { uid, session: sessionUid, kind, body, to, created_at: at, updated_at: at });
    });
    return uid;
  };
  const recevoir = async (id, uidMessage) => synchroniserJusqua(app, async () => {
    const m = (await filDe(id)).messages.find((x) => x.uid === uidMessage);
    return !!m && m.author === 'Claire';
  }, `le message ${uidMessage} de Claire est arrivé`);
  const fermerModales = () => page.evaluate(() => document.querySelectorAll('.modal:not([hidden])').forEach((m) => { m.hidden = true; }));
  const allerCodage = async () => {
    await fermerModales();
    await page.locator('nav button[data-tab="task"]').click();
    await ongletSessions(page, 'code');
    await page.evaluate(() => loadTasks());
  };
  const ouvrirModale = async (kind) => {
    await fermerModales();
    await page.locator('nav button[data-tab="task"]').click();
    await ongletSessions(page, kind);
    await page.locator('#btnNewTask').click();
    await page.waitForSelector('#taskModal:not([hidden])');
    await page.waitForLoadState('networkidle');
  };
  const choisirDepot = async (projet) => {
    await page.waitForSelector('#targetRows .target-row .t-repo-search');
    for (let i = 1; i <= 5; i += 1) {
      await page.locator('#targetRows .target-row').first().locator('.t-repo-search').click();
      try {
        await page.locator('#targetRows .combo-options:not([hidden]) .combo-opt[data-r]', { hasText: projet }).first().click({ timeout: 3000 });
        await page.waitForFunction((p) => document.querySelector('#targetRows .target-row .t-repo-search').value === p, projet, { timeout: 3000 });
        return;
      } catch (e) { if (i === 5) throw e; await page.locator('#taskModalTitle').click(); }
    }
  };

  before(async () => {
    app = await startApp();
    racine = fs.mkdtempSync(path.join(app.dataDir, 'equipe-'));
    nu = creerDepotNu(racine);
    claire = collegue(racine, nu, 'Claire');
    await app.configure({ data_sync_seconds: '600' });
    repoId = (await app.api('POST', '/api/repos', { project: 'eq/app', url: 'https://gitlab.test/eq/app' })).body.id;
    // Une session partagée à moi, pour que Claire en publie une copie : c'est ce qui fait d'elle un poste connu.
    ids.modele = (await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'Modèle', label: 'Modèle', shared: 1, targets: [{ repo_id: repoId, branch: 'feature/modele' }],
    })).body.id;
    /* SANS ÉQUIPE (pas de dépôt de données, donc aucun collègue) : « en discuter » n'a personne à qui parler — la
       session est créée ordinaire, et ouvrir une discussion est refusé. */
    const seul = (await app.api('POST', '/api/tasks', { kind: 'code', prompt: 'Seul', discussion: true, targets: [{ repo_id: repoId, branch: 'feature/seul' }] })).body;
    const ligneSeul = app.db.prepare('SELECT discussion, shared, participants_json FROM task WHERE id = ?').get(seul.id);
    assert.deepEqual({ discussion: ligneSeul.discussion, shared: ligneSeul.shared }, { discussion: 0, shared: 0 });
    assert.equal((await app.api('POST', `/api/tasks/${seul.id}/discussion`, {})).status, 400, 'personne à qui parler');
    assert.equal((await app.api('GET', `/api/tasks/${seul.id}/fil`)).body.ouvert, false);
    await app.api('DELETE', `/api/tasks/${seul.id}`);
    const r = await app.api('POST', '/api/data-sync/attach', { url: nu });
    assert.equal(r.status, 200, r.text);
    await synchroniserJusqua(app, async () => fichiersDuDepot(nu).includes(fichierDe(ids.modele)), 'ma session modèle est dans le dépôt');
    const uid = uidDe('CLSESS01');
    claire.publier('session de Claire', ({ ecrire, lireJson }) => {
      const doc = lireJson(fichierDe(ids.modele));
      doc.uid = uid; doc.label = 'Arrondi de la TVA'; doc.prompt = 'Arrondis la TVA au centime';
      (doc.targets || []).forEach((tg, i) => { tg.uid = uidDe(`CLSESST${i}`); tg.status = 'needs_input'; });
      doc.status = 'needs_input';
      doc.discussion = 1; doc.participants = ['Test'];
      doc.asked = { to: 'Test', by: 'Claire', at: new Date().toISOString(), note: 'tu as écrit le calcul' };
      doc.updated_at = new Date().toISOString();
      ecrire(`sessions/${uid}/session.json`, doc);
    });
    await synchroniserJusqua(app, async () => Boolean(idParUid(uid)), 'la session de Claire est arrivée');
    ids.claire = idParUid(uid);
    await attendreServeur(async () => (await tache(ids.claire)).author === 'Claire', 'elle est reconnue comme celle de Claire');
    assert.deepEqual((await app.api('GET', '/api/equipe/collegues')).body.collegues, ['Claire']);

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

  /* ------------------------------------------------ créer sans lancer ---- */

  test('« En discuter avec l’équipe » : la session naît partagée, son fil ouvert, et n’est pas lancée', async () => {
    // Ni sur une question libre, ni hors dépôt : la case est celle des sessions sur dépôt.
    await ouvrirModale('ask');
    assert.equal(await page.locator('#taskDiscussionRow').isVisible(), false);
    await ouvrirModale('code');
    await page.waitForSelector('#taskDiscussionRow:not([hidden])', { timeout: ATTENTE });
    await choisirDepot('eq/app');
    await page.locator('#targetRows .target-row input.t-branch').first().fill('feature/export-csv');
    await page.locator('#taskForm [name="label"]').fill('Export CSV des factures');
    await page.locator('#taskForm [name="prompt"]').fill('Ajoute un export CSV des factures');
    // LE BOUTON DIT CE QUI VA SE PASSER : coché, rien n'est lancé — et « Créer sans lancer » n'a plus d'objet.
    assert.match(await page.locator('#taskSubmit').innerText(), /Créer et lancer/);
    assert.equal(await page.locator('#taskSubmitOnly').isVisible(), true);
    await page.locator('#taskForm [name="discussion"]').check();
    assert.match(await page.locator('#taskSubmit').innerText(), /Créer et ouvrir la discussion/);
    assert.equal(await page.locator('#taskSubmitOnly').isVisible(), false);
    // … ET LA CASE DE PARTAGE LE DIT AUSSI : cochée, grisée — une discussion suppose une session partagée.
    const partage = page.locator('#taskForm [name="shared"]');
    assert.deepEqual([await partage.isChecked(), await partage.isDisabled()], [true, true]);
    // La raison est dans la bulle ⓘ de la ligne, comme pour toutes les cases — pas dans une infobulle native.
    assert.match(await page.locator('#taskShareRow .hint').getAttribute('data-tip'), /suppose une session partagée/);
    assert.equal(await page.locator('#taskShareRow').getAttribute('title'), null);
    await page.locator('#taskForm [name="discussion"]').uncheck();
    assert.match(await page.locator('#taskSubmit').innerText(), /Créer et lancer/);
    assert.equal(await page.locator('#taskSubmitOnly').isVisible(), true);
    assert.deepEqual([await partage.isChecked(), await partage.isDisabled()], [false, false], 'elle retrouve son état d’avant');
    assert.match(await page.locator('#taskShareRow .hint').getAttribute('data-tip'), /Envoyer cette session/, 'et sa bulle aussi');
    // Aucune case du formulaire sans sa bulle ⓘ.
    assert.deepEqual(await page.locator('#taskForm label:has(input[type="checkbox"])').evaluateAll((ls) => ls
      .filter((l) => l.querySelector('[data-i18n]') && !l.querySelector('.hint')).map((l) => l.textContent.trim())), []);
    // Qui avait déjà choisi de partager garde son choix en décochant la discussion.
    await partage.check();
    await page.locator('#taskForm [name="discussion"]').check();
    await page.locator('#taskForm [name="discussion"]').uncheck();
    assert.deepEqual([await partage.isChecked(), await partage.isDisabled()], [true, false]);
    await partage.uncheck();
    await page.locator('#taskForm [name="discussion"]').check();
    const avant = app.db.prepare('SELECT COUNT(*) c FROM task').get().c;
    const jobsAvant = app.db.prepare('SELECT COUNT(*) c FROM job').get().c;
    await page.locator('#taskSubmit').click();   // « Créer et ouvrir la discussion » : rien ne part
    await page.waitForSelector('#taskModal[hidden]', { state: 'attached', timeout: ATTENTE });
    await attendreServeur(async () => app.db.prepare('SELECT COUNT(*) c FROM task').get().c === avant + 1, 'la session est créée');
    ids.a = app.db.prepare('SELECT id FROM task ORDER BY id DESC LIMIT 1').get().id;
    const t = ligne(ids.a);
    assert.deepEqual({ status: t.status, shared: t.shared, discussion: t.discussion, participants: JSON.parse(t.participants_json) },
      { status: 'new', shared: 1, discussion: 1, participants: ['Claire'] });
    assert.equal(app.db.prepare('SELECT COUNT(*) c FROM job').get().c, jobsAvant, 'aucun job : on s’accorde d’abord');

    // La carte porte le fil, vide, et le compte des accords.
    await page.waitForSelector(`${carte(ids.a)} .task-fil [data-fil-accords="0/1"]`, { timeout: ATTENTE });
    assert.match(await page.locator(`${carte(ids.a)} .task-fil`).innerText(), /Avec Claire · pilotée par moi/);
    assert.equal(await page.locator(`${carte(ids.a)} [data-fil-accord]`).count(), 0, 'l’auteur ne se donne pas son propre accord');

    // …et elle part dans le dépôt avec sa discussion.
    await synchroniserJusqua(app, async () => fichiersDuDepot(nu).includes(fichierDe(ids.a)), 'la session d’équipe est dans le dépôt');
    const doc = JSON.parse(contenuDuDepot(nu, fichierDe(ids.a)));
    assert.deepEqual({ discussion: doc.discussion, participants: doc.participants }, { discussion: 1, participants: ['Claire'] });

    // À l'édition, la case n'est plus là : une session existante ouvre sa discussion depuis sa carte.
    await page.locator(`${carte(ids.a)} [data-tedit]`).click();
    await page.waitForSelector('#taskModal:not([hidden])', { timeout: ATTENTE });
    assert.equal(await page.locator('#taskDiscussionRow').isVisible(), false);
    await fermerModales();
  });

  /* ------------------------------------------------ le fil ---- */

  test('le fil : j’écris depuis la carte, Claire depuis son poste ; la saisie survit au rendu', async () => {
    await allerCodage();
    const champ = page.locator(`${carte(ids.a)} [data-fil-texte]`);
    await champ.fill('Je pars sur un export par mois, ça vous va ?');
    await page.evaluate(() => renderTasks());   // la liste se redessine sans prévenir : ce qu'on tape reste
    assert.equal(await page.locator(`${carte(ids.a)} [data-fil-texte]`).inputValue(), 'Je pars sur un export par mois, ça vous va ?');
    await page.locator(`${carte(ids.a)} [data-fil-envoyer]`).click();
    await attendreServeur(async () => (await filDe(ids.a)).total === 1, 'mon message est au serveur');
    await page.waitForFunction((s) => /Je pars sur un export par mois/.test((document.querySelector(`${s} .fil-messages`) || {}).textContent || '')
      && document.querySelector(`${s} [data-fil-texte]`).value === '', carte(ids.a), { timeout: ATTENTE });
    const mien = (await filDe(ids.a)).messages[0];
    assert.deepEqual({ kind: mien.kind, mine: mien.mine, author: mien.author }, { kind: 'message', mine: true, author: 'Test' });
    await synchroniserJusqua(app, async () => fichiersDuDepot(nu).includes(`sessions/${uidTache(ids.a)}/fil/${mien.uid}.json`), 'mon message est dans le dépôt');

    assert.equal((await app.api('POST', `/api/tasks/${ids.a}/fil`, { kind: 'message', body: '   ' })).status, 400, 'un message vide ne part pas');
    assert.equal((await app.api('POST', `/api/tasks/${ids.a}/fil`, { kind: 'accord' })).status, 400, 'l’auteur n’est pas un participant');

    // Claire répond, puis donne son accord.
    const m1 = messageDeClaire(uidTache(ids.a), 'CLMSG001', 'message', 'Plutôt par trimestre, comme la compta.');
    await recevoir(ids.a, m1);
    const m2 = messageDeClaire(uidTache(ids.a), 'CLMSG002', 'accord');
    await recevoir(ids.a, m2);
    const f = await filDe(ids.a);
    assert.deepEqual(f.accords, { ok: ['Claire'], perimes: [], attendus: [] });
    assert.deepEqual(f.messages.map((x) => [x.kind, x.author]), [['message', 'Test'], ['message', 'Claire'], ['accord', 'Claire']]);

    // « Rafraîchir » sur le fil relit tout : le message de Claire et son accord sont à l'écran.
    await page.locator(`${carte(ids.a)} [data-fil-rafraichir]`).click();
    await page.waitForSelector(`${carte(ids.a)} [data-fil-accords="1/1"]`, { timeout: ATTENTE });
    assert.match(await page.locator(`${carte(ids.a)} .fil-messages`).innerText(), /Claire[\s\S]*Plutôt par trimestre/);
  });

  test('le prompt change : l’accord de Claire est périmé, le fil le dit ; elle le redonne ; lancer n’est jamais bloqué', async () => {
    // Enregistrer sans rien changer ne périme rien.
    assert.equal((await app.api('PUT', `/api/tasks/${ids.a}`, { prompt: 'Ajoute un export CSV des factures' })).status, 200);
    assert.equal(ligne(ids.a).prompt_changed_at, null);

    assert.equal((await app.api('PUT', `/api/tasks/${ids.a}`, { prompt: 'Ajoute un export CSV des factures, par trimestre' })).status, 200);
    let f = await filDe(ids.a);
    assert.ok(f.prompt_changed_at);
    assert.deepEqual(f.accords, { ok: [], perimes: ['Claire'], attendus: ['Claire'] }, 'son accord portait sur l’ancien prompt');
    assert.deepEqual(f.messages.slice(-1).map((x) => [x.kind, x.body, x.mine]), [['prompt', 'prompt', true]]);
    assert.equal(f.messages.find((x) => x.kind === 'accord').perime, true);

    await allerCodage();
    await page.waitForSelector(`${carte(ids.a)} [data-fil-accords="0/1"]`, { timeout: ATTENTE });
    const texte = await page.locator(`${carte(ids.a)} .task-fil`).innerText();
    assert.match(texte, /j.ai modifié le prompt/);
    assert.match(texte, /à redire depuis la modification : Claire/);
    assert.match(texte, /donné avant la dernière modification/);

    const m3 = messageDeClaire(uidTache(ids.a), 'CLMSG003', 'accord');
    await recevoir(ids.a, m3);
    f = await filDe(ids.a);
    assert.deepEqual(f.accords, { ok: ['Claire'], perimes: [], attendus: [] }, 'le dernier accord fait foi');

    // Une session en discussion se lance quand son auteur le décide, accords ou pas.
    await app.api('PUT', `/api/tasks/${ids.a}`, { prompt: 'Ajoute un export CSV des factures, par trimestre, en UTF-8' });
    assert.deepEqual((await filDe(ids.a)).accords.ok, []);
    const lance = await app.api('POST', `/api/tasks/${ids.a}/run`);
    assert.equal(lance.status, 200, lance.text);
    await waitForJobs(app.api);
  });

  /* ------------------------------------------------ une session déjà là ---- */

  test('« Ouvrir la discussion » sur une session existante : elle part, avec ses participants', async () => {
    ids.b = (await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'Paliers de remise', label: 'Paliers de remise', targets: [{ repo_id: repoId, branch: 'feature/paliers' }],
    })).body.id;
    await allerCodage();
    assert.equal(await page.locator(`${carte(ids.claire)} [data-fil-ouvrir]`).count(), 0, 'pas sur la session d’une autre');
    await page.waitForSelector(carte(ids.b), { timeout: ATTENTE });
    assert.equal(await page.locator(`${carte(ids.b)} [data-fil-ouvrir]`).count(), 0, 'ni sur une session privée : on la partage d’abord');
    assert.equal((await app.api('POST', `/api/tasks/${ids.b}/share`, { shared: 1 })).status, 200);
    await page.evaluate(() => loadTasks());
    await page.locator(`${carte(ids.b)} [data-fil-ouvrir]`).click();
    await page.waitForSelector('#confirmModal:not([hidden]) #filParticipants input[value="Claire"]', { timeout: ATTENTE });
    assert.equal(await page.locator('#filParticipants input[value="Claire"]').isChecked(), true, 'toute l’équipe cochée par défaut');
    await page.locator('#confirmOk').click();
    await attendreServeur(async () => ligne(ids.b).discussion === 1, 'la discussion est ouverte');
    assert.deepEqual({ shared: ligne(ids.b).shared, participants: JSON.parse(ligne(ids.b).participants_json) }, { shared: 1, participants: ['Claire'] });
    await page.waitForSelector(`${carte(ids.b)} .task-fil [data-fil-texte]`, { timeout: ATTENTE });
    assert.equal(await page.locator(`${carte(ids.b)} [data-fil-ouvrir]`).count(), 0);

    const refus = await app.api('POST', `/api/tasks/${ids.claire}/discussion`, { participants: ['Claire'] });
    assert.equal(refus.status, 403, 'seul l’auteur ouvre la discussion de sa session');
    assert.equal((await app.api('POST', `/api/tasks/${ids.b}/discussion`, { participants: ['Zoé'] })).status, 400, 'un inconnu n’est pas un participant');
  });

  /* ------------------------------------------------ demander un avis ---- */

  test('« Demander à un collègue » s’inscrit dans le fil ; la personne désignée y répond, et c’est répondu pour elle', async () => {
    // Ma demande : elle ouvre la discussion et s'y inscrit.
    enQuestion(ids.b);
    assert.equal((await app.api('POST', `/api/tasks/${ids.b}/demander`, { a: 'Claire', note: 'le cumul est-il plafonné ?' })).status, 200);
    let f = await filDe(ids.b);
    assert.deepEqual(f.messages.slice(-1).map((x) => [x.kind, x.cible, x.body, x.mine]), [['demande', 'Claire', 'le cumul est-il plafonné ?', true]]);

    // Celle de Claire, qui m'est adressée : en tête de « À faire », avec l'invitation à répondre dans le fil.
    assert.equal((await attentes())[0].task_id, ids.claire);
    await allerCodage();
    await page.waitForSelector(`${carte(ids.claire)} [data-demande="pour-moi"]`, { timeout: ATTENTE });
    assert.match(await page.locator(`${carte(ids.claire)} [data-demande="pour-moi"]`).innerText(), /Claire te demande[\s\S]*Réponds dans la discussion/);

    await page.locator(`${carte(ids.claire)} [data-fil-texte]`).fill('Oui : arrondi au centime, par ligne.');
    await page.locator(`${carte(ids.claire)} [data-fil-envoyer]`).click();
    await attendreServeur(async () => (await filDe(ids.claire)).messages.some((x) => x.mine && /par ligne/.test(x.body)), 'ma réponse est dans le fil de Claire');
    assert.equal((await attentes()).some((x) => x.task_id === ids.claire), false, 'j’ai répondu : elle ne m’attend plus');
    assert.equal(ligne(ids.claire).status, 'needs_input', 'sa session n’est pas touchée : c’est elle qui répond à l’agent');
    const mien = (await filDe(ids.claire)).messages.find((x) => x.mine);
    await synchroniserJusqua(app, async () => fichiersDuDepot(nu).includes(`sessions/${uidTache(ids.claire)}/fil/${mien.uid}.json`), 'ma réponse part dans SON dossier de session');

    // Participant, je peux aussi dire que c'est bon pour moi.
    await page.locator(`${carte(ids.claire)} [data-fil-accord]`).click();
    await attendreServeur(async () => (await filDe(ids.claire)).d_accord === true, 'mon accord est enregistré');
    await page.waitForFunction((s) => !document.querySelector(`${s} [data-fil-accord]`) && /Tu es d.accord/.test(document.querySelector(`${s} .task-fil`).textContent), carte(ids.claire), { timeout: ATTENTE });
    f = await filDe(ids.claire);
    assert.deepEqual(f.accords.ok, ['Test']);
  });

  /* ------------------------------------------------ après une reprise ---- */

  test('Claire reprend ma session : le fil me le dit ; je lui laisse la main, puis je la reprends', async () => {
    assert.equal((await attentes()).some((x) => x.task_id === ids.b), true, 'ma session en question m’attend');
    const m = messageDeClaire(uidTache(ids.b), 'CLREPR01', 'reprise');
    await recevoir(ids.b, m);
    assert.deepEqual((await filDe(ids.b)).repris_par, ['Claire']);
    assert.equal((await app.api('POST', `/api/tasks/${ids.b}/main`, { a: 'Zoé' })).status, 400, 'on ne laisse la main qu’à qui a repris');
    assert.equal((await app.api('POST', `/api/tasks/${ids.claire}/main`, { a: 'Test' })).status, 403, 'pas sur la session d’une autre');

    await allerCodage();
    await page.waitForSelector(`${carte(ids.b)} [data-fil-main-etat="reprise"]`, { timeout: ATTENTE });
    const filB = await page.locator(`${carte(ids.b)} .task-fil`).innerText();
    assert.match(filB, /Aussi reprise par Claire/);
    assert.match(filB, /a repris cette session sur son poste/);
    await page.locator(`${carte(ids.b)} [data-fil-main="Claire"]`).click();
    await attendreServeur(async () => ligne(ids.b).handed_to === 'Claire', 'la main est laissée à Claire');
    assert.equal((await attentes()).some((x) => x.task_id === ids.b), false, 'elle ne compte plus dans « À faire »');
    assert.equal(ligne(ids.b).status, 'needs_input', 'rien n’est fermé d’office');
    await synchroniserJusqua(app, async () => JSON.parse(contenuDuDepot(nu, fichierDe(ids.b))).handed_to === 'Claire', 'le dépôt le dit à l’équipe');

    await page.waitForSelector(`${carte(ids.b)} [data-fil-main-etat="laissee"]`, { timeout: ATTENTE });
    await page.locator(`${carte(ids.b)} [data-fil-main=""]`).click();
    await attendreServeur(async () => ligne(ids.b).handed_to == null, 'je reprends la main');
    assert.equal((await attentes()).some((x) => x.task_id === ids.b), true);

    // La main laissée ne survit pas à l'attente : la session repart, elle s'efface.
    await app.api('POST', `/api/tasks/${ids.b}/main`, { a: 'Claire' });
    app.db.prepare("UPDATE task_target SET status = 'running', questions_json = NULL WHERE task_id = ?").run(ids.b);
    require('../src/session/taskrunner').syncTaskStatus(ids.b);
    assert.deepEqual({ handed_to: ligne(ids.b).handed_to, asked_to: ligne(ids.b).asked_to }, { handed_to: null, asked_to: null });
  });

  /* ------------------------------------------------ les cas limites ---- */

  test('les dépôts changent : le fil dit « dépôts modifiés », les accords sont à redire ; un libellé seul ne périme rien', async () => {
    ids.d = (await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'Cache du panier', label: 'Cache du panier', discussion: true, targets: [{ repo_id: repoId, branch: 'feature/cache' }],
    })).body.id;
    await synchroniserJusqua(app, async () => fichiersDuDepot(nu).includes(fichierDe(ids.d)), 'la session est dans le dépôt');
    const ok = messageDeClaire(uidTache(ids.d), 'CMDEP001', 'accord');
    await recevoir(ids.d, ok);
    assert.deepEqual((await filDe(ids.d)).accords.ok, ['Claire']);
    assert.equal((await app.api('PUT', `/api/tasks/${ids.d}`, { label: 'Cache du panier (v2)' })).status, 200);
    assert.deepEqual((await filDe(ids.d)).accords.ok, ['Claire'], 'renommer n’est pas modifier ce sur quoi on s’est accordé');
    assert.equal((await app.api('PUT', `/api/tasks/${ids.d}`, { targets: [{ repo_id: repoId, branch: 'feature/cache-v2' }] })).status, 200);
    const f = await filDe(ids.d);
    assert.deepEqual(f.accords, { ok: [], perimes: ['Claire'], attendus: ['Claire'] });
    assert.deepEqual(f.messages.slice(-1).map((x) => [x.kind, x.body]), [['prompt', 'depots']]);
    await allerCodage();
    await page.waitForFunction((s) => /j.ai modifié les dépôts/.test((document.querySelector(`${s} .fil-messages`) || {}).textContent || ''), carte(ids.d), { timeout: ATTENTE });
    // Prompt ET dépôts d'un coup : une seule ligne, celle du prompt.
    await app.api('PUT', `/api/tasks/${ids.d}`, { prompt: 'Cache du panier, 5 min', targets: [{ repo_id: repoId, branch: 'feature/cache-v3' }] });
    const g = await filDe(ids.d);
    assert.deepEqual(g.messages.slice(-2).map((x) => [x.kind, x.body]), [['prompt', 'depots'], ['prompt', 'prompt']]);
  });

  test('une exploration se discute aussi, depuis sa fenêtre ; une session hors dépôt, non', async () => {
    await ouvrirModale('local');
    assert.equal(await page.locator('#taskDiscussionRow').isVisible(), false, 'hors dépôt : elle ne quitte pas son poste');
    await ouvrirModale('explore');
    await page.waitForSelector('#taskDiscussionRow:not([hidden])', { timeout: ATTENTE });
    await choisirDepot('eq/app');
    await page.locator('#taskForm [name="prompt"]').fill('Où est calculé le total TTC ?');
    await page.locator('#taskForm [name="discussion"]').check();
    const avant = app.db.prepare('SELECT COUNT(*) c FROM task').get().c;
    const jobsAvant = app.db.prepare('SELECT COUNT(*) c FROM job').get().c;
    await page.locator('#taskSubmit').click();
    await page.waitForSelector('#taskModal[hidden]', { state: 'attached', timeout: ATTENTE });
    await attendreServeur(async () => app.db.prepare('SELECT COUNT(*) c FROM task').get().c === avant + 1, 'l’exploration est créée');
    const t = app.db.prepare('SELECT * FROM task ORDER BY id DESC LIMIT 1').get();
    assert.deepEqual({ kind: t.kind, status: t.status, shared: t.shared, discussion: t.discussion }, { kind: 'explore', status: 'new', shared: 1, discussion: 1 });
    assert.equal(app.db.prepare('SELECT COUNT(*) c FROM job').get().c, jobsAvant, 'pas lancée');
    await page.waitForSelector(`${carte(t.id)} .task-fil [data-fil-texte]`, { timeout: ATTENTE });
    // La case ne reste pas cochée pour la session suivante.
    await ouvrirModale('code');
    assert.equal(await page.locator('#taskForm [name="discussion"]').isChecked(), false);
    // … et la case de partage n'en garde rien : ni cochée, ni grisée.
    assert.deepEqual([await page.locator('#taskForm [name="shared"]').isChecked(), await page.locator('#taskForm [name="shared"]').isDisabled()], [false, false]);
    await fermerModales();
  });

  test('ce qui arrive du dépôt : un message avant sa session, un genre inconnu, un fichier abîmé — rien ne casse', async () => {
    // 1. Le message arrive AVANT la session qu'il commente : il attend, puis s'y range.
    const uidS = uidDe('CSTARD01');
    const orphelin = messageDeClaire(uidS, 'CMTARD01', 'message', 'Écrit avant que la session n’arrive.');
    await synchroniserJusqua(app, async () => !!app.db.prepare('SELECT 1 FROM session_message WHERE uid = ?').get(orphelin), 'le message orphelin est reçu');
    assert.equal(idParUid(uidS), undefined);
    assert.equal((await app.api('GET', '/api/tasks')).status, 200, 'la liste se charge avec un message sans session');
    claire.publier('session tardive', ({ ecrire, lireJson }) => {
      const doc = lireJson(fichierDe(ids.modele));
      doc.uid = uidS; doc.label = 'Arrivée après son message';
      (doc.targets || []).forEach((tg, i) => { tg.uid = uidDe(`CSTARDT${i}`); });
      doc.discussion = 1; doc.participants = ['Test']; doc.updated_at = new Date().toISOString();
      ecrire(`sessions/${uidS}/session.json`, doc);
    });
    await synchroniserJusqua(app, async () => Boolean(idParUid(uidS)), 'la session tardive est arrivée');
    const tard = idParUid(uidS);
    await attendreServeur(async () => (await filDe(tard)).messages.some((x) => x.uid === orphelin && x.author === 'Claire'), 'le message s’est rangé dans son fil');

    // 2. Des fichiers que mon Mergerie n'aurait pas écrits.
    const inconnu = uidDe('CMABIM01'); const long = uidDe('CMABIM02'); const at = new Date().toISOString();
    claire.publier('fichiers abîmés', ({ ecrire }) => {
      const base = `sessions/${uidS}/fil`;
      ecrire(`${base}/${inconnu}.json`, { uid: inconnu, session: uidS, kind: 'vote', body: 'genre inconnu', to: 12, step: 7, created_at: at, updated_at: at });
      ecrire(`${base}/${long}.json`, { uid: long, session: uidS, kind: 'message', body: 'y'.repeat(9000), created_at: at });
      ecrire(`${base}/${uidDe('CMABIM03')}.json`, { session: uidS, kind: 'message', body: 'sans uid', created_at: at });
      ecrire(`${base}/${uidDe('CMABIM04')}.json`, { uid: uidDe('CMABIM04'), session: uidS, kind: 'message', body: 'sans date' });
      ecrire(`${base}/${uidDe('CMABIM05')}.json`, 'pas du json {');
    });
    await synchroniserJusqua(app, async () => (await filDe(tard)).messages.some((x) => x.uid === long), 'les fichiers lisibles sont arrivés');
    const f = await filDe(tard);
    const par = new Map(f.messages.map((x) => [x.uid, x]));
    assert.deepEqual({ kind: par.get(inconnu).kind, cible: par.get(inconnu).cible, etape: par.get(inconnu).etape }, { kind: 'message', cible: null, etape: null }, 'un genre inconnu se lit comme un message');
    assert.equal(par.get(long).body.length, 4000);
    assert.equal(f.messages.some((x) => /sans uid|sans date/.test(x.body)), false, 'sans identifiant ou sans date : ignoré');
    assert.equal(f.total, 3);
    await allerCodage();
    await page.waitForFunction((s) => /genre inconnu/.test((document.querySelector(`${s} .fil-messages`) || {}).textContent || ''), carte(tard), { timeout: ATTENTE });
    // Un message qui porte du HTML s'affiche tel quel, jamais interprété.
    const html = messageDeClaire(uidS, 'CMABIM06', 'message', '<img src=x onerror="window.__pwn=1"> <b>gras</b>');
    await recevoir(tard, html);
    await page.evaluate(() => loadTasks());
    await page.waitForFunction((s) => /<b>gras<\/b>/.test((document.querySelector(`${s} .fil-messages`) || {}).textContent || ''), carte(tard), { timeout: ATTENTE });
    assert.equal(await page.evaluate(() => window.__pwn), undefined);
    assert.equal(await page.locator(`${carte(tard)} .fil-messages img`).count(), 0);
  });

  test('je retire ma demande à Claire : le fil en garde la trace, la session n’est plus adressée', async () => {
    enQuestion(ids.d);
    assert.equal((await app.api('POST', `/api/tasks/${ids.d}/demander`, { a: 'Claire', note: 'TTL de 5 min ?' })).status, 200);
    assert.equal(ligne(ids.d).asked_to, 'Claire');
    assert.equal((await app.api('POST', `/api/tasks/${ids.d}/demander`, { a: '' })).status, 200);
    assert.equal(ligne(ids.d).asked_to, null);
    const f = await filDe(ids.d);
    assert.equal(f.messages.filter((x) => x.kind === 'demande' && x.cible === 'Claire').length, 1, 'ce qui a été dit reste dit');
    assert.equal((await attentes()).some((x) => x.task_id === ids.d), true, 'elle m’attend toujours, moi');
    // Le repli du fil tient à un rechargement de la page.
    await allerCodage();
    await page.locator(`${carte(ids.d)} [data-fil-pli]`).click();
    await page.waitForFunction((s) => !document.querySelector(`${s} [data-fil-texte]`), carte(ids.d), { timeout: ATTENTE });
    await page.reload();
    await page.waitForSelector('nav button[data-tab="task"]');
    await allerCodage();
    await page.waitForSelector(`${carte(ids.d)} [data-fil-pli][aria-expanded="false"]`, { timeout: ATTENTE });
    assert.equal(await page.locator(`${carte(ids.d)} [data-fil-texte]`).count(), 0);
    await page.locator(`${carte(ids.d)} [data-fil-pli]`).click();
    await page.waitForSelector(`${carte(ids.d)} [data-fil-texte]`, { timeout: ATTENTE });
  });

  /* ------------------------------------------------ le fil suit sa session ---- */

  test('ne plus partager retire le fil du dépôt ; supprimer la session supprime ses messages', async () => {
    const uid = uidTache(ids.a);
    const duFil = () => fichiersDuDepot(nu).filter((f) => f.startsWith(`sessions/${uid}/fil/`));
    assert.ok(duFil().length >= 2, 'mes messages y sont');
    assert.equal((await app.api('POST', `/api/tasks/${ids.a}/share`, { shared: 0 })).status, 200);
    await synchroniserJusqua(app, async () => !fichiersDuDepot(nu).includes(`sessions/${uid}/session.json`) && duFil().length === 0,
      'la session et son fil ont quitté le dépôt');
    const miens = app.db.prepare("SELECT uid FROM session_message WHERE session_uid = ?").all(uid).map((r) => r.uid);
    assert.ok(miens.length >= 2);
    assert.equal((await app.api('DELETE', `/api/tasks/${ids.a}`)).status, 200);
    assert.equal(app.db.prepare('SELECT COUNT(*) c FROM session_message WHERE session_uid = ?').get(uid).c, 0);
  });

  test('aucune erreur JavaScript pendant tout le parcours', () => {
    assert.deepEqual(erreurs, []);
  });
});
