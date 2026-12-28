'use strict';
/* LE CLI D'UN NŒUD D'IA — par l'API (git réel, fausse forge, agent de test) puis à l'écran de l'éditeur.
 *
 * Un nœud d'IA choisit le binaire d'agent qu'il lance, par le NOM d'un profil du poste (Réglages → Session IA →
 * autres binaires). Trois étages, le premier renseigné gagne : le champ du nœud, celui du déclencheur (le défaut du
 * pipeline), le binaire par défaut du poste. Un nom que ce poste n'a pas n'arrête rien : binaire par défaut, et le
 * journal le dit. Ce qui est prouvé ici : la session créée porte le profil (Codage, Codage hors dépôt), le job de
 * Review et celui de Convergence tournent sous lui (leur journal le nomme), et le champ ne s'offre à l'écran que
 * s'il existe un autre binaire. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startApp, makeRemoteRepo, attendreServeur, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR } = require('./helpers/app');
const { ecran, doc, N, F, DEPART } = require('./helpers/pipeline-editeur');

describe('Pipelines — le CLI d’un nœud d’IA', () => {
  let app; let repoId; let seq = 0; let plat; let navigateur; let profils;
  const projet = 'grp/pl-cli';
  const formDepots = [{ cle: 'depots', type: 'perimetre', libelle: 'Dépôts', obligatoire: true }];
  const noeud = (cle, type, col, params = {}) => ({ cle, type, nom: cle, col, lig: 0, params });
  const fl = (...lignes) => lignes.map(([de, issue, vers], i) => ({ id: `f${i + 1}`, de, issue, vers }));

  async function creer(noeuds, fleches, { depart = {}, formulaire = formDepots } = {}) {
    seq += 1;
    const r = await app.api('POST', '/api/pipelines', {
      name: `CLI ${seq}`,
      definition: { format: 1, formulaire, noeuds: [{ cle: 'depart', type: 'declencheur.manuel', nom: 'Départ', col: 0, lig: 0, params: depart }, ...noeuds], fleches },
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body;
  }
  const lire = async (id) => (await app.api('GET', `/api/pipeline-runs/${id}`)).body;
  async function jouer(p, entrees = {}) {
    const r = await app.api('POST', `/api/pipelines/${p.uid}/runs`, { entrees });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    let v;
    await attendreServeur(async () => { v = await lire(r.body.id); return v.etat !== 'en_cours'; }, `le lancement ${r.body.id} s’arrête ou se termine`, 180000);
    return v;
  }
  const journal = (runId, cle) => app.db.prepare('SELECT texte FROM pipeline_run_log WHERE run_id = ? AND node_key = ? ORDER BY id').all(runId, cle).map((l) => l.texte);
  const journalJob = (jobId) => app.db.prepare('SELECT text FROM job_log WHERE job_id = ? ORDER BY id').all(jobId).map((l) => l.text).join('\n');
  const passage = (v, cle) => v.passages.filter((x) => x.cle === cle).pop();
  const horsDepot = (params = {}) => noeud('local', 'codage_local', 1, { prompt: 'Range les notes', dossiers: [plat], push: false, ...params });
  const sessionLocale = (v) => app.db.prepare('SELECT cli_id, cli_name FROM local_task WHERE id = ?').get(passage(v, 'local').ref_id);

  before(async () => {
    app = await startApp();
    await app.api('PUT', '/api/config', { pipelines_enabled: '1' });
    await app.configure({ review_explain: '0' });
    const repo = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'pl-cli-')));
    app.state.mrs[projet] = app.state.mrs[projet] || [];
    repoId = (await app.api('POST', '/api/repos', { url: repo.url, project: projet })).body.id;
    const racine = path.join(app.dataDir, 'cli-plat');
    plat = path.join(racine, 'notes');
    fs.mkdirSync(plat, { recursive: true });
    fs.writeFileSync(path.join(plat, 'LISEZ.md'), 'notes\n');
    assert.equal((await app.api('POST', '/api/local-roots', { path: racine })).status, 200);
  });
  after(async () => {
    if (navigateur) await navigateur.close();
    if (app) await app.stop();
  });

  test('le catalogue : un champ « cli » sur les nœuds qui lancent l’IA et sur les déclencheurs, pas sur ceux qui continuent une session', async () => {
    const types = (await app.api('GET', '/api/pipeline-node-types')).body.types;
    const aCli = (type) => types.find((x) => x.type === type).champs.some((c) => c.cle === 'cli' && c.type === 'cli');
    for (const type of ['codage', 'codage_local', 'agent', 'review', 'convergence', 'declencheur.manuel', 'declencheur.horaire', 'declencheur.evenement', 'declencheur.ticket']) assert.equal(aCli(type), true, type);
    for (const type of ['tests', 'diagnostic', 'verification', 'ci', 'git', 'sortie']) assert.equal(aCli(type), false, type);
    // Sur un Codage, seulement pour une NOUVELLE session : une « suite » garde le binaire de la session.
    const codage = types.find((x) => x.type === 'codage').champs.find((c) => c.cle === 'cli');
    assert.deepEqual(codage.visibleSi, { cle: 'mode', vaut: 'nouvelle' });
  });

  test('sans autre binaire sur le poste : un nom inconnu avertit sans mettre en brouillon, et le nœud part sur le défaut', async () => {
    const p = await creer([horsDepot({ cli: 'Fantôme' })], fl(['depart', 'fait', 'local']), { formulaire: [] });
    assert.equal(p.draft, false, 'un CLI absent n’est pas une erreur');
    const av = p.validation.avertissements.find((a) => a.code === 'cli-absent');
    assert.ok(av && av.cle === 'local' && /Fantôme/.test(av.message), JSON.stringify(p.validation));
    const v = await jouer(p);
    assert.equal(passage(v, 'local').issue, 'sans_depot', JSON.stringify(v.passages));
    assert.deepEqual(sessionLocale(v), { cli_id: null, cli_name: null });
    assert.ok(journal(v.id, 'local').some((l) => /Fantôme/.test(l) && /défaut/.test(l)), journal(v.id, 'local').join(' | '));
  });

  test('le champ du nœud : la session hors dépôt porte le profil choisi, et le journal le nomme', async () => {
    profils = {};
    for (const nom of ['Rapide', 'Relecteur']) {
      const r = await app.api('POST', '/api/agent-clis', { name: nom, bin: `/opt/agents/${nom.toLowerCase()}`, backend: 'claude' });
      assert.equal(r.status, 200, r.text);
      profils[nom] = r.body.id;
    }
    const p = await creer([horsDepot({ cli: 'Rapide' })], fl(['depart', 'fait', 'local']), { formulaire: [] });
    assert.equal(p.validation.avertissements.some((a) => a.code === 'cli-absent'), false);
    const v = await jouer(p);
    assert.deepEqual(sessionLocale(v), { cli_id: profils.Rapide, cli_name: 'Rapide' });
    assert.ok(journal(v.id, 'local').some((l) => /Rapide/.test(l)));
  });

  test('le défaut du pipeline (champ du déclencheur) vaut pour un nœud qui ne choisit rien ; le nœud qui choisit l’emporte', async () => {
    const sans = await jouer(await creer([horsDepot()], fl(['depart', 'fait', 'local']), { depart: { cli: 'Relecteur' }, formulaire: [] }));
    assert.equal(sessionLocale(sans).cli_name, 'Relecteur');
    const avec = await jouer(await creer([horsDepot({ cli: 'Rapide' })], fl(['depart', 'fait', 'local']), { depart: { cli: 'Relecteur' }, formulaire: [] }));
    assert.equal(sessionLocale(avec).cli_name, 'Rapide');
    // Ni l'un ni l'autre : le binaire par défaut du poste, sans une ligne de journal.
    const rien = await jouer(await creer([horsDepot()], fl(['depart', 'fait', 'local']), { formulaire: [] }));
    assert.deepEqual(sessionLocale(rien), { cli_id: null, cli_name: null });
    assert.equal(journal(rien.id, 'local').some((l) => /CLI/.test(l)), false);
  });

  test('Codage → Review → Convergence : la session porte le CLI du Codage, les jobs de Review et de Convergence tournent sous le leur', async () => {
    const p = await creer([
      noeud('codage', 'codage', 1, { mode: 'nouvelle', prompt: 'Ajoute /health', push: true, mr: 'ouverte', cli: 'Rapide' }),
      noeud('review', 'review', 2, { cli: 'Relecteur' }),
      noeud('conv', 'convergence', 3, { seuil: 1, passes_max: 1 }),
    ], fl(['depart', 'fait', 'codage'], ['codage', 'fait', 'review'], ['review', 'fait', 'conv']), { depart: { cli: 'Rapide' } });
    assert.equal(p.draft, false, JSON.stringify(p.validation));
    const v = await jouer(p, { depots: [{ repo_id: repoId, base: 'main', head: 'ai/pl-cli-1' }] });
    assert.deepEqual(v.passages.map((x) => `${x.cle}:${x.issue}`), ['depart:fait', 'codage:fait', 'review:fait', 'conv:fait'], JSON.stringify(v.passages.map((x) => [x.cle, x.issue, x.raison])));
    const task = app.db.prepare('SELECT cli_id, cli_name FROM task WHERE id = ?').get(passage(v, 'codage').ref_id);
    assert.deepEqual(task, { cli_id: profils.Rapide, cli_name: 'Rapide' });
    // La Review : son propre choix. La Convergence : rien de choisi, donc le défaut du pipeline.
    const dernierJob = (...genres) => app.db.prepare(`SELECT id FROM job WHERE kind IN (${genres.map(() => '?').join(',')}) ORDER BY id DESC LIMIT 1`).get(...genres).id;
    const jobReview = dernierJob('review', 'rereview');
    assert.match(journalJob(jobReview), /Relecteur \(\/opt\/agents\/relecteur\)/);
    const jobConv = dernierJob('converge');
    assert.match(journalJob(jobConv), /Rapide \(\/opt\/agents\/rapide\)/);
    assert.ok(journal(v.id, 'review').some((l) => /Relecteur/.test(l)));
  });

  describe('à l’écran', { skip: !navigateurDispo() && MSG_NAVIGATEUR }, () => {
    let page; let e;
    before(async () => {
      navigateur = await lancerNavigateur();
      page = await navigateur.newPage();
      e = ecran(app, page);
      await e.ouvrirOnglet();
    });

    test('le champ « CLI » se choisit sur un nœud et sur le déclencheur, et part dans le document', async () => {
      await e.ouvrir(doc([DEPART(), N('review', 'review', 1, 0, { nom: 'Review' })], [F('f1', 'depart', 'fait', 'review')]));
      await e.selectionner('review');
      const champ = e.panneau.locator('[data-champ="cli"]');
      await champ.waitFor();
      await champ.locator('[data-combo="pl-cli"]').click();
      await page.locator('.combo-opt[data-v="Relecteur"]:visible').click();
      await page.waitForFunction(() => (PL_FEN.editeur.definition().noeuds.find((n) => n.cle === 'review').params || {}).cli === 'Relecteur');
      await e.selectionner('depart');
      const duPipeline = e.panneau.locator('[data-champ="cli"]');
      await duPipeline.waitFor();
      await duPipeline.locator('[data-combo="pl-cli"]').click();
      await page.locator('.combo-opt[data-v="Rapide"]:visible').click();
      await page.waitForFunction(() => (PL_FEN.editeur.definition().noeuds.find((n) => n.cle === 'depart').params || {}).cli === 'Rapide');
    });

    test('un CLI venu d’ailleurs reste affiché et dit qu’il sera remplacé ; sans autre binaire, le champ ne s’offre pas', async () => {
      await e.ouvrir(doc([DEPART(), N('review', 'review', 1, 0, { nom: 'Review', params: { cli: 'Fantôme' } })], [F('f1', 'depart', 'fait', 'review')]));
      await e.selectionner('review');
      await e.panneau.locator('[data-champ="cli"] [data-cli-absent]').waitFor();
      for (const id of Object.values(profils)) assert.equal((await app.api('DELETE', `/api/agent-clis/${id}`)).status, 200);
      await e.ouvrir(doc([DEPART(), N('review', 'review', 1, 0, { nom: 'Review' })], [F('f1', 'depart', 'fait', 'review')]));
      await e.selectionner('review');
      await e.panneau.locator('[data-champ="incrementale"]').waitFor();
      assert.equal(await e.panneau.locator('[data-champ="cli"]').count(), 0);
    });
  });
});
