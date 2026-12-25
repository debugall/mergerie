'use strict';
/* UN SUIVI QUI N'EST QU'UNE QUESTION. L'agent répond sans toucher à un fichier : ce n'est pas un échec. La session
 * et son dossier restent « terminés », la frise ne montre aucun échec, et la réponse est la passe du suivi. Un faux
 * `claude` écrit un fichier à la première passe (session neuve) et répond seulement en reprise (le suivi).
 * Un seul `startApp()`. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { startApp, waitForJobs } = require('./helpers/app');

/* Mergerie INTERROGE le binaire avant de s'en servir (`--version` pour reconnaître le backend, `--help` pour lire ses
   options), depuis le dossier du serveur — ici la racine du dépôt. Un faux agent qui écrit son fichier à chaque appel
   y laissait donc un résidu par lancement : il sort sans rien faire sur ces deux options. */
function binaire(dir, nom, corps) {
  const bin = path.join(dir, nom);
  fs.writeFileSync(bin, `#!/usr/bin/env node\nif (process.argv.includes('--version') || process.argv.includes('--help')) process.exit(0);\nconst fs = require('fs');\n${corps}\n`, 'utf8');
  fs.chmodSync(bin, 0o755);
  return bin;
}
const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });

describe('Hors dépôt : un suivi qui ne modifie rien', () => {
  let app;
  before(async () => {
    app = await startApp();
    await app.configure();
    process.env.COPILOT_DRY_RUN = '0';
    const dir = fs.mkdtempSync(path.join(app.dataDir, 'bins-'));
    const claude = binaire(dir, 'claude-faux', `
const a = process.argv.slice(2);
const reprise = a.indexOf('--resume') >= 0;
const id = a[(reprise ? a.indexOf('--resume') : a.indexOf('--session-id')) + 1];
const texte = reprise ? 'Oui : la fonction est appelée depuis le contrôleur. Rien à modifier.' : 'Fait.';
// Première passe : un fichier dans le dossier courant, et dans chaque dossier ajouté (session commune).
const ajoutes = a.flatMap((x, k) => (x === '--add-dir' ? [a[k + 1]] : []));
if (!reprise) for (const d of ajoutes.length ? ajoutes : ['.']) fs.writeFileSync(d + '/fait-' + Date.now() + '.txt', 'x\\n');
const ev = [
  { type: 'system', subtype: 'init', session_id: id, model: 'm' },
  { type: 'assistant', session_id: id, parent_tool_use_id: null, message: { model: 'm', content: [{ type: 'text', text: texte }] } },
  { type: 'result', subtype: 'success', session_id: id, result: texte },
];
process.stdout.write(ev.map((e) => JSON.stringify(e)).join('\\n') + '\\n');`);
    await app.api('PUT', '/api/config', { agent_bin: claude });
  });
  after(async () => { await app.stop(); });

  async function scenario(corps) {
    const { body: lt } = await app.api('POST', '/api/local-tasks', corps);
    await app.api('POST', `/api/local-tasks/${lt.id}/run`);
    await waitForJobs(app.api, { timeout: 120000 });
    let t = (await app.api('GET', `/api/local-tasks/${lt.id}`)).body.task;
    assert.equal(t.status, 'done', t.last_error || t.dirs[0].last_error || '');
    const r = await app.api('POST', `/api/local-tasks/${lt.id}/followup`, { instruction: 'Est-ce que cette fonction est appelée ailleurs ?' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    await waitForJobs(app.api, { timeout: 120000 });
    t = (await app.api('GET', `/api/local-tasks/${lt.id}`)).body.task;
    const job = app.db.prepare("SELECT status, message FROM job WHERE target_kind = 'local' AND target_id = ? ORDER BY id DESC LIMIT 1").get(lt.id);
    return { t, job };
  }

  test('dossier sans git', async () => {
    const dossier = fs.mkdtempSync(path.join(app.dataDir, 'dossier-'));
    const { t, job } = await scenario({ prompt: 'Range les imports', dirs: [dossier] });
    assert.equal(job.status, 'done', job.message || '');
    assert.equal(t.status, 'done', t.last_error || '');
    assert.equal(t.dirs[0].status, 'done', t.dirs[0].last_error || '');
    assert.ok(!(t.frise || t.workflow || { etapes: [] }).etapes?.some?.((e) => e.etat === 'echec'));
  });

  test('dépôt git avec une branche de travail', async () => {
    const depot = fs.mkdtempSync(path.join(app.dataDir, 'depot-'));
    git(depot, ['init', '-q', '-b', 'main']);
    fs.writeFileSync(path.join(depot, 'a.txt'), 'a\n');
    git(depot, ['add', '.']); git(depot, ['commit', '-qm', 'init']);
    const { t, job } = await scenario({ prompt: 'Range les imports', dirs: [depot], branch: 'feature/q' });
    assert.equal(job.status, 'done', job.message || '');
    assert.equal(t.status, 'done', t.last_error || '');
    assert.equal(t.dirs[0].status, 'done', t.dirs[0].last_error || '');
  });

  // Deux dépôts, un agent chacun (session NON commune) : chaque dossier reste « terminé ».
  test('deux dépôts, un agent chacun', async () => {
    const depots = [1, 2].map((k) => {
      const d = fs.mkdtempSync(path.join(app.dataDir, `separe${k}-`));
      git(d, ['init', '-q', '-b', 'main']);
      fs.writeFileSync(path.join(d, 'a.txt'), 'a\n');
      git(d, ['add', '.']); git(d, ['commit', '-qm', 'init']);
      return d;
    });
    const { t, job } = await scenario({ prompt: 'Range les imports', dirs: depots, branch: 'feature/separe' });
    assert.ok(!t.commune);
    assert.equal(job.status, 'done', job.message || '');
    assert.equal(t.status, 'done', t.last_error || '');
    assert.deepEqual(t.dirs.map((d) => [d.status, d.last_error || null, d.followup_failed || null, d.git_status]),
      [['done', null, null, 'unchanged'], ['done', null, null, 'unchanged']]);
  });

  /* Un seul agent pour deux dépôts (session commune) : la passe commune qui ne touche aucun dossier levait
     « aucun dossier modifié », suivi compris — la session passait en erreur pour une simple question. */
  test('session commune sur deux dépôts', async () => {
    const depots = [1, 2].map((k) => {
      const d = fs.mkdtempSync(path.join(app.dataDir, `commun${k}-`));
      git(d, ['init', '-q', '-b', 'main']);
      fs.writeFileSync(path.join(d, 'a.txt'), 'a\n');
      git(d, ['add', '.']); git(d, ['commit', '-qm', 'init']);
      return d;
    });
    const { t, job } = await scenario({ prompt: 'Range les imports', dirs: depots, commune: true, branch: 'feature/commune' });
    assert.equal(t.commune, 1);
    assert.equal(job.status, 'done', job.message || '');
    assert.equal(t.status, 'done', t.last_error || '');
    assert.deepEqual(t.dirs.map((d) => [d.status, d.last_error || null, d.followup_failed || null]), [['done', null, null], ['done', null, null]]);
    // Rien de neuf à commiter : comme une passe séparée sans effet, plus rien à publier.
    assert.deepEqual(t.dirs.map((d) => d.git_status), ['unchanged', 'unchanged']);
    // Le premier passage, lui, avait bien commité sur la branche de la session.
    for (const d of depots) assert.match(git(d, ['log', '--oneline', 'feature/commune']), /\n.+/);
  });
});
