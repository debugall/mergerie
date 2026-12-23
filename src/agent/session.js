'use strict';
/* Couche d'adaptation « reprise de session d'agent » (spec §4), validée par le banc d'essai
 * de Réglages → AI sessions. Le reste de l'app ne manipule qu'une CLÉ logique de session ;
 * chaque backend la traduit en handle natif :
 *   - claude  : --session-id <uuid> (création) puis --resume <uuid> (reprise). Déterministe.
 *   - copilot : un COPILOT_HOME isolé par clé + --continue (l'unique session du home).
 *
 * Invariants (spec §4.4) : le cwd fait partie de l'identité de session (persister + vérifier) ;
 * jamais --continue côté claude ; une clé = une exécution à la fois (verrou côté appelant).
 */

const { spawn } = require('child_process');
const proc = require('../core/proc');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const copilot = require('./copilot');
const contexte = require('./contexte');
const agentargs = require('./args');
const agentpolicy = require('./policy');
const { avecPreambule } = require('../core/nonfiable');
const { DATA_DIR, ensureDir } = require('../core/paths');
const { t } = require('../core/i18n');

/* Le délai d'un appel : `AGENT_SESSION_TIMEOUT_MS` (env) l'emporte, sinon le réglage de l'agent
   (Réglages → Session IA, ou `AGENT_TIMEOUT_MS`/`COPILOT_TIMEOUT_MS`), relu à chaque lancement. */
const timeoutMs = () => Number(process.env.AGENT_SESSION_TIMEOUT_MS) || copilot.timeoutActuel();
const SESSIONS_ROOT = path.join(DATA_DIR, 'agent-sessions'); // homes Copilot isolés par clé

const backendName = () => agentpolicy.backendDe(copilot.COPILOT_BIN);
/* Le backend courant SAIT-IL reprendre une session ? C'est la question que posaient jusqu'ici
   les appelants sous la forme `backendName() !== 'unknown'` — fausse depuis que codex et gemini
   sont connus sans être reprenables : on la pose au registre. Non reprenable = repli one-shot
   (`copilot.runPrompt`), le comportement historique. */
const reprenable = () => !!require('./backends').pour(backendName()).resume;
const backendCourant = () => require('./backends').pour(backendName());

const slug = (key) => String(key).replace(/[^\w.-]/g, '_').slice(0, 120);

/* L'entrée standard de l'agent est fermée d'office. Sans ça, `spawn` lui ouvre un tube que
   personne n'alimente ni ne ferme : le CLI attend des données, avertit au bout de trois secondes
   (« no stdin data received in 3s »), et cet avertissement finit par masquer la vraie erreur dans
   le message d'échec — quand il ne fait pas sortir le processus en code 1. `ignore` équivaut au
   `< /dev/null` que le CLI conseille lui-même. */
const STDIO = ['ignore', 'pipe', 'pipe'];

/* Tout process d'agent lancé ici s'ENREGISTRE auprès de `proc` (comme le font déjà git.js et
   copilot.js). Sans cet enregistrement, `proc.cancel` levait bien son drapeau d'annulation mais
   n'avait aucun enfant à tuer : « Stop » vidait la file et laissait l'agent tourner jusqu'à son
   délai — quinze minutes à écrire dans le clone et à consommer des tokens. Or c'est le chemin
   NOMINAL (COPILOT_BIN=claude), c'est-à-dire précisément la phase qu'on veut pouvoir arrêter. */

