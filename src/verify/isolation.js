'use strict';
// @ts-check
/* L'ISOLATION SYSTÈME D'UN RUN DE VÉRIFICATEUR (secu_action_plan.md, P4, points 6 à 8).
 *
 * Seulement si la politique pose `verificateurs.isolation: true` : sans elle, rien ici ne joue.
 *
 *   — LECTURE : on interdit les SECRETS, pas tout HOME (`nvm`, `sdkman`, `pyenv` restent lisibles — sinon `node`,
 *     `java`, `mvn` deviennent introuvables), plus le dossier de données de Mergerie et les clones hors du run.
 *     Exceptions dans le dossier de données : les dossiers du run, le `.git` de LEUR clone (Git doit marcher :
 *     husky, `setuptools_scm`, les plugins de version), le HOME jetable et les caches de vérificateurs.
 *   — ÉCRITURE : les dossiers du run (worktree ou dossier en place), l'index de leur worktree, le HOME jetable,
 *     les caches, le dossier temporaire.
 *   — RÉSEAU : la boucle locale reste ouverte (bases, Redis, `docker compose` sur `localhost` — la fermer a fait
 *     retirer la première tentative) ; le reste passe par le proxy à jeton (`proxy-verif.js`), ou ne passe pas.
 *     R3 : si la politique pose `ports_locaux`, SEULS ces ports (et le proxy du run) restent joignables sur la boucle
 *     locale. Absente, rien ne change. L'API des moteurs de conteneurs reste fermée dans les deux cas.
 *   — DOCKER : le socket n'est joignable que si la politique le permet pour ce vérificateur — et alors l'isolation
 *     tombe (un conteneur monte ce qu'il veut) : le journal le dit.
 *
 * macOS : un profil `sandbox-exec` qui AUTORISE TOUT PAR DÉFAUT puis interdit précisément — un profil qui
 * interdit tout casse Xcode, `security`, la JVM et les services système. Linux : `bubblewrap` (montages) dans un
 * espace réseau VIDE ; la boucle locale de l'hôte y est rouverte port par port (`relais-reseau.js`) — `pasta`
 * laissait tout sortir, et ne savait pas porter `bwrap`. Ailleurs, ou outil absent : refus, avec quoi installer. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const net = require('node:net');
const politique = require('../core/politique');
const { DATA_DIR, DEFAULT_CLONE_DIR } = require('../core/paths');
const { t } = require('../core/i18n');
const { CACHES_DIR } = require('./politique-verif');

const param = (champ) => politique.parametre('verificateurs', champ);
const exigee = () => param('isolation') === true;

/* Les secrets du vrai HOME, toujours interdits en lecture ; la politique en ajoute (`lecture_interdite`). */
const SECRETS = ['.ssh', '.gnupg', '.gitconfig', '.git-credentials', '.config/gh', '.copilot', '.aws', '.azure',
  '.config/gcloud', '.kube', '.docker/config.json', '.npmrc', '.netrc', '.pypirc', '.m2/settings.xml',
  '.gradle/gradle.properties', '.config/git/credentials',
  /* Revue RSSI n°2 (P0.4) : d'autres identifiants d'outils, les gestionnaires de mots de passe et trousseaux sur
     disque, et les HISTORIQUES de shell (un jeton tapé en ligne de commande y reste). */
  '.config/github-copilot', '.config/hub', '.config/containers/auth.json', '.config/op', '.password-store',
  '.local/share/keyrings', 'Library/Keychains', '.vault-token', '.terraform.d/credentials.tfrc.json',
  '.cargo/credentials', '.cargo/credentials.toml', '.gem/credentials', '.yarnrc.yml', '.oci', '.pgpass', '.my.cnf',
  '.bash_history', '.zsh_history', '.zsh_sessions', '.python_history', '.node_repl_history', '.psql_history', '.mysql_history'];

