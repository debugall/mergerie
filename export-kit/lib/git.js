'use strict';
/* git, for the clones of `travail/`. The token NEVER goes into `.git/config` nor into a URL: git asks for it
   through GIT_ASKPASS, a small script written in the run folder that prints the value read from the
   environment, and GIT_TERMINAL_PROMPT=0 forbids any interactive prompt. Commit identity: `-c user.name=…
   -c user.email=…` when GIT_AUTEUR_* are set, the machine's git configuration otherwise. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const cfgModule = require('./config');
const { mask } = require('./journal');
const { t } = require('./textes');

let askpass = null;
/* The askpass: a small Node script (no secret in it: it reads the variables), written per network command.
   It parses git's prompt strictly — `Username for '<url>': ` / `Password for '<url>': ` — takes the authority of an
   http(s) URL, refuses more than one `@`, and answers only when the host equals KIT_GIT_HOST exactly (FORGE_URL's
   host). Anything else gets an empty answer, so a remote pointed elsewhere never receives the token. */
const ASKPASS_JS = `'use strict';
const q = process.argv[2] || '';
const m = /^(Username|Password) for '([^']*)': ?$/.exec(q);
function host(url) {
  const u = /^https?:\\/\\/([^/?#]*)/i.exec(url);
  if (!u) return null;
  const parts = u[1].split('@');
  return parts.length > 2 ? null : parts[parts.length - 1].toLowerCase();
}
const want = String(process.env.KIT_GIT_HOST || '').toLowerCase();
const ok = m && want && host(m[2]) === want;
process.stdout.write(\`\${ok ? (m[1] === 'Username' ? process.env.KIT_GIT_USER || '' : process.env.FORGE_TOKEN || '') : ''}\\n\`);
`;
/* The helper is written FRESH for each network command, in a new private temporary folder (exclusive creation,
   then an lstat check that both files are regular), and deleted when the command ends: nothing the agent could
   have written during a pass is ever executed with the token. */
function writeAskpass(dir) {
  const js = path.join(dir, 'askpass.js');
  const sq = (x) => `'${String(x).replace(/'/g, "'\\''")}'`;
  const wrapper = path.join(dir, process.platform === 'win32' ? 'askpass.cmd' : 'askpass.sh');
  fs.writeFileSync(js, ASKPASS_JS, { mode: 0o600, flag: 'wx' });
  fs.writeFileSync(wrapper, process.platform === 'win32' ? `@"${process.execPath}" "${js}" %1\r\n` : `#!/bin/sh\nexec ${sq(process.execPath)} ${sq(js)} "$1"\n`, { mode: 0o700, flag: 'wx' });
  for (const f of [js, wrapper]) if (!fs.lstatSync(f).isFile()) throw new Error(`askpass: ${f} is not a regular file`);
  return wrapper;
}
let gitUserName = '';
/* Kept for the run's start: records the user name git sends with the token (the helper itself is per command). */
function prepareAskpass(dir, gitUser) {
  askpass = true;
  gitUserName = gitUser;
  process.env.KIT_GIT_USER = gitUser;
}
const hostOf = (url) => { try { return new URL(url).host; } catch { return ''; } };

/* The agent writes in the clone: it could plant a hook, an fsmonitor, a credential helper or a rewrite of the
   remote URL in `.git/config`, that our next git command would run or follow. So:
   — every command runs with hooks, fsmonitor, the `ext::` transport and signing programs turned off;
   — git gets a whitelisted environment (never JIRA_TOKEN); FORGE_TOKEN and the askpass only reach the network
     commands (clone, fetch, push), which also reset credential helpers;
   — before EVERY command in a clone, `guardClone` checks `.git` and rewrites its config to a neutral one: no
     planted filter, textconv, diff driver, include or `url.*.insteadOf` survives to the next command;
   — `git diff` runs with `--no-ext-diff --no-textconv`; the askpass answers only for the forge host. */
