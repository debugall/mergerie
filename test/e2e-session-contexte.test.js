'use strict';
/* LA JAUGE DU CONTEXTE DE L'AGENT, de bout en bout : un faux `claude` qui parle en `stream-json`, un faux `copilot`
 * qui écrit son journal de session, puis la ligne du projet (et du dossier hors dépôt) qui montre ce que pèse la
 * session d'agent et sa limite — orange au-delà de 70 %. La mesure reste sur ce poste (`local_session`), avec le
 * handle. Un seul `startApp()`. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  startApp, makeRemoteRepo, waitForJobs, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR,
} = require('./helpers/app');

const { dispo } = navigateurDispo();

/* Mergerie INTERROGE le binaire avant de s'en servir (`--version` pour reconnaître le backend, `--help` pour lire ses
   options), depuis le dossier du serveur — ici la racine du dépôt. Un faux agent qui écrit son fichier à chaque appel
   y laissait donc un résidu par lancement : il sort sans rien faire sur ces deux options. */
function binaire(dir, nom, corps) {
  const bin = path.join(dir, nom);
  fs.writeFileSync(bin, `#!/usr/bin/env node\nif (process.argv.includes('--version') || process.argv.includes('--help')) process.exit(0);\nconst fs = require('fs');\nconst path = require('path');\n${corps}\n`, 'utf8');
  fs.chmodSync(bin, 0o755);
  return bin;
}

describe('Jauge du contexte de l’agent', () => {
  let app; let claude; let copilot; let navigateur; let page;
  let n = 0;
  const cibles = async (id) => (await app.api('GET', `/api/tasks/${id}`)).body.task.targets;

  async function sessionCodee() {
    n += 1;
    const r = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, `ctx${n}-`)));
    const repoId = (await app.api('POST', '/api/repos', { url: r.url, project: `grp/ctx${n}` })).body.id;
    const { body: t } = await app.api('POST', '/api/tasks', { kind: 'code', prompt: 'Ajoute un log', targets: [{ repo_id: repoId, branch: `ai/ctx${n}` }] });
    await app.api('POST', `/api/tasks/${t.id}/run`);
    await waitForJobs(app.api, { timeout: 120000 });
    return t;
  }

  before(async () => {
    app = await startApp();
    await app.configure();
    process.env.COPILOT_DRY_RUN = '0';   // le vrai chemin de l'agent : ce sont les faux binaires qui répondent
    const dir = fs.mkdtempSync(path.join(app.dataDir, 'bins-'));
    claude = binaire(dir, 'claude-faux', `
const a = process.argv.slice(2);
const i = a.indexOf('--resume') >= 0 ? a.indexOf('--resume') : a.indexOf('--session-id');
const id = a[i + 1];
fs.writeFileSync('passe-' + Date.now() + '.txt', 'x\\n');
const m = 'claude-haiku-5-5';
const ev = [
  { type: 'system', subtype: 'init', session_id: id, model: m },
  { type: 'assistant', session_id: id, parent_tool_use_id: null, message: { model: m, content: [{ type: 'text', text: 'Fait.' }],
    usage: { input_tokens: 5, cache_read_input_tokens: 40000, cache_creation_input_tokens: 2000, output_tokens: 100 } } },
  { type: 'result', subtype: 'success', session_id: id, result: 'Fait.', modelUsage: { [m]: { contextWindow: 200000 } } },
];
process.stdout.write(ev.map((e) => JSON.stringify(e)).join('\\n') + '\\n');`);
    copilot = binaire(dir, 'copilot-faux', `
const d = path.join(process.env.COPILOT_HOME, 'session-state', 's1');
fs.mkdirSync(d, { recursive: true });
fs.appendFileSync(path.join(d, 'events.jsonl'), JSON.stringify({ type: 'session.usage_record', data: { inputTokens: 150000, maxPromptTokens: 168000, model: 'gpt-5' } }) + '\\n');
fs.writeFileSync('passe-' + Date.now() + '.txt', 'x\\n');
process.stdout.write('Fait.\\n');`);
  });
  after(async () => {
    if (navigateur) await navigateur.close();
    await app.stop();
  });

  let tClaude; let tCopilot;

  test('claude : la ligne porte la taille du dernier tour et la limite du modèle', async () => {
    await app.api('PUT', '/api/config', { agent_bin: claude });
    tClaude = await sessionCodee();
    const [tg] = await cibles(tClaude.id);
    assert.equal(tg.status, 'committed', tg.last_error || '');
    assert.deepEqual([tg.context_tokens, tg.context_limit, tg.context_model], [42105, 200000, 'claude-haiku-5-5']);
    assert.ok(tg.context_at);
    const ligne = app.db.prepare("SELECT context_tokens FROM local_session WHERE scope = 'task_target'").all();
    assert.ok(ligne.some((l) => l.context_tokens === 42105), 'gardée avec le handle, sur ce poste');
    const share = app.db.prepare('PRAGMA table_info(task_target)').all().map((c) => c.name);
    assert.ok(!share.includes('context_tokens'), 'rien dans la table partagée');
  });

  test('copilot : lue dans le journal de session de son home isolé', async () => {
    await app.api('PUT', '/api/config', { agent_bin: copilot });
    tCopilot = await sessionCodee();
    const [tg] = await cibles(tCopilot.id);
    assert.equal(tg.status, 'committed', tg.last_error || '');
    assert.deepEqual([tg.context_tokens, tg.context_limit, tg.context_model], [150000, 168000, 'gpt-5']);
  });

  test('hors dépôt : le dossier porte sa jauge aussi', async () => {
    await app.api('PUT', '/api/config', { agent_bin: claude });
    const dossier = fs.mkdtempSync(path.join(app.dataDir, 'dossier-'));
    const { body: lt } = await app.api('POST', '/api/local-tasks', { prompt: 'Range les imports', dirs: [dossier] });
    await app.api('POST', `/api/local-tasks/${lt.id}/run`);
    await waitForJobs(app.api, { timeout: 120000 });
    const [d] = (await app.api('GET', `/api/local-tasks/${lt.id}`)).body.task.dirs;
    assert.equal(d.context_tokens, 42105, d.last_error || '');
    assert.equal(d.context_limit, 200000);
  });

  describe('à l’écran', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
    test('la jauge dit la taille et la limite, orange passé 70 %', async () => {
      navigateur = await lancerNavigateur();
      page = await navigateur.newPage({ viewport: { width: 1400, height: 1000 } });
      await page.goto(app.base);
      await page.locator('nav button[data-tab="task"]').click();
      const jauge = (id) => page.locator(`#taskList .task-row[data-task="${id}"] .jauge-contexte`);
      await jauge(tClaude.id).waitFor();
      assert.equal((await jauge(tClaude.id).innerText()).trim(), 'contexte 42k / 200k');
      assert.match(await jauge(tClaude.id).getAttribute('title'), /42[\s ,.]?105 tokens sur 200[\s ,.]?000 \(21 %\) — claude-haiku-5-5/);
      assert.ok(!(await jauge(tClaude.id).getAttribute('class')).includes('is-haut'));
      assert.equal((await jauge(tCopilot.id).innerText()).trim(), 'contexte 150k / 168k');
      assert.match(await jauge(tCopilot.id).getAttribute('class'), /is-haut/, '89 % : orange');
    });
  });
});
