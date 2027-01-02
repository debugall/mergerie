'use strict';
/* CE QU'UN AGENT A LE DROIT DE FAIRE, SELON CE QU'ON LUI DEMANDE.
 *
 * `COPILOT_ARGS` — `--dangerously-skip-permissions`, `--yolo` — était préfixé à CHAQUE lancement :
 * review, question, exploration compris. « Lecture seule » n'était alors qu'une phrase du prompt,
 * et c'est justement là qu'arrive le texte le moins fiable — la description d'une merge request,
 * un diff, un rapport venu du dépôt partagé. Une consigne glissée dedans avait sous la main un
 * agent qui pouvait tout écrire et tout lancer.
 *
 * Vérifié contre le CLI, pas supposé :
 *   — `--permission-mode default` + `--allowedTools Read` sous `-p` : une écriture est REFUSÉE ;
 *   — `--disallowedTools …` sous `--dangerously-skip-permissions` : le refus TIENT, sous-agents
 *     compris ;
 *   — `--allowedTools …` sous `--dangerously-skip-permissions` : SANS EFFET. Une liste blanche
 *     n'a de valeur qu'une fois le mode large retiré — y compris celle d'un profil d'agent.
 *
 * DEUX SAVEURS.
 *   LECTURE (review, explication, question, exploration, question libre) : le mode large est
 *   retiré. Avec `--restricted` quand le CLI le connaît — sans outil qui exécute, sans WebFetch,
 *   sans les réglages du dépôt (`.claude/` de l'auteur de la MR), fichiers confinés au dossier de
 *   travail —, sinon `--permission-mode default` et une liste de lecture. Le résultat revient par
 *   la sortie standard : il n'y a rien à écrire.
 *   ÉCRITURE (codage, correction, convergence, hors dépôt) : le mode de l'utilisateur reste — un
 *   agent qui code doit lancer des tests —, mais les chemins de FUITE sont retirés : récupérer une
 *   page, envoyer vers un hôte, pousser, toucher aux remotes et à la configuration git. Ça réduit,
 *   ça n'empêche pas tout : un agent qui écrit du code peut en écrire un qui fuit. Ce qui borne
 *   les dégâts, c'est aussi ce qu'il n'a plus sous la main — le jeton (hors du clone) et
 *   l'environnement (en liste blanche).
 */
const { spawnSync } = require('node:child_process');
/* Le filtre du mode large vit dans `modelarge.js`, partagé avec chaque backend (`backends/`)
   sans qu'aucun des deux n'importe l'autre. */
const { sansModeLarge, modeLargeDans, jokersTropLarges, entreesListe, variablesLarges } = require('../core/modelarge');
const politique = require('../core/politique');
const conformite = require('./conformite');

/* SÉCURISÉ OU YOLO (ameliorations_proposal.md, §5). Un seul interrupteur, de poste
   (`agent_mode`, Réglages → Session IA). En YOLO — choisi exprès, le défaut est sécurisé — l'agent tourne SANS RESTRICTION du
   lanceur, toutes saveurs et tous backends confondus : `AGENT_ARGS` intact, pas de
   `--disallowedTools`, pas de sandbox, pas de liste blanche, pas de contrôle d'intégrité après
   coup. En SÉCURISÉ, tout ce qui suit dans ce fichier s'applique. Ce que yolo ne lève jamais :
   les limites du SERVEUR (jeton local sur /api/, Host, nonce, approbation, env en liste blanche —
   `envAgent` ne dépend pas du mode). Requis à l'appel : `config` ouvre la base. */
function modeSecurise() {
  if (modeForce) return modeForce === 'secure';
  try { const { getConfig } = require('../data/config'); return getConfig().agent_mode !== 'yolo'; } catch { return true; }
}

/* LE MODE IMPOSÉ LE TEMPS D'UN APPEL SYNCHRONE — l'export d'un script choisit yolo ou sécurisé pour
   SON agent, sans toucher au réglage du poste ni aux agents lancés au même moment. */
let modeForce = null;
function avecMode(mode, fn) {
  // Sous mode sécurisé imposé, aucun appel ne passe en yolo, même le temps d'un export.
  if (mode === 'yolo' && politique.agentsSecurises()) refuserLancement('yolo-interdit', 'yolo');
  const avant = modeForce;
  modeForce = mode;
  try { return fn(); } finally { modeForce = avant; }
}

/* ---------- LE REFUS SOUS POLITIQUE (secu_action_plan.md, P1) ----------
   Sous une politique qui impose le mode sécurisé, ce qui élargit les droits de l'agent n'est plus retiré
   en silence : le lancement est REFUSÉ, journalisé (`politique.refus`), et le message dit quoi retirer et
   où — sinon l'arrêt de tout le travail d'agent se lit comme une panne. Hors politique : rien de tout ça. */
const refuserLancement = (motif, detail) => conformite.refuser(motif, detail);
/** Refuse un lancement dont les arguments (`extra`, venus de l'utilisateur) ou l'environnement élargissent. */
function ecartConformite({ backend, argsUtilisateur }) {
  if (!politique.agentsSecurises()) return null;
  if (!modeSecurise()) return { motif: 'yolo-interdit', detail: 'yolo' };
  const larges = modeLargeDans(argsUtilisateur, backend);
  if (larges.length) return { motif: 'argument-large', detail: larges.join(', ') };
  const vars = variablesLarges(envAgent(backend));
  if (vars.length) return { motif: 'variable-large', detail: vars.join(', ') };
  return null;
}
/** Les listes de l'organisation (P2) sur les arguments, sans refuser : pour le bandeau. */
function ecartListes(argsUtilisateur) {
  if (!politique.appliquee()) return null;
  if ((argsUtilisateur || []).some((j) => String(j) === '--')) return { motif: 'argument-interdit', detail: '--' };
  const ml = require('../core/modelarge');
  const interdits = ml.argsInterditsDans(argsUtilisateur, politique.argsInterdits());
  if (interdits.length) return { motif: 'argument-interdit', detail: interdits.join(', ') };
  const autorises = politique.agents().args_autorises;
  const hors = autorises ? ml.optionsHorsListe(argsUtilisateur, autorises) : [];
  if (hors.length) return { motif: 'argument-non-autorise', detail: hors.join(', ') };
  return null;
}
function exigerConformite(p) {
  const e = ecartConformite(p);
  if (e) refuserLancement(e.motif, e.detail);
}
/** Refuse un profil dont la liste d'outils autorise toute commande (`Bash(*)`…). */
function exigerOutilsConformes(outils) {
  const liste = politique.agents().commandes_autorisees;
  if (liste) {
    const hors = require('../core/modelarge').commandesHorsListe(outils, liste);
    if (hors.length) refuserLancement('commande-non-autorisee', hors.join(', '));
  }
  if (!politique.agentsSecurises()) return;
  const jokers = jokersTropLarges(outils);
  if (jokers.length) refuserLancement('outil-large', jokers.join(', '));
}
/* `agent_write_allow` : sous politique, une entrée qui autorise toute commande est RETIRÉE au lancement (une
   base écrite directement ne passe pas) ; l'API l'a déjà refusée à l'écriture. */
