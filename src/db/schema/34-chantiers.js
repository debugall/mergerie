'use strict';
/* LES CHANTIERS (`workspace.md`) : un objectif d'équipe — « la migration PostgreSQL 15 » — qui RELIE des
   objets existants sans en remplacer aucun. Sa composition est CALCULÉE à la lecture (`notes/chantiers.js`) :
   aucune table de membres matérialisée, elle serait fausse à la première MR découverte.
   — `workspace` : le chantier. PARTAGÉ (`workspaces/<uid>.json`). `criteria_json` = { epics, tickets,
     branches, repos (clés naturelles `forge/projet`), groups (noms) } ; `links_json` = les rattachements
     manuels [{ kind, ref, mode: include|exclude, added_by, added_at }], `ref` par clé naturelle (uid, ou
     `forge/projet!iid` pour une MR) — un id entier désignerait autre chose chez le voisin.
   — `workspace_decision` : le journal des décisions, la mémoire du chantier. PARTAGÉ décision par décision
     (`workspace-decisions/<uid>.json`), sauf `proposee` — une proposition d'agent pas encore acceptée ne
     quitte pas le poste. On ne supprime pas une décision : on la remplace ou on l'abandonne.
   — `workspace_ticket` : la photo des tickets d'epic lue sur CE poste (`fetched_at`). Jamais relue à
     l'affichage : à la création, à la modification des epics et sur « Rafraîchir les tickets ». */
const db = require('../connexion');

db.exec(`CREATE TABLE IF NOT EXISTS workspace (
  uid TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  goal TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'actif' CHECK (status IN ('actif', 'termine', 'archive')),
  owner TEXT,
  criteria_json TEXT NOT NULL DEFAULT '{}',
  links_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  closed_at TEXT,
  shared INTEGER NOT NULL DEFAULT 0
)`);
// Une base qui a vu la tranche avant la case « Partager avec l'équipe ».
try { db.exec('ALTER TABLE workspace ADD COLUMN shared INTEGER NOT NULL DEFAULT 0'); } catch { /* déjà là */ }
// Les blocages acceptés à la main (« Accepter » dans « Ce qui bloque ») : [{ cle, etat, by, at }].
try { db.exec("ALTER TABLE workspace ADD COLUMN accepted_json TEXT NOT NULL DEFAULT '[]'"); } catch { /* déjà là */ }
// Les pages Confluence du chantier : [{ url, title, added_by, added_at }]. Lues seulement quand une question les joint.
try { db.exec("ALTER TABLE workspace ADD COLUMN confluence_json TEXT NOT NULL DEFAULT '[]'"); } catch { /* déjà là */ }
/* L'agent de domaine du chantier, par son uid (partagé, l'id entier désignerait autre chose chez le voisin) : l'index de
   sa carte part avec les décisions dans chaque session du chantier. Absent de ce poste, il est montré absent, rien de plus. */
try { db.exec('ALTER TABLE workspace ADD COLUMN agent_uid TEXT'); } catch { /* déjà là */ }
/* LA QUESTION LIBRE posée depuis un chantier (la table `question` vit plus haut, tranche 04) :
   - `ask_questions` : l'IA peut s'arrêter pour demander une précision, comme une exploration ;
   - `questions_json` : ses questions en attente, puis les réponses ;
   - `chantier_selection_json` : ce qu'on a pioché dans le chantier ({ workspace_uid, mrs, tickets, pages }),
     lu et figé dans `contexte-chantier.md` à la première passe. */
try { db.exec('ALTER TABLE question ADD COLUMN ask_questions INTEGER NOT NULL DEFAULT 0'); } catch { /* déjà là */ }
try { db.exec('ALTER TABLE question ADD COLUMN questions_json TEXT'); } catch { /* déjà là */ }
try { db.exec('ALTER TABLE question ADD COLUMN chantier_selection_json TEXT'); } catch { /* déjà là */ }
db.exec(`CREATE TABLE IF NOT EXISTS workspace_decision (
  uid TEXT PRIMARY KEY,
  workspace_uid TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'remplacee', 'abandonnee', 'proposee')),
  replaced_by TEXT,
  scope_repos_json TEXT,
  source TEXT NOT NULL DEFAULT 'manuelle' CHECK (source IN ('manuelle', 'question', 'review', 'session')),
  source_ref TEXT,
  author TEXT,
  -- Épinglée : toujours transmise, même au-delà du budget, et en tête du bloc.
  pinned INTEGER NOT NULL DEFAULT 0,
  -- « Toujours valable » : la dernière fois qu'un humain l'a relue et maintenue.
  confirmed_at TEXT,
  -- Une décision issue d'un constat de review ne vaut que pour CE constat, dans CE fichier.
  scope_fingerprint TEXT,
  scope_file TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_workspace_decision ON workspace_decision(workspace_uid, status)');
/* Une base qui a vu la tranche avant l'épinglage, « Toujours valable » et la portée d'un constat : le
   `CREATE TABLE IF NOT EXISTS` ne touche pas une table déjà là. */
for (const col of ['pinned INTEGER NOT NULL DEFAULT 0', 'confirmed_at TEXT', 'scope_fingerprint TEXT', 'scope_file TEXT']) {
  try { db.exec(`ALTER TABLE workspace_decision ADD COLUMN ${col}`); } catch { /* déjà là */ }
}
db.exec(`CREATE TABLE IF NOT EXISTS workspace_ticket (
  workspace_uid TEXT NOT NULL,
  ticket_key TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT '',
  status_category TEXT NOT NULL DEFAULT '',
  assignee TEXT,
  epic_key TEXT,
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (workspace_uid, ticket_key)
)`);
/* CE QUE L'AGENT A LU : le nombre de décisions de chantier transmises à la dernière passe d'une session.
   La carte le dit — « 3 décisions du chantier transmises » —, on sait ainsi ce qu'il avait sous les yeux.
   APRÈS les `CREATE TABLE task` / `local_task` (tranches 04 et suivantes). */
try { db.exec('ALTER TABLE task ADD COLUMN workspace_decisions_sent INTEGER'); } catch { /* déjà là */ }
try { db.exec('ALTER TABLE local_task ADD COLUMN workspace_decisions_sent INTEGER'); } catch { /* déjà là */ }
/* LE BUDGET DES DÉCISIONS DANS UN PROMPT, en caractères — COMMUN à tous les chantiers d'une session : deux
   chantiers ne doublent pas la place prise. Réglages → Sessions. */
try { db.exec('ALTER TABLE config ADD COLUMN workspace_prompt_budget INTEGER DEFAULT 2000'); } catch { /* déjà là */ }
/* LES CONSTATS ÉCARTÉS PAR UNE DÉCISION DE CHANTIER, passe par passe : le rapport dit « N constats écartés »
   et mène au chantier. APRÈS le `CREATE TABLE review_version` (tranche 06). */
try { db.exec('ALTER TABLE review_version ADD COLUMN workspace_dismissed_json TEXT'); } catch { /* déjà là */ }
