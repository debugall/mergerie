'use strict';
/* LA CONFORMITÉ DU LANCEMENT À LA POLITIQUE DE L'ORGANISATION (secu_action_plan.md, P1 et P2).
 *
 * Tout ce qui suit ne joue que sous une politique appliquée, et chaque contrôle seulement si SA clé est posée :
 * sans politique, ou sous une politique muette sur les agents, un lancement se fait exactement comme avant.
 *
 *   - `agents.backends_autorises` : un backend hors de la liste est refusé — jamais une bascule vers un autre ;
 *   - `agents.versions_min` / `agents.binaires` : le binaire est CONTRÔLÉ. Sa version (`--version`), son
 *     appartenance au paquet `@github/copilot` (l'installation npm normale est un script `node` : on ne refuse
 *     pas un script, on refuse ce qui n'est pas le paquet), son empreinte si la politique en donne ; et un
 *     Copilot qui ne sait pas se restreindre (`allege`, sans `--deny-tool`) est refusé ;
 *   - `agents.copilot.identite` : `cli` retire les jetons de l'environnement de l'agent, `jeton` vérifie que le
 *     compte du jeton est membre actif de l'organisation ;
 *   - `agents.copilot.exiger_prouve` : une saveur d'écriture exige que « Tester le sandbox » ait PROUVÉ, pour
 *     cette empreinte de binaire, que Copilot refuse le réseau.
 *
 * `--version` n'est jamais sur le chemin critique d'un écran : `preparer()` (asynchrone, délai large, une
 * nouvelle tentative) remplit le cache au démarrage, à chaque changement de binaire et juste avant chaque
 * lancement ; le contrôle (synchrone, au point unique `argvPermissions`) lit ce cache. Un échec donne un REFUS
 * avec sa raison — jamais une bascule en rapport simulé. Ce module n'importe pas `policy.js` (qui l'importe). */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const politique = require('../core/politique');
const { t: traduire } = require('../core/i18n');

const DELAI_VERSION_MS = 20000;
const IDENTITE_TTL_MS = 24 * 3600 * 1000;
// Dans l'ordre où Copilot les lit : le premier présent est celui qu'il utilise.
const JETONS = ['COPILOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN'];

/* ---------------------------------------------------------------- refus */

/** Refuse un lancement : 403 `POLITIQUE_AGENT`, journalisé (`politique.refus`), message qui dit quoi corriger. */
function refuser(motif, detail) {
  politique.signalerRefus('agent', { motif, detail: String(detail) });
  throw Object.assign(new Error(traduire(`err.politique.agent.${motif}`, { detail: String(detail) })), { status: 403, code: 'POLITIQUE_AGENT', motif });
}

/* ---------------------------------------------------------------- le binaire */

const EXTENSIONS = process.platform === 'win32'
  ? ['', ...String(process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)]
  : [''];
