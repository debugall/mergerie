'use strict';
/* D'UN CONSTAT QUI REVIENT À UNE RÈGLE, deux choses que l'écran disait de travers :
 *   - le compteur « merge requests ouvertes touchées » d'une règle compte comme la review l'applique ;
 *   - « Habitudes » (Statistiques → Qualité) rapproche par le sens des constats aux titres tous différents.
 * L'agent est le faux agent, par le vrai chemin : processus, bloc à nonce, lecture. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startApp, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR, attendreServeur } = require('./helpers/app');
const { creerFauxAgent } = require('./helpers/faux-agent');
const seed = require('./helpers/stats-seed');
const { allerStats } = require('./helpers/stats-ecran');

const { dispo } = navigateurDispo();
let app; let faux; let repos; const mr = {};
const etat = async (projet = '') => (await app.api('GET', `/api/habitudes${projet ? `?project=${encodeURIComponent(projet)}` : ''}`)).body;
const lancer = (projet = '') => app.api('POST', '/api/habitudes', { project: projet });
const fini = (projet = '') => attendreServeur(async () => !(await etat(projet)).running, 'la recherche se termine');
/* Le numéro que le prompt a donné à chaque constat : c'est tout ce que l'agent peut rendre. */
const numero = (prompt, titre) => {
  const l = prompt.split('\n').find((x) => /^\d+ \| MR /.test(x) && x.includes(titre));
  return l ? Number(l.split(' | ')[0]) : null;
};
let preparer;

before(async () => {
  app = await startApp();
  await app.configure();
  repos = await seed.creerDepots(app);
  const A = repos['grp/alpha']; const B = repos['grp/beta'];
  const ins = (repo, iid, branche, chemins) => {
    const id = seed.insererMr(app.db, repo, iid, { titre: `MR ${iid}`, statut: 'reviewed' });
    app.db.prepare('UPDATE mr SET source_branch = ?, changed_paths = ? WHERE id = ?').run(branche, chemins, id);
    return id;
  };
  mr.a1 = ins(A, 1, 'hotfix-login', 'src/login.js');
  mr.a2 = ins(A, 2, 'feature-x', 'db/001.sql');
  mr.a3 = ins(A, 3, 'hotfix-base', 'db/002.sql');
  mr.a4 = ins(A, 4, 'feature-y', 'src/y.js');
  mr.b1 = ins(B, 1, 'hotfix-beta', 'src/z.js');
  faux = creerFauxAgent(fs.mkdtempSync(path.join(app.dataDir, 'faux-agent-')));
  process.env.COPILOT_DRY_RUN = '0';
  assert.equal((await app.api('PUT', '/api/config', { agent_bin: faux.bin })).status, 200);
  faux.jouer('bien');
  /* La liste envoyée, lue par le module lui-même : les numéros des réponses du faux agent en sortent. */
  const habitudes = require('../src/review/habitudes');
  preparer = (projet, lignes) => {
    const prompt = habitudes.prompt(habitudes.constats(projet), 'x');
    faux.repondreHabitudes(lignes.map(([titres, titre, regle]) => `${titres.map((x) => (typeof x === 'number' ? x : numero(prompt, x))).join(',')} | ${titre} | ${regle}`));
  };
});
after(async () => { if (app) await app.stop(); });

describe('le compteur d’une règle compte comme la review l’applique', () => {
  const touchees = async (corps) => {
    const r = await app.api('POST', '/api/rules', { label: 'r', content: 'vérifier', ...corps });
    assert.equal(r.status, 200, r.text);
    return (await app.api('GET', '/api/rules')).body.slice(-1)[0].open_mrs;
  };
  test('branche OU chemin : l’un des deux suffit', async () => {
    assert.equal(await touchees({ branch_match: 'hotfix', path_match: '*.sql' }), 4, 'a1 et b1 par la branche, a2 par le chemin, a3 par les deux');
  });
  test('une règle limitée à un dépôt ne compte que ses merge requests', async () => {
    assert.equal(await touchees({ branch_match: 'hotfix', path_match: '', repo_id: repos['grp/beta'] }), 1);
  });
});

describe('le badge « risque »', () => {
  test('une règle par chemin limitée à un dépôt ne marque que ses merge requests', async () => {
    app.db.prepare('DELETE FROM review_rule').run();
    app.db.prepare("UPDATE mr SET changed_paths = 'db/003.sql' WHERE id = ?").run(mr.b1);
    const risque = async (id) => (await app.api('GET', '/api/mrs')).body.find((m) => m.id === id).risk.map((r) => r.label);
    await app.api('POST', '/api/rules', { label: 'sql alpha', content: 'x', path_match: '*.sql', repo_id: repos['grp/alpha'] });
    assert.deepEqual([await risque(mr.a2), await risque(mr.b1)], [['sql alpha'], []]);
    await app.api('POST', '/api/rules', { label: 'sql partout', content: 'x', path_match: '*.sql' });
    assert.deepEqual([await risque(mr.a2), await risque(mr.b1)], [['sql alpha', 'sql partout'], ['sql partout']]);
  });
});

