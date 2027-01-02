'use strict';
/* A verifier's command: through the shell, in its work tree, with the environment of the program WITHOUT its
   secrets (`commandEnv`) — the commands run code the agent wrote (the branch's tests), which must not reach the
   tokens the agent is denied — plus VERIF_COTE (`base` or `branche`) and GIT_CEILING_DIRECTORIES (its own git
   stops at the work tree and never finds an enclosing repository). A variable a verifier needs is given back by
   name (`env` in verificateurs.json). Past `timeoutS` its whole process group gets
   SIGTERM, then SIGKILL 5 s later. It settles on the command's exit; its group is then killed, so a background
   child cannot outlive it holding its output. `env`: added on top (a throwaway HOME). `stopCurrent`: the launcher's
   SIGTERM. */
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { mask } = require('./journal');

const OUTPUT_MAX = 200000;

// The program's own secrets, and anything named like one: never given to a command unless a verifier names it.
const STRIPPED = new Set(['FORGE_TOKEN', 'JIRA_TOKEN', 'JIRA_EMAIL', 'NOTIF_WEBHOOK', 'GITHUB_TOKEN', 'GH_TOKEN', 'GIT_ASKPASS', 'SSH_ASKPASS']);
const STRIPPED_PREFIXES = ['KIT_GIT_', 'ANTHROPIC_', 'OPENAI_', 'COPILOT_', 'CLAUDE_', 'AWS_', 'VERTEX_', 'AZURE_OPENAI_', 'GOOGLE_APPLICATION_'];
const SECRET_NAME = /TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|PRIVATE_?KEY|WEBHOOK|CREDENTIAL/i;
const isSecretName = (k) => STRIPPED.has(k) || STRIPPED_PREFIXES.some((p) => k.startsWith(p)) || SECRET_NAME.test(k);
/* The environment of a command: the program's, minus the secrets, plus the names `allow` gives back. */
function commandEnv(source = process.env, allow = []) {
  const env = {};
  for (const [k, v] of Object.entries(source)) if (!isSecretName(k) || allow.includes(k)) env[k] = v;
  return env;
}
const KILL_GRACE_MS = 5000;
const EXIT_GRACE_MS = 500;

let running = null;
/* Stops the running command's process group (the launcher's SIGTERM). */
function stopCurrent(signal = 'SIGTERM') {
  if (!running) return;
  try { if (process.platform !== 'win32') process.kill(-running.pid, signal); else running.kill(signal); } catch { try { running.kill(signal); } catch { /* gone */ } }
}

/* One command, through the shell, in `cwd`, with the whole environment plus VERIF_COTE. Past `timeoutS` its whole
   process group gets SIGTERM, then SIGKILL. It settles on the command's exit (a background child that kept its
   output is killed with its group, as for the agent). → { code, output, timedOut } (the output masked, then its last 200 000 characters) */
function runCommand(command, { cwd, timeoutS, side, env: extra = {}, allow = [] }) {
  let ceiling = path.dirname(path.resolve(cwd));
  try { ceiling = fs.realpathSync(ceiling); } catch { /* as is */ }
  const env = { ...commandEnv(process.env, allow), ...extra, VERIF_COTE: side, GIT_CEILING_DIRECTORIES: ceiling };
  return new Promise((resolve) => {
    let out = '';
    let timedOut = false;
    let child;
    // Masked BEFORE it is cut: a token cut at the boundary would otherwise leave its end in clear.
    const keep = (d) => { out += d; if (out.length > OUTPUT_MAX * 2) out = mask(out).slice(-OUTPUT_MAX); };
    try {
      child = spawn(command, { cwd, env, shell: true, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    } catch (e) { resolve({ code: 127, output: e.message, timedOut: false }); return; }
    running = child;
    let killer = null;
    const timer = setTimeout(() => {
      timedOut = true;
      stopCurrent('SIGTERM');
      killer = setTimeout(() => stopCurrent('SIGKILL'), KILL_GRACE_MS);
    }, Math.max(1, timeoutS) * 1000);
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    child.on('error', (e) => { out += e.message; });
    const killGroup = () => { if (process.platform !== 'win32') { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* group already empty */ } } };
    let settled = false;
    const settle = (code) => {
      if (settled) return;
      settled = true;
      killGroup();
      clearTimeout(timer);
      if (killer) clearTimeout(killer);
      running = null;
      resolve({ code: timedOut ? 124 : (code == null ? 1 : code), output: mask(out).slice(-OUTPUT_MAX), timedOut });
    };
    child.on('exit', (code) => {
      killGroup();
      setTimeout(() => { child.stdout.destroy(); child.stderr.destroy(); settle(code); }, EXIT_GRACE_MS);
    });
    child.on('close', (code) => settle(code));
  });
}

module.exports = { runCommand, stopCurrent, commandEnv, isSecretName, OUTPUT_MAX };
