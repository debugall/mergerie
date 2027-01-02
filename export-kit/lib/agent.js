'use strict';
/* Running the agent: one entry point, `runAgent({ flavor, cwd, prompt, timeoutS })` → `{ code, output, timedOut }`.
   — `flavor`: `write` (coding) or `read` (review). The command line restricts the tools accordingly (table in
     README.md); AGENT_ARGS is appended at the END, to widen what the agent may do.
   — The prompt goes as an argument of `-p`, with `spawn` and no shell. Beyond 100 000 characters it is written
     to a file of the run folder, and the argument becomes a one-line instruction to read it.
   — The environment is a WHITE LIST: FORGE_TOKEN and JIRA_TOKEN are never handed to the agent.
   — Past the time limit the process gets SIGTERM, then SIGKILL 5 s later; the pass is a failure. */
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const cfgModule = require('./config');
const { t } = require('./textes');

const PROMPT_MAX_ARG = 100000;
const EXIT_GRACE_MS = 500;
// USER / LOGNAME: claude on macOS finds its login in the keychain by the account name; without them, « Not logged in ».
const COMMON_ENV = ['PATH', 'HOME', 'USERPROFILE', 'USER', 'LOGNAME', 'USERNAME', 'LANG', 'TMPDIR', 'TEMP', 'TMP', 'SHELL', 'TERM', 'SYSTEMROOT', 'SystemRoot', 'COMSPEC', 'APPDATA', 'LOCALAPPDATA'];
const PREFIXES = { claude: ['ANTHROPIC_', 'CLAUDE_', 'AWS_', 'VERTEX_'], copilot: ['COPILOT_', 'GH_', 'GITHUB_'] };
const NEVER = new Set(['FORGE_TOKEN', 'JIRA_TOKEN']);

const CLAUDE_READ = ['--permission-mode', 'default', '--allowedTools', 'Read,Glob,Grep',
  '--disallowedTools', 'Bash,Edit,Write,MultiEdit,WebFetch,WebSearch'];
const CLAUDE_WRITE = ['--permission-mode', 'acceptEdits', '--allowedTools', 'Read,Edit,Write,MultiEdit,Glob,Grep,Bash',
  '--disallowedTools', 'WebFetch,WebSearch,Bash(git push:*),Bash(git remote:*),Bash(git config:*),Bash(curl:*),Bash(wget:*)'];
const COPILOT_READ = ['--deny-tool', 'write', '--deny-tool', 'shell(*)'];
const COPILOT_WRITE = ['--allow-tool', 'write', '--allow-tool', 'shell(*)', '--deny-tool', 'shell(git push*)', '--deny-tool', 'shell(git remote*)',
  '--deny-tool', 'shell(git config*)', '--deny-tool', 'shell(curl*)', '--deny-tool', 'shell(wget*)'];

/* The program's own `.env`, `etat/` and `verificateurs.json` are denied to claude's FILE tools by path (`//` = an absolute path in its
   permission rules), in both flavors. This does NOT confine Bash: in the write flavor `cat .env` still works, and
   Copilot CLI has no per-path rule. The agent can read what its user can read; only a separate account or an OS
   sandbox really protects these files (README). */
function protectedPaths(root = cfgModule.ROOT) {
  const r = `/${path.resolve(root).replace(/\\/g, '/').replace(/^\/+/, '')}`;
  return [`${r}/.env`, `${r}/etat/**`, `${r}/verificateurs.json`];
}
// One argument per rule (the option takes several values): a folder name with a space stays one rule. Read and Edit
// only: `Edit(path)` covers every file-editing tool, and claude refuses to start (exit 1) on a `Write(path)` rule.
const claudeDeny = (root) => protectedPaths(root).flatMap((p) => [`Read(/${p})`, `Edit(/${p})`]);

function buildArgs({ agent, flavor, prompt, extra = [], root = cfgModule.ROOT }) {
  if (agent === 'copilot') return ['-p', prompt, ...(flavor === 'read' ? COPILOT_READ : COPILOT_WRITE), ...extra];
  const base = flavor === 'read' ? CLAUDE_READ : CLAUDE_WRITE;
  const i = base.indexOf('--disallowedTools');
  const table = [...base.slice(0, i + 2), ...claudeDeny(root), ...base.slice(i + 2)];
  return ['-p', prompt, ...table, ...extra];
}