function entreesAutorisees(texte) {
  let e = entreesListe(texte);
  const liste = politique.agents().commandes_autorisees;
  if (liste) {
    const hors = require('../core/modelarge').commandesHorsListe(e, liste);
    if (hors.length) politique.signalerRefus('agent', { motif: 'commande-non-autorisee', detail: hors.join(', ') });
    e = e.filter((x) => !hors.includes(x));
  }
  if (!politique.agentsSecurises()) return e;
  const jokers = jokersTropLarges(e);
  if (jokers.length) politique.signalerRefus('agent', { motif: 'outil-large', detail: jokers.join(', ') });
  return e.filter((x) => !jokers.includes(x));
}
/** Le contrôle d'intégrité après coup : en mode sécurisé, et toujours sous politique (P1). */
const integriteExigee = () => modeSecurise() || politique.appliquee();

const LECTURE = new Set(['review', 'explain', 'question', 'modify', 'explore', 'ask', 'test', 'check', 'security', 'probe', 'criteria', 'criteria-check', 'habits', 'rule-trial']);
const ECRITURE = new Set(['code', 'fix', 'converge', 'local', 'task', 'rebase']);

const OUTILS_LECTURE = ['Read', 'Glob', 'Grep', 'Bash(git log:*)', 'Bash(git show:*)', 'Bash(git diff:*)', 'Bash(git blame:*)'];
const INTERDITS_LECTURE = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'WebFetch', 'WebSearch'];
/* LA PASSE SÉCURITÉ (`review/securite.js`) lance `/security-review`, qui exécute à son chargement QUATRE commandes
   fixes (lues dans le binaire de Claude Code 2.1.355) et délègue à des sous-agents (`Task`) : refusées, la commande
   échoue avant de commencer. Ces quatre-là, À L'IDENTIQUE (règle sans `:*`) — jamais `git diff` à arguments libres,
   qui lit n'importe quel fichier (`--no-index /chemin /dev/null`, ou un chemin hors du dépôt) et en écrit
   (`--output`). Le diff de la MR sur SA base, Mergerie le calcule et le pose en fichier. Sous `--restricted`,
   `--tools` rend Bash disponible — borné par ces quatre règles. Toute autre lecture garde Bash fermé. */
const OUTILS_SECURITE = ['Task', 'Bash(git status)', 'Bash(git diff --name-only origin/HEAD...)',
  'Bash(git log --no-decorate origin/HEAD...)', 'Bash(git diff origin/HEAD...)'];
/* `git diff/log/show --output=<fichier>` ÉCRIT : une lecture qui a ces commandes (sans `--restricted`, ou la passe
   sécurité) les a sans cette option. Prouvé avec le CLI réel le 22 déc. 2026 : sans ces règles le fichier est
   écrit, avec elles l'appel est refusé. */
/* Défense en profondeur pour une lecture d'un CLI sans `--restricted` (`Bash(git diff:*)`…) : des motifs de
   texte, contournables par des guillemets — la vraie borne de ces CLI anciens reste le contrôle d'intégrité. */
const INTERDITS_GIT_SORTIE = ['Bash(git * --output*)', 'Bash(git *--output=*)', 'Bash(git * --no-index*)'];
const INTERDITS_ECRITURE = ['WebFetch', 'WebSearch', 'Bash(curl:*)', 'Bash(wget:*)', 'Bash(nc:*)', 'Bash(ssh:*)',
  'Bash(scp:*)', 'Bash(git push:*)', 'Bash(git remote:*)', 'Bash(git config:*)'];

/* LA BASE ET LE `.env` NE SE LISENT PAS. Les clones vivent sous le dossier de données
   (`<data>/clones/<projet>`) : la base est à `../../reviewer.db`, avec les jetons de
   `local_config`. Des règles `Read(//chemin absolu)` les ferment aux outils de fichiers de
   l'agent, dans TOUTES les saveurs — un refus tient même sous `--dangerously-skip-permissions`.
   Limite dite : un agent qui écrit a Bash, et `cat` n'est pas `Read`. Ce qui l'arrête là, c'est
   le jeton de forge hors de la base du clone et l'env filtré, pas cette règle. Requis ici, pas
   en tête : `paths` lit `MERGERIE_DATA_DIR` à son chargement. */
function interditsDonnees() {
  const path = require('node:path');
  const { DATA_DIR, ROOT } = require('../core/paths');
  const jetonlocal = require('../core/jetonlocal');
  const protocolesecret = require('../core/protocolesecret');
  const fs = require('node:fs');
  /* Le CLI compare au chemin RÉEL (`/var` → `/private/var` sur macOS) : on pose les deux. */
  const reels = (p) => { const r = [path.resolve(p)]; try { r.push(fs.realpathSync(p)); } catch { /* absent */ } return r; };
  const abs = (p) => `/${p}`.replace(/\\/g, '/');     // `//chemin` = absolu pour le CLI
  const cibles = [
    ...reels(DATA_DIR).map((d) => `${abs(d)}/reviewer.db*`),
    /* Le jeton de session local (lot B, S1) : lu par un agent, il ouvrirait l'API depuis SON
       Bash comme n'importe quel processus du poste. */
    ...reels(jetonlocal.FICHIER).map(abs),
    /* Le secret des nonces de protocole (lot D, revue) : lu par un agent, il pourrait forger
       n'importe quel bloc `<<<AGENT…>>>`/`<<<QUESTIONS…>>>` et le glisser dans un fichier qu'un
       AUTRE run lirait comme sa propre sortie. */
    ...reels(protocolesecret.FICHIER).map(abs),
    ...[path.join(ROOT, '.env'), path.join(process.cwd(), '.env')].flatMap(reels).map(abs),
  ];
  return [...new Set(cibles)].flatMap((c) => [`Read(${c})`, `Edit(${c})`]);
}

/* Ce que CE binaire sait faire, lu une fois dans son `--help`. Une option qu'il ne connaît pas
   ferait échouer chaque lancement : mieux vaut s'en passer et le savoir. */
/* Une entrée PAR BINAIRE : deux sessions sur deux profils (`agent/cli.js`) alternent, et un
   cache à une case relirait `--help` à chaque bascule. */
const capaciteCache = new Map();
function capacites(bin) {
  if (capaciteCache.has(bin)) return capaciteCache.get(bin);
  let aide = '';
  try { aide = String(spawnSync(bin, ['--help'], { encoding: 'utf8', timeout: 8000 }).stdout || ''); } catch { /* binaire absent */ }
  const cap = {
    bin,
    restricted: /--restricted\b/.test(aide),
    settingSources: /--setting-sources\b/.test(aide),
    strictMcp: /--strict-mcp-config\b/.test(aide),
    bare: /--bare\b/.test(aide),
    permissionPrompts: /--permission-prompts\b/.test(aide),
    settings: /--settings\b/.test(aide),
    denyTool: /--deny-tool\b/.test(aide),
    // `--output-format json` (Copilot : un événement JSON par ligne), à ne pas confondre avec le `stream-json` de claude.
    sortieJson: /--output-format\b[^\n]*(\n[^\n-][^\n]*){0,3}'json'/.test(aide),
    allowTool: /--allow-tool\b/.test(aide),
    allowAllTools: /--allow-all-tools\b/.test(aide),
    allowAllPaths: /--allow-all-paths\b/.test(aide),
    allowAllUrls: /--allow-all-urls\b/.test(aide),
    /* Ce que les AUTRES CLI savent dire (backends/codex.js, backends/gemini.js). */
    sandboxOpt: /--sandbox\b/.test(aide),
    fullAuto: /--full-auto\b/.test(aide),
    skipGitRepoCheck: /--skip-git-repo-check\b/.test(aide),
    cdOpt: /(^|\s)-C\b|--cd\b/.test(aide),
    approvalMode: /--approval-mode\b/.test(aide),
    /* Les options que l'aide annonce, et celles qui attendent une valeur (`--model <m>`, `--x=[v]`) : sous
       politique, un argument d'utilisateur qui FINIT par une option à valeur avalerait la première restriction
       que Mergerie ajoute après lui (`conformite.exigerArguments`). */
    ...optionsDeLAide(aide),
  };
  capaciteCache.set(bin, cap);
  return cap;
}
const oublierCapacites = () => { capaciteCache.clear(); };