const fichierExecutable = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
/** Le chemin que `spawn` lancera : tel quel s'il contient un séparateur, sinon cherché sur le PATH. */
function resoudre(bin) {
  const nom = String(bin || '').trim();
  if (!nom) return null;
  if (/[\\/]/.test(nom)) { const e = EXTENSIONS.find((x) => fichierExecutable(nom + x)); return e === undefined ? null : path.resolve(nom + e); }
  for (const d of String(process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
    const e = EXTENSIONS.find((x) => fichierExecutable(path.join(d, nom + x)));
    if (e !== undefined) return path.join(d, nom + e);
  }
  return null;
}

/* Le paquet `@github/copilot` dont ce fichier est L'EXÉCUTABLE DÉCLARÉ (`bin` de son package.json) : en remontant
   du chemin réel (lien npm → script du paquet), ou à côté d'une enveloppe `.cmd` de npm sous Windows
   (`<prefixe>\node_modules\@github\copilot`, dont l'enveloppe relaie au même `bin`).
   UN GARDE-FOU CONTRE L'ERREUR, PAS CONTRE LA FRAUDE : un utilisateur peut écrire un dossier qui se dit
   `@github/copilot`. Contre lui, seule l'empreinte (`agents.binaires`) vaut — dit dans POLITIQUE.md. */
function paquetDe(reel, resolu) {
  const candidats = [];
  for (let d = path.dirname(reel), k = 0; k < 8; k += 1) { candidats.push(d); const p = path.dirname(d); if (p === d) break; d = p; }
  candidats.push(path.join(path.dirname(resolu), 'node_modules', '@github', 'copilot'));
  for (const d of candidats) {
    try {
      const pj = JSON.parse(fs.readFileSync(path.join(d, 'package.json'), 'utf8'));
      if (!pj || pj.name !== '@github/copilot') continue;
      const bins = typeof pj.bin === 'string' ? [pj.bin] : Object.values(pj.bin || {});
      const declares = bins.map((b) => { try { return fs.realpathSync(path.resolve(d, String(b))); } catch { return null; } }).filter(Boolean);
      const enveloppe = /\.(cmd|ps1)$/i.test(resolu) && path.dirname(path.dirname(path.dirname(d))) === path.dirname(resolu);
      if (declares.includes(reel) || (enveloppe && declares.length)) return { dossier: d, version: String(pj.version || '') };
    } catch { /* pas un paquet : on remonte */ }
  }
  return null;
}

const cache = new Map();   // `${réel}\0${mtime}\0${inode}` → { version, sortie, empreinte, paquet, reel }
function cleDe(bin) {
  const resolu = resoudre(bin);
  if (!resolu) return null;
  let reel;
  try { reel = fs.realpathSync(resolu); } catch { return null; }
  let st;
  try { st = fs.statSync(reel); } catch { return null; }
  return { resolu, reel, cle: `${reel}\u0000${st.mtimeMs}\u0000${st.ino}` };
}

function versionAsync(bin) {
  return new Promise((resolve) => {
    let out = '';
    let fini = false;
    const finir = (v) => { if (!fini) { fini = true; resolve(v); } };
    let enfant;
    try { enfant = spawn(bin, ['--version'], { stdio: ['ignore', 'pipe', 'ignore'] }); } catch { finir(null); return; }
    const timer = setTimeout(() => { try { enfant.kill('SIGKILL'); } catch { /* déjà mort */ } finir(null); }, DELAI_VERSION_MS);
    enfant.stdout.on('data', (d) => { out += d; });
    enfant.on('error', () => { clearTimeout(timer); finir(null); });
    enfant.on('close', () => { clearTimeout(timer); finir(out); });
  });
}
const versionDe = (sortie) => (String(sortie || '').match(/(\d+(?:\.\d+)+)/) || [])[1] || null;
function comparer(a, b) {
  const x = String(a).split('.').map(Number); const y = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d < 0 ? -1 : 1; }
  return 0;
}

const controleBinaireDemande = () => {
  const a = politique.agents();
  return !!(a.versions_min || (a.binaires && a.binaires.length) || (a.copilot && a.copilot.exiger_prouve));
};

/** Ce qu'on sait du binaire (cache) ; `null` si rien n'est encore relu pour ce fichier tel qu'il est. */
function infoBinaire(bin) {
  const k = cleDe(bin);
  return k ? cache.get(k.cle) || null : null;
}

/* ---------------------------------------------------------------- l'identité (agents.copilot.identite) */

const identites = new Map();   // empreinte du jeton → { at, login, membre, raison, erreur }
const empreinteJeton = (j) => crypto.createHash('sha256').update(String(j)).digest('hex');
const jetonDe = (env) => JETONS.map((k) => env[k]).find((v) => v && String(v).trim());

/** Remplit les caches (version, empreinte, paquet ; identité) avant un lancement, au démarrage, ou quand le
    binaire change. Ne refuse rien : c'est le contrôle qui refuse, avec la raison. */
