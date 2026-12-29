'use strict';
/* LE BRIEF : « DU NOUVEAU SUR TES MERGE REQUESTS » ET « ON T'ATTEND », dans un vrai navigateur.
 *
 * Deux blocs qui parlent de MOI (le compte du jeton, ici `testeur`) :
 *   - ce qui est arrivé à mes merge requests depuis le relevé précédent — remarque, approbation, CI, merge par un
 *     autre —, gardé jusqu'à ce que je l'aie vu ;
 *   - les merge requests où ma relecture est demandée et que je n'ai pas approuvées.
 *
 * Ce qui se prouve ici, et qui casserait en silence : le premier relevé ne dit rien ; rien n'est relu sur la forge
 * tant que la merge request n'a pas bougé ; trois remarques en trois tours font UNE ligne ; une CI réparée avant
 * d'avoir été vue ne se dit pas ; ce que j'ai fait moi-même n'est pas une nouvelle.
 *
 * Un seul `startApp()` ; rien de `src/` n'est chargé en tête de fichier. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  startApp, makeRemoteRepo, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR,
} = require('./helpers/app');
const { briefToutDeplie, ouvrirBrief } = require('./helpers/brief');

const { dispo } = navigateurDispo();

describe('Brief · nouvelles de mes merge requests et « on t’attend »', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let navigateur; let page; let repo;
  const erreurs = [];
  const id = {};
  let premierTour = [];   // ce que la découverte a demandé à la forge AVANT que l'écran (qui lit la CI des cartes) ne s'ouvre
  const P = 'grp/app';
  const ilYA = (jours) => new Date(Date.now() - jours * 86400e3).toISOString();
  let horloge = 0;
  const tic = () => new Date(Date.now() + (horloge += 1) * 1000).toISOString();

  const brief = async (q = '') => (await app.api('GET', `/api/brief${q}`)).body;
  const mrForge = (iid) => app.state.mrs[P].find((m) => m.iid === iid);
  const note = (qui, corps, extra = {}) => ({
    id: 5000 + (horloge += 1), body: corps, system: false, created_at: tic(),
    author: { username: qui.toLowerCase(), name: qui }, ...extra,
  });
  const remarque = (iid, qui, corps) => {
    const cle = `${P}!${iid}`;
    (app.state.discussions[cle] = app.state.discussions[cle] || []).push({ id: `d-${horloge += 1}`, notes: [note(qui, corps)] });
    mrForge(iid).updated_at = tic();
  };
  /* La CI n'est relue qu'au plus toutes les cinq minutes par merge request : un test ne les attend pas, il vieillit
     le relevé — c'est exactement ce que le temps aurait fait. */
  const vieillir = () => app.db.prepare('UPDATE mr_releve SET releve_le = ?').run(ilYA(1));
  const decouvrir = async () => { const r = await app.api('POST', '/api/discover'); assert.equal(r.status, 200, r.text); return r.body; };
  const nouvellesDe = async (iid) => (await brief()).news.filter((x) => x.mr_id === id[iid]);
  const relireIds = async () => { for (const m of app.db.prepare('SELECT id, iid FROM mr').all()) id[m.iid] = m.id; };

  const mr = (iid, titre, auteur, extra = {}) => ({
    iid, title: titre, state: 'opened', source_branch: `feat/${iid}`, target_branch: 'main',
    web_url: `https://gitlab.test/${P}/-/merge_requests/${iid}`, sha: repo.branchSha,
    created_at: ilYA(3), updated_at: ilYA(3), author: auteur,
    diff_refs: { base_sha: repo.mainSha, start_sha: repo.mainSha, head_sha: repo.branchSha },
    ...extra,
  });
  const MOI = { name: 'Testeur', username: 'testeur' };
  const ALICE = { name: 'Alice', username: 'alice' };

  before(async () => {
    app = await startApp();
    repo = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'remote-')));
    await app.configure();
    await app.api('POST', '/api/repos', { url: repo.url, project: P });
    app.state.mrs[P] = [
      mr(41, 'Remise fidélité', MOI),
      mr(42, 'Refonte du panier', ALICE, { reviewers: [{ username: 'testeur' }], created_at: ilYA(2) }),
      mr(43, 'Tri des commandes', ALICE, { created_at: new Date().toISOString() }),
    ];
    // Avant le premier relevé, !41 porte déjà une remarque de Bob et une réponse de moi.
    app.state.discussions[`${P}!41`] = [{ id: 'd-0', notes: [note('Bob', 'pourquoi ce seuil ?'), note('Testeur', 'réponse', { author: MOI })] }];
    await decouvrir();
    premierTour = app.state.calls.map((c) => c.path);
    await relireIds();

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

  test('le premier relevé ne dit rien : installer la fonction n’annonce pas les remarques déjà là', async () => {
    const b = await brief();
    assert.deepEqual(b.news, []);
    assert.equal(b.news_total, 0);
    const r = app.db.prepare('SELECT role, remarques FROM mr_releve WHERE mr_id = ?').get(id[41]);
    assert.deepEqual({ ...r }, { role: 'auteur', remarques: 1 }, 'la remarque de Bob est comptée, la mienne non');
    assert.equal(app.db.prepare('SELECT role FROM mr_releve WHERE mr_id = ?').get(id[42]).role, 'relecteur');
    assert.equal(app.db.prepare('SELECT COUNT(*) c FROM mr_releve WHERE mr_id = ?').get(id[43]).c, 0, 'une MR qui ne me concerne pas n’est pas relevée');
    assert.ok(!premierTour.some((p) => /merge_requests\/43\/(discussions|approvals|pipelines)/.test(p)), premierTour.join('\n'));
    assert.ok(!premierTour.some((p) => /merge_requests\/42\/(discussions|pipelines)/.test(p)), 'en relecture, seule mon approbation se lit');
    assert.ok(premierTour.some((p) => /merge_requests\/42\/approvals/.test(p)));
  });

  test('« on t’attend » : la merge request où ma relecture est demandée, pas les autres, et en tête de ce qu’il y a à faire', async () => {
    const b = await brief();
    assert.deepEqual(b.waiting.map((m) => m.id), [id[42]]);
    assert.equal(b.waiting[0].author, 'Alice');
    assert.equal(b.waiting[0].days, 2);
    assert.ok(b.now.some((x) => x.type === 'waiting' && x.item.id === id[42]), 'elle compte dans « À faire maintenant »');
    // Avec ou sans le filtre « les miennes » : ce bloc parle de moi dans les deux cas.
    assert.deepEqual((await brief('?moi=1')).waiting.map((m) => m.id), [id[42]]);

    await ouvrirBrief(page);
    const ligne = page.locator(`#briefBox [data-brief-now] [data-brief-attendue="${id[42]}"]`);
    await ligne.waitFor();
    assert.match(await ligne.innerText(), /Alice attend ta relecture/);
    assert.equal(await page.locator('#briefBox [data-brief-news-bloc]').count(), 0, 'sans nouvelle, pas de bloc vide');
  });

  test('tant que la merge request n’a pas bougé, rien n’est relu sur la forge', async () => {
    const avant = app.state.calls.length;
    await decouvrir();
    const depuis = app.state.calls.slice(avant).map((c) => c.path);
    // (La CI, elle, est aussi lue par les cartes de l'écran : elle ne se compte pas ici.)
    assert.ok(!depuis.some((p) => /merge_requests\/4[12]\/(discussions|approvals)/.test(p)), depuis.join('\n'));
  });

  test('une remarque, une approbation et une CI rouge deviennent trois nouvelles, en tête du brief', async () => {
    remarque(41, 'Claire', 'à revoir');
    app.state.approvals[`${P}!41`] = ['paul'];
    app.state.pipelines[`${P}!41`] = [{ id: 901, status: 'failed', web_url: 'https://gitlab.test/p/901' }];
    app.state.pipelineJobs['901'] = [{ id: 9011, name: 'unit', stage: 'test', status: 'failed' }];
    vieillir();
    await decouvrir();
    const n = await nouvellesDe(41);
    assert.deepEqual(n.map((x) => x.genre).sort(), ['approuvee', 'ci_rouge', 'remarque']);
    const r = n.find((x) => x.genre === 'remarque');
    assert.equal(r.n, 1);
    assert.equal(r.qui, 'Claire');
    assert.equal(n.find((x) => x.genre === 'approuvee').qui, 'paul');
    assert.equal((await brief('?leger=1')).news.length, 0, 'la pastille de l’en-tête ne les lit pas');

    await ouvrirBrief(page);
    const bloc = page.locator('#briefBox [data-brief-news-bloc]');
    await bloc.waitFor();
    const texte = await bloc.innerText();
    assert.match(texte, /1 nouvelle remarque de Claire/);
    assert.match(texte, /Approuvée par paul/);
    assert.match(texte, /La CI est en échec/);
    assert.match(texte, /!41 — Remise fidélité/);
    // Le bloc passe avant « À faire maintenant ».
    assert.equal(await page.evaluate(() => {
      const a = document.querySelector('#briefBox [data-brief-news-bloc]');
      const b = document.querySelector('#briefBox [data-brief-now]');
      return !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    }), true);
  });

  test('trois remarques en deux tours font une seule ligne, qui les compte toutes', async () => {
    remarque(41, 'Claire', 'et ici');
    remarque(41, 'Bob', 'idem');
    await decouvrir();
    const r = (await nouvellesDe(41)).filter((x) => x.genre === 'remarque');
    assert.equal(r.length, 1);
    assert.equal(r[0].n, 3);
    assert.equal(r[0].qui, 'Claire, Bob');
  });

  test('une CI réparée avant d’avoir été vue ne se dit pas ; réparée après, elle se dit', async () => {
    app.state.pipelines[`${P}!41`] = [{ id: 902, status: 'success', web_url: 'https://gitlab.test/p/902' }];
    vieillir();
    await decouvrir();
    let genres = (await nouvellesDe(41)).map((x) => x.genre);
    assert.ok(!genres.includes('ci_rouge') && !genres.includes('ci_verte'), genres.join(','));

    app.state.pipelines[`${P}!41`] = [{ id: 903, status: 'failed', web_url: 'https://gitlab.test/p/903' }];

    app.state.pipelineJobs['903'] = [{ id: 9031, name: 'unit', stage: 'test', status: 'failed' }];
    vieillir();
    await decouvrir();
    const rouge = (await nouvellesDe(41)).find((x) => x.genre === 'ci_rouge');
    assert.ok(rouge);
    // Un pipeline relancé repasse par « en cours » : le rouge n'est pas annoncé une seconde fois, ni effacé.
    app.state.pipelines[`${P}!41`] = [{ id: 904, status: 'running', web_url: 'https://gitlab.test/p/904' }];
    vieillir();
    await decouvrir();
    assert.equal((await nouvellesDe(41)).filter((x) => x.genre === 'ci_rouge').length, 1);
    // Je l'ai vu.
    const vu = await app.api('POST', '/api/brief/news/seen', { id: rouge.id });
    assert.equal(vu.body.seen, 1);
    app.state.pipelines[`${P}!41`] = [{ id: 905, status: 'success', web_url: 'https://gitlab.test/p/905' }];
    vieillir();
    await decouvrir();
    genres = (await nouvellesDe(41)).map((x) => x.genre);
    assert.ok(genres.includes('ci_verte'), genres.join(','));
  });

  test('la coche marque une nouvelle comme vue, « tout marquer comme vu » retire le bloc', async () => {
    const refus = await app.api('POST', '/api/brief/news/seen', {});
    assert.ok(refus.status >= 400, 'sans désigner quoi, la route refuse');

    await ouvrirBrief(page);
    const lignes = page.locator('#briefBox [data-brief-news-bloc] [data-brief-news]');
    await lignes.first().waitFor();
    const avant = await lignes.count();
    assert.equal(avant, (await brief()).news.length);
    const verte = (await nouvellesDe(41)).find((x) => x.genre === 'ci_verte');
    await page.locator(`#briefBox [data-brief-news-vu="${verte.id}"]`).click();
    // L'effet : la ligne a quitté le bloc, et le serveur ne la connaît plus.
    await page.waitForFunction((i) => !document.querySelector(`#briefBox [data-brief-news="${i}"]`), verte.id);
    assert.ok(!(await brief()).news.some((x) => x.id === verte.id));
    assert.equal(await page.locator('#briefModal').isHidden(), false, 'le brief reste ouvert');

    await page.locator('#briefNewsAll').click();
    await page.waitForFunction(() => !document.querySelector('#briefBox [data-brief-news-bloc]'));
    assert.equal((await brief()).news_total, 0);
  });

  test('une merge request ouverte aujourd’hui part de zéro : sa première remarque est bien une nouvelle', async () => {
    app.state.mrs[P].push(mr(45, 'Arrondi de la TVA', MOI, { created_at: new Date().toISOString(), updated_at: tic() }));
    app.state.discussions[`${P}!45`] = [{ id: 'd-45', notes: [note('Bob', 'attention au demi-centime')] }];
    await decouvrir();
    await relireIds();
    const n = await nouvellesDe(45);
    assert.deepEqual(n.map((x) => [x.genre, x.n, x.qui]), [['remarque', 1, 'Bob']]);
  });

  test('ouvrir une nouvelle mène à la carte de la merge request et marque ses nouvelles comme vues', async () => {
    await ouvrirBrief(page);
    await page.locator(`#briefBox [data-brief-news-mr="${id[45]}"]`).click();
    await page.locator(`#toReviewList .card[data-id="${id[45]}"]`).waitFor();
    assert.equal(await page.locator('#briefModal').isHidden(), true, 'un geste qui mène ailleurs referme le brief');
    assert.deepEqual(await nouvellesDe(45), []);
  });

  test('une ligne de « on t’attend » mène à la carte à relire ; approuvée, elle n’attend plus', async () => {
    await ouvrirBrief(page);
    await page.locator(`#briefBox [data-brief-attendue="${id[42]}"]`).first().click();
    await page.locator(`#toReviewList .card[data-id="${id[42]}"]`).waitFor();

    // J'approuve sur la forge : au tour suivant, plus personne ne m'attend.
    app.state.approvals[`${P}!42`] = ['testeur'];
    mrForge(42).updated_at = tic();
    await decouvrir();
    assert.deepEqual((await brief()).waiting, []);
    assert.equal(app.db.prepare('SELECT approuve_par_moi a FROM mr_releve WHERE mr_id = ?').get(id[42]).a, 1);
    assert.deepEqual(await nouvellesDe(42), [], 'ce n’est pas ma merge request : mon approbation n’est pas une nouvelle');
  });

  test('écartée du brief, une merge request qui m’attend n’y revient pas', async () => {
    app.state.mrs[P].push(mr(46, 'Export CSV', ALICE, { reviewers: [{ username: 'testeur' }] }));
    await decouvrir();
    await relireIds();
    assert.deepEqual((await brief()).waiting.map((m) => m.id), [id[46]]);
    await app.api('POST', '/api/brief/hidden', { kind: 'mr', ref: String(id[46]) });
    assert.deepEqual((await brief()).waiting, []);
    await app.api('DELETE', '/api/brief/hidden');
  });

  test('ma merge request mergée par un autre est une nouvelle ; mergée par moi, non', async () => {
    Object.assign(mrForge(41), { state: 'merged', merged_at: tic(), merged_by: { username: 'paul' } });
    Object.assign(mrForge(45), { state: 'merged', merged_at: tic(), merged_by: { username: 'testeur' } });
    await decouvrir();
    const n41 = await nouvellesDe(41);
    assert.deepEqual(n41.map((x) => [x.genre, x.qui, x.closed]), [['mergee', 'paul', true]]);
    assert.deepEqual(await nouvellesDe(45), []);
    assert.equal(app.db.prepare('SELECT COUNT(*) c FROM mr_releve WHERE mr_id IN (?, ?)').get(id[41], id[45]).c, 0, 'une MR fermée n’est plus relevée');

    await ouvrirBrief(page);
    const ligne = page.locator(`#briefBox [data-brief-news="${n41[0].id}"]`);
    await ligne.waitFor();
    assert.match(await ligne.innerText(), /Mergée par paul/);
    assert.equal(await ligne.evaluate((el) => el.classList.contains('brief-clickable')), false, 'elle n’a plus de carte à ouvrir');
    assert.equal(await ligne.locator('a[data-brief-news-lien]').getAttribute('href'), `https://gitlab.test/${P}/-/merge_requests/41`);
  });

  test('sur GitHub aussi : approbation, commentaire et CI rouge d’une pull request, et celle qui m’attend', async () => {
    const GH = 'acme/web';
    const gh = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'remote-gh-')));
    const pr = (number, titre, login, extra = {}) => ({
      number, title: titre, state: 'open', merged: false, merged_at: null, draft: false,
      html_url: `https://github.test/${GH}/pull/${number}`, user: { login },
      head: { ref: `feat/${number}`, sha: gh.branchSha, repo: { full_name: GH } },
      base: { ref: 'main', sha: gh.mainSha, repo: { full_name: GH } },
      created_at: ilYA(3), updated_at: ilYA(3), requested_reviewers: [], assignees: [], ...extra,
    });
    app.ghState.pulls[GH] = [
      pr(7, 'Cache des tarifs', 'testeur'),
      pr(8, 'Pagination', 'dan', { requested_reviewers: [{ login: 'testeur' }] }),
    ];
    await app.configureGithub();
    await app.api('POST', '/api/repos', { url: gh.url, project: GH, forge: 'github' });
    await decouvrir();
    const ids = Object.fromEntries(app.db.prepare(`SELECT mr.id, mr.iid FROM mr JOIN repo ON repo.id = mr.repo_id
      WHERE repo.project = ?`).all(GH).map((m) => [m.iid, m.id]));
    const news = async () => (await brief()).news.filter((x) => x.mr_id === ids[7]);
    assert.deepEqual(await news(), [], 'premier relevé de la pull request : rien à dire');
    assert.ok((await brief()).waiting.some((m) => m.id === ids[8] && m.author === 'dan'));

    app.ghState.reviews[`${GH}#7`] = [{ id: 1, user: { login: 'erin' }, state: 'APPROVED' }];
    app.ghState.issueComments[`${GH}#7`] = [{ id: 11, body: 'un détail', user: { login: 'dan' }, created_at: tic() }];
    app.ghState.checkRuns[gh.branchSha] = [{ status: 'completed', conclusion: 'failure', html_url: 'https://github.test/run/1' }];
    app.ghState.pulls[GH][0].updated_at = tic();
    vieillir();
    await decouvrir();
    assert.deepEqual((await news()).map((x) => [x.genre, x.qui]).sort(),
      [['approuvee', 'erin'], ['ci_rouge', ''], ['remarque', 'dan']]);
  });

  test('les libellés existent en anglais', async () => {
    const en = await page.evaluate(() => ['notes.brief.news.title', 'notes.brief.sec.waiting', 'notes.brief.news.mergee.par']
      .map((k) => I18N.en[k]));
    assert.deepEqual(en, ['News for you', 'Waiting on you', 'Merged by {who}']);
  });

  test('aucune erreur JavaScript pendant tout ce parcours', () => {
    assert.deepEqual(erreurs, []);
  });
});
