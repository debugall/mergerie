'use strict';
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const proc = require('../core/proc');
const db = require('../db');
const { t } = require('../core/i18n');

// Comptage de tokens : utilise `gpt-tokenizer` (pur JS, hors-ligne) s'il est installé,
// sinon repli sur l'estimation ≈ 4 caractères / token (approx usuelle GPT/Claude).
// Ainsi le compteur fonctionne même sans la lib (env corporate sans npm).
let _tokenizer = null; // null = pas encore tenté, false = indisponible
function loadTokenizer() {
  if (_tokenizer !== null) return _tokenizer;
  try {
    const gt = require('gpt-tokenizer');
    const enc = gt.encode || (gt.default && gt.default.encode);
    _tokenizer = typeof enc === 'function' ? (txt) => enc(txt).length : false;
  } catch { _tokenizer = false; }
  return _tokenizer;
}
function countTokens(text) {
  const s = String(text || '');
  const tk = loadTokenizer();
  if (tk) { try { return tk(s); } catch { /* repli */ } }
  return Math.ceil(s.length / 4);
}

// Persiste la consommation d'un appel IA pour le footer télémétrie.
// Best-effort : ne doit jamais faire échouer un appel IA.
// `extraInput` : contenu que l'agent lit lui-même mais qui ne transite pas par le
// prompt (typiquement le diff, dont on ne passe que le CHEMIN). Sans lui, on comptait
// quelques centaines de tokens là où l'agent en consomme des dizaines de milliers.
let lastUsageId = null;
/* `owner` : { kind, id } — à quel objet la dépense se rattache (une session de dev, une
   question libre, un codage hors dépôt). Facultatif : sans lui la ligne reste comptée dans sa
   famille, comme avant. C'est ce qui permet de dire QUELLES sessions coûtent, pas seulement
   combien coûtent les sessions. */
/* `costUsd` : le coût ANNONCÉ par le backend, quand il en annonce un (le flux `claude` le
   donne à la fin de chaque passe). L'estimation en tokens reste calculée dans tous les cas —
   elle est le seul chiffre disponible sur un backend muet, et les deux se lisent côte à côte. */
function recordUsage(kind, prompt, output, extraInput, owner, costUsd) {
  try {
    const inText = String(prompt || '') + (extraInput ? `\n${extraInput}` : '');
    const outText = String(output || '');
    const tokens = countTokens(inText) + countTokens(outText);
    const info = db.prepare(`INSERT INTO usage (kind, prompt_chars, output_chars, tokens_est, created_at, owner_kind, owner_id, cost_usd)
      VALUES (?,?,?,?,?,?,?,?)`)
      .run(kind || null, inText.length, outText.length, tokens, new Date().toISOString(),
        (owner && owner.kind) || null, (owner && owner.id) || null,
        typeof costUsd === 'number' ? costUsd : null);
    lastUsageId = info.lastInsertRowid;
  } catch { /* usage best-effort */ }
}

// L'agent écrit son rapport DANS UN FICHIER (on lui demande explicitement de ne pas
// le dupliquer sur stdout) : ce texte échappait donc au comptage. On complète la
// ligne du dernier appel une fois le fichier lu — pas de nouvelle ligne, pour ne pas
// gonfler le nombre d'appels.
function addOutputToLastUsage(text) {
  try {
    if (!lastUsageId || !text) return;
    const s = String(text);
    db.prepare('UPDATE usage SET output_chars = output_chars + ?, tokens_est = tokens_est + ? WHERE id = ?')
      .run(s.length, countTokens(s), lastUsageId);
  } catch { /* best-effort */ }
}

/* L'AGENT SE RÈGLE DANS LES RÉGLAGES, SANS REDÉMARRER. Le binaire, ses arguments de base et le
   délai d'un appel vivent dans `local_config` (`agent_bin`, `agent_args`, `agent_timeout_ms`,
   Réglages → Session IA) ; le `.env` (`AGENT_BIN`/`AGENT_ARGS`/`AGENT_TIMEOUT_MS`, ou leurs
   anciens noms `COPILOT_*`) n'est plus qu'un DÉFAUT pour une base qui ne dit rien. Trois
   lectures à chaque appel plutôt qu'une constante figée au chargement : c'est ce qui permet de
   corriger un chemin faux depuis l'écran et de relancer la review tout de suite. La base est
   requise à la demande — ce module reste chargeable par un script sans MERGERIE_DATA_DIR. */
