'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { DEFAULT_CLONE_DIR, DATA_DIR, ensureDir, slugify } = require('../core/paths');
const forge = require('../forge');
const proc = require('../core/proc');
const { t } = require('../core/i18n');
const { avecReessais, gitPassager } = require('../core/reessai');
const joignable = require('../core/joignable');

/* QUI VEUT SAVOIR QU'UN CLONE A BOUGÉ. `skillscan` s'y inscrit pour vider son cache : ce module
   n'a pas à le connaître — un abonné, pas un import, et donc pas de cycle. */
const abonnesClone = new Set();
function surClone(fn) { abonnesClone.add(fn); }

// Émet les lignes complètes d'un buffer vers onLog, renvoie le reste incomplet.
function emitLines(buf, onLog) {
  const norm = buf.replace(/\r/g, '\n');
  const parts = norm.split('\n');
  const remainder = parts.pop();
  for (const p of parts) onLog(p);
  return remainder;
}

// Masque les secrets (token) dans les arguments loggés.
function redact(args, secrets = []) {
  return args.map((a) => {
    let s = String(a);
    for (const sec of secrets) if (sec) s = s.split(sec).join('***');
    s = s.replace(/(\/\/[^:/@]+:)[^@]+@/g, '$1***@'); // //user:pass@ -> //user:***@
    return s;
  });
}

/* ---------------------------------------------------------------- git durci
 *
 * LES CLONES NE SONT PAS À NOUS. Ils contiennent le code d'une merge request, et un agent y a
 * travaillé avec les droits de l'utilisateur. Or git exécute ce qu'on lui a configuré : un hook
 * posé dans `.git/hooks`, un `core.fsmonitor` écrit dans `.git/config`, un pilote de diff externe,
 * un transport `ext::`. Et ce sont les `checkout`, `commit`, `diff` DE MERGERIE — pas ceux de
 * l'agent — qui les déclenchaient ensuite, avec l'environnement complet du serveur.
 *
 * Chaque appel de git passe donc désormais :
 *   — ses crochets dans un dossier VIDE (et non `/dev/null`, qui n'existe pas sous Windows) ;
 *   — sans fsmonitor, sans transport `ext::` ;
 *   — ses diffs sans pilote externe ni conversion de texte ;
 *   — un environnement en LISTE BLANCHE : ce dont git a besoin pour trouver ses outils, sa
 *     configuration, sa clé SSH et son proxy — et rien d'autre du `.env` ;
 *   — le jeton de la forge par l'ENVIRONNEMENT, jamais écrit dans le clone (voir plus bas).
 *
 * Ce qui reste ouvert, et le guide le dit : une clé de configuration écrite par un agent dans
 * `.git/config` qu'on ne neutralise pas nommément (un alias, un filtre). La vraie réponse est de
 * ne pas laisser un agent de lecture écrire dans `.git/` — c'est le rôle des permissions par
 * saveur. */
/* UN SHA DE COMMIT, RIEN D'AUTRE : de l'hexadécimal. Vérifié juste avant de le passer à git, pas seulement à la
   saisie — un rejeu peut venir du registre partagé (la session d'un collègue), et une valeur commençant par `-`
   y serait lue comme une option (`git fetch origin --upload-pack=<commande>` exécute la commande). */
const SHA_RE = /^[0-9a-f]{7,40}$/i;
const estSha = (v) => typeof v === 'string' && SHA_RE.test(v);
function assertSha(v) {
  if (!estSha(v)) throw new Error(t('err.task.replay-sha-invalid'));
  return v;
}

const DOSSIER_SANS_HOOKS = path.join(DATA_DIR, 'git-sans-hooks');
function durcissement() {
  try { fs.mkdirSync(DOSSIER_SANS_HOOKS, { recursive: true }); } catch { /* le -c suffit même absent */ }
  return ['-c', `core.hooksPath=${DOSSIER_SANS_HOOKS}`, '-c', 'core.fsmonitor=false', '-c', 'protocol.ext.allow=never'];
}

const ENV_GIT_NOMS = new Set(['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'TERM', 'TMPDIR', 'TMP', 'TEMP',
  'SSH_AUTH_SOCK', 'SSH_AGENT_PID', 'GNUPGHOME', 'GPG_TTY', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
  'http_proxy', 'https_proxy', 'HTTP_PROXY', 'HTTPS_PROXY', 'no_proxy', 'NO_PROXY', 'all_proxy', 'ALL_PROXY',
  // Windows : sans eux, git ne trouve ni son profil ni ses outils.
  'SystemRoot', 'SYSTEMROOT', 'ComSpec', 'COMSPEC', 'PATHEXT', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'ProgramData', 'ProgramFiles', 'WINDIR']);
const ENV_GIT_PREFIXES = ['LC_', 'XDG_', 'GIT_'];

/* LE JETON DE LA FORGE, PAR L'ENVIRONNEMENT ET SEULEMENT VERS SA FORGE.
 * Il était écrit dans l'URL d'`origin` — donc dans `.git/config` de chaque clone, lisible par
 * l'agent qui y travaille (`git remote get-url origin`) et par les worktrees des vérificateurs.
 * Il part maintenant en en-tête HTTP (`http.<forge>/.extraheader`), posé dans l'environnement du
 * seul processus git qu'on lance : pas sur la ligne de commande (visible dans `ps`), pas sur le
 * disque, et limité par préfixe d'URL à l'hôte de la forge — un autre hôte ne le reçoit pas. */
function enTetesForge(cfg) {
  const c = cfg || {};
  const out = [];
  const origine = (u) => { try { const x = new URL(String(u || '').trim()); return x.protocol === 'https:' || x.protocol === 'http:' ? `${x.origin}/` : null; } catch { return null; } };
  const basic = (user, token) => `Authorization: Basic ${Buffer.from(`${user}:${token}`).toString('base64')}`;
  const gl = origine(c.gitlab_url);
  if (gl && c.access_token) out.push({ prefixe: gl, entete: basic('oauth2', c.access_token) });
  const gh = origine(c.github_url || 'https://github.com');
  if (gh && c.github_token) out.push({ prefixe: gh, entete: basic('x-access-token', c.github_token) });
  return out;
}

function envGit(supplement = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (ENV_GIT_NOMS.has(k) || ENV_GIT_PREFIXES.some((p) => k.startsWith(p))) env[k] = v;
  }
  if (env.GIT_SSL_NO_VERIFY !== undefined && !require('../core/tlsnonsur').autorisee('GIT_SSL_NO_VERIFY')) delete env.GIT_SSL_NO_VERIFY;
  // Rien de ce qu'on configure plus bas ne doit venir d'ailleurs.
  for (const k of Object.keys(env)) if (/^GIT_CONFIG_(COUNT|KEY_|VALUE_)/.test(k)) delete env[k];
  env.GIT_TERMINAL_PROMPT = '0';             // jamais de demande de mot de passe : on ne la verrait pas
  /* UNE CONNEXION FIGÉE (VPN tombé, proxy muet) n'a pas de délai chez git : le job attendait sans fin, et bloquait les
     suivants. Moins d'un octet par seconde pendant deux minutes : git abandonne. Un gros dépôt lent, lui, avance. */
  if (!env.GIT_HTTP_LOW_SPEED_LIMIT) env.GIT_HTTP_LOW_SPEED_LIMIT = '1';
  if (!env.GIT_HTTP_LOW_SPEED_TIME) env.GIT_HTTP_LOW_SPEED_TIME = '120';
  env.GIT_LFS_SKIP_SMUDGE = '1';             // un pointeur LFS suffit à relire du code
  let cfg = null;
  // eslint-disable-next-line global-require
  try { cfg = require('../data/config').getConfig(); } catch { /* base pas encore prête : sans jeton */ }
  const entetes = enTetesForge(cfg);
  env.GIT_CONFIG_COUNT = String(entetes.length);
  entetes.forEach((e, i) => {
    env[`GIT_CONFIG_KEY_${i}`] = `http.${e.prefixe}.extraheader`;
    env[`GIT_CONFIG_VALUE_${i}`] = e.entete;
  });
  return { ...env, ...supplement };
}

/* Les sous-commandes qui produisent un diff : un pilote externe ou une conversion de texte
   (`diff.<pilote>.command`, `.textconv`) s'y exécuteraient. On les coupe à la source. */
const AVEC_DIFF = new Set(['diff', 'show', 'log', 'format-patch']);
function indexSousCommande(args) {
  for (let i = 0; i < args.length; i++) {
    const a = String(args[i]);
    if (a === '-c' || a === '-C' || a === '--git-dir' || a === '--work-tree') { i += 1; continue; }
    if (a.startsWith('-')) continue;
    return i;
  }
  return -1;
}
function argsDurcis(args) {
  const out = [...durcissement(), ...args];
  const i = indexSousCommande(out);
  if (i !== -1 && AVEC_DIFF.has(String(out[i]))) out.splice(i + 1, 0, '--no-ext-diff', '--no-textconv');
  return out;
}

/* LES SOUS-COMMANDES QUI PARLENT AU SERVEUR : elles seules sont rejouées sur un échec réseau passager
   (`core/reessai.js`). Une commande locale qui échoue échouerait pareil la seconde fois. */
