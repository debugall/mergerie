'use strict';
/* CE QUI FAIT D'UN OUTIL PERSONNEL UN OUTIL D'ÉQUIPE (`notes/equipe.js`) — quatre volets, un fichier :
 *
 *  A. L'INVITATION : la ligne `mergerie-equipe:<adresse>` collée dans le champ de démarrage fait rejoindre le dépôt
 *     de l'équipe ; elle ne porte jamais d'identifiants ; un rapport de review se copie en un message pour l'auteur ;
 *     la signature des commentaires publiés est DÉCOCHÉE d'office et ne s'ajoute que cochée.
 *  B. LES NOUVELLES D'ÉQUIPE du brief : une règle ajoutée par une collègue, sa réponse dans le fil de ma session.
 *     La première lecture ne dit rien ; « vu » tient jusqu'au fait suivant.
 *  C/D. LE BILAN : ce que l'équipe a gagné et accumulé, et où ça attend, par dépôt — à l'écran des Stats et en texte.
 *
 * La collègue est une SECONDE INSTANCE de Mergerie (`helpers/synchro-collegue`) : ce qu'elle écrit arrive par le
 * vrai dépôt de données. Non couvert ici : la review d'une collègue sur MA merge request (il lui faudrait sa propre
 * forge). Un seul `startApp()`. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const {
  startApp, makeRemoteRepo, waitForJobs, attendreServeur, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR,
} = require('./helpers/app');
const { lancerCollegue } = require('./helpers/synchro-collegue');
const { briefToutDeplie, ouvrirBrief } = require('./helpers/brief');

const { dispo } = navigateurDispo();
const ATTENTE = 30000;

describe('Équipe · invitation, nouvelles des collègues, bilan par dépôt', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let navigateur; let page; let claire; let nu; let repo; let repoId; let equipe;
  const erreurs = [];
  const id = {};
  const P = 'grp/app';
  const PP = '#toReviewList .pp';
  const ok = (r) => { assert.ok(r.status >= 200 && r.status < 300, r.text); return r.body; };
  const brief = async () => ok(await app.api('GET', '/api/brief'));
  const notesPostees = () => app.state.calls
    .filter((c) => c.method === 'POST' && /\/merge_requests\/\d+\/notes$/.test(c.path))
    .map((c) => (c.body && c.body.body) || '');
  /* Claire pousse, ce poste tire : jusqu'à ce que la base d'ici porte ce qu'on attend. */
  async function echanger(arrive, quoi) {
    await claire.synchroniser();
    await attendreServeur(async () => {
      ok(await app.api('POST', '/api/data-sync/now'));
      return arrive();
    }, quoi, 60000);
  }
  const ligne = () => `mergerie-equipe:${nu}`;

  before(async () => {
    app = await startApp();
    ok(await app.api('PUT', '/api/config', { brief_on_open: '0' }));   // PAS de `configure()` : le champ de démarrage est là
    const racine = fs.mkdtempSync(path.join(app.dataDir, 'equipe-'));
    nu = path.join(racine, 'donnees.git');
    execFileSync('git', ['init', '--bare', '--initial-branch=main', nu], { stdio: 'ignore' });
    equipe = require('../src/notes/equipe');   // après `startApp()` : `MERGERIE_DATA_DIR` est posé
    navigateur = await lancerNavigateur();
    page = await navigateur.newPage({ viewport: { width: 1500, height: 1000 } });
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    page.on('pageerror', (e) => erreurs.push(e.message));
    await page.goto(app.base);
    await page.waitForSelector(`${PP} [data-pp="adresse"]`, { timeout: ATTENTE });
  });

  after(async () => {
    if (navigateur) await navigateur.close();
    if (claire) await claire.stop();
    if (app) await app.stop();
  });

  /* ------------------------------------------------------------------ A. l'invitation ---- */

  test('une adresse ne part jamais avec ses identifiants, et une ligne d’invitation se reconnaît', () => {
    assert.equal(equipe.sansIdentifiants('https://moi:glpat-secret@git.exemple.test/eq/donnees.git'), 'https://git.exemple.test/eq/donnees.git');
    assert.equal(equipe.sansIdentifiants('git@git.exemple.test:eq/donnees.git'), 'git@git.exemple.test:eq/donnees.git');
    assert.equal(equipe.sansIdentifiants('ssh://git:secret@git.exemple.test/eq/donnees.git'), 'ssh://git@git.exemple.test/eq/donnees.git', 'en ssh, le compte reste, le mot de passe part');
    assert.equal(equipe.sansIdentifiants('https://git.exemple.test/eq/donnees.git?private_token=glpat-x#y'), 'https://git.exemple.test/eq/donnees.git', 'un jeton se loge aussi dans la requête');
    assert.equal(equipe.sansIdentifiants('https://[mal formée'), '', 'illisible : pas d’invitation du tout');
    assert.equal(equipe.adresseInvitee('  Mergerie-Equipe:git@h:eq/d.git '), 'git@h:eq/d.git');
    assert.equal(equipe.adresseInvitee('https://git.exemple.test/eq/donnees.git'), null, 'une adresse nue reste un dépôt de code');
  });

  test('sans dépôt d’équipe, pas de ligne à donner ; une invitation au schéma refusé est refusée', async () => {
    assert.equal(ok(await app.api('GET', '/api/equipe/invitation')).ligne, null);
    const r = ok(await app.api('POST', '/api/premier-pas/reconnaitre', { adresse: 'mergerie-equipe:ext::sh -c id' }));
    assert.equal(r.genre, 'equipe');
    assert.equal(r.refus, 'equipe-adresse');
  });

  test('la ligne collée dans le champ de démarrage fait rejoindre le dépôt de l’équipe, après son aperçu', async () => {
    await page.locator(`${PP} [data-pp="adresse"]`).fill(ligne());
    await page.locator(`${PP} [data-pp-go]`).click();
    await page.waitForSelector('#sub-datasync.active', { timeout: ATTENTE });
    // D'abord l'adresse, en entier : on ne l'a pas tapée soi-même, et rien ne l'a encore jointe.
    await page.waitForFunction((u) => !document.querySelector('#confirmModal').hidden && document.querySelector('#confirmDetail').textContent === u, nu, { timeout: ATTENTE });
    assert.equal(await page.locator('#confirmTitle').innerText(), 'Rejoindre ce dépôt d’équipe ?');
    await page.locator('#confirmOk').click();
    // Puis l'aperçu : ce qui arrive, ce qui part.
    await page.waitForFunction(() => !document.querySelector('#confirmModal').hidden && !document.querySelector('#confirmBody').hidden, null, { timeout: ATTENTE });
    await page.locator('#confirmOk').click();
    await attendreServeur(async () => Boolean((await app.api('GET', '/api/data-sync')).body.dernierPush), 'ce poste a rejoint et poussé', 60000);
    assert.equal(ok(await app.api('GET', '/api/config')).data_repo_url, nu, 'l’adresse enregistrée est celle de l’invitation, sans son préfixe');
    await page.waitForFunction((l) => (document.querySelector('#dataSyncInviteLigne') || {}).textContent === l, ligne(), { timeout: ATTENTE });
    assert.equal(await page.locator('#dataSyncInvite').evaluate((e) => e.hidden), false, 'rattaché, ce poste peut inviter à son tour');
    const inv = ok(await app.api('GET', '/api/equipe/invitation'));
    assert.equal(inv.ligne, ligne());
    assert.ok(inv.texte.includes(ligne()) && inv.texte.includes('npx mergerie'));
    const deja = ok(await app.api('POST', '/api/premier-pas/reconnaitre', { adresse: ligne() }));
    assert.equal(deja.refus, 'equipe-deja');
    assert.equal(ok(await app.api('POST', '/api/premier-pas/reconnaitre', { adresse: 'mergerie-equipe:https://git.exemple.test/autre.git' })).refus, 'equipe-autre');
  });

  test('la suite du décor : la forge, deux merge requests, une review, et Claire qui rejoint', async () => {
    await app.configure({ data_sync_seconds: '600' });
    repo = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'remote-')));
    repoId = ok(await app.api('POST', '/api/repos', { url: repo.url, project: P })).id;
    const mr = (iid, titre) => ({
      iid, title: titre, state: 'opened', source_branch: repo.branch, target_branch: 'main',
      web_url: `https://gitlab.test/${P}/-/merge_requests/${iid}`, sha: repo.branchSha,
      created_at: '2026-03-01T10:00:00.000Z', author: { name: 'Testeur', username: 'testeur' },
      diff_refs: { base_sha: repo.mainSha, start_sha: repo.mainSha, head_sha: repo.branchSha },
    });
    app.state.mrs[P] = [mr(51, 'Remise fidélité'), mr(52, 'Tri des commandes')];
    for (const iid of [51, 52]) app.state.changes[`${P}!${iid}`] = [{ new_path: 'src/app.js' }];
    ok(await app.api('POST', '/api/discover'));
    for (const m of ok(await app.api('GET', '/api/mrs'))) id[m.iid] = m.id;
    ok(await app.api('POST', `/api/mrs/${id[51]}/review`, { explain: false }));
    await waitForJobs(app.api);
    claire = await lancerCollegue({ nom: 'Claire', racine: path.dirname(nu) });
    // Les dépôts suivis sont locaux à chacun : pour voir la cible d'une session d'équipe, Claire suit ce dépôt aussi.
    ok(await claire.api('POST', '/api/repos', { project: P, url: 'https://gitlab.test/grp/app' }));
    await claire.rattacher(nu);
    assert.deepEqual((await brief()).team_news, [], 'la première lecture pose le point de départ et ne dit rien');
  });

  test('un rapport se copie en un message pour l’auteur : ce que la review a trouvé, puis comment l’ouvrir chez lui', async () => {
    app.db.prepare('DELETE FROM finding WHERE mr_id = ?').run(id[51]);
    const poser = (nom, gravite, statut) => app.db.prepare(`INSERT INTO finding (mr_id, version, fingerprint, file, line, severity, title, status, created_at)
      VALUES (?, 1, ?, ?, 12, ?, ?, ?, ?)`).run(id[51], `fp-${nom}`, `src/${nom}.js`, gravite, `Défaut ${nom}`, statut, new Date().toISOString());
    poser('A', 'major', 'new'); poser('B', 'blocker', 'new'); poser('C', 'minor', 'new'); poser('D', 'info', 'new'); poser('E', 'blocker', 'disappeared');
    const m = ok(await app.api('GET', `/api/mrs/${id[51]}/invitation`));
    const lignes = m.texte.split('\n');
    assert.match(lignes[0], /!51 « Remise fidélité » \(grp\/app\)/);
    assert.match(lignes[1], /1 défaut bloquant, 1 défaut majeur/);
    assert.deepEqual(lignes.slice(2, 5), ['- [bloquant] src/B.js:12 — Défaut B', '- [majeur] src/A.js:12 — Défaut A', '- [mineur] src/C.js:12 — Défaut C'],
      'trois constats ouverts au plus, les plus graves d’abord — pas E, qui n’est plus ouvert');
    assert.match(m.texte, /… et 1 autre constat\./);
    assert.ok(m.texte.endsWith(ligne()), 'la ligne d’invitation ferme le message');
    assert.equal((await app.api('GET', `/api/mrs/${id[52]}/invitation`)).status, 404, 'sans review, rien à envoyer');

    await page.goto(`${app.base}/#/reviews/${id[51]}`);
    await page.waitForSelector('#aMore', { timeout: ATTENTE });
    await page.locator('#aMore').click();
    await page.locator('#aInvite').click();
    await page.waitForFunction(() => [...document.querySelectorAll('.toast')].some((t) => /Message copié/.test(t.textContent)), null, { timeout: ATTENTE });
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), m.texte, 'ce qui est copié est ce que le serveur a écrit');
    assert.equal(notesPostees().length, 0, 'rien n’est parti sur la forge');
  });

  test('la signature est décochée d’office : publier n’ajoute rien ; cochée dans Réglages, elle suit le rapport', async () => {
    assert.equal(ok(await app.api('GET', '/api/config')).review_signature, '0');
    ok(await app.api('POST', `/api/mrs/${id[51]}/publish-review`));
    assert.ok(!/Mergerie\]\(https:\/\/mergerie\.dev\)/.test(notesPostees().at(-1)), 'par défaut, le commentaire ne nomme pas l’outil');

    await page.goto(app.base);
    await page.locator('nav button[data-tab="admin"]').click();
    await page.locator('#tab-admin .subnav [data-sub="mr"]').click();
    await page.waitForSelector('#sub-mr.active', { timeout: ATTENTE });
    const caseSig = page.locator('#sub-mr [name="review_signature"]');
    await caseSig.waitFor();
    assert.equal(await caseSig.isChecked(), false);
    await caseSig.click();
    await page.evaluate(() => document.querySelector('#configForm').requestSubmit());
    await attendreServeur(async () => ok(await app.api('GET', '/api/config')).review_signature === '1', 'la case est enregistrée');
    await page.reload();
    await page.locator('nav button[data-tab="admin"]').click();
    await page.locator('#tab-admin .subnav [data-sub="mr"]').click();
    await page.waitForFunction(() => { const c = document.querySelector('#sub-mr [name="review_signature"]'); return c && c.checked; }, null, { timeout: ATTENTE });

    ok(await app.api('POST', `/api/mrs/${id[51]}/publish-review`));
    assert.ok(notesPostees().at(-1).endsWith('\n\n---\n_Relu avec [Mergerie](https://mergerie.dev)_'), 'cochée, la ligne ferme le commentaire');
    // Le texte se change dans le même écran ; il est ramené à une ligne.
    const champ = page.locator('#sub-mr [name="review_signature_text"]');
    assert.equal(await champ.inputValue(), '', 'vide d’office : le texte de l’application');
    await champ.fill('  Relu par l’équipe   Paiement  ');
    await page.evaluate(() => document.querySelector('#configForm').requestSubmit());
    await attendreServeur(async () => ok(await app.api('GET', '/api/config')).review_signature_text === 'Relu par l’équipe Paiement', 'le texte est enregistré');
    ok(await app.api('POST', `/api/mrs/${id[51]}/publish-review`));
    assert.ok(notesPostees().at(-1).endsWith('\n\n---\nRelu par l’équipe Paiement'), 'le texte de l’équipe remplace celui de l’application');
    await page.reload();
    await page.locator('nav button[data-tab="admin"]').click();
    await page.locator('#tab-admin .subnav [data-sub="mr"]').click();
    await page.waitForFunction(() => (document.querySelector('#sub-mr [name="review_signature_text"]') || {}).value === 'Relu par l’équipe Paiement', null, { timeout: ATTENTE });

    /* Un texte qui commence par « / » serait une action rapide de GitLab, exécutée avec mon jeton : refusé à
       l'enregistrement, et à la publication même s'il arrive par le dépôt partagé sans passer par les réglages. */
    ok(await app.api('PUT', '/api/config', { review_signature_text: '/merge' }));
    assert.equal(ok(await app.api('GET', '/api/config')).review_signature_text, '');
    app.db.prepare("UPDATE config SET review_signature_text = ' /approve\n/merge'").run();
    ok(await app.api('POST', `/api/mrs/${id[51]}/publish-review`));
    assert.ok(notesPostees().at(-1).endsWith('\n\n---\n_Relu avec [Mergerie](https://mergerie.dev)_'), 'le texte de l’application sert à la place');
    assert.ok(!/^\s*\/(approve|merge)/m.test(notesPostees().at(-1)));

    /* Et le RAPPORT lui-même, écrit par un agent qui a lu du code inconnu : une ligne de la forme d'une commande y
       est désarmée, sans que rien d'autre ne change. */
    const forge = require('../src/forge');
    assert.equal(forge.sansActionRapide('Rapport\n/merge\n  /assign @x\n// ok\n/usr/bin/x\n```sh\n/approve\n```\nfin /merge'),
      'Rapport\n\\/merge\n  \\/assign @x\n// ok\n/usr/bin/x\n```sh\n\u200b/approve\n```\nfin /merge');
    // Un retour chariot vaut une fin de ligne pour GitLab : il ne doit pas cacher une commande.
    assert.equal(forge.sansActionRapide('a\r\n/merge\r\nb'), 'a\n\\/merge\nb');
    assert.equal(forge.sansActionRapide('a\r/merge'), 'a\n\\/merge');
    assert.equal(forge.sansActionRapide('/mer\rge\u00a0/approve'), '\\/mer\nge\u00a0/approve');
    assert.equal(forge.sansActionRapide('/merge\u00a0now'), '\\/merge\u00a0now');
    const rapport = app.db.prepare('SELECT md_path FROM review WHERE mr_id = ?').get(id[51]).md_path;
    fs.appendFileSync(rapport, '\n\n/merge\n');
    ok(await app.api('POST', `/api/mrs/${id[51]}/publish-review`));
    assert.ok(/^\\\/merge$/m.test(notesPostees().at(-1)) && !/^\/merge$/m.test(notesPostees().at(-1)), 'la commande du rapport part désarmée');

    ok(await app.api('PUT', '/api/config', { review_signature: '0' }));
    ok(await app.api('POST', `/api/mrs/${id[51]}/publish-review`));
    assert.ok(!/mergerie\.dev|Paiement/.test(notesPostees().at(-1)), 'décochée, plus rien n’est ajouté, texte ou pas');
  });

  /* ------------------------------------------------------- B. les nouvelles d'équipe ---- */

  test('une règle ajoutée par Claire arrive dans « Du nouveau » ; cochée, elle ne revient pas', async () => {
    ok(await claire.api('POST', '/api/rules', { branch_match: '*', label: 'Pas de console.log', content: 'Aucun console.log dans le code livré.' }));
    await echanger(async () => (await brief()).team_news.length > 0, 'la règle de Claire est une nouvelle');
    const [n] = (await brief()).team_news;
    assert.equal(n.genre, 'regle_ajoutee');
    assert.equal(n.qui, 'Claire');
    assert.equal(n.title, 'Pas de console.log');
    assert.deepEqual((await app.api('GET', '/api/brief?leger=1')).body.team_news, [], 'la pastille de l’en-tête ne le calcule pas');

    await page.goto(app.base);
    await briefToutDeplie(page);
    await ouvrirBrief(page);
    const l = page.locator(`#briefBox [data-brief-team="${n.cle}"]`);
    await l.waitFor();
    assert.match(await l.innerText(), /Claire a ajouté une règle de review/);
    await l.locator('[data-brief-team-vu]').click();
    await page.waitForFunction((c) => !document.querySelector(`#briefBox [data-brief-team="${c}"]`), n.cle, { timeout: ATTENTE });
    assert.deepEqual((await brief()).team_news, []);
  });

  test('Claire répond dans le fil de ma session : une ligne, qui mène à la session ; une réponse de plus la fait revenir', async () => {
    id.session = ok(await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: 'Export CSV des factures', label: 'Export CSV', shared: 1, targets: [{ repo_id: repoId, branch: 'feature/export' }],
    })).id;
    ok(await app.api('POST', `/api/tasks/${id.session}/discussion`, { participants: ['Claire'] }));
    ok(await app.api('POST', '/api/data-sync/now'));
    let chezClaire = null;
    await attendreServeur(async () => {
      await claire.synchroniser();
      const b = (await claire.api('GET', '/api/tasks')).body;
      chezClaire = (Array.isArray(b) ? b : (b.tasks || [])).find((x) => x.label === 'Export CSV') || null;
      return Boolean(chezClaire);
    }, 'ma session est arrivée chez Claire', 60000);
    ok(await claire.api('POST', `/api/tasks/${chezClaire.id}/fil`, { kind: 'message', body: 'Pense au séparateur point-virgule.' }));
    const reponse = async () => (await brief()).team_news.find((x) => x.genre === 'reponse') || null;
    await echanger(async () => Boolean(await reponse()), 'la réponse de Claire est une nouvelle');
    const n = await reponse();
    assert.equal(n.n, 1);
    assert.equal(n.qui, 'Claire');
    assert.equal(n.task_id, id.session);

    await page.goto(app.base);
    await ouvrirBrief(page);
    const l = page.locator(`#briefBox [data-brief-team="${n.cle}"]`);
    await l.waitFor();
    assert.match(await l.innerText(), /Claire a répondu dans le fil de ta session/);
    await l.locator('.brief-item-title').click();
    await page.waitForSelector('#tab-task.active', { timeout: ATTENTE });
    await attendreServeur(async () => !(await reponse()), 'ouvrir la ligne la marque comme vue');

    ok(await claire.api('POST', `/api/tasks/${chezClaire.id}/fil`, { kind: 'message', body: 'Et à l’encodage UTF-8.' }));
    await echanger(async () => Boolean(await reponse()), 'une réponse de plus revient');
    assert.equal((await reponse()).n, 1, 'seule la réponse arrivée depuis compte');
    ok(await app.api('POST', '/api/brief/news/seen', { all: true }));
    assert.deepEqual((await brief()).team_news, [], '« tout marquer comme vu » vaut aussi pour l’équipe');
    assert.equal((await app.api('POST', '/api/brief/news/seen', { cle: 'n’importe quoi' })).status >= 400, true, 'une clé mal formée est refusée');
  });

  /* ------------------------------------------------------------------ C/D. le bilan ---- */

  test('le bilan compte par dépôt : ce qui attend, ce qui a été gagné, ce que l’équipe a accumulé', async () => {
    let b = ok(await app.api('GET', '/api/equipe/bilan'));
    assert.deepEqual(b.gain, { mrs: 0, blocker: 0, major: 0 });
    assert.equal(b.regles.total, 1, 'la règle de Claire');
    assert.equal(b.regles.mois, 1);
    assert.deepEqual(b.attente.map((a) => [a.project, a.n]), [[P, 1]], '!52, jamais relue, ouverte depuis mars');
    assert.deepEqual(b.sessions.map((s) => [s.project, s.n]), [[P, 1]]);
    assert.equal(JSON.stringify(b).includes('Claire'), false, 'aucun nom de personne dans le bilan');

    // !51 : une seconde passe corrige le bloquant B, puis elle est mergée.
    const maintenant = Date.now();
    app.db.prepare(`INSERT INTO review_version (mr_id, version, md_path, explanation_path, note_value, reviewed_sha, kind, created_at)
      SELECT mr_id, 2, md_path, explanation_path, note_value, reviewed_sha, kind, ? FROM review_version WHERE mr_id = ? AND version = 1`)
      .run(new Date(maintenant + 1000).toISOString(), id[51]);
    app.db.prepare(`INSERT INTO finding (mr_id, version, fingerprint, file, line, severity, title, status, created_at)
      VALUES (?, 2, 'fp-B', 'src/B.js', 12, 'blocker', 'Défaut B', 'resolved', ?)`).run(id[51], new Date(maintenant + 1000).toISOString());
    app.db.prepare('UPDATE mr SET merged_at = ?, closed_seen = 1 WHERE id = ?').run(new Date(maintenant + 2000).toISOString(), id[51]);
    b = ok(await app.api('GET', '/api/equipe/bilan'));
    assert.deepEqual(b.gain, { mrs: 1, blocker: 1, major: 0 });
    assert.match(b.texte, /^Mergerie — les 7 derniers jours\n- Corrigé avant le merge : 1 défaut bloquant, sur 1 merge request\./);
    assert.match(b.texte, /grp\/app : 1 merge request, la plus ancienne depuis \d+ j/);
  });

  test('l’aperçu des Stats montre le bilan, et « Copier » en donne le texte', async () => {
    await page.goto(app.base);
    await page.locator('nav button[data-tab="dashboard"]').click();
    await page.waitForSelector('#dashEquipe [data-equipe="gain"]', { timeout: ATTENTE });
    assert.match(await page.locator('#dashEquipe [data-equipe="gain"]').innerText(), /Corrigé avant le merge : 1 défaut bloquant, sur 1 merge request\./);
    assert.match(await page.locator('#dashEquipe [data-equipe="regles"]').innerText(), /1 règle de review d’équipe/);
    assert.match(await page.locator('#dashEquipe [data-equipe="attente"]').innerText(), /grp\/app : 1 merge request/);
    await page.locator('#dashEquipeCopier').click();
    await page.waitForFunction(() => [...document.querySelectorAll('.toast')].some((t) => /Bilan copié/.test(t.textContent)), null, { timeout: ATTENTE });
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), ok(await app.api('GET', '/api/equipe/bilan')).texte);
    assert.deepEqual(await page.evaluate(() => ['stats.team.titre', 'notes.brief.team.reprise', 'datasync.invite.btn', 'report.btn.invite', 'settings.lbl.review-signature'].map((k) => typeof I18N.en[k])),
      ['string', 'string', 'string', 'string', 'string']);
  });

  test('aucune erreur JavaScript pendant tout ce parcours', () => {
    assert.deepEqual(erreurs, []);
  });
});
