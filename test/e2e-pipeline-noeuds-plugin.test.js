'use strict';
/* LES NŒUDS DE PIPELINE DÉCLARÉS PAR UN PLUGIN (`ctx.pipelines.registerNode` / `finish`), sur un vrai serveur, par un
   plugin TIERS — donc à travers le worker : le catalogue les sert avec leurs libellés, un lancement les joue (champs à
   variables, périmètre, issue tout de suite ou plus tard par `finish`), un jeton ne sert qu'une fois, la démo n'appelle
   pas le plugin, et le plugin désactivé emporte ses nœuds. Le plugin : `test/fixtures/plugins/noeuds-pipeline`. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { startApp, attendreServeur, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR } = require('./helpers/app');

const FIXTURE = path.join(__dirname, 'fixtures', 'plugins', 'noeuds-pipeline');

describe('Pipelines — nœuds déclarés par un plugin', () => {
  let app; let seq = 0;

  before(async () => {
    app = await startApp();
    await app.api('PUT', '/api/config', { pipelines_enabled: '1' });
    await app.configure();
    assert.equal((await app.api('POST', '/api/plugins/install', { path: FIXTURE })).status, 200);
    const on = await app.api('POST', '/api/plugins/noeuds-pipeline/enable');
    assert.equal(on.body.ok, true, JSON.stringify(on.body));
  });
  after(async () => { if (app) await app.stop(); });

  const n = (cle, type, col, params = {}) => ({ cle, type, nom: cle, col, lig: 0, params });
  const fl = (...l) => l.map(([de, issue, vers], i) => ({ id: `f${i + 1}`, de, issue, vers }));
  async function creer(noeuds, fleches) {
    seq += 1;
    const r = await app.api('POST', '/api/pipelines', { name: `Plugin ${seq}`, definition: { format: 1, formulaire: [], noeuds: [n('depart', 'declencheur.manuel', 0), ...noeuds], fleches } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body;
  }
  const lancer = async (p) => { const r = await app.api('POST', `/api/pipelines/${p.uid}/runs`, { entrees: {} }); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.id; };
  const lire = async (id) => (await app.api('GET', `/api/pipeline-runs/${id}`)).body;
  const passage = (run, cle) => app.db.prepare('SELECT * FROM pipeline_run_node WHERE run_id = ? AND node_key = ? ORDER BY id DESC LIMIT 1').get(run, cle);
  const fini = (run, cle) => attendreServeur(async () => { const p = passage(run, cle); return !!(p && p.issue); }, `le nœud ${cle} a rendu son issue`);
  const appels = async () => (await app.api('GET', '/api/plugins/noeuds-pipeline/appels')).body.appels;

  test('le catalogue sert les nœuds du plugin : type préfixé, champs traduits dans les mots du moteur, libellés du plugin', async () => {
    const cat = (await app.api('GET', '/api/pipeline-node-types')).body;
    const annoncer = cat.types.find((t) => t.type === 'noeuds-pipeline.annoncer');
    assert.ok(annoncer, cat.types.map((t) => t.type).join(', '));
    assert.equal(annoncer.famille, 'operation');
    assert.equal(annoncer.plugin, 'noeuds-pipeline');
    assert.deepEqual(annoncer.champs.map((c) => [c.cle, c.type]), [['texte', 'texte_long'], ['ton', 'choix']]);
    assert.deepEqual(annoncer.issues.map((i) => i.cle), ['fait', 'echec']);
    assert.equal(annoncer.ecritDehors, true, 'par défaut, un nœud de plugin écrit dehors');
    assert.equal(annoncer.libelles['pl.noeud.noeuds-pipeline.annoncer.nom'], 'noeuds-pipeline.node.annoncer.name');
    assert.equal(cat.types.find((t) => t.type === 'noeuds-pipeline.attendre').ecritDehors, false);
  });

  test('un lancement joue les deux : issue immédiate avec variables remplies, puis attente terminée par `finish` — une seule fois', async () => {
    const p = await creer(
      [n('a', 'noeuds-pipeline.annoncer', 1, { texte: 'Bonjour de {{pipeline.nom}}', ton: 'vif' }), n('b', 'noeuds-pipeline.attendre', 2)],
      fl(['depart', 'fait', 'a'], ['a', 'fait', 'b']),
    );
    assert.equal(p.draft, false, JSON.stringify(p.validation));
    const run = await lancer(p);
    await fini(run, 'a');
    const a = passage(run, 'a');
    assert.equal(a.issue, 'fait');
    assert.equal(JSON.parse(a.outputs_json).message, `vif : Bonjour de ${p.name}`);
    const premier = (await appels()).find((c) => c.type === 'noeuds-pipeline.annoncer');
    assert.equal(premier.params.texte, `Bonjour de ${p.name}`, 'le plugin reçoit le champ, variables remplies');
    assert.deepEqual([premier.run.id, premier.run.automatic], [run, false]);
    assert.ok(Array.isArray(premier.scope));

    await attendreServeur(async () => { const b = passage(run, 'b'); return !!(b && b.ref_kind === 'plugin'); }, 'le nœud b attend le plugin');
    assert.equal((await lire(run)).etat, 'en_cours', 'le lancement attend la réponse du plugin');
    const token = JSON.parse(passage(run, 'b').state_json).token;
    assert.equal((await app.api('POST', '/api/plugins/noeuds-pipeline/finir', { token: `${token}x`, result: { issue: 'done' } })).body.ok, false, 'un jeton inconnu ne termine rien');
    assert.equal((await app.api('POST', '/api/plugins/noeuds-pipeline/finir', { token, result: { issue: 'done', outputs: { numero: 42 } } })).body.ok, true);
    await fini(run, 'b');
    assert.equal(passage(run, 'b').issue, 'fait');
    assert.equal(JSON.parse(passage(run, 'b').outputs_json).numero, 42);
    assert.equal((await app.api('POST', '/api/plugins/noeuds-pipeline/finir', { token, result: { issue: 'failed' } })).body.ok, false, 'un jeton ne sert qu’une fois');
    await attendreServeur(async () => (await lire(run)).etat === 'termine', 'le lancement se termine');
  });

  test('`failed` sort par échec, avec la raison du plugin ; un échec sans flèche attend quelqu’un', async () => {
    const p = await creer([n('a', 'noeuds-pipeline.annoncer', 1, { texte: 'ÉCHEC voulu' })], fl(['depart', 'fait', 'a']));
    const run = await lancer(p);
    await fini(run, 'a');
    assert.equal(passage(run, 'a').issue, 'echec');
    assert.equal(JSON.parse(passage(run, 'a').outputs_json).raison, 'échec demandé');
    await attendreServeur(async () => (await lire(run)).etat === 'a_toi', 'le lancement attend quelqu’un');
  });

  test('en mode démo, le plugin n’est pas appelé : le nœud se dit fait, simulé', async () => {
    const p = await creer([n('a', 'noeuds-pipeline.annoncer', 1, { texte: 'en démo' })], fl(['depart', 'fait', 'a']));
    const avant = (await appels()).length;
    process.env.MERGERIE_DEMO = '1';
    let run;
    try { run = await lancer(p); await fini(run, 'a'); } finally { delete process.env.MERGERIE_DEMO; }
    assert.equal(passage(run, 'a').issue, 'fait');
    assert.match(JSON.parse(passage(run, 'a').outputs_json).raison, /démo|demo/);
    assert.equal((await appels()).length, avant, 'aucun appel au plugin');
  });

  test('arrêter le lancement : le jeton en attente ne sert plus', async () => {
    const p = await creer([n('b', 'noeuds-pipeline.attendre', 1)], fl(['depart', 'fait', 'b']));
    const run = await lancer(p);
    await attendreServeur(async () => { const b = passage(run, 'b'); return !!(b && b.ref_kind === 'plugin'); }, 'le nœud attend');
    const token = JSON.parse(passage(run, 'b').state_json).token;
    assert.equal((await app.api('POST', `/api/pipeline-runs/${run}/stop`)).status, 200);
    assert.equal((await app.api('POST', '/api/plugins/noeuds-pipeline/finir', { token, result: { issue: 'done' } })).body.ok, false);
  });

  /* L'ÉDITEUR : le nœud du plugin dans la palette, sous le libellé que le plugin a traduit (repris sous le nom du cœur),
     marqué comme venant d'un plugin ; son panneau nomme ses champs par les libellés du plugin. */
  describe('à l’écran', { skip: navigateurDispo().dispo ? false : MSG_NAVIGATEUR }, () => {
    let navigateur; let page; const erreurs = [];
    before(async () => {
      navigateur = await lancerNavigateur();
      page = await navigateur.newPage({ viewport: { width: 1500, height: 950 } });
      page.on('pageerror', (e) => erreurs.push(e.message));
    });
    after(async () => { if (navigateur) await navigateur.close(); });

    test('la palette propose le nœud sous son nom traduit, le panneau nomme ses champs', async () => {
      const p = await creer([n('a', 'noeuds-pipeline.annoncer', 1, { texte: 'x' })], fl(['depart', 'fait', 'a']));
      await page.goto(app.base);
      await page.locator('nav button[data-tab="task"]').click();
      await page.locator('#tab-task .subnav [data-vue="pipelines"]').click();
      await page.waitForFunction(() => PL.charge && !!document.querySelector('#plListe [data-sec="pipelines"]'));
      await page.evaluate(async () => { await plCharger({ force: true }); });
      await page.locator(`#plListe .pl-pl[data-uid="${p.uid}"] [data-action="pl-modifier"]`).click();
      const el = page.locator('#plEditeurCorps .pl-palette-el[data-type="noeuds-pipeline.annoncer"]');
      await el.waitFor();
      assert.equal((await el.locator('.pl-palette-nom').textContent()).replace('⧉', '').trim(), 'Annoncer (test)');
      assert.equal(await el.locator('.pl-palette-nom').getAttribute('title'), 'Proposé par le plugin noeuds-pipeline');
      await page.locator('#plEditeurCorps [data-cle="a"]').first().click();
      await page.waitForFunction(() => /Texte/.test(document.querySelector('#plEditeurCorps').textContent));
      assert.deepEqual(erreurs, []);
    });
  });

  test('le plugin désactivé emporte ses nœuds : le catalogue ne les sert plus, un passage en attente passe à toi', async () => {
    const p = await creer([n('b', 'noeuds-pipeline.attendre', 1)], fl(['depart', 'fait', 'b']));
    const run = await lancer(p);
    await attendreServeur(async () => { const b = passage(run, 'b'); return !!(b && b.ref_kind === 'plugin'); }, 'le nœud attend');
    assert.equal((await app.api('POST', '/api/plugins/noeuds-pipeline/disable')).status, 200);
    const cat = (await app.api('GET', '/api/pipeline-node-types')).body;
    assert.ok(!cat.types.some((t) => t.plugin === 'noeuds-pipeline'));
    await app.api('POST', '/api/pipelines-tick');
    await attendreServeur(async () => !!passage(run, 'b').erreur, 'le passage dit que son type a disparu');
    assert.match(passage(run, 'b').erreur, /noeuds-pipeline\.attendre/);
    const vu = (await app.api('GET', `/api/pipelines/${p.uid}`)).body;
    assert.ok(vu.validation.erreurs.some((e) => e.code === 'type-inconnu'), 'le dessin cite un type inconnu');
    assert.equal((await app.api('POST', `/api/pipelines/${p.uid}/runs`, { entrees: {} })).status, 400, 'et ne se lance plus');
    assert.equal((await app.api('POST', '/api/plugins/noeuds-pipeline/enable')).body.ok, true);
  });
});
