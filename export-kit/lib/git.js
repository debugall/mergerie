'use strict';
/* git, for the clones of `travail/`. The token NEVER goes into `.git/config` nor into a URL: git asks for it
   through GIT_ASKPASS, a small script written in the run folder that prints the value read from the
   environment, and GIT_TERMINAL_PROMPT=0 forbids any interactive prompt. Commit identity: `-c user.name=…
   -c user.email=…` when GIT_AUTEUR_* are set, the machine's git configuration otherwise. */
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const cfgModule = require('./config');
const { mask } = require('./journal');
const { t } = require('./textes');

let askpass = null;
/* Written once per run, in `etat/<id>/`: it holds no secret, only the name of the variable to print. */
function prepareAskpass(dir, gitUser) {
  fs.mkdirSync(dir, { recursive: true });
  if (process.platform === 'win32') {
    askpass = path.join(dir, 'askpass.cmd');
    fs.writeFileSync(askpass, '@echo off\r\nset "q=%~1"\r\nif /i "%q:~0,8%"=="Username" (echo %KIT_GIT_USER%) else (echo %FORGE_TOKEN%)\r\n');
  } else {
    askpass = path.join(dir, 'askpass.sh');
    fs.writeFileSync(askpass, '#!/bin/sh\ncase "$1" in\n  Username*) printf "%s\\n" "$KIT_GIT_USER" ;;\n  *) printf "%s\\n" "$FORGE_TOKEN" ;;\nesac\n', { mode: 0o700 });
  }
  process.env.KIT_GIT_USER = gitUser;
}

function gitEnv() {
  return { ...process.env, GIT_TERMINAL_PROMPT: '0', ...(askpass ? { GIT_ASKPASS: askpass } : {}) };
}

function run(args, { cwd, allowFail = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, { cwd, env: gitEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => reject(new Error(mask(e.message))));
    child.on('close', (code) => {
      if (code === 0 || allowFail) resolve({ code, out, err });
      else reject(Object.assign(new Error(mask(t('git.failed', { args: args.slice(0, 2).join(' '), detail: (err || out).trim().slice(-500) }))), { code: 'GIT', exitCode: code }));
    });
  });
}

/* A git killed while writing its config leaves `config.lock`: retry a few times (kept from the tested original). */
async function onConfigLock(fn) {
  for (let i = 0; ; i += 1) {
    try { return await fn(); } catch (e) { // eslint-disable-line no-await-in-loop
      if (i >= 5 || !/could not lock config file/i.test(String(e && e.message))) throw e;
      await new Promise((r) => { setTimeout(r, 120 * (i + 1)); }); // eslint-disable-line no-await-in-loop
    }
  }
}

const absDir = (repo) => path.join(cfgModule.ROOT, repo.dir);

/* Clone if absent, fetch otherwise. */
async function ensureClone(repo) {
  const dir = absDir(repo);
  if (fs.existsSync(path.join(dir, '.git'))) {
    await run(['fetch', 'origin', '--prune'], { cwd: dir });
    return dir;
  }
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  await onConfigLock(() => run(['clone', repo.url, dir]));
  return dir;
}

async function isClean(dir) { return !(await run(['status', '--porcelain'], { cwd: dir })).out.trim(); }
async function discardChanges(dir) {
  await run(['reset', '--hard', '-q'], { cwd: dir });
  await run(['clean', '-fdq'], { cwd: dir });
}
async function checkoutNew(dir, branch, base) { await run(['checkout', '-q', '-B', branch, `origin/${base}`], { cwd: dir }); }
async function checkout(dir, branch) { await run(['checkout', '-q', branch], { cwd: dir }); }

function identityArgs() {
  const cfg = cfgModule.config;
  return [...(cfg.gitAuthorName ? ['-c', `user.name=${cfg.gitAuthorName}`] : []), ...(cfg.gitAuthorEmail ? ['-c', `user.email=${cfg.gitAuthorEmail}`] : [])];
}
/* `git add -A` then commit. Returns the new sha, or null when there was nothing to commit. */
async function commitAll(dir, message) {
  await run(['add', '-A'], { cwd: dir });
  const staged = await run(['diff', '--cached', '--quiet'], { cwd: dir, allowFail: true });
  if (staged.code === 0) return null;
  await run([...identityArgs(), 'commit', '-q', '-m', message], { cwd: dir });
  return (await run(['rev-parse', 'HEAD'], { cwd: dir })).out.trim();
}
async function head(dir) { return (await run(['rev-parse', 'HEAD'], { cwd: dir })).out.trim(); }
// Never --force: a branch that moved on the forge is a refusal, said as such.
async function push(dir, branch) { await run(['push', '-u', 'origin', branch], { cwd: dir }); }
async function diff(dir, base, branch) { return (await run(['diff', `origin/${base}...${branch}`], { cwd: dir })).out; }
async function version() { try { return (await run(['--version'])).out.trim(); } catch { return null; } }

module.exports = { prepareAskpass, run, ensureClone, isClean, discardChanges, checkoutNew, checkout, commitAll, head, push, diff, version, absDir, onConfigLock };
