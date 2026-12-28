'use strict';
/* « CODAGE HORS DÉPÔT » DANS UN PIPELINE — par l'API, git réel, fausse forge.
 *
 * Le nœud fait travailler l'agent dans des DOSSIERS du poste (une session hors dépôt, la même que celle de Dev IA),
 * et rend en aval le périmètre des dossiers RATTACHÉS — poussés, dont le remote est un dépôt suivi : c'est ce qui
 * laisse une Review, un « CI ? », une Vérification se brancher derrière. Chaque issue est prise ici : `fait` (avec
 * un « CI ? » qui lit la branche poussée), `sans_depot` (pas de branche ; remote inconnu), `echec` (l'agent sort en
 * code 1 — le faux agent, pas le dry-run). Et la garde : un dossier hors des répertoires locaux déclarés ne passe pas. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { startApp, makeRemoteRepo, attendreServeur, waitForJobs, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR } = require('./helpers/app');
const { ecran, doc, N, F, DEPART } = require('./helpers/pipeline-editeur');
const { creerFauxAgent } = require('./helpers/faux-agent');

const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

describe('Pipelines — « Codage hors dépôt »', () => {
  let app; let seq = 0; let connu; let inconnu; let plat; let repoId; let navigateur;
  const projet = 'grp/hors-depot';

  const n = (cle, type, col, params = {}) => ({ cle, type, nom: cle, col, lig: 0, params });
  const fl = (...lignes) => lignes.map(([de, issue, vers], i) => ({ id: `f${i + 1}`, de, issue, vers }));
  async function poster(noeuds, fleches) {
    seq += 1;
    return app.api('POST', '/api/pipelines', { name: `Hors dépôt ${seq}`, definition: { format: 1, formulaire: [], noeuds: [n('depart', 'declencheur.manuel', 0), ...noeuds], fleches } });
  }
  async function creer(params, suite = [], fleches = []) {
    const r = await poster([n('local', 'codage_local', 1, { prompt: 'Range les imports', ...params }), ...suite], fl(['depart', 'fait', 'local'], ...fleches));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.draft, false, JSON.stringify(r.body.validation));
    return r.body;
  }
  const lire = async (id) => (await app.api('GET', `/api/pipeline-runs/${id}`)).body;
  async function jouer(p) {
    const r = await app.api('POST', `/api/pipelines/${p.uid}/runs`, { entrees: {} });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    let v;
    await attendreServeur(async () => { v = await lire(r.body.id); return v.etat !== 'en_cours'; }, `le lancement ${r.body.id} s’arrête ou se termine`, 180000);
    return { v, local: v.passages.filter((x) => x.cle === 'local').pop() };
  }
  const session = (passage) => app.db.prepare('SELECT * FROM local_task WHERE id = ?').get(passage.ref_id);

  before(async () => {
    app = await startApp();
    await app.api('PUT', '/api/config', { pipelines_enabled: '1' });
    await app.configure();
    // Trois répertoires locaux : `<racine>/work` est le projet (ce que `makeRemoteRepo` crée), `plat/notes` n'a pas de git.
    const racine = (nom) => { const d = path.join(app.dataDir, `hd-${nom}`); fs.mkdirSync(d, { recursive: true }); return d; };
    connu = makeRemoteRepo(racine('connu'));
    inconnu = makeRemoteRepo(racine('inconnu'));
    git(connu.work, ['checkout', 'main']);
    git(inconnu.work, ['checkout', 'main']);
    plat = path.join(racine('plat'), 'notes');
    fs.mkdirSync(plat, { recursive: true });
    fs.writeFileSync(path.join(plat, 'LISEZ.md'), 'notes\n');
    for (const nom of ['connu', 'inconnu', 'plat']) assert.equal((await app.api('POST', '/api/local-roots', { path: racine(nom) })).status, 200);
    repoId = (await app.api('POST', '/api/repos', { project: projet, url: connu.bare })).body.id;
    app.state.branches[projet] = [{ name: 'main', default: true }];
  });
  after(async () => {
    process.env.COPILOT_DRY_RUN = '1';
    if (navigateur) await navigateur.close();
    if (app) await app.stop();
  });

  test('le catalogue publie le nœud : un champ « dossiers », trois issues, un lien vers la session hors dépôt', async () => {
    const types = (await app.api('GET', '/api/pipeline-node-types')).body.types;
    const d = types.find((x) => x.type === 'codage_local');
    assert.ok(d, 'le type est au catalogue');
    assert.equal(d.champs.find((c) => c.cle === 'dossiers').type, 'dossiers');
    assert.deepEqual(d.issues.map((i) => i.cle), ['fait', 'sans_depot', 'echec']);
  });

  test('fait : branche poussée, MR ouverte, et le périmètre rendu fait tourner un « CI ? » derrière', async () => {
    app.state.refPipelines[projet] = { 'pl/hors-depot-fait': [{ id: 901, status: 'success', web_url: 'https://gitlab.test/p/901', sha: 'abc' }] };
    const p = await creer({ dossiers: [connu.work], branche: 'pl/hors-depot-fait', mr: true }, [n('ci', 'ci', 2)], [['local', 'fait', 'ci']]);
    const { v, local } = await jouer(p);
    assert.equal(local.issue, 'fait', JSON.stringify(local));
    assert.equal(local.ref_kind, 'local_task');
    // Ce qui est VRAI du dépôt : la branche du dossier, et ce que le distant a reçu.
    assert.equal(git(connu.work, ['rev-parse', '--abbrev-ref', 'HEAD']), 'pl/hors-depot-fait');
    assert.equal(git(connu.bare, ['rev-parse', 'refs/heads/pl/hors-depot-fait']), git(connu.work, ['rev-parse', 'HEAD']));
    const mr = (app.state.mrs[projet] || []).find((m) => m.source_branch === 'pl/hors-depot-fait');
    assert.ok(mr, 'la forge a reçu la merge request');
    const [ligne] = local.sorties.perimetre;
    assert.equal(local.sorties.perimetre.length, 1);
    assert.equal(ligne.repo_id, repoId);
    assert.equal(ligne.head, 'pl/hors-depot-fait');
    assert.equal(ligne.base, 'main');
    assert.equal(ligne.head_sha, git(connu.work, ['rev-parse', 'HEAD']));
    assert.equal(ligne.mr_iid, mr.iid);
    assert.match(local.sorties.dossiers, /pl\/hors-depot-fait/);
    // En aval : « CI ? » a lu la branche que le dossier vient de pousser.
    const ci = v.passages.filter((x) => x.cle === 'ci').pop();
    assert.equal(ci.issue, 'vert', JSON.stringify(ci));
    assert.equal(v.etat, 'termine');
    assert.match(session(local).label, /Hors dépôt/);
    git(connu.work, ['checkout', 'main']);
  });

  test('sans_depot : sans branche, l’agent écrit dans le dossier — rien n’est commité, le périmètre est vide', async () => {
    const avant = git(connu.bare, ['for-each-ref', '--format=%(refname)']);
    const p = await creer({ dossiers: [plat] });
    const { v, local } = await jouer(p);
    assert.equal(local.issue, 'sans_depot', JSON.stringify(local));
    assert.deepEqual(local.sorties.perimetre, []);
    assert.equal(v.etat, 'termine', 'sans flèche, la branche du pipeline s’arrête là, normalement');
    assert.equal(session(local).status, 'done');
    assert.equal(git(connu.bare, ['for-each-ref', '--format=%(refname)']), avant);
  });

  test('sans_depot : une branche poussée vers un remote que Mergerie ne suit pas', async () => {
    const p = await creer({ dossiers: [inconnu.work], branche: 'pl/hors-depot-inconnu' });
    const { local } = await jouer(p);
    assert.equal(local.issue, 'sans_depot', JSON.stringify(local));
    assert.deepEqual(local.sorties.perimetre, []);
    assert.ok(git(inconnu.bare, ['rev-parse', 'refs/heads/pl/hors-depot-inconnu']), 'la branche est bien partie');
    assert.ok(local.sorties.dossiers.trim(), 'la sortie « dossiers » dit pourquoi');
    git(inconnu.work, ['checkout', 'main']);
  });

  test('deux dossiers : seul le rattaché entre dans le périmètre', async () => {
    const p = await creer({ dossiers: [connu.work, inconnu.work], branche: 'pl/hors-depot-deux' });
    const { local } = await jouer(p);
    assert.equal(local.issue, 'fait', JSON.stringify(local));
    assert.deepEqual(local.sorties.perimetre.map((l) => [l.repo_id, l.head]), [[repoId, 'pl/hors-depot-deux']]);
    assert.equal(local.sorties.perimetre[0].mr_iid, undefined, 'pas de MR demandée');
    assert.equal(local.sorties.dossiers.split('\n').length, 2);
    git(connu.work, ['checkout', 'main']);
    git(inconnu.work, ['checkout', 'main']);
  });

  test('echec : une branche demandée dans un dossier sans git — la raison le dit', async () => {
    const p = await creer({ dossiers: [plat], branche: 'pl/hors-depot-sans-git' });
    const { v, local } = await jouer(p);
    assert.equal(local.issue, 'echec', JSON.stringify(local));
    assert.match(local.raison, /git/);
    assert.equal(v.etat, 'a_toi');
  });

  test('un dossier hors des répertoires locaux de ce poste : brouillon, et dit lequel', async () => {
    const ailleurs = path.join(app.dataDir, 'pas-declare', 'projet');
    fs.mkdirSync(ailleurs, { recursive: true });
    const r = await poster([n('local', 'codage_local', 1, { prompt: 'x', dossiers: [ailleurs] })], fl(['depart', 'fait', 'local']));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.draft, true);
    const e = r.body.validation.erreurs.find((x) => x.code === 'inconnu-dossier');
    assert.ok(e, JSON.stringify(r.body.validation.erreurs));
    assert.equal(e.cle, 'local');
    assert.ok(e.message.includes(ailleurs));
    // Sans dossier du tout : le champ est obligatoire.
    const vide = await poster([n('local', 'codage_local', 1, { prompt: 'x', dossiers: [] })], fl(['depart', 'fait', 'local']));
    assert.ok(vide.body.validation.erreurs.some((x) => x.code === 'champ-obligatoire'), JSON.stringify(vide.body.validation.erreurs));
  });

  /* À L'ÉCRAN : le champ « Dossiers » cherche dans les projets des répertoires locaux, écrit des CHEMINS dans le
     document, prévient qu'un dossier ne vit que sur ce poste — et le lancement ouvre la session HORS DÉPÔT. */
  test('à l’écran : choisir un dossier par la recherche, l’enregistrer, et le lancement pointe la session hors dépôt', { skip: navigateurDispo().dispo ? false : MSG_NAVIGATEUR }, async () => {
    navigateur = await lancerNavigateur();
    const page = await navigateur.newPage({ viewport: { width: 1500, height: 950 } });
    const erreurs = [];
    page.on('pageerror', (x) => erreurs.push(x.message));
    const e = ecran(app, page);
    await e.ouvrirOnglet();
    const uid = await e.ouvrir(doc([DEPART(), N('local', 'codage_local', 1, 0, { nom: 'Local', params: { prompt: 'Range' } })], [F('f1', 'depart', 'fait', 'local')]));
    await e.selectionner('local');
    const champ = e.panneau.locator('[data-champ="dossiers"]');
    assert.ok((await champ.locator('.pl-champ-note').textContent()).trim(), 'la note : un dossier n’existe que sur ce poste');
    await champ.locator('[data-ajouter-dossier]').click();
    await champ.locator('[data-combo="pl-dossier"]').fill('notes');
    // La liste se charge (les projets des répertoires locaux sont lus du disque) : on attend l'option cherchée, pas la première venue.
    const voulue = champ.locator(`.combo-opt[data-v="${plat}"]`);
    await voulue.waitFor();
    assert.deepEqual(await champ.locator('.combo-opt[data-v]:visible').evaluateAll((els) => els.map((x) => x.dataset.v)), [plat], 'la recherche ne garde que le dossier cherché');
    await voulue.dispatchEvent('mousedown');
    await page.waitForFunction((voulu) => JSON.stringify(PL_FEN.editeur.definition().noeuds.find((x) => x.cle === 'local').params.dossiers) === JSON.stringify([voulu]), plat);
    await e.enregistrer();
    const lu = (await app.api('GET', `/api/pipelines/${uid}`)).body;
    assert.deepEqual(lu.definition.noeuds.find((x) => x.cle === 'local').params.dossiers, [plat]);
    assert.equal(lu.draft, false, JSON.stringify(lu.validation));
    // Le lancement : le passage mène à la session hors dépôt (genre `session_locale`), pas à une session sur dépôt.
    const { local } = await jouer(lu);
    assert.deepEqual(local.lien, { genre: 'session_locale', id: local.ref_id });
    assert.deepEqual(erreurs, []);
    await page.close();
  });

  /* IL PART SEUL : l'agent écrit dans un dossier de l'utilisateur — même sans branche, c'est une écriture à consentir. Et
     la MR qu'il ouvre ne relance pas son propre pipeline (une session hors dépôt ne porte pas de `pipeline_run_id`). */
  test('déclenché par `mr.created` : refusé sans « Écritures autorisées », et la MR qu’il ouvre ne le relance pas', async () => {
    const dessin = (depart, params) => ({ format: 1, formulaire: [], noeuds: [n('depart', 'declencheur.evenement', 0, depart), n('local', 'codage_local', 1, { prompt: 'Range', ...params })], fleches: fl(['depart', 'fait', 'local']) });
    const sans = await app.api('POST', '/api/pipelines', { name: 'Hors dépôt auto sans', definition: dessin({ evenement: 'mr.created' }, { dossiers: [plat] }) });
    assert.equal(sans.status, 200, JSON.stringify(sans.body));
    const refus = await app.api('PUT', `/api/pipelines/${sans.body.uid}`, { enabled: true });
    assert.equal(refus.status, 400, 'sans branche non plus : il écrit sur le poste');
    assert.equal(refus.body.code, 'ECRITURES', JSON.stringify(refus.body));

    const avec = await app.api('POST', '/api/pipelines', { name: 'Hors dépôt auto avec', definition: dessin({ evenement: 'mr.created', ecritures_autorisees: true, max_par_jour: 50, simultanes: 5 }, { dossiers: [connu.work], branche: 'pl/hors-depot-boucle', mr: true }) });
    assert.equal((await app.api('PUT', `/api/pipelines/${avec.body.uid}`, { enabled: true })).status, 200);
    const lancements = () => app.db.prepare('SELECT id FROM pipeline_run WHERE pipeline_uid = ? ORDER BY id').all(avec.body.uid);
    // Une MR étrangère le fait partir une fois…
    const etrangere = Number(app.db.prepare("INSERT INTO mr (repo_id, iid, title, source_branch, target_branch, status, is_fork, updated_at) VALUES (?, 9001, 'autre', 'feature/autre', 'main', 'to_review', 0, ?)").run(repoId, new Date().toISOString()).lastInsertRowid);
    // eslint-disable-next-line global-require
    await require('../src/core/events').emit('mr.created', { mr_id: etrangere, iid: 9001, project: projet, title: 'autre' });
    let v;
    await attendreServeur(async () => { const l = lancements(); if (l.length < 1) return false; v = await lire(l[0].id); return v.etat !== 'en_cours'; }, 'le lancement déclenché se termine', 180000);
    const local = v.passages.filter((x) => x.cle === 'local').pop();
    assert.equal(local.issue, 'fait', JSON.stringify(local));
    assert.ok(local.sorties.perimetre[0].mr_iid, 'il a ouvert sa MR — donc émis `mr.created`');
    // …et sa propre MR ne le relance pas : toujours un seul lancement, une fois la file vide.
    await waitForJobs(app.api);
    assert.equal(lancements().length, 1, 'un seul lancement : la MR du nœud est reconnue comme la sienne');
    await app.api('PUT', `/api/pipelines/${avec.body.uid}`, { enabled: false });
    git(connu.work, ['checkout', 'main']);
  });

  test('echec : l’agent sort en code 1 — issue « échec », raison dite, « à toi » sans flèche', async () => {
    const faux = creerFauxAgent(path.join(app.dataDir, 'faux-agent'));
    process.env.COPILOT_DRY_RUN = '0';
    await app.api('PUT', '/api/config', { agent_bin: faux.bin });
    faux.jouer('*=code-1');
    try {
      const p = await creer({ dossiers: [plat] });
      const { v, local } = await jouer(p);
      assert.equal(local.issue, 'echec', JSON.stringify(local));
      assert.ok(local.raison, 'la raison de l’échec est dite');
      assert.equal(v.etat, 'a_toi');
      assert.ok(faux.appels().length >= 1, 'le faux agent a bien été lancé');
    } finally {
      process.env.COPILOT_DRY_RUN = '1';
    }
  });
});
