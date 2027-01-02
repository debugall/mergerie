'use strict';
/* D'UNE RÈGLE DE REVIEW À SES CONSTATS, et l'essai à blanc d'une règle.
 *
 * `finding.rule_uid` : la règle que l'agent a citée pour ce constat ; `review_version.rules_json` : celles que la passe a
 * reçues. Par UID, qui est le même sur tous les postes ; NULL pour tout ce qui date d'avant.
 * `rule_trial` : un essai par ligne, la dernière de chaque règle est gardée (`rule_uid` vide : le formulaire d'ajout). De
 * poste : il se refait d'un clic. */
const db = require('../connexion');

try { db.exec('ALTER TABLE finding ADD COLUMN rule_uid TEXT'); } catch { /* déjà présente */ }
try { db.exec('ALTER TABLE review_version ADD COLUMN rules_json TEXT'); } catch { /* déjà présente */ }
db.exec(`CREATE TABLE IF NOT EXISTS rule_trial (
  id INTEGER PRIMARY KEY,
  rule_uid TEXT NOT NULL DEFAULT '',
  mr_id INTEGER NOT NULL REFERENCES mr(id) ON DELETE CASCADE,
  rule_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  done_at TEXT,
  result_json TEXT
)`);
