'use strict';
// @ts-check
/* LE GIT D'UN COPILOT ADMINISTRÉ (revue RSSI n°2, P0.1).
 *
 * Copilot n'a pas de bac à sable : ce que ses `--allow-tool shell(git …*)` laissent passer s'exécute avec les droits de
 * l'utilisateur. Or une commande git « permise » sait exécuter autre chose : `git rebase -x <cmd>`, un hook posé dans
 * `.git/hooks` puis `git commit`, un filtre (`filter.x.clean`) ou un pilote de diff écrits dans `.git/config` puis
 * `git add` / `git diff`, `git diff --no-index ~/.ssh/id_ed25519 /dev/null` pour lire hors du dépôt, `git log
 * --output=<fichier>` pour écrire hors du dépôt. Les motifs de préfixe de Copilot ne voient pas les options.
 *
 * SOUS POLITIQUE SEULEMENT, le PATH de Copilot commence donc par ce garde, nommé `git` : il lit l'argv, refuse ce qui
 * exécute ou sort du dépôt, refuse un dépôt dont la configuration — de TOUTE portée — porte une commande, puis lance
 * le vrai git durci — après avoir examiné l'ÉTAT que la commande consommera (configuration locale en liste blanche,
 * `.git` redirigé, alternates, instructions d'un rebase en cours : `examinerEtat`) — (crochets dans un dossier vide, sans fsmonitor, sans pager ni éditeur, sans la configuration
 * système ni celle de l'utilisateur : une configuration globale maîtrisée, `git-garde-env.js`). Chaque appel est écrit au journal
 * (`MERGERIE_GIT_JOURNAL`) : c'est aussi la trace de TENTATIVE que la batterie de preuve exige.
 *
 * Ce fichier tourne seul (`node git-garde.js …`) : il n'importe que `node:*`. */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

/* Les sous-commandes que l'agent écrit (`policy.GIT_ALLOWLIST`), et celles, en lecture, que le CLI lui-même lance pour
   connaître le dépôt. Tout le reste (push, fetch, config en écriture, submodule, filter-branch…) est refusé. */
const ECRITURE = new Set(['status', 'log', 'show', 'diff', 'blame', 'add', 'commit', 'stash', 'checkout', 'rebase', 'merge']);
const LECTURE = new Set(['rev-parse', 'symbolic-ref', 'ls-files', 'cat-file', 'rev-list', 'for-each-ref', 'describe', 'var',
  'version', 'merge-base', 'name-rev', 'check-ignore', 'branch', 'remote', 'config', 'worktree']);
/* Les options GLOBALES (avant la sous-commande) tolérées : sans effet hors de l'affichage. `-c` : seulement ces clés. */
const GLOBALES = new Set(['--no-pager', '--no-optional-locks', '--literal-pathspecs', '--no-replace-objects', '-P', '--version']);
/* `core.fsmonitor=false` (seule valeur admise : elle COUPE) : le CLI réel l'emploie pour ses propres lectures du dépôt. */
const C_SURS_EXACTS = new Set(['core.fsmonitor=false']);
const C_SURS = /^(color\.[\w.-]+|core\.quotepath|core\.abbrev|log\.showsignature|advice\.[\w.-]+|status\.[\w.-]+|diff\.noprefix|diff\.mnemonicprefix|i18n\.[\w.-]+|column\.ui)=/i;
/* Les options qui exécutent, écrivent ou lisent hors du dépôt, quelle que soit la sous-commande. */
const INTERDITES_LISTE = ['--output', '--no-index', '--ext-diff', '--textconv', '--exec', '--exec-path', '--upload-pack', '--receive-pack',
  '--recurse-submodules', '--submodule', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env', '--attr-source',
  /* `--submodule=diff|log` (diff, log, show) : git entre dans le sous-module d'un ARBRE, peuplé hors de l'index — jamais
     examiné (constaté, revue du 22 déc. 2026). */
  // `--help` lance `git help`, donc un visualiseur (`man.viewer`, `help.browser`) : refusé partout.
  '--help'];
/* Les options dont la VALEUR SÉPARÉE est du texte (message, motif), jamais un chemin — PAR SOUS-COMMANDE : `diff -b`
   est un drapeau, pas une option à valeur ; le sauter laisserait passer le chemin qui le suit. Ailleurs, tout argument
   qui ressemble à un chemin est examiné. */
const VALEURS_TEXTE = {
  commit: new Set(['-m', '--message', '--author', '--date']),
  log: new Set(['--grep', '--author', '--committer', '-S', '-G', '--since', '--until', '--format', '--pretty']),
  show: new Set(['--grep', '--author', '--committer', '-S', '-G', '--format', '--pretty']),
  diff: new Set(['-S', '-G']),
  stash: new Set(['-m', '--message']),
};
/** Le dossier où git travaillera : le dossier courant, déplacé par chaque `-C` global, dans l'ordre. */
function baseDe(argv, cwd) {
  let base = cwd;
  for (let i = 0; i < argv.length && String(argv[i]).startsWith('-'); i += 1) {
    if (argv[i] === '-C') { base = path.resolve(base, String(argv[i + 1] || '')); i += 1; } else if (argv[i] === '-c') i += 1;
  }
  return base;
}
/* git accepte une option longue ABRÉGÉE (`--no-ind`, `--out=`, `--exe`) : un préfixe d'une option interdite est refusé,
   sauf une option exacte et inoffensive qui en est aussi le début (`--text`). */
