'use strict';
/* LES PIPELINES : un enchaînement d'opérations dessiné par l'utilisateur (`jobs/pipeline/`). DE POSTE :
   aucune de ces tables n'est inscrite au dépôt de données partagé — on se passe un pipeline par export / import.
   — `pipeline` : le dessin. `definition_json` = { format, formulaire, noeuds, fleches } ; `version` compte
     les enregistrements (un enregistrement qui porte une version périmée est refusé : « modifié ailleurs ») ;
     `enabled` = le déclencheur automatique est armé ; `builtin` = livré par défaut, non modifiable ;
     `trigger_json` = l'état du déclencheur (dernier créneau, têtes de branches vues, événement en attente).
   — `pipeline_version` : les 20 derniers enregistrements.
   — `pipeline_run` : un lancement. `definition_json` est FIGÉE au départ, ajustements compris ;
     `compteurs_json` = emprunts des flèches de boucle et passes accordées ; `attente_json` = ce qui est
     suivi mais pas encore parti (arrivées à une jonction, flèches en pause, « à toi » sans passage).
   — `pipeline_run_node` : un PASSAGE (nœud, tour). `issue` et `outputs_json` sont nuls tant qu'il est
     actif — son état se LIT sur l'objet qu'il a lancé (`ref_kind`, `ref_id`) — et figés à la fin.
   — `pipeline_run_log` : le journal de pipeline, par passage ; `run_id` nul = journal d'un déclencheur. */
const db = require('../connexion');

db.exec(`CREATE TABLE IF NOT EXISTS pipeline (
  uid TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  definition_json TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0,
  builtin INTEGER NOT NULL DEFAULT 0,
  draft INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  trigger_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`);
/* PARTAGÉ AVEC L'ÉQUIPE, pipeline par pipeline (case de l'éditeur) : le dessin part alors dans le dépôt de
   données (`pipelines/<uid>.json`). Non partagé par défaut — un pipeline se dessine d'abord pour soi. */
try { db.exec('ALTER TABLE pipeline ADD COLUMN shared INTEGER NOT NULL DEFAULT 0'); } catch { /* déjà là */ }
db.exec(`CREATE TABLE IF NOT EXISTS pipeline_version (
  id INTEGER PRIMARY KEY,
  pipeline_uid TEXT NOT NULL,
  n INTEGER NOT NULL,
  definition_json TEXT NOT NULL,
  saved_at TEXT NOT NULL
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_pipeline_version ON pipeline_version(pipeline_uid, n)');
db.exec(`CREATE TABLE IF NOT EXISTS pipeline_run (
  id INTEGER PRIMARY KEY,
  pipeline_uid TEXT NOT NULL,
  pipeline_name TEXT NOT NULL DEFAULT '',
  definition_json TEXT NOT NULL,
  adjusted INTEGER NOT NULL DEFAULT 0,
  inputs_json TEXT NOT NULL DEFAULT '{}',
  triggered_by TEXT NOT NULL DEFAULT 'manual',
  compteurs_json TEXT NOT NULL DEFAULT '{}',
  attente_json TEXT NOT NULL DEFAULT '{}',
  notifie_json TEXT NOT NULL DEFAULT '{}',
  started_at TEXT NOT NULL,
  finished_at TEXT,
  stopped_at TEXT,
  outcome TEXT,
  source_run_id INTEGER,
  parent_run_id INTEGER,
  parent_node_key TEXT,
  item_json TEXT
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_pipeline_run_pipeline ON pipeline_run(pipeline_uid, id)');
db.exec('CREATE INDEX IF NOT EXISTS idx_pipeline_run_ouvert ON pipeline_run(finished_at, id)');
db.exec('CREATE INDEX IF NOT EXISTS idx_pipeline_run_parent ON pipeline_run(parent_run_id)');
// Le dernier lancement de chaque pipeline (la liste) : les sous-lancements de « Pour chaque » n'y comptent pas.
db.exec('CREATE INDEX IF NOT EXISTS idx_pipeline_run_racine ON pipeline_run(pipeline_uid, id) WHERE parent_run_id IS NULL');
db.exec(`CREATE TABLE IF NOT EXISTS pipeline_run_node (
  id INTEGER PRIMARY KEY,
  run_id INTEGER NOT NULL REFERENCES pipeline_run(id) ON DELETE CASCADE,
  node_key TEXT NOT NULL,
  tour INTEGER NOT NULL DEFAULT 1,
  ref_kind TEXT,
  ref_id INTEGER,
  inputs_json TEXT,
  state_json TEXT,
  issue TEXT,
  statut TEXT,
  outputs_json TEXT,
  erreur TEXT,
  via_json TEXT,
  suivi INTEGER NOT NULL DEFAULT 0,
  repris_de INTEGER,
  started_at TEXT NOT NULL,
  ended_at TEXT
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_pipeline_run_node_run ON pipeline_run_node(run_id, node_key, tour)');
db.exec('CREATE INDEX IF NOT EXISTS idx_pipeline_run_node_ref ON pipeline_run_node(ref_kind, ref_id)');
db.exec('CREATE INDEX IF NOT EXISTS idx_pipeline_run_node_actif ON pipeline_run_node(issue, run_id)');
db.exec(`CREATE TABLE IF NOT EXISTS pipeline_run_log (
  id INTEGER PRIMARY KEY,
  run_id INTEGER,
  pipeline_uid TEXT,
  node_key TEXT,
  tour INTEGER,
  at TEXT NOT NULL,
  texte TEXT NOT NULL
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_pipeline_run_log_run ON pipeline_run_log(run_id, id)');
db.exec('CREATE INDEX IF NOT EXISTS idx_pipeline_run_log_pipeline ON pipeline_run_log(pipeline_uid, id)');

/* D'OÙ VIENT UN OBJET : le lancement qui a créé cette session, cette vérification, cette boucle de
   convergence, ce job. C'est ce qui permet à une carte de dire « pipeline · <nom> » et au moteur de
   retrouver un passage depuis un job qui finit. Nul partout ailleurs. */
try { db.exec('ALTER TABLE task ADD COLUMN pipeline_run_id INTEGER'); } catch { /* déjà présente */ }
try { db.exec('ALTER TABLE verification ADD COLUMN pipeline_run_id INTEGER'); } catch { /* déjà présente */ }
try { db.exec('ALTER TABLE convergence_run ADD COLUMN pipeline_run_id INTEGER'); } catch { /* déjà présente */ }
try { db.exec('ALTER TABLE job ADD COLUMN pipeline_run_id INTEGER'); } catch { /* déjà présente */ }

/* « DANS v4.1.0 » (`notes/livraison.js`) : le premier tag qui contient une MR mergée. NULL = inconnu,
   '' = dans la branche cible mais pas encore tagué. */
try { db.exec('ALTER TABLE mr ADD COLUMN tag_livraison TEXT'); } catch { /* déjà présente */ }
try { db.exec('ALTER TABLE mr ADD COLUMN tag_livraison_le TEXT'); } catch { /* déjà présente */ }