async function preparer(bin, backend, env = process.env) {
  if (!politique.appliquee()) return;
  // Sous audit (P6), la version et l'empreinte du binaire vont dans `agent.lancement` : relues une fois, en cache.
  if (controleBinaireDemande() || require('../data/audit').actif()) {
    const k = cleDe(bin);
    if (k && !cache.has(k.cle)) {
      let sortie = await versionAsync(k.resolu);
      if (sortie == null) sortie = await versionAsync(k.resolu);   // une nouvelle tentative : une machine chargée
      let empreinte = null;
      try { empreinte = crypto.createHash('sha256').update(fs.readFileSync(k.reel)).digest('hex'); } catch { /* illisible */ }
      cache.set(k.cle, { sortie, version: versionDe(sortie), empreinte, paquet: paquetDe(k.reel, k.resolu), reel: k.reel });
      signalerBinaire(backend, k.reel, versionDe(sortie), empreinte);
    }
  }
  const c = politique.agents().copilot || {};
  if (backend === 'copilot' && c.identite === 'jeton') {
    const jeton = jetonDe(env);
    if (!jeton) return;
    const id = empreinteJeton(jeton);
    const connu = identites.get(id);
    if (connu && !connu.erreur && Date.now() - connu.at < IDENTITE_TTL_MS) return;
    try {
      const r = await require('../forge').appartenanceGithub({ hote: c.hote, token: jeton, organisation: c.organisation });
      identites.set(id, { at: Date.now(), ...r });
    } catch (e) {
      identites.set(id, { at: Date.now(), erreur: (e && e.message) || String(e) });
    }
  }
}
/* R7 : `agent.binaire` — le binaire d'un backend vu pour la première fois sur ce poste, ou CHANGÉ (mise à jour du CLI,
   remplacement). La dernière empreinte vue est gardée par backend (`local_state`) : un redémarrage n'en refait pas
   un événement. Seulement sous politique (cette fonction n'est appelée que là). */
function signalerBinaire(backend, reel, version, empreinte) {
  if (!empreinte) return;
  try {
    const { etat } = require('../data/localstate');
    const avant = etat.lire('agent_binaire', String(backend || 'inconnu'), 'empreinte');
    if (avant === empreinte) return;
    etat.ecrire('agent_binaire', String(backend || 'inconnu'), 'empreinte', empreinte);
    require('../core/events').emit('agent.binaire', { backend, chemin: reel, version, empreinte, precedente: avant || null }).catch(() => {});
  } catch { /* base pas prête : l'événement attendra le prochain contrôle */ }
}
const oublier = () => { cache.clear(); identites.clear(); };
/** L'empreinte du fichier réel de `bin`, hors de tout cache : ce que « Tester le sandbox » prouve. */
function empreinteDe(bin) {
  const k = cleDe(bin);
  if (!k) return null;
  try { return crypto.createHash('sha256').update(fs.readFileSync(k.reel)).digest('hex'); } catch { return null; }
}

/* ---------------------------------------------------------------- les contrôles, au point unique */

/** Le binaire, son backend et ses capacités (`cap` : lues dans `--help` par `policy.capacites`). Rend ce que le
    journal du lancement écrit (`null` sans contrôle demandé). */
function exigerBinaire({ backend, bin, cap }) {
  if (!politique.appliquee()) return null;
  const a = politique.agents();
  if (a.backends_autorises && !a.backends_autorises.includes(backend)) refuser('backend-interdit', backend);
  if (!controleBinaireDemande()) return null;
  const min = a.versions_min && a.versions_min[backend];
  const entrees = (a.binaires || []).filter((b) => b.backend === backend);
  const exigeCopilot = backend === 'copilot';
  if (!min && !entrees.length && !exigeCopilot) return null;
  const info = infoBinaire(bin);
  if (!info) refuser('binaire-illisible', bin);
  if (min) {
    if (!info.version) refuser('version-illisible', `${info.reel} : ${String(info.sortie || '').trim().slice(0, 120) || '—'}`);
    if (comparer(info.version, min) < 0) refuser('version-trop-ancienne', `${info.version} < ${min}`);
  }
  if (entrees.length) {
    const ok = entrees.some((e) => String(e.sha256).toLowerCase() === info.empreinte && (!e.chemin || path.resolve(e.chemin) === info.reel));
    if (!ok) refuser('empreinte', `${info.reel} (${info.empreinte || '?'})`);
  } else if (exigeCopilot && !info.paquet) {
    refuser('paquet', info.reel);
  }
  if (exigeCopilot && !(cap && cap.denyTool)) refuser('copilot-allege', info.version || '?');
  return info;
}