/* LES OPTIONS DE L'AIDE, LIGNE PAR LIGNE : une ligne qui annonce une valeur (`<x>`, `[x]`, `=x`, une métavariable
   en MAJUSCULES) la donne à TOUS ses alias (`-m, --model <m>` : `-m` aussi). Dans le doute, une option est « à
   valeur » : sous politique, c'est un refus de plus, jamais une restriction avalée (`conformite.exigerArguments`). */
function optionsDeLAide(aide) {
  const connues = new Set();
  const aValeur = new Set();
  for (const ligne of String(aide || '').split('\n')) {
    const opts = [...ligne.matchAll(/(?:^|[\s,])(--?[A-Za-z][\w-]*)/g)].map((m) => m[1]);
    if (!opts.length) continue;
    const valeur = /[<[]|=\S|(?:^|[\s,])--?[A-Za-z][\w-]*\s+[A-Z][A-Z0-9_-]+\b/.test(ligne);
    for (const o of opts) { connues.add(o); if (valeur) aValeur.add(o); }
  }
  return { optionsConnues: [...connues], optionsAValeur: [...aValeur] };
}

/* Le backend que désigne `COPILOT_BIN` (plan_secure.md, lot A, S7/point 8) — d'après ce que le
   binaire répond à `--version`, PAS son seul nom : un wrapper neutre (`runPrompt`) qui relaie à
   `claude` sans le dire dans son propre nom désactivait toute la politique en silence. Le nom
   reste un REPLI quand `--version` ne dit rien de reconnaissable (binaire absent, ancien CLI
   sans cette sortie) ; `unknown` dans les deux cas — jamais un fail-open. */
const backendCache = new Map();
function backendDe(bin) {
  const b = String(bin || '');
  /* La clé porte le choix EXPLICITE du lancement (profil ou réglage) : le même binaire peut être
     « claude » pour un profil et « generic » pour un autre. */
  const profil = require('./cli').courant();
  const cle = `${profil ? profil.backend || 'auto' : ''}\u0000${b}`;
  if (backendCache.has(cle)) return backendCache.get(cle);
  /* La détection est dans le registre des backends (`backends/index.js`) : `--version`, puis le
     nom, `unknown` sinon — ou le choix explicite des Réglages. Requis ici, pas en tête : les
     backends n'importent jamais la politique, et la politique ne les charge qu'au besoin. */
  const val = require('./backends').detecter(b);
  backendCache.set(cle, val);
  return val;
}
const oublierBackend = () => { backendCache.clear(); };

/** Le niveau de garantie (`prouve` / `declare` / `allege`) du backend qui désigne `bin`. */
/* LA PREUVE DE SANDBOX NE VAUT QUE POUR LE BINAIRE PAR DÉFAUT : « Tester le sandbox » a constaté
   ce que CE CLI faisait. Un autre profil (`agent/cli.js`) est un autre programme — sa config est
   relue avec la preuve à zéro, et la politique d'écriture retombe sur la liste blanche. */
function configLancement() {
  const { getConfig } = require('../data/config');
  const cfg = getConfig();
  return require('./cli').courant() ? { ...cfg, agent_sandbox_verified: 0 } : cfg;
}

function niveauDe(bin) {
  let cfg = {};
  try { cfg = configLancement(); } catch { /* base absente : niveau lu sans réglage */ }
  if (cfg.agent_mode === 'yolo') return 'yolo';
  return require('./backends').niveau(backendDe(bin), capacites(bin), cfg);
}

/* FAIL-CLOSED (plan_secure.md, lot A, point 8) : une saveur qu'on ne sait pas NOMMER est traitée
   en LECTURE, jamais en écriture. L'inverse (l'ancien défaut) élargissait sans un mot dès qu'un
   appelant passait un `kind` mal orthographié ou nouveau. */
const saveurDe = (kind) => (ECRITURE.has(String(kind || '')) ? 'ecriture' : 'lecture');

/* Kinds qui n'ont besoin d'AUCUN réglage du dépôt — ni `CLAUDE.md`, ni `.claude/`, ni plugin —
   pour répondre : une question libre ou l'essai d'une session. `--bare` les coupe tous ; une
   review ou une exploration, elles, lisent le `CLAUDE.md` du dépôt comme contexte légitime et
   gardent `--setting-sources user` + `--strict-mcp-config` (lot A, point 6). */
const BARE_KINDS = new Set(['ask', 'test']);

/** Intersection outils-de-lecture × outils-du-profil — JAMAIS l'union (S3). Un profil qui ne
 *  demande rien (pas de liste, kind sans profil) laisse la liste de lecture intacte ; un
 *  chevauchement vide (syntaxe de motif différente) aussi, plutôt que de tout fermer. */
function retrecir(listeLecture, demandeProfil) {
  if (!demandeProfil || !demandeProfil.length) return listeLecture;
  const inter = listeLecture.filter((o) => demandeProfil.includes(o));
  return inter.length ? inter : listeLecture;
}

function argvLecture({ bin, extra, addDirs, allowedToolsProfil, kind }) {
  const cap = capacites(bin);
  const securite = kind === 'security';
  const base = retrecir(cap.restricted || securite ? OUTILS_LECTURE.slice(0, 3) : OUTILS_LECTURE, allowedToolsProfil);
  const outils = securite ? [...base, ...OUTILS_SECURITE] : base;
  const avecGit = outils.some((o) => o.startsWith('Bash('));
  /* `--bare` NE LIT QUE `ANTHROPIC_API_KEY` (ou un `apiKeyHelper`) : ni l'OAuth d'un abonnement, ni le trousseau
     (`claude --help`, 2.1.353). Sans clé dans l'env de l'agent, il répondait « Not logged in » à chaque question
     libre, essai d'agent, résumé de période et appel de plugin : ces kinds prennent alors la lecture restreinte, qui
     coupe aussi les réglages du dépôt (`--setting-sources user`, `--strict-mcp-config`). Et `MultiEdit` n'y est plus
     un outil connu : le refuser n'y ajoute qu'un avertissement. */
  const bare = cap.bare && BARE_KINDS.has(String(kind || '')) && !!envAgent('claude').ANTHROPIC_API_KEY;
  const disallowedTools = [...INTERDITS_LECTURE.filter((x) => !bare || x !== 'MultiEdit'), ...(avecGit ? INTERDITS_GIT_SORTIE : []), ...interditsDonnees()].join(',');
  const args = bare
    ? ['--bare', '--allowedTools', outils.join(','), '--disallowedTools', disallowedTools]
    : cap.restricted
      ? ['--restricted', ...(securite ? ['--tools', 'Read,Glob,Grep,Bash,Task'] : []), '--permission-mode', 'default', '--allowedTools', outils.join(','),
        '--disallowedTools', disallowedTools, ...(cap.strictMcp ? ['--strict-mcp-config'] : [])]
      : ['--permission-mode', 'default', '--allowedTools', outils.join(','),
        '--disallowedTools', disallowedTools,
        ...(cap.settingSources ? ['--setting-sources', 'user'] : []),
        ...(cap.strictMcp ? ['--strict-mcp-config'] : [])];
  for (const d of addDirs || []) args.push('--add-dir', String(d));
  return { extra: sansModeLarge(extra), args, lecture: true, note: null, mode: bare ? 'bare' : 'lecture' };
}

/* ---------------------------------------------------------------- écriture : sandbox du CLI */

/* Les fichiers qu'un agent en écriture ne doit JAMAIS pouvoir lire, sandbox ou pas : la base
   (jetons de forge, de Jira et des plugins), le jeton de session local (lot B), le `.env` du serveur, les
   identifiants du poste. Séparé de `interditsDonnees()` (une règle `Read(//chemin)` du CLI, qui
   ne connaît que Claude) : ici c'est la forme `denyRead` du réglage `--settings` du sandbox. */
function sandboxDenyRead() {
  const path = require('node:path');
  const { DATA_DIR, ROOT } = require('../core/paths');
  const jetonlocal = require('../core/jetonlocal');
  const protocolesecret = require('../core/protocolesecret');
  return [
    path.join(DATA_DIR, 'reviewer.db*'),
    jetonlocal.FICHIER,
    protocolesecret.FICHIER,
    path.join(DATA_DIR, 'shared'),
    path.join(ROOT, '.env'),
    '~/.ssh', '~/.aws', '~/.config/gh', '~/.netrc',
  ];
}

/** Le réglage `--settings` inline qui sandboxe l'agent en écriture : écriture bornée au dossier
 *  de travail et à un dossier temporaire, réseau fermé sauf les domaines nommés par
 *  `agent_sandbox_network_domains`, jeton GitHub jamais transmis en credential du sandbox. */
function sandboxSettings(cwd) {
  const os = require('node:os');
  const { getConfig } = require('../data/config');
  const cfg = getConfig();
  const domaines = String(cfg.agent_sandbox_network_domains || '').split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
  return {
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      filesystem: { allowWrite: [cwd || process.cwd(), os.tmpdir()], denyRead: sandboxDenyRead() },
      network: { allowedDomains: domaines, allowLocalBinding: false },
      credentials: { envVars: [{ name: 'GH_TOKEN', mode: 'deny' }] },
    },
  };
}

