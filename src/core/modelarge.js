'use strict';
/* LE MODE LARGE, ET LE FILTRE QUI LE RETIRE — dans un module à part, importé par la politique
   ET par chaque backend, pour qu'aucun des deux n'ait à importer l'autre. La liste des options
   larges n'a de sens que dans `sansModeLarge` : `npm run check` refuse qu'elle soit lue
   ailleurs, et refuse toute fonction d'argv qui rendrait `extra` sans être passée par ici. */

/* Les options qui ÉLARGISSENT : retirées d'une saveur de lecture, et d'un profil qui porte sa
   propre liste (sans quoi sa liste ne vaut rien). `--permission-mode` prend une valeur. Les
   modes larges de chaque CLI connu sont là : claude, copilot, codex, gemini. */
const LARGES = new Set([
  '--dangerously-skip-permissions', '--allow-dangerously-skip-permissions',
  '--yolo', '-y', '--allow-all-tools', '--allow-all',
  '--dangerously-bypass-approvals-and-sandbox',
]);
function sansModeLarge(extra) {
  const out = [];
  const a = extra || [];
  for (let i = 0; i < a.length; i++) {
    const x = String(a[i]);
    if (LARGES.has(x)) continue;
    if (x === '--permission-mode' || x === '--approval-mode' || x === '--sandbox') { i += 1; continue; }
    if (x.startsWith('--permission-mode=') || x.startsWith('--approval-mode=') || x.startsWith('--sandbox=')) continue;
    out.push(a[i]);
  }
  return out;
}

/* ---------- SOUS POLITIQUE : DÉTECTER, POUR REFUSER (secu_action_plan.md, P1) ----------
   Hors politique, le filtre ci-dessus suffit : il retire en silence. Sous une politique qui impose le
   mode sécurisé, ce qui ÉLARGIT est refusé au lieu d'être retiré — mais seulement ce qui élargit :
   `--sandbox read-only` ou `--permission-mode plan` RESTREIGNENT l'agent, et restent retirés en
   silence comme aujourd'hui. */

/* Les options à valeur dont certaines valeurs élargissent, par CLI (vérifié contre `claude --help` ;
   codex et gemini d'après leur documentation, comme leurs backends). */
const VALEURS_LARGES = {
  '--permission-mode': ['bypassPermissions', 'auto'],
  '--sandbox': ['danger-full-access'],
  '--approval-mode': ['yolo'],
  '--ask-for-approval': ['never'],
};
/* Les alias courts de codex, lus comme tels pour TOUT backend sauf gemini, où `-s` et `-a` sont des drapeaux
   sans valeur. Un backend inconnu (l'écriture de la configuration, un binaire non reconnu) peut être codex :
   dans le doute, on refuse. Une valeur qui commence par `-` n'est jamais avalée (voir plus bas). */
const ALIAS_CODEX = { '-a': '--ask-for-approval', '-s': '--sandbox' };
/* Les options sans valeur qui élargissent sont celles que `sansModeLarge` retire seules ; `-y` ne veut
   dire « mode large » que pour gemini, ailleurs il reste retiré sans refus. */
const SANS_VALEUR_AMBIGUES = { '-y': ['gemini'] };
/* Les options qui élargissent PAR CE QU'ELLES CHARGENT ou ajoutent, pas par leur nom : un fichier de réglages
   ou de serveurs MCP qui porte ses propres permissions, l'auto-approbation de codex. Refusées sous politique
   quelle que soit leur valeur. Une liste noire reste une liste noire : sa limite est dite dans le guide. */
const TOUJOURS_LARGES = new Set(['--settings', '--mcp-config', '--full-auto', '--dangerously-load-development-channels']);
/* Les options à valeur LIBRE : refusées si leur valeur élargit (`-c sandbox_mode=danger-full-access`,
   `--allowedTools Bash(*)`). */
const OPTIONS_OUTILS = new Set(['--allowedTools', '--allowed-tools', '--allow-tool']);
const OPTIONS_CONFIG = new Set(['-c', '--config']);
const CONFIG_LARGE = /danger-full-access|approval_policy\s*=\s*"?never|bypassPermissions|yolo/i;

