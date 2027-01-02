'use strict';
/* L'AGENT QUI SE COMPORTE MAL — la review et la session de codage face au faux agent scénarisé.
 *
 * Partout ailleurs, l'agent des tests est le dry-run : il répond toujours, au bon format, par un raccourci
 * qui ne lance aucun processus. Ici le serveur lance un VRAI binaire (`helpers/faux-agent.js`), par le
 * chemin de production (politique, environnement, délai, code de sortie), et ce binaire rejoue les écarts
 * d'un vrai CLI : bloc tronqué, oublié, au nonce d'un autre run, JSON cassé, prose interminable, rien de
 * modifié, sortie vide, délai dépassé, code de sortie 1. On prouve ce que Mergerie en fait :
 *   - une review ratée ne fait jamais passer de constat pour corrigé, ni une MR pour relue sans rapport ;
 *   - une session ratée s'arrête en erreur lisible, sans commit, et l'agent tué ne survit pas au délai ;
 *   - une question bien posée arrête la session, et la réponse la fait reprendre. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { startApp, poserIdentiteGit, attendreServeur } = require('./helpers/app');
const { creerFauxAgent } = require('./helpers/faux-agent');

describe('Faux agent scénarisé — review et session face à un agent qui se comporte mal', () => {
  let app; let faux; let repoId; let mrId; let distant;
  const git = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'pipe' }).toString().trim();

  before(async () => {
    app = await startApp();
    distant = fs.mkdtempSync(path.join(os.tmpdir(), 'faux-agent-depot-'));
    git(distant, 'init', '-q', '-b', 'main');
    poserIdentiteGit(distant);
    fs.writeFileSync(path.join(distant, 'a.txt'), 'base\n');
    fs.writeFileSync(path.join(distant, 'b.txt'), 'base\n');
    fs.writeFileSync(path.join(distant, 'c.txt'), 'jamais touché par la MR\n');
    git(distant, 'add', '-A'); git(distant, 'commit', '-qm', 'base');
    git(distant, 'checkout', '-q', '-b', 'feat');
    fs.writeFileSync(path.join(distant, 'a.txt'), 'tete\n');
    fs.writeFileSync(path.join(distant, 'b.txt'), 'tete\n');
    git(distant, 'add', '-A'); git(distant, 'commit', '-qm', 'tete');
    const head = git(distant, 'rev-parse', 'HEAD');
    git(distant, 'checkout', '-q', 'main');
    await app.configure({ review_explain: '0' });
    repoId = (await app.api('POST', '/api/repos', { project: 'grp/faux', url: distant })).body.id;
    app.state.projects = [{ id: 1, path_with_namespace: 'grp/faux', http_url_to_repo: distant }];
    app.state.mrs['grp/faux'] = [{
      iid: 7, title: 'Tête', state: 'opened', source_branch: 'feat', target_branch: 'main',
      web_url: 'http://x/7', sha: head, created_at: new Date().toISOString(), author: { name: 'A' },
    }];
    await app.api('POST', '/api/discover');
    mrId = (await app.api('GET', '/api/mrs')).body.find((m) => m.iid === 7).id;
    // Le vrai chemin de l'agent (serveur en processus) ; un délai court, lu de l'environnement (le réglage a un plancher).
    process.env.COPILOT_DRY_RUN = '0';
    process.env.AGENT_TIMEOUT_MS = '2500';
    faux = creerFauxAgent(fs.mkdtempSync(path.join(app.dataDir, 'faux-agent-')));
    assert.equal((await app.api('PUT', '/api/config', { agent_bin: faux.bin })).status, 200);
  });
  after(async () => {
    delete process.env.AGENT_TIMEOUT_MS;
    if (app) await app.stop();
  });

  const calme = () => attendreServeur(async () => {
    const { body } = await app.api('GET', '/api/status');
    return !body.running && !body.queued;
  }, 'la file est vide', 90000);
  const versionCourante = () => (app.db.prepare('SELECT MAX(version) v FROM review_version WHERE mr_id = ?').get(mrId) || {}).v || 0;
  const constats = (version) => app.db.prepare('SELECT fingerprint, status FROM finding WHERE mr_id = ? AND version = ? ORDER BY fingerprint').all(mrId, version);
  const mr = () => app.db.prepare('SELECT * FROM mr WHERE id = ?').get(mrId);
  const rapport = () => fs.readFileSync(app.db.prepare('SELECT md_path FROM review WHERE mr_id = ?').get(mrId).md_path, 'utf8');
  async function reviewer(scenario) {
    faux.jouer(scenario);
    const r = await app.api('POST', `/api/mrs/${mrId}/review`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    await calme();
    return mr();
  }

  describe('la review', () => {
    test('l’agent bien luné : le vrai chemin est pris, constats relevés puis contrôlés', async () => {
      const m = await reviewer('bien');
      assert.equal(m.status, 'reviewed');
      assert.equal(m.last_error, null);
      const appels = faux.appels();
      assert.deepEqual([...new Set(appels.map((a) => a.genre))].sort(), ['controle', 'review'], 'review, contrôle, puis révision');
      assert.ok(appels.every((a) => a.args.includes('-p')), 'lancé tel quel, `-p <prompt>` (backend non reconnu)');
      const v = versionCourante();
      assert.deepEqual(constats(v).map((c) => c.status), ['new', 'new'], 'un constat par fichier du diff');
      assert.equal(app.db.prepare('SELECT findings_check FROM review_version WHERE mr_id = ? AND version = ?').get(mrId, v).findings_check, 'verified');
    });

    for (const mode of ['sans-balise', 'tronque', 'mauvais-nonce']) {
      test(`un rapport ${mode} : aucun constat ne passe pour corrigé, ils sont repris tels quels`, async () => {
        const avant = versionCourante();
        const ouverts = constats(avant).filter((c) => c.status !== 'resolved').map((c) => c.fingerprint);
        assert.ok(ouverts.length, 'des constats ouverts avant la passe');
        const m = await reviewer(`review=${mode},*=bien`);
        assert.equal(m.last_error, null, 'le rapport reste enregistré : il est lisible');
        const v = versionCourante();
        assert.equal(v, avant + 1);
        const apres = constats(v);
        assert.deepEqual(apres.map((c) => c.fingerprint), ouverts.sort());
        assert.ok(!apres.some((c) => ['resolved', 'disappeared'].includes(c.status)), JSON.stringify(apres));
        const agr = app.db.prepare('SELECT n_resolved, n_disappeared FROM review_version WHERE mr_id = ? AND version = ?').get(mrId, v);
        assert.deepEqual([agr.n_resolved, agr.n_disappeared], [null, null], 'pas d’agrégats inventés');
      });
    }

    for (const mode of ['fin-envers', 'fin-repetee']) {
      test(`un bloc complet mais mal refermé (${mode}), à la review comme au contrôle : lu, les constats persistent, contrôlés`, async () => {
        await reviewer(mode);
        const v = versionCourante();
        assert.deepEqual(constats(v).map((c) => c.status), ['persistent', 'persistent']);
        assert.equal(app.db.prepare('SELECT findings_check FROM review_version WHERE mr_id = ? AND version = ?').get(mrId, v).findings_check, 'verified');
      });
    }

    test('les précisions de l’équipe sur les gravités partent à la review, au contrôle et à la réécriture ; vides, rien', async () => {
      const texte = 'Un test manquant est majeur, $& {list}.';
      const prompts = async () => { faux.oublier(); await reviewer('bien'); return faux.appels().map((x) => `${x.prompt}${x.fin || ''}`); };
      assert.ok((await prompts()).every((p) => !p.includes('Précisions de l’équipe')));
      assert.equal((await app.api('PUT', '/api/config', { review_severity_notes: `  ${texte}\n` })).status, 200);
      assert.equal((await app.api('GET', '/api/config')).body.review_severity_notes, texte);
      const avec = await prompts();
      assert.equal(avec.length, 3, 'review, contrôle, réécriture');
      assert.ok(avec.every((p) => p.includes(texte)), 'le texte tel qu’il est écrit, dans les trois');
      await app.api('PUT', '/api/config', { review_severity_notes: '' });
    });

    test('un agent bavard : le bloc au bon nonce est lu, pas celui d’un autre run, et les constats persistent', async () => {
      await reviewer('review=bavard,*=bien');
      const apres = constats(versionCourante());
      assert.equal(apres.length, 2);
      assert.ok(apres.every((c) => c.status === 'persistent'), JSON.stringify(apres));
    });

    test('un contrôleur au bloc tronqué : le brouillon est gardé, marqué non vérifié, ses constats aussi', async () => {
      await reviewer('controle=tronque,*=bien');
      const v = versionCourante();
      assert.equal(app.db.prepare('SELECT findings_check FROM review_version WHERE mr_id = ? AND version = ?').get(mrId, v).findings_check, 'unverified');
      assert.equal(constats(v).length, 2);
      assert.match(rapport(), /non vérifié|not verified/);
    });

    /* LA RÉÉCRITURE APRÈS CONTRÔLE QUI OUVRE LE BLOC DE CONSTATS SANS LE FERMER (vu avec un modèle local) : la garde ne
       regardait que l'ouverture, et le bloc tronqué se lisait « tout a été réfuté » — les constats confirmés sortaient
       du suivi, une injection SQL bloquante comprise. Comme un bloc absent : le brouillon est gardé, non vérifié. */
    test('une réécriture au bloc de constats tronqué : le brouillon est gardé, non vérifié, ses constats aussi', async () => {
      await reviewer('review=bien>tronque,*=bien');
      const v = versionCourante();
      assert.equal(app.db.prepare('SELECT findings_check FROM review_version WHERE mr_id = ? AND version = ?').get(mrId, v).findings_check, 'unverified');
      assert.equal(constats(v).length, 2, 'les constats confirmés restent suivis');
      assert.ok(!constats(v).some((c) => ['resolved', 'disappeared'].includes(c.status)), JSON.stringify(constats(v)));
    });

    test('un contrôleur en code de sortie 1 : même repli, la review n’échoue pas', async () => {
      const m = await reviewer('controle=code-1,*=bien');
      assert.equal(m.last_error, null);
      assert.equal(app.db.prepare('SELECT findings_check FROM review_version WHERE mr_id = ? AND version = ?').get(mrId, versionCourante()).findings_check, 'unverified');
    });

    test('une sortie vide n’est pas un rapport : erreur sur la MR, aucune version, le rapport précédent reste', async () => {
      const avant = versionCourante();
      const texte = rapport();
      const m = await reviewer('vide');
      assert.match(m.last_error || '', /aucun rapport|no report/);
      assert.equal(versionCourante(), avant);
      assert.equal(rapport(), texte);
    });

    test('un code de sortie 1 : l’erreur cite stderr et le binaire lancé, pas « copilot »', async () => {
      const m = await reviewer('code-1');
      assert.match(m.last_error, /quota dépassé \(erreur simulée\)/);
      assert.match(m.last_error, /faux-agent/);
      assert.doesNotMatch(m.last_error.split('\n')[0], /^copilot/);
    });

    test('un agent qui ne rend pas la main : tué au délai, l’erreur le dit, aucun processus ne survit', async () => {
      const avant = versionCourante();
      const m = await reviewer('delai');
      assert.match(m.last_error, /délai dépassé|timed out/);
      assert.equal(versionCourante(), avant);
      let restants = '';
      try { restants = execFileSync('pgrep', ['-f', faux.bin], { stdio: 'pipe' }).toString().trim(); } catch { /* aucun : pgrep sort en 1 */ }
      assert.equal(restants, '', 'le faux agent a été tué');
    });

    /* Le contrôleur CONFIRME un défaut réel hors de la MR : c'est l'application qui le marque, d'après le diff
       de toute la MR, et la révision l'apprend. */
    test('un constat vrai sur un fichier hors de la MR : confirmé, mais marqué hors diff dans le rapport', async () => {
      faux.oublier();
      const m = await reviewer('hors-diff');
      assert.equal(m.last_error, null);
      const v = versionCourante();
      const ligne = app.db.prepare('SELECT findings_check, findings_check_detail FROM review_version WHERE mr_id = ? AND version = ?').get(mrId, v);
      assert.equal(ligne.findings_check, 'verified');
      const items = JSON.parse(ligne.findings_check_detail).items;
      assert.deepEqual(items.map((i) => [i.file, i.verdict, i.hors_diff === true]),
        [['a.txt', 'confirmed', false], ['b.txt', 'confirmed', false], ['c.txt', 'confirmed', true]]);
      assert.match(rapport(), /Hors diff — à titre d'information[^\n]*\n\n- `c\.txt:1`/);
      assert.ok(!app.db.prepare('SELECT file FROM finding WHERE mr_id = ? AND version = ?').all(mrId, v).some((f) => f.file === 'c.txt'), 'pas dans la liste suivie');
      const correction = require('../src/review/converge').promptCorrection(require('../src/data/config').getConfig(), mr(), rapport());
      assert.match(correction, /Ne les corrige pas[^]*- c\.txt:1/, 'la convergence ne le corrige pas');
      const revision = faux.appels().filter((a) => a.genre === 'review').pop();
      assert.match(revision.prompt || JSON.stringify(revision), /hors diff\] c\.txt/, 'la révision sait lequel sort de la note');
    });
  });

  describe('la session de codage', () => {
    let seq = 0;
    async function session(scenario, extra = {}) {
      faux.jouer(scenario);
      seq += 1;
      const t = (await app.api('POST', '/api/tasks', {
        kind: 'code', prompt: `Demande ${seq}`, ask_questions: true, targets: [{ repo_id: repoId, branch: `ai/faux-${seq}` }], ...extra,
      })).body;
      const r = await app.api('POST', `/api/tasks/${t.id}/run`, {});
      assert.equal(r.status, 200, JSON.stringify(r.body));
      await calme();
      return {
        id: t.id,
        task: app.db.prepare('SELECT status, last_error FROM task WHERE id = ?').get(t.id),
        cible: app.db.prepare('SELECT id, status, last_error, commit_sha, questions_json FROM task_target WHERE task_id = ?').get(t.id),
      };
    }

    test('l’agent bien luné : il modifie le dépôt, la session commite', async () => {
      const s = await session('bien');
      assert.equal(s.cible.status, 'committed', s.cible.last_error);
      assert.ok(s.cible.commit_sha);
    });

    test('une question bien posée : la session attend ; la réponse la fait reprendre et commiter', async () => {
      const s = await session('question');
      assert.equal(s.cible.status, 'needs_input');
      const qs = JSON.parse(s.cible.questions_json);
      assert.equal(qs[0].question, 'Quel port écouter ?');
      assert.deepEqual(qs[0].options.map((o) => o.value), ['8080', '9090']);
      faux.jouer('bien');
      const r = await app.api('POST', `/api/tasks/${s.id}/targets/${s.cible.id}/answer`, { answers: { q1: '8080' } });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      await calme();
      const apres = app.db.prepare('SELECT status, commit_sha FROM task_target WHERE id = ?').get(s.cible.id);
      assert.equal(apres.status, 'committed');
      assert.ok(apres.commit_sha);
      const reprise = faux.appels().at(-1);
      assert.match(reprise.prompt, /8080/, 'la réponse est transmise à l’agent');
    });

    /* UN COPILOT EN ÉVÉNEMENTS (`--output-format json`) : le « Retour de l'IA » ne garde que sa réponse finale — ni son
       message intermédiaire, ni ses lignes d'outil, qui restent au journal. Un Copilot sans l'option reste en texte. */
    test('Copilot en événements : le retour de l’IA ne garde que la réponse finale', async () => {
      faux.seFaireCopilot({ version: '1.0.0', options: ['--deny-tool', '--allow-tool', "--output-format <format>  Output format: 'text' (default) or 'json'"] });
      const lien = faux.installerEnPaquet({ version: '1.0.0' });
      try {
        assert.equal((await app.api('PUT', '/api/config', { agent_bin: lien })).status, 200);
        const s = await session('bien');
        assert.equal(s.cible.status, 'committed', s.cible.last_error);
        const args = faux.appels().at(-1).args;
        assert.equal(args[args.indexOf('--output-format') + 1], 'json', `demandé en événements : ${args.join(' ')}`);
        const retour = (await app.api('GET', `/api/tasks/${s.id}/targets/${s.cible.id}/output`)).body.output;
        assert.equal(retour.trim(), '# Fait\n\nRien d’ambigu (faux agent).');
        const journal = app.db.prepare('SELECT text FROM job_log WHERE job_id = (SELECT MAX(id) FROM job) ORDER BY id').all().map((r) => r.text).join('\n');
        assert.match(journal, /message intermédiaire[\s\S]*» Shell ls/, 'le journal, lui, garde tout');
      } finally {
        for (const f of ['version', 'aide']) fs.rmSync(path.join(faux.dir, f), { force: true });
        assert.equal((await app.api('PUT', '/api/config', { agent_bin: faux.bin })).status, 200);
      }
    });

    // Sans modification du dépôt, rien n'est commité ; l'erreur est lisible (pas de pile en tête) et nomme la cause.
    const ECHECS = {
      'json-invalide': /aucun fichier|no file/i,
      tronque: /aucun fichier|no file/i,
      'sans-commit': /aucun fichier|no file/i,
      vide: /Aucun changement|No change/i,
      'code-1': /quota dépassé \(erreur simulée\)/,
      delai: /délai dépassé|timed out/,
    };
    for (const [mode, motif] of Object.entries(ECHECS)) {
      test(`un agent ${mode} : la session s’arrête en erreur lisible, sans commit`, async () => {
        const s = await session(mode);
        assert.equal(s.cible.status, 'error');
        assert.equal(s.cible.commit_sha, null);
        assert.equal(s.cible.questions_json, null, 'aucune question inventée');
        assert.match(s.cible.last_error, motif);
        assert.doesNotMatch(s.cible.last_error, /\n\s+at /, 'pas de pile dans l’erreur du projet');
        assert.equal(s.task.status, 'error');
      });
    }
  });
});
