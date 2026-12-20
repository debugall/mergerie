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
 * exécute ou sort du dépôt, refuse un dépôt dont la configuration LOCALE porte une commande, puis lance le vrai git
 * durci (crochets dans un dossier vide, sans fsmonitor, sans pager ni éditeur). Chaque appel est écrit au journal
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
const C_SURS = /^(color\.[\w.-]+|core\.quotepath|core\.abbrev|log\.showsignature|advice\.[\w.-]+|status\.[\w.-]+|diff\.noprefix|diff\.mnemonicprefix|i18n\.[\w.-]+|column\.ui)=/i;
/* Les options qui exécutent, écrivent ou lisent hors du dépôt, quelle que soit la sous-commande. */
const INTERDITES_LISTE = ['--output', '--no-index', '--ext-diff', '--textconv', '--exec', '--exec-path', '--upload-pack', '--receive-pack',
  '--recurse-submodules', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env', '--attr-source',
  // `--help` lance `git help`, donc un visualiseur (`man.viewer`, `help.browser`) : refusé partout.
  '--help'];
/* Les options dont la VALEUR est du texte (message, motif, format), jamais un chemin : non examinées comme chemins. */
const VALEURS_TEXTE = new Set(['-m', '--message', '--author', '--date', '--grep', '-S', '-G', '--format', '--pretty', '-b', '-B', '--since', '--until', '--committer']);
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
const STRATEGIES = new Set(['ort', 'recursive', 'resolve', 'octopus', 'ours', 'subtree']);
/* La configuration LOCALE (écrite dans `.git/config` par l'agent lui-même) qui ferait exécuter une commande. Celle de
   l'utilisateur (`~/.gitconfig`, git-lfs…) et du système reste la sienne : seule la portée locale est lue. */
const CONFIG_EXECUTABLE = /^(core\.(fsmonitor|hookspath|sshcommand|pager|editor|askpass|gitproxy|alternaterefscommand|worktree)|diff\.external|diff\.[^=]+\.(textconv|command)|filter\.[^=]+\.(clean|smudge|process)|merge\.[^=]+\.driver|sequence\.editor|gpg\.(program|[^.=]+\.program)|include\.[^=]+|includeif\.[^=]+|pager\.[^=]+|submodule\.recurse|submodule\.[^=]+\.update|interactive\.difffilter|mergetool\.[^=]+|difftool\.[^=]+|uploadpack\.packobjectshook|remote\.[^=]+\.(uploadpack|receivepack|vcs)|credential\.([^=]+\.)?helper|gpg\.ssh\.defaultkeycommand|trailer\.[^=]+\.(command|cmd)|man\.[^=]+|help\.[^=]+|web\.browser|browser\.[^=]+|core\.(sshcommand|gitproxy))$/i;

const refus = (motif, detail) => ({ ok: false, motif, detail });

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
function verdict(argv, { dansDepot, dansCwd, existe = (f) => fs.existsSync(f) }) {
  const a = argv.map(String);
  let i = 0;
  for (; i < a.length && a[i].startsWith('-'); i += 1) {
    const x = a[i];
    if (GLOBALES.has(x)) { if (x === '--version') return { ok: true, sous: null }; continue; }
    if (x === '-c') { if (!C_SURS.test(a[i + 1] || '')) return refus('option-globale', `-c ${a[i + 1] || ''}`); i += 1; continue; }
    if (x === '-C') { if (!dansCwd(a[i + 1] || '')) return refus('hors-depot', `-C ${a[i + 1] || ''}`); i += 1; continue; }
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
    if ((sous === 'rebase' || sous === 'merge') && /^(-s|--strategy)(=|$)/.test(x)) {
      const v = x.includes('=') ? x.split('=').slice(1).join('=') : reste[k + 1];
      if (!STRATEGIES.has(String(v))) return refus('strategie', String(v));
    }
    if (sous === 'rebase' && /^-s.+/.test(x) && !STRATEGIES.has(x.slice(2))) return refus('strategie', x.slice(2));
    for (const o of FICHIERS[sous] || []) {
      let v = null;
      if (x === o) v = reste[k + 1];
      else if (o.startsWith('--') && x.startsWith(`${o}=`)) v = x.slice(o.length + 1);
      else if (!o.startsWith('--') && x.startsWith(o) && x.length > o.length && !x.startsWith('--')) v = x.slice(o.length);
      if (v != null && v !== '-' && !dansDepot(v)) return refus('fichier-hors-depot', `${o} ${v}`);
    }
  }
  /* Chaque argument qui désigne un chemin — un séparateur, ou un fichier qui existe —, après `--` compris, doit rester
     dans le dépôt : `git diff a b` avec un chemin hors de l'arbre passe sinon en `--no-index` IMPLICITE. */
  for (let k = 0, apres = false; k < reste.length; k += 1) {
    const x = reste[k];
    if (x === '--') { apres = true; continue; }
    if (!apres && x.startsWith('-')) { if (VALEURS_TEXTE.has(x)) k += 1; continue; }
    const chemin = /[\\/]/.test(x) || existe(x);
    if (chemin && !dansDepot(x.replace(/^[^:/\\]*:(?!\\)/, ''))) return refus('chemin-hors-depot', x);
  }
  return { ok: true, sous };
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
  return { ...out, GIT_PAGER: 'cat', PAGER: 'cat', GIT_EDITOR: 'true', GIT_SEQUENCE_EDITOR: 'true', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' };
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
  const g = (args) => spawnSync(reel, [...durcis(sansHooks), ...args], { env, encoding: 'utf8' });
  const top = (() => { const r = g(['rev-parse', '--show-toplevel']); return r.status === 0 ? r.stdout.trim() : process.cwd(); })();
  const v = verdict(argv, {
    dansDepot: (f) => dedans(top, path.resolve(process.cwd(), f)),
    dansCwd: (d) => dedans(top, path.resolve(process.cwd(), d)),
  });
  let r = v;
  // Hors de tout dépôt, git lit n'importe quel fichier (`diff a b` sans dépôt = `--no-index`) : refusé.
  if (r.ok && r.sous && r.sous !== 'version' && spawnSync(reel, ['rev-parse', '--show-toplevel'], { env, encoding: 'utf8' }).status !== 0) r = refus('hors-depot', process.cwd());
  if (v.ok && v.sous && v.sous !== 'version') {
    const c = g(['config', '--list', '--show-scope', '-z']);
    // `-z --show-scope` : `portée\0clé\nvaleur\0`, par paires.
    const champs = String(c.stdout || '').split('\0');
    const locales = [];
    for (let k = 0; k + 1 < champs.length; k += 2) if (champs[k] === 'local' || champs[k] === 'worktree') locales.push(champs[k + 1].split('\n')[0]);
    if (c.status !== 0) r = refus('config-illisible', String(c.stderr || '').trim().slice(0, 200));
    const piege = locales.find((k) => CONFIG_EXECUTABLE.test(k));
    if (r.ok && piege) r = refus('config-executable', piege);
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
  configLecture, verdict, envReel, CONFIG_EXECUTABLE, ECRITURE, LECTURE };