/** Les arguments venus de l'utilisateur qui élargissent les droits de l'agent (vide : rien à refuser). */
function modeLargeDans(extra, backend) {
  const a = (extra || []).map(String);
  const out = [];
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    let [opt, egal] = x.includes('=') ? [x.slice(0, x.indexOf('=')), x.slice(x.indexOf('=') + 1)] : [x, null];
    if (backend !== 'gemini') {
      const court = /^(-[as])(.*)$/.exec(opt);              // `-s`, `-s=…` et la forme collée `-sdanger-full-access`
      if (court && ALIAS_CODEX[court[1]]) { if (court[2] && egal == null) egal = court[2]; opt = ALIAS_CODEX[court[1]]; }
    }
    if (TOUJOURS_LARGES.has(opt)) { out.push(opt); if (egal == null && a[i + 1] && !a[i + 1].startsWith('-')) i += 1; continue; }
    if (OPTIONS_OUTILS.has(opt) || OPTIONS_CONFIG.has(opt)) {
      // Une liste d'outils se lit jusqu'à l'option suivante (`--allowedTools Read Bash(*)`).
      const vals = [];
      if (egal != null) vals.push(egal);
      else while (a[i + 1] != null && !a[i + 1].startsWith('-')) { i += 1; vals.push(a[i]); if (OPTIONS_CONFIG.has(opt)) break; }
      const larges = OPTIONS_OUTILS.has(opt)
        ? jokersTropLarges(vals.flatMap((v) => v.split(/[,\s]+/)))
        : vals.filter((v) => CONFIG_LARGE.test(v));
      if (larges.length) out.push(`${opt} ${larges.join(' ')}`);
      continue;
    }
    if (VALEURS_LARGES[opt]) {
      /* Une valeur ne commence jamais par `-` : sinon c'est l'option suivante, à examiner, pas à sauter. */
      const suivant = a[i + 1];
      const v = egal != null ? egal : (suivant != null && !String(suivant).startsWith('-') ? suivant : '');
      if (egal == null && v !== '') i += 1;
      if (VALEURS_LARGES[opt].includes(String(v))) out.push(`${opt} ${v}`);
      continue;
    }
    if (sansModeLarge([x]).length) continue;            // ni large ni option à valeur : rien à dire
    if (SANS_VALEUR_AMBIGUES[x] && !SANS_VALEUR_AMBIGUES[x].includes(backend)) continue;
    if (x === '--sandbox' || x === '--approval-mode' || x === '--permission-mode') continue;
    out.push(x);
  }
  return out;
}

/* Les entrées de liste d'outils qui autorisent TOUTE commande : `Bash`, `Bash(*)`, `Bash(*:*)`, `shell(*)`…
   Une entrée précise (`Bash(npm test:*)`) reste permise. */
/* Un interpréteur ou un lanceur suivi d'un joker exécute n'importe quoi : `Bash(sh:*)`, `Bash(env *)`,
   `Bash(npx:*)` valent `Bash(*)`. */