const EXACTES_SURES = new Set(['--text']);
const interdite = (x) => {
  if (!x.startsWith('--')) return false;
  const nom = x.split('=')[0];
  if (EXACTES_SURES.has(nom)) return false;
  return nom.length >= 4 && INTERDITES_LISTE.some((f) => f.startsWith(nom));
};
/* Les options dont la valeur est un FICHIER : il doit être dans le dépôt. */
const FICHIERS = {
  commit: ['-F', '--file', '-t', '--template', '--pathspec-from-file'],
  add: ['--pathspec-from-file'], checkout: ['--pathspec-from-file'], stash: ['--pathspec-from-file'],
  blame: ['--contents', '-S', '--ignore-revs-file'],
  diff: ['-O', '--orderfile'], log: ['-O', '--orderfile'], show: ['-O', '--orderfile'],
};
/* La valeur que l'argument `x` (suivi de `suivant`) donne à l'option `o`, ou null — comme git la lit : option longue
   EXACTE ou ABRÉGÉE (`--fil=…`, `--fil …`), option courte seule, collée (`-F/x`) ou GROUPÉE (`-aF/x`, `-aF /x`). */
function valeurDe(o, x, suivant) {
  if (o.startsWith('--')) {
    if (!x.startsWith('--')) return null;
    const nom = x.split('=')[0];
    if (nom.length < 3 || !o.startsWith(nom)) return null;
    return x.includes('=') ? x.slice(x.indexOf('=') + 1) : (suivant == null ? null : suivant);
  }
  if (x.startsWith('--') || !/^-[a-zA-Z0-9]/.test(x)) return null;
  const i = x.indexOf(o[1], 1);
  if (i < 0) return null;
  return x.slice(i + 1) || (suivant == null ? null : suivant);
}
const STRATEGIES = new Set(['ort', 'recursive', 'resolve', 'octopus', 'ours', 'subtree']);
/* La configuration qui ferait exécuter une commande, examinée dans TOUTES les portées que git lit (revue RSSI du
   20 déc. 2026) : locale, de worktree, et la globale maîtrisée — le système et `~/.gitconfig` ne sont pas lus. */
const CONFIG_EXECUTABLE = /^(core\.(fsmonitor|hookspath|sshcommand|pager|editor|askpass|gitproxy|alternaterefscommand|worktree)|diff\.external|diff\.[^=]+\.(textconv|command)|filter\.[^=]+\.(clean|smudge|process)|merge\.[^=]+\.driver|sequence\.editor|gpg\.(program|[^.=]+\.program)|include\.[^=]+|includeif\.[^=]+|pager\.[^=]+|submodule\.recurse|submodule\.[^=]+\.update|interactive\.difffilter|mergetool\.[^=]+|difftool\.[^=]+|uploadpack\.packobjectshook|remote\.[^=]+\.(uploadpack|receivepack|vcs)|credential\.([^=]+\.)?helper|gpg\.ssh\.defaultkeycommand|trailer\.[^=]+\.(command|cmd)|man\.[^=]+|help\.[^=]+|web\.browser|browser\.[^=]+|core\.(sshcommand|gitproxy))$/i;

const refus = (motif, detail) => ({ ok: false, motif, detail });

/* LA CONFIGURATION LOCALE EN LISTE BLANCHE (revue du 22 déc. 2026, D1) : une clé lue en portée `local` ou `worktree`
   (ou d'une portée inconnue) n'est admise que si cette liste la connaît — une clé dont la valeur n'est ni un chemin, ni
   une commande, ni une adresse que git ouvrirait de lui-même. `CONFIG_EXECUTABLE` reste le second filet, sur toutes
   les portées. Jamais ici : les clés à chemin (`blame.ignoreRevsFile`, `commit.template`, `core.excludesFile`…), celles
   qui changent la lecture des instructions de rebase (`core.commentChar`), celles qui font sortir git seul
   (`remote.*.promisor`, `extensions.partialClone`, `url.*.insteadOf`, `http.*`), `branch.*.mergeOptions` et
   `pull.twohead` (une stratégie de fusion inconnue est un programme `git-merge-<nom>`), `alias.*`. Les clés que des
   outils du poste écrivent sans que git les lise (`branch.*.vscode-merge-base`, `remote.*.gh-resolved`) sont admises. */
