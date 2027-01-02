'use strict';
const db = require('../db');
const { DEFAULT_CLONE_DIR } = require('../core/paths');
const { promptsFor } = require('../core/prompts');
const registre = require('./store-registry');
const { t } = require('../core/i18n');
const { adresseAdmise, origineDe } = require('../core/garde');
const approbation = require('./approbation');
const coffre = require('./coffre');
const politique = require('../core/politique');

/* DEUX TABLES, UN SEUL OBJET. Les réglages vivent désormais dans `config` (ce que l'ÉQUIPE a
   décidé : gabarits de prompt, seuils, politiques, URL de la forge) et dans `local_config` (ce
   qui appartient à CE POSTE : les six jetons, le chemin des clones, la langue). Le tri est
   déclaré une fois pour toutes dans `src/store-registry.js`, colonne par colonne, et
   `npm run check` refuse un champ sans destination.

   Le reste de l'application ne voit rien de ce découpage : `getConfig()` rend le même objet
   qu'avant, `updateConfig()` accepte le même patch. Seule change la table où chaque valeur
   atterrit — et c'est tout l'intérêt, puisque c'est ce qui décidera un jour de ce qui part
   dans le dépôt d'équipe. */
const CHAMPS_POSTE = registre.localesDe('config').filter((c) => c !== 'id');

/* LA CONFIGURATION SANS LA POLITIQUE : ce que la base et le coffre contiennent. C'est le point de
   départ de toute écriture et ce que l'approbation compare — calculés sur les valeurs imposées,
   l'un écrirait la politique en base, l'autre approuverait ce que personne n'a choisi. */
function configBrute() {
  const row = { ...db.prepare('SELECT * FROM config WHERE id = 1').get() };
  const local = db.prepare('SELECT * FROM local_config WHERE id = 1').get() || {};
  for (const champ of CHAMPS_POSTE) row[champ] = local[champ];
  // Coffre actif : les jetons viennent de lui (vides tant qu'il est verrouillé), pas de `local_config`.
  const jetons = coffre.jetonsCoeur();
  if (jetons) Object.assign(row, jetons);
  if (!row.clone_path) row.clone_path = DEFAULT_CLONE_DIR;
  return row;
}

/* CE QUE L'APPLICATION VOIT : la configuration recouverte par les valeurs que la politique de
   l'organisation impose (`src/core/politique.js`). Sans politique, c'est `configBrute()`. La base
   n'est jamais réécrite : le retrait de la politique rend exactement l'état d'avant. */
const getConfig = () => politique.superposer(configBrute());

/** Les écarts entre la base et la politique en vigueur (écran, journal). */
/* P5 : les incohérences de la politique de partage elle-même s'ajoutent aux écarts de la configuration. */
const ecartsPolitique = () => [...politique.ecarts(configBrute()), ...ecartsPartage(), ...require('../core/tlsnonsur').ecarts()];
function ecartsPartage() {
  if (!politique.appliquee()) return [];
  const out = [];
  // eslint-disable-next-line global-require
  const a = require('./categories').actives();
  if (a) {
    for (const n of a.inconnues) out.push({ champ: 'partage.categories', base: n, regle: 'categorie-inconnue' });
    for (const f of a.fermees) out.push({ champ: 'partage.categories', base: f.cle, regle: `categorie-fermee:${f.faute}` });
  }
  // eslint-disable-next-line global-require
  for (const c of require('./categories').nonPurgeables()) out.push({ champ: 'retention.categories', base: c, regle: 'retention-non-purgeable' });
  const impose = politique.parametre('partage', 'depot_impose');
  const hotes = politique.parametre('forges', 'hotes_autorises');
  if (impose && hotes && !hotes.map((h) => h.toLowerCase()).includes(politique.hoteDe(impose))) {
    out.push({ champ: 'partage.depot_impose', base: impose, regle: 'hote-non-autorise' });
  }
  return out;
}

/** Le champ est-il d'équipe (`config`) ou de ce poste (`local_config`) ? Sert aux badges. */
const destinationDe = (champ) => (CHAMPS_POSTE.includes(champ) ? 'poste' : 'equipe');

