'use strict';
/* LES NŒUDS QUI ÉCRIVENT AILLEURS, ET CEUX DU LOT 4 — par l'API : Merge request (ouvrir, prête, commenter,
   merger) sur le faux GitLab ET le faux GitHub, Review avec « publier le rapport », Jira (lire, statut,
   commentaire), Sortie (page de notes, todo, notification), Git (branche, tag, merge, conflit), Agent, Pour chaque.
   Identifiants : A-EXT, U-NOE-38 à 44 du catalogue de `pipeline/pipeline.md`. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startApp, makeRemoteRepo, attendreServeur, git, pushChange } = require('./helpers/app');

describe('Pipelines — nœuds qui écrivent ailleurs, Git, Agent, Pour chaque', () => {
  let app; let seq = 0;
  const gl = { projet: 'grp/ext-gl' };
  const gh = { projet: 'org/ext-gh' };

  before(async () => {
    app = await startApp();
    await app.api('PUT', '/api/config', { pipelines_enabled: '1' });   // fonction expérimentale : activée pour ces tests
    await app.configure({ review_explain: '0', jira_url: app.gitlabUrl, jira_email: 'a@b.c', jira_token: 'jt', jira_notify_merge: 0 });
    await app.configureGithub();
    gl.repo = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'ext-gl-')));
    app.state.mrs[gl.projet] = [];
    gl.id = (await app.api('POST', '/api/repos', { url: gl.repo.url, project: gl.projet })).body.id;
    gh.repo = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'ext-gh-')));
    app.ghState.pulls[gh.projet] = [];
    const r = await app.api('POST', '/api/repos', { url: gh.repo.url, project: gh.projet, forge: 'github' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    gh.id = r.body.id;
    app.state.jiraIssues['EXT-1'] = { key: 'EXT-1', fields: { summary: 'Un ticket de test', status: { name: 'À faire', statusCategory: { key: 'new' } }, description: null } };
  });
  after(async () => { if (app) await app.stop(); });

  const n = (cle, type, col, params = {}, extra = {}) => ({ cle, type, nom: cle, col, lig: extra.lig || 0, params, ...extra });
  const fl = (...lignes) => lignes.map(([de, issue, vers, extra], i) => ({ id: `f${i + 1}`, de, issue, vers, ...(extra || {}) }));
  const chaine = (cles, issue = 'fait') => fl(...cles.map((c, i) => [i ? cles[i - 1] : 'depart', i ? issue : 'fait', c]));
  const formDepots = [{ cle: 'depots', type: 'perimetre', libelle: 'Dépôts', obligatoire: false }];
  async function creer(noeuds, fleches, formulaire = formDepots) {
    seq += 1;
    const r = await app.api('POST', '/api/pipelines', { name: `Ext ${seq}`, definition: { format: 1, formulaire, noeuds: [n('depart', 'declencheur.manuel', 0), ...noeuds], fleches } });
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
  const depots = (...lignes) => ({ depots: lignes.map(([id, base, head]) => ({ repo_id: id, base, head })) });

  test('A-EXT-01 U-NOE-38 Merge request : ouvrir (une MR déjà ouverte est reprise), prête, commenter (texte à variables), merger — sur GitLab ET GitHub', async () => {
    const p = await creer([
      n('ouvrir', 'merge_request', 1, { variante: 'ouvrir', titre: 'MR du pipeline', brouillon: true }),
      n('encore', 'merge_request', 2, { variante: 'ouvrir' }),
      n('prete', 'merge_request', 3, { variante: 'prete' }),
      n('dire', 'merge_request', 4, { variante: 'commenter', texte: 'Vérifié par {{pipeline.nom}} (lancement {{lancement.id}}).' }),
      n('merger', 'merge_request', 5, { variante: 'merger', squash: true }),
    ], chaine(['ouvrir', 'encore', 'prete', 'dire', 'merger']));
    const run = await lancer(p, depots([gl.id, 'main', gl.repo.branch], [gh.id, 'main', gh.repo.branch]));
    const v = await repos(run);
    assert.equal(v.etat, 'termine', JSON.stringify([v.a_toi, v.passages.map((x) => [x.cle, x.issue, x.raison])]));
    assert.deepEqual(v.passages.map((x) => `${x.cle}:${x.issue}`), ['depart:fait', 'ouvrir:fait', 'encore:fait', 'prete:fait', 'dire:fait', 'merger:fait']);
    // Ouvrir : une MR par dépôt, en brouillon ; le périmètre sort complété.
    const perimetre = de(v, 'ouvrir').sorties.perimetre;
    assert.deepEqual(perimetre.map((x) => [x.repo_id, !!x.mr_iid, !!x.mr_url]), [[gl.id, true, true], [gh.id, true, true]]);
    assert.equal(app.state.mrs[gl.projet].length, 1);
    assert.equal(app.ghState.pulls[gh.projet].length, 1);
    // Une MR déjà ouverte sur la branche est REPRISE, pas dupliquée.
    assert.deepEqual(de(v, 'encore').sorties.perimetre.map((x) => x.mr_iid), perimetre.map((x) => x.mr_iid));
    // Prête : le titre GitLab a perdu « Draft: », la PR GitHub n'est plus un brouillon.
    assert.equal(app.state.mrs[gl.projet][0].title, 'MR du pipeline');
    assert.equal(app.ghState.pulls[gh.projet][0].draft, false);
    // Commenter : le texte, variables remplies, est arrivé sur chaque forge.
    const attendu = `Vérifié par ${p.name} (lancement ${run}).`;
    assert.ok(app.state.calls.some((c) => c.method === 'POST' && /\/notes$/.test(c.path) && c.body && c.body.body === attendu), 'note GitLab');
    const commentaires = Object.values(app.ghState.issueComments).flat();
    assert.ok(commentaires.some((c) => c.body === attendu), 'commentaire GitHub');
    // Merger.
    assert.equal(app.state.mrs[gl.projet][0].state, 'merged');
    assert.equal(app.ghState.pulls[gh.projet][0].merged, true);
    // La MR est connue de Reviews (upsert ciblé à l'ouverture).
    assert.ok(app.db.prepare('SELECT 1 FROM mr WHERE repo_id = ? AND iid = ?').get(gl.id, perimetre[0].mr_iid));
    assert.ok(app.db.prepare('SELECT 1 FROM mr WHERE repo_id = ? AND iid = ?').get(gh.id, perimetre[1].mr_iid));
  });

  test('U-NOE-38 Merge request : la forge en erreur → `échec`, avec son message ; sans MR, refus', async () => {
    const p = await creer([n('ouvrir', 'merge_request', 1, { variante: 'ouvrir' }), n('dire', 'merge_request', 2, { variante: 'commenter', texte: 'x' })], chaine(['ouvrir', 'dire']));
    const autre = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'ext-gl2-')));
    app.state.mrs['grp/ext-gl2'] = [];
    const id2 = (await app.api('POST', '/api/repos', { url: autre.url, project: 'grp/ext-gl2' })).body.id;
    app.state.failNextNote = true;
    const run = await lancer(p, depots([id2, 'main', autre.branch]));
    const v = await repos(run);
    assert.equal(de(v, 'dire').issue, 'echec');
    assert.match(de(v, 'dire').raison, /grp\/ext-gl2/);
    assert.equal(v.etat, 'a_toi');
    assert.equal(v.a_toi[0].code, 'echec');
    await app.api('POST', `/api/pipeline-runs/${run}/stop`);
    app.state.failNextNote = false;
  });

  test('A-EXT-02 Review avec « publier le rapport » : un commentaire sur la MR, une fois', async () => {
    const depot = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'ext-rev-')));
    app.state.mrs['grp/ext-rev'] = [];
    const id = (await app.api('POST', '/api/repos', { url: depot.url, project: 'grp/ext-rev' })).body.id;
    const p = await creer([n('ouvrir', 'merge_request', 1, { variante: 'ouvrir' }), n('review', 'review', 2, { publier: 'rapport' })], chaine(['ouvrir', 'review']));
    const avant = app.state.calls.filter((c) => c.method === 'POST' && /\/notes$/.test(c.path)).length;
    const run = await lancer(p, depots([id, 'main', depot.branch]));
    const v = await repos(run);
    assert.equal(v.etat, 'termine', JSON.stringify([v.a_toi, v.passages.map((x) => [x.cle, x.issue, x.raison])]));
    const notes = app.state.calls.filter((c) => c.method === 'POST' && /\/notes$/.test(c.path)).slice(avant);
    assert.equal(notes.length, 1, 'le rapport est publié une fois');
    assert.ok(String(notes[0].body.body).length > 20);
    assert.equal(typeof de(v, 'review').sorties.note, 'number');
  });

  test('A-EXT-03 U-NOE-39 Jira : lire, transition et commentaire (faux Jira) — un appel par nœud ; transition impossible → `échec` avec le message', async () => {
    const p = await creer([
      n('lire', 'jira', 1, { variante: 'lire', cle_ticket: 'ext-1' }),
      n('statut', 'jira', 2, { variante: 'statut', statut: 'en cours' }, { entrees: { ticket: { de: 'lire', sortie: 'ticket' } } }),
      n('dire', 'jira', 3, { variante: 'commenter', texte: 'MR prête pour {{lire.ticket.key}} — {{lire.ticket.summary}}' }, { entrees: { ticket: { de: 'lire', sortie: 'ticket' } } }),
      n('impossible', 'jira', 4, { variante: 'statut', cle_ticket: 'EXT-1', statut: 'Archivé' }),
    ], chaine(['lire', 'statut', 'dire', 'impossible']));
    assert.equal(p.budget_jira, 7, 'lire 2 + statut 2 + commenter 1 + statut 2');
    const appelsAvant = app.state.calls.filter((c) => /\/rest\/api\/3\/issue\/EXT-1/.test(c.path)).length;
    const run = await lancer(p);
    const v = await repos(run);
    assert.deepEqual(v.passages.map((x) => `${x.cle}:${x.issue}`), ['depart:fait', 'lire:fait', 'statut:fait', 'dire:fait', 'impossible:echec']);
    assert.deepEqual(de(v, 'lire').sorties.ticket.key, 'EXT-1');
    assert.equal(de(v, 'lire').sorties.ticket.summary, 'Un ticket de test');
    assert.equal(app.state.jiraIssues['EXT-1'].fields.status.name, 'En cours', 'la transition est appliquée');
    assert.equal(app.state.jiraIssues['EXT-1'].comments.length, 1, 'un commentaire, un seul');
    assert.match(de(v, 'impossible').raison, /Archivé/);
    assert.match(de(v, 'impossible').raison, /En cours.*Terminé|Terminé.*En cours/, 'les transitions possibles sont dites');
    // Lire = 2 appels (le ticket, ses commentaires) ; statut = 2 (transitions, puis passage) ; commenter = 1 ; la
    // transition impossible = 1 (elle s'arrête à la lecture des transitions).
    const appels = app.state.calls.filter((c) => /\/rest\/api\/3\/issue\/EXT-1/.test(c.path)).slice(appelsAvant);
    assert.equal(appels.length, 6, JSON.stringify(appels.map((c) => `${c.method} ${c.path}`)));
    await app.api('POST', `/api/pipeline-runs/${run}/stop`);
  });

  test('A-EXT-04 U-NOE-40 Sortie : page de notes écrite puis complétée, todo créé, notification — lus par leurs API', async () => {
    const p = await creer([
      n('page', 'sortie', 1, { variante: 'page', titre: 'Journal des pipelines', texte: 'Lancement {{lancement.id}} du {{lancement.date}}' }),
      n('todo', 'sortie', 2, { variante: 'todo', titre: 'Relire la MR du pipeline', texte: 'À faire après {{pipeline.nom}}' }),
      n('dire', 'sortie', 3, { variante: 'notifier', texte: 'Terminé : {{pipeline.nom}}' }),
    ], chaine(['page', 'todo', 'dire']));
    const run1 = await lancer(p, { depots: [] });
    assert.equal((await repos(run1)).etat, 'termine');
    const run2 = await lancer(p, depots([gl.id, 'main', 'x/y']));
    assert.equal((await repos(run2)).etat, 'termine');
    const pages = (await app.api('GET', '/api/notes')).body;
    const page = (pages.pages || pages).find((x) => x.title === 'Journal des pipelines');
    assert.ok(page, 'la page existe');
    const contenu = (await app.api('GET', `/api/notes/${page.id}`)).body.content;
    assert.ok(contenu.includes(`Lancement ${run1} du `) && contenu.includes(`Lancement ${run2} du `), 'écrite, puis complétée');
    assert.equal((pages.pages || pages).filter((x) => x.title === 'Journal des pipelines').length, 1, 'une seule page');
    const todos = (await app.api('GET', '/api/todos')).body;
    assert.equal((todos.todos || todos).filter((x) => x.title === 'Relire la MR du pipeline').length, 2);
    // eslint-disable-next-line global-require
    const notify = require('../src/core/notify');
    assert.ok(notify.since(0).some((e) => e.type === 'pipeline_note' && e.run_id === run2 && e.message === `Terminé : ${p.name}`));
  });

  test('A-EXT-05 U-NOE-41 Git : créer une branche puis un tag sur le périmètre — `git_op` par dépôt, périmètre à jour', async () => {
    app.state.branches[gl.projet] = [{ name: 'main', default: true, protected: false, merged: false, commit: { id: gl.repo.mainSha } }];
    app.state.tags = app.state.tags || {};
    const p = await creer([
      n('branche', 'git', 1, { variante: 'branche', nom: 'release/{{lancement.id}}', depuis: 'main' }),
      n('tag', 'git', 2, { variante: 'tag', nom: 'v-{{lancement.id}}', message: 'Posé par un pipeline' }),
    ], chaine(['branche', 'tag']));
    const run = await lancer(p, depots([gl.id, 'main', 'main']));
    const v = await repos(run);
    assert.equal(v.etat, 'termine', JSON.stringify([v.a_toi, v.passages.map((x) => [x.cle, x.issue, x.raison])]));
    const ops = app.db.prepare("SELECT action, ref_name, status, repo_id FROM git_op WHERE ref_name IN (?, ?) ORDER BY id").all(`release/${run}`, `v-${run}`);
    assert.deepEqual(ops.map((o) => [o.action, o.ref_name, o.status, o.repo_id]), [['new_branch', `release/${run}`, 'done', gl.id], ['create_tag', `v-${run}`, 'done', gl.id]]);
    // Le périmètre sort sur la branche créée ; le tag part d'elle.
    assert.deepEqual(de(v, 'branche').sorties.perimetre.map((x) => [x.repo_id, x.base, x.head]), [[gl.id, 'main', `release/${run}`]]);
    assert.ok(app.state.branches[gl.projet].some((b) => b.name === `release/${run}`), 'la branche existe sur la forge');
    // Ce qui écrit dehors : un tag se coche, pas une branche (U-NOE-44).
    const types = (await app.api('GET', '/api/pipeline-node-types')).body.types;
    assert.deepEqual(types.find((x) => x.type === 'git').ecritDehors.map((e) => e.valeur).sort(), ['commande', 'merge', 'tag'], 'une commande libre peut pousser : elle se coche aussi');
    assert.deepEqual(types.find((x) => x.type === 'jira').ecritDehors.map((e) => e.valeur).sort(), ['commenter', 'statut']);
    for (const type of ['verification', 'condition', 'approbation', 'sortie', 'agent', 'pour_chaque']) {
      assert.equal(types.find((x) => x.type === type).ecritDehors, false, type);
    }
    // Ce qui pousse sur une branche — peut-être celle d'un collègue — écrit dehors.
    for (const type of ['codage', 'convergence', 'diagnostic', 'tests']) assert.equal(types.find((x) => x.type === type).ecritDehors, true, type);
  });

  test('A-EXT-05 A-EXT-06 Git : merge `develop → release` (commit et push) ; conflit → « à toi », résolu dans Git → Merge, le lancement repart', async () => {
    const depot = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'ext-merge-')));
    const id = (await app.api('POST', '/api/repos', { url: depot.url, project: 'grp/ext-merge' })).body.id;
    // `release` part de main ; `develop` avance d'un commit qui ne conflit pas.
    git(depot.work, ['checkout', '-q', '-b', 'release', 'main']); git(depot.work, ['push', '-q', 'origin', 'release']);
    git(depot.work, ['checkout', '-q', '-b', 'develop', 'main']);
    fs.writeFileSync(path.join(depot.work, 'NOUVEAU.md'), 'du nouveau\n');
    git(depot.work, ['add', '-A']); git(depot.work, ['commit', '-qm', 'feat: du nouveau']); git(depot.work, ['push', '-q', 'origin', 'develop']);
    git(depot.work, ['checkout', '-q', 'main']);
    const p = await creer([n('merge', 'git', 1, { variante: 'merge', source: 'develop', cible: 'release', message: 'Release du jour' })], chaine(['merge']));
    const run = await lancer(p, depots([id, 'develop', 'develop']));
    const v = await repos(run);
    assert.equal(v.etat, 'termine', JSON.stringify([v.a_toi, v.passages.map((x) => [x.cle, x.issue, x.raison])]));
    assert.equal(git(depot.bare, ['log', '-1', '--format=%s', 'release']).trim(), 'Release du jour');
    assert.ok(git(depot.bare, ['ls-tree', '--name-only', 'release']).includes('NOUVEAU.md'), 'le merge est poussé');
    assert.deepEqual(de(v, 'merge').sorties.perimetre.map((x) => [x.head, !!x.head_sha]), [['release', true]]);
    // A-EXT-06 : `develop` et `release` modifient la même ligne → conflit.
    git(depot.work, ['fetch', '-q', 'origin']);
    git(depot.work, ['checkout', '-q', 'release']); git(depot.work, ['pull', '-q', 'origin', 'release']);
    fs.writeFileSync(path.join(depot.work, 'README.md'), '# côté release\n');
    git(depot.work, ['commit', '-qam', 'release']); git(depot.work, ['push', '-q', 'origin', 'release']);
    git(depot.work, ['checkout', '-q', 'develop']);
    fs.writeFileSync(path.join(depot.work, 'README.md'), '# côté develop\n');
    git(depot.work, ['commit', '-qam', 'develop']); git(depot.work, ['push', '-q', 'origin', 'develop']);
    git(depot.work, ['checkout', '-q', 'main']);
    const run2 = await lancer(p, depots([id, 'develop', 'develop']));
    const v2 = await repos(run2);
    assert.equal(v2.etat, 'a_toi');
    assert.equal(v2.a_toi[0].code, 'conflit');
    assert.equal(v2.a_toi[0].lien.genre, 'merge');
    const mergeId = v2.a_toi[0].lien.id;
    // Résolu dans Git → Merge, par ses routes habituelles : on garde le côté cible.
    const etat = (await app.api('GET', `/api/git/merges/${mergeId}`)).body;
    assert.deepEqual(etat.conflits, ['README.md']);
    const res = await app.api('POST', `/api/git/merges/${mergeId}/resolve`, { path: 'README.md', content: '# résolu\n' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    // Le lancement repart sans autre geste que de le faire avancer (le tick d'une minute le ferait).
    await app.api('POST', `/api/pipeline-runs/${run2}/advance`);
    const v3 = await repos(run2);
    assert.equal(v3.etat, 'termine', JSON.stringify([v3.a_toi, v3.passages.map((x) => [x.cle, x.issue, x.raison])]));
    assert.equal(git(depot.bare, ['show', 'release:README.md']).trim(), '# résolu');
  });

  test('A-EXT-07 U-NOE-42 Agent : un profil d’exploration → son rapport en variable → Sortie', async () => {
    const agents = (await app.api('GET', '/api/agents')).body;
    const liste = agents.agents || agents;
    const profil = liste.find((a) => a.builtin_key === 'incident' || /incident/i.test(a.name)) || liste[0];
    assert.ok(profil, 'un profil d’agent livré existe');
    const p = await creer([
      n('agent', 'agent', 1, { profil: profil.name, demande: 'TypeError: cannot read property `a` of undefined — src/app.js', mode: 'ask' }),
      n('note', 'sortie', 2, { variante: 'page', titre: 'Incidents (pipeline)', texte: '{{agent.rapport}}' }),
    ], chaine(['agent', 'note']));
    const run = await lancer(p, depots([gl.id, 'main', 'main']));
    const v = await repos(run);
    assert.equal(v.etat, 'termine', JSON.stringify([v.a_toi, v.passages.map((x) => [x.cle, x.issue, x.raison])]));
    const a = de(v, 'agent');
    assert.ok(a.sorties.rapport.length > 0, 'le rapport est une sortie');
    const t = app.db.prepare('SELECT * FROM task WHERE id = ?').get(a.sorties.session);
    assert.equal(t.agent_name, profil.name);
    assert.equal(t.triggered_by, 'pipeline');
    assert.equal(t.pipeline_run_id, run);
    const pages = (await app.api('GET', '/api/notes')).body;
    const page = (pages.pages || pages).find((x) => x.title === 'Incidents (pipeline)');
    assert.ok((await app.api('GET', `/api/notes/${page.id}`)).body.content.length > 0);
  });

  test('A-EXT-08 Pour chaque sur trois tickets : trois sous-lancements, trois sessions', async () => {
    const form = [{ cle: 'tickets', type: 'tickets', libelle: 'Tickets', obligatoire: true }, ...formDepots];
    const p = await creer([
      n('chacun', 'pour_chaque', 1, { liste: 'tickets', ordre: 'serie' }, { entrees: { tickets: { de: 'depart', sortie: 'tickets' } } }),
      n('codage', 'codage', 2, { mode: 'nouvelle', prompt: 'Traite {{chacun.ticket.key}} : {{chacun.ticket.summary}}', push: true,
        depots: [{ depot: `gitlab:${gl.projet}`, base: 'main', head: 'ai/{{chacun.ticket.key}}' }] }),
      n('fin', 'sortie', 2, { variante: 'notifier', texte: 'Journée lancée' }, { lig: 1 }),
    ], fl(['depart', 'fait', 'chacun'], ['chacun', 'chaque', 'codage'], ['chacun', 'fait', 'fin']), form);
    const run = await lancer(p, { tickets: [{ key: 'ext-11', summary: 'premier ticket' }, { key: 'EXT-12', summary: 'deuxième ticket' }, { key: 'EXT-13', summary: 'troisième ticket' }] });
    const v = await repos(run, 400000);
    assert.equal(v.etat, 'termine', JSON.stringify([v.a_toi, v.passages.map((x) => [x.cle, x.issue, x.raison])]));
    assert.deepEqual(v.passages.map((x) => `${x.cle}:${x.issue}`), ['depart:fait', 'chacun:fait', 'fin:fait']);
    const enfants = app.db.prepare('SELECT id, outcome, item_json FROM pipeline_run WHERE parent_run_id = ? ORDER BY id').all(run);
    assert.deepEqual(enfants.map((e) => [JSON.parse(e.item_json).nom, e.outcome]), [['EXT-11', 'vert'], ['EXT-12', 'vert'], ['EXT-13', 'vert']]);
    const sessions = enfants.map((e) => app.db.prepare('SELECT t.prompt, tt.branch, tt.status FROM task t JOIN task_target tt ON tt.task_id = t.id WHERE t.pipeline_run_id = ?').get(e.id));
    assert.deepEqual(sessions.map((s) => [s.branch, s.status]), [['ai/EXT-11', 'pushed'], ['ai/EXT-12', 'pushed'], ['ai/EXT-13', 'pushed']]);
    // La clé du ticket, un identifiant, s'écrit telle quelle ; son résumé, écrit par d'autres, est balisé comme donnée.
    for (const [i, mot] of ['premier ticket', 'deuxième ticket', 'troisième ticket'].entries()) {
      const prompt = sessions[i].prompt;
      assert.ok(prompt.startsWith(`Traite EXT-1${i + 1} : <<<DONNEE `), prompt);
      assert.ok(prompt.includes(` chacun.ticket.summary>>>\n${mot}\n<<<FIN DONNEE `), prompt);
    }
    // Les sous-lancements ne se listent pas à côté de leur parent.
    assert.equal((await app.api('GET', `/api/pipeline-runs?uid=${p.uid}`)).body.total, 1);
    assert.ok(typeof pushChange === 'function');
  });
});