// `json` : la sortie est en événements (Copilot `--output-format json`) — lue par `sortie-copilot.js`.
function spawnAgent({ args, cwd, env, json = false }, onLog = () => {}) {
  return new Promise((resolve, reject) => {
    const bin = copilot.COPILOT_BIN;
    const shown = args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ');
    onLog(`$ ${bin} ${shown}  (cwd=${cwd})`);
    // L'environnement en liste blanche (`agentpolicy.envAgent`) : rien du `.env` de Mergerie.
    const child = spawn(bin, args, proc.options({ cwd, env: { ...agentpolicy.envAgent('copilot'), ...(env || {}) }, stdio: STDIO }));
    proc.setActive(child);                    // sans ça, « Stop » ne tue pas l'agent (cf. en-tête)
    let stdout = ''; let stderr = ''; let obuf = '';
    // Au délai, le GROUPE entier : un serveur ou des tests lancés par l'agent lui survivraient sinon.
    const TIMEOUT_MS = timeoutMs();
    const timer = setTimeout(() => { proc.tuerGroupe(child, 'SIGKILL'); reject(new Error(t('err.cmd.timeout', { cmd: bin, ms: TIMEOUT_MS }))); }, TIMEOUT_MS);
    // Streame la sortie ligne par ligne : on voit l'agent avancer (copilot n'a pas de mode événements).
    const ev = json ? require('./sortie-copilot').lecteur(onLog) : null;
    const lignes = (buf) => { const parts = buf.split('\n'); const reste = parts.pop(); for (const p of parts) ev.ligne(p); return reste; };
    child.stdout.on('data', (d) => { stdout += d; obuf = ev ? lignes(obuf + d) : emitLines(obuf + d, onLog); });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => { clearTimeout(timer); proc.clearActive(child); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      proc.clearActive(child);
      if (obuf) { if (ev) ev.ligne(obuf); else onLog(obuf); }
      if (code === 0) resolve(ev ? ev.texte(stdout) : stdout.trim());
      else reject(new Error(t('err.cmd.failed', { cmd: bin, code, sortie: (stderr || stdout).slice(0, 500) })));
    });
  });
}

function emitLines(buf, onLog) {
  const parts = buf.replace(/\r/g, '\n').split('\n');
  const remainder = parts.pop();
  for (const p of parts) if (p.trim()) onLog(p);
  return remainder;
}

// Indice court pour un appel d'outil (fichier édité, commande, motif) — pour un log lisible.
function toolHint(input) {
  if (!input || typeof input !== 'object') return '';
  const f = input.file_path || input.path || input.notebook_path;
  if (f) return ` ${f}`;
  if (input.command) return ` ${String(input.command).slice(0, 70)}`;
  if (input.pattern) return ` /${input.pattern}/`;
  if (input.url) return ` ${input.url}`;
  return '';
}

/* Deux appels d'outil méritent mieux que leur nom brut : `Skill` (quel skill a servi — la
   question « l'agent a-t-il vraiment utilisé le skill ? » se posait à chaque run) et `Agent`
   (quel sous-agent, sur quoi). Le reste garde `» <outil> <indice>`. */
