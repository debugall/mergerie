'use strict';
/* CE QUI ATTEND QUELQU'UN DANS UN LANCEMENT, et la NON-RÉGRESSION de ce que les pipelines ont touché — par l'API,
   sur de vrais dépôts, agent de test, faux GitLab.
   Question d'agent répondue depuis l'écran Pipelines ou depuis la route habituelle, plan à valider, vérificateur
   non approuvé, passer / rejouer, session supprimée, notifications ; crochet de fin de job, Stop global.
   Identifiants : A-ATOI, A-CTRL-05, A-NRG du catalogue de `pipeline/pipeline.md`. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startApp, makeRemoteRepo, waitForJobs, attendreServeur } = require('./helpers/app');

describe('Pipelines — ce qui attend quelqu’un, et la non-régression', () => {
  let app; let repo; let repoId; let seq = 0; let notify; let pipeline; let bin;
  const projet = 'grp/atoi';

  before(async () => {
    app = await startApp();
    await app.api('PUT', '/api/config', { pipelines_enabled: '1' });   // fonction expérimentale : activée pour ces tests
    await app.configure({ review_explain: '0' });
    repo = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'atoi-')));
    app.state.mrs[projet] = [];
    repoId = (await app.api('POST', '/api/repos', { url: repo.url, project: projet })).body.id;
    // eslint-disable-next-line global-require
    notify = require('../src/core/notify');
    // eslint-disable-next-line global-require
    pipeline = require('../src/jobs/pipeline');
    bin = fs.mkdtempSync(path.join(os.tmpdir(), 'atoi-bin-'));
  });
  after(async () => { if (app) await app.stop(); });

  const n = (cle, type, col, params = {}, extra = {}) => ({ cle, type, nom: cle, col, lig: 0, params, ...extra });
  const fl = (...lignes) => lignes.map(([de, issue, vers, extra], i) => ({ id: `f${i + 1}`, de, issue, vers, ...(extra || {}) }));
  const branche = () => { seq += 1; return `ai/atoi-${seq}`; };
  const entrees = (head, base = 'main') => ({ depots: [{ repo_id: repoId, base, head }] });
  async function creer(noeuds, fleches, nom) {
    seq += 1;
    const definition = { format: 1, formulaire: [{ cle: 'depots', type: 'perimetre', libelle: 'Dépôts', obligatoire: true }], noeuds: [n('depart', 'declencheur.manuel', 0), ...noeuds], fleches };
    const r = await app.api('POST', '/api/pipelines', { name: nom || `À toi ${seq}`, definition });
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
  const lancer = async (p, e) => { const r = await app.api('POST', `/api/pipelines/${p.uid}/runs`, { entrees: e }); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.id; };
  const de = (v, cle) => v.passages.filter((p) => p.cle === cle);
  const session = (run) => app.db.prepare('SELECT * FROM task WHERE pipeline_run_id = ?').get(run);
  const notifs = (depuis, type) => notify.since(depuis).filter((e) => e.type === type);
  const avecQuestions = (extra = {}) => creer([
    n('codage', 'codage', 1, { mode: 'nouvelle', prompt: 'Ajoute /health', push: true, questions: true, ...extra }),
    n('suite', 'approbation', 2, { texte: 'le codage a fini' }),
  ], fl(['depart', 'fait', 'codage'], ['codage', 'fait', 'suite']));

  test('A-ATOI-01 A-ATOI-09 question d’agent : répondue par `nodes/:cle/answer`, le lancement repart ; elle n’est pas notifiée une seconde fois', async () => {
    const depuis = notify.latestId();
    const p = await avecQuestions();
    const run = await lancer(p, entrees(branche()));
    let v = await repos(run);
    assert.equal(v.etat, 'a_toi');
    const atoi = v.a_toi[0];
    assert.deepEqual([atoi.cle, atoi.code], ['codage', 'question']);
    assert.ok(atoi.actions.includes('repondre'));
    assert.equal(atoi.lien.genre, 'session');
    assert.equal(atoi.question.genre, 'questions');
    assert.ok(atoi.question.cibles[0].questions.length >= 1, 'les questions de l’agent sont rendues à l’écran Pipelines');
    // A-ATOI-09 : la session a déjà notifié sa question ; le pipeline ne la double pas.
    assert.equal(notifs(depuis, 'needs_input').length, 1);
    assert.equal(notifs(depuis, 'pipeline_a_toi').length, 0);
    const r = await app.api('POST', `/api/pipeline-runs/${run}/nodes/codage/answer`, { texte: 'Oui, sur le port 8080.' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    v = await repos(run);
    assert.equal(de(v, 'codage')[0].issue, 'fait', JSON.stringify(v.a_toi));
    assert.equal(v.a_toi[0].cle, 'suite', 'le lancement est reparti jusqu’au nœud suivant');
    const t = session(run);
    const cible = app.db.prepare('SELECT questions_json, status FROM task_target WHERE task_id = ?').get(t.id);
    assert.equal(cible.status, 'pushed');
    assert.ok(JSON.parse(cible.questions_json || '[]').every((q) => q.answer === 'Oui, sur le port 8080.') || cible.questions_json === null);
    // Une approbation, elle, est notifiée — une fois.
    assert.equal(notifs(depuis, 'pipeline_a_toi').length, 1);
    await lire(run);
    assert.equal(notifs(depuis, 'pipeline_a_toi').length, 1, 'relire le lancement ne renotifie pas');
    await app.api('POST', `/api/pipeline-runs/${run}/stop`);
  });

  test('A-ATOI-02 la même question, répondue par la route HABITUELLE de la session : le lancement repart aussi', async () => {
    const p = await avecQuestions();
    const run = await lancer(p, entrees(branche()));
    let v = await repos(run);
    assert.equal(v.a_toi[0].code, 'question');
    const t = session(run);
    const tg = (await app.api('GET', `/api/tasks/${t.id}`)).body.task.targets[0];
    const reponses = Object.fromEntries((tg.questions || []).map((q) => [q.id, 'Réponse donnée dans Dev IA']));
    const r = await app.api('POST', `/api/tasks/${t.id}/targets/${tg.id}/answer`, { answers: reponses });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    // Aucun appel à l'API des pipelines : l'état est LU, pas notifié — la fin du job de la session fait avancer.
    v = await repos(run);
    assert.equal(de(v, 'codage')[0].issue, 'fait');
    assert.equal(v.a_toi[0].cle, 'suite');
    await app.api('POST', `/api/pipeline-runs/${run}/stop`);
  });

  test('A-ATOI-03 plan à valider (Codage « plan d’abord »), approuvé par la route habituelle', async () => {
    const p = await creer([
      n('codage', 'codage', 1, { mode: 'nouvelle', prompt: 'Ajoute un cache', push: true, plan_d_abord: true }),
      n('suite', 'approbation', 2, { texte: 'fini' }),
    ], fl(['depart', 'fait', 'codage'], ['codage', 'fait', 'suite']));
    const run = await lancer(p, entrees(branche()));
    let v = await repos(run);
    assert.deepEqual([v.a_toi[0].cle, v.a_toi[0].code], ['codage', 'plan']);
    const t = session(run);
    assert.equal(t.plan_first, 1);
    const r = await app.api('POST', `/api/tasks/${t.id}/approve-plan`, {});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    v = await repos(run);
    assert.equal(de(v, 'codage')[0].issue, 'fait', JSON.stringify(v.a_toi));
    assert.equal(v.a_toi[0].cle, 'suite');
    await app.api('POST', `/api/pipeline-runs/${run}/stop`);
  });

  test('A-ATOI-05 vérificateur non approuvé, puis approuvé, puis `replay` : le nœud repart et finit', async () => {
    const script = path.join(bin, 'ok.sh');
    fs.writeFileSync(script, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const rv = await app.api('POST', '/api/verifiers', { name: 'atoi-verif', kind: 'commands', commands: [script], timeout_s: 60, run_base: 0, repos: [{ repo_id: repoId, mode: 'worktree' }] });
    assert.equal(rv.status, 200, JSON.stringify(rv.body));
    // Ses commandes changent « d'ailleurs » (comme une synchro) : elles ne tournent pas avant d'avoir été vues ici.
    const autre = path.join(bin, 'ok2.sh');
    fs.writeFileSync(autre, '#!/bin/sh\necho vu\nexit 0\n', { mode: 0o755 });
    app.db.prepare('UPDATE verifier_command SET command = ? WHERE verifier_id = ?').run(autre, rv.body.id);
    const p = await creer([n('verif', 'verification', 1, { verificateurs: ['atoi-verif'], cotes: 'branche', essais: 1 })], fl(['depart', 'fait', 'verif']));
    const run = await lancer(p, entrees(repo.branch));
    let v = await repos(run);
    assert.equal(v.etat, 'a_toi');
    assert.deepEqual([v.a_toi[0].cle, v.a_toi[0].code], ['verif', 'erreur']);
    assert.match(v.a_toi[0].raison, /atoi-verif/);
    assert.equal(app.db.prepare('SELECT COUNT(*) n FROM verification WHERE pipeline_run_id = ?').get(run).n, 0, 'rien n’a tourné');
    const liste = (await app.api('GET', '/api/verifiers')).body;
    const fiche = (liste.verifiers || liste).find((x) => x.id === rv.body.id);
    assert.equal(fiche.approval_pending, true);
    assert.equal((await app.api('POST', `/api/verifiers/${rv.body.id}/approve`, { signature: fiche.approval_signature })).status, 200);
    assert.equal((await app.api('POST', `/api/pipeline-runs/${run}/nodes/verif/replay`)).status, 200);
    v = await repos(run);
    assert.equal(v.etat, 'termine', JSON.stringify(v.a_toi));
    assert.deepEqual(de(v, 'verif').map((x) => x.issue), ['_rejoue', 'vert']);
    assert.deepEqual(de(v, 'verif').map((x) => x.etat), ['rejoue', 'fait']);
  });

  test('A-ATOI-06 A-ATOI-07 `skip` sur un nœud en échec : première issue suivie ; `replay` après correction de son prompt (`PUT …/definition`) : nouveau passage, avec le nouveau prompt', async () => {
    const p = await creer([
      n('codage', 'codage', 1, { mode: 'nouvelle', prompt: 'premier prompt', push: true }),
      n('suite', 'approbation', 2, { texte: 'après le codage' }),
    ], fl(['depart', 'fait', 'codage'], ['codage', 'fait', 'suite']));
    // La branche de départ n'existe pas : la session échoue.
    const run = await lancer(p, entrees(branche(), 'nexiste-pas'));
    let v = await repos(run);
    assert.equal(de(v, 'codage')[0].issue, 'echec');
    assert.equal(v.a_toi[0].code, 'echec');
    // A-ATOI-07 : on corrige le prompt du nœud en échec, puis on le rejoue.
    const def = JSON.parse(JSON.stringify(v.definition));
    def.noeuds.find((x) => x.cle === 'codage').params.prompt = 'prompt corrigé';
    const mod = await app.api('PUT', `/api/pipeline-runs/${run}/definition`, { definition: def });
    assert.equal(mod.status, 200, JSON.stringify(mod.body));
    assert.equal((await app.api('POST', `/api/pipeline-runs/${run}/nodes/codage/replay`)).status, 200);
    v = await repos(run);
    assert.deepEqual(de(v, 'codage').map((x) => [x.tour, x.issue]), [[1, 'echec'], [2, 'echec']], 'la base est toujours absente : il échoue de nouveau');
    assert.equal(de(v, 'codage')[1].params.prompt, 'prompt corrigé');
    assert.equal(app.db.prepare('SELECT COUNT(*) n FROM task WHERE pipeline_run_id = ?').get(run).n, 2, 'un nouveau passage, une nouvelle session ; l’ancienne reste');
    // A-ATOI-06 : passer.
    const r = await app.api('POST', `/api/pipeline-runs/${run}/nodes/codage/skip`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    v = await lire(run);
    assert.deepEqual([de(v, 'codage')[1].issue, de(v, 'codage')[1].etat], ['fait', 'saute']);
    assert.equal(v.a_toi[0].cle, 'suite');
    assert.equal((await app.api('POST', `/api/pipeline-runs/${run}/nodes/codage/skip`)).status, 409, 'rien à passer deux fois');
    await app.api('POST', `/api/pipeline-runs/${run}/stop`);
  });

  test('A-ATOI-08 la session d’un nœud est supprimée à la main : « à toi : l’objet n’existe plus »', async () => {
    const p = await avecQuestions();
    const run = await lancer(p, entrees(branche()));
    let v = await repos(run);
    assert.equal(v.a_toi[0].code, 'question');
    const t = session(run);
    assert.equal((await app.api('DELETE', `/api/tasks/${t.id}`)).status, 200);
    v = await lire(run);
    assert.equal(v.etat, 'a_toi');
    assert.deepEqual([v.a_toi[0].cle, v.a_toi[0].code], ['codage', 'disparu']);
    assert.deepEqual(v.a_toi[0].actions, ['rejouer']);
    await app.api('POST', `/api/pipeline-runs/${run}/stop`);
  });

  test('A-ATOI-10 notification de fin de lancement : une, verte ou « avec échecs »', async () => {
    const depuis = notify.latestId();
    const p = await creer([n('ok', 'approbation', 1, { texte: 'ok ?' })], fl(['depart', 'fait', 'ok']), 'Notifié à la fin');
    const run = await lancer(p, entrees(branche()));
    assert.equal(notifs(depuis, 'pipeline_a_toi').length, 1);
    assert.deepEqual([notifs(depuis, 'pipeline_a_toi')[0].run_id, notifs(depuis, 'pipeline_a_toi')[0].pipeline], [run, 'Notifié à la fin']);
    await app.api('POST', `/api/pipeline-runs/${run}/nodes/ok/answer`, { reponse: 'continuer' });
    await lire(run); await lire(run);
    const fin = notifs(depuis, 'pipeline_done');
    assert.equal(fin.length, 1, 'une seule notification de fin');
    assert.deepEqual([fin[0].run_id, fin[0].outcome], [run, 'vert']);
    // Avec un échec suivi par une flèche.
    const p2 = await creer([
      n('codage', 'codage', 1, { mode: 'nouvelle', prompt: 'x', push: true }),
      n('note', 'sortie', 2, { variante: 'notifier', texte: 'le codage a échoué' }),
    ], fl(['depart', 'fait', 'codage'], ['codage', 'echec', 'note']));
    const d2 = notify.latestId();
    const run2 = await lancer(p2, entrees(branche(), 'nexiste-pas'));
    const v2 = await repos(run2);
    assert.equal(v2.etat, 'termine');
    assert.deepEqual(notifs(d2, 'pipeline_done').map((e) => [e.run_id, e.outcome]), [[run2, 'avec_echecs']]);
  });

  test('A-CTRL-05 redémarrer le serveur au milieu d’un lancement : il reprend où il en était, sans passage en double', async () => {
    const p = await creer([
      n('codage', 'codage', 1, { mode: 'nouvelle', prompt: 'x', push: true }),
      n('suite', 'approbation', 2, { texte: 'fini' }),
    ], fl(['depart', 'fait', 'codage'], ['codage', 'fait', 'suite']));
    const run = await lancer(p, entrees(branche()));
    // Ce que fait le démarrage du serveur : réévaluer chaque lancement non terminé — une fois, deux fois, pendant le job.
    await pipeline.moteur.demarrage();
    await pipeline.moteur.demarrage();
    const v = await repos(run);
    await pipeline.moteur.demarrage();
    assert.deepEqual((await lire(run)).passages.map((x) => `${x.cle}#${x.tour}`), ['depart#1', 'codage#1', 'suite#1']);
    assert.equal(app.db.prepare('SELECT COUNT(*) n FROM task WHERE pipeline_run_id = ?').get(run).n, 1, 'une seule session');
    assert.equal(v.a_toi[0].cle, 'suite');
    await app.api('POST', `/api/pipeline-runs/${run}/stop`);
  });

  describe('A-NRG — non-régression de l’existant', () => {
    test('A-NRG-06 le crochet de fin de job, moteur rendu défaillant exprès : le job finit normalement, son statut est correct', async () => {
      // eslint-disable-next-line global-require
      const file = require('../src/jobs/file');
      let appels = 0;
      file.surFinDeJob(() => { appels += 1; throw new Error('moteur défaillant'); });
      const t = (await app.api('POST', '/api/tasks', { kind: 'code', prompt: 'hors pipeline', targets: [{ repo_id: repoId, branch: branche() }] })).body;
      const job = (await app.api('POST', `/api/tasks/${t.id}/run`)).body;
      await waitForJobs(app.api);
      assert.ok(appels >= 1, 'le crochet a bien été appelé');
      assert.equal(app.db.prepare('SELECT status FROM job WHERE id = ?').get(job.id).status, 'done');
      const apres = (await app.api('GET', `/api/tasks/${t.id}`)).body.task;
      assert.equal(apres.status, 'committed');
      // A-NRG-04 : une session lancée par la fenêtre habituelle n'appartient à aucun lancement.
      assert.equal(app.db.prepare('SELECT pipeline_run_id FROM task WHERE id = ?').get(t.id).pipeline_run_id, null);
      assert.equal(app.db.prepare('SELECT pipeline_run_id FROM job WHERE id = ?').get(job.id).pipeline_run_id, null);
    });

    test('A-NRG-07 `POST /api/jobs/stop` sans argument pendant un lancement : tout s’arrête comme avant ; le lancement passe « à toi : arrêté »', async () => {
      const lent = path.join(bin, 'lent.sh');
      fs.writeFileSync(lent, '#!/bin/sh\nsleep 20\n', { mode: 0o755 });
      const rv = await app.api('POST', '/api/verifiers', { name: 'atoi-lent', kind: 'commands', commands: [lent], timeout_s: 60, run_base: 0, repos: [{ repo_id: repoId, mode: 'worktree' }] });
      assert.equal(rv.status, 200, JSON.stringify(rv.body));
      const p = await creer([n('codage', 'codage', 1, { mode: 'nouvelle', prompt: 'x', push: true }), n('verif', 'verification', 2, { verificateurs: ['atoi-lent'], cotes: 'branche', essais: 1 })],
        fl(['depart', 'fait', 'codage'], ['codage', 'fait', 'verif']));
      const run = await lancer(p, entrees(branche()));
      await attendreServeur(async () => { const v = await lire(run); const x = de(v, 'verif')[0]; return x && x.etat === 'en_cours'; }, 'la vérification tourne', 120000);
      const stop = await app.api('POST', '/api/jobs/stop', {});
      assert.ok([200, 409].includes(stop.status), JSON.stringify(stop.body));
      await waitForJobs(app.api);
      const v = await repos(run);
      // Le Stop global n'arrête pas le lancement lui-même : son nœud attend quelqu'un (rejouer, passer), ou a rendu son issue.
      assert.equal(v.stopped_at, null, 'le lancement n’est pas marqué arrêté par le Stop global');
      assert.equal(v.etat, 'a_toi');
      assert.equal(v.a_toi[0].cle, 'verif');
      assert.equal(app.db.prepare("SELECT COUNT(*) n FROM job WHERE status IN ('queued', 'running')").get().n, 0, 'plus rien ne tourne');
      await app.api('POST', `/api/pipeline-runs/${run}/stop`);
    });

    test('A-NRG-02 `POST /api/tasks/:id/mrs` après la descente de sa logique : mêmes MR, mêmes colonnes, mêmes erreurs', async () => {
      const head = branche();
      const t = (await app.api('POST', '/api/tasks', { kind: 'code', prompt: 'pour une MR', auto_push: true, commit_message: 'feat: par la route', targets: [{ repo_id: repoId, branch: head, base_branch: 'main' }] })).body;
      // Rien de poussé : la route refuse, comme avant.
      const tot = await app.api('POST', `/api/tasks/${t.id}/mrs`, {});
      assert.equal(tot.status, 400);
      await app.api('POST', `/api/tasks/${t.id}/run`);
      await waitForJobs(app.api);
      const r = await app.api('POST', `/api/tasks/${t.id}/mrs`, { squash: true, removeSourceBranch: true });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.deepEqual(r.body.failed, []);
      assert.deepEqual(r.body.created.map((c) => [c.project, typeof c.iid, typeof c.url]), [[projet, 'number', 'string']]);
      const tg = app.db.prepare('SELECT mr_iid, mr_url, mr_target, mr_merged FROM task_target WHERE task_id = ?').get(t.id);
      assert.deepEqual([tg.mr_iid, tg.mr_target, tg.mr_merged], [r.body.created[0].iid, 'main', 0]);
      const surForge = app.state.mrs[projet].find((m) => m.iid === tg.mr_iid);
      assert.equal(surForge.title, 'feat: par la route', 'le titre est le message de commit, sans préfixe de brouillon');
      assert.equal(surForge.source_branch, head);
      // Une seconde fois : plus rien à créer.
      assert.equal((await app.api('POST', `/api/tasks/${t.id}/mrs`, {})).status, 400);
      assert.equal((await app.api('POST', '/api/tasks/999999/mrs', {})).status, 400);
    });

    test('A-NRG-03 U-NOE-10 la validation d’une session : la route et le nœud Codage acceptent et refusent les mêmes entrées', async () => {
      // eslint-disable-next-line global-require
      const { champsDeSession } = require('../src/session/champs');
      // eslint-disable-next-line global-require
      const sessionsHttp = require('../src/app/lib/sessions');
      assert.equal(sessionsHttp.champsDeSession, champsDeSession, 'la couche HTTP appelle la fonction descendue, pas une copie');
      const codage = pipeline.catalogue.declaration('codage');
      const perimetre = (head, base = 'main') => [{ repo_id: repoId, base, head }];
      const cas = [
        { quoi: 'valide', params: { prompt: 'Fais ceci', push: true }, perimetre: perimetre('ai/ok'), ok: true },
        { quoi: 'prompt vide', params: { prompt: '   ', push: true }, perimetre: perimetre('ai/ok'), ok: false },
        { quoi: 'aucun dépôt', params: { prompt: 'x' }, perimetre: [], ok: false },
        { quoi: 'branche de travail absente', params: { prompt: 'x' }, perimetre: perimetre(''), ok: false },
        { quoi: 'branche invalide', params: { prompt: 'x' }, perimetre: perimetre('-rf'), ok: false },
        { quoi: 'même dépôt deux fois', params: { prompt: 'x' }, perimetre: [...perimetre('ai/a'), ...perimetre('ai/b')], ok: false },
        { quoi: 'dépôt inconnu', params: { prompt: 'x' }, perimetre: [{ repo_id: 987654, base: 'main', head: 'ai/x' }], ok: false },
      ];
      for (const c of cas) {
        const corps = codage.corpsDeSession({ perimetre: c.perimetre }, c.params, { libelle: 'test' });
        let parLeNoeud = true;
        try { champsDeSession(corps); } catch { parLeNoeud = false; }
        const parLaRoute = await app.api('POST', '/api/tasks', corps);
        assert.equal(parLeNoeud, c.ok, `nœud — ${c.quoi}`);
        assert.equal(parLaRoute.status === 200, c.ok, `route — ${c.quoi} : ${JSON.stringify(parLaRoute.body).slice(0, 200)}`);
      }
    });

    test('A-NRG-08 Cockpit : sa réponse ne porte rien de neuf, avec ou sans lancement', async () => {
      const r = await app.api('GET', '/api/cockpit');
      assert.equal(r.status, 200);
      // La route du Cockpit n'est pas touchée : aucune rubrique nouvelle, les lancements viennent de leur propre route.
      assert.equal(Object.keys(r.body).some((k) => /pipeline|lancement|run/i.test(k)), false, Object.keys(r.body).join(', '));
      // eslint-disable-next-line global-require
      const source = require('./helpers/sources');
      assert.equal(/pipeline/i.test(source.lireSource('app/routes/cockpit') + source.lireSource('jobs/cockpit')), false);
    });
  });
});