const DEFAUT_TIMEOUT_MS = 900000;
const ENV_BIN = () => process.env.AGENT_BIN || process.env.COPILOT_BIN || '';
const ENV_ARGS = () => process.env.AGENT_ARGS ?? process.env.COPILOT_ARGS ?? '';
const ENV_TIMEOUT = () => Number(process.env.AGENT_TIMEOUT_MS || process.env.COPILOT_TIMEOUT_MS || 0);
function reglagesAgent() {
  /* LE PROFIL DU LANCEMENT EN COURS (`agent/cli.js`) l'emporte, en bloc : une session qui a
     choisi un autre binaire prend SES arguments, même vides — le `.env` ne les complète pas. */
  const profil = require('./cli').courant();
  if (profil) return { bin: String(profil.bin || '').trim(), args: String(profil.args || ''), timeout: Number(profil.timeout_ms) || 0, profil: true };
  try {
    const { getConfig } = require('../data/config');
    const c = getConfig();
    return { bin: String(c.agent_bin || '').trim(), args: c.agent_args, timeout: Number(c.agent_timeout_ms) || 0, profil: false };
  } catch { return { bin: '', args: null, timeout: 0, profil: false }; }
}
function binActuel() { return reglagesAgent().bin || ENV_BIN() || 'copilot'; }
function argsActuels() {
  const r = reglagesAgent();
  const brut = r.profil ? r.args : ((r.args !== null && r.args !== undefined && String(r.args).trim() !== '') ? String(r.args) : ENV_ARGS());
  return String(brut).split(/\s+/).filter(Boolean);
}
function timeoutActuel() { return reglagesAgent().timeout || ENV_TIMEOUT() || DEFAUT_TIMEOUT_MS; }

/* LA DÉTECTION NE LANCE RIEN. Elle faisait `spawnSync(bin, ['--version'])` avec cinq secondes de
   délai, et mettait le résultat en cache une minute. Sous charge — un agent qui tourne à côté —,
   ce `--version` dépassait le délai ou échouait en `EAGAIN`, et pendant une minute l'écran disait
   « introuvable » pour un binaire bien présent… et `isDryRun()` faisait passer une vraie review
   en rapport SIMULÉ, sans un mot. Un binaire est disponible s'il se RÉSOUT : un chemin qui existe
   et s'exécute, ou un nom trouvé sur le PATH du serveur — la même résolution que `spawn` fera au
   lancement, sans processus, sans délai, sans cache à périmer. `redetecter()` est gardé pour les
   appelants (bouton « Réessayer », enregistrement des réglages) : il n'a plus rien à effacer. */
const EXTENSIONS_EXECUTABLES = process.platform === 'win32'
  ? ['', ...String(process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)]
  : [''];
function executable(p) {
  try { fs.accessSync(p, fs.constants.X_OK); return fs.statSync(p).isFile(); } catch { return false; }
}
function binaryAvailable(bin = binActuel()) {
  const nom = String(bin || '').trim();
  if (!nom) return false;
  if (/[\\/]/.test(nom)) return EXTENSIONS_EXECUTABLES.some((e) => executable(nom + e));
  const dossiers = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  return dossiers.some((d) => EXTENSIONS_EXECUTABLES.some((e) => executable(path.join(d, nom + e))));
}
function redetecter() { return binaryAvailable(); }

/* Le dry-run VOULU (`COPILOT_DRY_RUN=1` : démo, tests) et le dry-run SUBI (binaire introuvable)
   ne se lisent plus pareil : l'écran dit le second, avec le chemin cherché. */
const dryRunForce = () => process.env.COPILOT_DRY_RUN === '1';
function isDryRun() {
  return dryRunForce() || !binaryAvailable();
}

function emitLines(buf, onLog) {
  const parts = buf.replace(/\r/g, '\n').split('\n');
  const remainder = parts.pop();
  for (const p of parts) onLog(p);
  return remainder;
}

// Lance `copilot -p "<prompt>"` dans cwd, renvoie stdout (le rapport).
// onLog reçoit la commande puis la sortie en temps réel (ligne à ligne).
/* `meta.saveur` (ou `meta.kind`) choisit les permissions (`agentpolicy`) : une review n'emporte
   pas le `--dangerously-skip-permissions` de `COPILOT_ARGS`. Requis ici, pas en tête : agentpolicy
   ne dépend de rien, mais on garde ce module chargeable tel quel par les scripts. */