/* Les commandes des VÉRIFICATEURS APPROUVÉS sur ce poste (Réglages → Vérificateurs) : ce qu'on
   sait déjà vouloir laisser tourner sans surveillance — `npm test`, `npm run lint`… — devient la
   liste blanche du repli sans sandbox. Un vérificateur non approuvé n'y contribue rien : son
   contenu peut avoir changé par la synchro sans qu'on l'ait relu (`data/approbation.js`).
   L'ENTRÉE EST LA COMMANDE EXACTE, jamais `Bash(<programme>:*)` (revue de add-secure-layer-2) :
   un `:*` sur `npm` autorise aussi `npm exec`/`npm publish`/`npm run <n'importe quoi>`, sur
   `node` autorise `node -e "…"` — un shell complet, alors que seule LA commande approuvée doit
   tourner sans surveillance. */
function commandesVerificateursApprouves() {
  const db = require('../db');
  const approbation = require('../data/approbation');
  const out = new Set();
  for (const v of db.prepare('SELECT id FROM verifier').all()) {
    if (!approbation.verificateurApprouve(v.id)) continue;
    for (const c of db.prepare('SELECT command FROM verifier_command WHERE verifier_id = ? ORDER BY position').all(v.id)) {
      const cmd = String((c && c.command) || '').trim();
      if (cmd) out.add(`Bash(${cmd})`);
    }
  }
  return [...out];
}

/* Le sous-ensemble de git qu'une écriture sans sandbox peut lancer sans surveillance : jamais
   `push`, `remote` ni `config` (déjà dans `INTERDITS_ECRITURE`, répété nulle part ici — une
   seule liste qui dit ce qui fuit). */
/* `rebase` et `merge` : la mise à jour d'une branche par l'IA (« Mettre à jour avec l'IA ») lui
   demande `git rebase origin/<cible>` puis `git rebase --continue` — le fetch, lui, est fait par le
   pipeline avant le lancement. Sans eux, le flux échouait en sécurisé sur un refus de permission. */
const GIT_ALLOWLIST = ['status', 'log', 'show', 'diff', 'blame', 'add', 'commit', 'stash', 'checkout', 'rebase', 'merge'];

/** La liste blanche du mode `allowlist` (repli quand le sandbox manque ou n'est pas vérifié) :
 *  fichiers, le sous-ensemble de git, les commandes des vérificateurs approuvés, et ce que
 *  `agent_write_allow` (Réglages → Session IA) ajoute explicitement. */
function allowlistEcriture() {
  const { getConfig } = require('../data/config');
  const cfg = getConfig();
  const dits = entreesAutorisees(cfg.agent_write_allow)
    .map((c) => (c.startsWith('Bash(') || !/^[\w.-]+$/.test(c.split(':')[0]) ? c : `Bash(${c})`));
  return [...new Set([
    'Read', 'Edit', 'Write', 'MultiEdit', 'Glob', 'Grep',
    ...GIT_ALLOWLIST.map((s) => `Bash(git ${s}:*)`),
    ...commandesVerificateursApprouves(),
    ...dits,
  ])];
}

/* LA MÊME LISTE BLANCHE, DANS LA GRAMMAIRE DE COPILOT (`--allow-tool`). En mode non interactif,
   Copilot refuse tout outil qu'il n'est pas autorisé à lancer — « aucune approbation possible » :
   sans ces `--allow-tool`, une session d'écriture ne pouvait ni écrire un fichier ni lancer la
   moindre commande git, alors que Claude recevait sa liste (`allowlistEcriture`). `write` pour les
   fichiers, `shell(git <cmd>*)` pour le sous-ensemble de git, les commandes des vérificateurs
   approuvés telles quelles, et ce que `agent_write_allow` ajoute — `Bash(x)` traduit en `shell(x)`. */
/* Les préfixes qui lancent le programme qui les suit (`env X=1 npm test`, `nice make`, `timeout 60 ./run`). */
const ENVELOPPES = /^(env|command|exec|nice|nohup|time|stdbuf|ionice|caffeinate|sudo|doas|timeout|chrt|taskset)$/;
const commandeDe = (entree) => String(entree).replace(/^Bash\((.*)\)$/, '$1').trim();
/** Le PREMIER PROGRAMME réellement lancé, préfixes `VAR=…` et enveloppes retirés (revue de sécurité). */
function programmeDe(cmd) {
  const mots = commandeDe(cmd).replace(/:\*$/, '').split(/\s+/).filter(Boolean);
  let i = 0;
  while (i < mots.length) {
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(mots[i])) { i += 1; continue; }
    if (ENVELOPPES.test(mots[i])) { i += 1; while (i < mots.length && (/^-/.test(mots[i]) || /^\d+[smhd]?$/.test(mots[i]))) i += 1; continue; }
    break;
  }
  return mots[i] || '';
}
/* Exécute-t-elle un code que l'agent a pu écrire ? Un lanceur de scripts, un interpréteur, une enveloppe qu'on n'a pas su
   lire, ou un programme désigné par un CHEMIN (`./run.sh`, `bin/x`, `/usr/bin/git`) — sous Windows aussi (`\`). */
/* Revue de sécurité : une liste NOIRE ne se ferme pas (`rg --pre`, `sed e`, `sort --compress-program`, `tar
   --to-command`, `less`, `vim`…). Sous politique, sans liste de la DSI, seule passe une entrée dont le programme — mot
   de tête, sans enveloppe ni `VAR=` ni métacaractère — est l'un de ces outils, qui ne savent rien exécuter quels que
   soient leurs arguments. Tout le reste attend `agents.commandes_autorisees`. */
