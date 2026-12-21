'use strict';
/* LES PLUGINS SOUS LA POLITIQUE DE L'ORGANISATION, À CHAUD (secu_action_plan.md, P3.1).
 *
 * Un serveur, un plugin tiers (`test/fixtures/plugins/noeuds-pipeline`, donc dans un worker) actif, des pipelines qui
 * utilisent ses nœuds ; puis une politique posée, falsifiée, ouverte aux plugins et retirée en cours de route, relue
 * par `politique.relire()`. Ce qu'on prouve :
 *   - politique présente sans `plugins.actifs: true` : plugins arrêtés, listes vides marquées, toute écriture et
 *     toute route de plugin refusées (403), rien d'effacé en base ;
 *   - un pipeline à nœud de plugin est SUSPENDU : ni lancé, ni armé, ni enregistré avec ce nœud — mais retirer le
 *     nœud, dupliquer et supprimer restent permis ; un lancement en cours n'est pas touché par le moteur ;
 *   - mode restreint : coupés même si la politique (illisible) les autorisait ;
 *   - `plugins.actifs: true`, puis retrait : ils reviennent, et le lancement en cours finit. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { preparerPolitique } = require('./helpers/politique');
const { startApp, attendreServeur, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR } = require('./helpers/app');

const { dispo } = navigateurDispo();

const FIXTURE = path.join(__dirname, 'fixtures', 'plugins', 'noeuds-pipeline');
const NOM = 'noeuds-pipeline';

describe('Politique — plugins coupés à chaud', () => {
  let pol; let app; let politique; let plugins; let moteur;
  const refus = [];
  const n = (cle, type, col, params = {}) => ({ cle, type, nom: cle, col, lig: 0, params });
  const fl = (...l) => l.map(([de, issue, vers], i) => ({ id: `f${i + 1}`, de, issue, vers }));
  const defn = (noeuds, fleches) => ({ format: 1, formulaire: [], noeuds: [n('depart', 'declencheur.manuel', 0), ...noeuds], fleches });
  const AVEC = () => defn([n('b', `${NOM}.attendre`, 1)], fl(['depart', 'fait', 'b']));
  const SANS = () => defn([], []);
  const passage = (run, cle) => app.db.prepare('SELECT * FROM pipeline_run_node WHERE run_id = ? AND node_key = ? ORDER BY id DESC LIMIT 1').get(run, cle);
  const actif = () => { const f = plugins.fiche(NOM); return !!(f && f.actif); };
  const relire = (contenu, opts) => { if (contenu === null) pol.retirer(); else pol.poser(contenu, opts); return politique.relire(); };
  let enCours; let suspendu;

  before(async () => {
    pol = preparerPolitique();
    delete process.env.MERGERIE_SECURITY_POLICY;
    app = await startApp();
    /* eslint-disable global-require */
    politique = require('../src/core/politique');
    plugins = require('../src/plugins');
    moteur = require('../src/jobs/pipeline').moteur;
    require('../src/core/events').on('politique.refus', (p) => { refus.push(p); });
    /* eslint-enable global-require */
    await app.api('PUT', '/api/config', { pipelines_enabled: '1' });
    await app.configure();
    assert.equal((await app.api('POST', '/api/plugins/install', { path: FIXTURE })).status, 200);
    assert.equal((await app.api('POST', `/api/plugins/${NOM}/enable`)).body.ok, true);
    await app.api('PUT', `/api/plugins/${NOM}/settings`, {});
  });
  after(async () => {
    pol.retirer();
    politique.relire();
    await app.stop();
  });

  test('sans politique : le plugin tourne, ses nœuds sont au catalogue, un pipeline qui les utilise se lance', async () => {
    assert.equal(politique.pluginsCoupes(), false);
    const cat = (await app.api('GET', '/api/pipeline-node-types')).body.types.map((t) => t.type);
    assert.ok(cat.includes(`${NOM}.attendre`));
    const p = (await app.api('POST', '/api/pipelines', { name: 'Avec plugin', definition: AVEC() })).body;
    assert.equal(p.draft, false, JSON.stringify(p.validation));
    assert.equal(p.suspendu, false);
    suspendu = p;
    const r = await app.api('POST', `/api/pipelines/${p.uid}/runs`, { entrees: {} });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    enCours = r.body.id;
    await attendreServeur(async () => { const b = passage(enCours, 'b'); return !!(b && b.ref_kind === 'plugin'); }, 'le nœud attend le plugin');
  });

  test('politique posée sans `plugins.actifs` : arrêtés, listes vides marquées, tout le reste en 403, rien d’effacé', async () => {
    const etatAvant = app.db.prepare('SELECT * FROM plugin_state WHERE name = ?').get(NOM);
    assert.ok(etatAvant);
    relire({});
    assert.equal(politique.pluginsCoupes(), true);
    await attendreServeur(async () => !actif(), 'le plugin s’arrête');

    assert.deepEqual((await app.api('GET', '/api/plugins')).body, { plugins: [], desactive_par_politique: true });
    assert.deepEqual((await app.api('GET', '/api/plugins/ui')).body, { plugins: {}, desactive_par_politique: true });
    const ecritures = [
      ['POST', '/api/plugins/rescan'], ['POST', '/api/plugins/install', { path: FIXTURE }],
      ['POST', `/api/plugins/${NOM}/enable`], ['POST', `/api/plugins/${NOM}/disable`], ['POST', `/api/plugins/${NOM}/update`],
      ['POST', `/api/plugins/${NOM}/uninstall`], ['POST', `/api/plugins/${NOM}/secret`, { key: 'x' }],
      ['PUT', `/api/plugins/${NOM}/settings`, {}], ['GET', `/api/plugins/${NOM}/settings`],
      ['GET', `/api/plugins/${NOM}/appels`], ['POST', `/api/plugins/${NOM}/finir`, { token: 'x' }],
      ['GET', `/plugins/${NOM}/bundle.js`], ['GET', `/plugins/${NOM}/ui/x.css`],
    ];
    refus.length = 0;
    for (const [m, u, b] of ecritures) {
      const r = await app.api(m, u, b);
      assert.equal(r.status, 403, `${m} ${u} → ${r.status} ${JSON.stringify(r.body)}`);
      if (u.startsWith('/api/')) assert.equal(r.body.code, 'POLITIQUE_PLUGINS');
    }
    assert.equal(refus.length, ecritures.length, 'chaque refus est journalisé');
    // Rien d'effacé : l'état « activé », toujours là pour le retour.
    assert.deepEqual(app.db.prepare('SELECT * FROM plugin_state WHERE name = ?').get(NOM), etatAvant);
    assert.equal(actif(), false, 'ni le scan ni un enable n’a relancé le plugin');
    // R8 : aucun worker vivant ; un démarrage (le même chemin qu'un redémarrage de Mergerie) n'en crée pas.
    assert.equal(plugins.fiche(NOM).hote, null, 'aucun worker');
    await plugins.demarrer({ log: () => {} });
    assert.equal(actif(), false, 'un démarrage sous politique ne relance rien');
    assert.equal(plugins.fiche(NOM).hote, null, 'toujours aucun worker');
    // Un appel direct au module (hors HTTP) est refusé aussi.
    await assert.rejects(plugins.activer(NOM), /politique|policy/i);
    assert.equal(actif(), false);
  });

  test('pipeline à nœud de plugin suspendu : ni lancé, ni armé, ni enregistré avec ce nœud ; le lancement en cours n’est pas touché', async () => {
    const cat = (await app.api('GET', '/api/pipeline-node-types')).body.types.map((t) => t.type);
    assert.ok(!cat.some((t) => t.startsWith(`${NOM}.`)), 'plus de nœuds de plugin au catalogue');
    const vue = (await app.api('GET', '/api/pipelines')).body.pipelines.find((x) => x.uid === suspendu.uid);
    assert.equal(vue.suspendu, true);

    const lancer = await app.api('POST', `/api/pipelines/${suspendu.uid}/runs`, { entrees: {} });
    assert.equal(lancer.status, 403, JSON.stringify(lancer.body));
    assert.equal(lancer.body.code, 'POLITIQUE_PLUGINS');
    const lu = (await app.api('GET', `/api/pipelines/${suspendu.uid}`)).body;
    const garder = await app.api('PUT', `/api/pipelines/${suspendu.uid}`, { name: 'Renommé', definition: lu.definition, version: lu.version });
    assert.equal(garder.status, 403, 'enregistrer en gardant le nœud le passerait en brouillon');
    const avant = (await app.api('GET', `/api/pipelines/${suspendu.uid}`)).body;
    assert.deepEqual([avant.draft, avant.name, avant.version], [false, 'Avec plugin', lu.version], 'rien n’a changé en base');

    // Le lancement en cours : le moteur passe sans rien écrire (sinon `type-absent`, et il ne reviendrait pas).
    await moteur.avancer(enCours);
    const b = passage(enCours, 'b');
    assert.equal(b.erreur, null, `passage intact : ${b.erreur}`);
    assert.equal(b.issue, null);

    // Ce qui reste permis : dupliquer, et enregistrer sans le nœud (sur une copie).
    const copie = await app.api('POST', `/api/pipelines/${suspendu.uid}/duplicate`);
    assert.equal(copie.status, 200, JSON.stringify(copie.body));
    assert.equal(copie.body.suspendu, true);
    const sans = await app.api('PUT', `/api/pipelines/${copie.body.uid}`, { definition: SANS(), version: copie.body.version });
    assert.equal(sans.status, 200, JSON.stringify(sans.body));
    assert.equal(sans.body.suspendu, false);
    assert.equal((await app.api('DELETE', `/api/pipelines/${copie.body.uid}`)).status, 200, 'supprimer reste permis');
  });

  test('l’écran Réglages → Plugins dit « Désactivé par votre organisation » et retire installer/rescanner, dans les deux thèmes', { skip: dispo ? false : MSG_NAVIGATEUR }, async () => {
    const nav = await lancerNavigateur();
    try {
      for (const theme of ['dark', 'light']) {
        const page = await nav.newPage({ viewport: { width: 1400, height: 900 } });
        await page.context().addCookies([app.cookieLocal()]);   // sous politique, pas de cookie sans amorce (B1)
        await page.addInitScript((t) => { localStorage.setItem('aidevtools_theme', t); }, theme);
        await page.goto(app.base);
        await page.locator('nav button[data-tab="admin"]').click();
        await page.locator('#tab-admin .subnav [data-sub="plugins"]').click();
        await page.waitForFunction(() => /Désactivé par votre organisation|Disabled by your organization/.test((document.querySelector('#pluginList') || {}).textContent || ''));
        assert.equal(await page.locator('#pluginInstall').isHidden(), true);
        assert.equal(await page.locator('#pluginActions').isHidden(), true);
        assert.equal(await page.locator('#pluginList .plugin-card, #pluginList [data-plugin-enable]').count(), 0);
        await page.close();
      }
    } finally { await nav.close(); }
  });

  test('mode restreint : coupés, même si le document illisible les autorisait', async () => {
    relire({ plugins: { actifs: true } }, { falsifier: true });
    assert.equal(politique.restreint(), true);
    assert.equal(politique.pluginsCoupes(), true);
    assert.equal((await app.api('GET', '/api/plugins')).body.desactive_par_politique, true);
    assert.equal(actif(), false);
  });

  test('`plugins.actifs: true`, puis retrait : ils reviennent, et le lancement suspendu finit', async () => {
    relire({ plugins: { actifs: true } });
    assert.equal(politique.pluginsCoupes(), false);
    await attendreServeur(async () => actif(), 'le plugin repart (le fond redémarre en sortant du mode restreint)');
    const liste = (await app.api('GET', '/api/plugins')).body;
    assert.equal(liste.desactive_par_politique, undefined);
    assert.equal(liste.plugins.find((p) => p.name === NOM).active, true);

    relire({});
    await attendreServeur(async () => !actif(), 'coupé de nouveau');
    relire(null);
    await attendreServeur(async () => actif(), 'politique retirée : il revient d’après plugin_state');
    assert.equal((await app.api('GET', '/api/pipelines')).body.pipelines.find((x) => x.uid === suspendu.uid).suspendu, false);

    // Le jeton du nœud en attente a survécu : le plugin le termine, le lancement finit.
    const token = JSON.parse(passage(enCours, 'b').state_json).token;
    assert.equal((await app.api('POST', `/api/plugins/${NOM}/finir`, { token, result: { issue: 'done' } })).body.ok, true);
    await attendreServeur(async () => (await app.api('GET', `/api/pipeline-runs/${enCours}`)).body.etat === 'termine', 'le lancement se termine');
  });
  test('une politique posée PENDANT une activation : le plugin n’est pas laissé actif', async () => {
    relire(null);
    await attendreServeur(async () => actif(), 'actif sans politique');
    await plugins.desactiver(NOM, { persister: false });
    const enCoursActivation = plugins.activer(NOM, { persister: false });   // passe la garde, puis attend son worker
    relire({});
    await plugins.arreter();
    const f = await enCoursActivation;
    assert.equal(f.actif, false, 'activation défaite après coup');
    assert.equal(actif(), false);
    relire(null);
    await attendreServeur(async () => actif(), 'revient au retrait de la politique');
  });

  /* RETOURS RSSI, R5 : une clé du schéma qui ne fait rien n'existe pas. `mises_a_jour.autorisees: false` refuse le seul
     code que Mergerie va chercher en ligne (plugin installé depuis git, plugin mis à jour) ; `pipelines.actifs: false`
     coupe les pipelines pour de bon, l'API comprise — pas seulement leurs déclencheurs. Sans politique : rien ne change. */
  test('R5 : `mises_a_jour.autorisees: false` refuse l’installation depuis git et la mise à jour d’un plugin, pas le dossier local', async () => {
    const MAJ = [['POST', '/api/plugins/install', { url: 'file:///nulle-part/plugin.git' }], ['POST', `/api/plugins/${NOM}/update`]];
    const codes = async () => { const out = []; for (const [m, u, b] of MAJ) out.push((await app.api(m, u, b)).body.code || null); return out; };
    relire(null);
    assert.ok((await codes()).every((c) => c !== 'POLITIQUE_MISES_A_JOUR'), 'sans politique : rien ne change');
    relire({ plugins: { actifs: true } });
    assert.ok((await codes()).every((c) => c !== 'POLITIQUE_MISES_A_JOUR'), 'politique muette sur les mises à jour : rien ne change');
    relire({ plugins: { actifs: true }, mises_a_jour: { autorisees: false } });
    refus.length = 0;
    for (const [m, u, b] of MAJ) {
      const r = await app.api(m, u, b);
      assert.equal(r.status, 403, `${m} ${u}`);
      assert.equal(r.body.code, 'POLITIQUE_MISES_A_JOUR');
    }
    assert.deepEqual(refus.map((x) => x.quoi), ['mises-a-jour', 'mises-a-jour']);
    const local = await app.api('POST', '/api/plugins/install', { path: FIXTURE });
    assert.notEqual(local.body.code, 'POLITIQUE_MISES_A_JOUR', 'installer depuis un dossier du poste reste permis');
    relire(null);
    await attendreServeur(async () => actif(), 'actif au retrait');
  });

  test('R5 : `pipelines.actifs: false` — rien ne se crée, ne se lance ni n’avance, même par l’API ; arrêter reste permis', async () => {
    relire(null);
    const p = (await app.api('POST', '/api/pipelines', { name: 'Gelé', definition: AVEC() })).body;
    const run = (await app.api('POST', `/api/pipelines/${p.uid}/runs`, { entrees: {} })).body.id;
    await attendreServeur(async () => { const b = passage(run, 'b'); return !!(b && b.ref_kind === 'plugin'); }, 'le nœud attend le plugin');
    const token = JSON.parse(passage(run, 'b').state_json).token;

    relire({ plugins: { actifs: true }, pipelines: { actifs: false } });
    assert.equal(politique.pipelinesCoupes(), true);
    assert.equal((await app.api('GET', '/api/pipelines')).status, 200, 'la lecture reste servie');
    refus.length = 0;
    const ecritures = [
      ['POST', '/api/pipelines', { name: 'x', definition: SANS() }], ['POST', '/api/pipelines/import', {}],
      ['PUT', `/api/pipelines/${p.uid}`, {}], ['POST', `/api/pipelines/${p.uid}/runs`, { entrees: {} }],
      ['POST', `/api/pipelines/${p.uid}/duplicate`], ['POST', `/api/pipeline-runs/${run}/advance`],
      ['POST', `/api/pipeline-runs/${run}/rerun`], ['POST', '/api/pipelines-tick'],
    ];
    for (const [m, u, b] of ecritures) {
      const r = await app.api(m, u, b);
      assert.equal(r.status, 403, `${m} ${u} → ${r.status}`);
      assert.equal(r.body.code, 'POLITIQUE_PIPELINES');
    }
    assert.equal(refus.filter((x) => x.quoi === 'pipelines').length, ecritures.length, 'chaque refus est journalisé');
    // Le lancement en cours est GELÉ : le plugin finit son nœud, le moteur n'avance pas.
    assert.equal((await app.api('POST', `/api/plugins/${NOM}/finir`, { token, result: { issue: 'done' } })).body.ok, true);
    await moteur.avancer(run);
    assert.notEqual((await app.api('GET', `/api/pipeline-runs/${run}`)).body.etat, 'termine', 'gelé tant que la politique coupe');

    // R9 : rien ne repart au redémarrage (même chemin que le démarrage du serveur), aucun déclencheur ne lance,
    // et le réglage local ne rallume rien.
    await moteur.demarrage();
    assert.notEqual((await app.api('GET', `/api/pipeline-runs/${run}`)).body.etat, 'termine', 'pas au redémarrage');
    const runsAvant = app.db.prepare('SELECT COUNT(*) n FROM pipeline_run').get().n;
    await require('../src/jobs/pipeline').tick();   // eslint-disable-line global-require
    assert.equal(app.db.prepare('SELECT COUNT(*) n FROM pipeline_run').get().n, runsAvant, 'aucun déclencheur ne lance');
    const activ = await app.api('PUT', '/api/config', { pipelines_enabled: '1' });
    assert.notEqual((await app.api('GET', '/api/config')).body.pipelines_enabled, '1', `activation locale sans effet (${activ.status})`);
    assert.equal(require('../src/jobs/pipeline/actif').actif(), false);   // eslint-disable-line global-require

    // Rendus : le lancement reprend et finit.
    relire({ plugins: { actifs: true } });
    await attendreServeur(async () => (await app.api('GET', `/api/pipeline-runs/${run}`)).body.etat === 'termine', 'le lancement reprend et finit');

    // Coupés de nouveau : arrêter reste permis (ne fait que retirer).
    const run2 = (await app.api('POST', `/api/pipelines/${p.uid}/runs`, { entrees: {} })).body.id;
    await attendreServeur(async () => !!passage(run2, 'b'), 'second lancement parti');
    relire({ plugins: { actifs: true }, pipelines: { actifs: false } });
    const stop = await app.api('POST', `/api/pipeline-runs/${run2}/stop`);
    assert.notEqual(stop.body.code, 'POLITIQUE_PIPELINES');
    relire(null);
  });
});