const SAFE = ['-c', `core.hooksPath=${os.devNull}`, '-c', 'core.fsmonitor=false', '-c', 'protocol.ext.allow=never',
  '-c', 'commit.gpgSign=false', '-c', 'tag.gpgSign=false', '-c', 'safe.bareRepository=explicit',
  // Nested repositories and submodules are never entered (a planted one would bring its own config).
  '-c', 'submodule.recurse=false', '-c', 'diff.ignoreSubmodules=all', '-c', 'fetch.recurseSubmodules=false', '-c', 'push.recurseSubmodules=no'];
const NETWORK_SAFE = ['-c', 'credential.helper=', '-c', 'core.sshCommand=ssh'];
const NETWORK = new Set(['clone', 'fetch', 'push', 'ls-remote']);
const ENV_KEEP = ['PATH', 'HOME', 'USERPROFILE', 'LANG', 'TMPDIR', 'TEMP', 'TMP', 'SYSTEMROOT', 'COMSPEC', 'APPDATA', 'LOCALAPPDATA',
  'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'GIT_SSL_CAINFO', 'SSL_CERT_FILE', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy', 'KIT_GIT_USER'];

function gitEnv(network, source = process.env) {
  const env = { GIT_TERMINAL_PROMPT: '0' };
  for (const [k, v] of Object.entries(source)) if (ENV_KEEP.includes(k) || k.startsWith('LC_')) env[k] = v;
  if (network) {
    if (source.FORGE_TOKEN) env.FORGE_TOKEN = source.FORGE_TOKEN;
    env.KIT_GIT_HOST = hostOf(cfgModule.config.forgeUrl);
  }
  return env;
}
const isNetwork = (args) => NETWORK.has(args.find((a) => !a.startsWith('-') && !a.includes('=')) || '');
/* A command in a clone is pinned to it (`--git-dir`, `--work-tree`): git never discovers a parent repository. */
const argsFor = (args, cwd = null) => [...(cwd ? [`--git-dir=${path.join(cwd, '.git')}`, `--work-tree=${cwd}`] : []),
  ...SAFE, ...(isNetwork(args) ? NETWORK_SAFE : []), ...args];