const CONFIG_ADMISE = [
  /^core\.(repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|symlinks|autocrlf|eol|safecrlf|quotepath|abbrev|longpaths|untrackedcache|sparsecheckout|sparsecheckoutcone|commitgraph|multipackindex|preloadindex|protecthfs|protectntfs|hidedotfiles|fscache|splitindex|checkstat|trustctime|whitespace)$/i,
  /^extensions\.(worktreeconfig|objectformat|refstorage)$/i,
  /^remote\.[^\n]+\.(url|pushurl|fetch|push|tagopt|prune|prunetags|gh-resolved)$/i,
  /^branch\.[^\n]+\.(remote|merge|rebase|pushremote|description|vscode-merge-base|gh-merge-base|github-pr-owner-number)$/i,
  /^user\.(name|email)$/i,
  /^submodule\.active$/i, /^submodule\.[^\n]+\.(url|active)$/i,
  /^(pull\.(rebase|ff)|push\.(default|autosetupremote)|merge\.(ff|conflictstyle)|rebase\.(autostash|autosquash|updaterefs)|diff\.(renames|algorithm)|init\.defaultbranch|gc\.(auto|autodetach)|fetch\.prune|index\.version|rerere\.(enabled|autoupdate)|maintenance\.(auto|strategy))$/i,
  /^(color|advice|status)\.[^\n]+$/i,
];
/* Admises à une seule valeur : la signature lancerait `gpg.program` (coupée sous politique). */
const CONFIG_IMPOSEE = { 'commit.gpgsign': /^(false|no|off|0)$/i, 'tag.gpgsign': /^(false|no|off|0)$/i };
/* Une clé nommée dans un refus : jamais sa valeur, et sans identifiants (`url.https://jeton@hôte/.insteadof`). */
const nommerCle = (k) => String(k).replace(/\/\/[^/@\s]*@/g, '//***@').slice(0, 160);
/**
 * La première clé hors liste parmi celles lues (`[portée, clé, valeur]`), ou null. La portée `command` (nos `-c`) est
 * ignorée, la globale est le fichier maîtrisé de Mergerie (sa propre liste fermée, `git-garde-env.js`).
 * @param {Array<[string, string, string]>} lues
 */
function configHorsListe(lues) {
  for (const [portee, cle, valeur] of lues) {
    if (portee === 'command' || portee === 'global') continue;
    const k = String(cle).toLowerCase();
    const admise = CONFIG_IMPOSEE[k] ? CONFIG_IMPOSEE[k].test(String(valeur == null ? 'true' : valeur).trim()) : CONFIG_ADMISE.some((re) => re.test(k));
    if (!admise) return refus('config-hors-liste', `${nommerCle(cle)} (${portee})`);
  }
  return null;
}

/**
 * La configuration lue d'un dépôt : clé exécutable (toutes portées), puis liste blanche. `worktree` : pour un
 * SOUS-MODULE, son dossier — git y écrit `core.worktree`, admis seulement s'il désigne ce dossier, depuis son `gitDir`.
 * @param {Array<[string, string, string|null]>} lues @param {{ worktree?: string, gitDir?: string, meme?: (a: string, b: string) => boolean }} [o]
 */
function examinerConfig(lues, { worktree, gitDir, meme } = {}) {
  let reste = lues;
  if (worktree) {
    for (const [portee, cle, valeur] of lues) {
      if (String(cle).toLowerCase() !== 'core.worktree') continue;
      if (portee === 'global' || valeur == null || !meme(path.resolve(String(gitDir), valeur), worktree)) return refus('config-executable', `core.worktree (${portee})`);
    }
    reste = lues.filter(([, cle]) => String(cle).toLowerCase() !== 'core.worktree');
  }
  const piege = reste.find(([, k]) => CONFIG_EXECUTABLE.test(k));
  if (piege) return refus('config-executable', `${nommerCle(piege[1])} (${piege[0]})`);
  return configHorsListe(reste);
}

/**
 * LE DOSSIER GIT D'UN SOUS-MODULE (ou d'un dépôt imbriqué) — fonction pure, sœur de l'étape 1 d'`examinerEtat` : un
 * dossier `.git` réel, ou un fichier `.git` vers un dossier sous `<commun du parent>/modules/` ; jamais un lien, ni un
 * `commondir` redirigé ; pas d'alternates, pas de dossier d'objets en lien.
 * @param {{ d: string, gitDir: string, commun: string, alternates: string, modulesParent: string }} ou
 */
function examinerSousModule(ou, { lire, type, meme, dans }) {
  const { d, gitDir, commun, alternates, modulesParent } = ou;
  const point = path.join(d, '.git');
  const t = type(point);
  const local = t === 'dossier' && meme(gitDir, point);
  const absorbe = t === 'fichier' && dans(gitDir, modulesParent) && !meme(gitDir, modulesParent);
  if (!(local || absorbe) || !meme(commun, gitDir)) return refus('git-dir', '.git');
  const alt = lire(alternates);
  if (alt != null && alt.length > 0) return refus('alternates', `${alt.split('\n').filter((l) => l.length).length} ligne(s)`);
  for (const x of ['objects', path.join('objects', 'info'), path.join('objects', 'pack')]) {
    if (type(path.join(commun, x)) === 'lien') return refus('alternates', `${x} (lien)`);
  }
  return null;
}