const nbLignes = (s) => (s == null || s === '' ? 0 : String(s).split('\n').length);
function ligneOutil(c) {
  const input = c.input || {};
  if (c.name === 'Skill' && input.skill) return `» skill ${input.skill}`;
  if (c.name === 'Agent' && input.subagent_type) {
    const p = String(input.prompt || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    return `» sous-agent ${input.subagent_type}${p ? ` — ${p}` : ''}`;
  }
  /* Une écriture dit sa taille : « Edit src/x.js (+12 −3) » se lit d'un coup d'œil, et le diff
     lui-même est dans l'annexe de la ligne (`annexeOutil`), ouvert au clic. */
  if (c.name === 'Edit' && (input.old_string != null || input.new_string != null)) {
    return `» Edit ${input.file_path || ''} (+${nbLignes(input.new_string)} −${nbLignes(input.old_string)})`;
  }
  if (c.name === 'MultiEdit' && Array.isArray(input.edits)) {
    const plus = input.edits.reduce((n, e) => n + nbLignes(e && e.new_string), 0);
    const moins = input.edits.reduce((n, e) => n + nbLignes(e && e.old_string), 0);
    return `» MultiEdit ${input.file_path || ''} (${input.edits.length} × · +${plus} −${moins})`;
  }
  if (c.name === 'Write' && input.content != null) return `» Write ${input.file_path || ''} (${nbLignes(input.content)} lignes)`;
  return `» ${c.name}${toolHint(input)}`;
}
/* CE QUE LA LIGNE NE MONTRE PAS, et que « … voir » ouvre : le diff d'un Edit, le contenu d'un
   Write. `null` pour tout le reste — une lecture, un Bash, une recherche n'ont rien à annexer. */
function annexeOutil(c) {
  const input = c.input || {};
  if (c.name === 'Edit' && (input.old_string != null || input.new_string != null)) {
    return { kind: 'edit', file: input.file_path || '', edits: [{ old: String(input.old_string || ''), new: String(input.new_string || '') }] };
  }
  if (c.name === 'MultiEdit' && Array.isArray(input.edits)) {
    return { kind: 'edit', file: input.file_path || '', edits: input.edits.map((e) => ({ old: String((e && e.old_string) || ''), new: String((e && e.new_string) || '') })) };
  }
  if (c.name === 'Write' && input.content != null) return { kind: 'write', file: input.file_path || '', content: String(input.content) };
  return null;
}
// Le texte d'un agent est tronqué DANS le journal ; l'annexe garde l'entier.
const TEXTE_MAX = 600;

// Claude en `--output-format stream-json` émet des ÉVÉNEMENTS NDJSON en DIRECT (contrairement
// à `json` qui ne rend qu'à la fin). On les streame en clair dans le log (texte de l'assistant
// + outils utilisés) et on capture le RÉSULTAT final (texte + session_id).
function runClaudeStream(args, cwd, onLog) {
  return new Promise((resolve, reject) => {
    const bin = copilot.COPILOT_BIN;
    const shown = args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ');
    onLog(`$ ${bin} ${shown}  (cwd=${cwd})`);
    const child = spawn(bin, args, proc.options({ cwd, env: agentpolicy.envAgent('claude'), stdio: STDIO }));
    proc.setActive(child);                    // idem : c'est LE chemin par défaut (claude)
    let stderr = ''; let buf = ''; let result = null; let sessionId = null; let lastText = '';
    let costUsd = null; let denials = [];
    const taille = contexte.suiviClaude();   // la taille du contexte au dernier tour (jauge de la ligne)
    // Au délai, le GROUPE entier : un serveur ou des tests lancés par l'agent lui survivraient sinon.
    const TIMEOUT_MS = timeoutMs();
    const timer = setTimeout(() => { proc.tuerGroupe(child, 'SIGKILL'); reject(new Error(t('err.cmd.timeout', { cmd: bin, ms: TIMEOUT_MS }))); }, TIMEOUT_MS);
    const handleLine = (line) => {
      const s = line.trim();
      if (!s) return;
      let ev;
      try { ev = JSON.parse(s); } catch { onLog(s.slice(0, 300)); return; } // ligne non-JSON : brut
      if (ev.session_id) sessionId = ev.session_id;
      taille.lire(ev);
      /* Un événement émis DANS un sous-agent porte `parent_tool_use_id`. On l'indente : sans
         ça, le journal d'un agent à sous-agents mélange à plat ce que dit le principal et ce que
         disent ses cinq chercheurs, et on ne sait plus qui parle. */
      const dire = ev.parent_tool_use_id ? (x, a) => onLog(`  ${x}`, a) : onLog;
      if (ev.type === 'assistant' && ev.message && Array.isArray(ev.message.content)) {
        for (const c of ev.message.content) {
          if (c.type === 'text' && String(c.text || '').trim()) {
            lastText = c.text;
            const txt = String(c.text).trim();
            /* Tronqué sur la ligne, entier dans l'annexe : le journal reste léger, et rien n'est perdu. */
            if (txt.length > TEXTE_MAX) dire(`${txt.slice(0, TEXTE_MAX)} …`, { kind: 'text', text: txt });
            else dire(txt);
          } else if (c.type === 'thinking' && String(c.thinking || '').trim()) {
            /* La réflexion de l'agent, jusqu'ici ignorée : une ligne courte, l'entier à côté. */
            const th = String(c.thinking).trim().replace(/\s+/g, ' ');
            dire(`∴ ${th.slice(0, 160)}${th.length > 160 ? ' …' : ''}`, th.length > 160 ? { kind: 'text', text: String(c.thinking).trim() } : undefined);
          } else if (c.type === 'tool_use') dire(ligneOutil(c), annexeOutil(c) || undefined);
        }
      } else if (ev.type === 'result') {
        result = (typeof ev.result === 'string') ? ev.result : lastText;
        if (typeof ev.total_cost_usd === 'number') costUsd = ev.total_cost_usd;
        if (Array.isArray(ev.permission_denials)) denials = ev.permission_denials;
      }
    };
    child.stdout.on('data', (d) => { buf += d; const parts = buf.split('\n'); buf = parts.pop(); for (const p of parts) handleLine(p); });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => { clearTimeout(timer); proc.clearActive(child); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      proc.clearActive(child);
      if (buf.trim()) handleLine(buf);
      /* Ce que l'agent n'a PAS eu le droit de faire est la première explication d'un résultat
         décevant, et la seule que le rapport ne contient jamais : l'agent, lui, ne sait pas
         qu'une allowlist l'a arrêté. On le dit au journal plutôt que de laisser chercher. */
      if (denials.length) {
        const d0 = denials[0] || {};
        onLog(t('agents.log.denied', { n: denials.length, count: denials.length, first: d0.tool_name || d0.tool || '?' }));
      }
      if (code === 0) resolve({ text: (result != null ? result : lastText) || '', sessionId, costUsd, denials, contexte: taille.valeur() });
      /* `stderr` est presque toujours vide ici : en mode stream-json, l'explication d'un échec
         arrive comme un événement `result` sur STDOUT (déjà capturé dans `result`/`lastText`),
         pas sur stderr — un flux que ce process n'utilise quasiment jamais. Sans ce repli
         (le même qu'aux deux autres appels de `err.cmd.failed` de ce fichier), le message
         d'erreur restait « claude a échoué (code 1) : » sans rien après les deux points. */
      else reject(new Error(t('err.cmd.failed', { cmd: bin, code, sortie: (stderr || result || lastText).slice(0, 500) })));
    });
  });
}