const ALLOWED = [
  'gitlab_url', 'access_token', 'clone_path', 'jira_url',
  'github_url', 'github_token',
  'prompt_review', 'prompt_explain', 'prompt_fix', 'language', 'ai_extra_instructions',
  'jira_email', 'jira_token', 'review_explain', 'review_check_findings', 'review_severity_notes', 'review_session_context', 'review_security', 'review_signature', 'review_signature_text', 'converge_threshold', 'converge_max_passes',
  'brief_on_open', 'auto_post_review', 'auto_post_blocking_only', 'auto_post_review_link',
  'review_link_template', 'jira_notify_template', 'jira_notify_merge', 'jira_merge_template',
  'auto_review_new', 'review_auto_max', 'auto_rereview_stale',
  'auto_runner',
  'verif_auto_max', 'verif_auto_authors', 'test_repo', 'todo_close_on_merge', 'jira_test_key', 'agent_auto_max',
  'agent_max_turns', 'agent_daily_budget_usd', 'workspace_prompt_budget',
  'agent_write_mode', 'agent_write_allow', 'agent_sandbox_network_domains', 'agent_read_unrestricted',
  'agent_bin', 'agent_args', 'agent_timeout_ms', 'agent_backend', 'agent_mode', 'agent_env', 'agent_name', 'clone_blobless',
  'mr_retention_days',
  'task_default_auto_push', 'task_default_ask_questions',
  'task_default_notify_jira', 'task_default_converge', 'task_default_plan_first',
  'probe_enabled', 'probe_max', 'probe_in_place_enabled',
  'verify_jira_comment',
  'confluence_url', 'confluence_token', 'spec_marker', 'spec_team_instructions',
  'data_repo_url', 'data_repo_branch', 'data_sync_seconds', 'usage_share',
  'periode_banner_days', 'periode_hide_bots', 'periode_watch_protected',
  'jira_stats_bug_types', 'jira_stats_us_types', 'jira_tech_marker',
  'mr_files_enabled', 'mr_files_max', 'mr_files_cross_targets',
  'tests_touched_enabled', 'tests_touched_min_code', 'test_patterns', 'neutral_patterns',
  'deps_enabled', 'manifest_patterns',
  'mr_commits_enabled',
  'fix_links_enabled', 'fix_window_days', 'fix_min_lines', 'fix_links_max',
  'registry_enabled', 'registry_recent_days', 'registry_max', 'private_patterns', 'registry_urls',
  'team_quiet_days',
  'sem_enabled', 'sem_bin',
  'pipelines_enabled',
];

/* `NOM=valeur`, une par ligne, lignes vides et `#` ignorés — la règle des variables d'un agent,
   la même pour le défaut (`agent_env`) et pour un autre binaire (`agent_cli.env`). Un nom se
   valide MAINTENANT (une ligne sans `=` finirait en variable vide au premier lancement), et ce
   que Mergerie porte lui-même (`MERGERIE_*`) est refusé : l'agent ne reçoit jamais le jeton. */
function normaliserEnvAgent(texte) {
  return String(texte || '').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((l) => {
    const i = l.indexOf('=');
    const nom = i > 0 ? l.slice(0, i).trim() : '';
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(nom)) throw new Error(t('err.agent-env-line', { line: l }));
    if (/^MERGERIE_/i.test(nom)) throw new Error(t('err.agent-env-reserved', { name: nom }));
    return `${nom}=${l.slice(i + 1).trim()}`;
  }).join('\n');
}
/* Un délai d'appel : un entier en millisecondes borné [10 s, 24 h], 0 = le défaut du code. */
function normaliserDelaiAgent(v) {
  const ms = parseInt(v, 10);
  return (!Number.isFinite(ms) || ms <= 0) ? 0 : Math.min(24 * 3600000, Math.max(10000, ms));
}
const BACKENDS_AGENT = ['auto', 'claude', 'copilot', 'codex', 'gemini', 'generic'];