function run(args, { cwd, allowFail = false } = {}) {
  const network = isNetwork(args);
  const env = gitEnv(network);
  let helperDir = null;
  // Fail closed: a command with a folder runs only in a guarded clone (a missing `.git` is refused, not skipped).
  try {
    if (cwd) resetConfig(cwd);
    if (network && askpass) {
      helperDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-askpass-'));
      env.GIT_ASKPASS = writeAskpass(helperDir);
      env.KIT_GIT_USER = gitUserName;
    }
  } catch (e) {
    if (helperDir) fs.rmSync(helperDir, { recursive: true, force: true });
    return Promise.reject(e);
  }
  const cleanup = () => { if (helperDir) fs.rmSync(helperDir, { recursive: true, force: true }); };
  return new Promise((resolve, reject) => {
    const child = spawn('git', argsFor(args, cwd), { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    child.on('close', cleanup);
    child.on('error', cleanup);
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => reject(new Error(mask(e.message))));
    child.on('close', (code) => {
      if (code === 0 || allowFail) resolve({ code, out, err });
      else reject(Object.assign(new Error(mask(t('git.failed', { args: args.slice(0, 2).join(' '), detail: mask((err || out).trim()).slice(-500) }))), { code: 'GIT', exitCode: code }));
    });
  });
}

const CORE_KEEP = ['repositoryformatversion', 'filemode', 'bare', 'logallrefupdates', 'ignorecase', 'precomposeunicode', 'symlinks', 'autocrlf'];
const refuse = (dir, why) => Object.assign(new Error(mask(t('git.failed', { args: 'guard', detail: `${dir}: ${why}` }))), { code: 'GIT' });
/* Before EVERY git command in a clone (so right after each agent pass too), synchronously, without running git:
   `.git` must be a real directory and `.git/config` a regular file (no symlink, no `gitdir:` pointer), no
   `commondir`; `config.worktree` is removed; `.git/config` is rewritten to what a fresh clone holds — origin at
   the configured URL and a few neutral `core.*` keys. Filters, textconv and diff drivers, `include`,
   `url.*.insteadOf`, credential helpers, `core.attributesFile`, `extensions.worktreeConfig`: all come from config
   and are gone. Only `extensions.objectFormat` is kept (a sha256 clone needs it). */
function guardClone(dir, url) {
  const gitDir = path.join(dir, '.git');
  let st = null;
  try { st = fs.lstatSync(gitDir); } catch { throw refuse(dir, '.git is missing'); }
  if (!st.isDirectory()) throw refuse(dir, '.git is not a directory');
  if (fs.existsSync(path.join(gitDir, 'commondir'))) throw refuse(dir, '.git/commondir');
  const file = path.join(gitDir, 'config');
  const cst = fs.lstatSync(file);
  if (!cst.isFile()) throw refuse(dir, '.git/config is not a regular file');
  fs.rmSync(path.join(gitDir, 'config.worktree'), { force: true });
  let section = '';
  let origin = '';
  const core = [];
  const ext = [];
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const l = raw.trim();
    const sec = l.match(/^\[\s*([A-Za-z.-]+)(?:\s+"([^"]*)")?\s*\]/);
    if (sec) { section = `${sec[1].toLowerCase()}${sec[2] != null ? `"${sec[2]}` : ''}`; continue; }
    const kv = l.match(/^([A-Za-z][A-Za-z0-9-]*)\s*=\s*([A-Za-z0-9_./:@+-]*)\s*$/);
    if (!kv) continue;
    const key = kv[1].toLowerCase();
    if (section === 'core' && CORE_KEEP.includes(key)) core.push(`\t${key} = ${kv[2]}`);
    if (section === 'extensions' && key === 'objectformat' && /^sha(1|256)$/.test(kv[2])) ext.push(`\tobjectformat = ${kv[2]}`);
    if (section === 'remote"origin' && key === 'url' && !origin) origin = kv[2];
  }
  const target = String(url || origin).replace(/["\\\r\n]/g, '');
  fs.writeFileSync(file, `[core]\n${core.join('\n')}\n${ext.length ? `[extensions]\n${ext.join('\n')}\n` : ''}[remote "origin"]\n\turl = ${target}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`);
}
const urlFor = (dir) => (cfgModule.config.repos.find((r) => path.resolve(absDir(r)) === path.resolve(dir)) || {}).url;
const resetConfig = (dir, url) => guardClone(dir, url || urlFor(dir));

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
    await run(['fetch', '--no-recurse-submodules', 'origin', '--prune'], { cwd: dir });
    return dir;
  }
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  await onConfigLock(() => run(['clone', '--no-recurse-submodules', repo.url, dir]));
  return dir;
}

async function isClean(dir) { return !(await run(['status', '--porcelain', '--ignore-submodules=dirty'], { cwd: dir })).out.trim(); }
/* Any `.git` entry below the clone's root (a nested repository, a submodule's pointer) left by an agent pass:
   refused, named — `git add` would record it, `git clean` does not remove it. Symlinks are not followed. */
function nestedRepos(dir) {
  const found = [];
  const walk = (d, rel) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      // `.GIT`, `.git.`, `.git ` and the 8.3 short name `GIT~1` all reach the same folder on some file systems.
      if (/^(\.git[. ]*|git~\d+)$/i.test(e.name)) { if (rel) found.push(r); continue; }
      if (e.isDirectory() && !e.isSymbolicLink()) walk(path.join(d, e.name), r);
    }
  };
  walk(dir, '');
  return found;
}
function refuseNested(dir) {
  const found = nestedRepos(dir);
  if (found.length) throw Object.assign(new Error(t('git.nested', { dir: path.basename(dir), paths: found.slice(0, 5).join(', ') })), { code: 'GIT' });
}
async function discardChanges(dir) {
  await run(['reset', '--hard', '-q'], { cwd: dir });
  await run(['clean', '-ffdq'], { cwd: dir }); // -ff: a nested repository left by an agent goes too
}
async function checkoutNew(dir, branch, base) { await run(['checkout', '-q', '-B', branch, `origin/${base}`], { cwd: dir }); }
async function checkout(dir, branch) { await run(['checkout', '-q', branch], { cwd: dir }); }

