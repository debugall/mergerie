'use strict';
/* git, for the work trees of `travail/`. THE AGENT NEVER SEES A REPOSITORY: each work tree `travail/<dir>` holds
   files only; its git metadata is a repository the program owns, in `etat/depots/`, that the agent is never pointed
   at. Every command runs with `--git-dir=<that repository> --work-tree=<the work tree>`, so whatever the agent
   plants in its folder — a `.git` with hooks, config, refs, an index, replace objects — is never read by our
   commands (and a `.git` at the root of the work tree is deleted before each one). The token NEVER goes into a
   config nor into a URL: git asks for it through GIT_ASKPASS (below), and GIT_TERMINAL_PROMPT=0 forbids any
   prompt. Commit identity: `-c user.name=… -c user.email=…` when GIT_AUTEUR_* are set, the machine's otherwise. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const cfgModule = require('./config');
const { mask } = require('./journal');
const { t } = require('./textes');
const etat = require('./etat');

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

/* What still applies to the program's own repository (defence in depth): hooks, fsmonitor, the `ext::` transport,
   signing programs and submodule recursion off; replace objects ignored; a whitelisted environment (never
   JIRA_TOKEN), FORGE_TOKEN and the askpass only for clone/fetch/push; `git diff` without external drivers. */
const SAFE = ['-c', `core.hooksPath=${os.devNull}`, '-c', 'core.fsmonitor=false', '-c', 'protocol.ext.allow=never',
  '-c', 'commit.gpgSign=false', '-c', 'tag.gpgSign=false', '-c', 'safe.bareRepository=explicit',
  // Nested repositories and submodules are never entered (a planted one would bring its own config).
  '-c', 'submodule.recurse=false', '-c', 'diff.ignoreSubmodules=all', '-c', 'fetch.recurseSubmodules=false', '-c', 'push.recurseSubmodules=no'];
const NETWORK_SAFE = ['-c', 'credential.helper=', '-c', 'core.sshCommand=ssh'];
const NETWORK = new Set(['clone', 'fetch', 'push', 'ls-remote']);
const ENV_KEEP = ['PATH', 'HOME', 'USERPROFILE', 'LANG', 'TMPDIR', 'TEMP', 'TMP', 'SYSTEMROOT', 'COMSPEC', 'APPDATA', 'LOCALAPPDATA',
  'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'GIT_SSL_CAINFO', 'SSL_CERT_FILE', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy', 'KIT_GIT_USER'];

function gitEnv(network, source = process.env) {
  const env = { GIT_TERMINAL_PROMPT: '0', GIT_NO_REPLACE_OBJECTS: '1' };
  for (const [k, v] of Object.entries(source)) if (ENV_KEEP.includes(k) || k.startsWith('LC_')) env[k] = v;
  if (network) {
    if (source.FORGE_TOKEN) env.FORGE_TOKEN = source.FORGE_TOKEN;
    env.KIT_GIT_HOST = hostOf(cfgModule.config.forgeUrl);
  }
  return env;
}
const isNetwork = (args) => NETWORK.has(args.find((a) => !a.startsWith('-') && !a.includes('=')) || '');
/* The program's repository of a work tree: outside it, in the state folder, named after it. */
function gitDirFor(workTree) {
  const abs = path.resolve(workTree);
  const h = require('node:crypto').createHash('sha256').update(abs).digest('hex').slice(0, 12); // eslint-disable-line global-require
  return path.join(etat.stateDir(), 'depots', `${path.basename(abs)}-${h}.git`);
}
/* A command with a folder is pinned: the program's repository, that folder as work tree; git never discovers. */
const argsFor = (args, cwd = null) => [...(cwd ? [`--git-dir=${gitDirFor(cwd)}`, `--work-tree=${path.resolve(cwd)}`] : []),
  ...SAFE, ...(isNetwork(args) ? NETWORK_SAFE : []), ...args];