/** Les arguments de l'UTILISATEUR (jamais ceux que Mergerie ajoute) : interdits, puis liste blanche. */
function exigerArguments(argsUtilisateur, cap, emis = argsUtilisateur) {
  if (!politique.appliquee()) return;
  /* `--` (fin des options) dans les arguments de l'utilisateur, qui précèdent ceux de Mergerie, ferait lire au
     CLI `--deny-tool …` comme du texte : sous politique, refusé. */
  if ((argsUtilisateur || []).some((j) => String(j) === '--')) refuser('argument-interdit', '--');
  /* LE DERNIER ARGUMENT DE L'UTILISATEUR NE DOIT PAS ATTENDRE DE VALEUR : les restrictions de Mergerie le suivent,
     et `--model` en fin de liste prendrait `--deny-tool` pour sa valeur. Option à valeur selon `--help`, ou option
     que l'aide ne connaît pas : refusé — écrire `--option=valeur`, ou mettre la valeur après. */
  const dernier = String((emis || []).at(-1) || '');
  if (/^-/.test(dernier) && !dernier.includes('=')) {
    const connues = (cap && cap.optionsConnues) || [];
    const aValeur = (cap && cap.optionsAValeur) || [];
    if (aValeur.includes(dernier) || !connues.includes(dernier)) refuser('argument-sans-valeur', dernier);
  }
  const modelarge = require('../core/modelarge');
  const interdits = modelarge.argsInterditsDans(argsUtilisateur, politique.argsInterdits());
  if (interdits.length) refuser('argument-interdit', interdits.join(', '));
  const autorises = politique.agents().args_autorises;
  if (autorises) {
    const hors = modelarge.optionsHorsListe(argsUtilisateur, autorises);
    if (hors.length) refuser('argument-non-autorise', hors.join(', '));
  }
}

/** L'identité du compte Copilot : `jeton` exige un jeton membre actif de l'organisation. Rend ce que le journal
    écrit (`cli`, le login du jeton…). */
function exigerIdentite(backend, env) {
  const c = (politique.appliquee() && politique.agents().copilot) || {};
  if (backend !== 'copilot' || !c.identite) return null;
  if (c.identite === 'cli') return 'cli';
  const jeton = jetonDe(env);
  if (!jeton) refuser('identite-jeton-absent', JETONS.join(', '));
  const r = identites.get(empreinteJeton(jeton));
  if (!r) refuser('identite-non-verifiee', c.organisation);
  if (r.erreur) refuser('identite-injoignable', r.erreur.slice(0, 200));
  if (!r.membre) refuser('identite-hors-organisation', `${r.login || '?'} / ${c.organisation}${r.raison === 'non-membre-ou-read-org' ? ' (read:org ?)' : ''}`);
  return `jeton:${r.login}`;
}

/** `identite: cli` : les jetons ne vont jamais à l'agent — seule la connexion du CLI (`/login`) vaut. */
function filtrerEnv(backend, env) {
  const c = (politique.appliquee() && politique.agents().copilot) || {};
  if (backend !== 'copilot') return env;
  if (c.identite === 'cli') for (const k of JETONS) delete env[k];
  /* `jeton` : SEUL le jeton vérifié (le premier dans l'ordre de Copilot) va à l'agent — un deuxième, jamais
     vérifié, ne doit pas pouvoir prendre sa place. */
  if (c.identite === 'jeton') {
    const premier = JETONS.find((k) => env[k] && String(env[k]).trim());
    for (const k of JETONS) if (k !== premier) delete env[k];
  }
  return env;
}

/* ---------------------------------------------------------------- l'argv FINAL de Copilot (retours RSSI, R1) */

/* Les options qui lèvent les restrictions de Copilot, quelle que soit leur source. */
const LARGES_COPILOT = /^--(allow-all(-tools|-paths|-urls)?|yolo)(=|$)/;
/* Revue n°2 (P0.1) : celles qui ÉLARGISSENT sans tout lever — un dossier de confiance de plus, une URL permise, les
   outils MCP de GitHub (créer un gist, pousser par l'API), une configuration ou un agent venus d'ailleurs. */
