'use strict';
/* LE BRIEF DIT CE QUE LA REVIEW A FAIT GAGNER : la section « Résolu avant le merge » (les merge requests mergées
 * depuis sept jours où un défaut bloquant ou majeur relevé par la review a été corrigé), et la nouvelle « Mergée
 * par … » de ma propre merge request, qui le dit aussi.
 *
 * Le chiffre ne vaut que s'il est compté serré. Ce fichier prouve chaque exclusion : un constat mineur, un constat
 * simplement disparu, un constat revenu et encore ouvert, un constat rejeté à la main, une correction établie par
 * une passe d'APRÈS le merge, une merge request encore ouverte, un merge de plus de sept jours.
 *
 * Les passes sont écrites en base, comme le suivi de résolution les écrirait : ce qu'on prouve ici est la règle de
 * comptage et son affichage, pas le suivi lui-même. Le rapport, lui, ne porte pas de ligne à part : son bandeau
 * « N résolus » et ses coches le disent déjà. Un seul `startApp()`. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  startApp, makeRemoteRepo, waitForJobs, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR,
} = require('./helpers/app');
const { briefToutDeplie, ouvrirBrief } = require('./helpers/brief');

const { dispo } = navigateurDispo();

describe('Brief · ce que la review a fait corriger avant le merge', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let navigateur; let page; let repo;
  const erreurs = [];
  const id = {};
  const P = 'grp/app';
  const dans = (s) => new Date(Date.now() + s * 1000).toISOString();
  const gains = async (q = '') => (await app.api('GET', `/api/brief${q}`)).body.gains;

  // Une passe de plus, copiée de la première (les colonnes obligatoires viennent avec), à la date voulue.
  const passe = (mrId, version, quand) => app.db.prepare(`INSERT INTO review_version
      (mr_id, version, md_path, explanation_path, note_value, reviewed_sha, kind, created_at)
    SELECT mr_id, ?, md_path, explanation_path, note_value, reviewed_sha, kind, ? FROM review_version
    WHERE mr_id = ? AND version = 1`).run(version, quand, mrId);
  const constat = (mrId, version, nom, gravite, statut) => app.db.prepare(`INSERT INTO finding
      (mr_id, version, fingerprint, file, line, severity, title, status, created_at)
    VALUES (?, ?, ?, ?, 12, ?, ?, ?, ?)`).run(mrId, version, `fp-${nom}`, `src/${nom}.js`, gravite, `Défaut ${nom}`, statut, dans(0));

  before(async () => {
    app = await startApp();
    repo = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'remote-')));
    await app.configure();
    await app.api('POST', '/api/repos', { url: repo.url, project: P });
    const mr = (iid, titre, auteur) => ({
      iid, title: titre, state: 'opened', source_branch: repo.branch, target_branch: 'main',
      web_url: `https://gitlab.test/${P}/-/merge_requests/${iid}`, sha: repo.branchSha,
      created_at: '2026-03-01T10:00:00.000Z', author: auteur,
      diff_refs: { base_sha: repo.mainSha, start_sha: repo.mainSha, head_sha: repo.branchSha },
    });
    // !51 est à moi (`testeur`, le compte du jeton), !52 est d'Alice.
    app.state.mrs[P] = [mr(51, 'Remise fidélité', { name: 'Testeur', username: 'testeur' }), mr(52, 'Tri des commandes', { name: 'Alice', username: 'alice' })];
    for (const iid of [51, 52]) app.state.changes[`${P}!${iid}`] = [{ new_path: 'src/app.js' }];
    await app.api('POST', '/api/discover');
    for (const m of (await app.api('GET', '/api/mrs')).body) id[m.iid] = m.id;
    for (const iid of [51, 52]) {
      await app.api('POST', `/api/mrs/${id[iid]}/review`, { explain: false });
      await waitForJobs(app.api);
    }
    // Les constats de l'agent à blanc laissent la place à une histoire connue, sur les deux merge requests.
    app.db.prepare('DELETE FROM finding').run();
    for (const m of [id[51], id[52]]) {
      for (const [nom, g] of [['A', 'blocker'], ['B', 'major'], ['C', 'minor'], ['D', 'major'], ['E', 'blocker'], ['F', 'major']]) constat(m, 1, nom, g, 'new');
      // Passe 2 : A, B, C, E et F sont corrigés (vérifié dans git), D persiste.
      passe(m, 2, dans(1));
      for (const [nom, g] of [['A', 'blocker'], ['B', 'major'], ['C', 'minor'], ['E', 'blocker'], ['F', 'major']]) constat(m, 2, nom, g, 'resolved');
      constat(m, 2, 'D', 'major', 'persistent');
      // Passe 3 : E est revenu, D persiste toujours.
      passe(m, 3, dans(2));
      constat(m, 3, 'D', 'major', 'persistent');
      constat(m, 3, 'E', 'blocker', 'new');
      // F a été rejeté à la main après coup : personne ne l'a corrigé.
      app.db.prepare(`INSERT INTO finding_rejection (uid, mr_id, fingerprint, file, title, reason, author, created_at)
        VALUES (?, ?, 'fp-F', 'src/F.js', 'Défaut F', 'faux positif', 'moi', ?)`).run(`rj-${m}`, m, dans(2));
    }

    navigateur = await lancerNavigateur();
    page = await navigateur.newPage({ viewport: { width: 1500, height: 1000 } });
    page.on('pageerror', (e) => erreurs.push(e.message));
    await page.goto(app.base);
    await briefToutDeplie(page);
  });

  after(async () => {
    if (navigateur) await navigateur.close();
    if (app) await app.stop();
  });

  test('tant que rien n’est mergé, le brief ne revendique rien', async () => {
    assert.deepEqual(await gains(), []);
  });

  test('mergée : seuls comptent les bloquants et majeurs corrigés, vérifiés, avant le merge', async () => {
    app.db.prepare('UPDATE mr SET merged_at = ?, closed_seen = 1 WHERE id = ?').run(dans(3), id[51]);
    // Une passe faite APRÈS le merge « corrige » un bloquant de plus : elle ne compte pas.
    passe(id[51], 4, dans(10));
    constat(id[51], 4, 'G', 'blocker', 'resolved');
    constat(id[51], 4, 'D', 'major', 'persistent');
    constat(id[51], 4, 'E', 'blocker', 'persistent');

    const g = await gains();
    assert.deepEqual(g.map((m) => [m.id, m.iid, m.blocker, m.major]), [[id[51], 51, 1, 1]],
      'A et B — pas C (mineur), D (jamais corrigé), E (revenu), F (rejeté), G (après le merge) ; !52 est encore ouverte');
    assert.deepEqual((await gains('?leger=1')), [], 'la pastille de l’en-tête ne le calcule pas');
  });

  test('« les miennes » filtre la section comme le reste du brief', async () => {
    app.db.prepare('UPDATE mr SET merged_at = ?, closed_seen = 1 WHERE id = ?').run(dans(4), id[52]);
    assert.deepEqual((await gains()).map((m) => m.iid), [52, 51], 'toute l’équipe, la plus récemment mergée d’abord');
    assert.deepEqual((await gains('?moi=1')).map((m) => m.iid), [51], '!52 est d’Alice');
  });

  test('un constat seulement disparu n’est pas une correction, et un merge de plus de sept jours sort de la semaine', async () => {
    app.db.prepare("UPDATE finding SET status = 'disappeared' WHERE mr_id = ? AND status = 'resolved'").run(id[52]);
    assert.deepEqual((await gains()).map((m) => m.iid), [51]);
    app.db.prepare("UPDATE finding SET status = 'resolved' WHERE mr_id = ? AND status = 'disappeared'").run(id[52]);
    app.db.prepare('UPDATE mr SET merged_at = ? WHERE id = ?').run(dans(-8 * 86400), id[52]);
    assert.deepEqual((await gains()).map((m) => m.iid), [51]);
  });

  test('le brief le dit dans sa section, et la ligne mène au rapport', async () => {
    await ouvrirBrief(page);
    const ligne = page.locator(`#briefBox .brief-sec[data-brief-key="gains"] [data-brief-gain="${id[51]}"]`);
    await ligne.waitFor();
    const texte = await ligne.innerText();
    assert.match(texte, /!51 — Remise fidélité/);
    assert.match(texte, /1 défaut bloquant, 1 défaut majeur/);
    await ligne.locator('.brief-item-title').click();
    await page.waitForFunction((i) => location.hash === `#/reviews/${i}`, id[51]);
    assert.equal(await page.locator('#briefModal').isHidden(), true);
    // Le rapport ne répète pas le compte dans une ligne à part : son bandeau et ses coches le disent.
    await page.locator('#findingsList .finding').first().waitFor();
    assert.equal(await page.locator('#resolutionBox [data-gain]').count(), 0);
  });

  test('ma merge request mergée par un autre : la nouvelle dit aussi ce que la review a fait corriger', async () => {
    app.db.prepare("INSERT INTO mr_nouvelle (mr_id, genre, qui, n, at) VALUES (?, 'mergee', 'paul', 1, ?)").run(id[51], dans(5));
    const n = (await app.api('GET', '/api/brief')).body.news.find((x) => x.mr_id === id[51]);
    assert.deepEqual(n.gain, { blocker: 1, major: 1 });
    await ouvrirBrief(page);
    const ligne = page.locator(`#briefBox [data-brief-news="${n.id}"]`);
    await ligne.waitFor();
    assert.match(await ligne.innerText(), /Mergée par paul — résolu avant le merge : 1 défaut bloquant, 1 défaut majeur/);
  });

  test('écartée du brief, la merge request quitte la section ; les libellés existent en anglais', async () => {
    await app.api('POST', '/api/brief/hidden', { kind: 'mr', ref: String(id[51]) });
    assert.deepEqual(await gains(), []);
    await app.api('DELETE', '/api/brief/hidden');
    assert.deepEqual(await page.evaluate(() => ['notes.brief.sec.gains', 'notes.brief.news.gain'].map((k) => I18N.en[k])),
      ['Resolved before the merge', 'resolved before the merge: {what}']);
  });

  test('aucune erreur JavaScript pendant tout ce parcours', () => {
    assert.deepEqual(erreurs, []);
  });
});