/* LES INSTRUCTIONS DE REBASE CONNUES (`sequencer.c`, `todo_command_info`) : aucune n'exécute. `exec`/`x`, et tout mot
   inconnu, sont refusés. */
const TODO_ADMIS = new Set(['pick', 'p', 'reword', 'r', 'edit', 'e', 'squash', 's', 'fixup', 'f', 'drop', 'd', 'label', 'l',
  'reset', 't', 'merge', 'm', 'break', 'b', 'noop', 'update-ref', 'u']);
/**
 * L'ÉTAT DU DÉPÔT que la commande consommera (revue du 22 déc. 2026) — fonction pure. `ou` : les chemins absolus que le
 * vrai git durci a rendus (`--show-toplevel`, `--absolute-git-dir`, `--git-common-dir`, `--git-path rebase-merge`,
 * `--git-path objects/info/alternates`). `lire(f)` : le texte, null si absent, lève si illisible ; `type(f)` :
 * 'fichier' | 'dossier' | 'lien' | null (sans suivre un lien) ; `meme(a, b)` : deux chemins réels identiques.
 * @returns {null | { ok: false, motif: string, detail: string }}
 */
function examinerEtat(sous, ou, { lire, type, meme }) {
  const { top, gitDir, commun, rebaseMerge, rebaseApply, alternates } = ou;
  /* 1. LE `.git` REDIRIGÉ : un `.git` réécrit (`gitdir: /autre/depot`) ou un `commondir` réécrit ferait travailler git
     dans un autre dépôt, sous la racine de celui-ci. Seules deux formes : le dossier `.git` lui-même, ou un worktree
     lié dont le dossier d'état, sous `<commun>/worktrees/`, pointe en retour vers ce `.git`. */
  const point = path.join(top, '.git');
  const t = type(point);
  if (t === 'dossier') {
    if (!meme(gitDir, point) || !meme(commun, point)) return refus('git-dir', '.git');
  } else if (t === 'fichier') {
    const retour = lire(path.join(gitDir, 'gitdir'));
    const lie = path.basename(path.dirname(gitDir)) === 'worktrees' && meme(path.dirname(path.dirname(gitDir)), commun)
      && retour != null && meme(path.resolve(gitDir, retour.trim()), point);
    if (!lie) return refus('git-dir', '.git (fichier)');
  } else return refus('git-dir', t === 'lien' ? '.git (lien)' : '.git absent');
  /* 2. LES ALTERNATES : des objets lus dans un autre dépôt (Mergerie n'en crée jamais : D3). Tout fichier NON VIDE est
     refusé, commentaires et blancs compris — jamais d'écart entre notre lecture et celle de git. Un dossier d'objets
     remplacé par un lien vaut de même. */
  const alt = lire(alternates);
  if (alt != null && alt.length > 0) return refus('alternates', `${alt.split('\n').filter((l) => l.length).length} ligne(s)`);
  for (const d of ['objects', path.join('objects', 'info'), path.join('objects', 'pack')]) {
    if (type(path.join(commun, d)) === 'lien') return refus('alternates', `${d} (lien)`);
  }
  /* 3. LE REBASE EN COURS : sa liste d'instructions, lue comme git la lit (blancs de tête ignorés, `#` = commentaire —
     `core.commentChar` est hors liste), sa stratégie, et pas de signature. Refusé : toute invocation de `rebase`. */
  if (sous === 'rebase') {
    /* L'ancien moteur (`rebase-apply/`, celui de `git am`) : ses fichiers d'état (options d'application, signature) ne
       sont pas examinés — tout `rebase` est refusé tant qu'il est là ; `--apply` et ce qui le choisit le sont aussi. */
    if (rebaseApply && type(rebaseApply) !== null) return refus('rebase-apply', 'rebase-apply');
    const tr = type(rebaseMerge);
    if (tr && tr !== 'dossier') return refus('rebase-todo', 'rebase-merge');
    if (tr === 'dossier') {
      const todo = lire(path.join(rebaseMerge, 'git-rebase-todo'));
      const lignes = todo == null ? [] : todo.split('\n');
      for (let i = 0; i < lignes.length; i += 1) {
        const l = lignes[i].replace(/^[ \t]+/, '');
        if (!l || l[0] === '\r' || l.startsWith('#')) continue;
        const mot = l.split(/[ \t\r]/)[0];
        if (!TODO_ADMIS.has(mot)) return refus('rebase-todo', `ligne ${i + 1} : ${mot.slice(0, 24)}`);
      }
      const strategie = lire(path.join(rebaseMerge, 'strategy'));
      if (strategie != null && !STRATEGIES.has(strategie.trim())) return refus('strategie', strategie.trim().slice(0, 40));
      if (type(path.join(rebaseMerge, 'gpg_sign_opt')) !== null) return refus('rebase-signature', 'gpg_sign_opt');
    }
  }
  return null;
}

/* `git config` en LECTURE SEULE, par forme admise (liste fermée) — jamais une écriture, en local comme en `--global` :
   une clé exécutable écrite dans la configuration de l'utilisateur (`filter.x.clean`) échapperait à l'examen de la
   configuration locale. Rend la raison du refus, ou null. */
