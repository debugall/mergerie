'use strict';
/* MENU NOTES → AUJOURD'HUI (le brief), dans un VRAI navigateur.
 *
 * Chaque section du brief porte un geste, et ce geste mène à un écran précis. Les fichiers
 * existants prouvaient la composition PAR L'API (e2e-notes, e2e-veille) et, par l'écran,
 * l'atterrissage du matin et l'écart d'une MR (e2e-notes-ui). Il manquait tout le reste :
 *
 *   - le brief vide, puis le brief plein : chaque section s'affiche sous son titre ;
 *   - cocher et reporter une todo SUR PLACE (rappels, todos du jour) ;
 *   - « Copier pour le daily » : le texte réellement mis dans le presse-papiers ;
 *   - écarter une session, une vérification, une attente, puis « Tout réafficher » ;
 *   - chaque bouton : répondre à une session, voir / corriger une vérification, relire les
 *     remarques jamais envoyées, reprendre un suivi, lancer / pousser / créer la MR, reprendre
 *     un merge, voir l'historique git filtré, ouvrir la page d'un agent, relire une
 *     connaissance, reviewer une MR fraîche, ouvrir une MR (fraîche ou dormante), voir les
 *     prêtes à merger.
 *
 * Les sections qui dépendent d'une veille ou d'un service tiers (conteneurs tombés, CI rouge,
 * nettoyage des branches) vivent dans e2e-menu-notes-brief-veille.
 *
 * Un seul `startApp()` ; rien de `src/` n'est chargé en tête de fichier. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  startApp, makeRemoteRepo, waitForJobs, attendreServeur,
  navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR, afficherMenusOptionnels,
} = require('./helpers/app');
const { briefToutDeplie, ouvrirBrief, fermerBrief } = require('./helpers/brief');

const { dispo } = navigateurDispo();

describe('Menu Notes · Aujourd’hui', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let navigateur; let page; let repo; let repoId;
  const erreurs = [];
  const id = {};          // iid → id interne des MR
  const s = {};           // identifiants des objets posés pour le brief

  const brief = async () => (await app.api('GET', '/api/brief')).body;
  const ilYA = (jours) => new Date(Date.now() - jours * 86400e3).toISOString();

  before(async () => {
    app = await startApp();
    repo = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'remote-')));
    await app.configure();
    repoId = (await app.api('POST', '/api/repos', { url: repo.url, project: 'grp/app' })).body.id;

    navigateur = await lancerNavigateur();
    page = await navigateur.newPage({ viewport: { width: 1500, height: 1000 } });
    page.on('pageerror', (e) => erreurs.push(e.message));
    // Le brief mène à Git, un menu replié par défaut.
    await afficherMenusOptionnels(page);
    // Le presse-papiers d'un navigateur sans tête ne se relit pas : on garde ce qui y part.
    await page.addInitScript(() => {
      window.__copies = [];
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async (t) => { window.__copies.push(String(t)); }, readText: async () => window.__copies.at(-1) || '' },
      });
    });
    await page.goto(app.base);
    await briefToutDeplie(page);
  });

  after(async () => {
    if (navigateur) await navigateur.close();
    if (app) await app.stop();
  });

  // Notes → Aujourd'hui, brief RECHARGÉ (le sous-onglet relit /api/brief à chaque clic).
  const allerBrief = async () => {
    await page.evaluate(() => document.querySelectorAll('.modal:not([hidden])').forEach((m) => { m.hidden = true; }));
    await ouvrirBrief(page);
  };

  /* Tout ce qui remplit le brief, posé comme l'application le poserait. Les MR viennent du
     faux GitLab et d'un VRAI dépôt (le viewer des remarques a besoin d'un diff) ; ce qu'aucune
     API ne fabrique (une session arrêtée sur une question, un merge laissé à moitié) est écrit
     en base, comme dans e2e-veille. */
  async function peupler() {
    const d = app.db;
    const now = new Date().toISOString();
    const mr = (iid, titre, creee) => ({
      iid, title: titre, state: 'opened', source_branch: repo.branch, target_branch: 'main',
      web_url: `https://gitlab.test/grp/app/-/merge_requests/${iid}`, sha: repo.branchSha,
      created_at: creee, author: { name: 'Alice' },
      diff_refs: { base_sha: repo.mainSha, start_sha: repo.mainSha, head_sha: repo.branchSha },
    });
    app.state.mrs['grp/app'] = [
      mr(31, 'Fraîche du matin', now),
      mr(32, 'Endormie depuis longtemps', '2026-03-01T10:00:00.000Z'),
      mr(33, 'Prête à partir', '2026-03-02T10:00:00.000Z'),
      mr(34, 'Remarques en souffrance', '2026-03-03T10:00:00.000Z'),
    ];
    for (const iid of [31, 32, 33, 34]) app.state.changes[`grp/app!${iid}`] = [{ new_path: 'src/app.js' }];
    await app.api('POST', '/api/discover');
    for (const m of (await app.api('GET', '/api/mrs')).body) id[m.iid] = m.id;
    for (const iid of [32, 33, 34]) {
      await app.api('POST', `/api/mrs/${id[iid]}/review`, { explain: false });
      await waitForJobs(app.api);
    }
    // !32 dort : sa review a dix jours. !33 est notée 9/10 et vérifiée verte.
    d.prepare('UPDATE review SET updated_at = ? WHERE mr_id = ?').run(ilYA(10), id[32]);
    d.prepare('UPDATE review SET note_value = 0.9 WHERE mr_id = ?').run(id[33]);
    /* « Prête » se lit sur ce que le rapport AFFICHE : sa note (9/10), et plus aucun constat bloquant ouvert —
       la règle unique (`review/decision.js`) refuse une bonne note à côté d'un bloquant. */
    fs.writeFileSync(d.prepare('SELECT md_path FROM review WHERE mr_id = ?').get(id[33]).md_path,
      '# Revue de !33\n\nDu texte.\n\n## Note globale\n\n**9/10**\n', 'utf8');
    d.prepare("UPDATE finding SET status = 'resolved' WHERE mr_id = ?").run(id[33]);
    d.prepare(`INSERT INTO verification (verifier_name, status, verdict, targets_json, finished_at, created_at)
      VALUES ('V', 'done', 'verified_pass', ?, ?, ?)`).run(JSON.stringify([{ mr_id: id[33], repo_id: repoId }]), now, now);
    // Une vérification ROUGE sur !31 (sans SHA : jamais périmée), et deux tests imputables.
    s.verif = d.prepare(`INSERT INTO verification (verifier_name, status, verdict, targets_json, imputable_json, finished_at, created_at)
      VALUES ('Tests d’intégration', 'done', 'verified_fail', ?, ?, ?, ?)`)
      .run(JSON.stringify([{ mr_id: id[31], repo_id: repoId, branch: repo.branch }]),
        JSON.stringify([{ test: 'panier.total' }, { test: 'panier.remise' }]), now, now).lastInsertRowid;
    // Deux remarques inline jamais envoyées sur !34.
    for (const ligne of [1, 2]) {
      d.prepare(`INSERT INTO mr_comment_draft (mr_id, new_path, new_line, body, created_at, updated_at)
        VALUES (?, 'src/app.js', ?, 'à revoir', ?, ?)`).run(id[34], ligne, ilYA(2), ilYA(2));
    }

    const tache = (prompt, statut, extra = {}) => d.prepare(`INSERT INTO task
      (repo_id, prompt, branch, status, kind, created_at, updated_at, followup_draft, finished_at)
      VALUES (?, ?, ?, ?, 'code', ?, ?, ?, ?)`).run(repoId, prompt, extra.branch || 'feat/brief', statut, now, now,
      extra.followup || null, extra.finished || null).lastInsertRowid;
    const cible = (taskId, statut, branche) => d.prepare(`INSERT INTO task_target (task_id, repo_id, branch, status, updated_at)
      VALUES (?, ?, ?, ?, ?)`).run(taskId, repoId, branche, statut, now);
    // Une session arrêtée sur une question.
    s.question = tache('Quelle base de test utiliser ?', 'needs_input', { branch: 'feat/question' });
    cible(s.question, 'needs_input', 'feat/question');
    // Les trois attentes : jamais lancée, commitée non poussée, poussée sans MR.
    s.aLancer = tache('Ajouter un healthcheck', 'new', { branch: 'feat/health' });
    cible(s.aLancer, 'new', 'feat/health');
    s.aPousser = tache('Renommer le module', 'done', { branch: 'feat/rename' });
    cible(s.aPousser, 'committed', 'feat/rename');
    s.sansMr = tache('Corriger la remise', 'done', { branch: 'feat/remise' });
    cible(s.sansMr, 'pushed', 'feat/remise');
    // Un suivi écrit et jamais envoyé.
    s.suivi = tache('Refondre le cache', 'done', { branch: 'feat/cache', followup: 'Ajoute aussi les tests du cache', finished: now });
    cible(s.suivi, 'done', 'feat/cache');

    // Git : un merge en conflit, une suppression de branche refusée.
    d.prepare(`INSERT INTO git_merge (repo_id, source_branch, target_branch, dir, status, created_at, updated_at)
      VALUES (?, 'main', 'release/2.0', '/tmp/merge-brief', 'conflict', ?, ?)`).run(repoId, now, now);
    d.prepare(`INSERT INTO git_op (batch_id, created_at, action, repo_id, project, ref_name, status, error)
      VALUES ('lot-brief', ?, 'delete_branch', ?, 'grp/app', 'old/feature', 'error', 'protected branch')`).run(now, repoId);

    // Un agent a réécrit une page cette nuit ; un autre attend qu'on valide sa connaissance.
    const pageAgent = (await app.api('POST', '/api/notes', { title: 'Carte des services', content: 'écrite par l’agent' })).body;
    s.pageAgent = pageAgent.id;
    const doc = await app.api('POST', '/api/agents', { name: 'Veilleur de nuit', kind: 'explore' });
    assert.equal(doc.status, 201, doc.text);
    d.prepare("UPDATE agent SET output_kind = 'note_page', output_ref = ? WHERE id = ?").run(String(pageAgent.id), doc.body.id);
    d.prepare(`INSERT INTO task (repo_id, prompt, branch, status, kind, agent_id, agent_name, created_at, updated_at, finished_at)
      VALUES (?, 'documenter', 'agent/doc', 'done', 'explore', ?, 'Veilleur de nuit', ?, ?, ?)`).run(repoId, doc.body.id, now, now, now);
    const carto = await app.api('POST', '/api/agents', { name: 'Cartographe d’essai', kind: 'explore' });
    assert.equal(carto.status, 201, carto.text);
    s.cartographe = carto.body.id;
    d.prepare(`INSERT INTO agent_knowledge (agent_id, version, md_path, status, created_at)
      VALUES (?, 1, 'inexistant.md', 'pending', ?)`).run(carto.body.id, now);

    // L'activité d'hier : un merge (les ouvertures, la découverte vient de les écrire).
    d.prepare("INSERT INTO feed (type, mr_iid, project, title, at) VALUES ('mr_merged', 12, 'grp/app', 'x', ?)").run(now);

    // Un rappel échu, une todo haute sans échéance.
    s.rappel = (await app.api('POST', '/api/todos', { title: 'Relancer le support', due_at: ilYA(0.1) })).body.id;
    s.haute = (await app.api('POST', '/api/todos', { title: 'Préparer la mise en prod', priority: 'high' })).body.id;
  }

  test('sans rien à dire, le brief salue, date, et le dit', async () => {
    await allerBrief();
    assert.equal(await page.locator('#briefBox .brief-hello').innerText(), 'Bonjour');
    assert.match(await page.locator('#briefBox .brief-date').innerText(), /\d{4}/);
    assert.match(await page.locator('#briefBox').innerText(), /Rien ne réclame ton attention/);
    assert.equal(await page.locator('#briefBox .brief-sec').count(), 0, 'aucune section vide n’est rendue');
    // Le daily d'un matin calme se copie aussi.
    await page.locator('#briefCopy').click();
    await page.waitForFunction(() => window.__copies.length === 1);
    assert.equal(await page.evaluate(() => window.__copies[0]), 'Rien ne réclame ton attention');
  });

  test('plein, le brief range chaque chose sous son titre', async () => {
    await peupler();
    await allerBrief();
    /* « À FAIRE MAINTENANT » d'abord : cinq lignes, la plus coûteuse à oublier en tête — une
       session arrêtée sur une question. Le reste suit en sections (toutes dépliées ici). */
    await page.waitForFunction(() => document.querySelectorAll('#briefBox [data-brief-now] .brief-item').length === 5);
    const premiere = page.locator('#briefBox [data-brief-now] .brief-item').first();
    assert.equal(await premiere.locator('[data-brief-session]').count(), 1, 'une session bloquée ouvre « À faire maintenant »');
    assert.match(await page.locator('#briefBox [data-brief-now] .brief-hint').innerText(), /autres? attend/);
    // textContent et non innerText : les titres sont mis en capitales par la feuille de style.
    const titres = await page.locator('#briefBox .brief-reste-secs .brief-sec h3').allTextContents();
    for (const t of ['MR à reviewer', 'MR dormantes', 'Activité depuis hier']) {
      assert.ok(titres.some((x) => x.trim() === t), `section « ${t} » absente : ${titres.join(' | ')}`);
    }
    assert.ok(titres.some((x) => /agent/i.test(x)), `la section des agents : ${titres.join(' | ')}`);
    // Chaque section du reste a son compteur.
    assert.equal(await page.locator('#briefBox [data-brief-chip]').count(), titres.length);
    // Et ce qu'elles disent — où que la ligne soit rangée, en tête ou dans sa section.
    const tout = await page.locator('#briefBox').innerText();
    assert.match(tout, /2 tests cassés/);
    assert.match(tout, /panier\.total/);
    assert.match(tout, /2 commentaires en attente/);
    assert.match(tout, /1 session jamais lancée/);
    assert.match(tout, /1 projet commité, pas encore poussé/);
    assert.match(tout, /1 branche poussée sans merge request/);
    assert.match(tout, /reviewée il y a 10 jours/);
    assert.match(tout, /1 merge request ne demande plus rien/);
    assert.match(tout, /1 MR mergée · 4 nouvelles · 2 vérifications/);
    assert.match(tout, /main → release\/2\.0/);
    assert.match(tout, /1 opération en échec — old\/feature/);
    // Une ligne n'est jamais dite deux fois : chaque session bloquée apparaît une seule fois.
    for (const id of await page.locator('#briefBox [data-brief-session]').evaluateAll((els) => els.map((e) => `${e.dataset.briefKind}:${e.dataset.briefSession}`))) {
      const [k, n] = id.split(':');
      assert.equal(await page.locator(`#briefBox [data-brief-session="${n}"][data-brief-kind="${k}"]`).count(), 1, `${id} en double`);
    }
  });

  test('par défaut, le reste se lit en compteurs repliés ; un compteur déplie sa section, et s’en souvient', async () => {
    await page.evaluate(() => localStorage.removeItem('mergerie_brief_ouvertes'));
    await allerBrief();
    await page.waitForSelector('#briefBox [data-brief-chip]');
    const visibles = () => page.locator('#briefBox .brief-reste-secs > .brief-sec:not([hidden])').count();
    assert.equal(await visibles(), 0, 'tout le reste est replié');
    // « À faire maintenant » reste, lui, toujours ouvert.
    assert.equal(await page.locator('#briefBox [data-brief-now]').isVisible(), true);
    const chip = page.locator('#briefBox [data-brief-chip="stale"]');
    assert.match(await chip.innerText(), /MR dormantes\s*1/);
    await chip.click();
    await page.locator('#briefBox .brief-sec[data-brief-key="stale"]').waitFor({ state: 'visible' });
    assert.equal(await chip.getAttribute('aria-expanded'), 'true');
    await allerBrief();
    await page.locator('#briefBox .brief-sec[data-brief-key="stale"]').waitFor({ state: 'visible' });
    assert.equal(await visibles(), 1, 'seule la section dépliée l’est restée');
    await briefToutDeplie(page);
  });

  test('« les miennes » : seules les merge requests où je suis auteur, relecteur ou assigné', async () => {
    const brief = async (q = '') => (await app.api('GET', `/api/brief${q}`)).body;
    let b = await brief();
    assert.equal(b.mine_available, true, 'l’identité de la forge est connue');
    assert.equal(b.mine, false, 'sans ?moi=1, toute l’équipe — le contrat d’avant');
    assert.ok(b.fresh_mrs.some((m) => m.id === id[31]));
    // !31 est d'Alice : elle n'est pas à moi.
    b = await brief('?moi=1');
    assert.equal(b.mine, true);
    assert.ok(!b.fresh_mrs.some((m) => m.id === id[31]), 'la MR d’une autre ne compte pas');
    // On me la demande en relecture : elle devient mienne, et entre dans « À faire maintenant ».
    const avant = b.now_total;
    app.db.prepare("UPDATE mr SET reviewers = 'testeur' WHERE id = ?").run(id[31]);
    b = await brief('?moi=1');
    assert.ok(b.fresh_mrs.some((m) => m.id === id[31]), 'demandée en relecture : elle est à moi');
    assert.equal(b.now_total, avant + 1, 'et elle compte dans ce qu’il y a à faire, une seule fois');
    // Elle est dite dans « On t'attend » (e2e-brief-nouvelles), et marquée pour ne pas l'être deux fois.
    assert.deepEqual(b.waiting.map((m) => m.id), [id[31]]);
    assert.equal(b.fresh_mrs.find((m) => m.id === id[31]).in_waiting, true);

    // À l'écran : « Les miennes » par défaut, « Toute l'équipe » se choisit et se retient.
    await page.evaluate(() => localStorage.removeItem('mergerie_brief_tout'));
    await allerBrief();
    await page.locator('#briefBox [data-brief-tout="0"].active').waitFor();
    await page.locator('#briefBox [data-brief-tout="1"]').click();
    await page.locator('#briefBox [data-brief-tout="1"].active').waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem('mergerie_brief_tout')), '1');
    app.db.prepare("UPDATE mr SET reviewers = '' WHERE id = ?").run(id[31]);
  });

  /* Le brief n'a plus d'onglet : ce qu'il sait doit se lire sur les MENUS. La pastille orange de Reviews porte
     donc, en plus des rapports faibles, les remarques jamais envoyées et les MR dormantes — et sa bulle détaille. */
  test('la pastille orange du menu Reviews compte aussi les remarques jamais envoyées et les MR dormantes', async () => {
    await allerBrief();
    await fermerBrief(page);
    const b = (await app.api('GET', '/api/brief?leger=1&moi=1')).body;
    const attendu = b.drafts.length + b.stale_mrs.length;
    assert.ok(b.drafts.length >= 1 && b.stale_mrs.length >= 1, 'le jeu de données porte un brouillon et une dormante');
    await page.waitForFunction((n) => {
      const el = document.querySelector('#navLowScores');
      return !el.hidden && Number(el.textContent) === n + (Number(el.dataset.faibles) || 0);
    }, attendu);
    const bulle = await page.locator('#navLowScores').getAttribute('aria-label');
    assert.match(bulle, /remarques jamais envoyées/);
    assert.match(bulle, /qui dor/);
  });

  test('la pastille « À faire » de l’en-tête compte, et son panneau montre les cinq premières lignes', async () => {
    await allerBrief();
    const total = (await app.api('GET', '/api/brief')).body.now_total;
    assert.ok(total > 5);
    await page.waitForFunction((n) => document.querySelector('#aFaireN').textContent === String(n) && !document.querySelector('#aFaireN').hidden, total);
    await fermerBrief(page);
    // Depuis un autre écran : le panneau s'ouvre là où l'on est.
    await page.locator('nav button[data-tab="review"]').click();
    await page.waitForSelector('#tab-review.active');
    await page.locator('#aFaireBtn').click();
    await page.locator('#aFairePanel:not([hidden]) .brief-item').first().waitFor();
    assert.equal(await page.locator('#aFairePanel .brief-item').count(), 5);
    assert.equal(await page.locator('#aFaireBtn').getAttribute('aria-expanded'), 'true');
    await page.keyboard.press('Escape');
    await page.locator('#aFairePanel').waitFor({ state: 'hidden' });
    // « Ouvrir le brief complet » ouvre sa fenêtre, par-dessus l'écran où l'on est.
    await page.locator('#aFaireBtn').click();
    await page.locator('#aFairePanel [data-afaire-brief]').click();
    await page.waitForSelector('#briefModal:not([hidden]) #briefBox:not(.en-relecture) .brief-head');
    assert.equal(await page.locator('#aFairePanel').isHidden(), true);
    assert.equal(await page.locator('#tab-review').isVisible(), true, 'l’écran où l’on était n’a pas bougé');
    await fermerBrief(page);
  });

  test('« Copier pour le daily » met le résumé du brief dans le presse-papiers', async () => {
    await allerBrief();
    const avant = await page.evaluate(() => window.__copies.length);
    await page.locator('#briefCopy').click();
    await page.waitForFunction((n) => window.__copies.length === n + 1, avant);
    const texte = await page.evaluate(() => window.__copies.at(-1));
    assert.match(texte, /Activité depuis hier : .*1 MR mergée/);
    assert.match(texte, /MR à reviewer : 1/);
    assert.match(texte, /MR dormantes : 1/);
    assert.match(texte, /Prêtes à merger : 1/);
    assert.match(texte, /Sessions de dev en attente : 3/);
    assert.match(texte, /Vérifications en échec : 1/);
    await page.locator('.toast', { hasText: 'Brief copié.' }).first().waitFor();
  });

  test('un rappel se reporte d’une heure, sans quitter le brief', async () => {
    await allerBrief();
    const ligne = page.locator(`#briefBox .todo-row[data-todo="${s.rappel}"]`);
    await ligne.locator('[data-snooze="hour"]').click();
    await attendreServeur(async () => {
      const t = (await app.api('GET', '/api/todos?status=open')).body.todos.find((x) => x.id === s.rappel);
      return t && new Date(t.due_at).getTime() > Date.now() + 50 * 60e3;
    }, 'l’échéance est repoussée d’une heure');
    await page.locator('.toast', { hasText: 'Rappel repoussé.' }).first().waitFor();
    assert.equal(await page.locator('#briefModal').isVisible(), true, 'on reste sur le brief');
  });

  test('cocher une todo du jour dans le brief la fait, et elle quitte le brief', async () => {
    await allerBrief();
    const ligne = () => page.locator(`#briefBox .todo-row[data-todo="${s.haute}"]`);
    await ligne().waitFor();
    // `click()` : la ligne disparaît au succès, `check()` voudrait la relire.
    await ligne().locator('.todo-check').click();
    await attendreServeur(async () => {
      const t = (await app.api('GET', '/api/todos?status=done')).body.todos.find((x) => x.id === s.haute);
      return Boolean(t);
    }, 'la todo est faite côté serveur');
    await page.waitForFunction((tid) => !document.querySelector(`#briefBox .todo-row[data-todo="${tid}"]`), s.haute);
  });

  test('écarter une vérification et une attente, puis tout réafficher ; une session arrêtée ne s’écarte pas', async () => {
    await allerBrief();
    /* « Ce qui t'attend » est la liste commune (`jobs/attentes.js`) : masquée ici, elle compterait encore dans
       Supervision, la pastille et le Live. Elle s'en va quand on y répond — pas de croix. */
    await page.waitForSelector(`#briefBox [data-brief-session="${s.question}"]`);
    assert.equal(await page.locator(`#briefBox [data-brief-hide="session:${s.question}"]`).count(), 0);
    for (const cle of [`verification:${s.verif}`, 'sess:to_run']) {
      await page.locator(`#briefBox [data-brief-hide="${cle}"]`).click();
      await page.waitForFunction((c) => !document.querySelector(`#briefBox [data-brief-hide="${c}"]`), cle);
    }
    const b = await brief();
    assert.equal(b.hidden_count, 2);
    assert.ok(b.sessions.some((x) => x.task_id === s.question), 'la session arrêtée reste servie');
    assert.ok(!b.verifications.some((x) => x.verification_id === s.verif));
    assert.equal(b.pending_sessions.to_run, 0);
    await page.waitForFunction(() => /2 éléments écartés du brief/.test(document.querySelector('#briefBox').textContent));

    await page.locator('#briefRestore').click();
    await attendreServeur(async () => (await brief()).hidden_count === 0, 'plus rien d’écarté');
    await page.waitForSelector(`#briefBox [data-brief-hide="verification:${s.verif}"]`);
    assert.equal(await page.locator('#briefRestore').count(), 0);
  });

  test('toute ligne a sa croix : todo, remarques, suivi, git, agent, prêtes à merger — écartées sans être touchées', async () => {
    const todo = (await app.api('POST', '/api/todos', { title: 'Écrire la note de version', priority: 'high' })).body.id;
    await allerBrief();
    const cles = [`[data-brief-hide="todo:${todo}"]`, '[data-brief-hide^="brouillon:"]', '[data-brief-hide^="suivi:"]',
      '[data-brief-hide^="git:"]', '[data-brief-hide^="agent:"]', '[data-brief-hide="section:ready"]'];
    /* Chaque écart recharge le brief : entre le clic et le nouveau rendu, la boîte peut être vide un
       instant. On attend donc que le serveur ait compté l'écart, puis que la croix SUIVANTE soit là —
       compter tout de suite lisait 0 sur un runner lent, au milieu du rendu. */
    for (const [i, sel] of cles.entries()) {
      /* Compter DANS la page, au même instant que l'attente : un `waitFor` puis un `count()` séparés
         laissaient un rendu du brief (la boîte vidée puis réécrite) passer entre les deux, et lire 0. */
      const avant = await page.waitForFunction((q) => document.querySelectorAll(`#briefBox ${q}`).length || false, sel, { timeout: 30000 })
        .then((h) => h.jsonValue()).catch(() => 0);
      assert.ok(avant > 0, `une croix ${sel}`);
      await page.locator(`#briefBox ${sel}`).first().click();
      await attendreServeur(async () => (await brief()).hidden_count === i + 1, `écartée : ${sel}`);
      await page.waitForFunction(([q, n]) => document.querySelectorAll(`#briefBox ${q}`).length < n, [sel, avant]);
    }
    const b = await brief();
    assert.equal(b.hidden_count, cles.length);
    assert.ok(![...b.todos, ...b.reminders].some((x) => x.id === todo), 'la todo quitte le brief');
    assert.equal(b.ready_to_merge, 0);
    assert.deepEqual(b.hidden_sections, ['ready']);
    // Écarter n'est pas faire : la todo reste à faire dans sa liste.
    assert.ok((await app.api('GET', '/api/todos?status=open')).body.todos.some((x) => x.id === todo));

    await page.locator('#briefRestore').click();
    await attendreServeur(async () => (await brief()).hidden_count === 0, 'plus rien d’écarté');
    await page.waitForSelector(`#briefBox [data-brief-hide="todo:${todo}"]`);
    await app.api('PUT', `/api/todos/${todo}`, { status: 'done' });
  });

  test('une ligne de section de plugin reçoit sa croix, clé = son titre ; écartée, elle n’est plus rendue', async () => {
    const r = await page.evaluate(() => {
      const corps = '<div class="brief-item"><div class="brief-item-title">web-1</div><span>il y a 5 s</span></div>'
        + '<div class="brief-item"><div class="brief-item-title">db-1</div></div>';
      const tout = pluginsBriefLignes('tombes', corps, new Set());
      const sansWeb = pluginsBriefLignes('tombes', corps, new Set(['plugin:tombes:web-1']));
      const rien = pluginsBriefLignes('tombes', corps, new Set(['plugin:tombes:web-1', 'plugin:tombes:db-1']));
      const libre = pluginsBriefLignes('tombes', '<p>Un texte sans ligne</p>', new Set());
      const cles = (h) => [...new DOMParser().parseFromString(h, 'text/html').querySelectorAll('[data-brief-hide]')].map((b) => b.dataset.briefHide);
      return { tout: cles(tout), sansWeb: cles(sansWeb), rien, libre };
    });
    assert.deepEqual(r.tout, ['section:plugin:tombes:web-1', 'section:plugin:tombes:db-1']);
    assert.deepEqual(r.sansWeb, ['section:plugin:tombes:db-1']);
    assert.equal(r.rien, '', 'toutes écartées : la section disparaît');
    assert.match(r.libre, /Un texte sans ligne/, 'un corps sans ligne reste tel quel');
  });

  test('« Répondre » mène à la session arrêtée sur sa question', async () => {
    await allerBrief();
    await page.locator(`#briefBox [data-brief-session="${s.question}"]`).click();
    await page.waitForSelector('#tab-task.active');
    await page.waitForFunction((t) => window.location.hash === `#/sessions/code/${t}`, s.question);
    await page.locator(`#taskList .task-row[data-task="${s.question}"]`).waitFor();
  });

  test('un suivi jamais envoyé mène à sa session', async () => {
    await allerBrief();
    assert.match(await page.locator('#briefBox').innerText(), /Ajoute aussi les tests du cache/);
    await page.locator(`#briefBox [data-brief-session="${s.suivi}"]`).click();
    await page.waitForSelector('#tab-task.active');
    await page.waitForFunction((t) => window.location.hash === `#/sessions/code/${t}`, s.suivi);
  });

  test('« Voir le rapport » ouvre la vérification rouge', async () => {
    await allerBrief();
    await page.locator(`#briefBox [data-brief-verif="${s.verif}"]`).click();
    await page.waitForSelector('#verifyModal:not([hidden])');
    await page.waitForSelector('#verifyFix:not([hidden])');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#verifyModal', { state: 'hidden' });
  });

  test('« Corriger » depuis le brief crée la session de correction et mène à Dev IA', async () => {
    const avant = app.db.prepare('SELECT COUNT(*) c FROM task').get().c;
    await allerBrief();
    await page.locator(`#briefBox [data-brief-verif-fix="${s.verif}"]`).click();
    await attendreServeur(async () => app.db.prepare('SELECT COUNT(*) c FROM task').get().c === avant + 1,
      'une session de correction est créée');
    const t = app.db.prepare('SELECT * FROM task ORDER BY id DESC LIMIT 1').get();
    assert.equal(t.status, 'new', 'préparée, pas lancée');
    assert.match(t.prompt, /panier\.total/);
    await page.waitForSelector('#tab-task.active');
    await page.waitForSelector('#verifyModal', { state: 'hidden' });
  });

  test('« Les relire et les envoyer » ouvre le viewer de la MR aux remarques', async () => {
    await allerBrief();
    await page.locator(`#briefBox [data-brief-drafts="${id[34]}"]`).click();
    await page.waitForSelector('#splitView:not([hidden])');
    await page.waitForFunction((m) => window.location.hash === `#/reviews/${m}`, id[34]);
    await page.keyboard.press('Escape');
    await page.waitForSelector('#splitView', { state: 'hidden' });
  });

  test('les trois attentes mènent à Dev IA, sur le codage', async () => {
    for (const cle of ['to_run', 'to_push', 'to_mr']) {
      await allerBrief();
      await page.locator(`#briefBox [data-brief-sess-go="${cle}"]`).click();
      await page.waitForSelector('#tab-task.active');
      await page.waitForSelector('#tab-task .subnav [data-kind="code"].active');
    }
    // La ligne elle-même mène aussi à Dev IA.
    await allerBrief();
    await page.locator('#briefBox [data-brief-sess="to_mr"] .brief-item-title').click();
    await page.waitForSelector('#tab-task.active');
  });

  test('« Reprendre » un merge mène à Git → Merge', async () => {
    await allerBrief();
    await page.locator('#briefBox [data-brief-merge]').click();
    await page.waitForSelector('#tab-git.active');
    await page.waitForSelector('#gsub-merge.active');
  });

  test('« Voir l’historique » d’une opération en échec filtre l’historique git', async () => {
    await allerBrief();
    await page.locator('#briefBox [data-brief-gitop="grp/app"]').click();
    await page.waitForSelector('#tab-git.active');
    await page.waitForSelector('#gsub-history.active');
    assert.equal(await page.locator('#gitHistFilter').inputValue(), 'grp/app');
    assert.equal(await page.locator('#gitHistErrOnly').isChecked(), true, 'les seuls échecs');
  });

  test('la page écrite par un agent s’ouvre depuis le brief', async () => {
    await allerBrief();
    await page.locator(`#briefBox [data-brief-agent-page="${s.pageAgent}"]`).click();
    await page.waitForSelector('#notesSubPages:not([hidden])');
    await page.waitForFunction(() => document.querySelector('#pageTitle') && (document.querySelector('#pageTitle') || {}).value === 'Carte des services');
  });

  test('une connaissance à valider ouvre la fenêtre de relecture de l’agent', async () => {
    await allerBrief();
    await page.locator(`#briefBox [data-brief-agent-review="${s.cartographe}"]`).click();
    await page.waitForSelector('#tab-agents.active');
    await page.waitForSelector('#knowledgeModal:not([hidden])');
    assert.match(await page.locator('#knowledgeTitle').innerText(), /Cartographe d’essai/);
    await page.keyboard.press('Escape');
    await page.waitForSelector('#knowledgeModal', { state: 'hidden' });
  });

  test('une MR du brief (fraîche ou dormante) s’ouvre sur son rapport', async () => {
    for (const iid of [32, 31]) {
      await allerBrief();
      await page.locator(`#briefBox [data-brief-mr="${id[iid]}"] .brief-item-title`).first().click();
      await page.waitForSelector('#tab-review.active');
      await page.waitForFunction((m) => window.location.hash === `#/reviews/${m}`, id[iid]);
    }
  });

  test('une MR fraîche se reviewe depuis le brief, sans le quitter', async () => {
    await allerBrief();
    await page.locator(`#briefBox [data-brief-review="${id[31]}"]`).first().click();
    await attendreServeur(async () => (await app.api('GET', `/api/mrs/${id[31]}`)).body.review != null,
      'la review de !31 est faite', 60000);
    await waitForJobs(app.api);
    assert.equal(await page.locator('#briefModal').isVisible(), true, 'le bouton ne referme pas le brief');
  });

  test('« Les voir » mène aux MR reviewées', async () => {
    await allerBrief();
    await page.locator('#briefBox [data-brief-pretes]').click();
    await page.waitForSelector('#tab-review.active');
    await page.waitForSelector('[data-seg="reviewed"].active');
  });

  /* Une session arrêtée sur une question posait aussi une todo automatique « Répondre à l'IA — session #N » : le brief
     disait deux fois la même chose. L'outil n'en pose plus ; la session, elle, reste dans « À faire maintenant ». */
  test('une session qui attend n’est dite qu’une fois : sa ligne, et aucune todo automatique', async () => {
    const b = (await app.api('GET', '/api/brief')).body;
    assert.ok(b.sessions.some((x) => x.kind === 'code' && Number(x.task_id) === Number(s.question)), 'la session est dans le brief');
    assert.equal([...b.todos, ...b.reminders].some((t) => /session_question|local_question|ask_question|chaine_verif|verify_fail/.test(t.auto_kind || '')), false);
  });

  test('aucune erreur JavaScript pendant tout ce parcours', () => {
    assert.deepEqual(erreurs, []);
  });
});