async function runReal(prompt, cwd, onLog = () => {}, meta = {}) {
  const agentpolicy = require('./policy');
  const COPILOT_BIN = binActuel();
  const EXTRA_ARGS = argsActuels();
  const TIMEOUT_MS = timeoutActuel();
  const backend = agentpolicy.backendDe(COPILOT_BIN);
  // Sous politique (P2) : version, empreinte et identité relues AVANT le contrôle synchrone de l'argv.
  await require('./conformite').preparer(COPILOT_BIN, backend, agentpolicy.envAgent(backend));
  const pol = agentpolicy.argvPermissions({
    backend, bin: COPILOT_BIN, extra: EXTRA_ARGS, kind: meta.saveur || meta.kind, addDirs: meta.addDirs, cwd,
  });
  const be = require('./backends').pour(backend);
  if (pol.note) {
    const NOTES = {
      'backend-non-restreint': 'agents.log.backend-not-restricted', 'yolo-sans-restriction': 'agents.log.yolo-unrestricted',
      'copilot-ecriture-non-restreinte': 'agents.log.copilot-write-not-restricted',
    };
    onLog(t(NOTES[pol.note] || 'agents.log.copilot-not-restricted', pol.noteVars || {}));
  }
  onLog(t(`agents.log.level.${agentpolicy.niveauDe(COPILOT_BIN)}`, { backend: be.label }));
  if (pol.conformite) onLog(t('agents.log.conformite', pol.conformite));
  agentpolicy.exigerBudget();                // le plafond du jour, avant de dépenser
  const flags = [...pol.extra, ...pol.args];
  flags.push(...agentpolicy.argsMaxTurns(backend, flags));
  // R1 : sous politique, l'argv réellement transmis porte les restrictions attendues — ou rien ne part.
  const effectif = agentpolicy.controlerArgvFinal({ backend, bin: COPILOT_BIN, lecture: pol.lecture, argv: flags });
  if (effectif) onLog(t('agents.log.copilot-effectif', { refuses: effectif.refuses.join(', '), autorises: effectif.autorises }));
  prompt = require('../core/nonfiable').avecPreambule(prompt);   // ce qui est balisé comme donnée est dit tel
  return new Promise((resolve, reject) => {
    // flags additionnels placés AVANT le prompt ; la forme du prompt (`-p`, `exec`) est celle du backend
    const args = [...flags, ...be.promptArgs(prompt)];
    // commande COMPLÈTE (non tronquée) : prompt encodé en une ligne lisible
    const parts = [COPILOT_BIN, ...flags, ...be.promptArgs(JSON.stringify(prompt))];
    if (proc.isCancelled()) return reject(new Error(t('err.job.stopped')));
    onLog(`$ ${parts.join(' ')}  (cwd=${cwd})`);
    /* stdin fermée : sinon le CLI attend des données sur un tube que personne n'alimente,
       avertit au bout de trois secondes et l'avertissement masque la vraie erreur. */
    const env = agentpolicy.envAgent(backend);
    const child = spawn(COPILOT_BIN, args, proc.options({ cwd, env, stdio: ['ignore', 'pipe', 'pipe'] }));
    proc.setActive(child);
    let stdout = '';
    let stderr = '';
    let obuf = '';
    let ebuf = '';
    const timer = setTimeout(() => {
      // Le GROUPE : l'agent a pu lancer un serveur ou des tests, qui lui survivraient (proc.js).
      proc.tuerGroupe(child, 'SIGKILL');
      reject(new Error(t('err.cmd.timeout', { cmd: COPILOT_BIN, ms: TIMEOUT_MS })));
    }, TIMEOUT_MS);
    // Un accent à cheval sur deux morceaux se perdait : c'est le flux qui décode.
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { stdout += d; obuf = emitLines(obuf + d, onLog); });
    child.stderr.on('data', (d) => { stderr += d; ebuf = emitLines(ebuf + d, onLog); });
    child.on('error', (e) => { clearTimeout(timer); proc.clearActive(child); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      proc.clearActive(child);
      if (obuf) onLog(obuf);
      if (ebuf) onLog(ebuf);
      if (proc.isCancelled()) return reject(new Error(t('err.job.stopped')));
      if (code === 0) resolve(stdout.trim());
      else reject(new Error(t('err.cmd.failed', { cmd: COPILOT_BIN, code, sortie: stderr || stdout })));
    });
  });
}