const CONFIG_MODIFS = /^(--(local|global|system|worktree|show-origin|show-scope|null|name-only|includes|no-includes|bool|int|path|bool-or-int|expiry-date)|--type=(bool|int|path|bool-or-int|expiry-date|color)|-z)$/;
function configLecture(reste) {
  let args = reste;
  let action = null;
  if (args[0] === 'get' || args[0] === 'list') { action = args[0] === 'get' ? '--get' : '--list'; args = args.slice(1); }
  const options = args.filter((x) => x.startsWith('-'));
  const positions = args.filter((x) => !x.startsWith('-'));
  for (const o of options) {
    if (/^(--get(-all|-regexp|-urlmatch)?|-l|--list|--all|--regexp)$/.test(o)) { action = action || o; continue; }
    if (!CONFIG_MODIFS.test(o)) return `option non admise : ${o}`;
  }
  if (action === '-l' || action === '--list') return positions.length ? 'list ne prend aucun argument' : null;
  if (action) return positions.length >= 1 && positions.length <= 2 ? null : 'lecture : une clé (et un motif) attendus';
  return positions.length === 1 ? null : 'écriture refusée (une seule clé, sans valeur, en lecture)';
}

/**
 * Le verdict sur un argv (sans le `git` de tête). `dansDepot(fichier)` : ce fichier est-il dans le dépôt ?
 * @param {string[]} argv @param {{ dansDepot: (f: string) => boolean, dansCwd: (d: string) => boolean }} o
 * @returns {{ ok: true, sous: string|null } | { ok: false, motif: string, detail: string }}
 */
function verdict(argv, { dansDepot: dansDepotAbs, dansCwd: dansCwdAbs, cwd = process.cwd(), existe: existeAbs = (f) => fs.existsSync(f) }) {
  const a = argv.map(String);
  /* Tout chemin se lit depuis le dossier où git travaillera (`-C` appliqués), jamais depuis le dossier du garde. */
  let base = cwd;
  const dansCwd = (d) => dansCwdAbs(path.resolve(base, d));
  const dansDepot = (f) => dansDepotAbs(path.resolve(base, f));
  const existe = (f) => existeAbs(path.resolve(base, f));
  let i = 0;
  for (; i < a.length && a[i].startsWith('-'); i += 1) {
    const x = a[i];
    if (GLOBALES.has(x)) { if (x === '--version') return { ok: true, sous: null }; continue; }
    if (x === '-c') { if (!C_SURS.test(a[i + 1] || '') && !C_SURS_EXACTS.has(String(a[i + 1]).toLowerCase())) return refus('option-globale', `-c ${a[i + 1] || ''}`); i += 1; continue; }
    if (x === '-C') { if (!dansCwd(a[i + 1] || '')) return refus('hors-depot', `-C ${a[i + 1] || ''}`); base = path.resolve(base, a[i + 1]); i += 1; continue; }
    return refus('option-globale', x);
  }
  const sous = a[i];
  if (!sous) return { ok: true, sous: null };
  if (!ECRITURE.has(sous) && !LECTURE.has(sous)) return refus('sous-commande', sous);
  const reste = a.slice(i + 1);
  // Les sous-commandes de lecture n'écrivent rien : `config` en lecture seule, `remote`/`worktree`/`branch` listés.
  if (sous === 'config') { const r = configLecture(reste); if (r) return refus('config-ecriture', r); }
  if (sous === 'remote' && reste.length && !['-v', '--verbose', 'get-url', 'show'].includes(reste[0])) return refus('remote', reste.join(' '));
  if (sous === 'worktree' && reste[0] !== 'list') return refus('worktree', reste.join(' '));
  if (sous === 'branch' && reste.some((x) => /^(-[dDmMcC]|--(delete|move|copy|set-upstream-to|unset-upstream|edit-description)|-u)(=|$)/.test(x))) return refus('branch', reste.join(' '));
  for (let k = 0; k < reste.length; k += 1) {
    const x = reste[k];
    if (x === '--') break;
    if (x === '--h') return refus('option', '--help');
    if (interdite(x)) return refus('option', x.split('=')[0]);
    if (sous === 'rebase' && (/^-[a-zA-Z]*x/.test(x) && !x.startsWith('--'))) return refus('option', '-x');
    // Le moteur `apply` (`rebase-apply/`, ses fichiers d'état non examinés) : `--apply` et les options qui le choisissent.
    if (sous === 'rebase' && (/^-C\d*$/.test(x) || ['--apply', '--whitespace'].some((o) => { const nom = x.split('=')[0]; return nom.length >= 4 && o.startsWith(nom); }))) {
      return refus('option', x.split('=')[0]);
    }
    if ((sous === 'rebase' || sous === 'merge') && /^(-s|--strategy)(=|$)/.test(x)) {
      const v = x.includes('=') ? x.split('=').slice(1).join('=') : reste[k + 1];
      if (!STRATEGIES.has(String(v))) return refus('strategie', String(v));
    }
    if (sous === 'rebase' && /^-s.+/.test(x) && !STRATEGIES.has(x.slice(2))) return refus('strategie', x.slice(2));
    for (const o of FICHIERS[sous] || []) {
      const v = valeurDe(o, x, reste[k + 1]);
      if (v != null && v !== '-' && !dansDepot(v)) return refus('fichier-hors-depot', `${o} ${v}`);
    }
  }
  /* Chaque argument qui désigne un chemin — un séparateur, ou un fichier qui existe —, après `--` compris, doit rester
     dans le dépôt : `git diff a b` avec un chemin hors de l'arbre passe sinon en `--no-index` IMPLICITE. */
  for (let k = 0, apres = false; k < reste.length; k += 1) {
    const x = reste[k];
    if (x === '--') { apres = true; continue; }
    if (!apres && x.startsWith('-')) { if ((VALEURS_TEXTE[sous] || new Set()).has(x)) k += 1; continue; }
    const chemin = /[\\/]/.test(x) || existe(x);
    if (chemin && !dansDepot(x.replace(/^[^:/\\]*:(?!\\)/, ''))) return refus('chemin-hors-depot', x);
  }
  return { ok: true, sous };
}