function identityArgs() {
  const cfg = cfgModule.config;
  return [...(cfg.gitAuthorName ? ['-c', `user.name=${cfg.gitAuthorName}`] : []), ...(cfg.gitAuthorEmail ? ['-c', `user.email=${cfg.gitAuthorEmail}`] : [])];
}
/* `git add -A` then commit. Returns the new sha, or null when there was nothing to commit. */
/* Mode 160000 = a gitlink (a submodule entry): refused whatever it is named — the backstop behind the scan of
   nested `.git` folders. `range`: the staged changes by default, or a commit range. */
async function refuseGitlinks(dir, range = ['--cached']) {
  const raw = (await run(['diff', '--raw', '--no-abbrev', '--ignore-submodules=none', ...range], { cwd: dir })).out;
  const links = raw.split('\n').filter((l) => /^:\d{6} 160000 /.test(l) || /^:160000 \d{6} /.test(l)).map((l) => l.split('\t').pop());
  if (links.length) throw Object.assign(new Error(t('git.nested', { dir: path.basename(dir), paths: links.slice(0, 5).join(', ') })), { code: 'GIT' });
}
/* Back to `sha`, tracked and untracked changes dropped (a nested repository too). */
async function resetTo(dir, sha) {
  await run(['reset', '--hard', '-q', sha], { cwd: dir });
  await run(['clean', '-ffdq'], { cwd: dir });
}
/* `start`: HEAD before the agent's passes. Commits the agent made itself are folded back (`reset --soft`), so the
   program makes the only commit, and every change goes through the index check below. */
async function commitAll(dir, message, start = null) {
  if (start) await run(['reset', '--soft', '-q', start], { cwd: dir });
  await run(['add', '-A'], { cwd: dir });
  try { await refuseGitlinks(dir); } catch (e) { await discardChanges(dir); throw e; }
  const staged = await run(['diff', '--cached', '--quiet'], { cwd: dir, allowFail: true });
  if (staged.code === 0) return null;
  await run([...identityArgs(), 'commit', '-q', '-m', message], { cwd: dir });
  return (await run(['rev-parse', 'HEAD'], { cwd: dir })).out.trim();
}
async function head(dir) { return (await run(['rev-parse', 'HEAD'], { cwd: dir })).out.trim(); }
// Never --force: a branch that moved on the forge is a refusal, said as such.
/* `base`: the whole range pushed is checked for gitlinks, commits included (not only the index). */
async function push(dir, branch, base = null) {
  if (base) await refuseGitlinks(dir, [`origin/${base}...${branch}`]);
  await run(['push', 'origin', `${branch}:refs/heads/${branch}`], { cwd: dir });
}
/* The review diff shows a gitlink change (`--submodule=short`, overriding the global `diff.ignoreSubmodules=all`),
   and the range is refused outright when it holds one. */
async function diff(dir, base, branch) {
  await refuseGitlinks(dir, [`origin/${base}...${branch}`]);
  return (await run(['diff', '--no-ext-diff', '--no-textconv', '--submodule=short', '--ignore-submodules=dirty', `origin/${base}...${branch}`], { cwd: dir })).out;
}
async function version() { try { return (await run(['--version'])).out.trim(); } catch { return null; } }

module.exports = { prepareAskpass, writeAskpass, refuseGitlinks, resetTo, run, gitEnv, argsFor, resetConfig, guardClone, nestedRepos, refuseNested, SAFE, ASKPASS_JS, ensureClone, isClean, discardChanges, checkoutNew, checkout, commitAll, head, push, diff, version, absDir, onConfigLock };