// Entrées du home Copilot à NE PAS importer dans le home isolé : sessions/historique (pour
// que --continue reprenne la bonne session et ne pollue pas l'historique réel) et contexte
// d'agent (skills, instructions) qui altérerait le comportement.
const COPILOT_EXCLUDE_ENTRIES = new Set([
  'history', 'history-session-state', 'sessions', 'session-state', 'logs', 'tmp',
  'skills', 'copilot-instructions.md',
]);

function firstExistingDir(cands) {
  for (const c of cands) { if (c && fs.existsSync(c)) return c; }
  return null;
}

// Un home isolé n'a pas l'auth du `/login` (stockée dans le home par défaut) : on lie
// (symlink) l'auth + la config du home source en écartant sessions et contexte. Best-effort.
function bootstrapCopilotHome(home) {
  const source = firstExistingDir([
    process.env.COPILOT_HOME,
    path.join(os.homedir(), '.copilot'),
    process.env.XDG_CONFIG_HOME && path.join(process.env.XDG_CONFIG_HOME, 'copilot'),
  ]);
  ensureDir(home);
  if (!source || path.resolve(source) === path.resolve(home)) return { source: null, linked: [] };
  const linked = [];
  for (const name of fs.readdirSync(source)) {
    if (COPILOT_EXCLUDE_ENTRIES.has(name)) continue;
    const dest = path.join(home, name);
    if (fs.existsSync(dest)) continue;
    try { fs.symlinkSync(path.join(source, name), dest); linked.push(name); } catch { /* best-effort */ }
  }
  return { source, linked };
}

/* Le CLI copilot dit « authentication » aussi bien quand le jeton manque que quand il n'a
   PAS PU le valider faute de réseau (« Authentication token found but could not be
   validated. … network fetch failed »). Chercher le mot « authenticat » envoyait donc vers
   /login et GH_TOKEN un utilisateur dont le seul tort était d'être derrière un proxy. On
   teste d'abord des motifs propres au transport — eux ne sont jamais ambigus. */
const NETWORK_RE = /network fetch failed|fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|getaddrinfo|tunnel error|EPROTO|ENOTFOUND|Check your network connection/i;
const AUTH_RE = /authenticat|COPILOT_GITHUB_TOKEN|GH_TOKEN|not logged|No authentication/i;
const COPILOT_HOSTS = 'github.com, api.github.com, githubcopilot.com, .githubcopilot.com, api.business.githubcopilot.com';