const RESEAU = new Set(['fetch', 'clone', 'pull', 'push', 'ls-remote']);

/* LES ADRESSES QU'UNE COMMANDE RÉSEAU VA JOINDRE (P7), RÉSOLUES PAR GIT LUI-MÊME — `insteadOf`, `pushurl`,
   `pushInsteadOf`, groupes `remotes.<nom>`, `--all` : ce que git ouvrira vraiment, pas ce que la ligne de commande
   en dit. Les options qui prennent une valeur sont sautées par sous-commande (`-u` est `--upload-pack` pour clone,
   `--set-upstream` pour push). Une adresse introuvable vaut `null` : `controler(null)` la tient pour INDÉTERMINÉE —
   hors liste, refusée sous `connexions: refuser`. Seulement appelée quand la politique tient une liste d'hôtes. */
const AVEC_VALEUR = {
  clone: ['-o', '--origin', '-b', '--branch', '-u', '--upload-pack', '--reference', '--reference-if-able', '--separate-git-dir',
    '--depth', '--shallow-since', '--shallow-exclude', '-c', '--config', '--filter', '--server-option', '-j', '--jobs',
    '--template', '--bundle-uri', '--ref-format'],
  fetch: ['--upload-pack', '--depth', '--deepen', '--shallow-since', '--shallow-exclude', '-j', '--jobs', '--refmap', '-o',
    '--server-option', '--negotiation-tip', '--filter', '--recurse-submodules-default'],
  pull: ['--upload-pack', '--depth', '--deepen', '--shallow-since', '--shallow-exclude', '-j', '--jobs', '--refmap', '-o',
    '--server-option', '--negotiation-tip', '--filter', '-s', '--strategy', '-X', '--strategy-option', '--cleanup'],
  push: ['--repo', '--receive-pack', '--exec', '-o', '--push-option'],
  'ls-remote': ['--upload-pack', '--sort', '-o', '--server-option'],
};
/** Les arguments positionnels d'une sous-commande, et les `-c` de `clone` (appliqués à sa première connexion). */
function positionnels(sous, reste) {
  const valeur = new Set(AVEC_VALEUR[sous] || []);
  const pos = []; const config = []; let repo = null; let tout = false;
  for (let k = 0; k < reste.length; k++) {
    const a = reste[k];
    if (a === '--') { pos.push(...reste.slice(k + 1)); break; }
    if (a.startsWith('--repo=')) { repo = a.slice(7); continue; }
    if (a === '--all' || a === '--multiple') { tout = true; continue; }
    if (a.startsWith('-')) {
      if (valeur.has(a)) {
        const v = reste[k + 1];
        if (sous === 'push' && a === '--repo') repo = v;
        if (sous === 'clone' && (a === '-c' || a === '--config')) config.push('-c', v);
        k += 1;
      } else if (sous === 'clone' && a.startsWith('--config=')) config.push('-c', a.slice(9));
      continue;
    }
    pos.push(a);
  }
  return { pos, repo, tout, config };
}
function adressesDistantes(args, i, cwd) {
  const { spawnSync } = require('child_process');
  const sous = String(args[i]);
  const pre = args.slice(0, i).map(String);
  const g = (extra, suite) => {
    try {
      const r = spawnSync('git', [...pre, ...extra, ...suite], { cwd: cwd || process.cwd(), encoding: 'utf8', timeout: 5000 });
      return r.status === 0 ? r.stdout.split('\n').map((l) => l.trim()).filter(Boolean) : null;
    } catch { return null; }
  };
  const { pos, repo, tout, config } = positionnels(sous, args.slice(i + 1).map(String));
  const push = sous === 'push';
  const duDistant = (nom) => g([], ['remote', 'get-url', '--all', ...(push ? ['--push'] : []), '--', nom]);
  const tous = () => { const l = g([], ['remote']); return l && l.length ? l.flatMap((n) => duDistant(n) || [null]) : [null]; };
  // Une adresse (pas un distant) : réécrite comme git la réécrira (`insteadOf`, et `pushInsteadOf` pour push).
  const deLAdresse = (u) => (push
    ? g(['-c', `remote.__mergerie__.url=${u}`], ['remote', 'get-url', '--all', '--push', '__mergerie__'])
    : g(config, ['ls-remote', '--get-url', '--', u])) || [null];
  if (sous === 'clone') return pos.length ? deLAdresse(pos[0]) : [null];
  if (tout) return tous();
  const cible = repo || pos[0];
  if (!cible) return tous();
  const nommes = duDistant(cible);
  if (nommes) return nommes;
  const groupe = g([], ['config', '--get-all', `remotes.${cible}`]);
  if (groupe && groupe.length) return groupe.join(' ').split(/\s+/).flatMap((n) => duDistant(n) || [null]);
  return deLAdresse(cible);
}
/** P7 : contrôle des hôtes d'une commande git réseau (lève `POLITIQUE_HOTE` sous `reseau.connexions: refuser`). */
function controlerReseau(args, cwd) {
  const sortie = require('../core/sortie');
  if (!sortie.liste()) return;
  const i = indexSousCommande(args);
  if (i === -1 || !RESEAU.has(String(args[i]))) return;
  for (const url of adressesDistantes(args, i, cwd)) sortie.controler(url, 'git');
}

function run(cmd, args, opts = {}) {
  const i = cmd === 'git' ? indexSousCommande(args) : -1;
  const sous = i === -1 ? null : String(args[i]);
  if (!sous || !RESEAU.has(sous)) return lancer(cmd, args, opts);
  try { controlerReseau(args, opts.cwd); } catch (e) { return Promise.reject(e); }
  return gardeJoignable(args, i, opts.cwd).then(() => lancerReseau(cmd, args, opts, sous));
}
/* FORGE INJOIGNABLE (VPN pas encore connecté) : une commande réseau vers un hôte surveillé est refusée tout de suite
   — un `git fetch` vers un hôte qui avale les paquets n'a pas de délai, il gèlerait le job. Les adresses ne sont
   résolues (un `git config` local) que si un hôte est injoignable à cet instant. */
async function gardeJoignable(args, i, cwd) {
  if (!joignable.unInjoignable()) return;
  let adresses = [];
  try { adresses = adressesDistantes(args, i, cwd); } catch { /* adresse introuvable : on laisse git le dire */ }
  for (const url of adresses) if (url) await joignable.garde(url);
}
/* Ce qu'une commande réseau vient d'apprendre de son hôte — seulement sur une erreur réseau, ou quand un hôte est
   à réhabiliter : la résolution des adresses a un coût. */
function noterJoignable(args, i, cwd, err) {
  if (err ? !joignable.codeReseau(err) : !joignable.unInjoignable()) return;
  try { for (const url of adressesDistantes(args, i, cwd)) if (url) joignable.noter(url, err || null); } catch { /* rien à noter */ }
}
function lancerReseau(cmd, args, opts, sous) {
  const i = indexSousCommande(args);
  /* Un clone raté laisse un dossier à moitié écrit, que le suivant refuserait (« already exists ») :
     on l'efface avant de rejouer — seulement s'il n'existait pas avant le premier essai. */
  const cible = sous === 'clone' ? path.resolve(opts.cwd || process.cwd(), String(args[args.length - 1])) : null;
  const cibleExistait = cible ? fs.existsSync(cible) : true;
  return avecReessais(() => lancer(cmd, args, opts), {
    passager: gitPassager,
    surRelance: ({ essai, total, attenteMs, erreur }) => {
      if (opts.onLog) opts.onLog(t('git.retry.log', { cmd: `git ${sous}`, essai, total, s: Math.round(attenteMs / 1000), cause: String(erreur.message || erreur).split('\n').filter(Boolean).pop() || '' }));
    },
    avantRelance: () => { if (cible && !cibleExistait) fs.rmSync(cible, { recursive: true, force: true }); },
  }).then((r) => { noterJoignable(args, i, opts.cwd, null); return r; }, (e) => { noterJoignable(args, i, opts.cwd, e); throw e; });
}

