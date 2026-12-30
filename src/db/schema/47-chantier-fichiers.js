'use strict';
/* LES FICHIERS ET LES DÉPÔTS LOCAUX D'UN CHANTIER.
   — `workspace_file` : un document déposé dans le chantier (image, PDF, tableur…). Le binaire vit sur CE poste
     (`path`, sous `data/chantiers/<uid>/`). PARTAGÉ fichier par fichier : `shared` est SA case, et il ne part
     dans le dépôt de l'équipe que si le chantier lui-même est partagé (`workspace-files/<chantier>/`).
   — `workspace_local_dir` : un dépôt local (un projet d'un répertoire de ce poste) que le chantier propose à la
     création d'une session « Codage sur dépôt local ». LOCAL : un chemin de ce poste ne désigne rien ailleurs. */
const db = require('../connexion');

db.exec(`CREATE TABLE IF NOT EXISTS workspace_file (
  uid TEXT PRIMARY KEY,
  workspace_uid TEXT NOT NULL,
  path TEXT NOT NULL,
  name TEXT NOT NULL,
  mime TEXT,
  size INTEGER NOT NULL DEFAULT 0,
  shared INTEGER NOT NULL DEFAULT 0,
  added_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_workspace_file ON workspace_file(workspace_uid)');
db.exec(`CREATE TABLE IF NOT EXISTS workspace_local_dir (
  workspace_uid TEXT NOT NULL,
  root_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  added_at TEXT NOT NULL,
  PRIMARY KEY (workspace_uid, root_id, name)
)`);
