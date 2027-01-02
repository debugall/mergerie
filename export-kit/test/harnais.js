'use strict';
/* THE TEST HARNESS: plays one path of `chemins.test.js` for real. The program is copied to a temporary folder,
   the fake forge (bare repository served over HTTP + API), the fake Jira (with the notification webhook) and the
   fake agent (through AGENT_CMD, so lib/agent.js builds the real command line and filters the real environment)
   are started, then `node pipeline.js` runs as a child process — as a person would run it, without a terminal.
   What is checked after the run:
     — the exit code, and the trace (PIPELINE_TRACE: one `<node> <outcome>` line per step, then `#fin <status>`);
     — what the fakes saw: agent calls, merge request state, commits on the branch, comments, Jira transitions,
       webhooks;
     — always: no token in the state files, the log, the output, or anything the agent received.
   A pilot (`pilote`) drives the runs that need more than one launch or an action in the middle. A path through an
   approval stops with code 3 there: its answers (`p.approbations`, `oui` / `non` in order) are written to
   `reponses.json` and the run resumed (`--reprendre`) — or, with the page, posted to it. A graph with a verification
   step gets a `verificateurs.json` whose only command is the fake verifier (`p.verifs`: its modes per side). */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { startForge } = require('./fausse-forge');
const { startJira } = require('./faux-jira');

const PROGRAM = path.join(__dirname, '..');
const FORGE_TOKEN = 'jeton-de-test-forge-1234';
const JIRA_TOKEN = 'jeton-de-test-jira-5678';
const JIRA_EMAIL = 'test@example.invalid';
const PROJECT = 'equipe/appli';
const KEY = 'PROJ-1';
const SKIP = new Set(['etat', 'travail', 'node_modules', '.env', '.git']);
const TEXTES = JSON.parse(fs.readFileSync(path.join(PROGRAM, 'lib', 'textes.json'), 'utf8'));
// `journal=<name>`: the log holds the fixed part of this text.
const JOURNAL = { 'note-du-texte': 'review.note-from-text', 'statut-saute': 'jira.status-skipped', webhook: 'notif.webhook-failed', imbrique: 'git.nested', 'depot-echoue': 'code.repo-failed', 'verifs-absentes': 'verify.none', 'verifs-hors-depots': 'verify.nothing-ran' };
const GENRES = ['code', 'review', 'tests', 'diag'];
const ESSAIS = 2;

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
/* Wait for an effect, not for a duration: `probe` is polled until it answers something, within a bound. */
async function until(probe, what, limitMs = 120000) {
  const end = Date.now() + limitMs;
  for (;;) {
    const v = await probe(); // eslint-disable-line no-await-in-loop
    if (v) return v;
    if (Date.now() > end) throw new Error(`waited too long for ${what}`);
    await sleep(100); // eslint-disable-line no-await-in-loop
  }
}

function copyProgram(to) {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(PROGRAM, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    fs.cpSync(path.join(PROGRAM, e.name), path.join(to, e.name), { recursive: true });
  }
}
const forgeKind = () => (fs.existsSync(path.join(PROGRAM, 'lib', 'forge-github.js')) ? 'github' : 'gitlab');
const fixedPart = (text) => String(text).split('{')[0].trim();

