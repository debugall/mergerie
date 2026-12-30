'use strict';
/* Ce qui reste sur ce poste : `local_config`, drainée depuis `config` avec une liste de colonnes gelée.
   Tranche de l'ancien db.js (réorganisation de src/ par couches), jouée à sa place dans l'ordre de `index.js` :
   un ALTER y suit toujours le CREATE qu'il retouche, comme avant. */
const db = require('../connexion');

/* ---------- CE QUI RESTE SUR CE POSTE : `local_config` ----------
 *
 * `config` est une table d'équipe : gabarits de prompt, seuils, politiques, URL de la forge.
 * Elle porte pourtant six jetons d'API et le chemin des clones de CETTE machine — autant de
 * choses qui n'ont rien à faire dans un dépôt partagé, et que le lot « base partagée » y
 * enverrait si on ne les sortait pas.
 *
 * Le tri n'est pas fait ici : il est déclaré dans `src/store-registry.js`, où chaque colonne de
 * `config` figure nommément dans `locales` (ce poste) ou dans `partagees` (l'équipe), les deux
 * listes devant couvrir le schéma exactement — un test unitaire s'en assure. Sortir les jetons
 * par une LISTE NOIRE (« tout sauf… ») échouerait en s'ouvrant : la colonne ajoutée l'an
 * prochain partirait par défaut. Ici, une colonne non classée fait rougir les tests.
 *
 * La colonne d'origine n'est pas supprimée, elle est VIDÉE ET GELÉE : `ALTER TABLE … DROP
 * COLUMN` sur une base en service est irréversible, et une lecture oubliée doit trouver du vide
 * plutôt qu'un jeton périmé qu'elle croirait bon. L'assertion qui suit refuse une colonne gelée
 * non vide — après le drain, ce ne peut plus être qu'un bug de ce fichier même.
 *
 * Placé APRÈS tous les `ALTER TABLE config` : le drain lit des colonnes qui doivent exister. */
const REGISTRE_CONFIG = require('../../data/store-registry').pour('config');
/* Les colonnes de poste, avec le défaut de `config` — repris à l'identique, sinon un réglage
   non renseigné changerait de sens en déménageant. `id` est la clé, pas un réglage. */