function run(args, { cwd, allowFail = false } = {}) {
  const network = isNetwork(args);
  const env = gitEnv(network);
  let helperDir = null;
  // Fail closed: a command with a folder runs only with the program's repository of that folder.
  try {
    if (cwd) guardWorkTree(cwd);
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

const CORE_KEEP = ['repositoryformatversion', 'filemode', 'logallrefupdates', 'ignorecase', 'precomposeunicode', 'symlinks', 'autocrlf'];
const refuse = (dir, why) => Object.assign(new Error(mask(t('git.failed', { args: 'guard', detail: `${dir}: ${why}` }))), { code: 'GIT' });
/* Before every command on a work tree, synchronously: the program's repository must exist (a real directory —
   otherwise refused, never guessed), its config is rewritten to a neutral one (origin at the configured URL), and
   a `.git` the agent created at the root of its folder is deleted. */
/* The program's own folder, resolved ONCE when this module loads — at program start, before any agent runs — so
   a `travail` later replaced by a symlink cannot move the anchor. Tests set another one. */
let programRoot = null;
let programReal = null;
function setProgramRoot(dir) { programRoot = dir ? path.resolve(dir) : null; programReal = dir ? fs.realpathSync(dir) : null; }
setProgramRoot(cfgModule.ROOT);
const lexists = (f) => { try { fs.lstatSync(f); return true; } catch { return false; } };
/* The work tree must be where the program put it: a real directory (no symlink) whose real path is its expected
   path under `<program>/travail`, itself a real directory at `realpath(<program>)/travail`. Checked before anything
   is deleted or any git runs. `mustExist`: false while it is being created (its parent is then checked). */
function checkWorkTree(workTree, { mustExist = true } = {}) {
  const root = path.join(programRoot, 'travail');
  fs.mkdirSync(root, { recursive: true });
  const rs = fs.lstatSync(root);
  if (!rs.isDirectory() || rs.isSymbolicLink()) throw refuse(workTree, 'travail/ is not a real directory');
  if (fs.realpathSync(root) !== path.join(programReal, 'travail')) throw refuse(workTree, 'travail/ resolves elsewhere');
  const rel = path.relative(root, path.resolve(workTree));
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw refuse(workTree, 'not under travail/');
  const realRoot = path.join(programReal, 'travail');
  let target = path.resolve(workTree);
  let expected = path.join(realRoot, rel);
  if (!lexists(target)) {
    if (mustExist) throw refuse(workTree, 'the work tree is missing');
    target = path.dirname(target);
    expected = path.dirname(expected);
    if (!lexists(target)) return;
  }
  const st = fs.lstatSync(target);
  if (!st.isDirectory() || st.isSymbolicLink()) throw refuse(workTree, 'the work tree is not a real directory');
  if (fs.realpathSync(target) !== expected) throw refuse(workTree, 'the work tree resolves elsewhere');
}
function guardWorkTree(workTree, url) {
  checkWorkTree(workTree);
  const gitDir = gitDirFor(workTree);
  let st = null;
  try { st = fs.lstatSync(gitDir); } catch { throw refuse(workTree, 'the program repository is missing'); }
  if (!st.isDirectory()) throw refuse(workTree, 'the program repository is not a directory');
  // What would make git read elsewhere or apply attributes: refused or removed (a dangling link counts).
  if (lexists(path.join(gitDir, 'commondir'))) throw refuse(workTree, 'commondir');
  if (lexists(path.join(gitDir, 'objects', 'info', 'alternates'))) throw refuse(workTree, 'objects/info/alternates');
  for (const f of ['config.worktree', path.join('info', 'attributes')]) fs.rmSync(path.join(gitDir, f), { force: true });
  for (const e of fs.existsSync(workTree) ? fs.readdirSync(workTree) : []) {
    if (/^(\.git[. ]*|git~\d+)$/i.test(e)) fs.rmSync(path.join(workTree, e), { recursive: true, force: true });
  }
  const file = path.join(gitDir, 'config');
  let origin = '';
  const core = [];
  const ext = [];
  if (fs.existsSync(file)) {
    if (!fs.lstatSync(file).isFile()) throw refuse(workTree, 'config is not a regular file');
    let section = '';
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
  }
  const target = String(url || urlFor(workTree) || origin).replace(/["\\\r\n]/g, '');
  fs.writeFileSync(file, `[core]\n${core.join('\n')}\n\tbare = false\n${ext.length ? `[extensions]\n${ext.join('\n')}\n` : ''}[remote "origin"]\n\turl = ${target}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`);
}
const urlFor = (dir) => (cfgModule.config.repos.find((r) => path.resolve(absDir(r)) === path.resolve(dir)) || {}).url;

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

/* The program's repository: cloned into `etat/depots/` (`--separate-git-dir`, the pointer file git leaves in
   the work tree deleted at once), then the work tree filled from it. Fetched when it already exists. */
async function ensureClone(repo) {
  const dir = absDir(repo);
  const gitDir = gitDirFor(dir);
  checkWorkTree(dir, { mustExist: false });
  if (fs.existsSync(gitDir)) {
    fs.mkdirSync(dir, { recursive: true });
    await run(['fetch', '--no-recurse-submodules', 'origin', '--prune'], { cwd: dir });
    return dir;
  }
  fs.mkdirSync(path.dirname(gitDir), { recursive: true });
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  await onConfigLock(() => run(['clone', '--no-checkout', '--no-recurse-submodules', `--separate-git-dir=${gitDir}`, repo.url, dir]));
  fs.rmSync(path.join(dir, '.git'), { force: true });
  await run(['reset', '--hard', '-q', 'HEAD'], { cwd: dir });
  return dir;
}

async function isClean(dir) { return !(await run(['status', '--porcelain', '--ignore-submodules=dirty'], { cwd: dir })).out.trim(); }
/* Any `.git` entry BELOW the work tree's root (a nested repository, a submodule's pointer) left by an agent pass:
   refused, named — `git add` would record it as a gitlink. Symlinks are not followed. */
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
  await run(['clean', '-ffdxq'], { cwd: dir }); // -ff: a nested repository goes too; -x: ignored files too
}
async function checkoutNew(dir, branch, base) { await run(['checkout', '-q', '-B', branch, `origin/${base}`], { cwd: dir }); }
async function checkout(dir, branch) { await run(['checkout', '-q', branch], { cwd: dir }); }

function identityArgs() {
  const cfg = cfgModule.config;
  return [...(cfg.gitAuthorName ? ['-c', `user.name=${cfg.gitAuthorName}`] : []), ...(cfg.gitAuthorEmail ? ['-c', `user.email=${cfg.gitAuthorEmail}`] : [])];
}
/* Mode 160000 = a gitlink (a submodule entry): refused whatever it is named. `range`: the staged changes by
   default, or a commit range. */
async function refuseGitlinks(dir, range = ['--cached']) {
  const raw = (await run(['diff', '--raw', '--no-abbrev', '--ignore-submodules=none', ...range], { cwd: dir })).out;
  const links = raw.split('\n').filter((l) => /^:\d{6} 160000 /.test(l) || /^:160000 \d{6} /.test(l)).map((l) => l.split('\t').pop());
  if (links.length) throw Object.assign(new Error(t('git.nested', { dir: path.basename(dir), paths: links.slice(0, 5).join(', ') })), { code: 'GIT' });
}
/* The work tree back to `sha` from the program's repository, everything else dropped. */
async function resetTo(dir, sha) {
  await run(['reset', '--hard', '-q', sha], { cwd: dir });
  await run(['clean', '-ffdxq'], { cwd: dir });
}
/* `git add -A` then commit, in the program's repository. Returns the new sha, or null when nothing changed. */
async function commitAll(dir, message) {
  await run(['add', '-A'], { cwd: dir });
  await refuseGitlinks(dir);
  const staged = await run(['diff', '--cached', '--quiet'], { cwd: dir, allowFail: true });
  if (staged.code === 0) return null;
  await run([...identityArgs(), 'commit', '-q', '-m', message], { cwd: dir });
  return (await run(['rev-parse', 'HEAD'], { cwd: dir })).out.trim();
}
async function head(dir) { return (await run(['rev-parse', 'HEAD'], { cwd: dir })).out.trim(); }
/* Pushes the exact sha the program just made, after checking `start..sha` for gitlinks. Never --force: a branch
   that moved on the forge is a refusal, said as such. */
async function push(dir, sha, branch, start) {
  await refuseGitlinks(dir, [`${start}..${sha}`]);
  await run(['push', 'origin', `${sha}:refs/heads/${branch}`], { cwd: dir });
}
/* The review diff shows a gitlink change (`--submodule=short`, overriding the global `diff.ignoreSubmodules=all`),
   and the range is refused outright when it holds one. */
async function diff(dir, base, branch) {
  await refuseGitlinks(dir, [`origin/${base}...${branch}`]);
  return (await run(['diff', '--no-ext-diff', '--no-textconv', '--submodule=short', '--ignore-submodules=dirty', `origin/${base}...${branch}`], { cwd: dir })).out;
}
async function version() { try { return (await run(['--version'])).out.trim(); } catch { return null; } }

module.exports = { prepareAskpass, writeAskpass, refuseGitlinks, resetTo, run, gitEnv, argsFor, gitDirFor, guardWorkTree, checkWorkTree, setProgramRoot, nestedRepos, refuseNested, SAFE, ASKPASS_JS, ensureClone, isClean, discardChanges, checkoutNew, checkout, commitAll, head, push, diff, version, absDir, onConfigLock };
