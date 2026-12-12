'use strict';
/* LIVE — L'OPEN SPACE DES AGENTS : la moitié basse de la zone des merge requests, sous « À l'affiche ».
 *
 * Ce qui est prouvé :
 *   — par l'API (`/api/live` → `open_space`) : un bureau par session d'agent, dans un dépôt ou hors dépôt, et son
 *     état — écrit (en cours), attend (une question, un plan à valider), en erreur, mergé (la MR d'une de ses cibles),
 *     a livré (poussée ou commitée), terminé ; les sessions qui attendent quelqu'un restent quel que soit leur âge, les
 *     autres vingt-quatre heures ; une session masquée n'y est pas ; six bureaux au plus, dans l'ordre de ce qui
 *     compte, mais les comptes portent sur toutes ; aucun texte de consigne ;
 *   — la merge request d'une session, quand elle bouge, passe sur le bureau de la session (son état devient l'étape de
 *     la MR) et sa carte porte la marque d'un agent ; celle d'un collègue n'a qu'une carte, jamais de bureau ; ce qui
 *     bouge passe devant ;
 *   — à l'écran : un nom et un état par bureau dessiné, le résumé qui compte tout, quatre bureaux seulement quand la
 *     scène est étroite, la toile à la taille de la scène ; les MR qui bougent prennent la moitié haute à la place
 *     d'« À l'affiche » (autant de cartes que la place en tient, les autres comptées), l'open space garde la moitié
 *     basse ; la bulle du bureau d'une MR, l'open space vide qui le dit. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { startApp, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR, afficherMenusOptionnels } = require('./helpers/app');
const seed = require('./helpers/stats-seed');

const { dispo } = navigateurDispo();
const H = 3600 * 1000;

describe('Live — l’open space des agents', () => {
  let app; let db; let ids;
  const ilYa = (ms) => new Date(Date.now() - ms).toISOString();

  before(async () => {
    app = await startApp();
    await app.configure();
    ({ db } = app);
    ids = await seed.creerDepots(app, ['grp/alpha', 'grp/beta']);
    const tache = (depot, statut, quand, { cache = 0 } = {}) => db.prepare(`INSERT INTO task (repo_id, prompt, branch, base_branch, status, kind, hidden, created_at, updated_at)
      VALUES (?, 'CONSIGNE SECRÈTE', 'ai/x', 'main', ?, 'code', ?, ?, ?)`).run(ids[depot], statut, cache, quand, quand).lastInsertRowid;
    tache('grp/alpha', 'running', ilYa(2 * H));
    tache('grp/beta', 'needs_input', ilYa(1 * H));
    tache('grp/alpha', 'planned', ilYa(5 * 24 * H));        // un plan qui attend depuis cinq jours : toujours là
    tache('grp/beta', 'error', ilYa(3 * H));
    const mergee = tache('grp/alpha', 'pushed', ilYa(4 * H));
    db.prepare(`INSERT INTO task_target (task_id, repo_id, branch, base_branch, status, mr_iid, mr_merged, updated_at)
      VALUES (?, ?, 'ai/x', 'main', 'pushed', 7, 1, ?)`).run(mergee, ids['grp/alpha'], ilYa(4 * H));
    tache('grp/beta', 'pushed', ilYa(5 * H));
    tache('grp/beta', 'committed', ilYa(6 * H));
    tache('grp/alpha', 'done', ilYa(7 * H));
    tache('grp/alpha', 'done', ilYa(3 * 24 * H));           // fini il y a trois jours : parti de l'open space
    tache('grp/beta', 'running', ilYa(1 * H), { cache: 1 }); // masquée : absente
    const local = db.prepare("INSERT INTO local_task (prompt, status, created_at, updated_at) VALUES ('CONSIGNE SECRÈTE', 'error', ?, ?)").run(ilYa(H), ilYa(H)).lastInsertRowid;
    // Ses dossiers : un chemin de poste (qui porte le nom de la personne) et un dossier partagé, connu par son seul nom.
    db.prepare("INSERT INTO local_task_dir (task_id, path) VALUES (?, '/Users/personne.secrete/projets/facturation/')").run(local);
    db.prepare("INSERT INTO local_task_dir (task_id, path, dir_label) VALUES (?, '', 'outils-ci')").run(local);
  });

  after(async () => { if (app) await app.stop(); });

  test('la merge request d’une session joue sur son bureau ; celle d’un collègue n’a qu’une carte', async () => {
    const r0 = await app.api('GET', '/api/live');
    assert.ok(!r0.body.open_space.bureaux.some((b) => b.mr), 'rien ne bouge encore');
    // La MR !7 est celle de la session mergée (sa cible) ; la !9 n'a pas de session.
    const ilYaPeu = ilYa(60 * 1000);
    const mrAgent = seed.insererMr(db, ids['grp/alpha'], 7, { titre: 'Faite par un agent', statut: 'done' });
    db.prepare("INSERT INTO review_version (mr_id, version, note_value, kind, created_at) VALUES (?, 1, 0.84, 'review', ?)").run(mrAgent, ilYaPeu);
    const feed = db.prepare('INSERT INTO feed (type, mr_iid, project, author, title, at) VALUES (?,?,?,?,?,?)');
    const f1 = feed.run('mr_opened', 9, 'grp/beta', 'Personne Secrète', 'Ouverte à la main', ilYaPeu).lastInsertRowid;
    const r = await app.api('GET', '/api/live');
    const os = r.body.open_space;
    const agent = os.bureaux.find((b) => b.mr && b.mr.numero === '!7');
    assert.deepEqual([agent.etat, agent.projet, agent.mr.note, agent.bouge], ['note', 'grp/alpha', 8.4, true],
      'la session passe à l’étape de sa MR : reviewée, avec sa note');
    assert.equal(os.bureaux.filter((b) => b.cle === agent.cle).length, 1, 'un seul bureau pour la session et sa MR');
    assert.ok(!os.bureaux.some((b) => b.mr && b.mr.numero === '!9'), 'la MR d’un collègue n’a pas de bureau');
    assert.ok(os.bureaux.every((b) => /^[tl]\d+$/.test(b.cle)), 'que des sessions');
    // Leurs cartes : la marque d'un agent sur la sienne seulement.
    assert.deepEqual(['!7', '!9'].map((n) => r.body.mrs.find((m) => m.mr === n).agent), [true, false]);
    // Ce qui bouge passe devant : la session qui écrit et celle dont la MR bouge, avant ceux qui attendent.
    assert.deepEqual(os.bureaux.slice(0, 3).map((b) => b.bouge), [true, true, false]);
    assert.doesNotMatch(JSON.stringify(os), /Personne Secrète/, 'aucun nom de personne');
    db.prepare('DELETE FROM review_version WHERE mr_id = ?').run(mrAgent);
    db.prepare('DELETE FROM feed WHERE id = ?').run(f1);
  });

  test('par l’API : un bureau par session, son état, six au plus, les comptes sur toutes', async () => {
    const r = await app.api('GET', '/api/live');
    assert.equal(r.status, 200, r.text);
    const os = r.body.open_space;
    assert.deepEqual(os.etats, { code: 1, question: 2, erreur: 2, merge: 1, pause: 2, parti: 1 });
    assert.equal(os.total, 9);
    assert.equal(os.bureaux.length, 6);
    // Ce qui compte d'abord : qui écrit, qui attend quelqu'un, qui est en erreur, puis les merges.
    assert.deepEqual(os.bureaux.map((b) => b.etat), ['code', 'question', 'question', 'erreur', 'erreur', 'merge']);
    assert.deepEqual(os.bureaux.map((b) => b.projet), ['grp/alpha', 'grp/beta', 'grp/alpha', null, 'grp/beta', 'grp/alpha'], 'la session hors dépôt n’a pas de dépôt');
    // La session hors dépôt est nommée par ses dossiers : leur nom, jamais leur chemin.
    assert.deepEqual(os.bureaux[3].dossiers, ['facturation', 'outils-ci']);
    assert.doesNotMatch(JSON.stringify(os), /SECRÈTE|secrete|\/Users/i, 'aucun texte de consigne ni chemin à l’écran');
  });

  test('une exploration explore puis a répondu ; une question libre réfléchit puis a répondu — sans son texte', async () => {
    const explo = (statut, quand) => db.prepare(`INSERT INTO task (repo_id, prompt, branch, base_branch, status, kind, created_at, updated_at)
      VALUES (?, 'EXPLORATION SECRÈTE', '', '', ?, 'explore', ?, ?)`).run(ids['grp/beta'], statut, quand, quand).lastInsertRowid;
    const question = (statut, quand) => db.prepare(`INSERT INTO question (prompt, label, status, created_at, updated_at)
      VALUES ('QUESTION SECRÈTE', 'LIBELLÉ SECRET', ?, ?, ?)`).run(statut, quand, quand).lastInsertRowid;
    const crees = { task: [explo('running', ilYa(H)), explo('done', ilYa(2 * H)), explo('done', ilYa(3 * 24 * H))],
      question: [question('running', ilYa(H)), question('done', ilYa(2 * H)), question('done', ilYa(3 * 24 * H))] };
    try {
      const os = (await app.api('GET', '/api/live')).body.open_space;
      const de = (cle) => { const b = os.bureaux.find((x) => x.cle === cle) || {}; return [b.saveur, b.etat, b.projet ?? null, b.bouge]; };
      assert.deepEqual(de(`t${crees.task[0]}`), ['explore', 'explore', 'grp/beta', true], 'en cours : elle explore, et bouge');
      assert.deepEqual(de(`q${crees.question[0]}`), ['ask', 'reflechit', null, true], 'en cours : elle réfléchit, sans dépôt');
      // Ce qui bouge passe devant : la session qui écrit, l'exploration et la question en cours.
      assert.deepEqual(os.bureaux.slice(0, 3).map((b) => b.etat).sort(), ['code', 'explore', 'reflechit']);
      // Les réponses d'aujourd'hui sont comptées (au-delà des six dessinés) ; celles d'il y a trois jours, parties.
      assert.equal(os.etats.repondu, 2);
      assert.equal(os.etats.explore, 1);
      assert.equal(os.etats.reflechit, 1);
      assert.doesNotMatch(JSON.stringify(os), /SECRÈTE|SECRET/, 'ni la question, ni son libellé');
    } finally {
      crees.task.forEach((id) => db.prepare('DELETE FROM task WHERE id = ?').run(id));
      crees.question.forEach((id) => db.prepare('DELETE FROM question WHERE id = ?').run(id));
    }
  });

  describe('à l’écran', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
    let navigateur;
    const erreurs = [];
    before(async () => { navigateur = await lancerNavigateur(); });
    after(async () => { if (navigateur) await navigateur.close(); });

    async function ouvrir(viewport) {
      const ctx = await navigateur.newContext({ viewport, reducedMotion: 'reduce' });
      const p = await ctx.newPage();
      p.on('pageerror', (e) => erreurs.push(e.message));
      await afficherMenusOptionnels(p);
      await p.goto(`${app.base}/#/live`);
      await p.waitForFunction(() => typeof liveOsEtat !== 'undefined' && liveOsEtat.w > 0 && liveOsEtat.bureaux.length > 0);
      return { ctx, p };
    }

    test('sous « À l’affiche » : un nom et un état par bureau, le résumé compte tout, la toile à sa taille', async () => {
      const { ctx, p } = await ouvrir({ width: 1920, height: 1080 });
      // À l'affiche garde une rangée de deux fiches, au-dessus de l'open space.
      assert.ok(await p.locator('#liveAffiche .live-tuile').count() <= 2);
      const affiche = await p.locator('#liveAffiche').boundingBox();
      const scene = await p.locator('#liveOs .live-os-scene').boundingBox();
      assert.ok(scene.y >= affiche.y + affiche.height - 1, 'l’open space sous les fiches');
      // Large : six bureaux, chacun nommé par son dépôt et son état.
      await p.waitForFunction(() => document.querySelectorAll('#liveOsNoms .live-os-nom').length === liveOsNombre());
      const noms = await p.locator('#liveOsNoms .live-os-nom').evaluateAll((els) => els.map((e) => `${e.querySelector('b').textContent} ${e.querySelector('i').textContent}`));
      const n = await p.evaluate(() => liveOsNombre());
      assert.deepEqual(noms, ['alpha écrit', 'beta attend', 'alpha attend', 'facturation +1 en erreur', 'beta en erreur', 'alpha mergé !'].slice(0, n));
      // Hors dépôt : l'icône dossier devant le nom, et la bulle qui liste ses dossiers.
      const horsDepot = p.locator('#liveOsNoms .live-os-nom', { hasText: 'facturation' });
      assert.equal(await horsDepot.locator('b svg use').getAttribute('href'), '#i-folder');
      await horsDepot.hover();
      await p.waitForFunction(() => /facturation, outils-ci/.test(document.querySelector('#liveInfo')?.textContent || ''));
      assert.match(await p.locator('#liveInfo').textContent(), /hors dépôt/);
      await p.mouse.move(0, 0);
      assert.equal(await p.locator('#liveOsResume').textContent(),
        '1 agent écrit · 2 attendent une réponse · 2 ont livré leur travail · 1 MR mergée · 2 en erreur · 1 terminé');
      const toile = await p.evaluate(() => { const c = document.querySelector('#liveOsCanvas'); return { w: c.width, attendu: Math.round(c.clientWidth * liveOsEtat.dpr) }; });
      assert.equal(toile.w, toile.attendu);
      await ctx.close();
    });

    test('étroite (1280 × 800) : quatre bureaux, des personnages encore lisibles, et rien ne déborde', async () => {
      const { ctx, p } = await ouvrir({ width: 1280, height: 800 });
      await p.waitForFunction(() => document.querySelectorAll('#liveOsNoms .live-os-nom').length === 4);
      const etat = await p.evaluate(() => {
        const scene = document.querySelector('#liveOs .live-os-scene').getBoundingClientRect();
        const resume = document.querySelector('#liveOsResume').getBoundingClientRect();
        const noms = [...document.querySelectorAll('#liveOsNoms .live-os-nom')].map((e) => e.getBoundingClientRect());
        return {
          dedans: noms.every((r) => r.left >= scene.left - 1 && r.right <= scene.right + 1 && r.bottom <= resume.top + 1),
          defile: document.querySelector('#liveVue').scrollHeight > innerHeight,
        };
      });
      assert.ok(etat.dedans, 'les noms restent dans la scène, au-dessus du résumé');
      assert.equal(etat.defile, false);
      await ctx.close();
    });

    /* « Agents au travail » et l'open space montrent la même session en cours, chacun à sa façon : survoler l'un
       désigne l'autre. Le job de la session (sa cible `task`) porte la clé de son bureau. */
    test('survoler une session dans « Agents au travail » encadre son bureau, et inversement', async () => {
      const cle = db.prepare("SELECT 't' || id cle FROM task WHERE status = 'running' AND COALESCE(hidden, 0) = 0 ORDER BY id LIMIT 1").get().cle;
      const fin = new Date().toISOString();
      const job = db.prepare(`INSERT INTO job (kind, status, total, done_count, message, started_at, finished_at, target_kind, target_id)
        VALUES ('task', 'done', 1, 1, '', ?, ?, 'task', ?)`).run(fin, fin, Number(cle.slice(1))).lastInsertRowid;
      try {
        const agent = (await app.api('GET', '/api/live')).body.agents.find((a) => a.job_id === Number(job));
        assert.equal(agent.bureau, cle, 'le job désigne le bureau de sa session');
        const { ctx, p } = await ouvrir({ width: 1920, height: 1080 });
        const ligne = p.locator(`#liveVue .live-agent[data-bureau="${cle}"]`);
        // Un agent vient de finir : la zone passe en direct d'elle-même.
        await ligne.waitFor();
        const nom = p.locator(`#liveOsNoms .live-os-nom[data-cle="${cle}"]`);
        await ligne.hover();
        await p.waitForFunction((c) => document.querySelector(`#liveOsNoms .live-os-nom[data-cle="${c}"]`)?.classList.contains('is-lie'), cle);
        assert.equal(await p.evaluate(() => liveOsEtat.lien), cle, 'la toile encadre le même bureau');
        await p.mouse.move(0, 0);
        await p.waitForFunction(() => liveOsEtat.lien === null);
        await nom.hover();
        await p.waitForFunction((c) => document.querySelector(`#liveVue .live-agent[data-bureau="${c}"]`)?.classList.contains('is-lie'), cle);
        await p.mouse.move(0, 0);
        assert.deepEqual(erreurs, []);
        await ctx.close();
      } finally {
        db.prepare('DELETE FROM job WHERE id = ?').run(job);
      }
    });

    test('des MR qui bougent : la moitié haute, la marque d’un agent, son bureau et sa bulle ; vide, l’open space le dit', async () => {
      const { ctx, p } = await ouvrir({ width: 1280, height: 800 });
      // Cinq merge requests bougent, dont une ouverte par une session qui vient d'avoir sa note (5,5).
      await p.evaluate(() => {
        const at = new Date().toISOString();
        const mr = (n, etape, agent) => ({ project: 'grp/beta', mr: `!${n}`, titre: `MR ${n}`, etape, note: n === 31 ? 5.5 : null, notes: n === 31 ? [4, 5.5] : [], at, ouverte_at: at, agent });
        liveEtat.direct = { ...liveEtat.direct, vivant: { ...liveEtat.direct.vivant, mrs: true },
          mrs: [mr(31, 'reviewed', true), mr(32, 'opened', false), mr(33, 'reviewing', false), mr(34, 'merged', false), mr(35, 'opened', false)],
          open_space: { total: 1, etats: { note: 1 }, bureaux: [
            { cle: 't1', etat: 'note', projet: 'grp/beta', depuis: at, bouge: true, mr: { numero: '!31', titre: 'Panier', note: 5.5, notes: [4, 5.5], etape: 'reviewed', at } }] } };
        liveRendreDirect(); liveOsImage(); liveBasculer();
      });
      // La moitié haute : les cartes à la place d'« À l'affiche », autant qu'elle en tient, les autres comptées.
      const zone = p.locator('#liveVue .live-zone[data-zone="mrs"]');
      assert.equal(await zone.getAttribute('data-mrs'), 'oui');
      assert.ok(!(await p.locator('#liveAffiche').isVisible()));
      const vues = await p.locator('#liveMrs .live-mr:visible').count();
      assert.ok(vues >= 3, `trois cartes au moins sur un écran de 800 px : ${vues}`);
      assert.equal(await p.locator('#liveMrs .live-mrs-reste').textContent(), vues < 5 ? `+ ${5 - vues} autre${5 - vues > 1 ? 's' : ''}` : '');
      assert.equal(await p.evaluate(() => { const b = document.querySelector('#liveMrs'); return b.scrollHeight <= b.clientHeight + 1; }), true, 'rien ne déborde');
      assert.equal(await p.locator('#liveMrs .live-mr.is-agent .live-mr-agent').count(), 1, 'la marque d’un agent, sur la sienne seulement');
      assert.equal(await p.locator('#liveMrs .live-mr').first().locator('.live-mr-etape').textContent(), 'reviewée');
      // Le bureau de sa session, en bas : la note sous le nom, en ambre sous 7, et la bulle de la MR.
      const nom = p.locator('#liveOsNoms .live-os-nom');
      assert.equal(await nom.locator('b').textContent(), 'beta !31');
      assert.equal(await nom.locator('i').textContent(), 'note 5,5');
      assert.match(await nom.getAttribute('class'), /is-bas/, 'sous 7 : en ambre');
      await nom.hover();
      await p.waitForFunction(() => /!31 Panier/.test(document.querySelector('#liveInfo')?.textContent || ''));
      assert.match(await p.locator('#liveInfo').textContent(), /4 → 5,5/);
      assert.match(await p.locator('#liveInfo').textContent(), /Ouverte par une session d’agent/);
      assert.equal(await p.locator('#livePastilleTxt').textContent(), 'En direct');
      await p.mouse.move(0, 0);
      // Plus rien ne bouge : « À l'affiche » revient.
      await p.evaluate(() => { liveEtat.direct = { ...liveEtat.direct, mrs: [] }; liveRendreDirect(); });
      assert.equal(await zone.getAttribute('data-mrs'), 'non');
      assert.ok(await p.locator('#liveAffiche').isVisible());
      await p.evaluate(() => { liveEtat.direct = { ...liveEtat.direct, open_space: { total: 0, etats: {}, bureaux: [] } }; liveOsImage(); });
      assert.equal(await p.locator('#liveOsResume').textContent(), 'Personne au bureau : aucun agent n’a travaillé depuis hier.');
      assert.equal(await p.locator('#liveOsNoms .live-os-nom').count(), 0);
      assert.equal(await p.locator('#liveOs').getAttribute('data-vide'), 'oui');
      // Une exploration, une question libre, et ce qui a répondu : leur nom, leur geste en mots, le résumé.
      await p.evaluate(() => {
        const at = new Date().toISOString();
        const b = (cle, saveur, etat, projet, bouge) => ({ cle, saveur, etat, projet, depuis: at, mr: null, bouge });
        liveEtat.direct = { ...liveEtat.direct, open_space: { total: 4, etats: { explore: 1, reflechit: 1, repondu: 2 }, bureaux: [
          b('t1', 'explore', 'explore', 'grp/alpha', true), b('q1', 'ask', 'reflechit', null, true),
          b('t2', 'explore', 'repondu', 'grp/beta', false), b('q2', 'ask', 'repondu', null, false)] } };
        liveOsImage();
      });
      const noms = await p.locator('#liveOsNoms .live-os-nom').evaluateAll((els) => els.map((e) => `${e.querySelector('b').textContent} ${e.querySelector('i').textContent}`));
      assert.deepEqual(noms, ['alpha explore', 'question réfléchit', 'beta a répondu', 'question a répondu']);
      assert.equal(await p.locator('#liveOsNoms .live-os-nom.is-reflechit b svg use').getAttribute('href'), '#i-bulle');
      assert.equal(await p.locator('#liveOsResume').textContent(), '1 explore · 1 réfléchit à une question · 2 ont répondu');
      await p.locator('#liveOsNoms .live-os-nom.is-explore').hover();
      await p.waitForFunction(() => /^Exploration/.test(document.querySelector('#liveInfo')?.textContent.trim() || ''));
      await p.mouse.move(0, 0);
      assert.deepEqual(erreurs, []);
      await ctx.close();
    });
  });
});