const COLONNES_LOCALES = [
  ["access_token", "TEXT DEFAULT ''"],
  ["github_token", "TEXT DEFAULT ''"],
  ["jira_email", "TEXT DEFAULT ''"],
  ["jira_token", "TEXT DEFAULT ''"],
  ["confluence_token", "TEXT DEFAULT ''"],
  ["clone_path", "TEXT DEFAULT ''"],
  ["language", "TEXT DEFAULT 'fr'"],
  ['git_commands_seeded', 'INTEGER DEFAULT 0'],
  /* LE DÉPÔT DE DONNÉES PARTAGÉ. De poste, et non d'équipe : c'est l'adresse par laquelle CE
     poste rejoint l'équipe, et elle doit être renseignée avant que quoi que ce soit soit
     partagé — la mettre dans les réglages d'équipe serait circulaire. Vide = mode mono-poste,
     rien ne change. */
  ["data_repo_url", "TEXT DEFAULT ''"],
  ["data_repo_branch", "TEXT DEFAULT 'main'"],
  ['data_sync_seconds', 'INTEGER DEFAULT 30'],
  /* PARTAGER SA DÉPENSE, ou non. Décoché par défaut, et c'est délibéré : ce que coûte mon
     abonnement ne regarde que moi tant que je n'ai pas décidé le contraire. Coché, il part un
     total PAR JOUR — jamais le détail par appel, qui dirait ce que j'ai demandé et quand. */
  ["usage_share", "TEXT DEFAULT '0'"],
  /* DES HABITUDES, PAS DES POLITIQUES. Le brief du matin qui s'ouvre au lancement, la cadence à
     laquelle CE poste interroge la forge ou Jira, la fermeture des todos à la fusion (la todo
     est devenue personnelle), et les quatre cases cochées d'office d'une nouvelle session : les
     imposer à l'équipe, c'est rendre l'outil désagréable pour cinq personnes afin d'en arranger
     une. Les DÉFAUTS sont repris à l'identique de `config`, sinon un réglage non renseigné
     changerait de sens en déménageant. */
  ["brief_on_open", "TEXT DEFAULT '1'"],
  /* CINQ MINUTES D'OFFICE. À zéro, rien n'arrivait jamais sans un clic sur « Chercher les MR »,
     et l'auto-review attendait ce clic : la file d'un nouvel utilisateur restait vide sans qu'il
     sache pourquoi. Une base existante garde sa valeur — c'est un défaut de CRÉATION. */
  ['auto_refresh_minutes', 'INTEGER DEFAULT 5'],
  ['jira_watch_minutes', 'INTEGER DEFAULT 5'],
  ["todo_close_on_merge", "TEXT DEFAULT '1'"],
  // Le rattrapage d'une période : le seuil de la bannière du brief et le masquage des bots.
  ['periode_banner_days', 'INTEGER DEFAULT 3'],
  ["periode_hide_bots", "TEXT DEFAULT '1'"],
  ['task_default_auto_push', 'INTEGER DEFAULT 0'],
  ['task_default_ask_questions', 'INTEGER DEFAULT 1'],
  ['task_default_notify_jira', 'INTEGER DEFAULT 0'],
  ['task_default_converge', 'INTEGER DEFAULT 0'],
  ['task_default_plan_first', 'INTEGER DEFAULT 0'],
  // L'épreuve du vérificateur : décochée par défaut sur le poste, comme l'épreuve dans le dossier de travail.
  ["probe_enabled", "TEXT DEFAULT '0'"],
  ['probe_max', 'INTEGER DEFAULT 4'],
  ["probe_in_place_enabled", "TEXT DEFAULT '0'"],
  /* CLONE SANS LES BLOBS (`--filter=blob:none`) : un dépôt de dix ans se clone en secondes, git va
     chercher le contenu d'un fichier au moment où on le lit. Le choix de CE poste, pour ses clones
     À VENIR — un clone existant ne change pas. Décoché par défaut : un agent qui lit beaucoup de
     fichiers paie chaque blob d'un aller-retour, et c'est un compromis qui se décide. */
  ['clone_blobless', 'INTEGER DEFAULT 0'],
  /* LES BORNES D'UN AGENT SONT CELLES DE CE POSTE. La dépense du jour se compte ici, et un réglage
     d'équipe aurait permis à un seul push de retirer les deux bornes chez tout le monde, sans porte. */
  ['agent_max_turns', 'INTEGER NOT NULL DEFAULT 200'],
  ['agent_daily_budget_usd', 'REAL NOT NULL DEFAULT 0'],
  /* CE QU'UN AGENT EN ÉCRITURE A LE DROIT DE FAIRE SANS RIEN DEMANDER (plan_secure.md, lot A).
     `large` n'est JAMAIS le défaut : un `.env` migré d'avant ce lot n'y bascule pas tout seul. */
  ["agent_write_mode", "TEXT NOT NULL DEFAULT 'sandbox'"],
  ["agent_write_allow", "TEXT DEFAULT ''"],
  ["agent_sandbox_network_domains", "TEXT DEFAULT ''"],
  /* CE QUE « TESTER LE SANDBOX » A CONSTATÉ — jamais posé par un `PUT /api/config` : seul
     l'appel réel du CLI depuis `POST /api/agent/sandbox-test` écrit ces trois colonnes. */
  ['agent_sandbox_verified', 'INTEGER NOT NULL DEFAULT 0'],
  ["agent_sandbox_tested_at", "TEXT DEFAULT ''"],
  ["agent_sandbox_detail", "TEXT DEFAULT ''"],
  // Copilot ne sait pas toujours se restreindre : jamais coché par défaut.
  ['agent_read_unrestricted', 'INTEGER NOT NULL DEFAULT 0'],
  /* L'AGENT LUI-MÊME, réglé à l'écran (Réglages → Session IA) et pris en compte SANS
     redémarrage : le binaire, ses arguments de base, le délai d'un appel. Vides, le `.env`
     (`AGENT_BIN`/`AGENT_ARGS`, ou les anciens `COPILOT_*`) reste le défaut — une installation
     qui n'a rien touché tourne comme avant. De poste : c'est un chemin sur CETTE machine. */
  ["agent_bin", "TEXT DEFAULT ''"],
  ["agent_args", "TEXT DEFAULT ''"],
  ['agent_timeout_ms', 'INTEGER NOT NULL DEFAULT 0'],
  /* LES VARIABLES D'ENVIRONNEMENT DE L'AGENT, une par ligne (`ANTHROPIC_BASE_URL=http://localhost:11434`) :
     ce que le CLI lit et que Mergerie ne connaît pas — un Ollama derrière Claude Code, un proxy, une clé.
     De CE poste, jamais partagées : ce sont souvent des secrets, et une adresse locale ne vaut qu'ici. */
  ["agent_env", "TEXT DEFAULT ''"],
  /* LE NOM DU BINAIRE PAR DÉFAUT, tel qu'il s'affiche dans le sélecteur d'une session quand
     d'autres binaires existent (`agent_cli`) : « Claude Max », « Copilot ». Vide, c'est le
     nom du binaire qui sert. */
  ["agent_name", "TEXT DEFAULT ''"],
  /* Le backend, quand on veut le DIRE plutôt que le laisser deviner (`auto`) : un wrapper maison
     autour de claude, un CLI dont le `--version` ne dit rien. Les identifiants sont ceux du
     registre `agent/backends/`, plus `generic`. */
  ["agent_backend", "TEXT NOT NULL DEFAULT 'auto'"],
  /* SÉCURISÉ OU YOLO — un seul interrupteur, de poste. `secure` est le DÉFAUT d'une base neuve ;
     `yolo` se choisit dans Réglages → Session IA ou à l'assistant de démarrage. Une base existante
     garde sa valeur : on ne sait pas distinguer un yolo choisi d'un yolo reçu par défaut. Ce que le mode yolo ne lève JAMAIS :
     le jeton local sur /api/, le Host allowlist, le nonce des blocs de protocole, l'approbation
     par poste de ce qui arrive par la synchro — ce sont les limites du serveur, pas de l'agent. */
  ["agent_mode", "TEXT NOT NULL DEFAULT 'secure'"],
];
db.exec(`CREATE TABLE IF NOT EXISTS local_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  ${COLONNES_LOCALES.map(([n, d]) => `${n} ${d}`).join(',\n  ')}
)`);
if (!db.prepare('SELECT 1 FROM local_config WHERE id = 1').get()) {
  db.prepare('INSERT INTO local_config (id) VALUES (1)').run();
}
/* Une colonne de poste ajoutée après coup : même migration idempotente que partout ailleurs,
   APRÈS le CREATE TABLE ci-dessus. */