describe('les habitudes', () => {
  test('sans constats sur trois merge requests : refusé, sans appel', async () => {
    seed.insererConstat(app.db, mr.a1, 'Requête sans index sur task', 'src/db/task.js');
    assert.equal((await etat()).enough, false);
    assert.notEqual((await lancer()).status, 200);
    assert.equal(faux.appels().length, 0);
  });

  test('des titres différents se rapprochent ; le compte vient de la base, pas de l’agent', async () => {
    seed.insererConstat(app.db, mr.a2, 'derniers() lit toute la table', 'src/db/pipeline.js');
    seed.insererConstat(app.db, mr.a3, 'Index manquant pour la liste', 'src/db/liste.js');
    seed.insererConstat(app.db, mr.a3, 'Autre parcours complet', 'src/db/liste.js');
    seed.insererConstat(app.db, mr.a4, 'Libellé <b>en dur</b>', 'src/ui/y.js');
    seed.insererConstat(app.db, mr.b1, 'Texte non traduit', 'src/ui/z.js');
    preparer('', [
      [['Requête sans index', 'derniers()', 'Index manquant', 'Autre parcours', 999], 'Requête sans index', 'Vérifier qu’un index porte chaque requête | surtout les listes.'],
      [['Libellé', 'Texte non traduit', 'Index manquant'], 'Texte en dur', 'Passer par i18n.'],   // « Index manquant » est déjà pris : deux MR
    ]);
    assert.equal((await lancer()).status, 200);
    await fini();
    const { run, job } = await etat();
    assert.equal(job.status, 'done', job.message);
    assert.equal(run.groups.length, 1, 'le second groupe est sous le seuil');
    const g = run.groups[0];
    assert.equal(g.count, 3, 'quatre constats, trois merge requests');
    assert.equal(g.rule, 'Vérifier qu’un index porte chaque requête | surtout les listes.');
    assert.deepEqual(g.projects, ['grp/alpha']);
    assert.equal(g.examples.length, 4);
    assert.equal(run.n, 6);
    assert.ok(app.db.prepare("SELECT COUNT(*) n FROM usage WHERE kind = 'habits'").get().n >= 1, 'l’appel est compté');
  });

  test('un constat rejeté à la main n’est pas envoyé', async () => {
    const f = app.db.prepare("SELECT * FROM finding WHERE title LIKE 'Autre parcours%'").get();
    app.db.prepare('INSERT INTO finding_rejection (uid, mr_id, fingerprint, title, reason, created_at) VALUES (?,?,?,?,?,?)')
      .run('rej-1', f.mr_id, f.fingerprint, f.title, 'voulu', new Date().toISOString());
    assert.ok(!require('../src/review/habitudes').constats('').some((c) => c.title === f.title));
  });

  test('un bloc coupé est une erreur dite, et la recherche d’avant reste', async () => {
    const avant = (await etat()).run;
    faux.jouer('habitudes=tronque');
    await lancer(); await fini();
    const e = await etat();
    assert.equal(e.job.status, 'error');
    assert.deepEqual(e.run, avant);
  });

  test('deux clics, un seul appel ; arrêtée, elle peut se relancer', async () => {
    faux.jouer('habitudes=delai');
    const un = (await lancer()).body.job; const deux = (await lancer()).body.job;
    assert.equal(un.id, deux.id);
    await attendreServeur(async () => (await etat()).job.status === 'running', 'elle tourne');
    await app.api('POST', '/api/jobs/stop', { id: un.id });
    await fini();
    assert.equal((await etat()).job.status, 'stopped');
    faux.jouer('bien');
  });

  test('la consigne ajustée part, le format et les constats restent ; vide, elle est refusée', async () => {
    const avant = faux.appels().length;
    assert.notEqual((await app.api('POST', '/api/habitudes', { project: '', consigne: '  ' })).status, 200);
    assert.equal(faux.appels().length, avant, 'rien n’est parti');
    assert.equal((await app.api('POST', '/api/habitudes', { project: '', consigne: 'Ne garde que la base de données.' })).status, 200);
    await fini();
    assert.equal((await etat()).job.status, 'done', 'le bloc se lit encore');
    const p = (await app.api('GET', '/api/habitudes/prompt')).body;
    assert.equal(p.consigne, 'Ne garde que la base de données.', 'gardée pour la fois d’après');
    assert.match(p.apres, /<<<HABITUDES [\s\S]*Requête sans index sur task/);
    // Revenue à l'origine, elle n'est plus « la mienne ».
    await app.api('POST', '/api/habitudes', { project: '', consigne: p.origine }); await fini();
    assert.equal(app.db.prepare('SELECT consigne FROM habitude_run ORDER BY id DESC LIMIT 1').get().consigne, null);
  });

  test('chaque dépôt a sa recherche', async () => {
    assert.equal((await etat('grp/alpha')).run, null);
    assert.equal((await etat('grp/beta')).enough, false);
  });
});