/* Le chemin RÉEL : `sandbox-exec` compare des chemins résolus (`/var` → `/private/var` sur macOS). */
function reel(p) {
  try { return fs.realpathSync(p); } catch { /* absent : son parent résolu, s'il existe */ }
  try { return path.join(fs.realpathSync(path.dirname(p)), path.basename(p)); } catch { return path.resolve(p); }
}
const deplier = (p) => (String(p).startsWith('~/') ? path.join(os.homedir(), String(p).slice(2)) : String(p));

let dispoCache = null;
/** L'isolation est-elle possible sur ce poste ? `{ ok, outil?, raison?, conseil? }` — mémorisé. */
function disponible() {
  if (dispoCache) return dispoCache;
  const essai = (cmd, args) => spawnSync(cmd, args, { stdio: 'ignore', timeout: 10000 });
  if (process.platform === 'darwin') {
    const r = essai('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)', '/usr/bin/true']);
    dispoCache = r.status === 0 ? { ok: true, outil: 'sandbox-exec' } : { ok: false, raison: 'sandbox-exec' };
  } else if (process.platform === 'linux') {
    const b = essai('bwrap', ['--ro-bind', '/', '/', '--dev', '/dev', '--unshare-net', '--unshare-pid', '--proc', '/proc', '/bin/true']);
    if (b.error) dispoCache = { ok: false, raison: 'bwrap-absent' };
    else if (b.status !== 0) dispoCache = { ok: false, raison: 'espaces-bloques' };
    else dispoCache = { ok: true, outil: 'bwrap' };
  } else {
    dispoCache = { ok: false, raison: 'plateforme' };
  }
  return dispoCache;
}
const oublier = () => { dispoCache = null; };

/* LES MOTEURS DE CONTENEURS : Docker Desktop, Colima, OrbStack, Rancher Desktop, Podman, containerd (rootful et
   rootless, sous le dossier d'exécution de l'utilisateur), les points d'accès des contextes Docker, et les cibles de
   `DOCKER_HOST` / `CONTAINER_HOST`. Joindre l'un d'eux, c'est monter le poste entier dans un conteneur : fermés sauf
   `docker` permis. Les dossiers sont fermés en entier (Colima ou Podman y rangent leurs sockets sous un nom variable).
   Les ports TCP : 2375 et 2376, plus ceux que nomment ces cibles quand elles visent la machine elle-même. */
function moteursConteneurs() {
  const h = os.homedir();
  const run = process.env.XDG_RUNTIME_DIR || (typeof process.getuid === 'function' ? `/run/user/${process.getuid()}` : '');
  const sockets = ['/var/run/docker.sock', '/run/docker.sock', '/run/containerd', '/run/podman', '/run/docker',
    path.join(h, '.docker', 'run'), path.join(h, '.colima'), path.join(h, '.orbstack'), path.join(h, '.rd'),
    path.join(h, '.local', 'share', 'containers'), path.join(h, '.lima'),
    path.join(h, 'Library', 'Containers', 'com.docker.docker', 'Data'),
    ...(run ? ['docker.sock', 'docker', 'podman', 'containerd'].map((n) => path.join(run, n)) : [])];
  const ports = new Set([2375, 2376]);
  const cibles = [process.env.DOCKER_HOST, process.env.CONTAINER_HOST];
  try {
    const meta = path.join(h, '.docker', 'contexts', 'meta');
    for (const d of fs.readdirSync(meta)) {
      try {
        const m = JSON.parse(fs.readFileSync(path.join(meta, d, 'meta.json'), 'utf8'));
        for (const e of Object.values((m && m.Endpoints) || {})) cibles.push(e && e.Host);
      } catch { /* contexte illisible */ }
    }
  } catch { /* pas de contexte */ }
  for (const c of cibles) {
    const s = String(c || '');
    const u = /^unix:\/\/(.+)$/.exec(s);
    if (u) { sockets.push(u[1]); continue; }
    const tcp = /^(?:tcp|http|https):\/\/(?:localhost|127\.\d+\.\d+\.\d+|\[::1\]|0\.0\.0\.0):(\d+)/i.exec(s);
    if (tcp) ports.add(Number(tcp[1]));
  }
  return { sockets: [...new Set(sockets.map(reel))], ports: [...ports].sort((a, b) => a - b) };
}