for (const [nom, decl] of COLONNES_LOCALES) {
  try { db.exec(`ALTER TABLE local_config ADD COLUMN ${nom} ${decl}`); } catch { /* déjà présente */ }
}

/* ---------- PLUSIEURS BINAIRES, UN PAR DÉFAUT ----------
   Le binaire par défaut reste celui de `local_config` (ci-dessus) : c'est lui que lancent la
   review, la convergence, la question libre et toute session qui n'a rien choisi. `agent_cli`
   porte les AUTRES — un Claude Code branché sur un Ollama local, un Copilot pour comparer —
   chacun complet (binaire, arguments, variables d'environnement, délai, backend) : un profil se
   suffit, il ne complète pas le défaut. Une session le choisit à la création (`task.cli_id`),
   et « Utiliser par défaut » ÉCHANGE une ligne avec `local_config`. De poste, jamais partagé :
   ce sont des chemins de cette machine et souvent des secrets. */
db.exec(`CREATE TABLE IF NOT EXISTS agent_cli (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  bin TEXT NOT NULL,
  args TEXT NOT NULL DEFAULT '',
  env TEXT NOT NULL DEFAULT '',
  timeout_ms INTEGER NOT NULL DEFAULT 0,
  backend TEXT NOT NULL DEFAULT 'auto',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`);