describe('la carte « Habitudes »', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let nav; let page; const erreurs = [];
  before(async () => {
    nav = await lancerNavigateur();
    page = await nav.newPage({ viewport: { width: 1400, height: 1000 } });
    page.on('pageerror', (e) => erreurs.push(e.message));
    await page.goto(app.base);
  });
  after(async () => { if (nav) await nav.close(); });

  test('chercher, puis « En faire une règle » pré-remplit texte, dossier et dépôt', async () => {
    preparer('', [[['Requête sans index', 'derniers()', 'Index manquant'], 'Accès sans index', 'Vérifier les index.']]);
    await allerStats(page, 'qualite');
    await page.locator('#habitsRun').click();
    await page.locator('#habitsGo').click();
    const ligne = page.locator('#dashHabitudes [data-habit]').filter({ hasText: 'Accès sans index' });
    await ligne.waitFor();
    assert.match(await ligne.textContent(), /Vérifier les index\.[\s\S]*3 merge requests/);
    await ligne.locator('[data-rec-rule]').click();
    await page.waitForSelector('#tab-admin.active #sub-rules.active');
    await page.waitForFunction((id) => (document.querySelector('#ruleRepoBox .rule-repo') || {}).value === String(id), repos['grp/alpha']);
    assert.equal(await page.locator('#ruleForm [name="path_match"]').inputValue(), 'src/db/**');
    const avant = (await app.api('GET', '/api/rules')).body.length;
    await page.locator('#ruleForm button[type="submit"]').click();
    await attendreServeur(async () => (await app.api('GET', '/api/rules')).body.length === avant + 1, 'la règle est enregistrée');
    const r = (await app.api('GET', '/api/rules')).body.slice(-1)[0];
    assert.deepEqual([r.content, r.repo_id, r.path_match], ['Vérifier les index.', repos['grp/alpha'], 'src/db/**']);
    await page.waitForFunction(() => document.querySelector('#ruleRepoBox .rule-repo').value === '', null);
  });

  test('la fenêtre montre le prompt ; annuler n’envoie rien, l’origine se rétablit, la version ajustée part', async () => {
    await allerStats(page, 'qualite');
    const avant = faux.appels().length;
    await page.locator('#habitsRun').click();
    const champ = page.locator('#habitsConsigne');
    await champ.waitFor();
    assert.match(await page.locator('#habitsIntro').textContent(), /constats \(.+\), environ [\d\s]+ tokens/);
    assert.match(await page.locator('#habitsReste').textContent(), /ta consigne, ici[\s\S]*HABITUDES[\s\S]*Requête sans index sur task/);
    const origine = await champ.inputValue();
    await champ.fill('Autre chose');
    await page.locator('#habitsReset').click();
    assert.equal(await champ.inputValue(), origine);
    await page.keyboard.press('Escape');
    await page.locator('#habitsModal').waitFor({ state: 'hidden' });
    assert.equal(faux.appels().length, avant, 'fermer n’envoie rien');
    await page.locator('#habitsRun').click();
    await champ.fill('Seulement les index.');
    await page.locator('#habitsGo').click();
    await page.locator('#habitsModal').waitFor({ state: 'hidden' });
    await fini();
    assert.equal((await app.api('GET', '/api/habitudes/prompt')).body.consigne, 'Seulement les index.');
    await page.locator('#habitsRun').waitFor();
  });

  test('un titre venu d’une merge request reste du texte', async () => {
    preparer('', [[['Requête sans index', 'derniers()', 'Libellé'], 'Mélange <img src=x>', 'Règle <i>x</i>.']]);
    await allerStats(page, 'qualite');
    await page.locator('#habitsRun').click();
    await page.locator('#habitsGo').click();
    const ligne = page.locator('#dashHabitudes [data-habit]').filter({ hasText: 'Mélange <img src=x>' });
    await ligne.waitFor();
    assert.equal(await ligne.locator('img, i, b').count(), 0);
    assert.deepEqual(erreurs, []);
  });
});
