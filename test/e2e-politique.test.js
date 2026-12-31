'use strict';
/* LA POLITIQUE DE SÉCURITÉ DE L'ORGANISATION, DE BOUT EN BOUT (secu_action_plan.md, P0).
 *
 * Un seul serveur, et une politique qu'on pose, falsifie et retire en cours de route dans un dossier
 * désigné par `MERGERIE_POLICY_FILE` (posée avant `startApp()`), relue en processus par
 * `politique.relire()` plutôt que d'attendre les 5 minutes du minuteur. Ce qu'on prouve :
 *   - sans politique, rien ne change — base neuve approuvée, automatisme coché approuvé, jetons du
 *     coffre intacts après un enregistrement ;
 *   - sous politique, les valeurs imposées recouvrent la configuration sans jamais être écrites en
 *     base, une valeur contraire est refusée, les approbations restent celles de la base ;
 *   - la politique invalide donne le mode restreint : consultation seule (toute route d'écriture
 *     refusée, sauf la langue et le coffre), aucune tâche de fond, même coffre déverrouillé ;
 *   - le retrait de la politique rend l'état d'avant. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { preparerPolitique } = require('./helpers/politique');
const { startApp, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR } = require('./helpers/app');
const { creerDepotNu } = require('./helpers/partage');

const MDP = 'mot-de-passe-maitre';
const { dispo } = navigateurDispo();
const CAPTURES = process.env.MERGERIE_CAPTURES || '';

describe('Politique de sécurité — de bout en bout', () => {
  let pol; let app; let server; let politique; let config; let approbation; let datasync; let coffre; let events;
  const refus = [];
  const brute = () => config.configBrute();
  const relire = (contenu, opts) => {
    if (contenu === null) pol.retirer(); else pol.poser(contenu, opts);
    return politique.relire();
  };

  before(async () => {
    pol = preparerPolitique();
    delete process.env.MERGERIE_SECURITY_POLICY;
    /* Le `.env` du poste (chargé par le serveur en processus, sans écraser ce qui est déjà posé) peut porter
       `COPILOT_ARGS=--dangerously-skip-permissions` : sous politique, il bloquerait les lancements (P1, voulu).
       Vide ici, pour que le test ne dépende pas du poste qui le joue. */
    process.env.AGENT_ARGS = '';
    process.env.COPILOT_ARGS = '';
    app = await startApp();
    /* eslint-disable global-require */
    server = require('../src/server');
    politique = require('../src/core/politique');
    config = require('../src/data/config');
    approbation = require('../src/data/approbation');
    datasync = require('../src/data/datasync');
    coffre = require('../src/data/coffre');
    events = require('../src/core/events');
    /* eslint-enable global-require */
    events.on('politique.refus', (p) => { refus.push(p); });
    await app.configure({ data_sync_seconds: '600' });
  });
  after(async () => {
    pol.retirer();
    politique.relire();
    await app.stop();
  });

  test('sans politique : rien d’imposé, base neuve approuvée au démarrage', async () => {
    const p = (await app.api('GET', '/api/politique')).body;
    assert.equal(p.etat, 'absente');
    assert.deepEqual(p.ecarts, []);
    assert.deepEqual(config.getConfig(), brute());
    // `reprendreLExistant` reçoit une FONCTION de lecture : avec un objet, la base ne serait jamais approuvée.
    assert.equal(approbation.configApprouvee(brute()), true);
    assert.equal((await app.api('GET', '/api/config')).body.auto_approval.pending, false);
    assert.deepEqual(server.etatFond(), { fond: true, menage: true });
  });

  test('sans politique : cocher un automatisme reste approuvé', async () => {
    assert.equal((await app.api('PUT', '/api/config', { auto_review_new: '1' })).status, 200);
    assert.equal(brute().auto_review_new, '1');
    assert.equal((await app.api('GET', '/api/config')).body.auto_approval.pending, false);
  });

  test('les jetons du coffre survivent à un enregistrement, sans politique puis avec', async () => {
    const jeton = brute().access_token;
    assert.ok(jeton, 'un jeton de forge est configuré');
    assert.equal((await app.api('POST', '/api/coffre/activer', { mdp: MDP, confirmation: MDP })).status, 200);
    const formulaire = { language: 'fr', converge_threshold: '2', gitlab_url: brute().gitlab_url, agent_args: '', agent_backend: 'auto' };
    const verifier = (quand) => {
      assert.equal(brute().access_token, jeton, `jeton du coffre intact (${quand})`);
      assert.equal(app.db.prepare('SELECT access_token FROM local_config WHERE id = 1').get().access_token, '', `local_config vide (${quand})`);
    };
    for (const etape of ['sans politique', 'avec politique']) {
      if (etape === 'avec politique') assert.equal(relire({ agents: { mode: 'secure' } }).etat, 'appliquee');
      assert.equal((await app.api('PUT', '/api/config', { language: 'fr' })).status, 200);
      verifier(`${etape}, langue seule`);
      const r = await app.api('PUT', '/api/config', formulaire);
      assert.equal(r.status, 200, r.text);
      verifier(`${etape}, formulaire`);
    }
    relire(null);
  });

  test('valeur imposée : superposée à la lecture, retirée à l’écriture, une autre refusée', async () => {
    assert.equal((await app.api('PUT', '/api/config', { agent_mode: 'yolo' })).status, 200);
    const chargements = [];
    const off = events.on('politique.chargement', (p) => { chargements.push(p); });
    assert.equal(relire({ agents: { mode: 'secure' } }).etat, 'appliquee');
    await new Promise((r) => setImmediate(r));
    off();
    assert.equal(chargements.length, 1, 'la bascule est annoncée sur le bus');
    assert.deepEqual(chargements[0].ecarts.map((e) => e.champ), ['agent_mode']);

    assert.equal((await app.api('GET', '/api/config')).body.agent_mode, 'secure');
    const p = (await app.api('GET', '/api/politique')).body;
    assert.equal(p.etat, 'appliquee');
    assert.deepEqual(p.imposes, { agent_mode: 'secure' });
    assert.deepEqual(p.ecarts, [{ champ: 'agent_mode', base: 'yolo', impose: 'secure' }]);

    // Le formulaire renvoie la valeur affichée (imposée) avec un autre réglage : il passe, la base garde yolo.
    let r = await app.api('PUT', '/api/config', { agent_mode: 'secure', converge_threshold: '3' });
    assert.equal(r.status, 200, r.text);
    assert.equal(brute().agent_mode, 'yolo', 'la valeur imposée n’est jamais écrite');
    assert.equal(String(brute().converge_threshold), '3');

    const avant = refus.length;
    r = await app.api('PUT', '/api/config', { agent_mode: 'yolo', converge_threshold: '4' });
    assert.equal(r.status, 403);
    assert.match(r.body.error, /agent_mode/);
    assert.equal(String(brute().converge_threshold), '3', 'refusée en entier : rien n’est écrit');
    await new Promise((res) => setImmediate(res));
    assert.equal(refus.length, avant + 1, 'le refus part sur le bus');

    relire(null);
    assert.equal(config.getConfig().agent_mode, 'yolo', 'le retrait rend l’état d’avant');
    assert.equal((await app.api('PUT', '/api/config', { agent_mode: 'secure' })).status, 200);
  });

  test('approbations : la politique ne se fait pas approuver, et son retrait ne dérègle rien', async () => {
    assert.equal(brute().auto_review_new, '1');
    relire({ verificateurs: { automatiques: false } });
    let c = (await app.api('GET', '/api/config')).body;
    assert.equal(c.auto_review_new, '0', 'coupé par la politique');
    assert.equal(c.auto_approval.pending, false, 'rien « à approuver » pour une valeur imposée');

    assert.equal((await app.api('PUT', '/api/config', { auto_review_new: '0', language: 'fr' })).status, 200);
    assert.equal(brute().auto_review_new, '1', 'la base garde le choix de l’utilisateur');
    assert.equal((await app.api('POST', '/api/config/approve-auto', { signature: c.auto_approval.signature })).status, 200);
    assert.equal(approbation.configApprouvee(brute()), true, 'l’empreinte approuvée est celle de la base');

    // Un changement venu de l'équipe pendant la politique reste à approuver.
    app.db.prepare("UPDATE config SET auto_rereview_stale = '1' WHERE id = 1").run();
    assert.equal((await app.api('GET', '/api/config')).body.auto_approval.pending, true);
    app.db.prepare("UPDATE config SET auto_rereview_stale = '0' WHERE id = 1").run();

    relire(null);
    c = (await app.api('GET', '/api/config')).body;
    assert.equal(c.auto_review_new, '1');
    assert.equal(c.auto_approval.pending, false, 'au retrait, rien ne repasse « à approuver »');
  });

  test('champs à règle : seule une valeur NOUVELLE contraire est refusée, l’existant reste intact', async () => {
    const url = brute().gitlab_url;
    const jeton = brute().access_token;
    relire({
      agents: { backends_autorises: ['copilot'], args_interdits: ['--yolo'] },
      forges: { hotes_autorises: ['gitlab.example.com'] },
    });
    // L'URL déjà en base, hors liste, renvoyée telle quelle : elle passe et le jeton reste.
    assert.equal((await app.api('PUT', '/api/config', { gitlab_url: url, agent_backend: 'auto', language: 'fr' })).status, 200);
    assert.equal(brute().access_token, jeton, 'le jeton n’est pas effacé');
    assert.ok((await app.api('GET', '/api/politique')).body.ecarts.some((e) => e.champ === 'gitlab_url' && e.regle === 'hote'));

    assert.equal((await app.api('PUT', '/api/config', { gitlab_url: 'https://ailleurs.example.org' })).status, 403);
    assert.equal(brute().gitlab_url, url);
    assert.equal((await app.api('PUT', '/api/config', { agent_backend: 'claude' })).status, 403);
    assert.equal((await app.api('PUT', '/api/config', { agent_args: '--model x --yolo' })).status, 403);
    assert.equal((await app.api('PUT', '/api/config', { agent_backend: 'copilot', agent_args: '--model x' })).status, 200);
    assert.equal(brute().agent_backend, 'copilot');

    // « Utiliser par défaut » un profil dont le backend est interdit : refusé, rien ne bouge.
    const profil = (await app.api('POST', '/api/agent-clis', { name: 'Profil claude', bin: 'claude', backend: 'claude' })).body;
    assert.ok(profil.id, JSON.stringify(profil));
    const r = await app.api('POST', `/api/agent-clis/${profil.id}/default`);
    assert.equal(r.status, 403, r.text);
    assert.equal(brute().agent_backend, 'copilot');
    assert.equal(app.db.prepare('SELECT backend FROM agent_cli WHERE id = ?').get(profil.id).backend, 'claude', 'la transaction est annulée');

    relire(null);
    assert.equal((await app.api('PUT', '/api/config', { agent_backend: 'auto', agent_args: '' })).status, 200);
  });

  test('dépôt partagé imposé : comparé à l’origin réel du clone, rattachement limité au dépôt imposé', async () => {
    const racine = fs.mkdtempSync(path.join(app.dataDir, 'politique-partage-'));
    const nu = creerDepotNu(racine);
    const autre = creerDepotNu(racine, 'autre.git');
    const r0 = await app.api('POST', '/api/data-sync/attach', { url: nu });
    assert.equal(r0.status, 200, r0.text);

    relire({ partage: { depot_impose: autre } });
    assert.equal(await datasync.tour(), null, 'origin ≠ dépôt imposé : pas de synchronisation');
    assert.match(String(datasync.statut().erreur), /impose|requires/);
    assert.equal(brute().data_repo_url, nu, 'l’URL des réglages n’est pas superposée');
    assert.equal((await app.api('PUT', '/api/config', { data_repo_url: path.join(racine, 'troisieme.git') })).status, 403);
    assert.equal((await app.api('POST', '/api/data-sync/attach', { url: path.join(racine, 'troisieme.git') })).status, 403);
    assert.equal((await app.api('POST', '/api/data-sync/attach', {})).status, 403, 'se rattacher à l’URL actuelle, non imposée');

    relire({ partage: { depot_impose: nu } });
    assert.notEqual(await datasync.tour(), null, 'origin = dépôt imposé : la synchronisation reprend');

    relire({ partage: { actif: false } });
    assert.equal(datasync.demarrer(), false, 'partage désactivé : la boucle ne démarre pas');
    assert.equal(await datasync.tour(), null);
    relire(null);
    assert.equal(datasync.demarrer(), true);
  });

  test('mode restreint : consultation seule, aucune tâche de fond, toute route d’écriture refusée', async () => {
    const e = relire({ agents: { mode: 'secure' } }, { falsifier: true });
    assert.equal(e.etat, 'restreint');
    assert.equal(e.raison, 'signature');
    assert.deepEqual(server.etatFond(), { fond: false, menage: false });

    assert.equal((await app.api('GET', '/api/mrs')).status, 200, 'la consultation reste servie');
    assert.equal((await app.api('GET', '/api/politique')).body.etat, 'restreint');
    assert.equal((await app.api('PUT', '/api/config', { language: 'en' })).status, 200, 'la langue seule passe');
    assert.equal(brute().language, 'en');
    const melange = await app.api('PUT', '/api/config', { language: 'fr', converge_threshold: '5' });
    assert.equal(melange.status, 403);
    assert.equal(melange.body.code, 'POLITIQUE_RESTREINT');
    assert.equal(brute().language, 'en', 'refusée en entier');
    assert.equal((await app.api('PUT', '/api/config', { language: 'fr' })).status, 200);

    /* TOUTES les routes d'écriture, lues dans la table d'Express : une route ajoutée sans y penser est
       d'office du côté refusé. */
    const permises = new Set(['PUT /api/config', 'POST /api/coffre/verrouiller', 'POST /api/coffre/ressaisir-vu',
      // Arrêter reste permis (revue) : un job parti avant le passage en restreint doit pouvoir être stoppé.
      'POST /api/jobs/stop', 'POST /api/jobs/:id/stop', 'POST /api/jobs/:id/force-stop', 'POST /api/pipeline-runs/:id/stop']);
    for (const arret of ['/api/jobs/stop', '/api/jobs/1/stop', '/api/jobs/1/force-stop', '/api/pipeline-runs/1/stop']) {
      const r = await app.api('POST', arret, {});
      assert.notEqual(r.body && r.body.code, 'POLITIQUE_RESTREINT', `${arret} : ${r.status}`);
    }
    const routes = [];
    for (const couche of server.app._router.stack) {
      if (!couche.route) continue;
      for (const chemin of [].concat(couche.route.path)) {
        if (typeof chemin !== 'string' || !chemin.startsWith('/api/')) continue;
        for (const m of Object.keys(couche.route.methods)) {
          const methode = m.toUpperCase();
          if (['GET', 'HEAD', 'OPTIONS', '_ALL'].includes(methode)) continue;
          if (permises.has(`${methode} ${chemin}`)) continue;
          routes.push([methode, chemin.replace(/:[a-zA-Z_]+\??/g, '1').replace(/\*/g, 'x')]);
        }
      }
    }
    assert.ok(routes.length > 100, `des routes d'écriture sont trouvées (${routes.length})`);
    const passees = [];
    for (const [methode, chemin] of routes) {
      const r = await app.api(methode, chemin, {});
      if (r.status !== 403 || !r.body || r.body.code !== 'POLITIQUE_RESTREINT') passees.push(`${methode} ${chemin} → ${r.status}`);
    }
    assert.deepEqual(passees, [], 'toute route d’écriture est refusée en mode restreint');
  });

  test('coffre et mode restreint : une seule condition pour les tâches de fond, et jamais de poste bloqué', async () => {
    assert.equal(politique.restreint(), true);
    assert.equal((await app.api('POST', '/api/coffre/verrouiller')).status, 200, 'verrouiller reste permis');
    assert.equal(coffre.verrouille(), true);

    // Déverrouiller par la page de connexion, coffre verrouillé ET politique invalide.
    const r = await fetch(`${app.base}/coffre/deverrouiller`, {
      method: 'POST',
      redirect: 'manual',
      headers: { Authorization: `Bearer ${app.localToken}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ mdp: MDP }).toString(),
    });
    assert.equal(r.status, 303);
    assert.equal(coffre.verrouille(), false);
    assert.equal(server.etatFond().fond, false, 'déverrouiller en mode restreint ne démarre rien');
    assert.equal((await app.api('GET', '/api/mrs')).status, 200, 'la consultation est servie');

    // Politique redevenue valide, coffre verrouillé : rien. Les deux réunies : tout repart.
    assert.equal((await app.api('POST', '/api/coffre/verrouiller')).status, 200);
    relire({ agents: { mode: 'secure' } });
    assert.equal(server.etatFond().fond, false, 'coffre verrouillé : rien ne démarre');
    assert.equal(server.etatFond().menage, true, 'le ménage ne dépend pas du coffre');
    coffre.deverrouiller(MDP);
    assert.deepEqual(server.etatFond(), { fond: true, menage: true });

    relire(null);
    assert.equal(politique.etat().etat, 'absente');
    assert.deepEqual(server.etatFond(), { fond: true, menage: true });
    assert.equal((await app.api('POST', '/api/coffre/desactiver', { mdp: MDP })).status, 200);
  });
  test('l’écran : badge, réglage grisé et bandeau du mode restreint, dans les deux thèmes', { skip: dispo ? false : MSG_NAVIGATEUR }, async () => {
    const nav = await lancerNavigateur();
    try {
      for (const theme of ['dark', 'light']) {
        const page = await nav.newPage({ viewport: { width: 1400, height: 900 } });
        await page.context().addCookies([app.cookieLocal()]);   // sous politique, pas de cookie sans amorce (B1)
        await page.addInitScript((t) => { localStorage.setItem('aidevtools_theme', t); }, theme);
        relire({ agents: { mode: 'secure' } });
        await page.goto(app.base);
        await page.waitForSelector('#politiqueBadge:not([hidden])');
        assert.match(await page.locator('#politiqueBadge').textContent(), /Politique appliquée|Policy applied/);
        assert.equal(await page.locator('#politiqueBanner').isHidden(), true, `pas de bandeau sous une politique valide : ${JSON.stringify((await app.api('GET', '/api/politique')).body.agent_bloque)}`);
        await page.locator('nav button[data-tab="admin"]').click();
        await page.locator('#tab-admin .subnav [data-sub="aisession"]').click();
        await page.waitForSelector('#cfgAgentMode[disabled]');
        const mention = page.locator('#cfgAgentMode').locator('xpath=ancestor::label').locator('.scope-badge[data-scope="politique"]');
        assert.match(await mention.textContent(), /test-1/);
        if (CAPTURES) await page.locator('#cfgAgentMode').locator('xpath=ancestor::div[contains(@class,"form")]').screenshot({ path: path.join(CAPTURES, `reglage-${theme}.png`) });

        relire({ agents: { mode: 'secure' } }, { falsifier: true });
        await page.reload();
        await page.waitForSelector('#politiqueBanner:not([hidden])');
        assert.match(await page.locator('#politiqueBannerText').textContent(), /Mode restreint|Restricted mode/);
        assert.equal(await page.locator('#politiqueBadge').getAttribute('data-etat'), 'restreint');
        if (CAPTURES) await page.screenshot({ path: path.join(CAPTURES, `restreint-${theme}.png`), clip: { x: 0, y: 0, width: 1400, height: 160 } });
        await page.close();
      }
    } finally {
      await nav.close();
      relire(null);
    }
  });
});