function agentEnv(agent, source = process.env) {
  const prefixes = PREFIXES[agent] || [];
  const env = {};
  for (const [k, v] of Object.entries(source)) {
    if (NEVER.has(k)) continue;
    if (COMMON_ENV.includes(k) || k.startsWith('LC_') || prefixes.some((p) => k.startsWith(p))) env[k] = v;
  }
  return env;
}

let current = null;
/* Stop the running agent (SIGTERM on the launcher, or a time limit): its whole process group, for as long as the
   run is unresolved — even when the leader has already exited and a background child still holds its output.
   A process group is containment of the ordinary case, not a sandbox: a child that calls setsid leaves it. */
function stopCurrent(signal = 'SIGTERM') {
  if (!current) return;
  try { if (process.platform !== 'win32') process.kill(-current.pid, signal); else current.kill(signal); } catch { try { current.kill(signal); } catch { /* gone */ } }
}

/* git run by the agent from its folder stops at that folder: it never discovers an enclosing repository (the
   program's own folder kept under git, a home directory repository…). */
function ceiling(cwd) {
  if (!cwd) return {};
  try { return { GIT_CEILING_DIRECTORIES: fs.realpathSync(path.dirname(path.resolve(cwd))) }; } catch { return { GIT_CEILING_DIRECTORIES: path.dirname(path.resolve(cwd)) }; }
}

function runAgent({ flavor, cwd, prompt, timeoutS, promptDir }) {
  const cfg = cfgModule.config;
  let arg = String(prompt);
  if (arg.length > PROMPT_MAX_ARG && promptDir) {
    fs.mkdirSync(promptDir, { recursive: true });
    const file = path.join(promptDir, `prompt-${Date.now()}.md`);
    fs.writeFileSync(file, arg);
    arg = t('prompt.read-file', { file });
  }
  const args = buildArgs({ agent: cfg.agent, flavor, prompt: arg, extra: cfg.agentArgs });
  const limit = (timeoutS || cfg.agentTimeoutS) * 1000;
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let timedOut = false;
    let child;
    try {
      child = spawn(cfg.agentCmd, args, { cwd, env: { ...agentEnv(cfg.agent), ...ceiling(cwd) }, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    } catch (e) {
      resolve({ code: 127, output: '', error: e.message, timedOut: false });
      return;
    }
    current = child;
    let killer = null;
    const timer = setTimeout(() => {
      timedOut = true;
      stopCurrent('SIGTERM');
      killer = setTimeout(() => stopCurrent('SIGKILL'), 5000);
    }, limit);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => { err += e.message; });
    const killGroup = () => { if (process.platform !== 'win32') { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* group already empty */ } } };
    let settled = false;
    const settle = (code) => {
      if (settled) return;
      settled = true;
      killGroup();
      clearTimeout(timer);
      if (killer) clearTimeout(killer);
      current = null;
      resolve({ code: timedOut ? 124 : (code == null ? 1 : code), output: out, error: err, timedOut });
    };
    // The pass settles on the agent's own exit, not on 'close': a background child that inherited its output
    // would keep 'close' from firing. After exit: its group is signalled, a short grace lets the output drain,
    // then the pipes are destroyed and the run resolves, once.
    child.on('exit', (code) => {
      killGroup();
      setTimeout(() => { child.stdout.destroy(); child.stderr.destroy(); settle(code); }, EXIT_GRACE_MS);
    });
    child.on('close', (code) => settle(code));
  });
}

/* `<AGENT_CMD> --version`: is the binary there at all? */
function version() {
  const cfg = cfgModule.config;
  return new Promise((resolve) => {
    let out = '';
    let child;
    try { child = spawn(cfg.agentCmd, ['--version'], { env: agentEnv(cfg.agent), stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { resolve({ ok: false, error: e.message }); return; }
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('error', (e) => resolve({ ok: false, error: e.code === 'ENOENT' ? 'ENOENT' : e.message }));
    child.on('close', (code) => resolve({ ok: code === 0, output: out.trim(), code }));
  });
}

module.exports = { ceiling, runAgent, buildArgs, agentEnv, version, stopCurrent, protectedPaths, PROMPT_MAX_ARG };
