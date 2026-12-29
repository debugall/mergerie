'use strict';
/* L'EN-TÊTE « DÉCISION » D'UNE MERGE REQUEST — CE QUE L'ÉCRAN DIT, VERDICT PAR VERDICT.
 *
 * Huit merge requests reviewées par l'agent simulé, puis mises chacune dans une situation : note 9 et
 * vérificateur ROUGE (bloquée — la note reste verte, c'est le verdict qui dit non) ; note 9 et vérificateur
 * vert (prête) ; vérification périmée (inconnue) ; base cassée (bloquée, la branche n'est pas en cause) ;
 * constat majeur incertain (à décider) ; constat bloquant ouvert, puis REJETÉ à l'écran (bloquée → prête, sans
 * recharger) ; aucune vérification (inconnue) ; fusionnée (pas de verdict).
 *
 * Et ce qui tient l'ensemble : le nombre « prêtes à merger » du brief du matin, le compteur du filtre de la
 * liste et les verdicts de l'API désignent les MÊMES merge requests ; la carte porte une pastille pour « prête »
 * et « bloquée » seulement ; chaque constat porte son état en toutes lettres ; le « i » explique le calcul.
 *
 * Comme `e2e-menu-reviews-rapports`, on réécrit le fichier de chaque rapport pour fixer sa note. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  startApp, makeRemoteRepo, waitForJobs, attendreServeur,
  navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR,
} = require('./helpers/app');

const { dispo } = navigateurDispo();
const IIDS = [21, 22, 23, 24, 25, 26, 27, 28, 29];

describe('En-tête « Décision » d’une merge request', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let navigateur; let page; let repoId;
  const id = {};
  const erreurs = [];

  const decisionDe = async (iid) => (await app.api('GET', `/api/mrs/${id[iid]}`)).body.decision;
  const codes = (l) => l.map((x) => x.code);

  before(async () => {
    app = await startApp();
    const repo = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'remote-')));
    app.state.mrs['grp/app'] = IIDS.map((iid) => ({
      iid, title: `Changement ${iid}`, state: 'opened', source_branch: repo.branch, target_branch: 'main',
      web_url: `https://gitlab.test/grp/app/-/merge_requests/${iid}`,
      sha: repo.branchSha, created_at: `2026-02-${iid}T10:00:00.000Z`, author: { name: 'Alice' },
      diff_refs: { base_sha: repo.mainSha, start_sha: repo.mainSha, head_sha: repo.branchSha },
    }));
    for (const iid of IIDS) app.state.changes[`grp/app!${iid}`] = [{ new_path: 'src/app.js' }];
    await app.configure();
    repoId = (await app.api('POST', '/api/repos', { url: repo.url, project: 'grp/app' })).body.id;
    await app.api('POST', '/api/verifiers', {
      name: 'tests unitaires', kind: 'commands', commands: ['true'], repos: [{ repo_id: repoId, mode: 'worktree' }],
    });
    await app.api('POST', '/api/discover');
    for (const m of (await app.api('GET', '/api/mrs')).body) id[m.iid] = m.id;
    await app.api('POST', '/api/jobs/review');
    await waitForJobs(app.api);

    const d = app.db;
    const now = new Date().toISOString();
    // Toutes notées 9/10, et leurs deux constats simulés ramenés à « mineur » : chaque cas pose ensuite SON fait.
    for (const iid of IIDS) {
      fs.writeFileSync(d.prepare('SELECT md_path FROM review WHERE mr_id = ?').get(id[iid]).md_path,
        `# Revue de !${iid}\n\nDu texte.\n\n## Note globale\n\n**9/10**\n`, 'utf8');
      d.prepare("UPDATE finding SET severity = 'minor' WHERE mr_id = ?").run(id[iid]);
    }
    const verif = (iid, verdict, { head = null, imputable = null, branche = null } = {}) => d.prepare(`INSERT INTO verification
      (verifier_name, status, verdict, targets_json, imputable_json, head_run_json, finished_at, created_at) VALUES ('Tests API', 'done', ?, ?, ?, ?, ?, ?)`)
      .run(verdict, JSON.stringify([{ mr_id: id[iid], repo_id: repoId, ...(head ? { head_sha: head } : {}) }]),
        imputable ? JSON.stringify(imputable) : null, branche ? JSON.stringify({ version: 1, status: branche }) : null, now, now);
    verif(21, 'verified_fail', { imputable: [{ test: 'panier.total' }, { test: 'panier.remise' }, { test: 'panier.tva' }] });
    verif(22, 'verified_pass');
    verif(23, 'verified_pass', { head: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef' });   // un autre commit que la tête : périmée
    verif(24, 'broken_base', { branche: 'fail' });   // base rouge ET branche rouge, rien d'imputable
    verif(29, 'broken_base', { branche: 'pass' });   // base rouge, branche VERTE
    verif(25, 'verified_pass');
    verif(26, 'verified_pass');
    verif(27, 'verified_pass');
    // !25 : un constat MAJEUR que le contrôle n'a pas su trancher.
    const f25 = d.prepare('SELECT id, fingerprint FROM finding WHERE mr_id = ? ORDER BY id LIMIT 1').get(id[25]);
    d.prepare("UPDATE finding SET severity = 'major' WHERE id = ?").run(f25.id);
    d.prepare(`UPDATE review_version SET findings_check = 'verified', findings_check_detail = ? WHERE mr_id = ?`)
      .run(JSON.stringify({ agent: 'dry-run', items: [{ fingerprint: f25.fingerprint, severity: 'major', title: 'x', verdict: 'uncertain', source: 'ia', raison: 'pas tranché' }] }), id[25]);
    // …et assez de constats (six) pour que la liste ait ses puces de filtre.
    const modele = d.prepare('SELECT * FROM finding WHERE mr_id = ? ORDER BY id DESC LIMIT 1').get(id[25]);
    for (let i = 0; i < 4; i += 1) {
      d.prepare(`INSERT INTO finding (mr_id, version, fingerprint, file, line, severity, title, status, created_at)
        VALUES (?, ?, ?, ?, ?, 'info', ?, ?, ?)`).run(modele.mr_id, modele.version, `fp-plus-${i}`, 'src/plus.js', 10 + i, `Constat de plus ${i}`, modele.status, modele.created_at);
    }
    // !26 : un constat BLOQUANT ouvert.
    const f26 = d.prepare('SELECT id FROM finding WHERE mr_id = ? ORDER BY id LIMIT 1').get(id[26]);
    d.prepare("UPDATE finding SET severity = 'blocker' WHERE id = ?").run(f26.id);
    // !28 : un constat au chemin LONG et au titre long, pour la mise en page de la ligne.
    d.prepare('UPDATE finding SET file = ?, line = 2254, title = ? WHERE id = (SELECT MIN(id) FROM finding WHERE mr_id = ?)')
      .run('src/repository/userVerificationInformationProofRepository.ts', 'Recherche id-checks fusionnée legacy+cloud : pagination faussée et dépendance dure à api-pvid-cloud', id[28]);
    // !27 : fusionnée. !28 : rien de plus — aucune vérification.
    d.prepare('UPDATE mr SET closed_seen = 1, merged_at = ? WHERE id = ?').run(now, id[27]);

    navigateur = await lancerNavigateur();
    page = await navigateur.newPage({ viewport: { width: 1500, height: 950 } });
    page.on('pageerror', (e) => erreurs.push(e.message));
    await page.goto(app.base);
    await page.locator('nav button[data-tab="review"]').click();
    await page.locator('[data-seg="reviewed"]').click();
    await page.waitForSelector(`#reportList .card[data-id="${id[21]}"]`);
  });

  after(async () => {
    if (navigateur) await navigateur.close();
    if (app) await app.stop();
  });

  /* Ouvre le rapport et attend SON en-tête : `#reportDecision` existe déjà pour le rapport précédent. */
  async function ouvrir(iid, verdict) {
    await page.locator(`#reportList .card[data-id="${id[iid]}"] .title`).click();
    await page.waitForFunction(({ i, v }) => {
      const actif = document.querySelector('#reportList .card.active');
      const bloc = document.querySelector('#reportDecision');
      return actif && Number(actif.dataset.id) === i && bloc && bloc.dataset.verdict === v;
    }, { i: id[iid], v: verdict });
    return page.locator('#reportDecision');
  }
  const ligne = (nom) => page.locator(`#reportDecision [data-decision-ligne="${nom}"]`);

  test('note 9 et vérificateur rouge : bloquée, la preuve à un clic — et la note garde sa couleur', async () => {
    const dec = await decisionDe(21);
    assert.equal(dec.verdict, 'blocked');
    assert.deepEqual(codes(dec.blockers), ['verifier-red']);
    const bloc = await ouvrir(21, 'blocked');
    assert.match(await bloc.locator('.rd-verdict').textContent(), /Bloquée/);
    assert.match(await ligne('blockers').textContent(), /Tests API.*rouge.*3 tests imputables/);
    // LA NOTE N'EST PAS RÉTROGRADÉE : elle évalue le code, le verdict répond à une autre question.
    assert.equal(await page.locator('#reportDetail .title .note.good').count(), 1);
    assert.equal(await page.locator(`#reportList .card[data-id="${id[21]}"] .note.good`).count(), 1);
    // Le blocage mène au rapport de vérification, celui qu'ouvre le badge.
    await ligne('blockers').locator('[data-decision-code="verifier-red"]').click();
    await page.waitForSelector('#verifyModal:not([hidden])');
    await page.locator('#verifyModal').evaluate((m) => { m.hidden = true; });   // comme e2e-menu-notes-todos : on ne teste pas la fermeture ici
  });

  test('note 9 et vérificateur vert frais : prête — une ligne vide n’est pas écrite, et une courte liste n’a pas de filtres', async () => {
    assert.equal((await decisionDe(22)).verdict, 'ready');
    const bloc = await ouvrir(22, 'ready');
    assert.match(await bloc.locator('.rd-verdict').textContent(), /Prête/);
    // « Ce qui bloque : rien », « À décider : rien » : le verdict le dit déjà, les lignes ne sont pas là.
    assert.equal(await ligne('blockers').count(), 0);
    assert.equal(await ligne('todo').count(), 0);
    assert.equal(await ligne('impact').count(), 1);
    assert.doesNotMatch(await bloc.textContent(), /\brien\s*$/m);
    // Trois zones nommées, dans l'ordre : Décision (le bloc et les boutons), Constats (avec leur décompte), Rapport (les onglets).
    assert.deepEqual(await page.locator('#reportDetail .report-zone:visible').evaluateAll((z) => z.map((e) => e.id)), ['zoneDecision', 'zoneConstats', 'zoneRapport']);
    assert.equal(await page.locator('#zoneDecision #reportDecision, #zoneDecision .detail-actions').count(), 2);
    assert.equal(await page.locator('#zoneConstats #findingsList, #zoneRapport .tabbar, #zoneRapport #mdView').count(), 3);
    await page.waitForFunction(() => /^\d+ constats? · /.test(document.querySelector('#zoneConstatsCompte').textContent));
    // Moins de six constats : aucune puce de filtre, les gestes restent.
    await page.waitForSelector('#findingsList .finding');
    assert.ok(await page.locator('#findingsList .finding').count() < 6);
    assert.equal(await page.locator('#findingsChips [data-f-sev-chip], #findingsChips [data-f-etat-chip]').count(), 0);
    assert.equal(await page.locator('#findingsChips [data-f-drafts="all"]').isVisible(), true);
  });

  test('vérification périmée : inconnue, et l’on dit ce qui manque', async () => {
    assert.deepEqual(codes((await decisionDe(23)).unknowns), ['verification-stale']);
    await ouvrir(23, 'unknown');
    assert.match(await ligne('blockers').textContent(), /on ne sait pas.*vérification périmée/);
  });

  test('base cassée et branche rouge aussi : bloquée, mais la phrase n’accuse pas la branche', async () => {
    assert.deepEqual(codes((await decisionDe(24)).blockers), ['broken-base']);
    await ouvrir(24, 'blocked');
    assert.doesNotMatch(await page.locator('#reportDetail .meta .tag.verify').textContent(), /branche ✓/);
    assert.match(await ligne('blockers').textContent(), /la base est cassée et la branche est rouge aussi.*rien n'est imputable à la branche/);
  });

  test('base rouge et branche verte : rien ne bloque — prête, et le bloc le signale', async () => {
    const dec = await decisionDe(29);
    assert.equal(dec.verdict, 'ready');
    assert.deepEqual([codes(dec.blockers), codes(dec.info)], [[], ['base-red-branch-green']]);
    await ouvrir(29, 'ready');
    assert.equal(await ligne('blockers').count(), 0);
    assert.match(await ligne('todo').textContent(), /base ✗ · branche ✓/);
    assert.match(await ligne('todo').locator('[data-decision-code="base-red-branch-green"]').getAttribute('title'), /base rouge, branche verte.*la branche passe/);
    // Le badge de vérification le dit aussi, dans l'en-tête comme sur la carte : « base rouge » seul ne suffit pas.
    assert.match(await page.locator('#reportDetail .meta .tag.verify').textContent(), /base ✗ · branche ✓/);
    assert.match(await page.locator(`#reportList .card[data-id="${id[29]}"] .tag.verify`).textContent(), /base ✗ · branche ✓/);
    assert.equal(await page.locator(`#reportList .card[data-id="${id[29]}"] [data-decision="ready"]`).count(), 1);
  });

  test('constat majeur incertain : à décider, et le constat porte son état en toutes lettres', async () => {
    const dec = await decisionDe(25);
    assert.equal(dec.verdict, 'undecided');
    assert.deepEqual(codes(dec.todo), ['uncertain']);
    await ouvrir(25, 'undecided');
    assert.match(await ligne('todo').textContent(), /1 constat majeur incertain/);
    await page.waitForSelector('#findingsList .finding [data-f-etat="uncertain"]');
    assert.equal(await page.locator('#findingsList [data-f-etat="uncertain"]').textContent(), 'Incertain');
    assert.equal(await page.locator('#findingsList [data-f-etat="open"]').first().textContent(), 'Ouvert');
    // Les puces d'état (à partir de six constats) masquent sans rien décocher ailleurs.
    assert.ok(await page.locator('#findingsList .finding').count() >= 6);
    await page.locator('#findingsChips [data-f-etat-chip="open"]').click();
    await page.waitForFunction(() => [...document.querySelectorAll('#findingsList .finding[data-etat="open"]')].every((f) => f.hidden));
    assert.equal(await page.locator('#findingsList .finding[data-etat="uncertain"]').isVisible(), true);
    await page.locator('#findingsChips [data-f-etat-chip="open"]').click();
  });

  test('aucune vérification : inconnue ; fusionnée : pas de verdict', async () => {
    assert.deepEqual(codes((await decisionDe(28)).unknowns), ['no-verification']);
    const f = await decisionDe(27);
    assert.deepEqual([f.verdict, f.closed], [null, 'merged']);
    await ouvrir(27, 'closed');
    assert.match(await page.locator('#reportDecision .rd-verdict').textContent(), /Fusionnée/);
    assert.equal(await ligne('blockers').count(), 0);
  });

  test('la carte porte une pastille pour « prête » et « bloquée », rien pour les autres verdicts', async () => {
    const pastille = (iid) => page.locator(`#reportList .card[data-id="${id[iid]}"] [data-decision]`);
    assert.equal(await pastille(22).getAttribute('data-decision'), 'ready');
    assert.equal(await pastille(21).getAttribute('data-decision'), 'blocked');
    assert.match(await pastille(21).getAttribute('title'), /Tests API/);
    for (const iid of [23, 25, 27, 28]) assert.equal(await pastille(iid).count(), 0, `!${iid}`);
  });

  test('le brief du matin, le filtre de la liste et les verdicts comptent les mêmes merge requests', async () => {
    const pretes = (await app.api('GET', '/api/mrs')).body.filter((m) => m.decision && m.decision.verdict === 'ready').map((m) => m.iid);
    assert.deepEqual(pretes.sort(), [22, 29]);
    assert.equal((await app.api('GET', '/api/brief')).body.ready_to_merge, pretes.length);
    assert.equal(await page.locator('[data-nf-count="ready"]').textContent(), String(pretes.length));
  });

  test('rejeter le constat bloquant à l’écran lève le blocage sans recharger : la merge request devient prête', async () => {
    assert.deepEqual(codes((await decisionDe(26)).blockers), ['blocker-open']);
    await ouvrir(26, 'blocked');
    assert.match(await ligne('blockers').textContent(), /1 constat bloquant ouvert/);
    await page.locator('#findingsList .finding[data-sev="blocker"] [data-f-rejet]').click();
    await page.locator('#findingsList .f-rejet-form textarea').fill('Faux positif : la valeur est validée en amont.');
    await page.locator('#findingsList [data-f-rejet-envoi]').click();
    await page.waitForFunction(() => (document.querySelector('#reportDecision') || { dataset: {} }).dataset.verdict === 'ready');
    await page.waitForSelector('#findingsList .finding[data-etat="rejected"]');
    assert.equal(await page.locator('#findingsList [data-f-etat="rejected"]').textContent(), 'Rejeté');
    await page.waitForSelector(`#reportList .card[data-id="${id[26]}"] [data-decision="ready"]`);
    assert.equal((await app.api('GET', '/api/brief')).body.ready_to_merge, 3);
  });

  /* Le titre était le seul élément de la ligne à pouvoir rétrécir : derrière un chemin long, il finissait en colonne
     de trois lettres, une syllabe par ligne. */
  test('un constat au chemin long garde un titre lisible : il passe sous le chemin au lieu de s’écraser', async () => {
    await ouvrir(28, 'unknown');
    await page.waitForSelector('#findingsList .finding .f-title');
    for (const largeur of [1500, 1100]) {
      await page.setViewportSize({ width: largeur, height: 950 });
      const m = await page.evaluate(() => {
        const l = [...document.querySelectorAll('#findingsList .finding')].find((f) => /userVerification/.test(f.textContent));
        l.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
        const t = l.querySelector('.f-title').getBoundingClientRect();
        return { titre: t.width, hauteur: t.height, ligne: l.getBoundingClientRect().width, deborde: l.scrollWidth > l.clientWidth + 1 };
      });
      assert.ok(m.titre >= 250, `à ${largeur} px, le titre garde une largeur lisible (${Math.round(m.titre)} px sur ${Math.round(m.ligne)})`);
      assert.ok(m.hauteur < 80, `à ${largeur} px, le titre tient en peu de lignes (${Math.round(m.hauteur)} px de haut)`);
      assert.equal(m.deborde, false, `à ${largeur} px, la ligne ne déborde pas`);
    }
    await page.setViewportSize({ width: 1500, height: 950 });
  });

  test('le « i » explique comment la décision est calculée, seuil compris', async () => {
    await ouvrir(22, 'ready');
    assert.equal(await page.locator('#decisionAide').isVisible(), false);
    await page.locator('#reportDecision .rd-aide summary').click();
    await page.waitForSelector('#decisionAide', { state: 'visible' });
    const texte = await page.locator('#decisionAide').textContent();
    for (const mot of [/Comment la décision est calculée/, /Bloquée/, /Inconnue/, /À décider/, /Prête/, /note sous le seuil \(8/, /La note n'est pas modifiée/, /Merger reste disponible/]) assert.match(texte, mot);
    await page.locator('#reportDecision .rd-aide summary').click();
  });

  test('en anglais, le bloc est traduit', async () => {
    const r = await app.api('GET', `/api/mrs/${id[21]}`);
    assert.equal(r.body.decision.verdict, 'blocked', 'le serveur rend des codes, pas des phrases');
    await page.evaluate(() => { I18Nrt.setLang('en'); });
    await page.locator(`#reportList .card[data-id="${id[22]}"] .title`).click();
    await page.locator(`#reportList .card[data-id="${id[21]}"] .title`).click();
    await page.waitForFunction(() => /Blocked/.test((document.querySelector('#reportDecision .rd-verdict') || {}).textContent || ''));
    assert.match(await ligne('blockers').textContent(), /verifier “Tests API” red — 3 tests attributable to the branch/);
    await page.evaluate(() => { I18Nrt.setLang('fr'); });
  });

  test('aucune erreur de page', () => { assert.deepEqual(erreurs, []); });
});