/** Docker permis pour ce vérificateur ? `true`, ou la liste de leurs noms. */
function dockerPermis(verifier) {
  const d = param('docker');
  return d === true || (Array.isArray(d) && d.includes(verifier && verifier.name));
}

/* Le `.git` d'un worktree est un FICHIER (`gitdir: <clone>/.git/worktrees/<nom>`) : ce dossier-là s'écrit (index,
   HEAD du worktree), le `.git` du clone se lit (objets, refs). Un dossier en place a un vrai `.git` : il est dedans. */
function gitDe(dir) {
  try {
    const brut = fs.readFileSync(path.join(dir, '.git'), 'utf8');
    const m = /^gitdir:\s*(.+)$/m.exec(brut);
    if (!m) return null;
    const gitdir = path.resolve(dir, m[1].trim());
    let commun = path.resolve(gitdir, '..', '..');
    try { commun = path.resolve(gitdir, fs.readFileSync(path.join(gitdir, 'commondir'), 'utf8').trim()); } catch { /* défaut */ }
    return { gitdir, commun };
  } catch { return null; }
}

/**
 * Le contexte d'un run : ce qui se lit, s'écrit, et comment sortir.
 * @param {{ repos: { dir: string }[], home: string|null, verifier: any, cfg?: any, proxy?: { url: string, port?: number }|null,
 *   reseau?: { dir: string, carte: [number, string][], tmp?: string }|null }} o
 */
function contexte({ repos, home, verifier, cfg = {}, proxy = null, reseau = null }) {
  const ecriture = new Set();
  const lecture = new Set();   // exceptions de lecture dans ce qui est interdit
  /* LE GIT DU RUN EN LECTURE SEULE : config, hooks, `commondir` écrits par la branche seraient EXÉCUTÉS par Mergerie
     hors sandbox (restauration en place, retrait du worktree) — un `core.fsmonitor` ou un hook suffit. Git lit tout ;
     ce qu'il voudrait écrire (index rafraîchi, `husky install`) échoue sans casser une lecture. */
  const gitLecture = new Set();
  for (const r of repos || []) {
    ecriture.add(reel(r.dir));
    gitLecture.add(reel(path.join(r.dir, '.git')));   // dossier (en place) ou fichier `gitdir:` (worktree)
    const g = gitDe(r.dir);
    if (g) { lecture.add(reel(g.gitdir)); lecture.add(reel(g.commun)); gitLecture.add(reel(g.gitdir)); }
  }
  if (home) ecriture.add(reel(home));
  ecriture.add(reel(CACHES_DIR));
  const interdits = new Set([
    ...SECRETS.map((s) => reel(path.join(os.homedir(), s))),
    ...(param('lecture_interdite') || []).map((p) => reel(deplier(p))),
    reel(DATA_DIR),
    reel(String((cfg && cfg.clone_path) || DEFAULT_CLONE_DIR)),
  ]);
  const docker = dockerPermis(verifier);
  const moteurs = docker ? { sockets: [], ports: [] } : moteursConteneurs();
  if (reseau) lecture.add(reel(reseau.dir));
  const liste = param('ports_locaux');
  /* L'API DE MERGERIE, toujours fermée (revue n°2, P0.3) — même boucle locale ouverte, même port listé par erreur. */
  const portMergerie = require('../core/ecoute').port();
  const portsLocaux = Array.isArray(liste)
    ? [...new Set([...liste, ...(proxy && proxy.port ? [proxy.port] : [])])].filter((p) => p !== portMergerie).sort((a, b) => a - b) : null;
  /* Les SOCKETS UNIX suivent la liste des ports : `ports_locaux` posée, seules celles des dossiers du run et celles que
     la politique nomme (`sockets_locales`) restent joignables. Sans la liste, rien ne change (décision du 20 déc.). */
  const socketsLocales = Array.isArray(liste) ? [...(param('sockets_locales') || []).map((p) => reel(deplier(p)))] : null;
  return { ecriture: [...ecriture], lecture: [...lecture], gitLecture: [...gitLecture], interdits: [...interdits],
    sockets: moteurs.sockets, portsMoteurs: [...new Set([...moteurs.ports, ...(portMergerie ? [portMergerie] : [])])],
    portsLocaux, socketsLocales, docker, proxy, reseau };
}