const SHELLS_A_COMMANDE = /^(cmd|powershell|pwsh|osascript)$/i;
const INTERPRETES = /^(command|builtin|busybox|nice|ionice|stdbuf|chroot|setsid|sh|bash|zsh|dash|fish|env|xargs|eval|exec|sudo|su|doas|nohup|time|timeout|npx|pnpx|bunx|python\d*(\.\d+)?|node|deno|bun|perl|ruby|php|lua|osascript|powershell|pwsh|cmd)$/i;
function jokerTropLarge(entree) {
  const e = String(entree || '').trim();
  if (e === '*') return true;
  const m = /^(bash|shell)(?:\((.*)\))?$/i.exec(e);
  if (!m) return false;
  if (m[2] === undefined) return true;
  const dedans = m[2].trim();
  if (['', '*', '*:*', ':*', '*:'].includes(dedans)) return true;
  if (/^\*/.test(dedans)) return true;                                   // commande elle-même en joker
  /* La commande réelle : sans chemin (`/bin/sh`), et derrière les enveloppes qui ne font que la relayer
     (`command sh`, `busybox sh`). */
  /* Les mots de la commande, sans guillemets ni chemin (`"/bin/sh"` → `sh`). Un interpréteur est cherché
     PARTOUT, pas seulement en tête : une enveloppe et ses options (`nice -n 5 sh`, `command sh`) le précèdent. */
  /* Chaque mot est lu deux fois : chemin retiré aux DEUX séparateurs (`C:\\Windows\\System32\\cmd.exe`), et
     contre-obliques retirées (l'échappement du shell : `s\\h` vaut `sh`) ; l'extension Windows tombe. */
  const nu = (m) => m.replace(/\.(exe|cmd|bat|com|ps1)$/i, '');
  /* Un joker COLLÉ au nom (`bash*`, `python3*`) : copilot lit `shell(bash*)` comme un préfixe — `bash` suivi de
     n'importe quoi. Le nom est lu sans lui. */
  const nomsDe = (m) => { const s = m.replace(/\*+$/, ''); return [nu(s.replace(/^.*[\\/]/, '')), nu(s.replace(/\\/g, '').replace(/^.*\//, ''))]; };
  const estInterprete = (m) => nomsDe(m).some((n) => INTERPRETES.test(n));
  const mots = dedans.replace(/["'`]/g, '').split(/(?:\s|:(?![\\/]))+/).filter(Boolean);
  const ks = mots.map((m, k) => (estInterprete(m) ? k : -1)).filter((k) => k >= 0);
  if (!ks.length) return false;
  /* Trop large avec un joker, SEUL en dernier mot (copilot lit `shell(node)` comme un PRÉFIXE : `node` suivi de
     n'importe quoi), ou suivi d'une option (`python3 -c`, `node -e`, `sh -c`). */
  /* Les shells Windows et osascript : ce qui les suit EST une commande (`cmd /c`, `powershell /Command`,
     `osascript -e`) — trop larges dès qu'ils apparaissent. */
  if (ks.some((k) => nomsDe(mots[k]).some((n) => SHELLS_A_COMMANDE.test(n)))) return true;
  return /\*/.test(dedans) || ks.some((k) => k === mots.length - 1 || /^(-|\/[a-z]$)/i.test(mots[k + 1]));   // `/x` seul : une option, pas un chemin
}
const jokersTropLarges = (liste) => (liste || []).map((x) => String(x).trim()).filter(jokerTropLarge);
/** `agent_write_allow` est une liste séparée par des virgules ou des retours à la ligne. */
const entreesListe = (texte) => String(texte || '').split(/[,\n]/).map((x) => x.trim()).filter(Boolean);

/* Les VARIABLES d'environnement qui élargissent un CLI : ce ne sont pas des options, `sansModeLarge` ne
   les voit pas. Liste NOMMÉE, par CLI ; une variable absente passe — la limite est dite dans le guide.
   `COPILOT_ALLOW_ALL` est l'équivalent de `--allow-all-tools` (documentation du CLI Copilot). */
const VARIABLES_LARGES = {
  copilot: ['COPILOT_ALLOW_ALL'],
};
/** Les variables de `env` (un objet) qui élargissent un CLI connu. */
function variablesLarges(env) {
  const noms = new Set(Object.values(VARIABLES_LARGES).flat());
  return Object.keys(env || {}).filter((k) => noms.has(k) && String(env[k]).trim() !== '' && !/^(0|false|no)$/i.test(String(env[k]).trim()));
}
/** Les noms de variables d'un texte `NOM=valeur` par ligne (`agent_env`, un profil). */
function envDeTexte(texte) {
  const out = {};
  for (const l of String(texte || '').split('\n')) { const i = l.indexOf('='); if (i > 0) out[l.slice(0, i).trim()] = l.slice(i + 1); }
  return out;
}

/* ---------- P2 : LES LISTES DE L'ORGANISATION ----------
   `agents.args_interdits` : posée, elle vaut ; absente, sous mode sécurisé imposé, ce défaut. Jamais sous une
   politique qui ne dit rien des agents. */
const ARGS_INTERDITS_DEFAUT = ['--allow-all', '--allow-all-tools', '--allow-all-paths', '--allow-all-urls', '--yolo', '--config-dir', '--additional-mcp-config'];
const nomOption = (j) => String(j).split('=')[0];
/** Les jetons qui sont (ou commencent par `x=`) une option interdite. */
const argsInterditsDans = (jetons, interdits) => (jetons || []).map(String)
  .filter((j) => (interdits || []).some((a) => j === a || j.startsWith(`${a}=`)));
/** `agents.args_autorises` (liste blanche) : les options de l'utilisateur hors de la liste. Une valeur (jeton
    sans `-`) n'est pas une option ; `--` et ce qui suit non plus. */
function optionsHorsListe(jetons, autorises) {
  const out = [];
  for (const j of (jetons || []).map(String)) {
    // `--` n'arrête pas la lecture : il ferait prendre pour du texte les restrictions que Mergerie ajoute APRÈS.
    if (/^-/.test(j) && !(autorises || []).includes(nomOption(j))) out.push(nomOption(j));
  }
  return out;
}
/** `agents.commandes_autorisees` : les entrées de commande (`Bash(…)`, `shell(…)`) absentes de la liste. Les
    autres outils (`Read`, `Edit`…) ne sont pas des commandes et passent. */
const commandesHorsListe = (entrees, liste) => (entrees || []).map((x) => String(x).trim())
  .filter((e) => /^(bash|shell)\b/i.test(e) && !(liste || []).includes(e));

module.exports = { ARGS_INTERDITS_DEFAUT, argsInterditsDans, optionsHorsListe, commandesHorsListe, sansModeLarge, modeLargeDans, jokerTropLarge, jokersTropLarges, entreesListe, variablesLarges, envDeTexte, VARIABLES_LARGES };