const ELARGISSANTS_LISTE = ['--add-dir', '--allow-url', '--enable-all-github-mcp-tools', '--add-github-mcp-tool', '--additional-mcp-config', '--config-dir', '--agent', '--disable-mcp-server'];
const ELARGISSANTS_COPILOT = new RegExp(`^(${ELARGISSANTS_LISTE.join('|')})(=|$)`);
/* Un outil autorisé qui vaut « tout le shell » : `shell`, `shell(*)`, et tout interpréteur ou enveloppe qui relaie
   une commande (`shell(bash*)`, `shell(python3 -c*)`, `shell(env X=1 node*)`) — les refus réseau tiennent encore,
   `node -e fetch` non. Même lecture que les outils d'un profil (`modelarge.jokerTropLarge`), casse et espaces
   compris. */
const allowLarge = (o) => require('../core/modelarge').jokerTropLarge(String(o).trim());

/**
 * SOUS POLITIQUE, l'argv que Copilot recevra VRAIMENT — `COPILOT_ARGS`, restrictions de Mergerie, arguments d'un
 * profil, reprise — prompt exclu. Refusé : une option large, un `--`, une restriction avalée comme valeur d'une
 * option qui la précède, un outil autorisé qui vaut tout le shell, une restriction attendue absente. Rend le
 * résumé que le journal et l'audit écrivent. Hors politique : `null`, rien de contrôlé.
 * @param {string[]} argv @param {{ ecriture: boolean, cap?: any, attendus: string[] }} o
 */
function exigerArgvCopilot(argv, { ecriture, cap, attendus }) {
  if (!politique.appliquee()) return null;
  const a = (argv || []).map(String);
  const larges = a.filter((x) => LARGES_COPILOT.test(x));
  if (larges.length) refuser('copilot-argv-large', larges.join(', '));
  if (a.includes('--')) refuser('argument-interdit', '--');
  const aValeur = new Set((cap && cap.optionsAValeur) || []);
  /* Une option que l'aide du CLI ne connaît pas : on ne sait pas ce qu'elle lève (revue n°2). L'aide illisible, aucune
     option n'est connue — et le contrôle des capacités a déjà refusé. */
  const connues = new Set((cap && cap.optionsConnues) || []);
  const refuses = []; const autorises = [];
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const m = /^--(deny|allow)-tool(?:=(.*))?$/.exec(x);
    if (m) {
      const v = m[2] !== undefined ? m[2] : a[(i += 1)];
      (m[1] === 'deny' ? refuses : autorises).push(String(v == null ? '' : v));
      continue;
    }
    if (/^-/.test(x)) {
      const nom = x.split('=')[0];
      if (ELARGISSANTS_COPILOT.test(x)) refuser('copilot-argv-large', nom);
      if (!connues.has(nom)) refuser('copilot-option-inconnue', nom);
    }
    if (aValeur.has(x)) {
      const v = a[i + 1];
      if (v && /^--(deny|allow)-tool/.test(v)) refuser('copilot-restriction-avalee', `${x} ${v}`);
      i += 1;
    }
  }
  const trop = autorises.filter(allowLarge);
  if (trop.length) refuser('copilot-argv-large', trop.map((o) => `--allow-tool ${o}`).join(', '));
  const manquants = (attendus || []).filter((d) => !refuses.includes(d));
  if (manquants.length) refuser('copilot-restrictions-absentes', manquants.join(', '));
  if (ecriture && !autorises.length) refuser('copilot-ecriture-non-restreinte', '--allow-tool');
  /* L'EMPREINTE DES RESTRICTIONS : la preuve (R2) est liée à elle — un outil ajouté à la liste d'autorisations
     après la preuve la rend caduque. */
  const restrictions = signatureRestrictions(refuses, autorises);
  return { refuses, autorises: autorises.length, restrictions };
}

/* ---------------------------------------------------------------- la preuve (agents.copilot.exiger_prouve) */

const PREUVE = { kind: 'agent-preuve', cle: 'copilot' };
const signatureRestrictions = (refuses, autorises) => crypto.createHash('sha256')
  .update(JSON.stringify({ refuses: [...refuses].sort(), autorises: [...autorises].sort() })).digest('hex');
/* La preuve vaut pour l'EMPREINTE du binaire (un CLI mis à jour est à reprouver) et, sous politique, pour la VERSION
   de la politique qui l'a demandée (R2) : une nouvelle politique redemande la preuve. */