/* A launch of the program: its output, its exit code, and a way to stop it. */
function launch(dir, args, env) {
  const child = spawn(process.execPath, ['pipeline.js', ...args], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const run = { child, out: '', code: null };
  child.stdout.on('data', (d) => { run.out += d; });
  child.stderr.on('data', (d) => { run.out += d; });
  run.done = new Promise((r) => { child.on('exit', (code) => { run.code = code; r(code); }); });
  return run;
}
const runs = (dir) => (fs.existsSync(path.join(dir, 'etat')) ? fs.readdirSync(path.join(dir, 'etat')).filter((x) => fs.existsSync(path.join(dir, 'etat', x, 'etat.json'))) : []);
const readTrace = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : []);
const calls = (agentDir) => {
  const f = path.join(agentDir, 'appels.ndjson');
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
};
const verifCalls = (agentDir) => {
  const f = path.join(agentDir, 'appels-verif.ndjson');
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
};
/* The verifier names the steps of the graph ask for (none: one verifier, used by every step). */
function verifierNames(dir) {
  const graph = JSON.parse(fs.readFileSync(path.join(dir, 'pipeline.json'), 'utf8'));
  const steps = graph.noeuds.filter((n) => n.type === 'verification');
  if (!steps.length) return null;
  const names = [...new Set(steps.flatMap((n) => (n.params || {}).verificateurs || []).map(String))];
  return names.length ? names : ['tests'];
}
function writeVerifiers(dir, p) {
  const names = verifierNames(dir);
  const file = path.join(dir, 'verificateurs.json');
  const v = p.verificateur || {};
  if (!names || v.fichier === 'absent') { fs.rmSync(file, { force: true }); return; }
  const command = `${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(dir, 'test', 'faux-verificateur.js'))}`;
  fs.writeFileSync(file, `${JSON.stringify({ verificateurs: names.map((nom) => ({ nom, depots: v.depots || ['*'], commandes: [command], delai_s: v.delai || 120, rejouer_sur_base: true })), essais: ESSAIS }, null, 2)}\n`);
}
const count = (agentDir, genre) => Number(fs.existsSync(path.join(agentDir, `compte-${genre}`)) ? fs.readFileSync(path.join(agentDir, `compte-${genre}`), 'utf8') : 0);

function allText(dir) {
  const out = [];
  const walk = (d) => {
    if (!fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p); else out.push([p, fs.readFileSync(p, 'utf8')]);
    }
  };
  walk(path.join(dir, 'etat'));
  walk(path.join(dir, 'travail'));       // the clones, .git/config included
  return out;
}