function enrichCopilotError(e, bootstrap, home) {
  const msg = String(e.message || '');
  if (NETWORK_RE.test(msg)) {
    return new Error([
      'Copilot : échec réseau lors de la validation du jeton — ce n’est pas un problème d’authentification.',
      `Message d’origine : ${msg.slice(0, 400)}`,
      'Causes probables : proxy d’entreprise bloquant api.github.com ou api.business.githubcopilot.com, DNS, pare-feu.',
      `Solutions : 1) vérifier que le serveur joint ces hôtes (curl -x "$HTTP_PROXY" https://api.github.com) ;`,
      `2) si un proxy est en cause, ajouter un NO_PROXY couvrant ${COPILOT_HOSTS} dans le .env du serveur ;`,
      '3) relancer ensuite le job.',
    ].join('\n'));
  }
  if (!AUTH_RE.test(msg)) return e;
  const src = bootstrap && bootstrap.source;
  return new Error([
    'Copilot : authentification introuvable dans le home isolé.',
    src ? `Auth liée depuis ${src} : ${bootstrap.linked.join(', ') || '(rien)'} — mais non reconnue.` : 'Aucun home Copilot source trouvé pour importer l’auth.',
    'Solutions : 1) définir COPILOT_GITHUB_TOKEN / GH_TOKEN dans l’environnement du serveur (.env) ;',
    `2) ou authentifier ce home une fois : COPILOT_HOME=${home} copilot puis /login.`,
  ].join('\n'));
}

/* Lance l'agent dans une session logique `key`.
 * - resume=false : crée la session (claude --session-id / copilot home neuf + bootstrap).
 * - resume=true  : reprend la session (claude --resume / copilot --continue), en passant le
 *   `handle` renvoyé au premier run.
 * Renvoie { text, sessionId, handle, backend }. `handle` est l'identifiant À REPRENDRE la
 * prochaine fois — il peut différer de celui passé en entrée (cf. claude --resume, qui forke).
 * Le handle et le cwd sont à PERSISTER par
 * l'appelant (le cwd fait partie de l'identité de session — refuser une reprise si mismatch).
 * `saveur` dit ce qu'on demande à l'agent (`agentpolicy`) : une saveur de lecture le lance sans
 * le mode large de `COPILOT_ARGS` ; une saveur inconnue garde l'écriture. `addDirs` : dossiers
 * hors du cwd que la lecture doit pouvoir ouvrir.
 */
/* L'AUDIT (P6) : la fin de chaque passe — durée, coût, issue, empreinte et taille du prompt et de la réponse,
   jamais leur texte. Émis sans attendre : le bus attend ses abonnés, la session ne les attend pas. */
async function runInSession(o) {
  const debut = Date.now();
  const fin = (issue, r) => require('../core/events').emit('agent.fin', {
    backend: backendName(), saveur: o.saveur || null, cle: o.key != null ? String(o.key) : null, reprise: !!o.resume,
    duree_ms: Date.now() - debut, cout_usd: r && r.costUsd != null ? r.costUsd : null, issue,
    prompt: empreinte(o.prompt), reponse: r ? empreinte(r.text) : null,
  }).catch(() => {});
  try { const r = await runInSessionBrut(o); fin('ok', r); return r; } catch (e) { fin('echec', null); throw e; }
}
const empreinte = (s) => (s == null ? null : { sha256: crypto.createHash('sha256').update(String(s)).digest('hex'), taille: String(s).length });