const SURS_SANS_LISTE = new Set(['ls', 'cat', 'head', 'tail', 'wc', 'grep', 'egrep', 'fgrep', 'jq', 'pwd', 'echo', 'printf', 'stat',
  'file', 'du', 'df', 'tree', 'basename', 'dirname', 'realpath', 'cut', 'tr', 'uniq', 'comm', 'nl', 'true', 'false', 'date', 'which']);
function executeCodeDuDepot(cmd) {
  const brut = commandeDe(cmd).replace(/:\*$/, '').trim();
  if (!brut || /[$`;&|<>()\\\n]/.test(brut)) return true;
  const tete = brut.split(/\s+/)[0];
  return !SURS_SANS_LISTE.has(tete) || programmeDe(cmd) !== tete;
}
function allowToolsCopilot() {
  /* `git --no-pager <sous>` : la forme que le CLI réel (1.0.129) écrit de lui-même pour `git status` — sans elle, la
     commande permise est refusée. Le garde admet `--no-pager`. */
  const out = ['write', ...GIT_ALLOWLIST.flatMap((s) => [`shell(git ${s}*)`, `shell(git --no-pager ${s}*)`])];
  try {
    /* Revue n°2 (P0.1) : SOUS POLITIQUE, pas de commandes de vérificateur. `npm test` après un `package.json` réécrit par
       l'agent exécute n'importe quoi, hors du bac à sable des vérificateurs et avec l'environnement de l'agent ; les
       vérificateurs tournent ensuite, isolés, dans la chaîne de validation. */
    if (!politique.appliquee()) for (const c of commandesVerificateursApprouves()) out.push(c.replace(/^Bash\((.*)\)$/, 'shell($1)'));
    const { getConfig } = require('../data/config');
    /* Revue : pour la même raison, sous politique, une entrée d'`agent_write_allow` qui lance un SCRIPT DU DÉPÔT
       (`npm test`, `make`, `./gradlew`…) n'est donnée à Copilot que si la DSI l'a listée (`agents.commandes_autorisees`) :
       le poste seul ne décide pas d'exécuter, hors bac à sable, un code que l'agent vient de réécrire. */
    const dsi = politique.appliquee() && Array.isArray(politique.agents().commandes_autorisees);
    for (const c of entreesAutorisees(getConfig().agent_write_allow)) {
      if (politique.appliquee() && !dsi && executeCodeDuDepot(c)) {
        politique.signalerRefus('agent', { motif: 'commande-hors-liste', detail: c });
        continue;
      }
      out.push(c.replace(/^Bash\((.*)\)$/, 'shell($1)').replace(/:\*\)$/, '*)'));
    }
  } catch { /* base absente : la liste de base suffit */ }
  return [...new Set(out)];
}

/**
 * L'argv d'une saveur d'écriture (plan_secure.md, lot A) : plus jamais de mode large. Trois
 * modes, réglage de poste `agent_write_mode` (Réglages → Session IA) :
 *   — `sandbox` (défaut) ET vérifié (`agent_sandbox_verified`, posé par le bouton « Tester le
 *     sandbox », jamais par un simple `PUT /api/config`) : `--settings` sandboxé, filesystem et
 *     réseau bornés par le CLI lui-même.
 *   — `sandbox` NON vérifié, ou `allowlist` explicite : repli en liste blanche de commandes
 *     (`allowlistEcriture`), sans sandbox — moins sûr, mais jamais un mode large.
 *   — `large` : l'ancien comportement (`--dangerously-skip-permissions` intact), jamais le
 *     défaut d'un réglage mal lu (`data/config.js` s'en assure), un bandeau rouge le rappelle.
 */
function argvEcriture({ bin, extra, profil, addDirs, cwd }) {
  const disallowedTools = [...INTERDITS_ECRITURE, ...interditsDonnees()].join(',');
  if (profil) {
    /* Un profil de CODAGE porte ses propres permissions (`args.js`, ajoutées par l'appelant) :
       policy.js n'y ajoute que les interdits de fuite et, quand il est vérifié, le sandbox —
       qui ne retire rien qu'un profil aurait explicitement demandé, il borne le système de
       fichiers et le réseau autour de lui. */
    const cfg = configLancement();
    const args = ['--disallowedTools', disallowedTools];
    if ((cfg.agent_write_mode || 'sandbox') === 'sandbox' && cfg.agent_sandbox_verified && capacites(bin).settings) {
      args.push('--settings', JSON.stringify(sandboxSettings(cwd)));
    }
    return { extra: sansModeLarge(extra), args, lecture: false, note: null, mode: 'profil' };
  }

  const cfg = configLancement();
  const mode = cfg.agent_write_mode || 'sandbox';

  // Sous politique, `large` est déjà lu `allowlist` (`politique.superposer`) ; la garde ici tient même sans.
  if (mode === 'large' && !politique.agentsSecurises()) {
    return { extra, args: ['--disallowedTools', disallowedTools], lecture: false, note: null, mode: 'large' };
  }

  const cap = capacites(bin);
  const base = ['--permission-mode', 'acceptEdits', ...(cap.permissionPrompts ? ['--permission-prompts', 'none'] : []), '--disallowedTools', disallowedTools];
  for (const d of addDirs || []) base.push('--add-dir', String(d));

  if (mode === 'sandbox' && cfg.agent_sandbox_verified && cap.settings) {
    return {
      extra: sansModeLarge(extra),
      args: [...base, '--allowedTools', 'Read,Edit,Write,MultiEdit,Glob,Grep,Bash', '--settings', JSON.stringify(sandboxSettings(cwd))],
      lecture: false, note: null, mode: 'sandbox',
    };
  }
  return {
    extra: sansModeLarge(extra),
    args: [...base, '--allowedTools', allowlistEcriture().join(',')],
    lecture: false,
    note: null,
    mode: 'allowlist',
    sandboxDemandeNonVerifie: mode === 'sandbox',
  };
}

/* ---------------------------------------------------------------- copilot */

/* LES RESTRICTIONS QU'UN COPILOT ADMINISTRÉ DOIT PORTER (retours RSSI, R1) : ce que `conformite.exigerArgvCopilot`
   cherche dans l'argv FINAL. Les refus réseau d'une écriture ; `write` et `shell(*)` pour une lecture. */
const DENY_ECRITURE_COPILOT = ['shell(git push*)', 'shell(curl*)', 'shell(wget*)', 'shell(nc*)', 'shell(ssh*)', 'shell(scp*)'];
const DENY_LECTURE_COPILOT = ['write', 'shell(*)'];

function argvCopilot({ extra, kind, bin }) {
  const lecture = saveurDe(kind) === 'lecture';
  const cap = capacites(bin || 'copilot');
  /* SOUS POLITIQUE (R1) : aucun mécanisme dégradé. Une option large dans `COPILOT_ARGS` est REFUSÉE (pas retirée en
     silence) ; une écriture exige `--deny-tool` ET `--allow-tool`, une lecture `--deny-tool` ; Mergerie n'ajoute
     jamais `--allow-all-tools`. Hors politique : le comportement d'avant, dégradation dite au journal. */
  if (politique.appliquee()) {
    const conformite = require('./conformite');
    const larges = (extra || []).map(String).filter((x) => conformite.LARGES_COPILOT.test(x));
    if (larges.length) conformite.refuser('copilot-argv-large', larges.join(', '));
    if (!cap.denyTool) conformite.refuser('copilot-allege', '--deny-tool');
    if (!lecture && !cap.allowTool) conformite.refuser('copilot-ecriture-non-restreinte', '--allow-tool');
  }
  /* `extra` (COPILOT_ARGS) PASSE PAR LE MÊME FILTRE QUE CLAUDE : `LARGES` connaît
     `--allow-all-tools`, l'équivalent Copilot du mode large, précisément pour ce backend — le
     laisser passer intact aurait rouvert par COPILOT_ARGS ce que policy.js ferme partout
     ailleurs (plan_secure.md, lot A, S4). */
  const sansLarge = sansModeLarge(extra);
  /* LE DOSSIER TEMPORAIRE, SOUS POLITIQUE (constaté avec le CLI réel 1.0.129, 20 déc. 2026) : le CLI donne d'office
     l'accès à `TMPDIR` ET à `/tmp`, hors du dossier de travail — la preuve y a écrit. `--disallow-temp-dir` le ferme,
     quand le CLI la connaît ; sinon la batterie de preuve voit la fuite. Hors politique : inchangé. */
  const sansTemp = politique.appliquee() && (cap.optionsConnues || []).includes('--disallow-temp-dir') ? ['--disallow-temp-dir'] : [];
  if (!lecture) {
    /* Écriture : restreindre ce qui fuit, quand le binaire le sait faire — sondé une fois via
       `--help` (lot A, point 7). Un CLI qui ne connaît pas `--deny-tool` reçoit `extra` (mode
       large excepté) intact : c'est la limite documentée du backend Copilot (`SECURITY.md`). */
    /* UNE ÉCRITURE DOIT POUVOIR ÉCRIRE. En `-p`, Copilot refuse tout outil qu'on ne lui a pas
       autorisé : des refus seuls, ou rien du tout, font une session de codage qui ne peut ni
       écrire un fichier ni lancer git. La liste blanche quand le CLI la connaît ; sinon
       `--allow-all-tools`, dit au journal ; sans aucune des deux, le CLI est trop ancien pour
       qu'on y puisse quoi que ce soit — dit aussi. */
    const args = [...sansTemp, ...(cap.denyTool ? DENY_ECRITURE_COPILOT.flatMap((d) => ['--deny-tool', d]) : [])];
    if (cap.allowTool) {
      for (const o of allowToolsCopilot()) args.push('--allow-tool', o);
      return { extra: sansLarge, args, lecture, note: cap.denyTool ? null : 'copilot-ecriture-non-restreinte', mode: 'copilot' };
    }
    if (cap.allowAllTools) args.push('--allow-all-tools');
    return { extra: sansLarge, args, lecture, note: 'copilot-ecriture-non-restreinte', mode: 'copilot' };
  }
  /* Lecture : sans `--deny-tool`, ce backend ne sait pas se restreindre. On ne REFUSE plus (la
     sonde ne bloque aucun CLI) : niveau `allege`, dit au journal, et le contrôle d'intégrité
     après coup (`git/integrite.js`) fait foi — une lecture qui a écrit est marquée compromise. */
  if (!cap.denyTool) {
    return { extra: sansLarge, args: [], lecture, note: 'copilot-lecture-non-restreinte', mode: 'allege' };
  }
  return {
    extra: sansLarge, args: [...sansTemp, ...DENY_LECTURE_COPILOT.flatMap((d) => ['--deny-tool', d])],
    lecture, note: null, mode: 'copilot',
  };
}

/**
 * L'argv de permission pour un lancement.
 * @param {object} p
 * @param {'claude'|'copilot'|string} p.backend
 * @param {string} p.bin
 * @param {string[]} p.extra  `COPILOT_ARGS` découpé
 * @param {string} p.kind     la saveur demandée
 * @param {boolean} p.profil  un profil de CODAGE porte ses propres permissions (jamais un profil
 *                            d'exploration : celui-ci passe TOUJOURS par la branche lecture)
 * @param {string[]} p.addDirs dossiers hors du dossier de travail que la lecture doit voir
 *                             (les projets liés d'une review, montés par lien symbolique)
 * @param {string[]} p.allowedToolsProfil outils demandés par un profil de LECTURE — rétrécit la
 *                             liste de lecture, ne l'élargit jamais (S3)
 * @param {string} p.cwd      dossier de travail — borne l'écriture du sandbox
 * @returns {{ extra: string[], args: string[], lecture: boolean, note: string|null, mode: string }}
 */
function argvPermissions(p) {
  politique.aJour();   // revue n°2 (P0.5) : la politique en vigueur à l'instant du lancement
  require('../data/audit-envoi').exigerRemontee('agent');   // revue n°2 (P1.2) : `audit.bloquer_si_retard`
  const { backend, bin, extra = [], kind } = p;
  exigerConformite({ backend, argsUtilisateur: extra });
  /* P2 : les listes de l'organisation, le binaire (version, paquet, empreinte, `allege`), l'identité, la
     preuve. Chaque contrôle ne joue que si sa clé est posée ; `conformite` rend ce que le journal écrit. */
  /* Le dernier argument se juge sur la liste ÉMISE : en mode sécurisé, `sansModeLarge` aura retiré `--yolo` & co,
     et `--model --yolo` finirait par `--model`. */
  conformite.exigerArguments(extra, politique.appliquee() ? capacites(bin) : null, modeSecurise() ? sansModeLarge(extra) : extra);
  const info = conformite.exigerBinaire({ backend, bin, cap: politique.appliquee() ? capacites(bin) : null });
  const identite = conformite.exigerIdentite(backend, envAgent(backend));
  conformite.exigerPreuve(backend, saveurDe(kind) === 'ecriture', info);
  const pol = argvSelonMode(p);
  if (info || identite) {
    pol.conformite = { backend, version: info && info.version, chemin: info && info.reel, empreinte: info && info.empreinte, identite: identite || '—' };
    require('../core/events').emit('politique.lancement', pol.conformite).catch(() => {});
  }
  /* L'AUDIT (P6) : chaque lancement, sous politique ou non — l'audit ne l'écrit que si sa clé est posée. Le binaire
     vient du cache rempli par `conformite.preparer` : aucune relecture ici. */
  const bi = info || conformite.infoBinaire(bin);
  require('../core/events').emit('agent.lancement', {
    backend, niveau: niveauDe(bin), mode: modeSecurise() ? 'securise' : 'libre', saveur: saveurDe(kind), depot: p.cwd || null,
    // Le niveau EFFECTIF (R1) : le mode retenu par le lanceur et les restrictions qu'il pose, par nom.
    restrictions: { mode: pol.mode, refuses: valeursDe(pol.args, '--deny-tool'), autorises: valeursDe(pol.args, '--allow-tool').length, larges: (pol.args || []).filter((x) => /^--(allow-all|yolo|dangerously)/.test(String(x))) },
    chemin: bi ? bi.reel : bin, version: bi ? bi.version : null, empreinte: bi ? bi.empreinte : null, identite: identite || null,
  }).catch(() => {});
  return pol;
}
/** R1 : l'argv FINAL d'un Copilot sous politique (prompt exclu), contrôlé juste avant `spawn`. Rend le résumé à
    écrire au journal, ou `null` (autre backend, hors politique). */
/* `sansPreuve` : la batterie de preuve contrôle son argv sans exiger la preuve qu'elle est en train de produire. */
function controlerArgvFinal({ backend, bin, lecture, argv, sansPreuve = false }) {
  if (backend !== 'copilot') return null;
  const conformite = require('./conformite');
  const r = conformite.exigerArgvCopilot(argv, {
    ecriture: !lecture, cap: capacites(bin), attendus: lecture ? DENY_LECTURE_COPILOT : DENY_ECRITURE_COPILOT,
  });
  if (r && !sansPreuve) conformite.exigerPreuveRestrictions(bin, !lecture, r.restrictions);
  return r;
}
const valeursDe = (args, opt) => (args || []).map(String).flatMap((x, i, a) => (x === opt ? [a[i + 1]] : x.startsWith(`${opt}=`) ? [x.slice(opt.length + 1)] : []));
function argvSelonMode({ backend, bin, extra = [], kind, profil = false, addDirs = [], allowedToolsProfil = [], cwd }) {
  /* Sous politique, Copilot passe TOUJOURS par ses restrictions (R1), même en yolo : le yolo de Copilot est
     `--allow-all-tools`, interdit en mode administré. Hors politique : inchangé. */
  if (backend === 'copilot' && politique.appliquee()) return argvCopilot({ extra, kind, bin });
  if (!modeSecurise()) return argvYolo({ extra, kind, addDirs, backend, bin });
  if (backend === 'copilot') return argvCopilot({ extra, kind, bin });
  if (backend !== 'claude') {
    /* codex, gemini, un CLI inconnu : c'est le backend qui dit comment se borne sa lecture et
       son écriture (`backends/<id>.js`), avec les capacités lues dans son `--help`. */
    const be = require('./backends').pour(backend);
    return be.argv({ lecture: saveurDe(kind) === 'lecture', extra, cap: capacites(bin), cwd, kind });
  }
  if (saveurDe(kind) === 'lecture') return argvLecture({ bin, extra, addDirs, allowedToolsProfil, kind });
  return argvEcriture({ bin, extra, profil, addDirs, cwd });
}

/* LE MODE YOLO : l'argv est rendu tel quel — `extra` (AGENT_ARGS) intact, mode large compris,
   aucune option ajoutée hormis les dossiers liés qu'une lecture doit voir. `mode: 'yolo'` est
   l'échappatoire NOMMÉE que `npm run check` reconnaît, comme `mode: 'large'`. */
function argvYolo({ extra, kind, addDirs, backend, bin }) {
  const args = [];
  let note = null;
  let noteVars = null;
  for (const d of addDirs || []) args.push('--add-dir', String(d));
  /* « PLANIFIER D'ABORD » N'EST PAS UNE RESTRICTION DE SÉCURITÉ, c'est ce que la session demande :
     un plan, pas du code. Le mode plan de Claude est ce qui le garantit, yolo ou non ; un autre
     backend s'en remet à la consigne (et la passe suivante repart d'un clone propre). */
  if (kind === 'plan' && backend === 'claude') args.push('--permission-mode', 'plan');
  /* YOLO SANS PERMISSION N'EST PAS UN CHOIX, c'est un état incohérent : en non-interactif, chaque
     CLI refuse ce qu'on ne lui a pas autorisé — « je n'ai pas pu écrire review.md », et le repli
     sur la sortie standard prenait cette phrase pour le rapport. Yolo veut dire « sans
     restriction » : on pose le mode large du backend nous-mêmes quand les arguments ne disent
     rien des permissions. Claude en « planifier d'abord » garde son mode plan, qui en tient lieu. */
  const a = extra || [];
  const large = modeLargeDe(backend);
  const dejaDit = large && large.dits.some((d) => a.some((x) => x === d || String(x).startsWith(`${d}=`)));
  if (large && !dejaDit && !(kind === 'plan' && backend === 'claude')) {
    args.push(large.flag);
    note = 'yolo-sans-restriction';
    noteVars = { flag: large.flag };
  }
  /* COPILOT : `--allow-all-tools` lève les validations d'OUTILS, pas la clôture des CHEMINS — un
     fichier hors du répertoire courant reste « accès refusé » en lecture comme en écriture, et les
     URL ont leur propre liste. Yolo ne bloque rien : on lève aussi ces deux-là quand le CLI les connaît. */
  if (backend === 'copilot') {
    const cap = capacites(bin || 'copilot');
    const deja = (f) => a.some((x) => x === f);
    if (cap.allowAllPaths && !deja('--allow-all-paths')) args.push('--allow-all-paths');
    if (cap.allowAllUrls && !deja('--allow-all-urls')) args.push('--allow-all-urls');
  }
  return { extra: [...a], args, lecture: saveurDe(kind) === 'lecture', note, noteVars, mode: 'yolo' };
}

/* Le mode large de chaque CLI connu, et les options qui disent déjà quelque chose des permissions
   (on ne pose rien par-dessus un choix explicite). Les mêmes drapeaux que `modelarge.js` retire
   en sécurisé — ici, c'est en yolo qu'on les AJOUTE. */
function modeLargeDe(backend) {
  switch (backend) {
    case 'claude': return { flag: '--dangerously-skip-permissions', dits: ['--dangerously-skip-permissions', '--allow-dangerously-skip-permissions', '--permission-mode', '--allowedTools'] };
    case 'copilot': return { flag: '--allow-all-tools', dits: ['--allow-all-tools', '--allow-tool'] };
    case 'codex': return { flag: '--dangerously-bypass-approvals-and-sandbox', dits: ['--dangerously-bypass-approvals-and-sandbox', '--full-auto', '--sandbox', '--ask-for-approval', '-a'] };
    case 'gemini': return { flag: '--yolo', dits: ['--yolo', '-y', '--approval-mode'] };
    default: return null;
  }
}

/** Vrai quand ce lancement ne pourra PAS écrire son document : saveur de lecture, en mode
    sécurisé, sur un backend qui borne sa lecture. Le prompt demande alors la réponse finale comme
    résultat, au lieu d'un fichier refusé d'avance. En yolo, l'agent écrit son fichier comme avant.
    COPILOT COMPTE AUSSI, dès que le CLI connaît `--deny-tool` : `argvCopilot` lui retire alors
    `write` et `shell(*)`. Il manquait ici — la mise à jour de connaissance d'un agent de domaine,
    sur ce backend, recevait « écris UNIQUEMENT dans le fichier, ne duplique rien sur la sortie »
    et un lanceur qui refusait chaque écriture : l'agent rendait une réponse vide, et le repli sur
    la sortie standard prenait son journal pour la connaissance. */
function sortieSurStdout(kind, bin) {
  if (!modeSecurise() || saveurDe(kind) !== 'lecture') return false;
  const be = backendDe(bin);
  /* Copilot : avec `--deny-tool write` l'écriture est refusée ; SANS `--deny-tool`, le CLI ne
     reçoit aucune permission et refuse tout outil en `-p` — dans les deux cas, pas de fichier. */
  return ['claude', 'codex', 'gemini', 'copilot'].includes(be);
}

/* ---------------------------------------------------------------- les bornes */

/* LE NOMBRE DE TOURS ET LA DÉPENSE DU JOUR (Réglages → IA). Lus à chaque lancement : un
   plafond qu'on vient de baisser vaut pour le prochain agent. Requis ici : `config` ouvre la
   base, ce que ce module ne fait pas à son chargement. */
function bornes() {
  const { getConfig } = require('../data/config');
  const c = getConfig();
  const mt = Number(c.agent_max_turns);
  const budget = Number(c.agent_daily_budget_usd);
  return {
    maxTurns: Number.isFinite(mt) && mt >= 0 ? mt : 200,
    budget: Number.isFinite(budget) && budget > 0 ? budget : 0,
  };
}

/** Ce qui a été dépensé aujourd'hui (heure locale), d'après ce que les CLI ont rapporté. */
function depenseDuJour() {
  const db = require('../db');
  const debut = new Date();
  debut.setHours(0, 0, 0, 0);
  const r = db.prepare('SELECT COALESCE(SUM(cost_usd), 0) AS s FROM usage WHERE created_at >= ?').get(debut.toISOString());
  return Number(r && r.s) || 0;
}

/** Refuse le lancement quand la dépense du jour a atteint le plafond. */
function exigerBudget() {
  const { budget } = bornes();
  if (!budget) return;
  const spent = depenseDuJour();
  if (spent >= budget) {
    const { t } = require('../core/i18n');
    const e = new Error(t('err.budget.daily', { spent: spent.toFixed(2), cap: budget.toFixed(2) }));
    e.code = 'BUDGET';
    throw e;
  }
}

/** `--max-turns` quand ni le profil ni `COPILOT_ARGS` n'en posent — claude seulement. */
function argsMaxTurns(backend, deja) {
  if (backend !== 'claude' || (deja || []).some((a) => String(a).startsWith('--max-turns'))) return [];
  const { maxTurns } = bornes();
  return maxTurns > 0 ? ['--max-turns', String(maxTurns)] : [];
}

/* ---------------------------------------------------------------- l'environnement de l'agent */

/* L'AGENT N'HÉRITE PLUS DE TOUT. Il recevait `process.env` entier — le `.env` compris, avec ce
   qu'on y met (jetons d'autres outils, `MERGERIE_ACCESS_TOKEN`). Une liste blanche : ce dont un
   agent a besoin pour trouver ses outils, sa configuration, son compte et son proxy. Les
   variables d'authentification du fournisseur (Anthropic, Bedrock, Vertex) passent pour claude ;
   celles de GitHub seulement pour copilot, qui en a besoin. */
const NOMS = new Set(['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'TERM', 'TMPDIR', 'TMP', 'TEMP',
  'SSH_AUTH_SOCK', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
  'http_proxy', 'https_proxy', 'HTTP_PROXY', 'HTTPS_PROXY', 'no_proxy', 'NO_PROXY', 'all_proxy', 'ALL_PROXY',
  'SystemRoot', 'SYSTEMROOT', 'ComSpec', 'COMSPEC', 'PATHEXT', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE',
  'HOMEDRIVE', 'HOMEPATH', 'ProgramData', 'ProgramFiles', 'WINDIR',
  'GOOGLE_APPLICATION_CREDENTIALS', 'CLOUD_ML_REGION',
  /* Les chaînes d'outils : un agent qui code lance les tests du projet, et `mvn`, `go`, `cargo`
     ou un virtualenv ne se trouvent pas sans elles. Aucune ne porte de secret. */
  'JAVA_HOME', 'GOPATH', 'GOROOT', 'GOMODCACHE', 'CARGO_HOME', 'RUSTUP_HOME', 'NVM_DIR', 'NVM_BIN',
  'PYENV_ROOT', 'VIRTUAL_ENV', 'CONDA_PREFIX', 'SDKMAN_DIR', 'GRADLE_USER_HOME', 'M2_HOME', 'MAVEN_HOME',
  'ANDROID_HOME', 'ANDROID_SDK_ROOT', 'DOTNET_ROOT', 'COREPACK_HOME', 'PNPM_HOME', 'BUN_INSTALL', 'DENO_DIR']);
const PREFIXES_COMMUNS = ['LC_', 'XDG_'];
const PREFIXES = {
  claude: ['ANTHROPIC_', 'CLAUDE_', 'AWS_', 'VERTEX_'],
  copilot: ['COPILOT_', 'GH_', 'GITHUB_'],
  codex: ['OPENAI_', 'CODEX_'],
  gemini: ['GEMINI_', 'GOOGLE_'],
};

/* `MERGERIE_AGENT_ENV=NOM1,NOM2` ajoute des noms à la liste — le besoin d'un projet qu'on ne
   devine pas (`DATABASE_URL` de test, `KUBECONFIG`…). C'est un choix de l'utilisateur, fait dans
   SON `.env` : il sait ce qu'il donne. */
function agentEnvRegle() {
  const out = {};
  let brut = '';
  /* Le profil du lancement en cours (`agent/cli.js`) porte SES variables, qui REMPLACENT celles
     du défaut : un profil se suffit — l'Ollama de l'un ne doit pas hériter du proxy de l'autre. */
  const profil = require('./cli').courant();
  if (profil) brut = String(profil.env || '');
  else { try { brut = String(require('../data/config').getConfig().agent_env || ''); } catch { return out; } }
  for (const l of brut.split('\n')) {
    const i = l.indexOf('=');
    if (i > 0 && !/^MERGERIE_/i.test(l.slice(0, i))) out[l.slice(0, i).trim()] = l.slice(i + 1);
  }
  return out;
}
function envAgent(backend, source = process.env) {
  const prefixes = [...PREFIXES_COMMUNS, ...(PREFIXES[backend] || Object.values(PREFIXES).flat())];
  const enPlus = new Set(String(source.MERGERIE_AGENT_ENV || '').split(',').map((x) => x.trim()).filter(Boolean));
  const env = {};
  for (const [k, v] of Object.entries(source)) {
    if (NOMS.has(k) || enPlus.has(k) || prefixes.some((p) => k.startsWith(p))) env[k] = v;
  }
  /* LES VARIABLES RÉGLÉES À L'ÉCRAN (Réglages → Session IA) passent TOUJOURS, et priment sur le
     shell : l'utilisateur les a écrites pour cet agent. `source` explicite = un test sur la règle
     nue, sans base : on n'y ajoute rien. */
  if (source === process.env) Object.assign(env, agentEnvRegle());
  // Ce que Mergerie lui-même porte ne va jamais à l'agent, quel que soit son préfixe.
  delete env.MERGERIE_ACCESS_TOKEN;
  // `COPILOT_BIN`/`COPILOT_ARGS` sont les réglages de Mergerie, pas ceux de l'agent.
  delete env.COPILOT_ARGS;
  const filtre = conformite.filtrerEnv(backend, env);
  /* Revue n°2 (P0.1) : sous politique, le git de Copilot passe par le garde (`git-garde.js`). `source` explicite = un
     test sur la règle nue : rien n'est ajouté. */
  if (backend === 'copilot' && source === process.env && politique.appliquee()) return require('./git-garde-env').garder(filtre);
  return filtre;
}

module.exports = {
  LECTURE, ECRITURE, modeSecurise, avecMode, ecartConformite, ecartListes, argvCopilot, exigerConformite, exigerOutilsConformes, integriteExigee, backendDe, oublierBackend, niveauDe, saveurDe, sortieSurStdout, bornes, depenseDuJour, exigerBudget, argsMaxTurns, sansModeLarge, argvPermissions, capacites, oublierCapacites, envAgent,
  OUTILS_LECTURE, INTERDITS_LECTURE, INTERDITS_GIT_SORTIE, INTERDITS_ECRITURE, interditsDonnees, allowToolsCopilot, executeCodeDuDepot,
  // Pour `docs/admin/COPILOT.md`, généré depuis ce code (`scripts/doc-copilot.js`).
  NOMS_ENV: [...NOMS], PREFIXES_ENV: { communs: PREFIXES_COMMUNS, ...PREFIXES },
  allowlistEcriture, sandboxSettings, BARE_KINDS, controlerArgvFinal, DENY_ECRITURE_COPILOT, DENY_LECTURE_COPILOT,
};