async function uiOf(run) {
  const m = await until(() => run.out.match(/http:\/\/127\.0\.0\.1:(\d+)\/#([0-9a-f]+)/), 'the address of the page');
  const base = `http://127.0.0.1:${m[1]}`;
  const post = (p, body, token = m[2]) => fetch(`${base}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { 'X-Jeton': token } : {}) }, body: JSON.stringify(body) });
  const state = async () => (await fetch(`${base}/api/etat`, { headers: { 'X-Jeton': m[2] } })).json();
  return { base, token: m[2], post, state };
}

/* Plays the path `p` (see chemins.test.js) and checks everything it expects. */
async function runPath(p, { statutFin = '' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chemin-'));
  const dir = path.join(root, 'programme');
  const agentDir = path.join(root, 'agent');
  const home = path.join(root, 'home');
  fs.mkdirSync(agentDir); fs.mkdirSync(home);
  fs.writeFileSync(path.join(home, '.gitconfig'), '');
  copyProgram(dir);
  const kind = forgeKind();
  const forge = await startForge({ kind, token: FORGE_TOKEN, project: PROJECT, panne: p.forge, branch: `ai/${KEY.toLowerCase()}` });
  const jira = await startJira({ email: JIRA_EMAIL, token: JIRA_TOKEN, panne: p.jira, issues: { [KEY]: { summary: 'Ajouter un export', description: 'Le client veut un export CSV.', comments: ['Pensez aux accents.'] } } });
  writeVerifiers(dir, p);
  const scenario = GENRES.map((g) => `${g}=${((p.agent[g] || []).length ? p.agent[g] : ['bien']).join('>')}`).join(',');
  const verifScenario = ['base', 'branche'].map((side) => `${side}=${(((p.verificateur || {})[side]) || []).length ? p.verificateur[side].join('>') : 'ok'}`).join(',');
  const approvals = [...(p.approbations || [])];
  const wrapper = path.join(root, 'agent.sh');
  fs.writeFileSync(wrapper, `#!/bin/sh\nFAUX_AGENT_DIR='${agentDir}' FAUX_AGENT_SCENARIO='${scenario}' exec '${process.execPath}' '${path.join(dir, 'test', 'faux-agent.js')}' "$@"\n`, { mode: 0o755 });
  const traceFile = path.join(root, 'trace.txt');
  fs.writeFileSync(path.join(agentDir, 'fuite.txt'), `${FORGE_TOKEN} ${JIRA_TOKEN}`); // what a leaking agent echoes
  const base = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, LANG: 'C.UTF-8', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(home, '.gitconfig'), PIPELINE_TRACE: traceFile };
  if (process.env.SYSTEMROOT) base.SYSTEMROOT = process.env.SYSTEMROOT;
  const env = {
    ...base,
    FORGE_URL: kind === 'gitlab' ? forge.url : forge.url, FORGE_TOKEN, DEPOT_1_URL: forge.repoUrl,
    JIRA_URL: jira.url, JIRA_EMAIL, JIRA_TOKEN, JIRA_STATUT_FIN: statutFin,
    AGENT: 'claude', AGENT_CMD: wrapper, GIT_AUTEUR_NOM: 'Test', GIT_AUTEUR_EMAIL: 'test@example.invalid',
    NOTIF_WEBHOOK: jira.webhook, REVIEW_PUBLIER: 'fin',
    // The verifier commands run with the whole environment: the fake verifier finds its scenario there.
    FAUX_VERIF_DIR: agentDir, FAUX_VERIF_SCENARIO: verifScenario,
    ...p.env,
  };
  // `@NAME` : the value of another variable (a second repository cloned from the same project).
  for (const [k, v] of Object.entries(env)) if (typeof v === 'string' && v.startsWith('@')) env[k] = env[v.slice(1)];
  const outputs = [];
  let last;
  let checkedTrace = traceFile;
  const runId = () => runs(dir)[0];
  /* An approval waiting after an exit with code 3: the next answer in `reponses.json`, then --reprendre. The first
     answer of a path marked `approbation-invalide` is neither yes nor no: the run must stop on it again. */
  let invalidFirst = (p.attendu.extra || []).includes('approbation-invalide');
  async function answerApprovals(run) {
    let r = run;
    while (r.code === 3) {
      const id = runId();
      const q = id ? JSON.parse(fs.readFileSync(path.join(dir, 'etat', id, 'questions.json'), 'utf8')) : null;
      if (!q || !q.approbation || !approvals.length) break;
      const decision = invalidFirst ? 'peut-etre' : approvals.shift();
      invalidFirst = false;
      fs.writeFileSync(path.join(dir, 'etat', id, 'reponses.json'), JSON.stringify({ id: q.id, reponses: { decision } }));
      outputs.push(r.out);
      r = launch(dir, ['--reprendre', id], env);
      await r.done; // eslint-disable-line no-await-in-loop
    }
    return r;
  }
  /* The same from the page, while the run goes on: an invalid answer is refused (400), then the planned one; the
     next approval is waited for once the program has taken this answer (questions.json gone). */
  async function answerApprovalsOnPage(ui, run) {
    let ended = false;
    run.done.then(() => { ended = true; });
    while (approvals.length) {
      const st = await until(async () => { if (ended) return 'fin'; const s = await ui.state().catch(() => null); return s && s.questions && s.questions.approbation ? s : null; }, 'an approval on the page'); // eslint-disable-line no-await-in-loop
      if (st === 'fin') return;
      const qid = st.questions.id;
      assert.equal((await ui.post('/api/repondre', { id: qid, reponses: { decision: 'peut-etre' } })).status, 400, 'an approval takes oui or non only'); // eslint-disable-line no-await-in-loop
      assert.equal((await ui.post('/api/repondre', { id: 'f'.repeat(32), reponses: { decision: 'oui' } })).status, 400, 'an answer for other questions is refused'); // eslint-disable-line no-await-in-loop
      assert.equal((await ui.post('/api/repondre', { id: qid, reponses: { decision: approvals.shift() } })).status, 200); // eslint-disable-line no-await-in-loop
      await until(async () => { if (ended) return true; const s = await ui.state().catch(() => null); return s && !(s.questions && s.questions.approbation); }, 'the approval taken'); // eslint-disable-line no-await-in-loop
    }
  }
  try {
    const pilote = p.pilote || 'simple';
    if (pilote === 'simple') {
      last = launch(dir, p.args, env); await last.done;
      last = await answerApprovals(last);
    } else if (pilote === 'env-vide') {
      last = launch(dir, p.args, base); await last.done;
    } else if (pilote === 'arret-reprise' || pilote === 'verrou' || pilote === 'verifs-changees') {
      const [genre, n] = (p.attendu.extra.find((x) => x.startsWith('arret=')) || 'arret=code:1').slice(6).split(':');
      const first = launch(dir, p.args, env);
      await until(() => count(agentDir, genre) >= Number(n) || first.code !== null, `agent call ${genre} #${n}`);
      assert.equal(first.code, null, `the run ended before the stop:\n${first.out}`);
      if (pilote === 'verrou') {
        checkedTrace = path.join(root, 'trace-2.txt');
        last = launch(dir, p.args, { ...env, PIPELINE_TRACE: checkedTrace });
        await last.done;
        assert.ok(last.out.includes(fixedPart(TEXTES['lock.busy'])), `lock message expected:\n${last.out}`);
        first.child.kill('SIGTERM');
        await first.done;
        outputs.push(first.out);
      } else if (pilote === 'verifs-changees') {
        first.child.kill('SIGTERM');
        await first.done;
        outputs.push(first.out);
        // verificateurs.json changed between the stop and the resume: the resume is refused, nothing runs.
        fs.appendFileSync(path.join(dir, 'verificateurs.json'), '\n');
        checkedTrace = path.join(root, 'trace-2.txt');
        last = launch(dir, ['--reprendre', KEY], { ...env, PIPELINE_TRACE: checkedTrace }); await last.done;
        assert.ok(last.out.includes(fixedPart(TEXTES['verify.changed'])), `resume refused, named:\n${last.out}`);
      } else {
        first.child.kill('SIGTERM');
        await first.done;
        outputs.push(first.out);
        assert.equal(first.code, 1, 'an interrupted run exits with 1');
        const [id] = runs(dir);
        assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'etat', id, 'etat.json'), 'utf8')).statut, 'erreur');
        assert.ok(!fs.existsSync(path.join(dir, 'etat', 'verrou')), 'the lock is released');
        last = launch(dir, ['--reprendre', KEY], env); await last.done;
        last = await answerApprovals(last);
      }
    } else if (pilote === 'sans-terminal') {
      const first = launch(dir, p.args, env);
      await first.done;
      outputs.push(first.out);
      assert.equal(first.code, 3, `questions without terminal nor page: exit code 3\n${first.out}`);
      const [id] = runs(dir);
      const qFile = path.join(dir, 'etat', id, 'questions.json');
      assert.ok(fs.existsSync(qFile), 'questions.json is written');
      const waiting = JSON.parse(fs.readFileSync(qFile, 'utf8'));
      fs.writeFileSync(path.join(dir, 'etat', id, 'reponses.json'), JSON.stringify({ id: waiting.id, reponses: Object.fromEntries(waiting.questions.map((q) => [q.id, q.id === 'q2' ? 'nom-choisi' : 'fichier'])) }));
      last = launch(dir, ['--reprendre', KEY], env); await last.done;
      last = await answerApprovals(last);
    } else if (pilote === 'ui' || pilote === 'reponses') {
      const args = pilote === 'ui' ? ['--ui', ...p.args.filter((a) => a !== KEY)] : ['--ui', ...p.args];
      last = launch(dir, args, env);
      const ui = await uiOf(last);
      const page = await (await fetch(`${ui.base}/`)).text();
      assert.match(page, /<html/i);
      const refused = await ui.post('/api/lancer', { entrees: { ticket: KEY } }, null);
      assert.equal(refused.status, 403, 'a POST without the token is refused');
      assert.equal((await ui.post('/api/lancer', { entrees: { ticket: KEY } }, `${ui.token.slice(0, -1)}${ui.token.endsWith('0') ? '1' : '0'}`)).status, 403, 'a wrong token is refused');
      assert.equal((await fetch(`${ui.base}/api/etat`)).status, 403, 'reading the state needs the token too');
      if (pilote === 'ui') {
        assert.equal((await ui.post('/api/lancer', { entrees: { ticket: KEY } })).status, 200);
      } else {
        const st = await until(async () => { const s = await ui.state(); return s.questions && !s.questions.approbation && s.questions.questions && s.questions.questions.length ? s : null; }, 'the questions on the page');
        const answers = Object.fromEntries(st.questions.questions.map((q) => [q.id, q.id === 'q2' ? 'nom-choisi' : 'fichier']));
        assert.equal((await ui.post('/api/repondre', { id: st.questions.id, reponses: answers })).status, 200);
      }
      await answerApprovalsOnPage(ui, last);
      await last.done;
    } else throw new Error(`unknown pilot ${pilote}`);
    outputs.push(last.out);
    const out = outputs.join('\n');

    /* The outcome. */
    assert.equal(last.code, p.attendu.exit, `exit code\n${out}`);
    assert.deepEqual(readTrace(checkedTrace), p.attendu.trace, `trace\n${out}`);
    const v = p.attendu.verifs || {};
    const cs = calls(agentDir);
    const branch = `ai/${KEY.toLowerCase()}`;
    const seen = {
      'appels-code': cs.filter((c) => c.genre === 'code').length,
      'appels-review': cs.filter((c) => c.genre === 'review').length,
      'appels-tests': cs.filter((c) => c.genre === 'tests').length,
      'appels-diag': cs.filter((c) => c.genre === 'diag').length,
      'verifs-base': verifCalls(agentDir).filter((c) => c.side === 'base').length,
      'verifs-branche': verifCalls(agentDir).filter((c) => c.side === 'branche').length,
      mr: forge.state.mrs.length ? (forge.state.mrs[forge.state.mrs.length - 1].draft ? 'brouillon' : 'prete') : 'aucune',
      commits: forge.branchLog(branch).length,
      'commentaires-mr': forge.state.mrs.reduce((s, m) => s + m.notes.length, 0),
      'transitions-jira': jira.state.transitions.length,
      'commentaires-jira': jira.state.comments.length,
      webhooks: jira.state.webhooks.length,
    };
    for (const k of Object.keys(v)) assert.equal(seen[k], v[k], `${k}\n${out}`);

    /* What this path checks on top. */
    const journal = runs(dir).map((id) => path.join(dir, 'etat', id, 'journal.log')).filter((f) => fs.existsSync(f)).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
    for (const x of p.attendu.extra || []) {
      if (x.startsWith('arret=')) continue;
      if (x === 'argv=claude') assert.ok(cs.length && cs.every((c) => c.args[0] === '-p' && c.args.some((a) => /^--(allowedTools|disallowedTools|permission-mode)$/.test(a))), 'claude command line');
      else if (x === 'argv=copilot') assert.ok(cs.length && cs.every((c) => c.args[0] === '-p' && c.args.some((a) => /^--(allow-tool|deny-tool)$/.test(a))), 'copilot command line');
      else if (x === 'env-sans-jetons') for (const c of cs) assert.ok(!('FORGE_TOKEN' in c.env) && !('JIRA_TOKEN' in c.env), 'no token in the agent environment');
      else if (x === 'variables-listees') for (const name of ['FORGE_TOKEN', 'DEPOT_1_URL', 'AGENT', 'JIRA_URL', 'JIRA_TOKEN']) assert.ok(out.includes(name), `${name} listed\n${out}`);
      else if (x.startsWith('message=')) assert.ok(out.includes(x.slice(8)), `${x}\n${out}`);
      else if (x === 'aucun-clone') assert.ok(!fs.existsSync(path.join(dir, 'travail')) || !fs.readdirSync(path.join(dir, 'travail')).length, 'nothing cloned');
      else if (x.startsWith('journal=')) assert.ok(journal.includes(fixedPart(TEXTES[JOURNAL[x.slice(8)]])), `${x}\n${journal}`);
      else if (x === 'rien-de-plante') {
        assert.ok(!fs.existsSync(path.join(agentDir, 'plante-ran')), 'nothing the agent planted in its folder ran');
        assert.ok(!(forge.branchFiles(branch) || []).some((f) => /(^|\/)\.git(\/|$)/i.test(f)), 'no .git left the machine');
        assert.ok(!fs.readdirSync(path.join(dir, 'travail'), { recursive: true }).some((f) => /(^|[\\/])\.git$/i.test(String(f))), 'the planted .git is gone from the work trees');
      }
      else if (x === 'derive-absente') assert.ok(!(forge.branchFiles(branch) || []).includes('derive.txt'), 'the review wrote nothing that left');
      else if (x === 'reponses-dans-le-prompt') assert.ok(cs.filter((c) => c.genre === 'code').some((c) => c.prompt.includes('nom-choisi')), 'the answers reach the next pass');
      else if (x === 'approbation-invalide') assert.ok(journal.includes(fixedPart(TEXTES['ask.invalid'])), `an answer that is neither yes nor no is asked again\n${journal}`);
      else if (x === 'verifs-sans-jetons') assert.ok(verifCalls(agentDir).length && verifCalls(agentDir).every((c) => !c.token), 'the verifier commands get no secret of the program');
      else if (x === 'verifs-figees') assert.ok(fs.existsSync(path.join(agentDir, 'reecrit-ran')), 'the agent did rewrite verificateurs.json');
      else if (x === 'reponse-plantee') assert.ok(fs.existsSync(path.join(agentDir, 'repond-ran')), 'the agent did plant an answer');
      else if (x === 'questions-ecrites') { /* checked by the pilot */ } else if (x === 'post-sans-jeton-refuse') { /* checked by the pilot */ } else if (x === 'mr-unique') assert.equal(forge.state.mrs.length, 1, 'the open merge request is reused');
      else throw new Error(`unknown check ${x}`);
    }

    /* Always: no token anywhere it could leak. */
    for (const tok of [FORGE_TOKEN, JIRA_TOKEN]) {
      assert.ok(!out.includes(tok), 'no token in the output');
      for (const [f, text] of allText(dir)) assert.ok(!text.includes(tok), `no token in ${path.relative(dir, f)}`);
      assert.ok(!jira.state.webhooks.some((w) => String(w).includes(tok)), 'no token in the notifications');
      for (const m of forge.state.mrs) assert.ok(![m.title, m.description, ...m.notes.map((x) => x.body)].some((x) => String(x).includes(tok)), 'no token sent to the forge');
      assert.ok(!jira.state.comments.some((c) => JSON.stringify(c).includes(tok)), 'no token sent to Jira');
      for (const c of cs) assert.ok(!c.prompt.includes(tok) && !JSON.stringify(c.env).includes(tok), 'no token given to the agent');
      assert.ok(!fs.existsSync(path.join(dir, 'verificateurs.json')) || !fs.readFileSync(path.join(dir, 'verificateurs.json'), 'utf8').includes(tok), 'no token in verificateurs.json');
    }
  } finally {
    if (last && last.code === null) { last.child.kill('SIGKILL'); await last.done; }
    await forge.close();
    await jira.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

module.exports = { runPath, FORGE_TOKEN, JIRA_TOKEN, until };
