'use strict';
/* LES VÉRIFICATIONS PARTIES SEULES, SOUS LA POLITIQUE (secu_action_plan.md, P4, lot 1).
 *
 * `verificateurs.automatiques: false` coupait les reviews automatiques ; il coupe aussi les vérifications :
 *   - sans politique, rien ne change : une MR nouvelle déclenche le vérificateur coché, origine `automatique` ;
 *   - sous politique, la découverte ne lance rien, le dit, et la case reste cochée en base ; la porte commune
 *     (`creerVerification`) refuse tout run automatique ; un run à la main passe, origine `manuel` ;
 *   - un pipeline à déclencheur automatique qui contient une vérification est suspendu pour ses déclencheurs
 *     seulement (raison `verif-auto`), un pipeline manuel ne l'est pas ;
 *   - le formulaire grise les deux cases sans changer leur valeur, et les rouvre au retrait ;
 *   - au retrait de la politique, l'automatique repart. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { preparerPolitique } = require('./helpers/politique');
const { startApp, poserIdentiteGit, attendreServeur, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR } = require('./helpers/app');

const { dispo } = navigateurDispo();

function depot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pol-verif-remote-'));
  const g = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
  g('init', '-q', '-b', 'main');
  poserIdentiteGit(dir);
  fs.writeFileSync(path.join(dir, 'a.txt'), 'base\n');
  g('add', '-A'); g('commit', '-qm', 'base');
  g('checkout', '-q', '-b', 'feature/x');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'tête\n');
  g('add', '-A'); g('commit', '-qm', 'tête');
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir }).toString().trim();
  g('checkout', '-q', 'main');
  return { dir, head };
}

describe('Politique — vérifications automatiques coupées', () => {
  let pol; let app; let politique; let jobs; let suspendus; let d; let repoId; let verifier;
  const relire = (contenu) => { if (contenu === null) pol.retirer(); else pol.poser(contenu); return politique.relire(); };
  const COUPE = { verificateurs: { automatiques: false } };
  const verifications = () => app.db.prepare('SELECT * FROM verification ORDER BY id').all();
  const mrApi = (iid) => ({
    iid, title: `MR ${iid}`, state: 'opened', source_branch: 'feature/x', target_branch: 'main',
    web_url: `https://gitlab.test/grp/app/-/merge_requests/${iid}`, sha: d.head, created_at: new Date().toISOString(),
    author: { name: 'Testeur', username: 'testeur' },
  });
  const calme = () => attendreServeur(async () => {
    const { body } = await app.api('GET', '/api/status');
    return !body.running && !body.queued;
  }, 'la file est vide', 90000);

  before(async () => {
    pol = preparerPolitique();
    delete process.env.MERGERIE_SECURITY_POLICY;
    app = await startApp();
    /* eslint-disable global-require */
    politique = require('../src/core/politique');
    jobs = require('../src/jobs');
    suspendus = require('../src/jobs/pipeline/suspendus');
    /* eslint-enable global-require */
    d = depot();
    await app.configure({ clone_path: fs.mkdtempSync(path.join(os.tmpdir(), 'pol-verif-clones-')) });
    app.state.projects = [{ id: 1, path_with_namespace: 'grp/app', http_url_to_repo: d.dir }];
    repoId = (await app.api('POST', '/api/repos', { project: 'grp/app', url: d.dir })).body.id;
    const r = await app.api('POST', '/api/verifiers', {
      name: 'auto-pol', kind: 'commands', commands: ['true'], timeout_s: 60, run_base: false, auto_on_mr: 1, auto_on_stale: 1,
      repos: [{ repo_id: repoId, mode: 'worktree' }],
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    verifier = r.body;
  });
  after(async () => {
    pol.retirer();
    politique.relire();
    try { await calme(); } catch { /* on coupe quand même */ }
    await app.stop();
  });

  test('sans politique : une MR nouvelle part toute seule, origine `automatique`', async () => {
    assert.equal(politique.verifsAutoInterdites(), false);
    app.state.mrs['grp/app'] = [mrApi(1)];
    const { body: r } = await app.api('POST', '/api/discover');
    assert.equal(r.auto_verify.lancees, 1, JSON.stringify(r.auto_verify));
    assert.equal(verifications().at(-1).origine, 'automatique');
    await calme();
  });

  test('sous politique : la découverte ne lance rien et le dit, la case reste cochée, la porte refuse', async () => {
    relire(COUPE);
    assert.equal(politique.verifsAutoInterdites(), true);
    const avant = verifications().length;
    app.state.mrs['grp/app'] = [mrApi(1), mrApi(2)];
    const { body: r } = await app.api('POST', '/api/discover');
    assert.equal(r.created, 1, 'la MR est bien découverte');
    assert.equal(r.auto_verify.lancees, 0);
    assert.equal(r.auto_verify.politique, true, 'la raison est rendue');
    assert.equal(verifications().length, avant, 'aucune vérification');
    assert.equal(app.db.prepare('SELECT auto_on_mr, auto_on_stale FROM verifier WHERE id = ?').get(verifier.id).auto_on_mr, 1, 'réglage conservé');

    const v = app.db.prepare('SELECT * FROM verifier WHERE id = ?').get(verifier.id);
    const cibles = jobs.appliquerModes(v, [{ repo_id: repoId, mr_id: null, head_sha: 'origin/feature/x', base_sha: null, branch: 'feature/x', mode: 'worktree' }]);
    assert.throws(() => jobs.creerVerification({ verifier: v, cibles, enFile: true, automatique: true }), (e) => e.code === 'POLITIQUE' && e.status === 403);
    assert.throws(() => jobs.creerVerification({ verifier: v, cibles, enFile: true, origine: 'automatique' }), (e) => e.code === 'POLITIQUE');
    // Revue : la chaîne de validation d'une session partie SEULE (horaire d'agent, récurrence) est automatique.
    const { origineChaine } = require('../src/jobs/chaine-verif');   // eslint-disable-line global-require
    const tache = (extra) => app.db.prepare(`INSERT INTO task (repo_id, prompt, branch, status${extra ? `, ${extra[0]}` : ''}) VALUES (?, 'p', 'b', 'done'${extra ? ', ?' : ''})`)
      .run(repoId, ...(extra ? [extra[1]] : [])).lastInsertRowid;
    const ids = [tache(['triggered_by', 'schedule']), tache(['recurrence_uid', 'r-1']), tache(null)];
    assert.deepEqual(ids.map(origineChaine), ['automatique', 'automatique', 'chaine'], 'une session lancée par quelqu’un garde sa chaîne');
    app.db.prepare(`DELETE FROM task WHERE id IN (${ids.join(',')})`).run();

    assert.equal((await app.api('GET', '/api/config')).body.policy.verifs_auto_interdites, true);
    assert.equal((await app.api('GET', '/api/politique')).body.verifs_auto_interdites, true);
  });

  test('sous politique : un run à la main passe, origine `manuel`, affichée dans le rapport', async () => {
    const mrId = (await app.api('GET', '/api/mrs')).body.find((m) => m.iid === 2).id;
    const r = await app.api('POST', `/api/mrs/${mrId}/verify`, { verifier_id: verifier.id });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const ligne = verifications().at(-1);
    assert.equal(ligne.origine, 'manuel');
    assert.equal((await app.api('GET', `/api/verifications/${ligne.id}`)).body.origine, 'manuel');
    await calme();
  });

  test('pipelines : un déclencheur automatique avec une vérification est suspendu pour ses déclencheurs seulement', () => {
    const auto = { noeuds: [{ cle: 'd', type: 'declencheur.horaire' }, { cle: 'v', type: 'verification' }] };
    const manuel = { noeuds: [{ cle: 'd', type: 'declencheur.manuel' }, { cle: 'v', type: 'verification' }] };
    const sansVerif = { noeuds: [{ cle: 'd', type: 'declencheur.horaire' }] };
    assert.equal(suspendus.raison(auto), 'verif-auto');
    assert.equal(suspendus.suspendu(auto), false, 'le moteur, lui, laisse tourner un lancement à la main');
    assert.equal(suspendus.raison(manuel), null);
    assert.equal(suspendus.raison(sansVerif), null);
    relire(null);
    assert.equal(suspendus.raison(auto), null, 'sans politique, rien');
    relire(COUPE);
  });

  describe('formulaire', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
    let navigateur; let page;
    before(async () => {
      navigateur = await lancerNavigateur();
      page = await navigateur.newPage({ viewport: { width: 1500, height: 1100 } });
      await page.context().addCookies([app.cookieLocal()]);   // sous politique, pas de cookie sans amorce (B1)
    });
    after(async () => { if (navigateur) await navigateur.close(); });
    const ouvrir = async () => {
      await page.goto(app.base);
      await page.locator('nav button[data-tab="admin"]').click();
      await page.locator('#tab-admin .subnav [data-sub="verifiers"]').click();
      await page.locator(`#verifierList [data-vedit="${verifier.id}"]`).click();
    };

    test('les cases se grisent sous politique, gardent leur valeur à l’enregistrement, et se rouvrent au retrait', async () => {
      await ouvrir();
      await page.waitForFunction(() => document.querySelector('#verifierForm [name="auto_on_mr"]').disabled);
      assert.equal(await page.locator('#verifierForm [name="auto_on_mr"]').isChecked(), true, 'la valeur reste affichée');
      assert.equal(await page.locator('#verifierForm [name="auto_on_stale"]').isDisabled(), true);
      // Un autre champ change : c'est lui qui prouve que l'enregistrement a eu lieu.
      await page.locator('#verifierForm [name="timeout_s"]').fill('130');
      await page.locator('#verifierForm button[type="submit"]').click();
      await attendreServeur(() => app.db.prepare('SELECT timeout_s FROM verifier WHERE id = ?').get(verifier.id).timeout_s === 130,
        'le formulaire est enregistré', 15000);
      const l = app.db.prepare('SELECT auto_on_mr, auto_on_stale FROM verifier WHERE id = ?').get(verifier.id);
      assert.deepEqual([l.auto_on_mr, l.auto_on_stale], [1, 1], 'les cases grisées n’ont rien effacé');

      relire(null);
      await ouvrir();
      await page.waitForFunction(() => !document.querySelector('#verifierForm [name="auto_on_mr"]').disabled);
      relire(COUPE);
    });
  });

  /* LOT 2 : la liste blanche d'empreintes, le HOME jetable imposé, ses fichiers et ses caches. */
  test('empreinte : la même sur tous les postes — argv, portée, noms de variables, jamais leurs valeurs', () => {
    const pv = require('../src/verify/politique-verif');   // eslint-disable-line global-require
    const a = pv.empreinteCommande('npm test', { env_keys: '["B","A"]' });
    assert.equal(a, pv.empreinteCommande({ command: 'npm  test', scope: 'repo', repo_id: 7 }, { env_keys: '["A","B"]' }));
    assert.notEqual(a, pv.empreinteCommande('npm test', { env_keys: '["A"]' }));
    assert.notEqual(a, pv.empreinteCommande({ command: 'npm test', scope: 'global' }, { env_keys: '["A","B"]' }));
    assert.equal(pv.cleCouvre('grp/*', 'grp/app'), true);
    assert.equal(pv.cleCouvre('grp/*', 'grpx/app'), false);
  });

  test('liste blanche : absente de la politique, refusée avec l’empreinte ; publiée (script), elle passe', async () => {
    relire(null);
    const mrId = (await app.api('GET', '/api/mrs')).body.find((m) => m.iid === 2).id;
    const sortie = execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'empreinte-verificateur.js'), 'grp/app', 'auto-pol'],
      { env: { ...process.env, MERGERIE_DATA_DIR: app.dataDir }, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
    const fragment = JSON.parse(sortie).verificateurs.commandes_autorisees;
    assert.equal(fragment['grp/app'].length, 1);

    relire({ verificateurs: { commandes_autorisees: { 'autre/projet': fragment['grp/app'] } } });
    const refus = await app.api('POST', `/api/mrs/${mrId}/verify`, { verifier_id: verifier.id });
    assert.equal(refus.status, 403, JSON.stringify(refus.body));
    assert.ok(refus.body.error.includes(fragment['grp/app'][0]), 'le refus donne l’empreinte à publier');

    relire({ verificateurs: { commandes_autorisees: { 'grp/*': fragment['grp/app'] } } });
    const ok = await app.api('POST', `/api/mrs/${mrId}/verify`, { verifier_id: verifier.id });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    await calme();
    assert.notEqual(verifications().at(-1).status, 'error', verifications().at(-1).error || '');
  });

  test('liste blanche : une commande qui commence par un chemin local est refusée avec le conseil du PATH', async () => {
    const r = await app.api('POST', '/api/verifiers', {
      name: 'chemin-pol', kind: 'commands', commands: ['/usr/bin/true'], timeout_s: 60, run_base: false,
      repos: [{ repo_id: repoId, mode: 'worktree' }],
    });
    const mrId = (await app.api('GET', '/api/mrs')).body.find((m) => m.iid === 2).id;
    const refus = await app.api('POST', `/api/mrs/${mrId}/verify`, { verifier_id: r.body.id });
    assert.equal(refus.status, 403);
    assert.match(refus.body.error, /PATH/);
  });

  test('HOME imposé même à la main : fichiers déclarés recopiés en lecture seule, caches propres qui survivent au run', async () => {
    const faux = fs.mkdtempSync(path.join(os.tmpdir(), 'pol-verif-home-'));
    fs.writeFileSync(path.join(faux, '.npmrc'), 'registry=https://interne.test/\n');
    fs.writeFileSync(path.join(faux, 'secret.txt'), 'ne doit pas passer');
    const sonde = path.join(app.dataDir, 'sonde-home.js');
    const rapport = path.join(app.dataDir, 'sonde-home.json');
    fs.writeFileSync(sonde, `const fs = require('fs'), p = require('path'), h = process.env.HOME;
      let ecrit = true; try { fs.writeFileSync(p.join(h, '.npmrc'), 'x'); } catch { ecrit = false; }
      fs.mkdirSync(p.join(h, '.cache-pol'), { recursive: true }); fs.writeFileSync(p.join(h, '.cache-pol', 'trace'), 'ok');
      fs.writeFileSync(${JSON.stringify(rapport)}, JSON.stringify({ h, npmrc: fs.readFileSync(p.join(h, '.npmrc'), 'utf8'), ecrit,
        secret: fs.existsSync(p.join(h, 'secret.txt')) }));\n`);
    const r = await app.api('POST', '/api/verifiers', {
      name: 'home-pol', kind: 'commands', commands: [`node ${sonde}`], timeout_s: 60, run_base: false,
      repos: [{ repo_id: repoId, mode: 'worktree' }],
    });
    relire({ verificateurs: { home_jetable: true, home_fichiers: ['.npmrc', 'absent.txt'], home_caches: ['.cache-pol'] } });
    const vrai = process.env.HOME;
    process.env.HOME = faux;
    try {
      const mrId = (await app.api('GET', '/api/mrs')).body.find((m) => m.iid === 2).id;
      const lance = await app.api('POST', `/api/mrs/${mrId}/verify`, { verifier_id: r.body.id, isolated_home: false });
      assert.equal(lance.status, 200, JSON.stringify(lance.body));
      await calme();
    } finally { process.env.HOME = vrai; }
    const vu = JSON.parse(fs.readFileSync(rapport, 'utf8'));
    assert.notEqual(vu.h, faux, 'pas le vrai HOME, même lancé à la main');
    assert.ok(vu.h.startsWith(path.join(app.dataDir, 'tmp')), vu.h);
    /* Root passe outre la lecture seule (chmod) : dans un conteneur lancé en root, la sonde réécrit le fichier. Le
       runner de la CI, lui, n'est pas root — la preuve y est faite. */
    if (!(process.getuid && process.getuid() === 0)) {
      assert.equal(vu.npmrc, 'registry=https://interne.test/\n', 'le fichier déclaré est là');
      assert.equal(vu.ecrit, false, 'en lecture seule');
    }
    assert.equal(vu.secret, false, 'ce qui n’est pas déclaré ne passe pas');
    assert.equal(fs.readFileSync(path.join(app.dataDir, 'verif-caches', 'grp_app', '.cache-pol', 'trace'), 'utf8'), 'ok', 'le cache survit au HOME jetable');
    assert.ok(!fs.existsSync(path.join(faux, '.cache-pol')), 'jamais le cache du vrai HOME');
    const log = String(verifications().at(-1).log || '') + JSON.stringify(verifications().at(-1));
    assert.ok(!log.includes('interne.test'), 'le contenu du fichier n’est jamais journalisé');
    relire(COUPE);
  });

  /* RETOURS RSSI, R4 : aucun secret dans un vérificateur sans exception déclarée, jamais pour un run parti seul ;
     sensible par le NOM ou par la VALEUR ; les fichiers du HOME jetable passés au scan. Sans politique : inchangé. */
  test('R4 : variables sensibles (nom ou valeur) refusées sous politique, exception par vérificateur, jamais en automatique', async () => {
    const JETON = ['ghp', 'R4r4R4r4R4r4R4r4R4r4R4r4R4r4R4r4R4r4'].join('_');
    const r = await app.api('POST', '/api/verifiers', {
      name: 'vars-pol', kind: 'commands', commands: ['true'], timeout_s: 60, run_base: false,
      env: `NPM_TOKEN=abc\nCONFIG=${JETON}\nLIBRE=valeur-ordinaire`, repos: [{ repo_id: repoId, mode: 'worktree' }],
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const mrId = (await app.api('GET', '/api/mrs')).body.find((m) => m.iid === 2).id;
    const lancer = () => app.api('POST', `/api/mrs/${mrId}/verify`, { verifier_id: r.body.id });
    const pv = require('../src/verify/politique-verif');   // eslint-disable-line global-require
    const refus = [];
    require('../src/core/events').on('politique.refus', (x) => { refus.push(x); });   // eslint-disable-line global-require

    assert.equal(pv.sensible('NPM_TOKEN', 'x'), 'nom');
    assert.equal(pv.sensible('DB_PASSWORD', 'x'), 'nom');
    assert.equal(pv.sensible('CONFIG', JETON), 'valeur');
    assert.equal(pv.sensible('DATABASE_URL', 'postgres://app:Sup3rS3cret@db.interne/app'), 'valeur');
    assert.equal(pv.sensible('KEYBOARD_LAYOUT', 'fr'), null);
    assert.equal(pv.sensible('NODE_ENV', 'test'), null);

    relire(null);
    let l = await lancer();
    assert.equal(l.status, 200, `sans politique, rien ne change : ${JSON.stringify(l.body)}`);
    await calme();

    relire({ verificateurs: { automatiques: true } });
    l = await lancer();
    assert.equal(l.status, 403, JSON.stringify(l.body));
    assert.match(l.body.error, /NPM_TOKEN/);
    assert.match(l.body.error, /CONFIG/);
    assert.ok(!l.body.error.includes(JETON) && !/LIBRE/.test(l.body.error), 'les noms sensibles, jamais les valeurs');
    const ev = refus.filter((x) => x.motif === 'variable-sensible').at(-1);
    assert.deepEqual(ev.noms.sort(), ['CONFIG', 'NPM_TOKEN']);
    assert.ok(!JSON.stringify(refus).includes(JETON), 'aucune valeur dans l’audit');

    relire({ verificateurs: { automatiques: true, variables: { sensibles_autorisees: { 'vars-pol': ['NPM_TOKEN', 'CONFIG'] } } } });
    l = await lancer();
    assert.equal(l.status, 200, `exception déclarée, lancé à la main : ${JSON.stringify(l.body)}`);
    await calme();
    const v = app.db.prepare('SELECT * FROM verifier WHERE id = ?').get(r.body.id);
    assert.throws(() => pv.exigerVariables(v, { automatique: true }), (e) => e.status === 403 && /parti seul|starts on its own/.test(e.message), 'jamais en automatique');
    assert.doesNotThrow(() => pv.exigerVariables(v, { automatique: false }));
    const c = (await app.api('GET', '/api/conformite')).body;
    assert.deepEqual(c.exceptions.variables, [{ verificateur: 'vars-pol', variables: ['NPM_TOKEN', 'CONFIG'] }]);
    assert.equal(JSON.stringify(c).includes(JETON), false);

    // `home_fichiers` : un `.npmrc` à jeton reste dehors, sauf déclaré.
    const faux = fs.mkdtempSync(path.join(os.tmpdir(), 'pol-r4-home-'));
    fs.writeFileSync(path.join(faux, '.npmrc'), '//registry.interne/:_authToken=npm_r4R4r4R4\n');
    fs.writeFileSync(path.join(faux, '.pip.conf'), '[global]\nindex-url = https://pypi.interne/simple\n');
    const vrai = process.env.HOME;
    const remplir = () => { const h = fs.mkdtempSync(path.join(os.tmpdir(), 'pol-r4-jetable-')); const notes = []; pv.preparerHome(h, (x) => notes.push(x)); return { h, notes }; };
    process.env.HOME = faux;
    try {
      relire({ verificateurs: { home_jetable: true, home_fichiers: ['.npmrc', '.pip.conf'] } });
      let { h, notes } = remplir();
      assert.ok(!fs.existsSync(path.join(h, '.npmrc')), 'le fichier à jeton ne passe pas');
      assert.ok(fs.existsSync(path.join(h, '.pip.conf')), 'un fichier sans secret passe');
      assert.ok(notes.some((x) => /\.npmrc/.test(x)) && !notes.join('').includes('npm_r4'), 'le journal le dit, sans le contenu');
      relire({ verificateurs: { home_jetable: true, home_fichiers: ['.npmrc'], variables: { fichiers_sensibles: ['.npmrc'] } } });
      ({ h } = remplir());
      assert.ok(fs.existsSync(path.join(h, '.npmrc')), 'déclaré par la DSI : recopié');
      assert.deepEqual((await app.api('GET', '/api/conformite')).body.exceptions.fichiers, ['.npmrc']);
      assert.ok((await app.api('GET', '/api/conformite')).body.ecarts.includes('exceptions-sans-expiration'), 'une exception sans date de fin est un écart');
      // Revue n°2 (P0.4) : jamais pour un run parti seul…
      const auto = fs.mkdtempSync(path.join(os.tmpdir(), 'pol-r4-auto-'));
      pv.preparerHome(auto, () => {}, [], { automatique: true });
      assert.ok(!fs.existsSync(path.join(auto, '.npmrc')), 'run automatique : le fichier déclaré reste dehors');
      // … ni passée la date d'expiration : fichiers et variables.
      relire({ verificateurs: { home_jetable: true, home_fichiers: ['.npmrc'], variables: { fichiers_sensibles: ['.npmrc'], sensibles_autorisees: { 'vars-pol': ['NPM_TOKEN', 'CONFIG'] }, exceptions_expirent_le: '2020-01-01' } } });
      ({ h } = remplir());
      assert.ok(!fs.existsSync(path.join(h, '.npmrc')), 'exceptions expirées : le fichier reste dehors');
      assert.throws(() => pv.exigerVariables(v, { automatique: false }), (e) => e.status === 403, 'exceptions expirées : les variables sont refusées');
      const ce = (await app.api('GET', '/api/conformite')).body;
      assert.ok(ce.ecarts.includes('exceptions-expirees'), JSON.stringify(ce.ecarts));
      assert.equal(ce.exceptions.expirees, true);
      relire({ verificateurs: { variables: { sensibles_autorisees: { 'vars-pol': ['NPM_TOKEN', 'CONFIG'] }, exceptions_expirent_le: '2999-01-01' } } });
      assert.doesNotThrow(() => pv.exigerVariables(v, { automatique: false }), 'date à venir : l’exception vaut');
      // La liste blanche des NOMS : une variable anodine hors liste est refusée aussi.
      relire({ verificateurs: { variables: { sensibles_autorisees: { 'vars-pol': ['NPM_TOKEN', 'CONFIG'] }, exceptions_expirent_le: '2999-01-01', noms_autorises: ['NPM_TOKEN', 'CONFIG'] } } });
      assert.throws(() => pv.exigerVariables(v, { automatique: false }), (e) => e.status === 403 && /LIBRE/.test(e.message));
    } finally { process.env.HOME = vrai; }
    relire(COUPE);
  });

  /* Revue n°2 (P0.4) : un jeton du serveur (accès local, GitHub/Copilot) recopié dans une variable au nom anodin ne part
     jamais vers le code d'un dépôt. */
  test('les jetons du serveur, même sous un nom anodin, ne passent pas à un vérificateur', () => {
    const vr = require('../src/verify/verifyrun');   // eslint-disable-line global-require
    const venv = require('../src/verify/verifierenv');   // eslint-disable-line global-require
    const avant = process.env.GH_TOKEN;
    process.env.GH_TOKEN = 'gho_jetonDuServeurPourCopilot123';
    try {
      const uid = `uid-jetons-${Date.now()}`;
      venv.poser(uid, { SETTINGS: 'gho_jetonDuServeurPourCopilot123', AUTRE: 'normal' });
      const env = vr.envVerifier({ uid, env_keys: JSON.stringify(['SETTINGS', 'AUTRE']) });
      assert.equal(env.SETTINGS, undefined, 'retirée par valeur');
      assert.equal(env.AUTRE, 'normal');
      assert.ok(!Object.values(env).includes('gho_jetonDuServeurPourCopilot123'));
      assert.deepEqual(Object.keys(env).filter((k) => !['SETTINGS', 'AUTRE'].includes(k)).sort(), ['HOME', 'LANG', 'MERGERIE_VERIFY', 'PATH'], 'environnement en liste blanche');
      const journal = [];
      vr.envVerifier({ uid, env_keys: JSON.stringify(['SETTINGS', 'AUTRE']) }, { onLog: (l) => journal.push(l) });
      assert.ok(journal.some((l) => l.includes('SETTINGS') && !l.includes('gho_')), 'le retrait est dit, par son nom');
      // Hors politique, rien ne change : la variable choisie par l'utilisateur passe (revue).
      relire(null);
      assert.equal(vr.envVerifier({ uid, env_keys: JSON.stringify(['SETTINGS', 'AUTRE']) }).SETTINGS, 'gho_jetonDuServeurPourCopilot123');
      relire(COUPE);
      venv.oublier(uid);
    } finally { if (avant === undefined) delete process.env.GH_TOKEN; else process.env.GH_TOKEN = avant; }
  });

  test('au retrait de la politique, l’automatique repart', async () => {
    relire(null);
    app.state.mrs['grp/app'] = [mrApi(1), mrApi(2), mrApi(3)];
    const { body: r } = await app.api('POST', '/api/discover');
    assert.equal(r.auto_verify.lancees, 1, JSON.stringify(r.auto_verify));
    assert.equal(verifications().at(-1).origine, 'automatique');
  });
});