function updateConfig(patchRecu) {
  const current = configBrute();
  /* LA POLITIQUE À L'ÉCRITURE : une valeur contraire est refusée en entier (et dite), la valeur
     imposée renvoyée telle quelle est retirée — elle ne finit jamais en base. */
  const { patch, refus } = politique.contraindre(patchRecu || {}, current);
  if (refus.length) {
    politique.signalerRefus('config', { champs: refus.map((r) => r.champ) });
    throw Object.assign(new Error(t('err.politique.config', { fields: refus.map((r) => r.champ).join(', ') })), { status: 403, code: 'POLITIQUE', refus });
  }
  const next = { ...current };
  for (const key of ALLOWED) {
    if (key in patch && patch[key] != null) next[key] = String(patch[key]);
  }
  // normalise les URLs (pas de slash final) et le chemin de clonage (pas d'espaces)
  if (next.gitlab_url) next.gitlab_url = next.gitlab_url.trim().replace(/\/+$/, '');
  if (next.github_url) next.github_url = next.github_url.trim().replace(/\/+$/, '');
  if (next.jira_url) next.jira_url = next.jira_url.trim().replace(/\/+$/, '');
  if (next.confluence_url) next.confluence_url = next.confluence_url.trim().replace(/\/+$/, '');
  if (next.clone_path) next.clone_path = next.clone_path.trim();
  /* UNE ADRESSE QUI CHANGE INVALIDE LE JETON STOCKÉ (plan_secure.md, lot B, S1). */
  const invaliderSiOrigineChangee = (champUrl, champJeton, defaut = '') => {
    if (champJeton in patch) return;
    if (origineDe(next[champUrl], defaut) !== origineDe(current[champUrl], defaut)) next[champJeton] = '';
  };
  invaliderSiOrigineChangee('gitlab_url', 'access_token');
  invaliderSiOrigineChangee('github_url', 'github_token', 'https://github.com');
  invaliderSiOrigineChangee('jira_url', 'jira_token');
  invaliderSiOrigineChangee('confluence_url', 'confluence_token');
  // Rafraîchissement auto : 0 = désactivé ; sinon minimum 1 minute (protège des rate limits API).
  if ('auto_refresh_minutes' in patch) {
    let m = parseInt(patch.auto_refresh_minutes, 10);
    next.auto_refresh_minutes = (!Number.isFinite(m) || m <= 0) ? 0 : Math.max(1, m);
  }
  // Surveillance Jira : même règle — 0 = désactivée, sinon minimum 1 minute.
  if ('jira_watch_minutes' in patch) {
    const w = parseInt(patch.jira_watch_minutes, 10);
    next.jira_watch_minutes = (!Number.isFinite(w) || w <= 0) ? 0 : Math.max(1, w);
  }
  /* Rétention de l'historique : 0 = illimité, sinon au moins 7 jours. Le plancher évite
     qu'une saisie à « 1 » n'efface le journal du job qu'on est en train de lire. */
  if ('retention_days' in patch) {
    const d = parseInt(patch.retention_days, 10);
    next.retention_days = (!Number.isFinite(d) || d <= 0) ? 0 : Math.max(7, d);
  }
  /* Rétention des merge requests fermées : 0 = jamais, sinon au moins 30 jours — une MR mergée
     hier a encore un rapport qu'on relit pour comprendre ce qui est parti en production. */
  if ('mr_retention_days' in patch) {
    const d = parseInt(patch.mr_retention_days, 10);
    next.mr_retention_days = (!Number.isFinite(d) || d <= 0) ? 0 : Math.max(30, d);
  }
  /* L'épreuve du vérificateur : décochée par défaut (`'0'`/`'1'`), et dans le dossier de travail aussi ; de 1 à 10
     cassures par épreuve, 4 par défaut. */
  next.probe_enabled = String(next.probe_enabled) === '1' ? '1' : '0';
  next.probe_in_place_enabled = String(next.probe_in_place_enabled) === '1' ? '1' : '0';
  {
    const pm = parseInt(next.probe_max, 10);
    next.probe_max = Number.isFinite(pm) ? Math.min(10, Math.max(1, pm)) : 4;
  }
  // Clone sans blobs : booléen de CE poste, '0'/'1'.
  next.clone_blobless = String(next.clone_blobless) === '1' ? '1' : '0';
  /* MR dormante : au bout de combien de jours une MR reviewée et toujours ouverte remonte
     dans le brief. Au moins 1 jour — à 0, toute MR reviewée ce matin serait « dormante »,
     et une section qui contient tout ne signale plus rien. */
  if ('stale_mr_days' in patch) {
    const s = parseInt(patch.stale_mr_days, 10);
    next.stale_mr_days = (!Number.isFinite(s) || s <= 0) ? 5 : Math.min(90, s);
  }
  /* Les croisements de MR : relever les fichiers des MR ouvertes (coché d'office), au plus N listes
     par découverte (0 = sans limite), croiser aussi entre branches cibles différentes (décoché). */
  next.mr_files_enabled = String(next.mr_files_enabled) === '0' ? '0' : '1';
  next.mr_files_cross_targets = String(next.mr_files_cross_targets) === '1' ? '1' : '0';
  if ('mr_files_max' in patch) {
    const fm = parseInt(patch.mr_files_max, 10);
    next.mr_files_max = Number.isFinite(fm) && fm >= 0 ? Math.min(500, fm) : 20;
  }
  /* Les tests touchés : l'interrupteur (coché d'office), le seuil du badge accentué (0 = toujours),
     et les deux listes de motifs — un glob par ligne, validé ICI avec sa ligne, jamais à l'affichage. */
  next.tests_touched_enabled = String(next.tests_touched_enabled) === '0' ? '0' : '1';
  if ('tests_touched_min_code' in patch) {
    const tm = parseInt(patch.tests_touched_min_code, 10);
    next.tests_touched_min_code = Number.isFinite(tm) && tm >= 0 ? Math.min(1000, tm) : 3;
  }
  next.deps_enabled = String(next.deps_enabled) === '0' ? '0' : '1';
  next.mr_commits_enabled = String(next.mr_commits_enabled) === '0' ? '0' : '1';
  /* Les retouches après merge : l'interrupteur (coché d'office), la fenêtre en jours (30, de 1 à 365),
     le minimum de lignes réécrites (3, 0 = toute ligne), le plafond de MR analysées par tour (10, 0 = sans limite). */
  next.fix_links_enabled = String(next.fix_links_enabled) === '0' ? '0' : '1';
  if ('fix_window_days' in patch) {
    const fw = parseInt(patch.fix_window_days, 10);
    next.fix_window_days = Number.isFinite(fw) && fw >= 1 ? Math.min(365, fw) : 30;
  }
  if ('fix_min_lines' in patch) {
    const fl = parseInt(patch.fix_min_lines, 10);
    next.fix_min_lines = Number.isFinite(fl) && fl >= 0 ? Math.min(100000, fl) : 3;
  }
  if ('fix_links_max' in patch) {
    const fx = parseInt(patch.fix_links_max, 10);
    next.fix_links_max = Number.isFinite(fx) && fx >= 0 ? Math.min(1000, fx) : 10;
  }
  for (const champ of ['test_patterns', 'neutral_patterns', 'manifest_patterns', 'private_patterns']) {
    if (champ in patch) next[champ] = require('../core/glob').normaliserMotifs(patch[champ]);
  }
  /* Le contrôle au registre : DÉCOCHÉ d'office (le premier appel réseau hors forge se choisit), le seuil
     « récent » et le plafond par tour s'écrivent (0 = sans limite), les URL de registre sont validées
     ligne à ligne — de ce poste. */
  next.registry_enabled = String(next.registry_enabled) === '1' ? '1' : '0';
  if ('registry_recent_days' in patch) {
    const rd = parseInt(patch.registry_recent_days, 10);
    next.registry_recent_days = Number.isFinite(rd) && rd >= 0 ? Math.min(3650, rd) : 30;
  }
  if ('registry_max' in patch) {
    const rm = parseInt(patch.registry_max, 10);
    next.registry_max = Number.isFinite(rm) && rm >= 0 ? Math.min(1000, rm) : 30;
  }
  // La carte des entités : décochée d'office, le chemin du binaire tel quel (de ce poste).
  next.sem_enabled = String(next.sem_enabled) === '1' ? '1' : '0';
  next.sem_bin = String(next.sem_bin || '').trim();
  // Les pipelines sont là pour tous : plus de choix de poste. Seule la politique les coupe, à la lecture.
  next.pipelines_enabled = '1';
  if ('registry_urls' in patch) next.registry_urls = require('../core/registres').normaliserUrls(patch.registry_urls);
  // La page Équipe : un poste silencieux après N jours ouvrés (2).
  if ('team_quiet_days' in patch) {
    const tq = parseInt(patch.team_quiet_days, 10);
    next.team_quiet_days = Number.isFinite(tq) && tq >= 0 ? Math.min(365, tq) : 2;
  }
  // Brief à la première ouverture de la journée : booléen en texte, comme review_explain.
  next.brief_on_open = next.brief_on_open === '0' ? '0' : '1';
  /* Le rattrapage d'une période : la bannière au-delà de N jours sans geste (0 = jamais, 3 par
     défaut — un week-end n'est pas une absence), les bots masqués d'office, les branches
     protégées surveillées avec la branche par défaut. */
  if ('periode_banner_days' in patch) {
    const pb = parseInt(patch.periode_banner_days, 10);
    next.periode_banner_days = Number.isFinite(pb) && pb >= 0 ? Math.min(365, pb) : 3;
  }
  next.periode_hide_bots = next.periode_hide_bots === '0' ? '0' : '1';
  next.periode_watch_protected = next.periode_watch_protected === '0' ? '0' : '1';
  // Jira → Stats : un champ vidé retombe sur le défaut, l'écran montre toujours ce qui est compté.
  next.jira_stats_bug_types = String(next.jira_stats_bug_types || '').trim() || 'Bug';
  next.jira_stats_us_types = String(next.jira_stats_us_types || '').trim() || 'Story, User Story';
  // Le marqueur du commentaire technique : vidé, il retombe sur « #tech » — jamais « tout commentaire ».
  next.jira_tech_marker = String(next.jira_tech_marker || '').trim() || '#tech';
  /* Coché par défaut : une todo « suivre !201 » n'a plus de raison d'être une fois !201
     mergée, et la cocher soi-même après coup est le geste qu'on oublie. */
  next.todo_close_on_merge = next.todo_close_on_merge === '0' ? '0' : '1';
  // Langue : on refuse silencieusement une valeur inconnue plutôt que de casser l'interface.
  if (!['fr', 'en'].includes(next.language)) next.language = 'fr';
  // Explication : booléen stocké en texte, normalisé à '0'/'1' (défaut '1').
  next.review_explain = next.review_explain === '0' ? '0' : '1';
  next.review_check_findings = next.review_check_findings === '0' ? '0' : '1';
  next.review_severity_notes = String(next.review_severity_notes || '').replace(/\r\n/g, '\n').trim().slice(0, 2000);
  next.review_session_context = next.review_session_context === '0' ? '0' : '1';
  next.review_security = next.review_security === '1' ? '1' : '0';
  next.review_signature = next.review_signature === '1' ? '1' : '0';   // décochée d'office : on ne signe pas chez les autres sans l'avoir voulu   // défaut inverse : un appel de plus
  // Son texte, en Markdown, sur une ligne : vide = celui de l'application. Borné — il part sous chaque commentaire.
  next.review_signature_text = String(next.review_signature_text || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  // Jamais une action rapide de GitLab (« /merge ») : elle s'exécuterait à la publication. `reviewer.js` le refuse aussi.
  if (next.review_signature_text.startsWith('/')) next.review_signature_text = '';
  /* Publication automatique du rapport sur la merge request : même stockage, DÉFAUT INVERSE.
     Le doute profite au silence — un réglage illisible ne doit pas se mettre à écrire chez
     les collègues à la prochaine review. */
  next.auto_post_review = next.auto_post_review === '1' ? '1' : '0';
  /* Et son filtre : ne publier que les rapports qui portent au moins un constat bloquant.
     Décoché par défaut, sinon activer la publication automatique se mettrait à taire la
     plupart des rapports sans qu'on l'ait demandé. Il ne vaut que sous la case ci-dessus. */
  next.auto_post_blocking_only = next.auto_post_blocking_only === '1' ? '1' : '0';
  /* Review automatique à l'arrivée d'une MR : même stockage, même défaut prudent. Une case mal
     lue ne doit pas se mettre à dépenser des appels IA à chaque découverte. */
  next.auto_review_new = next.auto_review_new === '1' ? '1' : '0';
  next.auto_rereview_stale = next.auto_rereview_stale === '1' ? '1' : '0';
  // Convergence : seuil /10 borné [1,10] (défaut 8) ; plafond de passes borné [1,10] (défaut 3).
  {
    const th = parseFloat(String(next.converge_threshold).replace(',', '.'));
    next.converge_threshold = String(Number.isFinite(th) ? Math.min(10, Math.max(1, th)) : 8);
    const mp = parseInt(next.converge_max_passes, 10);
    next.converge_max_passes = String(Number.isFinite(mp) ? Math.min(10, Math.max(1, mp)) : 3);
  }
  /* Plafond des vérifications automatiques : entier borné [0, 50]. 0 signifie « sans limite »
     et doit s'écrire — une case vide se lirait comme « valeur par défaut ». Une saisie
     illisible retombe sur 5 plutôt que de désactiver le garde-fou en silence. */
  /* Plafond des reviews automatiques : même barème que celui des vérifications. 0 signifie
     « sans limite » et doit s'écrire — une case vide se lirait comme « valeur par défaut ». */
  if ('review_auto_max' in patch) {
    const rm = parseInt(patch.review_auto_max, 10);
    next.review_auto_max = Number.isFinite(rm) && rm >= 0 ? Math.min(50, rm) : 5;
  }
  /* QUI PEUT FAIRE EXÉCUTER SON CODE ICI SANS UN CLIC : moi seul (défaut), ou tout le monde —
     un choix explicite, plus un défaut. Toute autre valeur retombe sur le prudent. */
  next.verif_auto_authors = next.verif_auto_authors === 'all' ? 'all' : 'mine';
  /* Le dépôt de tests : `forge/projet` d'un dépôt suivi ICI quand on le choisit ; une valeur venue d'un
     collègue pour un dépôt que ce poste ne suit pas reste telle quelle tant qu'on n'y touche pas. */
  next.test_repo = String(next.test_repo || '').trim();
  if ('test_repo' in patch && next.test_repo && next.test_repo !== current.test_repo) {
    const i = next.test_repo.indexOf('/');
    if (i <= 0 || !db.prepare("SELECT 1 FROM repo WHERE COALESCE(forge, 'gitlab') = ? AND project = ?").get(next.test_repo.slice(0, i), next.test_repo.slice(i + 1))) {
      throw new Error(t('err.config.test-repo-unknown', { repo: next.test_repo }));
    }
  }
  if ('verif_auto_max' in patch) {
    const vm = parseInt(patch.verif_auto_max, 10);
    next.verif_auto_max = Number.isFinite(vm) && vm >= 0 ? Math.min(50, vm) : 5;
  }
  /* Plafond des runs d'agent déclenchés par un HORAIRE, par jour. Même barème que les deux
     précédents, sur une plage plus large : un documentaliste hebdomadaire et cinq agents de
     domaine à rafraîchir tiennent sous dix, mais rien n'oblige à s'y tenir. 0 = illimité. */
  if ('agent_auto_max' in patch) {
    const am = parseInt(patch.agent_auto_max, 10);
    next.agent_auto_max = Number.isFinite(am) && am >= 0 ? Math.min(1000, am) : 10;
  }
  /* BORNES D'UN AGENT. Le nombre de tours d'une session sans borne de profil (0 = aucune), et la
     dépense du jour au-delà de laquelle plus aucun agent ne part (0 = aucune). Une consigne
     détournée qui fait tourner un agent en boucle se heurte à l'une ou à l'autre. */
  if ('agent_max_turns' in patch) {
    const mt = parseInt(patch.agent_max_turns, 10);
    next.agent_max_turns = Number.isFinite(mt) && mt >= 0 ? Math.min(10000, mt) : 200;
  }
  // Le budget COMMUN des décisions de chantier dans un prompt, en caractères (200 au moins, 20 000 au plus).
  if ('workspace_prompt_budget' in patch) {
    const wb = parseInt(patch.workspace_prompt_budget, 10);
    next.workspace_prompt_budget = Number.isFinite(wb) ? Math.max(200, Math.min(20000, wb)) : 2000;
  }
  if ('agent_daily_budget_usd' in patch) {
    const b = parseFloat(String(patch.agent_daily_budget_usd).replace(',', '.'));
    next.agent_daily_budget_usd = Number.isFinite(b) && b >= 0 ? Math.min(100000, Math.round(b * 100) / 100) : 0;
  }
  if (!['sandbox', 'allowlist', 'large'].includes(next.agent_write_mode)) next.agent_write_mode = 'sandbox';
  /* L'AGENT RÉGLÉ À L'ÉCRAN. Le binaire et ses arguments sont pris tels quels (un chemin, une
     ligne d'options) ; le délai est un entier en millisecondes, 0 = le défaut du code. */
  next.agent_bin = String(next.agent_bin || '').trim();
  next.agent_args = String(next.agent_args || '').trim();
  next.agent_name = String(next.agent_name || '').trim().slice(0, 60);
  next.agent_timeout_ms = normaliserDelaiAgent(next.agent_timeout_ms);
  /* LES VARIABLES D'ENVIRONNEMENT DE L'AGENT : `NOM=valeur`, une par ligne, lignes vides et `#` ignorés.
     Un nom se valide MAINTENANT (une ligne sans `=` finirait en variable vide au premier lancement), et
     ce que Mergerie porte lui-même (`MERGERIE_*`) est refusé : l'agent ne reçoit jamais le jeton d'accès. */
  next.agent_env = normaliserEnvAgent(next.agent_env);
  // Le backend explicite : un identifiant du registre, `generic`, ou `auto` (la détection).
  if (!BACKENDS_AGENT.includes(String(next.agent_backend || ''))) next.agent_backend = 'auto';
  /* SÉCURISÉ OU YOLO. Le défaut est sécurisé, et une valeur illisible y retombe : c'est le sens du
     réglage — « restreint, sauf si j'ai dit yolo ». Posé aux DEUX endroits (ici et dans
     la tranche de schéma), jamais dans un seul : un défaut lu à un endroit et écrit à un autre
     finit par diverger. */
  next.agent_mode = next.agent_mode === 'yolo' ? 'yolo' : 'secure';
  next.agent_write_allow = String(next.agent_write_allow || '').trim();
  next.agent_sandbox_network_domains = String(next.agent_sandbox_network_domains || '').trim();
  /* COLONNE INTEGER, PAS TEXT COMME SES VOISINES (revue de add-secure-layer-2) : relue depuis
     `local_config`, sa valeur est le NOMBRE 1 ou 0, jamais la CHAÎNE '1' — un `=== '1'` la
     ratait donc à chaque tour, et remettait ce choix explicite à 0 dès la moindre mise à jour
     partielle de la config qui ne le touchait pas. `String(…)` avant comparaison couvre les
     deux formes. */
  next.agent_read_unrestricted = String(next.agent_read_unrestricted) === '1' ? '1' : '0';
  /* ---------- Données partagées ----------
     L'URL est normalisée comme les autres (pas de slash final). La branche vide retombe sur
     `main` : une branche vide ferait échouer le premier `push` avec un message que personne ne
     relierait au champ laissé blanc. La cadence est bornée [10, 600] s — en dessous, on
     interroge la forge plus souvent qu'on ne travaille ; au-dessus, « partagé » ne veut plus
     rien dire dans une journée. */
  if (next.data_repo_url) next.data_repo_url = next.data_repo_url.trim().replace(/\/+$/, '');
  next.data_repo_branch = String(next.data_repo_branch || '').trim() || 'main';
  // Partage de la dépense : booléen en texte, DÉCOCHÉ par défaut — le doute profite au silence.
  next.usage_share = next.usage_share === '1' ? '1' : '0';
  if ('data_sync_seconds' in patch) {
    const ds = parseInt(patch.data_sync_seconds, 10);
    next.data_sync_seconds = Number.isFinite(ds) ? Math.min(600, Math.max(10, ds)) : 30;
  }
  /* UNE ADRESSE DE DÉPÔT QUE GIT NE DOIT PAS JOINDRE est refusée À L'ENREGISTREMENT : `ext::`
     y lancerait une commande, `http://` y enverrait les identifiants en clair. Refuser ici, où
     l'écran peut le dire, plutôt qu'au premier tour de synchro, qui échouerait en silence. */
  /* Seulement quand elle CHANGE : une adresse enregistrée avant cette règle (un GitLab interne
     en `http://`) ne doit pas bloquer l'enregistrement de TOUS les autres réglages avec un
     message sans rapport avec le champ modifié. La synchro, elle, la refuse et le dit. */
  if (String(next.data_repo_url || '') !== String(current.data_repo_url || '')
    && !adresseAdmise(next.data_repo_url)) throw new Error(t('err.datasync.url-scheme'));
  /* UN GABARIT DE LIEN SANS `{url}` NE PORTE PAS DE LIEN. Le commentaire partirait sur les
     merge requests de toute l'équipe en annonçant un rapport qu'il ne désigne pas — et personne
     ne s'en apercevrait avant d'aller le lire. On refuse ici, où l'écran peut encore le dire,
     plutôt qu'au moment de publier, où il serait trop tard. */
  if (String(next.review_link_template || '').trim() && !String(next.review_link_template).includes('{url}')) {
    throw new Error(t('err.config.link-template-no-url'));
  }
  /* LE MÊME GARDE-FOU POUR LE COMMENTAIRE JIRA : sans `{url}`, le ticket dirait « merge request ouverte » sans dire laquelle. */
  if (String(next.jira_notify_template || '').trim() && !String(next.jira_notify_template).includes('{url}')) {
    throw new Error(t('err.config.jira-template-no-url'));
  }
  if (String(next.jira_merge_template || '').trim() && !String(next.jira_merge_template).includes('{url}')) {
    throw new Error(t('err.config.jira-merge-template-no-url'));
  }
  // Les rapports produits par l'IA suivent la langue de l'interface (i18n.md lot 5,
  // option 1). On n'aligne QUE les gabarits restés au défaut : un prompt que
  // l'utilisateur a personnalisé n'est jamais écrasé (piège n°4 du plan).
  if (next.language !== current.language) Object.assign(next, promptsFor(next.language, next));
  /* CE QUE L'ÉQUIPE A DÉCIDÉ. Un champ ajouté ici doit l'être aussi dans `ALLOWED` ci-dessus
     et dans `partagees` du registre — sans quoi la route répond 200, l'écran dit
     « enregistré », et la valeur n'est nulle part. `npm run check` rattrape les trois cas. */
  db.prepare(`UPDATE config SET
      gitlab_url = @gitlab_url,
      github_url = @github_url,
      jira_url = @jira_url,
      prompt_review = @prompt_review,
      prompt_explain = @prompt_explain,
      prompt_fix = @prompt_fix,
      ai_extra_instructions = @ai_extra_instructions,
      jira_test_key = @jira_test_key,
      verify_jira_comment = @verify_jira_comment,
      confluence_url = @confluence_url,
      spec_marker = @spec_marker,
      workspace_prompt_budget = @workspace_prompt_budget,
      spec_team_instructions = @spec_team_instructions,
      review_explain = @review_explain,
      review_check_findings = @review_check_findings,
      review_severity_notes = @review_severity_notes,
      review_session_context = @review_session_context,
      review_security = @review_security,
      review_signature = @review_signature,
      review_signature_text = @review_signature_text,
      auto_post_review = @auto_post_review,
      auto_post_blocking_only = @auto_post_blocking_only,
      auto_post_review_link = @auto_post_review_link,
      review_link_template = @review_link_template,
      jira_notify_template = @jira_notify_template,
      jira_notify_merge = @jira_notify_merge,
      jira_merge_template = @jira_merge_template,
      auto_review_new = @auto_review_new,
      auto_rereview_stale = @auto_rereview_stale,
      auto_runner = @auto_runner,
      review_auto_max = @review_auto_max,
      converge_threshold = @converge_threshold,
      converge_max_passes = @converge_max_passes,
      retention_days = @retention_days,
      mr_retention_days = @mr_retention_days,
      stale_mr_days = @stale_mr_days,
      verif_auto_max = @verif_auto_max,
      verif_auto_authors = @verif_auto_authors,
      test_repo = @test_repo,
      agent_auto_max = @agent_auto_max,
      periode_watch_protected = @periode_watch_protected,
      jira_stats_bug_types = @jira_stats_bug_types,
      jira_tech_marker = @jira_tech_marker,
      jira_stats_us_types = @jira_stats_us_types,
      mr_files_enabled = @mr_files_enabled,
      mr_files_max = @mr_files_max,
      mr_files_cross_targets = @mr_files_cross_targets,
      tests_touched_enabled = @tests_touched_enabled,
      tests_touched_min_code = @tests_touched_min_code,
      test_patterns = @test_patterns,
      neutral_patterns = @neutral_patterns,
      deps_enabled = @deps_enabled,
      mr_commits_enabled = @mr_commits_enabled,
      fix_links_enabled = @fix_links_enabled,
      fix_window_days = @fix_window_days,
      fix_min_lines = @fix_min_lines,
      fix_links_max = @fix_links_max,
      manifest_patterns = @manifest_patterns,
      registry_enabled = @registry_enabled,
      registry_recent_days = @registry_recent_days,
      registry_max = @registry_max,
      private_patterns = @private_patterns,
      team_quiet_days = @team_quiet_days
    WHERE id = 1`).run(next);
  /* COFFRE ACTIF : les jetons partent chiffrés dans le coffre, et `local_config` reste vide. Verrouillé,
     on ne touche pas au coffre — ses jetons lus ici sont vides, les y réécrire les effacerait — et un
     jeton FOURNI est refusé plutôt que perdu. */
  if (coffre.actif()) {
    if (coffre.verrouille()) {
      if (coffre.SECRETS_COEUR.some((k) => k in patch && patch[k] != null && patch[k] !== '***' && String(patch[k]) !== '')) {
        throw Object.assign(new Error(t('err.vault.locked')), { status: 423 });
      }
    } else coffre.ecrireJetonsCoeur(Object.fromEntries(coffre.SECRETS_COEUR.map((k) => [k, next[k]])));
    for (const k of coffre.SECRETS_COEUR) next[k] = '';
  }
  /* CE QUI APPARTIENT À CE POSTE. Les six jetons sont ici, et nulle part ailleurs : les
     colonnes de même nom dans `config` sont vidées et gelées au démarrage (`src/db.js`). */
  db.prepare(`UPDATE local_config SET
      access_token = @access_token,
      clone_path = @clone_path,
      github_token = @github_token,
      language = @language,
      jira_email = @jira_email,
      jira_token = @jira_token,
      confluence_token = @confluence_token,
      data_repo_url = @data_repo_url,
      data_repo_branch = @data_repo_branch,
      data_sync_seconds = @data_sync_seconds,
      usage_share = @usage_share,
      registry_urls = @registry_urls,
      sem_enabled = @sem_enabled,
      pipelines_enabled = @pipelines_enabled,
      sem_bin = @sem_bin,
      /* Des habitudes, pas des politiques : le brief au lancement, les cadences de CE poste,
         la fermeture des todos (devenues personnelles) et les cases d'office d'une session. */
      brief_on_open = @brief_on_open,
      auto_refresh_minutes = @auto_refresh_minutes,
      jira_watch_minutes = @jira_watch_minutes,
      todo_close_on_merge = @todo_close_on_merge,
      periode_banner_days = @periode_banner_days,
      periode_hide_bots = @periode_hide_bots,
      task_default_auto_push = @task_default_auto_push,
      task_default_ask_questions = @task_default_ask_questions,
      task_default_notify_jira = @task_default_notify_jira,
      task_default_converge = @task_default_converge,
      task_default_plan_first = @task_default_plan_first,
      probe_enabled = @probe_enabled,
      probe_max = @probe_max,
      probe_in_place_enabled = @probe_in_place_enabled,
      agent_max_turns = @agent_max_turns,
      agent_daily_budget_usd = @agent_daily_budget_usd,
      agent_write_mode = @agent_write_mode,
      agent_write_allow = @agent_write_allow,
      agent_sandbox_network_domains = @agent_sandbox_network_domains,
      agent_read_unrestricted = @agent_read_unrestricted,
      agent_bin = @agent_bin,
      agent_args = @agent_args,
      agent_timeout_ms = @agent_timeout_ms,
      agent_backend = @agent_backend,
      agent_mode = @agent_mode,
      agent_env = @agent_env,
      agent_name = @agent_name,
      clone_blobless = @clone_blobless
    WHERE id = 1`).run(next);

  /* CHANGER DE BINAIRE INVALIDE LA PREUVE DE SANDBOX. « Tester le sandbox » a constaté ce qu'un
     CLI précis faisait sur cette machine ; un autre chemin est un autre programme, et la
     politique d'écriture retombe sur la liste blanche jusqu'au prochain test — exactement ce
     qu'elle fait pour un CLI jamais vérifié. Écrit hors d'`ALLOWED`, comme le banc d'essai. */
  if (String(current.agent_bin || '') !== String(next.agent_bin || '')) {
    db.prepare(`UPDATE local_config SET agent_sandbox_verified = 0, agent_sandbox_tested_at = '', agent_sandbox_detail = '' WHERE id = 1`).run();
  }
  /* LES RÉGLAGES D'AUTOMATISME SUIVENT L'APPROBATION, SANS LA CONTOURNER. Ce que l'utilisateur
     règle ICI sur une base déjà approuvée est approuvé avec — il vient de le décider. Mais si
     l'équipe a changé ces réglages et qu'ils attendent, enregistrer n'importe quel AUTRE réglage
     ne doit pas les approuver en douce : le formulaire renvoie tous ses champs d'un coup, et
     cocher la langue n'est pas avoir lu « review automatique : activée ». */
  if (approbation.configApprouvee(current)) approbation.approuverConfig(configBrute());
  auditerChangements(current, configBrute(), patch);
  return getConfig();
}

/* L'AUDIT (P6) : seules les valeurs qui CHANGENT, regroupées en un événement par écriture — la sauvegarde
   automatique réécrit toutes les secondes des valeurs identiques, qui ne produisent rien. Un secret (jetons,
   `agent_env`) n'a jamais sa valeur ici, ni avant ni après : seulement « changé ». Jeton au coffre, la base n'a
   que du vide : un jeton FOURNI compte comme changé. */
const SECRET_CONFIG = /(token|secret|password|_env$)/i;
function auditerChangements(avant, apres, patch) {
  const changes = [];
  for (const k of Object.keys(patch)) {
    if (!(k in apres)) continue;
    const secret = SECRET_CONFIG.test(k);
    const fourni = secret && coffre.SECRETS_COEUR.includes(k) && patch[k] != null && patch[k] !== '***' && String(patch[k]) !== '';
    if (String(avant[k] ?? '') === String(apres[k] ?? '') && !fourni) continue;
    changes.push(secret ? { cle: k, secret: true } : { cle: k, avant: avant[k] ?? null, apres: apres[k] ?? null });
  }
  if (changes.length) require('../core/events').emit('config.modification', { changes }).catch(() => {});
}

module.exports = { getConfig, configBrute, ecartsPolitique, updateConfig, destinationDe, CHAMPS_POSTE, normaliserEnvAgent, normaliserDelaiAgent, BACKENDS_AGENT };