function lancer(cmd, args, opts = {}) {
  const onLog = opts.onLog;
  const secrets = opts.redactSecrets || [];
  return new Promise((resolve, reject) => {
    if (proc.isCancelled()) return reject(new Error(t('err.job.stopped')));
    if (onLog) onLog(`$ ${cmd} ${redact(args, secrets).join(' ')}`);
    /* Git passe par la porte durcie ; une autre commande (rare ici) part telle quelle. */
    const estGit = cmd === 'git';
    const argv = estGit ? argsDurcis(args) : args;
    const options = estGit ? { ...opts, env: envGit(opts.env) } : { ...opts };
    const child = spawn(cmd, argv, proc.options(options));
    proc.setActive(child);
    /* `opts.timeoutMs` : borne la commande ET ce qu'elle lance (un `worktree add` sur un clone
       partiel va chercher ses blobs en réseau) — c'est le groupe entier qui est tué. */
    let horsDelai = false;
    const minuteur = opts.timeoutMs ? setTimeout(() => { horsDelai = true; proc.tuerGroupe(child, 'SIGKILL'); }, opts.timeoutMs) : null;
    // Un caractère accentué à cheval sur deux morceaux se perdait : c'est le flux qui décode, pas chaque morceau.
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    let stdout = '';
    let stderr = '';
    let obuf = '';
    let ebuf = '';
    child.stdout.on('data', (d) => { stdout += d; if (onLog) obuf = emitLines(obuf + d, onLog); });
    child.stderr.on('data', (d) => { stderr += d; if (onLog) ebuf = emitLines(ebuf + d, onLog); });
    child.on('error', (e) => { clearTimeout(minuteur); proc.clearActive(child); reject(e); });
    child.on('close', (code) => {
      clearTimeout(minuteur);
      proc.clearActive(child);
      if (onLog) { if (obuf) onLog(obuf); if (ebuf) onLog(ebuf); }
      if (proc.isCancelled()) return reject(new Error(t('err.job.stopped')));
      if (horsDelai) return reject(Object.assign(new Error(t('err.cmd.timeout', { cmd: `${cmd} ${redact(args, secrets).join(' ')}`, ms: opts.timeoutMs })), { code: 'ETIMEDOUT' }));
      // `okCodes` : une commande qui RÉPOND par son code (`merge-tree` : 1 = conflits) n'échoue pas.
      if (code === 0 || (opts.okCodes || []).includes(code)) resolve({ stdout, stderr, code });
      else reject(new Error(t('err.cmd.failed', { cmd: `${cmd} ${redact(args, secrets).join(' ')}`, code, sortie: stderr || stdout })));
    });
  });
}

/* Injecte le token dans une URL https de clone. Le nom d'utilisateur dépend de la
   forge : GitLab attend `oauth2`, GitHub attend `x-access-token`. */
function authUrl(cloneUrl, token, user = 'oauth2') {
  if (!token) return cloneUrl;
  try {
    const u = new URL(cloneUrl);
    if (u.protocol === 'https:') {
      u.username = user;
      u.password = token;
      return u.toString();
    }
  } catch { /* URL non https : on laisse tel quel */ }
  return cloneUrl;
}

// Le jeton qui donne accès au dépôt, selon sa forge.
function tokenFor(cfg, repo) {
  return repo && repo.forge === 'github' ? (cfg.github_token || '') : (cfg.access_token || '');
}
// Tous les secrets à masquer dans les logs : on ne sait pas lequel apparaîtra.
function secretsOf(cfg) {
  return [cfg.access_token, cfg.github_token].filter(Boolean);
}

function cloneDirFor(cfg, repo) {
  const base = String(cfg.clone_path || DEFAULT_CLONE_DIR).trim();
  const proj = forge.clientFor(repo).normalizeProject(repo.project) || repo.project;
  return path.join(base, slugify(proj));
}

// Config TLS passée à git, alignée sur les réglages de l'API Node.
function gitTlsArgs() {
  if (process.env.GITLAB_CA_CERT) return ['-c', `http.sslCAInfo=${process.env.GITLAB_CA_CERT}`];
  // Sous politique, ni `GITLAB_INSECURE_TLS` ni `GIT_SSL_NO_VERIFY` (retirés de l'environnement : `core/tlsnonsur.js`).
  if (process.env.GITLAB_INSECURE_TLS === '1' && require('../core/tlsnonsur').autorisee('GITLAB_INSECURE_TLS')) return ['-c', 'http.sslVerify=false'];
  return [];
}

// URL de clone : SSH tel quel ; sinon conversion https->ssh si GIT_CLONE_SSH=1
// (utilise ta clé, aucun certificat) ; sinon https NUE — le jeton passe par l'environnement
// (`envGit`), jamais par l'URL : écrite dans `origin`, elle finissait dans `.git/config`.
function cloneUrl(cfg, repo) {
  const raw = String(repo.url || '').trim();
  if (/^(ssh:\/\/|git@)/.test(raw)) return raw;             // déjà en SSH
  if (process.env.GIT_CLONE_SSH === '1') {
    try {
      const u = new URL(raw);
      return `git@${u.hostname}:${u.pathname.replace(/^\/+/, '')}`;
    } catch { /* pas une URL : on continue */ }
  }
  return sansIdentifiants(raw);
}

/* Une URL sans utilisateur ni mot de passe. Sert aussi à nettoyer les clones d'avant, dont
   `origin` portait le jeton en clair. */
function sansIdentifiants(url) {
  try {
    const u = new URL(String(url || '').trim());
    if (u.username || u.password) { u.username = ''; u.password = ''; }
    return u.toString();
  } catch { return String(url || '').trim(); }
}

/* LES CLONES D'AVANT portaient le jeton dans `origin`. Le `remote set-url` du prochain fetch les
   nettoie ; celui-ci nettoie AUSSI les clones dormants, que personne ne refetchera avant
   longtemps — le jeton y resterait lisible d'ici là. Appelé au démarrage. */