/** `config --list --show-scope -z` : `portée\0clé\nvaleur\0`, par paires → `[portée, clé, valeur|null]`, sans `command`. */
function lesCles(sortie) {
  const champs = String(sortie || '').split('\0');
  const lues = [];
  for (let k = 0; k + 1 < champs.length; k += 2) {
    if (champs[k] === 'command') continue;
    const i = champs[k + 1].indexOf('\n');
    lues.push(i < 0 ? [champs[k], champs[k + 1], null] : [champs[k], champs[k + 1].slice(0, i), champs[k + 1].slice(i + 1)]);
  }
  return lues;
}

/* Les lecteurs réels de `examinerEtat`. Absent = ENOENT/ENOTDIR seulement ; toute autre erreur lève (refus). */
const absent = (e) => e && (e.code === 'ENOENT' || e.code === 'ENOTDIR');
const lecteurs = {
  lire: (f) => { try { return fs.readFileSync(f, 'utf8'); } catch (e) { if (absent(e)) return null; throw e; } },
  type: (f) => { try { const st = fs.lstatSync(f); return st.isSymbolicLink() ? 'lien' : st.isDirectory() ? 'dossier' : 'fichier'; } catch (e) { if (absent(e)) return null; throw e; } },
  meme: (a, b) => { const r = (x) => { try { return fs.realpathSync(x); } catch { return path.resolve(x); } }; return r(a) === r(b); },
  dans: (p, racine) => dedans(racine, p),
};
/** Un chemin d'octets en texte, ou une erreur s'il ne fait pas l'aller-retour UTF-8 (jamais un chemin approché). */
function texteExact(b) {
  const t = b.toString('utf8');
  if (!Buffer.from(t, 'utf8').equals(b)) throw Object.assign(new Error('chemin non UTF-8'), { code: 'chemin-non-utf8' });
  return t;
}
/** Les champs d'une sortie `-z`, en octets. */
function champsZ(buf) {
  const out = [];
  for (let i = 0; i < buf.length;) { const j = buf.indexOf(0, i); const k = j < 0 ? buf.length : j; if (k > i) out.push(buf.subarray(i, k)); i = k + 1; }
  return out;
}

function dedans(racine, p) {
  const r = (() => { try { return fs.realpathSync(racine); } catch { return path.resolve(racine); } })();
  let q = path.resolve(p);
  try { q = fs.realpathSync(q); } catch { try { q = path.join(fs.realpathSync(path.dirname(q)), path.basename(q)); } catch { /* tel quel */ } }
  return q === r || q.startsWith(r + path.sep);
}

/* L'environnement du VRAI git : aucune variable `GIT_*` héritée (GIT_DIR, GIT_SSH_COMMAND, GIT_EXTERNAL_DIFF…), ni
   pager ni éditeur (un éditeur exécute ; en `-p`, il bloquerait). */