async function runInSessionBrut({ key, handle, prompt: promptRecu, cwd, resume = false, onLog = () => {}, options, saveur, addDirs, onHandle }) {
  const backend = backendName();
  if (!reprenable()) throw new Error(t('err.agent.backend', { bin: copilot.COPILOT_BIN, backend: backendCourant().label }));
  agentpolicy.exigerBudget();                // le plafond du jour, avant de dépenser
  await require('./conformite').preparer(copilot.COPILOT_BIN, backend, agentpolicy.envAgent(backend));
  const pol = argvSaveur(backend, saveur, options, addDirs, cwd, onLog);
  if (pol.conformite) onLog(t('agents.log.conformite', pol.conformite));
  const prompt = avecPreambule(promptRecu);  // ce qui est balisé comme donnée est dit tel
  const EXTRA = [...pol.extra, ...pol.args];
  /* UNE SAVEUR DE LECTURE GARDE LA LISTE DE `pol` SEULE (S3, plan_secure.md lot A) : si le
     profil ajoutait son propre `--permission-mode`/`--allowedTools` par-dessus, ce dernier
     l'EMPORTERAIT sur la ligne de commande — une union déguisée en intersection. */
  const optionsPourArgs = pol.lecture && options
    ? { ...options, permissionMode: undefined, allowedTools: undefined, disallowedTools: undefined }
    : options;
  /* Les options du PROFIL viennent après `COPILOT_ARGS` : le .env pose le socle commun à
     toutes les sessions, l'agent l'affine. Sans profil, `extra.args` est vide et l'argv est
     exactement celui d'avant — c'est l'invariant d'`agentargs`. */
  const extra = agentargs.argsFor(backend, optionsPourArgs);
  if (extra.ignored.length) onLog(t('agents.log.copilot-ignored', { list: extra.ignored.join(', ') }));

  if (backend === 'claude') {
    const id = handle || crypto.randomUUID();
    // stream-json (+ --verbose, requis en -p) : événements en DIRECT → progression visible.
    const sess = resume ? ['--resume', id] : ['--session-id', id];
    // Le handle est connu AVANT de lancer : qui veut reprendre une session arrêtée en route l'a.
    if (!resume && typeof onHandle === 'function') { try { onHandle(id); } catch { /* best-effort */ } }
    const bornes = agentpolicy.argsMaxTurns(backend, [...EXTRA, ...extra.args]);
    const args = [...EXTRA, ...extra.args, ...bornes, ...sess, '--output-format', 'stream-json', '--verbose', '-p', prompt];
    const out = await runClaudeStream(args, cwd, onLog);
    /* LE HANDLE À GARDER EST CELUI QUE L'AGENT ANNONCE, pas celui qu'on lui a passé. `claude
       --resume <id>` ne poursuit pas l'échange sous le même identifiant : il en ouvre un
       nouveau, qui porte l'ancien plus le tour qu'on vient de faire. Rendre l'ancien faisait
       repartir la passe suivante de l'état d'AVANT — deux suivis d'affilée sur le même projet
       ne se voyaient donc pas l'un l'autre. On rend l'identifiant courant ; si le backend garde
       le même (création, ou reprise qui ne forke pas), rien ne change. */
    return { text: out.text, sessionId: out.sessionId, handle: out.sessionId || id, backend, costUsd: out.costUsd, denials: out.denials || [], contexte: out.contexte || null };
  }

  // copilot : home isolé par clé (persistant entre les passes d'une même session).
  const home = handle || path.join(SESSIONS_ROOT, slug(key));
  let bootstrap = null;
  if (!resume) {
    try { fs.rmSync(home, { recursive: true, force: true }); } catch { /* neuf */ }
    bootstrap = bootstrapCopilotHome(home);
  }
  const avantPrompt = resume ? [...EXTRA, ...extra.args, '--continue'] : [...EXTRA, ...extra.args];
  // R1 : sous politique, l'argv réellement transmis (profil et reprise compris) porte les restrictions attendues.
  const effectif = agentpolicy.controlerArgvFinal({ backend, bin: copilot.COPILOT_BIN, lecture: pol.lecture, argv: avantPrompt });
  if (effectif) onLog(t('agents.log.copilot-effectif', { refuses: effectif.refuses.join(', '), autorises: effectif.autorises }));
  /* En événements quand ce CLI le sait : le retour ne garde que la réponse finale, pas les messages intermédiaires
     ni les lignes d'outil (`sortie-copilot.js`). Un CLI plus ancien reste en texte, comme avant. */
  const json = !!agentpolicy.capacites(copilot.COPILOT_BIN).sortieJson;
  const args = [...avantPrompt, ...(json ? ['--output-format', 'json'] : []), '-p', prompt];
  try {
    const text = await spawnAgent({ args, cwd, env: { COPILOT_HOME: home }, json }, onLog);
    return { text, sessionId: null, handle: home, backend, costUsd: null, denials: [], contexte: contexte.contexteCopilot(home) };
  } catch (e) {
    throw enrichCopilotError(e, bootstrap, home);
  }
}