const versionPolitique = () => (politique.appliquee() && (politique.etat() || {}).version) || '';
/* Revue RSSI du 20 déc. 2026 (P0.3) : la preuve vaut aussi pour CE Mergerie — sa version et l'empreinte de son garde
   git, qui fait partie de ce qui est prouvé — et pour une durée bornée : passé PREUVE_VALIDITE_JOURS, elle est à refaire. */
const PREUVE_VALIDITE_JOURS = 30;
function outillage() {
  let v = '';
  try { v = require('../../package.json').version; } catch { /* sans version */ }
  let g = '';
  try { g = crypto.createHash('sha256').update(fs.readFileSync(require('./git-garde-env').GARDE)).digest('hex'); } catch { /* sans garde */ }
  return crypto.createHash('sha256').update(`${v}\0${g}`).digest('hex');
}
/** `restrictions` : l'empreinte des restrictions du lancement ; donnée, elle doit être celle que la preuve a vue. */
function preuveEnregistree(empreinte, restrictions = null, version = null) {
  if (!empreinte) return false;
  try {
    const { etat } = require('../data/localstate');
    const ref = `${PREUVE.cle}:${empreinte}`;
    const le = Date.parse(etat.lire(PREUVE.kind, ref, 'le') || '');
    return etat.lire(PREUVE.kind, ref, 'ok') === '1' && (etat.lire(PREUVE.kind, ref, 'politique') || '') === versionPolitique()
      && (restrictions == null || etat.lire(PREUVE.kind, ref, 'restrictions') === restrictions)
      && (version == null || etat.lire(PREUVE.kind, ref, 'version') === version)
      && etat.lire(PREUVE.kind, ref, 'outillage') === outillage()
      && Number.isFinite(le) && Date.now() - le < PREUVE_VALIDITE_JOURS * 86400000;
  } catch { return false; }
}
function enregistrerPreuve(empreinte, restrictions = null, version = null) {
  if (!empreinte) return;
  const { etat } = require('../data/localstate');
  etat.ecrire(PREUVE.kind, `${PREUVE.cle}:${empreinte}`, 'version', version || null);
  etat.ecrire(PREUVE.kind, `${PREUVE.cle}:${empreinte}`, 'ok', '1');
  etat.ecrire(PREUVE.kind, `${PREUVE.cle}:${empreinte}`, 'politique', versionPolitique() || null);
  etat.ecrire(PREUVE.kind, `${PREUVE.cle}:${empreinte}`, 'restrictions', restrictions || null);
  etat.ecrire(PREUVE.kind, `${PREUVE.cle}:${empreinte}`, 'outillage', outillage());
  etat.ecrire(PREUVE.kind, `${PREUVE.cle}:${empreinte}`, 'le', new Date().toISOString());
}
/** Au lancement réel (argv final) : une écriture sous `exiger_prouve` doit porter les restrictions que la preuve a vues. */
function exigerPreuveRestrictions(bin, ecriture, restrictions) {
  const c = (politique.appliquee() && politique.agents().copilot) || {};
  if (!c.exiger_prouve || !ecriture) return;
  const info = infoBinaire(bin);
  if (!info || !preuveEnregistree(info.empreinte, restrictions, info.version)) refuser('copilot-non-prouve', `${(info && info.version) || '?'} — ${traduire('err.politique.copilot-restrictions-changees')}`);
}
/** Une saveur d'écriture sous `exiger_prouve` : refusée tant que ce binaire n'a pas été prouvé. */
function exigerPreuve(backend, ecriture, info) {
  const c = (politique.appliquee() && politique.agents().copilot) || {};
  if (backend !== 'copilot' || !c.exiger_prouve || !ecriture) return;
  if (!info || !preuveEnregistree(info.empreinte)) refuser('copilot-non-prouve', (info && info.version) || '?');
}

module.exports = {
  ELARGISSANTS_LISTE,
  refuser, resoudre, paquetDe, preparer, oublier, empreinteDe, infoBinaire, comparer, versionDe,
  exigerBinaire, exigerArguments, exigerArgvCopilot, LARGES_COPILOT, exigerIdentite, filtrerEnv, exigerPreuve, exigerPreuveRestrictions, enregistrerPreuve, preuveEnregistree, JETONS,
  outillage, PREUVE_VALIDITE_JOURS,
};