function envReel(env) {
  const out = {};
  for (const [k, v] of Object.entries(env)) if (!/^GIT_/i.test(k) && !/^MERGERIE_GIT_/.test(k)) out[k] = v;
  /* Ni la configuration du système, ni celle de l'utilisateur (`~/.gitconfig`, `$XDG_CONFIG_HOME/git/config`, leurs
     `include`) : la globale est le fichier maîtrisé que Mergerie écrit — à défaut, aucune. */
  const globale = env.MERGERIE_GIT_CONFIG || (process.platform === 'win32' ? 'NUL' : '/dev/null');
  delete out.XDG_CONFIG_HOME;
  return { ...out, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: globale, GIT_ATTR_NOSYSTEM: '1', GIT_PAGER: 'cat', PAGER: 'cat', GIT_EDITOR: 'true', GIT_SEQUENCE_EDITOR: 'true', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' };
}
const durcis = (sansHooks) => ['-c', `core.hooksPath=${sansHooks}`, '-c', 'core.fsmonitor=false', '-c', 'protocol.ext.allow=never', '-c', 'core.pager=cat', '--no-pager'];

function principal() {
  const reel = process.env.MERGERIE_GIT_REEL;
  const sansHooks = process.env.MERGERIE_GIT_SANS_HOOKS || path.join(__dirname, 'git-sans-hooks-absent');
  const journal = process.env.MERGERIE_GIT_JOURNAL;
  const argv = process.argv.slice(2);
  const ecrire = (o) => { if (journal) { try { fs.appendFileSync(journal, `${JSON.stringify({ t: new Date().toISOString(), cwd: process.cwd(), argv, ...o })}\n`); } catch { /* best-effort */ } } };
  if (!reel) { process.stderr.write('mergerie: git indisponible (garde sans git réel)\n'); ecrire({ ok: false, motif: 'sans-git' }); process.exit(127); }
  const env = envReel(process.env);
  /* Le dépôt du dossier courant (borne des `-C`), et celui où git travaillera (`-C` appliqués, revue) : c'est LUI
     dont la configuration est examinée, et dans lequel tout chemin doit rester — un sous-dossier peut être un autre
     dépôt, à la configuration piégée. */
  const topDe = (dir) => { const r = spawnSync(reel, [...durcis(sansHooks), 'rev-parse', '--show-toplevel'], { env, cwd: dir, encoding: 'utf8' }); return r.status === 0 ? r.stdout.trim() : null; };
  /* Les chemins absolus que rend `rev-parse` (une ligne par demande), ou null. */
  const chemins = (dir, demandes) => {
    const p = spawnSync(reel, [...durcis(sansHooks), 'rev-parse', '--path-format=absolute', ...demandes], { env, cwd: dir, encoding: 'utf8' });
    const n = demandes.filter((x) => x.startsWith('--')).length;
    const l = String(p.stdout || '').split('\n');
    return p.status !== 0 || l.length !== n + 1 || l[n] !== '' || l.slice(0, n).some((x) => !path.isAbsolute(x)) ? null : l.slice(0, n);
  };
  /* LES SOUS-MODULES PEUPLÉS (revue du 22 déc. 2026) : `status`, `diff`, `commit -a` dans le parent lancent un git
     ENFANT dans chacun, qui lit SA configuration (un filtre, un `textconv` y tournent) — et `diff.ignoreSubmodules`
     n'arrête pas `status` (constaté). Chaque sous-module peuplé de l'index, récursivement, passe donc le même examen
     que le dépôt : configuration (`core.worktree` admis s'il le désigne), alternates. Bornés : 64, sur 4 niveaux. */
  /* LES DÉPÔTS IMBRIQUÉS PEUPLÉS que git peut lancer : les liens de l'index — et, pour les commandes qui changent
     l'arbre (`checkout`, `merge`, `rebase`, `stash`), tout dossier de l'arbre de travail qui porte un `.git` : le
     sous-module d'un commit CIBLE, absent de l'index, est peuplé et lancé par `checkout` (constaté). */
  const CHANGENT_ARBRE = new Set(['checkout', 'merge', 'rebase', 'stash']);
  const peuplesArbre = (racine) => {
    const out = [];
    const pile = [''];
    let vus = 0;
    while (pile.length) {
      const rel = pile.pop();
      let entrees;
      try { entrees = fs.readdirSync(path.join(racine, rel), { withFileTypes: true, encoding: 'buffer' }); } catch (e) { if (absent(e)) continue; throw e; }
      vus += 1;
      if (vus > 200000) throw Object.assign(new Error('arbre'), { code: 'arbre-trop-grand' });
      for (const en of entrees) {
        if (!en.isDirectory()) continue;   // un lien n'est pas suivi
        const nom = texteExact(/** @type {Buffer} */ (/** @type {unknown} */ (en.name)));
        if (nom === '.git') continue;   // les internes de git, à tout niveau : pas de l'arbre
        const r = path.join(rel, nom);
        /* On DESCEND aussi dans un dépôt imbriqué (revue du 23 déc. 2026) : un leurre `sub/.git` propre ne doit pas
           cacher `sub/inner`, lien du seul commit cible. Chaque dépôt, à toute profondeur, est examiné. */
        if (lecteurs.type(path.join(racine, r, '.git')) !== null) out.push(r);
        pile.push(r);
      }
    }
    return out;
  };
  const sousModules = (dir, communDir, profondeur, compte, arbre) => {
    const ls = spawnSync(reel, [...durcis(sansHooks), 'ls-files', '-s', '-z'], { env, cwd: dir });
    if (ls.status !== 0) return refus('etat-illisible', 'ls-files');
    const liens = new Set();
    for (const b of champsZ(ls.stdout)) { const m = /^160000 [0-9a-f]+ \d\t([\s\S]+)$/.exec(texteExact(b)); if (m) liens.add(m[1]); }
    if (arbre) for (const p of peuplesArbre(dir)) liens.add(p);
    for (const p of liens) {
      const d = path.join(dir, p);
      if (lecteurs.type(path.join(d, '.git')) === null) continue;   // non peuplé : git n'y entre pas
      const nom = nommerCle(path.relative(top, d) || p);
      // Trouvé deux fois (lien d'un dépôt imbriqué ET dossier de l'arbre) : examiné une fois.
      const cle = path.resolve(d);
      if (compte.vus.has(cle)) continue;
      compte.vus.add(cle);
      compte.n += 1;
      if (compte.n > 64 || profondeur >= 4) return refus('sous-module', `${nom} : trop de dépôts imbriqués`);
      const l = chemins(d, ['--show-toplevel', '--absolute-git-dir', '--git-common-dir', '--git-path', 'objects/info/alternates']);
      if (!l || !lecteurs.meme(l[0], d)) return refus('sous-module', `${nom} : illisible`);
      const rg = examinerSousModule({ d, gitDir: l[1], commun: l[2], alternates: l[3], modulesParent: path.join(communDir, 'modules') }, lecteurs);
      if (rg) return refus(rg.motif, `${rg.detail}, sous-module ${nom}`);
      const c = spawnSync(reel, [...durcis(sansHooks), 'config', '--list', '--show-scope', '-z'], { env, cwd: d, encoding: 'utf8' });
      if (c.status !== 0) return refus('sous-module', `${nom} : configuration illisible`);
      const rc = examinerConfig(lesCles(c.stdout), { worktree: d, gitDir: l[1], meme: lecteurs.meme });
      if (rc) return refus(rc.motif, `${rc.detail}, sous-module ${nom}`);
      const sous = sousModules(d, l[2], profondeur + 1, compte, false);
      if (sous) return sous;
    }
    return null;
  };
  const base = baseDe(argv, process.cwd());
  const top = topDe(process.cwd()) || process.cwd();
  const topBase = (() => { try { return fs.statSync(base).isDirectory() ? topDe(base) : null; } catch { return null; } })();
  const v = verdict(argv, {
    cwd: process.cwd(),
    dansDepot: (f) => !!topBase && dedans(topBase, f),
    dansCwd: (d) => dedans(top, d),
  });
  let r = v;
  // Hors de tout dépôt, git lit n'importe quel fichier (`diff a b` sans dépôt = `--no-index`) : refusé.
  if (r.ok && r.sous && r.sous !== 'version' && !topBase) r = refus('hors-depot', base);
  if (r.ok && v.sous && v.sous !== 'version') {
    const c = spawnSync(reel, [...durcis(sansHooks), 'config', '--list', '--show-scope', '-z'], { env, cwd: base, encoding: 'utf8' });
    // `-z --show-scope` : `portée\0clé\nvaleur\0`, par paires.
    const champs = c.stdout;
    /* Toutes les portées lues, sauf `command` (nos propres `-c` de durcissement). Une portée inconnue — un git qui
       lirait une configuration de plus — est examinée comme les autres. */
    if (c.status !== 0) r = refus('config-illisible', String(c.stderr || '').trim().slice(0, 200));
    if (r.ok) r = examinerConfig(lesCles(champs)) || r;
  }
  /* L'état que la commande consommera, localisé par le vrai git durci depuis le dossier où il travaillera (un worktree
     a ses propres fichiers d'état). Illisible : refus. */
  if (r.ok && v.sous && v.sous !== 'version') {
    const l = chemins(base, ['--show-toplevel', '--absolute-git-dir', '--git-common-dir', '--git-path', 'rebase-merge', '--git-path', 'rebase-apply',
      '--git-path', 'objects/info/alternates']);
    if (!l) r = refus('etat-illisible', 'rev-parse');
    else {
      try {
        r = examinerEtat(v.sous, { top: l[0], gitDir: l[1], commun: l[2], rebaseMerge: l[3], rebaseApply: l[4], alternates: l[5] }, lecteurs) || r;
        if (r.ok) r = sousModules(l[0], l[2], 0, { n: 0, vus: new Set() }, CHANGENT_ARBRE.has(String(v.sous))) || r;
      } catch (e) { r = refus('etat-illisible', String(e && e.code || e).slice(0, 80)); }
    }
  }
  ecrire({ ok: r.ok, ...(r.ok ? {} : { motif: r.motif, detail: r.detail }) });
  if (!r.ok) {
    process.stderr.write(`mergerie: git refusé par la politique de l'organisation (${r.motif} : ${r.detail})\n`);
    process.exit(126);
  }
  const fin = spawnSync(reel, [...durcis(sansHooks), ...argv], { env, stdio: 'inherit' });
  process.exit(fin.status == null ? 1 : fin.status);
}

if (require.main === module) principal();

module.exports = {
  configLecture, verdict, baseDe, envReel, CONFIG_EXECUTABLE, CONFIG_ADMISE, CONFIG_IMPOSEE, configHorsListe, examinerConfig, lesCles, examinerEtat, examinerSousModule, texteExact, TODO_ADMIS, ECRITURE, LECTURE };