const NOTES = {
  'copilot-lecture-non-restreinte': 'agents.log.copilot-not-restricted',
  'copilot-ecriture-non-restreinte': 'agents.log.copilot-write-not-restricted',
  'backend-non-restreint': 'agents.log.backend-not-restricted',
  'yolo-sans-restriction': 'agents.log.yolo-unrestricted',
};
/* Les options de permission d'un lancement, et ce qu'on en dit au journal : ce que copilot ne
   peut pas restreindre, et le MODE retenu pour une écriture (lot A, point 2). */
function argvSaveur(backend, saveur, options, addDirs, cwd, onLog = () => {}) {
  const profil = !!(options && (options.permissionMode || (options.allowedTools || []).length));
  agentpolicy.exigerOutilsConformes((options && options.allowedTools) || []);
  const pol = agentpolicy.argvPermissions({
    backend, bin: copilot.COPILOT_BIN, extra: copilot.EXTRA_ARGS, kind: saveur, profil, addDirs, cwd,
    allowedToolsProfil: (options && options.allowedTools) || [],
  });
  if (pol.note && NOTES[pol.note]) onLog(t(NOTES[pol.note], pol.noteVars || {}));
  /* LE NIVEAU DE GARANTIE EN PREMIÈRE LIGNE : ce que ce lancement peut promettre, avant qu'il
     ne dise quoi que ce soit d'autre. */
  onLog(t(`agents.log.level.${agentpolicy.niveauDe(copilot.COPILOT_BIN)}`, { backend: backendCourant().label }));
  if (pol.mode === 'yolo') return pol;      // rien d'autre à dire : aucune restriction du lanceur
  if (pol.mode === 'large') onLog(t('agents.log.write-mode-large'));
  else if (pol.mode === 'allowlist') {
    onLog(pol.sandboxDemandeNonVerifie ? t('agents.log.write-mode-sandbox-unverified') : t('agents.log.write-mode-allowlist'));
  } else if (pol.mode === 'sandbox') onLog(t('agents.log.write-mode-sandbox'));
  return pol;
}

// Commande à COPIER pour reprendre soi-même la session dans un terminal : `cd` vers le bon
// dossier + lancement de l'agent avec le handle de session. claude : --resume <uuid> ;
// copilot : COPILOT_HOME=<home> + --continue. Renvoie null si la session n'a pas de handle.
function shQuote(s) { return `'${String(s).replace(/'/g, "'\\''")}'`; }
function resumeCommand(backend, handle, cwd, options) {
  if (!backend || !handle) return null;
  const bin = copilot.COPILOT_BIN;
  /* Les options du profil font PARTIE de la commande à recopier : reprendre une session
     d'agent sans son modèle ni son allowlist, c'est reprendre une autre session. */
  const mots = [...(copilot.EXTRA_ARGS || []), ...agentargs.argsFor(backend, options).args];
  const extra = mots.length ? ` ${mots.map((a) => (/[\s"']/.test(a) ? shQuote(a) : a)).join(' ')}` : '';
  /* Le `cd` n'est émis que si le dossier de travail est CONNU. Il ne l'est pas quand la
     session a été fournie à la création : on sait la reprendre, pas d'où elle vient. Mieux
     vaut une commande à lancer depuis le bon dossier soi-même que pas de commande du tout —
     sans quoi le bouton disparaîtrait précisément dans le cas où l'on cherche cette session. */
  const cd = cwd ? `cd ${shQuote(cwd)} && ` : '';
  return require('./backends').pour(backend).resumeCommand({ bin, suffixe: extra, handle, cd, shQuote });
}

module.exports = { backendName, reprenable, backendCourant, argvSaveur, runInSession, resumeCommand, enrichCopilotError, SESSIONS_ROOT, ligneOutil, annexeOutil };