async function nettoyerOrigines(cfg) {
  const base = String((cfg && cfg.clone_path) || DEFAULT_CLONE_DIR).trim();
  let dossiers = [];
  try { dossiers = fs.readdirSync(base, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { return 0; }
  let n = 0;
  for (const d of dossiers) {
    const dir = path.join(base, d.name);
    if (!fs.existsSync(path.join(dir, '.git'))) continue;
    try {
      // eslint-disable-next-line no-await-in-loop
      const { stdout } = await run('git', ['remote', 'get-url', 'origin'], { cwd: dir });
      const actuelle = stdout.trim();
      const propre = sansIdentifiants(actuelle);
      if (propre !== actuelle) {
        // eslint-disable-next-line no-await-in-loop
        await run('git', ['remote', 'set-url', 'origin', propre], { cwd: dir });
        n += 1;
      }
    } catch { /* pas d'origin, dépôt cassé : rien à nettoyer */ }
  }
  return n;
}

// Clone si absent, sinon fetch. Renvoie le chemin du clone.
// Récupère/initialise les submodules (best-effort : n'échoue pas la review).
/* Les entrées `submodule.<nom>.url` d'une config, lues en `-z` : clé et valeur séparées au PREMIER saut de ligne,
   enregistrements au NUL. Un nom de sous-module peut contenir un espace ou une barre : un découpage à l'espace lirait
   une autre adresse que celle que git ouvrira. Un enregistrement illisible est une erreur, pas une entrée ignorée. */
function entreesUrl(sortie) {
  const out = [];
  for (const rec of String(sortie || '').split('\0').filter(Boolean)) {
    const i = rec.indexOf('\n');
    if (i < 0) throw new Error('adresse de sous-module illisible');
    const cle = rec.slice(0, i);
    const m = /^submodule\.(.+)\.url$/s.exec(cle);
    if (!m) throw new Error('adresse de sous-module illisible');
    out.push({ nom: m[1], url: rec.slice(i + 1) });
  }
  return out;
}

/* Les déclarations `submodule.<nom>.<champ>` d'une config lue en `-z`, groupées par nom : chaque champ garde TOUTES
   ses valeurs (un `.gitmodules` peut répéter une clé ; git ne prendrait que la dernière). Le champ est après le DERNIER
   point — un nom peut en contenir. */
function declarationsSousModules(sortie) {
  const parNom = new Map();
  for (const rec of String(sortie || '').split('\0').filter(Boolean)) {
    const i = rec.indexOf('\n');
    const cle = i < 0 ? rec : rec.slice(0, i);
    const m = /^submodule\.(.+)\.([^.]+)$/s.exec(cle);
    if (!m) throw new Error(t('err.git.sous-module-illisible'));
    const d = parNom.get(m[1]) || {};
    (d[m[2].toLowerCase()] = d[m[2].toLowerCase()] || []).push(i < 0 ? '' : rec.slice(i + 1));
    parNom.set(m[1], d);
  }
  return parNom;
}

/* LES SOUS-MODULES D'UN WORKTREE QU'ON PEUT PRÉPARER AVEC LES MOYENS DE MERGERIE (jeton de forge, certificat). Le
   `.gitmodules` du worktree vient de la branche vérifiée, donc de son auteur : un sous-module qu'il ajoute, redirige ou
   déplace pourrait faire aller chercher, avec le jeton de l'opérateur, un autre projet que le code de la branche lirait.
   N'est donc préparé que ce que la BRANCHE PAR DÉFAUT déclare À L'IDENTIQUE :
   — la référence de confiance est `origin/HEAD` et elle seule (jamais le HEAD du clone) : introuvable, rien n'est
     préparé ; sans `.gitmodules` sur elle, rien non plus ;
   — un nom n'est retenu qu'avec UNE adresse et UN chemin, des deux côtés, égaux ; un chemin déclaré deux fois est
     écarté ; le chemin doit être un gitlink (mode 160000) de l'index du worktree — il sera passé en pathspec littéral.
   Rend les chemins approuvés et les noms écartés. */
async function sousModulesApprouves(dir, cloneDir) {
  const lireDecl = async (cwd, args) => declarationsSousModules(await lancerSimple(cwd, ['config', '-z', ...args, '--get-regexp', '^submodule\\.']).catch((e) => {
    if (e.code === 1) return ''; throw e;
  }));
  const ici = await lireDecl(dir, ['-f', '.gitmodules']);
  const tous = [...ici.keys()];
  const ancre = await lancerSimple(cloneDir, ['rev-parse', '--verify', '-q', 'refs/remotes/origin/HEAD^{commit}']).catch(() => '');
  if (!ancre.trim()) return { chemins: [], ecartes: tous };
  const aDesSousModules = await lancerSimple(cloneDir, ['cat-file', '-e', `${ancre.trim()}:.gitmodules`]).then(() => true, () => false);
  const fiable = aDesSousModules ? await lireDecl(cloneDir, ['--blob', `${ancre.trim()}:.gitmodules`]) : new Map();
  const unique = (d, champ) => (d && Array.isArray(d[champ]) && d[champ].length === 1 ? d[champ][0] : null);
  const parChemin = new Map();
  for (const d of ici.values()) for (const p of d.path || []) parChemin.set(p, (parChemin.get(p) || 0) + 1);
  const chemins = []; const ecartes = [];
  for (const [nom, d] of ici) {
    const f = fiable.get(nom);
    const url = unique(d, 'url'); const chemin = unique(d, 'path');
    const ok = f && url != null && chemin && url === unique(f, 'url') && chemin === unique(f, 'path') && parChemin.get(chemin) === 1;
    if (!ok) { ecartes.push(nom); continue; }
    const idx = await lancerSimple(dir, ['--literal-pathspecs', 'ls-files', '-s', '-z', '--', chemin]).catch(() => '');
    const lignes = idx.split('\0').filter(Boolean);
    if (lignes.length !== 1 || !lignes[0].startsWith('160000 ') || lignes[0].slice(lignes[0].indexOf('\t') + 1) !== chemin) { ecartes.push(nom); continue; }
    chemins.push(chemin);
  }
  return { chemins, ecartes };
}
// Une commande git en lecture, sa sortie brute (`code` sur l'erreur, pour distinguer « rien trouvé » d'un échec).
function lancerSimple(cwd, args) {
  return new Promise((resolve, reject) => {
    require('child_process').execFile('git', argsDurcis(args), { cwd, env: envGit(), maxBuffer: 1 << 20, timeout: 10000 }, (err, stdout) => {
      if (err) { err.code = typeof err.code === 'number' ? err.code : -1; return reject(err); }
      resolve(stdout);
    });
  });
}

/* `chemins` : ne préparer que ces sous-modules-là (un worktree de vérificateur : `sousModulesApprouves`). */
async function updateSubmodules(dir, tls, secrets, onLog, { chemins = null } = {}) {
  /* SANS `.gitmodules`, RIEN À FAIRE — et rien à lancer. `submodule sync` puis `update --init` coûtaient ~270 ms à
     chaque `ensureRepo` d'un dépôt qui n'a aucun sous-module (le premier lance à lui seul une dizaine de processus git),
     soit les trois quarts du temps git d'une chaîne de validation. Le fichier du parent est la seule source de
     sous-modules que ces deux commandes lisent : son absence les rend sans effet. */
  if (!fs.existsSync(path.join(dir, '.gitmodules'))) return;
  /* P7 : les adresses des sous-modules, sous la politique, AVANT que git ne les joigne — il les ouvre lui-même. */
  const sortie = require('../core/sortie');
  if (sortie.liste()) {
    /* RÉSOLUES PAR GIT, sans réseau : `submodule init` puis `sync` écrivent dans `.git/config` l'adresse ABSOLUE de
       chaque sous-module (une relative `../../x` est résolue contre le distant, et peut changer d'hôte), lue ensuite,
       puis réécrite comme git la réécrira (`insteadOf`). Une adresse refusée ou illisible : `deinit`, sans sous-modules
       — mieux vaut sans eux qu'une adresse non vue. */
    const { spawnSync } = require('child_process');
    const g = (a) => spawnSync('git', [...tls, ...a], { cwd: dir, encoding: 'utf8', timeout: 10000 });
    try {
      const lit = chemins ? ['--literal-pathspecs'] : [];
      const portee = chemins ? ['--', ...chemins] : [];
      if (g([...lit, 'submodule', 'init', ...portee]).status !== 0 || g([...lit, 'submodule', 'sync', ...portee]).status !== 0) throw new Error('.gitmodules illisible');
      const r = g(['config', '--local', '-z', '--get-regexp', '^submodule\\..*\\.url$']);
      if (r.status !== 0 && r.status !== 1) throw new Error('adresses illisibles');
      for (const { url } of entreesUrl(r.stdout)) {
        const u = g(['ls-remote', '--get-url', '--', url]);
        sortie.controler(u.status === 0 ? u.stdout.trim() : null, 'git');
      }
    } catch (e) {
      g(['submodule', 'deinit', '--all', '-f']);
      onLog(`⚠ submodules : ${e.message} (on continue sans)`);
      return;
    }
  }
  onLog(t('log.git.submodules'));
  try {
    /* PREMIER NIVEAU SEULEMENT. Le `.gitmodules` vient de la branche relue — donc de son auteur —
       et chaque niveau récursif est une liste d'adresses de plus qu'on irait chercher sans les
       avoir vues. Les transports dangereux sont de toute façon refusés par le durcissement. */
    // Chemins approuvés passés LITTÉRALEMENT : ni joker, ni magie de pathspec venue d'un `.gitmodules`.
    const lit = chemins ? ['--literal-pathspecs'] : [];
    const portee = chemins ? ['--', ...chemins] : [];
    await run('git', [...tls, ...lit, 'submodule', 'sync', ...portee], { cwd: dir, onLog, redactSecrets: secrets });
    await run('git', [...tls, ...lit, 'submodule', 'update', '--init', ...portee], { cwd: dir, onLog, redactSecrets: secrets });
  } catch (e) {
    onLog(`⚠ submodules : ${String(e.message).split('\n')[0]} (on continue sans)`);
  }
}

/* UN SEUL `ensureRepo` À LA FOIS PAR CLONE. Un job, la relecture des retouches en arrière-plan, la visionneuse
   appellent tous `ensureRepo` sur le même dossier, sans se connaître. Deux `remote set-url` simultanés se
   disputent `.git/config.lock` (« could not lock config file … File exists ») et le second échoue — le projet
   tombait en erreur ; deux fetch simultanés se disputent de même les refs. Le second appel attend la fin du
   premier, puis fait le sien : il lui faut un état relu APRÈS sa demande, pas celui d'un fetch déjà parti. */
const FETCH_MAX_MS = 15 * 60000;   // en SSH, git n'a pas de seuil de débit : la borne est la durée
const clonesEnCours = new Map();
function ensureRepo(cfg, repo, onLog = () => {}) {
  let dir;
  try { dir = cloneDirFor(cfg, repo); } catch (e) { return Promise.reject(e); }   // rejet, comme avant, jamais un throw
  const avant = clonesEnCours.get(dir) || Promise.resolve();
  const suite = avant.catch(() => {}).then(() => ensureRepoSeul(cfg, repo, onLog));
  clonesEnCours.set(dir, suite);
  suite.finally(() => { if (clonesEnCours.get(dir) === suite) clonesEnCours.delete(dir); }).catch(() => {});
  return suite;
}

/* `origin` N'EST RÉÉCRIT QUE S'IL A CHANGÉ. Sérialiser `ensureRepo` ne suffisait pas : un `git push -u` de session écrit
   lui aussi `.git/config` (le suivi de la branche), sans passer par là — et le `remote set-url` de la relecture des
   retouches, en arrière-plan, butait sur son verrou (« could not lock config file … File exists »), mettant le projet
   en erreur. Vu sur la CI, deux tests d'un coup. Lire l'adresse ne verrouille rien ; l'adresse ne change presque
   jamais (un jeton ou un protocole modifié dans Réglages). Quand il faut vraiment l'écrire, on patiente sur le verrou. */
/* PATIENTER SUR LE VERROU DE `.git/config` : une commande qui l'écrit et bute sur celui d'un autre git est rejouée,
   quelques fois, de plus en plus tard. À réserver aux commandes qu'on peut rejouer telles quelles. */
async function surVerrouConfig(fn) {
  for (let essai = 0; ; essai += 1) {
    try { return await fn(); }   // eslint-disable-line no-await-in-loop
    catch (e) {
      if (essai >= 5 || !/could not lock config file/i.test(String(e && e.message))) throw e;
      await new Promise((r) => { setTimeout(r, 120 * (essai + 1)); });   // eslint-disable-line no-await-in-loop
    }
  }
}
/* UN GIT TUÉ PENDANT QU'IL ÉCRIT SA CONFIGURATION LAISSE `.git/config.lock` DERRIÈRE LUI (Stop, délai dépassé, arrêt de
   l'application) — mesuré, SIGTERM compris. Plus rien ne le retire : chaque « Lancer » suivant du dépôt échouait sur
   « could not lock config file », pour toujours. Git ne tient ce verrou que quelques millisecondes : le MÊME fichier
   encore là après `VERROU_MORT_MS` n'a plus de propriétaire. Clones de Mergerie seulement, jamais un dossier de l'utilisateur. */
const VERROU_MORT_MS = 5000;
async function leverVerrouMort(gitDir, onLog = () => {}) {
  const verrou = path.join(gitDir, 'config.lock');
  const lire = () => { try { return fs.statSync(verrou); } catch { return null; } };
  const vu = lire();
  if (!vu) return false;
  const meme = (s) => !!s && s.ino === vu.ino && s.mtimeMs === vu.mtimeMs;
  // Un âge négatif (horloge reculée) ne prouve rien : on observe alors le délai entier.
  const fin = Date.now() + VERROU_MORT_MS - Math.max(0, Date.now() - vu.mtimeMs);
  while (Date.now() < fin) {
    if (proc.isCancelled()) return false;
    await new Promise((r) => { setTimeout(r, Math.min(200, Math.max(1, fin - Date.now()))); });   // eslint-disable-line no-await-in-loop
    if (!meme(lire())) return false;
  }
  if (!meme(lire())) return false;
  try { fs.unlinkSync(verrou); } catch { return false; }
  onLog(t('git.stale-config-lock'));
  return true;
}
async function poserOrigine(dir, url, opts = {}) {
  try {
    const { stdout } = await run('git', ['config', '--get', 'remote.origin.url'], { cwd: dir, okCodes: [1] });
    if (String(stdout || '').trim() === url) return false;
  } catch { /* illisible : on écrit */ }
  await surVerrouConfig(() => run('git', ['remote', 'set-url', 'origin', url], { cwd: dir, ...opts }));
  return true;
}

async function ensureRepoSeul(cfg, repo, onLog) {
  const dir = cloneDirFor(cfg, repo);
  const gitDir = path.join(dir, '.git');
  const url = cloneUrl(cfg, repo);
  const tls = gitTlsArgs();
  const secrets = secretsOf(cfg);
  if (fs.existsSync(gitDir)) {
    onLog(`fetch ${repo.project}`);
    await leverVerrouMort(gitDir, onLog);
    // met à jour l'origin (au cas où le token/protocole a changé) puis fetch.
    // `--force` : un tag supprimé/recréé sur un autre SHA ferait sinon échouer le fetch
    // entier (« would clobber existing tag »). Le clone est un miroir : il suit le remote.
    await poserOrigine(dir, url, { onLog, redactSecrets: secrets });
    await run('git', [...tls, 'fetch', 'origin', '--prune', '--force'], { cwd: dir, onLog, redactSecrets: secrets, timeoutMs: FETCH_MAX_MS });
  } else {
    onLog(`clone ${repo.project}`);
    ensureDir(path.dirname(dir));
    /* CLONE SANS LES BLOBS (Réglages → Git, ce poste) : l'historique entier, le contenu des fichiers
       à la demande. Pour les clones À VENIR seulement — un clone existant garde sa forme. */
    const partiel = String(cfg.clone_blobless || '') === '1' ? ['--filter=blob:none'] : [];
    await run('git', [...tls, 'clone', ...partiel, url, dir], { onLog, redactSecrets: secrets });
  }
  ensureInternalIgnore(dir); // ne jamais committer les dossiers de travail internes
  await updateSubmodules(dir, tls, secrets, onLog);
  /* Le clone vient de bouger : un skill ajouté dans `.claude/skills/` doit apparaître au
     prochain regard, pas cinq minutes plus tard. `skillscan` s'est abonné ici (`surClone`) :
     ce module ne le connaît pas, et aucun cycle ne se referme. */
  for (const fn of abonnesClone) { try { fn(dir); } catch { /* un abonné qui échoue ne casse pas le clone */ } }
  return dir;
}

// Ajoute le dossier de travail interne de l'app à .git/info/exclude du clone,
// pour qu'il ne soit jamais stagé par `git add -A` (reviews ET tâches partagent
// le même clone). Ne modifie pas le .gitignore versionné du dépôt. Idempotent
// par motif (garde les anciens noms pour les clones déjà existants).
function ensureInternalIgnore(cwd) {
  const f = path.join(cwd, '.git', 'info', 'exclude');
  const patterns = ['ai-dev-tools-internal/', '.lin-review/', '.lin-task/'];
  try {
    let content = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
    const lines = content.split('\n');
    let changed = false;
    for (const p of patterns) {
      if (!lines.includes(p)) {
        if (content && !content.endsWith('\n')) content += '\n';
        content += `${p}\n`; changed = true;
      }
    }
    if (changed) fs.writeFileSync(f, content, 'utf8');
  } catch { /* best-effort */ }
}

// Diff ciblé : changements de la branche source depuis sa divergence d'avec target.
// three-dot => n'inclut pas les commits de target absents de source.
async function targetedDiff(cwd, sourceBranch, targetBranch, onLog = () => {}) {
  /* UN NOM DE BRANCHE MANQUANT NE DEVIENT PAS `origin/null`. Une merge request arrivée par le
     dépôt de données avant que ce poste ne l'ait découverte chez la forge n'a pas encore ses
     branches : l'interpolation en faisait `git diff origin/null...origin/null`, et l'écran
     rendait le « ambiguous argument » de git — qui décrit la commande, pas ce qui manque. */
  const nom = (b) => (b == null ? '' : String(b).trim());
  if (!nom(sourceBranch) || !nom(targetBranch)) {
    throw new Error(t('err.mr.branches-inconnues'));
  }
  return diffTroisPoints(cwd, `origin/${nom(targetBranch)}`, `origin/${nom(sourceBranch)}`, onLog);
}

/* DEUX ARBRES, SANS HISTOIRE : `git diff A B` compare ce que contiennent les deux têtes, sans
   chercher d'ancêtre commun. C'est le repli quand il n'y en a pas (historique réécrit, branche
   orpheline) : pour une cible réimportée à l'identique, le résultat est exactement ce que la
   branche change ; pour deux histoires vraiment étrangères, il est grand mais vrai. */
async function diffDeuxArbres(cwd, a, b, onLog = () => {}) {
  onLog(`$ git diff ${a} ${b}`);
  const { stdout } = await run('git', ['diff', a, b], { cwd, maxBuffer: 1024 * 1024 * 64 });
  const lines = stdout ? stdout.split('\n').length : 0;
  onLog(`diff des deux arbres : ${lines} lignes, ${stdout.length} octets`);
  return stdout;
}

/* LE MÊME DIFF, MAIS VERS UNE RÉFÉRENCE DÉJÀ RÉSOLUE — un SHA relu, par exemple. L'arbre
   affiché et les fichiers marqués « modifiés » doivent parler du MÊME commit : marquer un
   fichier d'après la tête de branche pendant qu'on liste l'arbre du commit relu fait apparaître
   des fichiers modifiés qui n'existent pas dans l'arbre. */
async function diffTroisPoints(cwd, baseRef, ref, onLog = () => {}) {
  // on log la commande mais PAS la sortie (le diff peut être énorme) : juste un résumé.
  onLog(`$ git diff ${baseRef}...${ref}`);
  let stdout;
  try {
    ({ stdout } = await run('git', ['diff', `${baseRef}...${ref}`], { cwd, maxBuffer: 1024 * 1024 * 64 }));
  } catch (e) {
    /* « NO MERGE BASE » : les deux refs n'ont aucun ancêtre commun — cible changée sur la forge,
       historique de la cible réécrit, branche orpheline, ou homonyme d'une branche de fork. Le
       `fatal` de git décrit la commande, pas la situation : on la nomme, et on marque l'erreur
       pour que l'appelant puisse relire la MR par les SHA de la forge (`mrref`). */
    if (/no merge base/i.test(String(e.message))) {
      const err = new Error(t('err.git.no-merge-base', { base: baseRef, ref }));
      err.code = 'NO_MERGE_BASE';
      throw err;
    }
    throw e;
  }
  const lines = stdout ? stdout.split('\n').length : 0;
  onLog(`diff obtenu : ${lines} lignes, ${stdout.length} octets`);
  return stdout;
}

// Auteur PRÉCIS d'un tag, lu dans le clone local (la seule source du « tagger ») :
/* ---------- Ce que le rattrapage d'une période lit dans le clone ----------
   Les merge requests viennent de la forge ; les COMMITS viennent d'ici. Le clone porte les
   parents, les dates et le contenu des commits — ce que l'API ne donne pas, ou pas en un
   appel —, et git répond localement, sans pagination ni rate limit. */

/* Récupère des refs PRÉCISES de l'origine (les têtes de merge requests, que les deux forges
   conservent après le merge) sous un espace à nous, que `--prune` ne touche pas. Une seule
   commande pour toutes. Best-effort : une ref absente (MR très ancienne) ne fait pas échouer
   les autres — on retente alors une par une, et l'appelant lit ce qui est là. */
async function fetchRefs(cwd, refspecs, onLog = () => {}) {
  if (!refspecs.length) return;
  const tls = gitTlsArgs();
  try { await run('git', [...tls, 'fetch', 'origin', '--force', ...refspecs], { cwd, onLog }); return; }
  catch { /* une ref manque : on les reprend une par une */ }
  for (const r of refspecs) {
    try { await run('git', [...tls, 'fetch', 'origin', '--force', r], { cwd }); }
    catch { onLog(`⚠ ref absente : ${r}`); }
  }
}

/* L'histoire d'une branche TELLE QU'ON L'A ÉCRITE : `--first-parent` suit la branche sans
   descendre dans ce qu'elle a absorbé. Avec des merge commits, les commits des MR n'y sont pas,
   seul leur merge l'est ; en fast-forward, rebase ou squash, ils y sont sous leur propre SHA.
   `--since`/`--until` filtrent sur la date de committer, comme l'API des forges. */
async function logFirstParent(cwd, ref, { since, until, max = 2000 } = {}) {
  const args = ['log', '--first-parent', `--max-count=${max + 1}`, '--format=%H%x00%P%x00%an%x00%ae%x00%cI%x00%s', ref];
  if (since) args.splice(2, 0, `--since=${since}`);
  if (until) args.splice(2, 0, `--until=${until}`);
  const { stdout } = await run('git', args, { cwd, maxBuffer: 1024 * 1024 * 64 });
  const lignes = stdout.split('\n').filter(Boolean);
  const partiel = lignes.length > max;
  return {
    partiel,
    commits: lignes.slice(0, max).map((l) => {
      const [sha, parents, author, email, date, title] = l.split('\0');
      return { sha, parents: (parents || '').split(' ').filter(Boolean), author: author || '', author_email: email || '', date: date || null, title: title || '' };
    }),
  };
}

/* Les commits d'une plage (`base..head`), du plus ancien au plus récent. */
async function revList(cwd, range, { max = 500 } = {}) {
  const { stdout } = await run('git', ['rev-list', '--reverse', `--max-count=${max}`, range], { cwd });
  return stdout.split('\n').map((x) => x.trim()).filter(Boolean);
}

/* L'EMPREINTE DU CONTENU d'un commit, indépendante de son SHA : deux commits de même patch-id
   sont le même changement, rebasé. C'est ce qui reconnaît les commits RÉÉCRITS par un
   rebase-merge GitHub — sur `main` ils ne sont plus ceux de la pull request, mais leur patch, si.
   `null` pour un commit sans diff (merge vide, commit vide). */
async function patchId(cwd, sha) {
  const { stdout } = await run('git', ['diff-tree', '-p', '--no-commit-id', '--root', sha], { cwd, maxBuffer: 1024 * 1024 * 64 });
  if (!stdout.trim()) return null;
  const { spawn } = require('child_process');
  return new Promise((resolve) => {
    const child = spawn('git', ['patch-id', '--stable'], { cwd, env: envGit(), stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.on('error', () => resolve(null));
    child.on('close', () => resolve((out.trim().split(/\s+/)[0]) || null));
    child.stdin.end(stdout);
  });
}

/* `a` est-il un ancêtre de `b` ? Faux aussi quand l'un des deux manque au clone. */
async function isAncestor(cwd, a, b) {
  try { await run('git', ['merge-base', '--is-ancestor', a, b], { cwd }); return true; }
  catch { return false; }
}

/* Le diffstat d'une plage, pour afficher « +84 −12 » sur un push sans ouvrir le diff. */
async function diffStat(cwd, base, head) {
  try {
    const { stdout } = await run('git', ['diff', '--numstat', `${base}..${head}`], { cwd, maxBuffer: 1024 * 1024 * 16 });
    let plus = 0; let moins = 0; let fichiers = 0;
    for (const l of stdout.split('\n')) {
      const [a, d] = l.split('\t');
      if (a === undefined || d === undefined) continue;
      fichiers += 1;
      plus += Number(a) || 0; moins += Number(d) || 0;
    }
    return { files: fichiers, additions: plus, deletions: moins };
  } catch { return null; }
}

//  - tag ANNOTÉ → le tagger (celui qui a créé le tag), + sa date ;
//  - tag LÉGER  → pas de tagger, on retombe sur l'auteur du commit pointé.
// L'API GitLab n'expose pas le tagger, d'où cette lecture git à la demande.
// Garantit l'objet tag en local : un tag pointant un commit déjà présent n'est pas
// toujours rapatrié par le fetch général. Best-effort (déjà là / injoignable = on lit ce qu'on a).
async function fetchTag(cwd, tag) {
  try { await run('git', [...gitTlsArgs(), 'fetch', 'origin', '--force', `refs/tags/${tag}:refs/tags/${tag}`], { cwd }); } catch { /* on lit l'état local */ }
}

async function tagAuthor(cwd, tag) {
  await fetchTag(cwd, tag);
  const fmt = '%(taggername)\t%(taggerdate:iso-strict)\t%(authorname)\t%(authordate:iso-strict)';
  const { stdout } = await run('git', ['for-each-ref', `--format=${fmt}`, `refs/tags/${tag}`], { cwd });
  const line = (stdout.split('\n').find((l) => l.trim())) || '';
  const [taggername = '', taggerdate = '', authorname = '', authordate = ''] = line.split('\t');
  const annotated = !!taggername.trim();
  return {
    found: !!line,
    annotated,
    author: (annotated ? taggername : authorname).trim(),
    date: ((annotated ? taggerdate : authordate) || '').trim() || null,
  };
}

// Date de CRÉATION et première ligne de message de CHAQUE tag du clone, en une commande :
// `creatordate` est la date du tagger pour un tag annoté, celle du commit pour un tag léger.
// Sert aux forges qui ne datent pas leurs tags (GitHub) ; le fetch préalable est best-effort.
async function tagDates(cwd) {
  try { await run('git', [...gitTlsArgs(), 'fetch', 'origin', '--tags', '--force'], { cwd }); } catch { /* on lit l'état local */ }
  const { stdout } = await run('git', ['for-each-ref', '--format=%(refname:short)\t%(creatordate:iso-strict)\t%(contents:subject)', 'refs/tags'], { cwd });
  const out = new Map();
  for (const l of stdout.split('\n')) {
    if (!l.trim()) continue;
    const [name, date = '', subject = ''] = l.split('\t');
    out.set(name, { date: date.trim() || null, message: subject.trim() });
  }
  return out;
}

// Branches (distantes) qui CONTIENNENT un commit — ici le commit pointé par un tag,
// pour répondre à « sur quelle branche ce tag a-t-il été posé ». Un tag ne mémorise
// pas sa branche d'origine (il pointe un commit) : on renvoie donc les branches où ce
// commit est présent, la branche par défaut d'abord (cas courant : tag de release sur
// main). Best-effort : commit absent du clone / erreur => liste vide.
async function branchesForCommit(cwd, sha, defaultBranch) {
  if (!sha) return [];
  try {
    const { stdout } = await run('git', ['branch', '-r', '--contains', sha, '--format=%(refname:lstrip=3)'], { cwd });
    const names = [...new Set(stdout.split('\n').map((s) => s.trim()).filter((s) => s && s !== 'HEAD'))];
    names.sort((a, b) => (a === defaultBranch ? -1 : b === defaultBranch ? 1 : a.localeCompare(b)));
    return names;
  } catch { return []; }
}

/* L'histoire de PREMIER PARENT d'une branche distante : sha → distance à sa pointe. C'est la ligne que la branche a
   suivie elle-même ; un commit arrivé par un merge (second parent) n'y est pas. Bornée dans le temps et en nombre. */
async function premiersParents(cwd, branch, { depuis = null, max = 5000, ref = `origin/${branch}` } = {}) {
  const out = new Map();
  try {
    const args = ['rev-list', '--first-parent', `--max-count=${max}`, ...(depuis ? [`--since=${depuis}`] : []), ref];
    const { stdout } = await run('git', args, { cwd });
    stdout.split('\n').map((l) => l.trim()).filter(Boolean).forEach((sha, i) => out.set(sha, i));
  } catch { /* best-effort : branche absente du clone */ }
  return out;
}

/* LA BRANCHE OÙ UN TAG A ÉTÉ POSÉ, parmi celles qui portent son commit (`candidates`). Git ne la retient pas ;
   « contient le commit » ne suffit pas — une fois la branche mergée, la branche par défaut le contient aussi.
   On prend la branche dont la ligne de premier parent passe par ce commit : la branche par défaut d'abord
   (un tag de release posé sur elle y reste), sinon celle dont la pointe en est la plus proche. `fp(branche)`
   rend (et garde en cache) `premiersParents`. Rien de sûr : null. */
async function brancheDuTag(sha, candidates, defaultBranch, fp) {
  if (!sha || !candidates || !candidates.length) return null;
  if (candidates.includes(defaultBranch) && (await fp(defaultBranch)).has(sha)) return defaultBranch;
  let choix = null; let mieux = Infinity;
  for (const b of candidates) {
    if (b === defaultBranch) continue;
    const d = (await fp(b)).get(sha);
    if (d != null && d < mieux) { mieux = d; choix = b; }
  }
  return choix;
}

// Variante enrichie de branchesForCommit : pour chaque branche portant le commit, on
// ajoute la date du DERNIER commit de la branche (sa pointe) et `isTip` = « le commit
// visé est justement cette pointe ». Sert à « Trouver une ref » : comparer la date du tag
// à celle du dernier commit de la branche dit si le tag pointe bien le sommet de branche.
async function branchesForCommitDetailed(cwd, sha, defaultBranch) {
  const names = await branchesForCommit(cwd, sha, defaultBranch);
  if (!names.length) return [];
  const tip = {};
  try {
    const { stdout } = await run('git', ['for-each-ref', '--format=%(refname:lstrip=3)\t%(objectname)\t%(committerdate:iso-strict)', 'refs/remotes/origin'], { cwd });
    stdout.split('\n').forEach((l) => {
      const [n, o, d] = l.split('\t');
      if (n && n.trim()) tip[n.trim()] = { sha: (o || '').trim(), date: (d || '').trim() || null };
    });
  } catch { /* best-effort : on renvoie les branches sans date */ }
  return names.map((n) => ({
    name: n,
    tipDate: (tip[n] && tip[n].date) || null,
    isTip: !!(sha && tip[n] && tip[n].sha && tip[n].sha === sha),
  }));
}

// Diff entre deux commits (delta). two-dot => différence directe fromSha → toSha,
// c'est-à-dire ce qui a changé sur la branche depuis fromSha. Sert à la re-review
// incrémentale (fromSha = SHA reviewé la dernière fois, toSha = SHA courant).
async function diffRange(cwd, fromSha, toSha, onLog = () => {}) {
  onLog(`$ git diff ${String(fromSha).slice(0, 8)}..${String(toSha).slice(0, 8)}`);
  const { stdout } = await run(
    'git',
    ['diff', `${fromSha}..${toSha}`],
    { cwd, maxBuffer: 1024 * 1024 * 64 },
  );
  const lines = stdout ? stdout.split('\n').length : 0;
  onLog(`diff delta obtenu : ${lines} lignes, ${stdout.length} octets`);
  return stdout;
}

// Branche par défaut du dépôt distant (main/master/…).
async function defaultBranch(cwd) {
  try {
    const { stdout } = await run('git', ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], { cwd });
    return stdout.trim().replace(/^origin\//, '') || 'main';
  } catch {
    for (const b of ['main', 'master', 'develop']) {
      try { await run('git', ['rev-parse', '--verify', `origin/${b}`], { cwd }); return b; } catch { /* suivant */ }
    }
    return 'main';
  }
}

// Vrai si la référence git existe (branche locale, distante, sha…).
/* `rev-parse --verify` ACCEPTE N'IMPORTE QUEL SHA DE 40 HEXA sans regarder si l'objet existe :
   un commit relu ailleurs et jamais fetché ici, ou force-pushé depuis, passait pour présent, et
   chaque repli « sur la tête de branche si le commit n'est plus là » ne se déclenchait jamais —
   le viewer lisait ensuite l'arbre d'un objet absent. `^{commit}` oblige git à résoudre l'objet
   (et pèle un tag annoté) : une ref qui n'est pas là répond non. */
async function refExists(cwd, ref) {
  const cible = /\^\{[a-z]*\}$/.test(ref) ? ref : `${ref}^{commit}`;
  try { await run('git', ['rev-parse', '--verify', '--quiet', cible], { cwd }); return true; }
  catch { return false; }
}

/* (Re)crée la branche `branch` à partir de startPoint et s'y positionne. Parti d'une branche distante, `checkout -B`
   écrit le suivi dans `.git/config` : pendant qu'un autre git tient ce verrou (relecture des retouches en
   arrière-plan), il échouait — « could not lock config file » — et le projet tombait en erreur, vu sur la CI.
   `-B` se rejoue tel quel : on patiente. */
async function createBranchFrom(cwd, branch, startPoint, onLog) {
  await surVerrouConfig(() => run('git', ['checkout', '-B', branch, startPoint], { cwd, onLog }));
}

// Se positionne sur une branche locale existante.
async function checkoutBranch(cwd, branch, onLog) {
  await run('git', ['checkout', branch], { cwd, onLog });
}

// Ajoute tout et commite. Renvoie true si un commit a été créé, false si rien à committer.
// Rien à commiter (ni modifié, ni nouveau, ni supprimé) : ce que la passe commune lit dépôt par dépôt.
async function estPropre(cwd) {
  const { stdout } = await run('git', ['status', '--porcelain'], { cwd });
  return !stdout.trim();
}

async function commitAll(cwd, message, onLog) {
  await run('git', ['add', '-A'], { cwd, onLog });
  const { stdout } = await run('git', ['status', '--porcelain'], { cwd });
  if (!stdout.trim()) return false;
  // auteur = config git globale de l'utilisateur (pas d'identité forcée)
  await run('git', ['commit', '-m', message], { cwd, onLog });
  return true;
}

/* RENOMMER LE DERNIER COMMIT, sans toucher à ce qu'il contient.
   Le cas : on relance une session après avoir renseigné le message de commit, l'IA constate
   que tout est déjà fait et ne commite rien — le commit garde alors le message d'avant, et le
   champ qu'on vient de remplir n'a servi à rien. `--amend` ne réécrit que le message.
   Renvoie true si le message a changé, false s'il était déjà le bon (rien à faire). */
async function renommerDernierCommit(cwd, message, onLog = () => {}) {
  const { stdout } = await run('git', ['log', '-1', '--format=%s'], { cwd });
  if (stdout.trim() === String(message).trim()) return false;
  await run('git', ['commit', '--amend', '-m', message], { cwd, onLog });
  return true;
}

async function headSha(cwd) {
  const { stdout } = await run('git', ['rev-parse', 'HEAD'], { cwd });
  return stdout.trim();
}

// Liste tous les fichiers présents à une référence (arbo du projet).
async function lsTree(cwd, ref) {
  const { stdout } = await run('git', ['ls-tree', '-r', '--name-only', ref], { cwd, maxBuffer: 1024 * 1024 * 32 });
  return stdout.split('\n').map((s) => s.trim()).filter(Boolean);
}

// Contenu d'un fichier à une référence donnée.
async function showFile(cwd, ref, filePath) {
  const { stdout } = await run('git', ['show', `${ref}:${filePath}`], { cwd, maxBuffer: 1024 * 1024 * 64 });
  return stdout;
}

// Diff d'un fichier à CONTEXTE COMPLET (tout le fichier + les changements),
// à la manière de la vue « fichier complet » de GitLab.
async function fileDiffFull(cwd, base, ref, filePath) {
  const { stdout } = await run(
    'git',
    ['diff', '--unified=100000', `origin/${base}...${ref}`, '--', filePath],
    { cwd, maxBuffer: 1024 * 1024 * 64 },
  );
  return stdout;
}

/* Le même diff à contexte complet, mais entre DEUX COMMITS — ce que voit la relecture d'une
   seule itération de codage. `fileDiffFull` préfixe sa base par `origin/` : elle attend un nom
   de branche, or ici les deux bornes sont des SHA, et un `origin/<sha>` n'existe pas. */
async function fileDiffRange(cwd, fromSha, toSha, filePath) {
  const { stdout } = await run(
    'git',
    ['diff', '--unified=100000', `${fromSha}..${toSha}`, '--', filePath],
    { cwd, maxBuffer: 1024 * 1024 * 64 },
  );
  return stdout;
}

/* Nombre de commits d'avance de HEAD sur origin/<base>. Sert à distinguer deux situations que
   `commitAll` renvoie à l'identique (« rien à committer ») et qui n'ont rien à voir : une branche
   qui porte DÉJÀ le travail — cas d'une relance après un échec survenu APRÈS le commit — et une
   branche vide, où l'agent a répondu au lieu de coder. */
async function aheadOf(cwd, base) {
  try {
    const { stdout } = await run('git', ['rev-list', '--count', `origin/${base}..HEAD`], { cwd });
    return Number(stdout.trim()) || 0;
  } catch { return 0; } // base inconnue localement : on ne conclut rien
}

/* Combien de commits la branche LOCALE porte que la distante n'a pas. Sert à ne pas jeter du
   travail : un commit non poussé n'existe nulle part ailleurs, et se réaligner sur origin le
   supprimerait sans que rien ne le dise. Branche distante inconnue → 0, l'appelant a déjà
   vérifié qu'elle existe. */
async function nonPousses(cwd, branch) {
  try {
    const { stdout } = await run('git', ['rev-list', '--count', `origin/${branch}..refs/heads/${branch}`], { cwd });
    return Number(stdout.trim()) || 0;
  } catch { return 0; }
}

/* Combien de commits `origin/base` porte que la branche courante n'a pas — c'est-à-dire de
   combien la branche de départ a avancé sous nos pieds depuis qu'on en est parti. C'est ce
   nombre qui dit s'il y a quelque chose à rattraper. */
async function behindOf(cwd, base) {
  try {
    const { stdout } = await run('git', ['rev-list', '--count', `HEAD..origin/${base}`], { cwd });
    return Number(stdout.trim()) || 0;
  } catch { return 0; } // base inconnue localement : on ne conclut rien
}

/* REJOUER NOS COMMITS PAR-DESSUS LA BRANCHE DE DÉPART À JOUR.
 *
 * `rebase`, pas `merge` : l'historique de `origin/base` est conservé tel quel, et nos commits
 * repassent au-dessus — c'est exactement « garder l'historique distant et réappliquer les
 * changements par-dessus ». Un merge, lui, fabriquerait un commit de fusion et laisserait la
 * branche de départ mêlée à la nôtre.
 *
 * Renvoie `{ ok: true }` si tout est passé, `{ ok: false, conflits: [...] }` si git s'est
 * arrêté sur un conflit — le rebase reste alors EN COURS, à l'appelant de le terminer ou de
 * l'abandonner. On ne décide pas ici : résoudre est un travail d'IA, abandonner est un échec. */
async function rebaseSur(cwd, base, onLog = () => {}) {
  try {
    await run('git', ['rebase', `origin/${base}`], { cwd, onLog });
    return { ok: true, conflits: [] };
  } catch (e) {
    const conflits = await fichiersEnConflit(cwd);
    if (!conflits.length) throw e;            // échec pour une autre raison : on ne le masque pas
    return { ok: false, conflits };
  }
}

// Les fichiers que git a laissés en conflit (« unmerged »), chemins relatifs au dépôt.
async function fichiersEnConflit(cwd) {
  try {
    const { stdout } = await run('git', ['diff', '--name-only', '--diff-filter=U'], { cwd });
    return stdout.split('\n').map((l) => l.trim()).filter(Boolean);
  } catch { return []; }
}

// Un rebase est-il en cours ? (répertoires posés par git, `rebase-merge` ou `rebase-apply`)
function rebaseEnCours(cwd) {
  return ['rebase-merge', 'rebase-apply'].some((d) => fs.existsSync(path.join(cwd, '.git', d)));
}

/* Poursuit le rebase après résolution. Renvoie le même contrat que `rebaseSur` : terminé, ou
   arrêté sur le conflit SUIVANT — un rebase de dix commits peut s'arrêter dix fois. */
async function rebaseContinuer(cwd, onLog = () => {}) {
  await run('git', ['add', '-A'], { cwd });
  /* `GIT_EDITOR=true` : sans lui, `rebase --continue` ouvre l'éditeur du message de commit et
     le processus attend indéfiniment un humain qui n'est pas là. */
  try {
    await run('git', ['rebase', '--continue'], { cwd, onLog, env: { ...process.env, GIT_EDITOR: 'true' } });
    return { ok: true, conflits: [] };
  } catch (e) {
    if (!rebaseEnCours(cwd)) throw e;
    const conflits = await fichiersEnConflit(cwd);
    if (!conflits.length) throw e;
    return { ok: false, conflits };
  }
}

/* Remet la branche exactement là où elle était. Appelé quand la résolution n'aboutit pas :
   laisser un rebase en plan bloquerait tout ce qui touche ensuite à ce clone. */
async function rebaseAbandonner(cwd, onLog = () => {}) {
  if (!rebaseEnCours(cwd)) return;
  try { await run('git', ['rebase', '--abort'], { cwd, onLog }); } catch { /* déjà défait */ }
}

// La branche est-elle déjà sur origin, au même commit que HEAD ?
async function isPushed(cwd, branch) {
  try {
    const { stdout } = await run('git', ['rev-parse', 'HEAD', `origin/${branch}`], { cwd });
    const [local, distant] = stdout.trim().split('\n');
    return !!local && local === distant;
  } catch { return false; } // pas de branche distante
}

// Diff des changements de la branche courante depuis origin/base.
async function branchDiff(cwd, base) {
  const { stdout } = await run('git', ['diff', `origin/${base}...HEAD`], { cwd, maxBuffer: 1024 * 1024 * 64 });
  return stdout;
}

/* La référence a-t-elle un reflog ? (`git reflog exists`, code 0 oui, 1 non.) */
async function reflogExiste(cwd, ref) {
  try { await run('git', ['reflog', 'exists', ref], { cwd }); return true; } catch { return false; }
}

// Pousse la branche vers origin (avec les réglages TLS).
/* `force` : `--force-with-lease`, JAMAIS `--force`.
 *
 * Après un rebase, la branche ne descend plus de ce qui est publié : un push normal est refusé,
 * à juste titre. Mais écraser sans condition écraserait aussi le commit qu'un collègue vient de
 * pousser sur la même branche, sans que rien ne le dise. `--force-with-lease` refuse dès que la
 * distante a bougé depuis notre dernier fetch : il réécrit ce qu'on connaît, et seulement ça.
 * `--force-if-includes` (git ≥ 2.30) referme la dernière fenêtre — un fetch fait entre-temps par
 * autre chose que nous rendrait le « lease » périmé sans qu'on ait vu les nouveaux commits. */
async function pushBranch(cwd, branch, onLog, secrets = [], { force = false } = {}) {
  /* `--force-if-includes` lit le reflog de la branche de suivi. Une branche déjà présente sur la distante quand le
     clone a été fait (clone recréé, autre poste, branche d'un collègue) n'en a pas : git refuse alors TOUT push forcé
     (« remote ref updated since checkout »), et « Pousser » échouait toujours après « Mettre à jour avec … ». Sans
     reflog, `--force-with-lease` seul : il refuse encore si la distante a bougé depuis notre dernier fetch. */
  const suivi = force && await reflogExiste(cwd, `refs/remotes/origin/${branch}`);
  const args = force
    ? ['push', '--force-with-lease', ...(suivi ? ['--force-if-includes'] : []), '-u', 'origin', branch]
    : ['push', '-u', 'origin', branch];
  await run('git', [...gitTlsArgs(), ...args], { cwd, onLog, redactSecrets: secrets });
}


// Remet le worktree dans l'état de la branche : annule les modifications de fichiers
// suivis et supprime les nouveaux fichiers. Garantit qu'une exploration reste en
// LECTURE SEULE même si l'agent a écrit quelque chose (il tourne en mode « yolo »).
// Les dossiers internes de l'app sont ignorés par git : `clean -fd` n'y touche pas.
async function resetWorktree(cwd, onLog = () => {}) {
  try {
    await run('git', ['checkout', '--', '.'], { cwd, onLog });
    await run('git', ['clean', '-fd'], { cwd, onLog });
  } catch (e) {
    onLog(t('log.git.reset-partial', { message: e.message.split('\n')[0] }));
  }
}

// Garantit un worktree propre AVANT de placer une branche de travail.
// Une session de codage interrompue peut laisser des fichiers modifiés ou non
// suivis : le `git checkout` suivant échouerait (« Your local changes would be
// overwritten »), ou pire l'IA repartirait d'un état sale sans que rien ne le
// signale. On remet à zéro — les COMMITS déjà faits sont préservés, seul le
// désordre non commité est jeté. `git clean -fd` respecte .git/info/exclude,
// donc le dossier d'échange interne survit.
// Best-effort : ne jette jamais, pour ne pas bloquer une opération sur un dépôt
// dont l'état est simplement inhabituel. Renvoie true si un nettoyage a eu lieu.
async function ensureCleanWorktree(cwd, onLog = () => {}) {
  let dirty = '';
  try {
    const { stdout } = await run('git', ['status', '--porcelain'], { cwd });
    dirty = stdout.trim();
  } catch { return false; } // pas encore un worktree exploitable : rien à nettoyer
  // Une opération git en cours (merge/rebase/cherry-pick interrompu) bloquerait
  // le checkout autant qu'un worktree sale : on l'annule d'abord, au cas où.
  for (const abort of ['merge', 'rebase', 'cherry-pick']) {
    try {
      if (fs.existsSync(path.join(cwd, '.git', abort === 'rebase' ? 'rebase-merge' : `${abort.toUpperCase().replace('-', '_')}_HEAD`))) {
        await run('git', [abort, '--abort'], { cwd, onLog });
      }
    } catch { /* rien à annuler pour cette opération */ }
  }
  if (!dirty) return false;
  const n = dirty.split('\n').length;
  onLog(t('log.git.dirty', { n, s: n > 1 ? 'ies' : 'y' }));
  await resetWorktree(cwd, onLog);
  return true;
}

module.exports = {
  controlerReseau, updateSubmodules, sousModulesApprouves, entreesUrl, declarationsSousModules,
  estSha, assertSha,
  estPropre,
  premiersParents, brancheDuTag,
  diffDeuxArbres,
  surClone,
  aheadOf, behindOf, isPushed, renommerDernierCommit, nonPousses,
  rebaseSur, rebaseContinuer, rebaseAbandonner, rebaseEnCours, fichiersEnConflit,
  resetWorktree,
  ensureRepo, targetedDiff, diffTroisPoints, diffRange, fetchTag, tagAuthor, tagDates, branchesForCommit, branchesForCommitDetailed, cloneDirFor, authUrl, run, secretsOf, tokenFor,
  envGit, enTetesForge, sansIdentifiants, nettoyerOrigines, argsDurcis,
  defaultBranch, ensureCleanWorktree, refExists, createBranchFrom, checkoutBranch, commitAll, headSha, branchDiff, pushBranch, gitTlsArgs,
  lsTree, showFile, fileDiffFull, fileDiffRange,
  fetchRefs, logFirstParent, revList, patchId, isAncestor, diffStat,
};
