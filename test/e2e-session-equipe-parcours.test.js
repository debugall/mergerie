'use strict';
/* LA SESSION D'ÉQUIPE, DE BOUT EN BOUT (`session-equipe.md`, lots 1 à 3) — un parcours, pas des cas isolés.
 *
 * Les trois autres fichiers (`e2e-session-equipe*.test.js`) prouvent chaque geste à part, sur des états posés en
 * base. Celui-ci fait VIVRE une session : de vrais jobs (dry-run) sur un vrai dépôt git, trois intervenants qui
 * écrivent à chaque étape, et à chaque étape tout ce qu'on peut y faire.
 *
 *   A. MA session, que je pilote, avec Claire et Ali :
 *      préparation (propositions, accords, prompt modifié → accords à redire, avis de l'équipe, avis de l'IA)
 *      → lancement → PLAN (avis sur le plan, remarque reprise d'un message, plan révisé, approbation)
 *      → CODE (messages, avis de l'IA sur la branche de travail, suivi repris d'un message)
 *      → MERGE REQUEST (push, MR, avis) → TESTS → REVIEW → reprise par Claire, « laisser la main ».
 *   B. Ma session qui POSE UNE QUESTION : l'équipe répond à l'étape « question », je réponds à l'agent, il code.
 *   C. La session de CLAIRE, où je participe : elle avance d'étape en étape, demande mon avis à chacune ; je
 *      réponds tour à tour par un message, un accord, et (sans effet) par l'IA ; je ne pilote rien.
 *
 * Claire et Ali sont des fichiers au format du dépôt, commités à leur nom (`helpers/partage.js`). Un seul `startApp()`. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  startApp, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR, attendreServeur, waitForJobs, makeRemoteRepo, git,
} = require('./helpers/app');
const { creerDepotNu, collegue, fichiersDuDepot, synchroniserJusqua, uidDe } = require('./helpers/partage');
const { ongletSessions } = require('./helpers/devia');

const { dispo } = navigateurDispo();
const ATTENTE = 20000;

describe('Session d’équipe · le parcours complet, à trois, étape par étape', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let nav; let page; let racine; let nu; let claire; let ali; let gl; let repoId;
  const erreurs = [];
  const ids = {};
  let n = 0;
  let horloge = Date.now();
  const instant = () => { horloge = Math.max(horloge + 1, Date.now()); return new Date(horloge).toISOString(); };

  const ligne = (id) => app.db.prepare('SELECT * FROM task WHERE id = ?').get(id);
  const cible = (id) => app.db.prepare('SELECT * FROM task_target WHERE task_id = ?').get(id);
  const uidTache = (id) => ligne(id).uid;
  const idParUid = (uid) => (app.db.prepare('SELECT id FROM task WHERE uid = ?').get(uid) || {}).id;
  const fichierDe = (id) => `sessions/${uidTache(id)}/session.json`;
  const filDe = async (id) => (await app.api('GET', `/api/tasks/${id}/fil`)).body;
  const attentes = async () => (await app.api('GET', '/api/brief?leger=1')).body.sessions || [];
  const avisPourMoi = async (id) => (await attentes()).find((x) => x.task_id === id && x.genre === 'avis');
  const carte = (id) => `#taskList .card[data-task="${id}"]`;
  const jobsDe = (kind) => app.db.prepare('SELECT COUNT(*) c FROM job WHERE kind = ?').get(kind).c;
  const passes = (id) => app.db.prepare("SELECT kind, prompt FROM agent_pass WHERE scope = 'task' AND task_id = ? ORDER BY n").all(id);
  const ok = (r) => { assert.equal(r.status, 200, r.text); return r.body; };

  /* Un collègue écrit dans le fil : un fichier à son nom, sous l'étape qu'IL voit. Attend que le message soit arrivé. */
  const dire = async (qui, nom, id, kind, body, step, plus = {}) => {
    n += 1;
    const uid = uidDe(`P${String(n).padStart(7, '0')}`);
    const at = instant();
    const sessionUid = uidTache(id);
    qui.publier(`message ${n}`, ({ ecrire }) => {
      ecrire(`sessions/${sessionUid}/fil/${uid}.json`, { uid, session: sessionUid, kind, body, to: null, step, created_at: at, updated_at: at, ...plus });
    });
    await synchroniserJusqua(app, async () => {
      const m = (await filDe(id)).messages.find((x) => x.uid === uid);
      return !!m && m.author === nom;
    }, `le message « ${body || kind} » de ${nom} est arrivé`);
    return uid;
  };
  const ecrire = async (id, body, kind = 'message') => ok(await app.api('POST', `/api/tasks/${id}/fil`, { kind, body }));
  const demanderAvis = async (id, note) => ok(await app.api('POST', `/api/tasks/${id}/avis`, { note }));
  const avisIa = async (id, question) => { ok(await app.api('POST', `/api/tasks/${id}/fil/ia`, { question })); await waitForJobs(app.api); };
  const lancer = async (r) => { ok(r); await waitForJobs(app.api); };
  // Le fil, tel qu'on le relit : qui, quoi, sous quelle étape.
  const recit = async (id) => (await filDe(id)).messages.map((x) => `${x.etape || '?'}|${x.ia ? 'IA/' : ''}${x.mine ? 'moi' : x.author}|${x.kind}${x.kind === 'message' && !x.ia ? `:${x.body}` : ''}`);
  const sessionDe = async (qui, suffixe, patch) => {
    const uid = uidDe(suffixe);
    qui.publier(`session ${suffixe}`, ({ ecrire: e, lireJson }) => {
      const doc = lireJson(fichierDe(ids.modele));
      doc.uid = uid;
      (doc.targets || []).forEach((tg, i) => { tg.uid = uidDe(`${suffixe.slice(0, 6)}T${i}`); });
      doc.updated_at = instant();
      patch(doc);
      e(`sessions/${uid}/session.json`, doc);
    });
    await synchroniserJusqua(app, async () => Boolean(idParUid(uid)), `la session ${suffixe} est arrivée`);
    return idParUid(uid);
  };
  const majSession = async (qui, id, patch, cond, quoi) => {
    const f = fichierDe(id);
    qui.publier(`maj ${quoi}`, ({ ecrire: e, lireJson }) => { const doc = lireJson(f); doc.updated_at = instant(); patch(doc); e(f, doc); });
    await synchroniserJusqua(app, cond, quoi);
  };
  const aller = async () => {
    await page.evaluate(() => document.querySelectorAll('.modal:not([hidden])').forEach((m) => { m.hidden = true; }));
    await page.locator('nav button[data-tab="task"]').click();
    await ongletSessions(page, 'code');
    await page.evaluate(() => loadTasks());
  };
  const titres = (id) => page.locator(`${carte(id)} .fil-messages [data-fil-etape]`).evaluateAll((els) => els.map((e) => e.dataset.filEtape));

  before(async () => {
    app = await startApp();
    racine = fs.mkdtempSync(path.join(app.dataDir, 'equipe-'));
    nu = creerDepotNu(racine);
    claire = collegue(racine, nu, 'Claire');
    ali = collegue(racine, nu, 'Ali');
    gl = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'remote-')), { branch: 'feature/existante' });
    app.state.branches['eq/parcours'] = [{ name: 'main', default: true, protected: false, merged: false, commit: { id: gl.mainSha } }];
    await app.configure({ data_sync_seconds: '600' });
    repoId = (await app.api('POST', '/api/repos', { project: 'eq/parcours', url: gl.url })).body.id;
    ids.modele = (await app.api('POST', '/api/tasks', { kind: 'code', prompt: 'Modele', label: 'Modele', shared: 1, targets: [{ repo_id: repoId, branch: 'feature/modele' }] })).body.id;
    ok(await app.api('POST', '/api/data-sync/attach', { url: nu }));
    await synchroniserJusqua(app, async () => fichiersDuDepot(nu).includes(fichierDe(ids.modele)), 'ma session modèle est dans le dépôt');
    ids.poste1 = await sessionDe(claire, 'CP0AAAAA', (doc) => { doc.label = 'Poste de Claire'; });
    ids.poste2 = await sessionDe(ali, 'AP0AAAAA', (doc) => { doc.label = 'Poste d’Ali'; });
    await attendreServeur(async () => {
      const c = (await app.api('GET', '/api/equipe/collegues')).body.collegues || [];
      return c.includes('Claire') && c.includes('Ali');
    }, 'Claire et Ali sont des collègues connus');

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

  /* ======================================================= A. ma session, du prompt à la merge request ==== */

  test('A1 · préparation : la session naît partagée et non lancée ; propositions, accords, prompt modifié, accords à redire', async () => {
    ids.a = ok(await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'Ajoute un plafond de remise', label: 'Plafond de remise', plan_first: true, discussion: true,
      commit_message: 'PROJ-1 plafond', targets: [{ repo_id: repoId, branch: 'feature/plafond' }],
    })).id;
    assert.deepEqual({ status: ligne(ids.a).status, shared: ligne(ids.a).shared, discussion: ligne(ids.a).discussion }, { status: 'new', shared: 1, discussion: 1 });
    assert.equal(jobsDe('task'), 0, 'en discuter d’abord : rien n’est lancé');
    await synchroniserJusqua(app, async () => fichiersDuDepot(nu).includes(fichierDe(ids.a)), 'la session est chez tout le monde');
    assert.equal((await filDe(ids.a)).etape, 'preparation');

    await dire(claire, 'Claire', ids.a, 'message', 'Précise si le plafond est par pays.', 'preparation');
    await dire(ali, 'Ali', ids.a, 'message', 'Au Portugal il est à 15 %.', 'preparation');
    await ecrire(ids.a, 'Bien vu, je l’ajoute au prompt.');
    await dire(claire, 'Claire', ids.a, 'accord', '', 'preparation');
    let f = await filDe(ids.a);
    assert.deepEqual({ ok: f.accords.ok, attendus: f.accords.attendus }, { ok: ['Claire'], attendus: ['Ali'] });

    // Je modifie le prompt : l'accord de Claire ne vaut plus, le fil le dit.
    ok(await app.api('PUT', `/api/tasks/${ids.a}`, { prompt: 'Ajoute un plafond de remise, par pays (15 % au Portugal)' }));
    f = await filDe(ids.a);
    assert.deepEqual({ ok: f.accords.ok, perimes: f.accords.perimes }, { ok: [], perimes: ['Claire'] });
    assert.equal(f.messages.slice(-1)[0].kind, 'prompt');
    await dire(claire, 'Claire', ids.a, 'accord', 'avec le Portugal', 'preparation');
    await dire(ali, 'Ali', ids.a, 'accord', '', 'preparation');
    f = await filDe(ids.a);
    assert.deepEqual([...f.accords.ok].sort(), ['Ali', 'Claire'], 'tout le monde est d’accord sur le prompt tel qu’il est');
    assert.deepEqual(f.accords.perimes, []);
    assert.equal(ligne(ids.a).status, 'new', 'les accords ne lancent rien : c’est à moi');

    await aller();
    await page.waitForSelector(`${carte(ids.a)} [data-fil-accords="2/2"]`, { timeout: ATTENTE });
    assert.equal(await page.locator(`${carte(ids.a)} .fil-message .fil-perime`).count(), 1, 'le premier accord de Claire est marqué périmé');
  });

  test('A2 · préparation : je demande l’avis de l’équipe, chacun répond ; puis l’avis de l’IA, qui ne compte pour personne', async () => {
    await demanderAvis(ids.a, 'On lance comme ça ?');
    let f = await filDe(ids.a);
    assert.deepEqual({ etape: f.avis.etape, repondu: f.avis.repondu }, { etape: 'preparation', repondu: [] });
    await avisIa(ids.a, 'Le prompt est-il assez précis ?');
    await dire(ali, 'Ali', ids.a, 'message', 'Avis de mon IA…', 'preparation', { ai: true, question: 'Plafond en base ou en dur ?' });
    f = await filDe(ids.a);
    assert.deepEqual(f.avis.repondu, [], 'deux avis d’IA : personne n’a répondu');
    await dire(claire, 'Claire', ids.a, 'message', 'Oui, lance.', 'preparation');
    await dire(ali, 'Ali', ids.a, 'accord', 'go', 'preparation');
    f = await filDe(ids.a);
    assert.deepEqual([...f.avis.repondu].sort(), ['Ali', 'Claire']);
    assert.deepEqual(f.avis.attendus, []);
    ok(await app.api('DELETE', `/api/tasks/${ids.a}/avis`));
    assert.equal((await filDe(ids.a)).avis, null);
    assert.equal(jobsDe('task'), 0);
    assert.equal(jobsDe('fil-avis'), 1);
  });

  test('A3 · je lance : l’agent rend un PLAN ; avis sur le plan, remarque reprise d’un message, plan révisé, puis approuvé', async () => {
    await lancer(await app.api('POST', `/api/tasks/${ids.a}/run`));
    assert.equal(ligne(ids.a).status, 'planned', ligne(ids.a).last_error || '');
    assert.equal((await filDe(ids.a)).etape, 'plan');
    assert.equal(ligne(ids.a).prompt_changed_at != null, true);
    assert.deepEqual([...(await filDe(ids.a)).accords.ok].sort(), ['Ali', 'Claire'], 'lancer ne périme pas les accords');

    await demanderAvis(ids.a, 'Que pensez-vous du plan ?');
    await dire(claire, 'Claire', ids.a, 'message', 'Le plan oublie la migration des remises existantes.', 'plan');
    let f = await filDe(ids.a);
    assert.deepEqual({ etape: f.avis.etape, repondu: f.avis.repondu, attendus: f.avis.attendus }, { etape: 'plan', repondu: ['Claire'], attendus: ['Ali'] });

    // À l'écran : je verse la remarque de Claire dans ma remarque sur le plan, et je fais réviser.
    await aller();
    await page.waitForSelector(`${carte(ids.a)} [data-fil-avis="1/2"]`, { timeout: ATTENTE });
    const deClaire = f.messages.filter((x) => x.author === 'Claire' && x.kind === 'message').pop().uid;
    await page.locator(`${carte(ids.a)} [data-fil-message="${deClaire}"] [data-fil-reprendre][data-vers="plan"]`).click();
    assert.equal(await page.locator(`${carte(ids.a)} [data-planform] .plan-remark`).inputValue(), 'Claire : Le plan oublie la migration des remises existantes.');
    await page.locator(`${carte(ids.a)} [data-tgplanrevise]`).click();
    await attendreServeur(async () => passes(ids.a).length === 2, 'le plan révisé est rendu');
    await waitForJobs(app.api);
    assert.equal(ligne(ids.a).status, 'planned');
    assert.match(passes(ids.a)[1].prompt, /Claire : Le plan oublie la migration des remises existantes\./, 'la remarque de Claire est partie à l’agent, par MON geste');
    assert.deepEqual(passes(ids.a).map((p) => p.kind), ['plan', 'plan']);

    await ecrire(ids.a, 'Plan révisé avec la migration, relisez.');
    await dire(ali, 'Ali', ids.a, 'message', 'OK pour moi, par lots de 500.', 'plan');
    await dire(claire, 'Claire', ids.a, 'accord', '', 'plan');
    f = await filDe(ids.a);
    assert.deepEqual([...f.avis.repondu].sort(), ['Ali', 'Claire']);
    await avisIa(ids.a, 'Le plan révisé couvre-t-il la migration ?');
    assert.equal((await filDe(ids.a)).messages.filter((x) => x.ia && x.mine).pop().etape, 'plan');
    ok(await app.api('DELETE', `/api/tasks/${ids.a}/avis`));

    await lancer(await app.api('POST', `/api/tasks/${ids.a}/approve-plan`, { instruction: 'par lots de 500, comme dit Ali' }));
    assert.equal(ligne(ids.a).status, 'committed', ligne(ids.a).last_error || '');
    assert.ok(cible(ids.a).commit_sha);
    assert.deepEqual(passes(ids.a).map((p) => p.kind).slice(0, 2), ['plan', 'plan']);
    assert.equal(passes(ids.a).length, 3);
  });

  test('A4 · CODE : l’équipe commente le code, l’IA lit la branche de travail de CE poste, je reprends un message dans un suivi', async () => {
    assert.equal((await filDe(ids.a)).etape, 'code');
    await dire(claire, 'Claire', ids.a, 'message', 'Renomme `max` en `plafond`.', 'mr');   // elle ne voit pas l'étape comme moi : la sienne est gardée
    await dire(ali, 'Ali', ids.a, 'message', 'Ajoute un test pour le Portugal.', 'code');
    await ecrire(ids.a, 'Je prends les deux.');

    // L'agent de la session a commité dans le clone de ce poste, rien n'est poussé : l'IA lit cette branche-là.
    await avisIa(ids.a, 'Le code respecte-t-il le plan ?');
    const job = app.db.prepare("SELECT * FROM job WHERE kind = 'fil-avis' AND target_id = ? ORDER BY id DESC LIMIT 1").get(ids.a);
    assert.equal(job.status, 'done', job.message);
    const journal = app.db.prepare('SELECT text FROM job_log WHERE job_id = ? ORDER BY id').all(job.id).map((l) => l.text).join(' | ');
    assert.match(journal, /eq\/parcours : branche de travail feature\/plafond/);
    assert.equal(fs.existsSync(path.join(app.dataDir, 'tasks', 'fil', String(ids.a), 'depots')), false);
    assert.equal((await filDe(ids.a)).messages.filter((x) => x.ia && x.mine).pop().etape, 'code');

    // Je reprends le message d'Ali dans un suivi, à l'écran, et je l'envoie : une passe de plus.
    await aller();
    const dAli = (await filDe(ids.a)).messages.filter((x) => x.author === 'Ali' && x.body === 'Ajoute un test pour le Portugal.').pop().uid;
    await page.waitForSelector(`${carte(ids.a)} [data-fil-message="${dAli}"] [data-fil-reprendre][data-vers="suivi"]`, { timeout: ATTENTE });
    await page.locator(`${carte(ids.a)} [data-fil-message="${dAli}"] [data-fil-reprendre]`).click();
    await page.waitForSelector(`${carte(ids.a)} [data-followform="${ids.a}"]:not([hidden])`, { timeout: ATTENTE });
    assert.equal(await page.locator(`${carte(ids.a)} [data-followform="${ids.a}"] .followup-text`).inputValue(), 'Ali : Ajoute un test pour le Portugal.');
    const avant = passes(ids.a).length;
    await page.locator(`${carte(ids.a)} [data-followsubmit="${ids.a}"]`).click();
    await attendreServeur(async () => passes(ids.a).length === avant + 1, 'le suivi est passé');
    await waitForJobs(app.api);
    assert.match(passes(ids.a).pop().prompt, /Ali : Ajoute un test pour le Portugal\./);
    assert.equal(ligne(ids.a).status, 'committed', ligne(ids.a).last_error || '');
    assert.equal(ligne(ids.a).prompt_changed_at != null, true);
    assert.deepEqual([...(await filDe(ids.a)).accords.ok].sort(), ['Ali', 'Claire'], 'un suivi n’est pas une modification du prompt');
  });

  test('A5 · MERGE REQUEST, TESTS, REVIEW : push et MR réels, avis à chaque étape, chaque message rangé sous la sienne', async () => {
    const tg = cible(ids.a);
    await lancer(await app.api('POST', `/api/tasks/${ids.a}/targets/${tg.id}/push`));
    assert.match(git(gl.bare, ['branch', '--list', 'feature/plafond']), /feature\/plafond/, 'la branche est sur la forge');
    assert.equal((await filDe(ids.a)).etape, 'code', 'poussée sans MR : toujours le code');
    const mr = ok(await app.api('POST', `/api/tasks/${ids.a}/targets/${tg.id}/mr`, { title: 'Plafond de remise' }));
    assert.ok(mr.iid);
    assert.equal((await filDe(ids.a)).etape, 'mr');

    await demanderAvis(ids.a, 'La MR est ouverte, un dernier regard ?');
    await dire(claire, 'Claire', ids.a, 'message', 'Je relis la MR ce soir.', 'mr');
    await ecrire(ids.a, 'Merci.');
    assert.deepEqual((await filDe(ids.a)).avis.attendus, ['Ali']);
    // L'IA, maintenant que la branche est poussée : c'est la branche de la forge qu'elle lit, avec sa base.
    await avisIa(ids.a);

    // Les tests tournent (la chaîne de vérification), puis la review converge : l'étape suit.
    const at = new Date().toISOString();
    app.db.prepare("INSERT INTO verif_chaine (task_id, steps_json, status, created_at, updated_at) VALUES (?, '[]', 'running', ?, ?)").run(ids.a, at, at);
    assert.equal((await filDe(ids.a)).etape, 'tests');
    await ecrire(ids.a, 'Les tests tournent.');
    await dire(ali, 'Ali', ids.a, 'message', 'Le test du Portugal passe chez moi.', 'tests');
    assert.deepEqual((await filDe(ids.a)).avis.attendus, [], 'Ali a répondu, même trois étapes plus tard');
    const mrLigne = app.db.prepare('SELECT id FROM mr WHERE repo_id = ? AND iid = ?').get(repoId, mr.iid)
      || { id: app.db.prepare('INSERT INTO mr (repo_id, iid, title) VALUES (?, ?, ?)').run(repoId, mr.iid, 'Plafond de remise').lastInsertRowid };
    const conv = app.db.prepare("INSERT INTO convergence_run (mr_id, status, threshold, max_passes, started_at) VALUES (?, 'running', 8, 3, ?)").run(mrLigne.id, at).lastInsertRowid;
    assert.equal((await filDe(ids.a)).etape, 'review');
    await ecrire(ids.a, 'La review converge.');
    await demanderAvis(ids.a, 'La review relève un point : on corrige ou on merge ?');
    assert.equal((await filDe(ids.a)).avis.etape, 'review');
    await dire(claire, 'Claire', ids.a, 'message', 'On corrige.', 'review');
    await dire(ali, 'Ali', ids.a, 'accord', 'corrige', 'review');
    assert.deepEqual([...(await filDe(ids.a)).avis.repondu].sort(), ['Ali', 'Claire']);
    app.db.prepare("UPDATE convergence_run SET status = 'converged' WHERE id = ?").run(conv);
    app.db.prepare("UPDATE verif_chaine SET status = 'validated' WHERE task_id = ?").run(ids.a);
    assert.equal((await filDe(ids.a)).etape, 'mr');
    ok(await app.api('DELETE', `/api/tasks/${ids.a}/avis`));
  });

  test('A6 · le fil se relit étape par étape, tout est dans le dépôt, et rien n’a tourné que par mes gestes', async () => {
    const r = await recit(ids.a);
    // À l'écran, un fil long se lit PAR LA FIN ; remonté pour relire, il garde sa place au rendu suivant.
    await aller();
    const liste = `${carte(ids.a)} [data-fil-messages]`;
    await page.waitForFunction((sel) => {
      const el = document.querySelector(sel);
      return el && el.scrollHeight > el.clientHeight && el.scrollHeight - el.scrollTop - el.clientHeight < 24;
    }, liste, { timeout: ATTENTE });
    await page.evaluate((sel) => { document.querySelector(sel).scrollTop = 0; }, liste);
    await page.evaluate(() => loadTasks());
    assert.equal(await page.evaluate((sel) => document.querySelector(sel).scrollTop, liste), 0, 'relire le début ne ramène pas à la fin');
    /* NÉE CACHÉE : la carte est refaite pendant qu'on regarde un autre onglet (ici son libellé change ; en vrai, la fin
       d'un job ou une synchro). De retour, son fil n'a jamais été posé : il s'ouvre par la fin, pas figé au début. */
    await page.locator('nav button[data-tab="review"]').click();
    ok(await app.api('PUT', `/api/tasks/${ids.a}`, { label: 'Plafond de remise (bis)' }));
    await page.evaluate(() => loadTasks());
    await page.waitForFunction((sel) => { const c = document.querySelector(sel); return c && c.textContent.includes('(bis)'); }, carte(ids.a));
    ok(await app.api('PUT', `/api/tasks/${ids.a}`, { label: 'Plafond de remise' }));
    await aller();
    await page.waitForFunction((sel) => {
      const el = document.querySelector(sel);
      return el && el.scrollHeight > el.clientHeight && el.scrollHeight - el.scrollTop - el.clientHeight < 24;
    }, liste, { timeout: ATTENTE });
    // L'ordre des étapes dans le récit : chacune apparaît, dans l'ordre où la session les a traversées.
    const ordre = r.map((l) => l.split('|')[0]).filter((e, i, t) => e !== t[i - 1]);
    // (« mr » avant « code » : Claire a écrit pendant le codage sous l'étape que SON poste voyait — la sienne est gardée.)
    assert.deepEqual(ordre, ['preparation', 'plan', 'mr', 'code', 'mr', 'tests', 'review'], r.join('\n'));
    for (const attendu of [
      'preparation|Claire|message:Précise si le plafond est par pays.',
      'preparation|moi|message:Bien vu, je l’ajoute au prompt.',
      'preparation|moi|prompt',
      'preparation|moi|demande',
      'preparation|IA/moi|message',
      'preparation|IA/Ali|message',
      'plan|Claire|message:Le plan oublie la migration des remises existantes.',
      'plan|Ali|message:OK pour moi, par lots de 500.',
      'plan|IA/moi|message',
      'mr|Claire|message:Renomme `max` en `plafond`.',
      'code|Ali|message:Ajoute un test pour le Portugal.',
      'code|IA/moi|message',
      'mr|moi|demande',
      'tests|Ali|message:Le test du Portugal passe chez moi.',
      'review|moi|demande',
      'review|Ali|accord',
    ]) assert.ok(r.includes(attendu), `${attendu}\n— dans —\n${r.join('\n')}`);
    assert.equal(r.filter((l) => /\|demande$/.test(l)).length, 4, 'quatre demandes d’avis : préparation, plan, MR, review');
    assert.equal(r.filter((l) => /\|IA\/moi\|/.test(l)).length, 4, 'quatre avis de mon IA : préparation, plan, code, MR');

    // Tous mes messages sont dans le dépôt de données ; ceux des autres y étaient déjà.
    const base = `sessions/${uidTache(ids.a)}/fil/`;
    await synchroniserJusqua(app, async () => fichiersDuDepot(nu).filter((f) => f.startsWith(base)).length === r.length, 'tout le fil est dans le dépôt');
    // Ce qui est parti à l'agent : mes cinq gestes, rien d'autre — aucun message n'a rien lancé.
    assert.equal(passes(ids.a).length, 4, 'plan, plan révisé, code, suivi');
    assert.deepEqual(passes(ids.a).map((p) => p.kind).slice(0, 2), ['plan', 'plan']);
    assert.equal(jobsDe('fil-avis'), 4);

    await aller();
    await page.waitForSelector(`${carte(ids.a)} .fil-messages [data-fil-etape="review"]`, { timeout: ATTENTE });
    assert.deepEqual(await titres(ids.a), ['preparation', 'plan', 'mr', 'code', 'mr', 'tests', 'review']);
    assert.equal(await page.locator(`${carte(ids.a)} .fil-message`).count(), r.length);
    assert.equal(await page.locator(`${carte(ids.a)} .fil-message.fil-ia`).count(), 5);
    assert.equal(await page.locator(`${carte(ids.a)} [data-fil-avis]`).count(), 0, 'plus de demande ouverte');
  });

  test('A7 · Claire reprend ma session sur son poste : j’en suis prévenu ; quand ma session attend, je lui laisse la main', async () => {
    await dire(claire, 'Claire', ids.a, 'reprise', '', 'mr');
    let f = await filDe(ids.a);
    assert.deepEqual(f.repris_par, ['Claire']);
    // Tant que ma session n'attend personne, rien à laisser.
    await aller();
    await page.waitForFunction((s) => /a repris cette session/.test((document.querySelector(`${s} .fil-messages`) || {}).textContent || ''), carte(ids.a), { timeout: ATTENTE });
    assert.equal(await page.locator(`${carte(ids.a)} [data-fil-main]`).count(), 0);
    assert.equal((await app.api('POST', `/api/tasks/${ids.a}/main`, { a: 'Ali' })).status, 400, 'Ali n’a rien repris');
    ok(await app.api('POST', `/api/tasks/${ids.a}/main`, { a: 'Claire' }));
    f = await filDe(ids.a);
    assert.equal(f.main_a, 'Claire');
    ok(await app.api('POST', `/api/tasks/${ids.a}/main`, { a: '' }));
    assert.equal((await filDe(ids.a)).main_a, null);
  });

  /* ======================================================= B. ma session qui pose une question ==== */

  test('B · QUESTION de l’agent : la session s’arrête, l’équipe tranche dans le fil, je réponds à l’agent, il code', async () => {
    ids.b = ok(await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'Expose le service sur un port', label: 'Port du service', ask_questions: true, discussion: true,
      commit_message: 'PROJ-2 port', targets: [{ repo_id: repoId, branch: 'feature/port' }],
    })).id;
    await synchroniserJusqua(app, async () => fichiersDuDepot(nu).includes(fichierDe(ids.b)), 'la session B est partagée');
    await dire(ali, 'Ali', ids.b, 'accord', '', 'preparation');
    await lancer(await app.api('POST', `/api/tasks/${ids.b}/run`));
    assert.equal(ligne(ids.b).status, 'needs_input', ligne(ids.b).last_error || '');
    assert.equal((await filDe(ids.b)).etape, 'question');
    const tg = (await app.api('GET', `/api/tasks/${ids.b}`)).body.task.targets[0];
    assert.ok(tg.questions && tg.questions.length, 'l’agent a posé ses questions');

    await demanderAvis(ids.b, 'L’agent demande quel port : 8080 ou 9090 ?');
    await avisIa(ids.b, 'Quel port choisir ?');
    await dire(claire, 'Claire', ids.b, 'message', '9090 : le 8080 est pris par le proxy.', 'question');
    await dire(ali, 'Ali', ids.b, 'message', '9090 aussi.', 'question');
    const f = await filDe(ids.b);
    assert.deepEqual([...f.avis.repondu].sort(), ['Ali', 'Claire']);
    assert.equal(f.messages.find((x) => x.kind === 'demande').etape, 'question');
    assert.equal(f.messages.find((x) => x.ia).etape, 'question');
    assert.equal(ligne(ids.b).status, 'needs_input', 'deux réponses de l’équipe ne répondent pas à l’agent');

    // C'est moi qui réponds à l'agent, dans ma session.
    const reponses = Object.fromEntries(tg.questions.map((q) => [q.id, '9090']));
    await lancer(await app.api('POST', `/api/tasks/${ids.b}/targets/${tg.id}/answer`, { answers: reponses }));
    assert.equal(ligne(ids.b).status, 'committed', ligne(ids.b).last_error || '');
    assert.equal((await filDe(ids.b)).etape, 'code');
    await ecrire(ids.b, 'Répondu 9090, c’est codé.');
    const r = await recit(ids.b);
    assert.deepEqual(r.map((l) => l.split('|')[0]).filter((e, i, t) => e !== t[i - 1]), ['preparation', 'question', 'code'], r.join('\n'));
    // Chez moi, ma session ne m'attend plus ; la demande d'avis reste ouverte jusqu'à ce que je la close.
    assert.equal((await attentes()).some((x) => x.task_id === ids.b), false);
    ok(await app.api('DELETE', `/api/tasks/${ids.b}/avis`));
  });

  /* ======================================================= C. la session de Claire, où je participe ==== */

  test('C · la session de Claire avance d’étape en étape et demande mon avis à chacune : message, accord, IA sans effet — et je ne pilote rien', async () => {
    ids.c = await sessionDe(claire, 'CP1AAAAA', (doc) => {
      doc.label = 'Arrondi de la TVA'; doc.prompt = 'Arrondis la TVA au centime';
      doc.discussion = 1; doc.participants = ['Test', 'Ali'];
    });
    const demande = async (etape, note, patch = () => {}) => {
      const at = instant();
      await majSession(claire, ids.c, (doc) => { patch(doc); doc.opinion = { at, step: etape, note }; }, async () => ligne(ids.c).avis_at === at, `Claire demande l’avis (${etape})`);
      const a = await avisPourMoi(ids.c);
      assert.ok(a, `${etape} : dans mon « À faire »`);
      assert.deepEqual({ par: a.avis.par, etape: a.avis.etape, note: a.avis.note }, { par: 'Claire', etape, note });
      assert.equal((await attentes()).filter((x) => x.task_id === ids.c).length, 1, `${etape} : une seule fois`);
    };
    const repondu = async (quoi) => {
      await attendreServeur(async () => (await filDe(ids.c)).avis.a_repondre === false, quoi);
      assert.equal(await avisPourMoi(ids.c), undefined, `${quoi} : sortie de mon « À faire » à ce titre`);
    };
    const statut = (s) => (doc) => { doc.status = s; (doc.targets || []).forEach((tg) => { tg.status = s; }); };

    // PRÉPARATION — je réponds par un message, à l'écran.
    await demande('preparation', 'Le prompt vous va ?');
    await aller();
    await page.waitForSelector(`${carte(ids.c)} [data-fil-avis="a-repondre"]`, { timeout: ATTENTE });
    await page.locator(`${carte(ids.c)} [data-fil-texte]`).fill('Précise l’arrondi : bancaire ou commercial ?');
    await page.locator(`${carte(ids.c)} [data-fil-envoyer]`).click();
    await repondu('mon message répond');
    await dire(ali, 'Ali', ids.c, 'message', 'Commercial, comme la compta.', 'preparation');
    await dire(claire, 'Claire', ids.c, 'prompt', 'prompt', 'preparation');
    await majSession(claire, ids.c, (doc) => { doc.prompt = 'Arrondis la TVA au centime (arrondi commercial)'; doc.prompt_changed_at = instant(); },
      async () => /commercial/.test(ligne(ids.c).prompt), 'Claire a modifié son prompt');
    await page.evaluate(() => loadTasks());
    await page.waitForSelector(`${carte(ids.c)} [data-fil-accord]`, { timeout: ATTENTE });
    await page.locator(`${carte(ids.c)} [data-fil-accord]`).click();
    await attendreServeur(async () => (await filDe(ids.c)).d_accord === true, 'je suis d’accord avec le prompt modifié');

    // PLAN — je réponds d'abord par l'IA (sans effet), puis par un accord.
    await demande('plan', 'Et le plan ?', statut('planned'));
    assert.equal((await filDe(ids.c)).etape, 'plan');
    // Le plan de Claire se lit, il ne s'approuve pas d'ici : ni retours, ni « Approuver et coder ».
    await page.evaluate(() => loadTasks());
    await page.waitForSelector(`${carte(ids.c)} [data-planlecture]`, { timeout: ATTENTE });
    assert.match(await page.locator(`${carte(ids.c)} [data-planlecture]`).innerText(), /Claire approuve ce plan depuis son poste/);
    assert.equal(await page.locator(`${carte(ids.c)} [data-planform], ${carte(ids.c)} [data-tgplanok], ${carte(ids.c)} [data-tgplanrevise], ${carte(ids.c)} .plan-remark`).count(), 0);
    await avisIa(ids.c, 'Ce plan tient-il ?');
    assert.ok(await avisPourMoi(ids.c), 'l’avis de mon IA ne répond pas à ma place');
    await ecrire(ids.c, 'ok pour le plan', 'accord');
    await repondu('mon accord répond');
    // Le plan de Claire attend toujours quelqu'un : la session reste une attente ordinaire, pas une demande d'avis.
    assert.deepEqual((await attentes()).filter((x) => x.task_id === ids.c).map((x) => x.genre), ['plan']);

    // QUESTION — Ali répond, pas moi : je reste attendu ; Claire clôt.
    await demande('question', 'L’agent demande la devise.', statut('needs_input'));
    await dire(ali, 'Ali', ids.c, 'message', 'EUR uniquement.', 'question');
    let f = await filDe(ids.c);
    assert.deepEqual({ repondu: f.avis.repondu, attendus: f.avis.attendus, moi: f.avis.a_repondre }, { repondu: ['Ali'], attendus: ['Test'], moi: true });
    await majSession(claire, ids.c, (doc) => { doc.opinion = null; }, async () => ligne(ids.c).avis_at == null, 'Claire clôt sa demande');
    assert.equal(await avisPourMoi(ids.c), undefined);

    // CODE puis MR — la session a codé chez Claire ; j'écris, mon message porte l'étape que JE vois.
    await majSession(claire, ids.c, (doc) => { statut('committed')(doc); (doc.targets || []).forEach((tg) => { tg.commit_sha = 'c'.repeat(40); }); },
      async () => ligne(ids.c).status === 'committed', 'la session de Claire a codé');
    await demande('code', 'Un œil sur le code ?');
    await ecrire(ids.c, 'Le code me va.');
    await repondu('mon message sur le code répond');
    f = await filDe(ids.c);
    assert.equal(f.messages.filter((x) => x.mine).pop().etape, 'code');

    // Je ne pilote rien sur la session de Claire : ni avis de l'équipe, ni participants, ni main, ni prompt.
    for (const [m, url, corps] of [
      ['POST', `/api/tasks/${ids.c}/avis`, { note: 'x' }], ['DELETE', `/api/tasks/${ids.c}/avis`, null],
      ['POST', `/api/tasks/${ids.c}/discussion`, { participants: ['Ali'] }], ['POST', `/api/tasks/${ids.c}/main`, { a: 'Ali' }],
    ]) assert.equal((corps ? await app.api(m, url, corps) : await app.api(m, url)).status, 403, `${m} ${url}`);
    // … ni l'agent, ni la branche : l'un et l'autre vivent sur le poste de Claire. Le refus dit quoi faire d'ici.
    const cible = app.db.prepare('SELECT id FROM task_target WHERE task_id = ?').get(ids.c).id;
    const jobsAvantRefus = app.db.prepare('SELECT COUNT(*) c FROM job').get().c;
    for (const [m, url, corps] of [
      ['POST', `/api/tasks/${ids.c}/run`, {}], ['POST', `/api/tasks/${ids.c}/converge`, {}],
      ['POST', `/api/tasks/${ids.c}/followup`, { instruction: 'x' }], ['POST', `/api/tasks/${ids.c}/approve-plan`, {}],
      ['POST', `/api/tasks/${ids.c}/revise-plan`, { remark: 'x' }], ['POST', `/api/tasks/${ids.c}/push-all`, {}],
      ['POST', `/api/tasks/${ids.c}/mrs`, {}], ['PUT', `/api/tasks/${ids.c}`, { label: 'à moi' }],
      ['PUT', `/api/tasks/${ids.c}/schedule`, { at: null }], ['POST', `/api/tasks/${ids.c}/targets/${cible}/push`, {}],
      ['POST', `/api/tasks/${ids.c}/targets/${cible}/mr`, { title: 'x' }], ['POST', `/api/tasks/${ids.c}/targets/${cible}/merge`, {}],
      ['POST', `/api/tasks/${ids.c}/targets/${cible}/answer`, { answers: {} }],
    ]) {
      const r = await app.api(m, url, corps);
      assert.equal(r.status, 403, `${m} ${url}`);
      assert.match(r.body.error, /celle de Claire : elle se pilote depuis son poste/, `${m} ${url}`);
    }
    // Un identifiant écrit autrement, que la route comprendrait (`Number('1e0')`), ne passe pas le garde.
    for (const forme of [`${ids.c}.0`, `${ids.c}e0`, `0x${ids.c.toString(16)}`]) {
      assert.equal((await app.api('POST', `/api/tasks/${forme}/run`, {})).status, 403, `POST /api/tasks/${forme}/run`);
    }
    assert.equal(app.db.prepare('SELECT COUNT(*) c FROM job').get().c, jobsAvantRefus, 'aucun refus n’a mis de job en file');
    /* RANGER EST PERMIS, ET NE DONNE PAS LA SESSION : mon poste réécrit alors son fichier (`updated_at`) et le commite
       à mon nom — l'auteur reste celle qui l'a créée, sans quoi ce geste m'aurait ouvert tout le reste. */
    ok(await app.api('POST', `/api/tasks/${ids.c}/hidden`, { hidden: true }));
    ok(await app.api('POST', `/api/tasks/${ids.c}/hidden`, { hidden: false }));
    await synchroniserJusqua(app, async () => /Test/.test(require('node:child_process').execFileSync('git', ['log', '-1', '--format=%an', '--', fichierDe(ids.c)], { cwd: nu, encoding: 'utf8' })), 'mon poste a commité le fichier de Claire');
    assert.equal((await app.api('POST', `/api/tasks/${ids.c}/run`, {})).status, 403, 'toujours celle de Claire');
    assert.equal(((await app.api('GET', '/api/tasks')).body.tasks || (await app.api('GET', '/api/tasks')).body).find((x) => x.id === ids.c).author, 'Claire');
    assert.equal(ligne(ids.c).label, 'Arrondi de la TVA');
    await aller();
    await page.waitForSelector(`${carte(ids.c)} .fil-messages [data-fil-etape="code"]`, { timeout: ATTENTE });
    assert.equal(await page.locator(`${carte(ids.c)} [data-fil-avis-demander], ${carte(ids.c)} [data-fil-reprendre], ${carte(ids.c)} [data-fil-avis-clore]`).count(), 0);
    assert.equal(await page.locator(`${carte(ids.c)} [data-fil-ia-demander], ${carte(ids.c)} [data-fil-envoyer]`).count(), 2, 'écrire et demander à mon IA : oui');
    // Aucun bouton de pilotage sur sa carte ; lire, copier et ranger restent.
    assert.equal(await page.locator(['trun', 'tconverge', 'tfollow', 'tedit', 'trecur', 'treplay', 'tdel', 'tgrun', 'tgfollow', 'tgpush', 'tgmr', 'tgmerge', 'tgrebase', 'tpushall', 'tmrall']
      .map((a) => `${carte(ids.c)} [data-${a}]`).join(', ')).count(), 0, 'la session de Claire ne se pilote pas d’ici');
    assert.equal(await page.locator(`${carte(ids.c)} [data-tcopy], ${carte(ids.c)} [data-hide]`).count(), 2);
    // Sur la mienne, au même état, ils sont là : le masquage tient à l'auteur, pas à l'état.
    assert.ok(await page.locator(`${carte(ids.a)} [data-tedit]`).count() === 1, 'ma session garde son édition');
    assert.deepEqual(await titres(ids.c), ['preparation', 'plan', 'question', 'code']);
    const r = await recit(ids.c);
    assert.ok(r.includes('plan|IA/moi|message') && r.includes('plan|moi|accord') && r.includes('question|Ali|message:EUR uniquement.'), r.join('\n'));
    // Aucun de mes gestes n'a lancé l'agent de Claire ici.
    assert.equal(app.db.prepare("SELECT COUNT(*) c FROM job WHERE kind = 'task' AND target_id = ?").get(ids.c).c, 0);
  });

  test('fin de parcours : plus rien ne m’attend au titre d’un avis, et aucune erreur JavaScript', async () => {
    assert.deepEqual((await attentes()).filter((x) => x.genre === 'avis'), []);
    assert.deepEqual(erreurs, []);
  });
});
