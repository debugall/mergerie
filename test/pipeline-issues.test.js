'use strict';
/* LES ISSUES QUE PERSONNE NE JOUAIT — surtout `échec`, sur chaque variante. `scripts/couverture-issues.js` croise le
   catalogue (type × issue × valeur du champ principal) avec ce que la suite a réellement emprunté ; ce fichier joue
   ce qui manquait ailleurs. Chaque test prouve l'issue ET ce qui l'accompagne : la raison dite, « à toi » quand
   l'issue n'a pas de flèche, rien d'écrit chez les autres. L'agent qui tombe est le faux agent scénarisé
   (`helpers/faux-agent.js`), branché le temps d'un test ; partout ailleurs, le dry-run.
   Les autres combinaisons rares vivent près de leur montage : Diagnostic, Tests `rien` et Vérification `échec`
   dans `pipeline-diagnostic-tests.test.js`. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { startApp, makeRemoteRepo, attendreServeur, poserIdentiteGit } = require('./helpers/app');
const { creerFauxAgent } = require('./helpers/faux-agent');
const { creerDepotNu } = require('./helpers/partage');

describe('Pipelines — les issues rares, variante par variante', () => {
  let app; let seq = 0; let repo; let repoId;
  const projet = 'grp/issues';

  before(async () => {
    app = await startApp();
    await app.api('PUT', '/api/config', { pipelines_enabled: '1' });
    await app.configure({ review_explain: '0', jira_url: app.gitlabUrl, jira_email: 'a@b.c', jira_token: 'jt', jira_notify_merge: 0 });
    repo = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'issues-')));
    app.state.mrs[projet] = [];
    repoId = (await app.api('POST', '/api/repos', { url: repo.url, project: projet })).body.id;
  });
  after(async () => {
    process.env.COPILOT_DRY_RUN = '1';
    if (app) await app.stop();
  });

  const n = (cle, type, col, params = {}, extra = {}) => ({ cle, type, nom: cle, col, lig: extra.lig || 0, params, ...extra });
  const fl = (...lignes) => lignes.map(([de, issue, vers, extra], i) => ({ id: `f${i + 1}`, de, issue, vers, ...(extra || {}) }));
  // Des nœuds en file, reliés par leur `échec` : chacun doit échouer pour que le suivant parte.
  const enEchec = (cles) => fl(['depart', 'fait', cles[0]], ...cles.slice(1).map((c, i) => [cles[i], 'echec', c]));
  const formDepots = [{ cle: 'depots', type: 'perimetre', libelle: 'Dépôts', obligatoire: false }];
  async function creer(noeuds, fleches, formulaire = formDepots) {
    seq += 1;
    const r = await app.api('POST', '/api/pipelines', { name: `Issues ${seq}`, definition: { format: 1, formulaire, noeuds: [n('depart', 'declencheur.manuel', 0), ...noeuds], fleches } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.draft, false, JSON.stringify(r.body.validation));
    return r.body;
  }
  const lire = async (id) => (await app.api('GET', `/api/pipeline-runs/${id}`)).body;
  async function repos(id, ms = 240000) {
    let v;
    await attendreServeur(async () => { v = await lire(id); return v.etat !== 'en_cours'; }, 'le lancement s’arrête ou se termine', ms);
    return v;
  }
  const lancer = async (p, e = {}) => { const r = await app.api('POST', `/api/pipelines/${p.uid}/runs`, { entrees: e }); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.id; };
  const de = (v, cle) => v.passages.filter((p) => p.cle === cle).pop();
  const depots = (...lignes) => ({ depots: lignes.map(([id, base, head]) => ({ repo_id: id, base, ...(head ? { head } : {}) })) });
  const resume = (v) => JSON.stringify([v.a_toi, v.passages.map((x) => [x.cle, x.issue, x.raison])]);
  const arreter = (run) => app.api('POST', `/api/pipeline-runs/${run}/stop`);
  // Le dernier nœud de la file a pris `échec` sans flèche : le lancement attend l'utilisateur, sur lui.
  function finitEnEchec(v, cles) {
    assert.deepEqual(v.passages.map((x) => `${x.cle}:${x.issue}`), ['depart:fait', ...cles.map((c) => `${c}:echec`)], resume(v));
    for (const c of cles) assert.ok(String(de(v, c).raison || '').trim(), `${c} : la raison de l’échec est dite`);
    assert.equal(v.etat, 'a_toi');
    assert.equal(v.a_toi[0].cle, cles[cles.length - 1]);
    assert.equal(v.a_toi[0].code, 'echec');
  }
  async function avecFauxAgent(scenario, fn) {
    const faux = creerFauxAgent(fs.mkdtempSync(path.join(app.dataDir, 'faux-')));
    faux.jouer(scenario);
    process.env.COPILOT_DRY_RUN = '0';
    assert.equal((await app.api('PUT', '/api/config', { agent_bin: faux.bin })).status, 200);
    try { return await fn(faux); } finally {
      process.env.COPILOT_DRY_RUN = '1';
      await app.api('PUT', '/api/config', { agent_bin: '' });
    }
  }
  const nouvelleBranche = () => {
    seq += 1;
    const b = `feat/issues-${seq}`;
    execFileSync('git', ['checkout', '-q', '-B', b, 'main'], { cwd: repo.work, stdio: 'pipe' });
    fs.writeFileSync(path.join(repo.work, `f-${seq}.txt`), `${seq}\n`);
    execFileSync('git', ['add', '-A'], { cwd: repo.work, stdio: 'pipe' });
    execFileSync('git', ['commit', '-qm', `feat ${seq}`], { cwd: repo.work, stdio: 'pipe' });
    execFileSync('git', ['push', '-q', 'origin', b], { cwd: repo.work, stdio: 'pipe' });
    execFileSync('git', ['checkout', '-q', 'main'], { cwd: repo.work, stdio: 'pipe' });
    return b;
  };

  test('Git : `échec` sur chaque variante — branche, tag, merge, commande — quand le périmètre est vide', async () => {
    const cles = ['branche', 'tag', 'merge', 'commande'];
    const p = await creer([
      n('branche', 'git', 1, { variante: 'branche', nom: 'release/x' }),
      n('tag', 'git', 2, { variante: 'tag', nom: 'v9.9.9' }),
      n('merge', 'git', 3, { variante: 'merge', source: 'develop', cible: 'main' }),
      n('commande', 'git', 4, { variante: 'commande', commande: 'status' }),
    ], enEchec(cles));
    const run = await lancer(p, { depots: [] });
    finitEnEchec(await repos(run), cles);
    assert.equal(app.db.prepare('SELECT COUNT(*) n FROM git_op WHERE ref_name IN (?, ?)').get('release/x', 'v9.9.9').n, 0, 'rien n’est parti vers la forge');
    await arreter(run);
  });

  test('Git `commande` : jouée dans le clone local de chaque dépôt, sa sortie en variable ; un code non nul → `échec`', async () => {
    const racine = fs.mkdtempSync(path.join(os.tmpdir(), 'issues-racine-'));
    const clone = path.join(racine, 'issues');
    execFileSync('git', ['clone', '-q', repo.url, clone], { stdio: 'pipe' });
    poserIdentiteGit(clone);
    assert.equal((await app.api('POST', '/api/local-roots', { path: racine })).status, 200);
    const p = await creer([
      n('journal', 'git', 1, { variante: 'commande', commande: 'log -1 --format=%s' }),
      n('inconnue', 'git', 2, { variante: 'commande', commande: 'rev-parse --verify --quiet refs/heads/nexiste-pas' }),
    ], fl(['depart', 'fait', 'journal'], ['journal', 'fait', 'inconnue']));
    const run = await lancer(p, depots([repoId, 'main', 'main']));
    const v = await repos(run);
    assert.deepEqual(v.passages.map((x) => `${x.cle}:${x.issue}`), ['depart:fait', 'journal:fait', 'inconnue:echec'], resume(v));
    assert.match(de(v, 'journal').sorties.sortie, /\$ git log -1/);
    assert.match(de(v, 'inconnue').raison, /grp\/issues/);
    assert.deepEqual(execFileSync('git', ['status', '--porcelain'], { cwd: clone }).toString(), '', 'le clone de l’utilisateur est intact');
    await arreter(run);
  });

  test('Merge request : `échec` sur ouvrir (pas de branche), prête et merger (pas de MR) — la raison nomme le dépôt', async () => {
    const cles = ['ouvrir', 'prete', 'merger'];
    const p = await creer([
      n('ouvrir', 'merge_request', 1, { variante: 'ouvrir' }),
      n('prete', 'merge_request', 2, { variante: 'prete' }),
      n('merger', 'merge_request', 3, { variante: 'merger' }),
    ], enEchec(cles));
    const avant = app.state.calls.length;
    const run = await lancer(p, depots([repoId, 'main', null]));
    const v = await repos(run);
    finitEnEchec(v, cles);
    for (const c of cles) assert.match(de(v, c).raison, /grp\/issues/);
    assert.ok(!app.state.calls.slice(avant).some((c) => c.method !== 'GET' && /merge_requests/.test(c.path)), 'aucune écriture sur la forge');
    await arreter(run);
  });

  test('Jira : `échec` sur lire et commenter quand Jira refuse — la raison est celle de Jira', async () => {
    const cles = ['lire', 'dire'];
    const p = await creer([
      n('lire', 'jira', 1, { variante: 'lire', cle_ticket: 'ISS-1' }),
      n('dire', 'jira', 2, { variante: 'commenter', cle_ticket: 'ISS-1', texte: 'Rien ne passera' }),
    ], enEchec(cles));
    app.state.jiraFail = { status: 503, body: { errorMessages: ['Jira en maintenance'] } };
    try {
      const run = await lancer(p);
      const v = await repos(run);
      finitEnEchec(v, cles);
      assert.equal(de(v, 'lire').lien.id, 'ISS-1');
      await arreter(run);
    } finally { app.state.jiraFail = null; }
  });

  test('Sortie : `échec` sur page et todo quand le titre ne contient que des blancs — le moteur ne laisse passer que les valeurs non vides, la note refuse un titre vide', async () => {
    const form = [{ cle: 'titre', type: 'texte', libelle: 'Titre', obligatoire: false }, ...formDepots];
    const cles = ['page', 'todo'];
    const p = await creer([
      n('page', 'sortie', 1, { variante: 'page', titre: '{{depart.titre}}', texte: 'contenu' }),
      n('todo', 'sortie', 2, { variante: 'todo', titre: '{{depart.titre}}', texte: 'contenu' }),
    ], enEchec(cles), form);
    const pages = (await app.api('GET', '/api/notes')).body;
    const avant = (pages.pages || pages).length;
    const run = await lancer(p, { titre: '   ' });
    finitEnEchec(await repos(run), cles);
    const apres = (await app.api('GET', '/api/notes')).body;
    assert.equal((apres.pages || apres).length, avant, 'aucune page créée');
    await arreter(run);
  });

  test('Pour chaque ticket : un sous-lancement qui a échoué → `échec`, les éléments en échec en sortie', async () => {
    const form = [{ cle: 'tickets', type: 'tickets', libelle: 'Tickets', obligatoire: true }, ...formDepots];
    const p = await creer([
      n('chacun', 'pour_chaque', 1, { liste: 'tickets', ordre: 'parallele' }, { entrees: { tickets: { de: 'depart', sortie: 'tickets' } } }),
      n('lire', 'jira', 2, { variante: 'lire', cle_ticket: '{{chacun.ticket.key}}' }),
      n('note', 'sortie', 3, { variante: 'notifier', texte: 'Ticket illisible' }),
    ], fl(['depart', 'fait', 'chacun'], ['chacun', 'chaque', 'lire'], ['lire', 'echec', 'note']), form);
    app.state.jiraIssues['ISS-2'] = { key: 'ISS-2', fields: { summary: 'Lisible', status: { name: 'À faire', statusCategory: { key: 'new' } }, description: null } };
    const run = await lancer(p, { tickets: [{ key: 'ISS-2', summary: 'lisible' }, { key: 'ISS-404', summary: 'absent' }] });
    const v = await repos(run);
    const chacun = de(v, 'chacun');
    assert.equal(chacun.issue, 'echec', resume(v));
    assert.deepEqual(chacun.sorties.en_echec, ['ISS-404']);
    assert.match(chacun.raison, /ISS-404/);
    const enfants = app.db.prepare('SELECT outcome, item_json FROM pipeline_run WHERE parent_run_id = ? ORDER BY id').all(run);
    assert.deepEqual(enfants.map((e) => [JSON.parse(e.item_json).nom, e.outcome]), [['ISS-2', 'vert'], ['ISS-404', 'avec_echecs']]);
    await arreter(run);
  });

  describe('les nœuds qui passent par l’agent', () => {
    let profil;
    before(async () => {
      const agents = (await app.api('GET', '/api/agents')).body;
      const liste = agents.agents || agents;
      profil = liste.find((a) => a.builtin_key === 'incident' || /incident/i.test(a.name)) || liste[0];
      assert.ok(profil, 'un profil d’agent livré existe');
    });

    test('Agent : `échec` en demande comme en code quand l’agent tombe ; en code, `fait` quand il a modifié le dépôt', async () => {
      const cles = ['demande', 'code'];
      const p = await creer([
        n('demande', 'agent', 1, { profil: profil.name, demande: 'Pourquoi ça casse ?', mode: 'ask' }),
        n('code', 'agent', 2, { profil: profil.name, demande: 'Corrige-le.', mode: 'code' }),
      ], enEchec(cles));
      await avecFauxAgent('code-1', async () => {
        const run = await lancer(p, depots([repoId, 'main', 'main']));
        const v = await repos(run);
        finitEnEchec(v, cles);
        assert.match(de(v, 'code').raison, /quota dépassé \(erreur simulée\)/);
        await arreter(run);
      });
      const ok = await creer([n('code', 'agent', 1, { profil: profil.name, demande: 'Ajoute un fichier.', mode: 'code' })], fl(['depart', 'fait', 'code']));
      await avecFauxAgent('bien', async (faux) => {
        const run = await lancer(ok, depots([repoId, 'main', 'main']));
        const v = await repos(run);
        assert.equal(de(v, 'code').issue, 'fait', resume(v));
        assert.equal(v.etat, 'termine');
        assert.ok(faux.appels().length >= 1);
      });
    });

    test('Codage `suite` : la session reprise tombe → `échec`, la raison de l’agent, la branche telle que la première passe l’a laissée', async () => {
      const b = nouvelleBranche();
      const p = await creer([
        n('codage', 'codage', 1, { mode: 'nouvelle', prompt: 'Ajoute /health', push: true }),
        n('suite', 'codage', 2, { mode: 'suite', suite_de: 'codage', prompt: 'Et un test.', push: true }),
      ], fl(['depart', 'fait', 'codage'], ['codage', 'fait', 'suite']));
      await avecFauxAgent('code=bien>code-1', async (faux) => {
        const run = await lancer(p, depots([repoId, 'main', b]));
        const v = await repos(run);
        assert.deepEqual(v.passages.map((x) => `${x.cle}:${x.issue}`), ['depart:fait', 'codage:fait', 'suite:echec'], resume(v));
        assert.match(de(v, 'suite').raison, /quota dépassé \(erreur simulée\)/);
        assert.equal(de(v, 'suite').ref_id, de(v, 'codage').ref_id, 'la même session, reprise');
        assert.equal(faux.appels().filter((a) => a.genre === 'code').length, 2);
        const pousse = execFileSync('git', ['rev-parse', b], { cwd: repo.bare }).toString().trim();
        assert.equal(pousse, de(v, 'codage').sorties.perimetre[0].head_sha, 'la branche est celle de la première passe');
        await arreter(run);
      });
    });

    test('Review : `échec` sans publier (l’agent tombe), en publiant le rapport (la forge refuse) et le lien (aucun dépôt de données)', async () => {
      const b = nouvelleBranche();
      const ouvrir = n('ouvrir', 'merge_request', 1, { variante: 'ouvrir' });
      const p1 = await creer([ouvrir, n('rev', 'review', 2, { publier: 'non' })], fl(['depart', 'fait', 'ouvrir'], ['ouvrir', 'fait', 'rev']));
      await avecFauxAgent('code-1', async () => {
        const run = await lancer(p1, depots([repoId, 'main', b]));
        const v = await repos(run);
        assert.equal(de(v, 'rev').issue, 'echec', resume(v));
        assert.match(de(v, 'rev').raison, /quota dépassé \(erreur simulée\)/);
        assert.equal(v.a_toi[0].cle, 'rev');
        await arreter(run);
      });
      // La review réussit (dry-run) ; c'est la publication qui échoue.
      const p2 = await creer([ouvrir, n('rapport', 'review', 2, { publier: 'rapport' }), n('lien', 'review', 3, { publier: 'lien' })],
        fl(['depart', 'fait', 'ouvrir'], ['ouvrir', 'fait', 'rapport'], ['rapport', 'echec', 'lien']));
      app.state.failNextNote = true;
      try {
        const run = await lancer(p2, depots([repoId, 'main', b]));
        const v = await repos(run);
        assert.deepEqual(v.passages.map((x) => `${x.cle}:${x.issue}`), ['depart:fait', 'ouvrir:fait', 'rapport:echec', 'lien:echec'], resume(v));
        assert.ok(de(v, 'rapport').sorties.rapport, 'le rapport existe : seule sa publication a échoué');
        assert.match(de(v, 'lien').raison, /dépôt de données|data repository/i);
        await arreter(run);
      } finally { app.state.failNextNote = false; }
    });

    test('Convergence : la passe de l’agent tombe → `échec`, avec sa raison', async () => {
      const b = nouvelleBranche();
      const p = await creer([
        n('ouvrir', 'merge_request', 1, { variante: 'ouvrir' }),
        n('conv', 'convergence', 2, {}),
      ], fl(['depart', 'fait', 'ouvrir'], ['ouvrir', 'fait', 'conv']));
      await avecFauxAgent('code-1', async () => {
        const run = await lancer(p, depots([repoId, 'main', b]));
        const v = await repos(run);
        assert.equal(de(v, 'conv').issue, 'echec', resume(v));
        assert.ok(String(de(v, 'conv').raison || '').trim(), 'la raison est dite');
        assert.equal(v.a_toi[0].cle, 'conv');
        await arreter(run);
      });
    });

    // En dernier : rattacher un dépôt de données change ce que toute écriture partagée fait ensuite.
    test('Review `lien` : avec un dépôt de données, le lien du rapport partagé est publié sur la MR — `fait`', async () => {
      const nu = creerDepotNu(fs.mkdtempSync(path.join(os.tmpdir(), 'issues-donnees-')));
      const r = await app.api('POST', '/api/data-sync/attach', { url: nu });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      /* Un chemin n'a pas d'adresse web : on donne au dépôt celle qu'il aurait sur une forge (`origin` du clone, posé au
         rattachement, reste le dépôt nu) — le motif d'`e2e-data-sync`. */
      await app.api('PUT', '/api/config', { data_repo_url: 'https://gitlab.test/eq/mergerie-data.git' });
      const b = nouvelleBranche();
      const p = await creer([n('ouvrir', 'merge_request', 1, { variante: 'ouvrir' }), n('lien', 'review', 2, { publier: 'lien' })],
        fl(['depart', 'fait', 'ouvrir'], ['ouvrir', 'fait', 'lien']));
      const avant = app.state.calls.filter((c) => c.method === 'POST' && /\/notes$/.test(c.path)).length;
      const run = await lancer(p, depots([repoId, 'main', b]));
      const v = await repos(run);
      assert.equal(de(v, 'lien').issue, 'fait', resume(v));
      assert.equal(v.etat, 'termine');
      const notes = app.state.calls.filter((c) => c.method === 'POST' && /\/notes$/.test(c.path)).slice(avant);
      assert.equal(notes.length, 1, 'une note, le lien');
    });
  });
});
