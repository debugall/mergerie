'use strict';
/* « CI ? » ET LE MODÈLE « CI ROUGE » — par l'API, contre la fausse forge.
 *
 * Le nœud lit le DERNIER pipeline de la branche de chaque dépôt (chacun la sienne) : rouge, en cours, rien, vert —
 * la pire issue l'emporte, et rien n'est écrit. Le modèle part seul chaque matin : rouge → un todo, UN SEUL par dépôt
 * et par branche quel que soit le nombre de matins ; vert → le lancement se termine, sans rien créer. Il ne lit que
 * la forge : il s'arme sans « Écritures autorisées ». */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startApp, makeRemoteRepo, attendreServeur } = require('./helpers/app');

describe('Pipelines — « CI ? » et le modèle « CI rouge »', () => {
  let app; let seq = 0; let moteur;
  const d = {};   // les dépôts : { id, projet, branche }

  async function depot(nom, branche, statut) {
    const repo = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, `ci-${nom}-`)));
    const projet = `grp/ci-${nom}`;
    const r = await app.api('POST', '/api/repos', { url: repo.url, project: projet });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    d[nom] = { id: r.body.id, projet, branche };
    ci(nom, statut);
  }
  /* Le dernier pipeline de la branche du dépôt, tel que la forge le rend ; `null` : aucun. */
  function ci(nom, statut, branche = d[nom].branche) {
    const x = d[nom];
    app.state.refPipelines[x.projet] = { ...(app.state.refPipelines[x.projet] || {}), [branche]: statut ? [{ id: 500 + x.id, status: statut, web_url: `https://gitlab.test/${x.projet}/-/pipelines/${500 + x.id}`, sha: 'abc' }] : [] };
  }
  const ligne = (...noms) => ({ depots: noms.map((nom) => ({ repo_id: d[nom].id, head: d[nom].branche })) });
  const n = (cle, type, col, params = {}) => ({ cle, type, nom: cle, col, lig: 0, params });
  async function creer(params = {}) {
    seq += 1;
    const definition = { format: 1, formulaire: [{ cle: 'depots', type: 'perimetre', libelle: 'Dépôts', obligatoire: true }], noeuds: [n('depart', 'declencheur.manuel', 0), n('ci', 'ci', 1, params)], fleches: [{ id: 'f1', de: 'depart', issue: 'fait', vers: 'ci' }] };
    const r = await app.api('POST', '/api/pipelines', { name: `CI ${seq}`, definition });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.draft, false, JSON.stringify(r.body.validation));
    return r.body;
  }
  const lire = async (id) => (await app.api('GET', `/api/pipeline-runs/${id}`)).body;
  async function repos(id) {
    let v;
    await attendreServeur(async () => { v = await lire(id); return v.etat !== 'en_cours'; }, `le lancement ${id} s’arrête ou se termine`, 120000);
    return v;
  }
  async function jouer(p, entrees) {
    const r = await app.api('POST', `/api/pipelines/${p.uid}/runs`, { entrees });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const v = await repos(r.body.id);
    return { v, ci: v.passages.filter((x) => x.cle === 'ci').pop() };
  }
  async function enfants(run, combien) {
    let lignes = [];
    await attendreServeur(async () => {
      lignes = app.db.prepare('SELECT id, item_json FROM pipeline_run WHERE parent_run_id = ? ORDER BY id').all(run);
      if (lignes.length !== combien) return false;
      for (const l of lignes) if ((await lire(l.id)).etat === 'en_cours') return false;
      return true;
    }, `les ${combien} sous-lancements se terminent`, 180000);
    const out = {};
    for (const l of lignes) out[JSON.parse(l.item_json).nom] = await lire(l.id);
    return out;
  }
  const corps = (v) => v.passages.filter((x) => !['depart', 'chaque'].includes(x.cle)).map((x) => `${x.cle}:${x.issue}`);
  const todosCi = () => app.db.prepare("SELECT id, title, note, status FROM todo WHERE title LIKE 'CI rouge : %' AND archived_at IS NULL ORDER BY id").all();

  before(async () => {
    app = await startApp();
    await app.api('PUT', '/api/config', { pipelines_enabled: '1' });
    await app.configure();
    // eslint-disable-next-line global-require
    moteur = require('../src/jobs/pipeline');
    await depot('vert', 'main', 'success');
    await depot('rouge', 'release/2', 'failed');
    await depot('tourne', 'develop', 'running');
    await depot('muet', 'main', null);
  });
  after(async () => {
    if (moteur) moteur.stock.horloge.maintenant = () => new Date();
    if (app) await app.stop();
  });

  test('le nœud seul : vert, en cours, rien, rouge — la pire issue l’emporte, le périmètre sort réduit', async () => {
    const p = await creer();
    let r = await jouer(p, ligne('vert'));
    assert.equal(r.v.etat, 'termine');
    assert.equal(r.ci.issue, 'vert');
    assert.equal(r.ci.sorties.etat, '- grp/ci-vert : la CI est verte sur main. https://gitlab.test/grp/ci-vert/-/pipelines/' + (500 + d.vert.id));
    assert.equal(r.ci.sorties.rouges, 0);
    // Aucun pipeline sur la branche : pas de verdict, et ce n'est pas un vert.
    r = await jouer(p, ligne('vert', 'muet'));
    assert.equal(r.ci.issue, 'rien');
    assert.deepEqual(r.ci.sorties.perimetre.map((x) => x.repo_id), [d.muet.id]);
    // Un pipeline annulé : pas de verdict non plus.
    ci('muet', 'canceled');
    assert.equal((await jouer(p, ligne('muet'))).ci.issue, 'rien');
    ci('muet', null);
    // Elle tourne : ni rouge ni verte.
    r = await jouer(p, ligne('vert', 'muet', 'tourne'));
    assert.equal(r.ci.issue, 'en_cours');
    assert.equal(r.ci.sorties.branches, 'grp/ci-tourne (develop)');
    // Un rouge l'emporte sur tout : chaque dépôt est lu sur SA branche, le périmètre sort réduit au rouge.
    r = await jouer(p, ligne('vert', 'muet', 'tourne', 'rouge'));
    assert.equal(r.v.etat, 'termine', 'sans flèche, « rouge » termine le lancement');
    assert.equal(r.ci.issue, 'rouge');
    assert.deepEqual(r.ci.sorties.perimetre.map((x) => [x.repo_id, x.head]), [[d.rouge.id, 'release/2']]);
    assert.equal(r.ci.sorties.branches, 'grp/ci-rouge (release/2)');
    assert.equal(r.ci.sorties.rouges, 1);
    const lignes = r.ci.sorties.etat.split('\n');
    assert.match(lignes[0], /^- grp\/ci-rouge : la CI est rouge sur release\/2\. https:\/\/gitlab\.test\/grp\/ci-rouge\/-\/pipelines\/\d+$/, 'le pire d’abord, avec le lien');
    assert.equal(lignes.length, 3, 'les dépôts verts ne sont pas listés quand un autre ne l’est pas');
  });

  test('le champ « Branche » s’impose à tous ; sans aucune branche → `échec`, sur « À toi »', async () => {
    // La CI de `main` du dépôt rouge est verte : c'est elle que le champ fait lire, pas `release/2`.
    ci('rouge', 'success', 'main');
    const impose = await creer({ branche: 'main' });
    const r = await jouer(impose, ligne('vert', 'rouge'));
    assert.equal(r.ci.issue, 'vert');
    assert.deepEqual(r.ci.sorties.perimetre.map((x) => x.head), ['main', 'main']);
    const p = await creer();
    const sans = await jouer(p, { depots: [{ repo_id: d.vert.id }] });
    assert.equal(sans.v.etat, 'a_toi');
    assert.equal(sans.ci.issue, 'echec');
    assert.match(sans.ci.raison, /grp\/ci-vert : il faut une branche/);
  });

  const jour = (j) => new Date(2026, 10, 30 + j, 9, 1, 0, 0);   // lundi 30 novembre 2026, puis mardi…
  async function matin(j, uid) {
    const { declencheurs, stock } = moteur;
    stock.horloge.maintenant = () => jour(j);
    const partis = await declencheurs.tickHoraires(jour(j));
    await moteur.moteur.repos();
    assert.equal(partis.length, 1, `le créneau du jour ${j} lance le pipeline`);
    const e = await enfants(partis[0], 2);
    await attendreServeur(async () => !!app.db.prepare('SELECT finished_at FROM pipeline_run WHERE id = ?').get(partis[0]).finished_at, 'le lancement du matin est fini', 120000);
    assert.equal((await lire(partis[0])).etat, 'termine');
    assert.equal(app.db.prepare('SELECT triggered_by FROM pipeline_run WHERE id = ?').get(partis[0]).triggered_by, 'horaire');
    assert.ok(uid);
    return e;
  }

  test('le modèle « CI rouge », à heure fixe : rouge → UN todo, matin après matin ; verte → rien, le lancement se termine', async () => {
    const cree = await app.api('POST', '/api/pipelines', { modele: 'ci-rouge' });
    assert.equal(cree.status, 200, JSON.stringify(cree.body));
    assert.equal(cree.body.draft, true, 'un modèle naît en brouillon : ses dépôts sont à choisir');
    const p = cree.body;
    const definition = p.definition;
    const depart = definition.noeuds.find((x) => x.type === 'declencheur.horaire');
    assert.equal(depart.params.horaire, 'weekly mon,tue,wed,thu,fri 09:00');
    assert.equal(depart.params.sauter_si_inchange, false, 'une CI passe au rouge sans nouveau commit');
    depart.params.depots = ['vert', 'rouge'].map((nom) => ({ depot: `gitlab:${d[nom].projet}`, head: d[nom].branche }));
    // Il ne lit que la forge : rien à cocher, aucun rappel, et il s'arme tel quel.
    const r = await app.api('PUT', `/api/pipelines/${p.uid}`, { definition, enabled: true });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.draft, false, JSON.stringify(r.body.validation));
    assert.equal(r.body.enabled, true);
    assert.deepEqual(r.body.validation.avertissements, []);
    moteur.donnees.ecrireTrigger(p.uid, { depuis: new Date(2026, 10, 30, 8, 0).toISOString() });

    let e = await matin(0, p.uid);
    assert.deepEqual(corps(e['grp/ci-vert']), ['ci:vert'], 'verte : le sous-lancement s’arrête là');
    assert.equal(e['grp/ci-vert'].etat, 'termine');
    assert.deepEqual(corps(e['grp/ci-rouge']), ['ci:rouge', 'todo_ci:fait']);
    // Le lancement PARENT dit où regarder : ses sous-lancements, l'élément de chacun et le dernier nœud joué.
    const parent = app.db.prepare('SELECT parent_run_id p FROM pipeline_run WHERE id = ?').get(e['grp/ci-rouge'].id).p;
    assert.deepEqual((await lire(parent)).sous_lancements.map((s) => [s.nom, s.cle, s.etat, s.dernier && `${s.dernier.cle}:${s.dernier.issue}`]),
      [['grp/ci-vert', 'chaque', 'termine', 'ci:vert'], ['grp/ci-rouge', 'chaque', 'termine', 'todo_ci:fait']]);
    let liste = todosCi();
    assert.deepEqual(liste.map((x) => [x.title, x.status]), [['CI rouge : grp/ci-rouge (release/2)', 'open']]);
    assert.match(liste[0].note, /la CI est rouge sur release\/2\. https:\/\/gitlab\.test\/grp\/ci-rouge\/-\/pipelines\//);

    // Le lendemain, toujours rouge : pas de second todo.
    await matin(1, p.uid);
    assert.equal(todosCi().length, 1);
    // Coché, mais la CI est encore rouge : il se rouvre, il ne se dédouble pas.
    assert.equal((await app.api('PUT', `/api/todos/${liste[0].id}`, { status: 'done' })).status, 200);
    await matin(2, p.uid);
    liste = todosCi();
    assert.deepEqual(liste.map((x) => x.status), ['open']);
    // Réparée : le matin suivant ne crée rien, et ne rouvre rien une fois le todo coché.
    ci('rouge', 'success');
    assert.equal((await app.api('PUT', `/api/todos/${liste[0].id}`, { status: 'done' })).status, 200);
    e = await matin(3, p.uid);
    assert.deepEqual(corps(e['grp/ci-rouge']), ['ci:vert']);
    assert.deepEqual(todosCi().map((x) => x.status), ['done']);

    // LANCÉ À LA MAIN, sans attendre le créneau : les dépôts du déclencheur, le même résultat, le même todo.
    ci('rouge', 'failed');
    const manuel = await app.api('POST', `/api/pipelines/${p.uid}/runs`, { entrees: {} });
    assert.equal(manuel.status, 200, JSON.stringify(manuel.body));
    assert.equal(app.db.prepare('SELECT triggered_by FROM pipeline_run WHERE id = ?').get(manuel.body.id).triggered_by, 'manual');
    e = await enfants(manuel.body.id, 2);
    assert.deepEqual(corps(e['grp/ci-vert']), ['ci:vert']);
    assert.deepEqual(corps(e['grp/ci-rouge']), ['ci:rouge', 'todo_ci:fait']);
    assert.deepEqual(todosCi().map((x) => x.status), ['open'], 'le todo du matin, rouvert — pas un second');
  });
});