/* Quel binaire une session a choisi : l'id (de poste, vidé si le profil disparaît) et son NOM
   au moment du choix — la carte reste lisible chez un collègue, qui n'a pas ce profil.
   Migrations APRÈS `CREATE TABLE task` (01) et `CREATE TABLE local_task` (04). */
try { db.exec('ALTER TABLE task ADD COLUMN cli_id INTEGER REFERENCES agent_cli(id) ON DELETE SET NULL'); } catch { /* déjà présente */ }
try { db.exec('ALTER TABLE task ADD COLUMN cli_name TEXT'); } catch { /* déjà présente */ }
try { db.exec('ALTER TABLE local_task ADD COLUMN cli_id INTEGER REFERENCES agent_cli(id) ON DELETE SET NULL'); } catch { /* déjà présente */ }
try { db.exec('ALTER TABLE local_task ADD COLUMN cli_name TEXT'); } catch { /* déjà présente */ }
/* D'où vient une session hors dépôt : NULL (le formulaire de Sessions) ou 'assistant' (Git → Dépôt local → Assistant IA,
   une conversation par dossier) — celles-là ne s'affichent dans Sessions que si la case le demande. */
try { db.exec('ALTER TABLE local_task ADD COLUMN origine TEXT'); } catch { /* déjà présente */ }

/* LE DRAIN. Rejouable : la seconde exécution ne trouve plus rien à déplacer. On ne recopie que
   si la colonne de `config` porte encore quelque chose — sinon on écraserait ce que
   l'utilisateur vient de saisir dans `local_config` par le vide laissé au passage précédent. */
{
  const gelees = REGISTRE_CONFIG.locales.filter((c) => c !== 'id');
  const avant = db.prepare('SELECT * FROM config WHERE id = 1').get() || {};
  const deplacees = [];
  for (const col of gelees) {
    const v = avant[col];
    if (v === null || v === undefined || v === '') continue;
    db.prepare(`UPDATE local_config SET ${col} = ? WHERE id = 1`).run(v);
    db.prepare(`UPDATE config SET ${col} = '' WHERE id = 1`).run();
    deplacees.push(col);
  }
  /* L'ASSERTION. Après le drain, une colonne gelée non vide ne peut plus venir que d'un bug de
     ce fichier — une faute de frappe dans un nom de colonne, avalée par un `catch {}` voisin.
     On préfère que le serveur refuse de démarrer plutôt que de laisser un jeton là où
     l'exportateur du dépôt partagé pourrait un jour le lire. */
  const apres = db.prepare('SELECT * FROM config WHERE id = 1').get() || {};
  const restantes = gelees.filter((c) => apres[c] !== null && apres[c] !== undefined && apres[c] !== '');
  if (restantes.length) {
    throw new Error(`config : colonnes gelées encore remplies après le drain vers local_config — ${restantes.join(', ')}`);
  }
  if (deplacees.length) {
    console.log(`[db] ${deplacees.length} réglage(s) de poste déplacé(s) de config vers local_config`);
  }
}

/* Amorçage des commandes git — UNE SEULE FOIS par poste. Supprimer toutes les entrées ne les
   réintroduit donc pas : c'est un choix de l'utilisateur. Le drapeau vit dans `local_config`
   parce qu'il décrit CETTE installation, et non ce que l'équipe a décidé ; sans quoi le
   deuxième poste d'une équipe n'aurait jamais ses commandes de départ. */
{
  const seeded = db.prepare('SELECT git_commands_seeded AS s FROM local_config WHERE id = 1').get();
  if (seeded && !seeded.s) {
    const ins = db.prepare('INSERT INTO git_command (label, command, sort_order, created_at) VALUES (?, ?, ?, ?)');
    const now = new Date().toISOString();
    [
      ['Récupérer tout (fetch)', 'fetch --all --prune'],
      ['Statut court', 'status --short --branch'],
      ['Tirer (fast-forward only)', 'pull --ff-only'],
      ['Élaguer les branches distantes disparues', 'remote prune origin'],
      ['10 derniers commits', 'log --oneline -10'],
    ].forEach(([label, command], i) => ins.run(label, command, i, now));
    db.prepare('UPDATE local_config SET git_commands_seeded = 1 WHERE id = 1').run();
  }
}