function ancetres(ctx) {
  const out = new Set();
  for (const p of [...ctx.ecriture, ...ctx.lecture]) {
    const racine = ctx.interdits.find((i) => p === i || p.startsWith(`${i}${path.sep}`));
    if (!racine) continue;
    for (let a = path.dirname(p); a.length >= racine.length; a = path.dirname(a)) {
      out.add(a);
      if (a === racine) break;
    }
  }
  return [...out];
}
const sb = (p) => `"${String(p).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
/** Le profil `sandbox-exec` : tout autorisé, puis interdit précisément ; la dernière règle qui s'applique l'emporte. */
function profilMac(ctx) {
  // Le dossier temporaire de l'utilisateur et son voisin `C/` (caches de Xcode, de la JVM), plus `/tmp`.
  const tmp = [path.dirname(reel(os.tmpdir())), '/private/tmp'];
  return [
    '(version 1)',
    '(allow default)',
    /* Le CONTENU (et la liste d'un dossier), pas les métadonnées : Git résout ses chemins en lisant celles des
       dossiers parents du clone, et refuserait de travailler. Un secret reste illisible ; son existence se voit. */
    `(deny file-read-data ${ctx.interdits.map((p) => `(subpath ${sb(p)})`).join(' ')})`,
    '(deny file-write* (subpath "/"))',
    `(allow file-write* (subpath "/dev") ${tmp.map((p) => `(subpath ${sb(p)})`).join(' ')})`,
    // Le dossier de données peut vivre sous le dossier temporaire (tests) : refermé APRÈS l'avoir ouvert.
    `(deny file-write* (subpath ${sb(reel(DATA_DIR))}))`,
    // L'opération PRÉCISE : un `allow file-read*` (joker) ne l'emporte pas sur un `deny file-read-data`.
    ctx.lecture.length ? `(allow file-read-data ${ctx.lecture.map((p) => `(subpath ${sb(p)})`).join(' ')})` : '',
    /* Les ANCÊTRES d'un dossier du run sous une zone interdite (`<données>/worktrees`) : leur liste seule, pas leur
       contenu — sans elle, `getcwd` échoue et Git avec. */
    ancetres(ctx).length ? `(allow file-read-data ${ancetres(ctx).map((p) => `(literal ${sb(p)})`).join(' ')})` : '',
    `(allow file-read-data file-write* ${ctx.ecriture.map((p) => `(subpath ${sb(p)})`).join(' ')})`,
    // APRÈS l'écriture du run : son Git reste en lecture seule.
    ctx.gitLecture.length ? `(deny file-write* ${ctx.gitLecture.map((p) => `(subpath ${sb(p)})`).join(' ')})` : '',
    '(deny network-outbound)',
    ctx.portsLocaux
      ? `(allow network-outbound${ctx.portsLocaux.map((p) => ` (remote ip "localhost:${p}")`).join('')}${
        [...ctx.ecriture, ...(ctx.socketsLocales || [])].map((p) => ` (remote unix-socket (subpath ${sb(p)}))`).join('')})`
      : '(allow network-outbound (remote ip "localhost:*") (remote unix-socket))',
    // APRÈS la boucle locale : l'API des moteurs de conteneurs en TCP reste fermée.
    ctx.portsMoteurs.length ? `(deny network-outbound ${ctx.portsMoteurs.map((p) => `(remote ip "localhost:${p}")`).join(' ')})` : '',
    /* Les agents : une socket Unix ne passe pas par le réseau. L'agent SSH de launchd (`SSH_AUTH_SOCK`), celui de
       GPG (`~/.gnupg/S.gpg-agent`) et toute socket sous une zone interdite signeraient pour le code du dépôt. */
    '(deny network-outbound (remote unix-socket (path-regex #"^/private/(tmp|var/run)/com\\.apple\\.launchd\\.[^/]+/Listeners$")))',
    `(deny network-outbound ${ctx.interdits.map((p) => `(remote unix-socket (subpath ${sb(p)}))`).join(' ')})`,
    // APRÈS les zones interdites : les sockets des dossiers du run (son HOME jetable vit sous le dossier de données).
    `(allow network-outbound ${ctx.ecriture.map((p) => `(remote unix-socket (subpath ${sb(p)}))`).join(' ')})`,
    /* LE TROUSSEAU (revue n°2, P0.4) : les mots de passe de session passent par des services Mach, pas par des
       fichiers. Fermés : `security find-generic-password` n'y lit plus rien ; Node, Java, Python, curl et Git n'en
       ont pas besoin (leurs certificats sont des fichiers, ou `trustd`, laissé ouvert). */
    '(deny mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd.xpc") (global-name "com.apple.security.agent") (global-name "com.apple.secd"))',
    ...ctx.sockets.map((s) => `(deny network-outbound (remote unix-socket (subpath ${sb(s)})))\n(deny file-read-data (subpath ${sb(s)}))`),
  ].filter(Boolean).join('\n');
}

/** Les arguments `bwrap` : racine en lecture seule, interdits masqués, exceptions remontées par-dessus. */
function argsBwrap(ctx) {
  /* `/tmp` PROPRE AU RUN (partagé par ses commandes, qui s'y passent des fichiers) et `/run/user/<uid>` masqué : une
     socket Unix traverse les espaces réseau, et l'agent SSH (`/tmp/ssh-*`, `/run/user/<uid>/keyring`), celui de
     GPG ou le bus de session y vivent. */
  const a = ['--die-with-parent', '--unshare-net', '--unshare-pid', '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc',
    ...(ctx.reseau && ctx.reseau.tmp ? ['--bind', ctx.reseau.tmp, '/tmp'] : ['--tmpfs', '/tmp'])];
  const runUser = `/run/user/${typeof process.getuid === 'function' ? process.getuid() : ''}`;
  if (fs.existsSync(runUser)) a.push('--tmpfs', runUser);
  /* `ports_locaux` posée : les sockets Unix du système (`/run/postgresql`, `/run/mysqld`, le bus système) masquées
     aussi ; celles que la politique nomme sont remontées. */
  if (ctx.socketsLocales) {
    for (const d of ['/run', '/var/run']) { try { if (!fs.lstatSync(d).isSymbolicLink()) a.push('--tmpfs', d); } catch { /* absent */ } }
    for (const s of ctx.socketsLocales) if (fs.existsSync(s)) a.push('--bind', s, s);
  }
  for (const p of ctx.interdits) {
    let st;
    try { st = fs.statSync(p); } catch { continue; }
    if (st.isDirectory()) a.push('--tmpfs', p);
    else a.push('--ro-bind', '/dev/null', p);
  }
  for (const s of ctx.sockets) {
    let st;
    try { st = fs.statSync(s); } catch { continue; }
    a.push(...(st.isDirectory() ? ['--tmpfs', s] : ['--ro-bind', '/dev/null', s]));
  }
  for (const p of ctx.lecture) if (fs.existsSync(p)) a.push('--ro-bind', p, p);
  if (ctx.reseau) a.push('--bind', ctx.reseau.dir, ctx.reseau.dir);
  for (const p of ctx.ecriture) { try { fs.mkdirSync(p, { recursive: true }); } catch { /* best-effort */ } a.push('--bind', p, p); }
  // APRÈS les dossiers du run : leur Git remonté en lecture seule.
  for (const p of ctx.gitLecture || []) if (fs.existsSync(p)) a.push('--ro-bind', p, p);
  return a;
}

/**
 * Enveloppe un programme dans la sandbox du poste.
 * @param {string} programme @param {string[]} args @param {ReturnType<typeof contexte>} ctx
 * @returns {{ programme: string, args: string[] }}
 */
function envelopper(programme, args, ctx) {
  if (process.platform === 'darwin') return { programme: '/usr/bin/sandbox-exec', args: ['-p', profilMac(ctx), programme, ...args] };
  // Linux : la commande part derrière le relais, qui rouvre la boucle locale de l'hôte dans l'espace réseau vide.
  const carte = ((ctx.reseau && ctx.reseau.carte) || []).filter(([port]) => portRelaye(ctx)(port));
  return { programme: 'bwrap', args: [...argsBwrap(ctx), process.execPath, RELAIS, JSON.stringify(carte), '--', programme, ...args] };
}

const RELAIS = path.join(__dirname, 'relais-reseau.js');

/* Les ports TCP en écoute sur la boucle locale de l'hôte (ou sur toutes ses adresses) : `/proc/net` sous Linux,
   `lsof` sous macOS (R3, pour l'inventaire de l'état de conformité). */
function portsEcoute() {
  if (process.platform === 'darwin') return portsEcouteMac();
  const ports = new Set();
  const LOCALES = new Set(['0100007F', '00000000', '00000000000000000000000001000000', '00000000000000000000000000000000']);
  for (const f of ['/proc/net/tcp', '/proc/net/tcp6']) {
    let texte = '';
    try { texte = fs.readFileSync(f, 'utf8'); } catch { continue; }
    for (const l of texte.split('\n').slice(1)) {
      const c = l.trim().split(/\s+/);
      if (c.length < 4 || c[3] !== '0A') continue;   // 0A : LISTEN
      const [ip, port] = c[1].split(':');
      if (LOCALES.has(ip)) ports.add(parseInt(port, 16));
    }
  }
  return [...ports].sort((x, y) => x - y);
}

function portsEcouteMac() {
  const r = spawnSync('/usr/sbin/lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fn'], { encoding: 'utf8', timeout: 5000 });
  const ports = new Set();
  for (const l of String(r.stdout || '').split('\n')) {
    const m = /^n(\*|127\.\d+\.\d+\.\d+|\[::1?\]|localhost):(\d+)$/.exec(l);
    if (m) ports.add(Number(m[2]));
  }
  return [...ports].sort((x, y) => x - y);
}

/* L'INVENTAIRE DE L'ÉTAT DE CONFORMITÉ (R3) : sous `isolation`, ce que la boucle locale offre au code d'un dépôt —
   les ports en écoute, ceux que la liste blanche laisse passer, les moteurs de conteneurs fermés, et les exceptions
   Docker. Relu au plus une fois par minute (`lsof` coûte). */
let inventaireCache = null;
function inventaire() {
  if (!exigee()) return null;
  if (inventaireCache && Date.now() - inventaireCache.t < 60000) return inventaireCache.v;
  const ecoute = portsEcoute();
  const liste = param('ports_locaux');
  const moteurs = moteursConteneurs().ports;
  const d = param('docker');
  const v = {
    ports_ecoute: ecoute,
    ports_locaux: Array.isArray(liste) ? liste : null,
    joignables: ecoute.filter((p) => !moteurs.includes(p) && (!Array.isArray(liste) || liste.includes(p))),
    moteurs_fermes: moteurs,
    docker: d === true ? 'tous' : Array.isArray(d) ? d : [],
  };
  inventaireCache = { t: Date.now(), v };
  return v;
}

/**
 * Linux : une socket Unix par port d'écoute de l'hôte (relevés AU LANCEMENT — un conteneur ouvert pendant le run,
 * testcontainers, reste injoignable : limite dite), plus le proxy. Fermées en fin de run.
 * @param {string} base dossier du run @param {number[]} [extra]
 */
/** Le port est-il rouvert dans la sandbox Linux ? Moteurs de conteneurs et API de Mergerie fermés ; sous `ports_locaux`,
 *  seuls les ports listés. LA MÊME règle pour la carte du relais ET pour les sockets créées : une socket du dossier du
 *  relais, monté dans la sandbox, est joignable même absente de la carte (revue). */
function portRelaye(ctx) {
  const fermes = new Set(ctx.portsMoteurs || []);
  const permis = ctx.portsLocaux ? new Set(ctx.portsLocaux) : null;
  return (port) => !fermes.has(port) && (!permis || permis.has(port));
}

/** `garder(port)` : seuls ces ports ont une socket de relais (voir `portRelaye`). */
async function ouvrirReseau(base, extra = [], garder = () => true) {
  const dir = fs.mkdtempSync(path.join(base, 'verif-net-'));
  const tmp = path.join(dir, 'tmp');   // le `/tmp` du run dans la sandbox
  fs.mkdirSync(tmp, { mode: 0o700 });
  const serveurs = [];
  const carte = [];
  for (const port of [...new Set([...portsEcoute(), ...extra])].filter(garder)) {
    const sock = path.join(dir, `${port}.sock`);
    // eslint-disable-next-line no-await-in-loop
    await new Promise((resolve) => {
      /* Côté hôte, le service écoute sur 127.0.0.1 ou sur ::1 (revue n°2) : l'un, puis l'autre. */
      const s = net.createServer((c) => {
        c.pause();
        const relier = (amont) => { c.pipe(amont); amont.pipe(c); c.resume(); c.on('error', () => amont.destroy()); };
        const v4 = net.connect(port, '127.0.0.1');
        v4.once('connect', () => { relier(v4); v4.on('error', () => c.destroy()); });
        v4.once('error', () => {
          const v6 = net.connect(port, '::1');
          v6.once('connect', () => { relier(v6); v6.on('error', () => c.destroy()); });
          v6.once('error', () => c.destroy());
        });
      });
      s.on('error', () => resolve());
      s.listen(sock, () => { serveurs.push(s); carte.push([port, sock]); resolve(); });
    });
  }
  return {
    dir, carte, tmp,
    fermer: async () => {
      await Promise.all(serveurs.map((s) => new Promise((r) => s.close(() => r()))));
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best-effort */ }
    },
  };
}

/** Le message d'indisponibilité, avec ce qu'il faut faire. */
const conseil = (d) => t(`err.politique.isolation.${d.raison}`);

/** Un indice dans la sortie d'une commande en échec : ce qu'il faut demander à la DSI. */
function indice(sortie, ctx) {
  if (!ctx) return null;
  if (!ctx.docker && /docker\.sock|Cannot connect to the Docker daemon|testcontainers/i.test(sortie)) return t('log.verify.isolation-docker-refuse');
  return null;
}

/** Diagnostic (bandeau, démarrage) : l'isolation exigée ne peut pas tenir sur ce poste — la raison, ou `null`. */
function blocage() {
  if (!exigee()) return null;
  const d = disponible();
  if (!d.ok) return { raison: d.raison };
  try { require('./limites').exigerPossibles(); } catch { return { raison: 'limites-systemd' }; }   // eslint-disable-line global-require
  return null;
}

module.exports = { blocage, exigee, disponible, oublier, contexte, envelopper, profilMac, argsBwrap, conseil, indice, dockerPermis, SECRETS, portsEcoute, ouvrirReseau, portRelaye, inventaire };
