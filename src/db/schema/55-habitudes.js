'use strict';
/* LES HABITUDES : les constats de revue rapprochés PAR LE SENS, à la demande (`review/habitudes.js`). Une ligne par
 * recherche ; `project` vide : tous les dépôts. Seule la dernière aboutie de chaque portée est gardée. De poste : elle
 * se refait d'un clic, et la règle qu'on en tire, elle, se partage. */
const db = require('../connexion');

db.exec(`CREATE TABLE IF NOT EXISTS habitude_run (
  id INTEGER PRIMARY KEY,
  project TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  done_at TEXT,
  n_findings INTEGER NOT NULL DEFAULT 0,
  n_total INTEGER NOT NULL DEFAULT 0,
  result_json TEXT
)`);
/* La consigne ajustée avant le départ ; NULL : celle d'origine. APRÈS le `CREATE TABLE` : la table a existé sans elle. */
try { db.exec('ALTER TABLE habitude_run ADD COLUMN consigne TEXT'); } catch { /* déjà présente */ }