// Rapport mock déterministe à partir du diff, pour développer/tester sans copilot.
function mockReport(prompt, cwd, meta = {}) {
  let diffPath = meta.diff_file || meta.diffFile;
  // le diff_file est relatif au cwd (le clone) : on le résout pour le mock
  if (diffPath && !path.isAbsolute(diffPath) && cwd) diffPath = path.join(cwd, diffPath);
  const diff = diffPath && fs.existsSync(diffPath)
    ? fs.readFileSync(diffPath, 'utf8')
    : '';
  const files = [...diff.matchAll(/^\+\+\+ b\/(.+)$/gm)].map((m) => m[1]);
  const added = (diff.match(/^\+(?!\+\+)/gm) || []).length;
  const removed = (diff.match(/^-(?!--)/gm) || []).length;
  const kind = meta.kind || 'review';
  /* LE MOCK JOUE L'AGENT BIEN LUNÉ (plan_secure.md, lot D, point 1) : il lit dans le PROMPT le
     nonce que `findingsInstruction` a demandé, et l'utilise dans son propre bloc — sans ça,
     `resolution.splitFindings` ne reconnaîtrait jamais un bloc à nonce fixe en dry-run. */
  const nonceFindings = (String(prompt || '').match(/<<<FINDINGS (\S+)/) || [])[1] || 'dry-run';

  /* PROPOSITION DE MERGE (dry-run) : un bloc `<<<FiHj … FiHj>>>` et son `<<<RiHj … RiHj>>>`
     par conflit RÉEL de chaque fichier de `meta.fichiers` (même protocole que
     `<<<QUESTIONS … QUESTIONS>>>` : pas de `>>>` sur la balise ouvrante), pour que la file
     complète (job → parsing → écran) s'exerce sans backend — le choix retenu (« garder la
     source ») est arbitraire, seul compte que le format soit celui attendu, sur PLUSIEURS
     fichiers à la fois comme le fait le vrai appel groupé. */
  /* CONTRÔLE DES CONSTATS (dry-run) : un verdict par constat numéroté du prompt, dans le bloc à
     nonce demandé — tous confirmés : la révision (le mock de review) les reprend tous, et la suite
     garde ses comptes. Les réfutations s'éprouvent sur `controlerEtReviser` directement. */
  if (kind === 'check') {
    const nonce = (String(prompt || '').match(/<<<VERDICTS (\S+)/) || [])[1] || 'dry-run';
    const n = (String(prompt || '').match(/^\d+\. \[/gm) || []).length;
    const lignes = Array.from({ length: n }, (_, i) => `${i + 1} | confirmed | dry-run`);
    // Un ancien constat relu : « ne sait pas », le suivi reste celui de git.
    const vieux = (String(prompt || '').match(/^A\d+\. \[/gm) || []).map((_, i) => `A${i + 1} | unsure | dry-run`);
    return [`<<<VERDICTS ${nonce}`, ...lignes, ...vieux, `VERDICTS ${nonce}>>>`].join('\n');
  }
  /* HABITUDES (dry-run) : les constats numérotés du prompt, groupés par dossier — assez pour exercer la file, la lecture
     du bloc et l'écran. Le seuil de merge requests est appliqué à la lecture. */
  if (kind === 'habits') {
    const nonce = (String(prompt || '').match(/<<<HABITUDES (\S+)/) || [])[1] || 'dry-run';
    const parDossier = new Map();
    for (const m of String(prompt || '').matchAll(/^(\d+) \| MR \d+ \| .+? \| (\S+) \| /gm)) {
      const d = m[2].split('/')[0];
      parDossier.set(d, [...(parDossier.get(d) || []), m[1]]);
    }
    return [`<<<HABITUDES ${nonce}`, ...[...parDossier].map(([dossier, n]) => `${n.join(',')} | ${t('agents.dryrun.habits.titre', { dossier })} | ${t('agents.dryrun.habits.regle', { dossier })}`), `HABITUDES ${nonce}>>>`].join('\n');
  }
  /* ESSAI D'UNE RÈGLE (dry-run) : un constat sur le premier fichier du diff. */
  if (kind === 'rule-trial') {
    const nonce = (String(prompt || '').match(/<<<ESSAI (\S+)/) || [])[1] || 'dry-run';
    const fichier = (String(meta.extraInput || '').match(/^\+\+\+ b\/(.+)$/m) || [])[1];
    return [`<<<ESSAI ${nonce}`, ...(fichier ? [`minor | ${fichier} | 1 | ${t('agents.dryrun.rule-trial')}`] : []), `ESSAI ${nonce}>>>`].join('\n');
  }
  /* ÉPREUVE DU VÉRIFICATEUR (dry-run) : une cassure bien formée par ligne candidate citée dans le prompt
     (`fichier:ligne`), dans le bloc à nonce demandé — `>=` → `>` si la ligne en porte un, sinon `true` → `false`,
     sinon la ligne commentée n'est pas une cassure : on inverse le premier `===`. Le contrôle mécanique décide ensuite. */
  if (kind === 'probe') {
    const nonce = (String(prompt || '').match(/<<<PROBE (\S+)/) || [])[1] || 'dry-run';
    const lignes = [];
    for (const m of String(prompt || '').matchAll(/^- CAND (.+?):(\d+) :: (.*)$/gm)) {
      const avant = m[3];
      const apres = avant.includes('>=') ? avant.replace('>=', '>') : avant.includes('true') ? avant.replace('true', 'false')
        : avant.includes('===') ? avant.replace('===', '!==') : avant.includes('&&') ? avant.replace('&&', '||') : null;
      if (apres) lignes.push(JSON.stringify({ file: m[1], line: Number(m[2]), before: avant, after: apres, rule: 'dry-run' }));
    }
    return [`<<<PROBE ${nonce}`, ...lignes.slice(0, 10), `PROBE ${nonce}>>>`].join('\n');
  }
  /* RELEVÉ DES CRITÈRES (dry-run) : deux critères bien formés dans le bloc à nonce demandé — un à prouver par un test,
     un par lecture. Une révision (le prompt cite la version précédente) garde leurs identifiants. */
  if (kind === 'criteria') {
    const nonce = (String(prompt || '').match(/<<<CRITERES (\S+)/) || [])[1] || 'dry-run';
    const liste = [
      { id: 'C1', enonce: t('task.crit.dryrun.c1'), origine: t('task.crit.dryrun.origine'), hypothese: false, mode: 'test' },
      { id: 'C2', enonce: t('task.crit.dryrun.c2'), origine: t('task.crit.dryrun.origine'), hypothese: true, mode: 'lecture' },
    ];
    return [t('task.crit.dryrun.intro'), `<<<CRITERES ${nonce}`, JSON.stringify(liste, null, 2), `CRITERES ${nonce}>>>`].join('\n');
  }
  /* LECTURE FINALE (dry-run) : rien n'a été lu ni exécuté — chaque critère du prompt ressort « non vérifiable », avec
     cette raison. Jamais « tenu » à blanc : un verdict sans lecture ne vaut rien. */
  if (kind === 'criteria-check') {
    const nonce = (String(prompt || '').match(/<<<JUGEMENT (\S+)/) || [])[1] || 'dry-run';
    const ids = [...String(prompt || '').matchAll(/^- (C\d+) \[/gm)].map((m) => m[1]);
    return [`<<<JUGEMENT ${nonce}`, ...[...new Set(ids)].map((id) => `${id} | unverifiable | - | ${t('task.crit.dryrun.raison')}`), `JUGEMENT ${nonce}>>>`].join('\n');
  }
  /* PASSE SÉCURITÉ (dry-run) : un constat sur le premier fichier de `git diff <base>...HEAD`, la base que
     le prompt impose — la file complète (prompt → bloc → constats préfixés → section) s'exerce sans agent. */
  if (kind === 'security') {
    const nonce = (String(prompt || '').match(/<<<FINDINGS (\S+)/) || [])[1] || 'dry-run';
    const base = (String(prompt || '').match(/git diff ([0-9a-f]{7,40})\.\.\.HEAD/) || [])[1];
    let fichier = '';
    if (base && cwd) {
      const r = require('node:child_process').spawnSync('git', ['diff', '--name-only', `${base}...HEAD`], { cwd, encoding: 'utf8' });
      fichier = String(r.stdout || '').split('\n').map((x) => x.trim()).find((x) => x && !x.startsWith('ai-dev-tools-internal/')) || '';
    }
    return ['## Injection (dry-run)', '', t('agents.dryrun.injection'), '', `<<<FINDINGS ${nonce}`,
      ...(fichier ? [`major | ${fichier} | 1 | ${t('agents.dryrun.injection-titre')}`] : []), `FINDINGS ${nonce}>>>`].join('\n');
  }
  if (kind === 'merge-ai') {
    const { decouper } = require('../git/conflits');
    const nonce = (String(prompt || '').match(/<<<F\d+H\d+ (\S+)/) || [])[1] || 'dry-run';
    return (meta.fichiers || []).map((f, i) => {
      const conflits = decouper(f.raw || '').filter((m) => m.type === 'conflit');
      return conflits.map((m, j) => {
        const texte = (m.theirs.length ? m.theirs : m.ours).join('\n');
        return `<<<F${i + 1}H${j + 1} ${nonce}\n${texte}\nF${i + 1}H${j + 1} ${nonce}>>>\n`
          + `<<<R${i + 1}H${j + 1} ${nonce}\nraison (dry-run) du conflit ${i + 1}.${j + 1}\nR${i + 1}H${j + 1} ${nonce}>>>`;
      }).join('\n');
    }).join('\n');
  }

  /* L'AVIS DE L'IA dans le fil d'une session d'équipe (dry-run) : un avis court, qui dit ce qu'il a lu — la file
     complète (job → message du fil → écran) s'exerce sans agent, et la démo montre autre chose qu'un rapport de revue. */
  if (kind === 'avis') {
    /* La question précise se reconnaît à l'étiquette de son bloc — celle que `fil-ia` pose, dans la langue du moment. */
    const etiquette = t('task.fil.prompt.nf.question', { demandeur: '\u0000' }).split('\u0000').pop();
    const precise = String(prompt || '').includes(`${etiquette}>>>`);
    return [t('agents.dryrun.avis.titre'), '',
      t(precise ? 'agents.dryrun.avis.precise' : 'agents.dryrun.avis.general'),
      '', `- ${t('agents.dryrun.avis.risque')}`, `- ${t('agents.dryrun.avis.trancher')}`].join('\n');
  }

  if (kind === 'explain') {
    return [
      t('agents.dryrun.explain.titre'),
      '',
      `> ${t('agents.dryrun.genere')} ${t('agents.dryrun.branche', { source: meta.source || '?', target: meta.target || '?' })}`,
      '',
      t('agents.dryrun.explain.quoi'),
      t('agents.dryrun.explain.resume', { n: files.length, added, removed }),
      '',
      t('agents.dryrun.explain.fichiers'),
      ...(files.length ? files.map((f) => `- \`${f}\``) : [`- ${t('agents.dryrun.aucun-changement')}`]),
      '',
      t('agents.dryrun.explain.progresser'),
      t('agents.dryrun.explain.suite', { skill: meta.skill ? t('agents.dryrun.via-skill', { skill: meta.skill }) : '' }),
    ].join('\n');
  }

  return [
    t('agents.dryrun.review.titre'),
    '',
    `> ${t('agents.dryrun.genere')}${meta.skill ? t('agents.dryrun.skill-vise', { skill: meta.skill }) : ''}`,
    `> ${t('agents.dryrun.branche', { source: meta.source || '?', target: meta.target || '?' })}`,
    '',
    t('agents.dryrun.review.resume'),
    t('agents.dryrun.review.fichiers-modifies', { n: files.length }),
    t('agents.dryrun.review.lignes', { added, removed }),
    '',
    t('agents.dryrun.review.fichiers'),
    ...(files.length ? files.map((f) => `- \`${f}\``) : [`- ${t('agents.dryrun.aucun-changement-diff')}`]),
    '',
    t('agents.dryrun.review.constats'),
    t('agents.dryrun.review.aucune-analyse', { skill: meta.skill ? t('agents.dryrun.via-skill', { skill: meta.skill }) : '' }),
    '',
    t('agents.dryrun.review.note'),
    `${files.length ? Math.max(2, 9 - files.length) : 8}/10 (dry-run).`,
    '',
    // Bloc de constats déterministe (contrat avec resolution.js) : un constat par
    // fichier modifié, à une VRAIE ligne changée (extraite du diff) pour que le
    // garde-fou git du suivi de résolution soit réellement exercé en dry-run.
    // TITRE stable par fichier → un même fichier reste « persistant » d'une passe à
    // l'autre ; un fichier qui sort du diff devient « résolu ».
    `<<<FINDINGS ${nonceFindings}`,
    ...mockFindingLines(diff).map((x, i) => `${['blocker', 'major', 'minor', 'info'][i % 4]} | ${x.file} | ${x.line} | Point de revue sur ${x.file}`),
    `FINDINGS ${nonceFindings}>>>`,
  ].join('\n');
}

// Pour chaque fichier du diff, la ligne (côté nouveau) de sa 1re ligne ajoutée.
// Le dossier d'échange interne est exclu : un constat n'y pointe jamais.
function mockFindingLines(diff) {
  const out = [];
  let file = null; let newLine = 0; let taken = false;
  for (const l of String(diff).split('\n')) {
    const mf = l.match(/^\+\+\+ b\/(.+)$/);
    if (mf) { file = mf[1]; taken = false; continue; }
    const mh = l.match(/^@@ -\d+(?:,\d+)? \+(\d+)/);
    if (mh) { newLine = parseInt(mh[1], 10); continue; }
    if (!file || file.startsWith('ai-dev-tools-internal/')) continue;
    if (l.startsWith('+') && !l.startsWith('+++')) {
      if (!taken) { out.push({ file, line: newLine }); taken = true; }
      newLine += 1;
    } else if (!l.startsWith('-')) { newLine += 1; }
  }
  return out;
}

async function runPrompt(prompt, cwd, meta = {}, onLog = () => {}) {
  let output;
  if (isDryRun()) {
    const parts = [binActuel(), ...argsActuels(), '-p', JSON.stringify(prompt)];
    onLog(`$ ${parts.join(' ')}  (DRY-RUN — copilot indisponible)`);
    onLog(t('log.copilot.mock'));
    // petit délai simulé pour rendre la progression visible
    await new Promise((r) => setTimeout(r, 150));
    output = mockReport(prompt, cwd, meta);
    onLog(t('log.copilot.mock-done', { n: output.length }));
  } else {
    const debut = Date.now();
    const fin = (issue) => require('../core/events').emit('agent.fin', {
      backend: require('./policy').backendDe(binActuel()), saveur: meta.saveur || meta.kind || null, duree_ms: Date.now() - debut, issue,
      prompt: { sha256: require('crypto').createHash('sha256').update(String(prompt)).digest('hex'), taille: String(prompt).length },
    }).catch(() => {});
    try { output = await runReal(prompt, cwd, onLog, meta); fin('ok'); } catch (e) { fin('echec'); throw e; }
  }
  /* `meta.owner` : à QUI imputer cet appel. Sans lui, une review coûtait « la moyenne » et
     on ne pouvait pas dire laquelle avait été chère — alors que les sessions, elles, portent
     leur coût depuis 1.4.0. Facultatif : les appels sans propriétaire restent comptés. */
  recordUsage(meta.kind, prompt, output, meta.extraInput, meta.owner);
  return output;
}

/** Ce qui, dans la configuration ACTUELLE de l'agent par défaut, ferait refuser chaque lancement sous
    politique (P1) : `{ motif, detail }`, ou `null`. Pour le bandeau et le journal de démarrage — dire l'écart
    avant que le premier lancement ne bute dessus. Ici et non dans `policy.js`, qui ne lit pas ce module. */
function blocageAgent() {
  const agentpolicy = require('./policy');
  try {
    return agentpolicy.ecartConformite({ backend: agentpolicy.backendDe(binActuel()), argsUtilisateur: argsActuels() })
      || agentpolicy.ecartListes(argsActuels());
  } catch { return null; }
}

module.exports = {
  runPrompt, recordUsage, addOutputToLastUsage, isDryRun, dryRunForce, binaryAvailable, redetecter, countTokens,
  binActuel, argsActuels, timeoutActuel, DEFAUT_TIMEOUT_MS, blocageAgent,
};
/* `COPILOT_BIN` et `EXTRA_ARGS` restent lisibles sous leur ancien nom — mais RELUS à chaque
   accès : un `copilot.COPILOT_BIN` écrit avant que l'agent se règle à l'écran voit la valeur du
   moment, pas celle du chargement. Ne pas les destructurer au `require`. */
Object.defineProperty(module.exports, 'COPILOT_BIN', { enumerable: true, get: binActuel });
Object.defineProperty(module.exports, 'EXTRA_ARGS', { enumerable: true, get: argsActuels });
