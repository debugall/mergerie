'use strict';
/* CE QUI ARRIVE À MES MERGE REQUESTS PENDANT QUE JE NE REGARDE PAS (`notes/nouvelles.js`).
 * `mr_releve` : le dernier état lu sur la forge, pour une merge request dont je suis l'auteur ou le relecteur
 * demandé — c'est en le comparant au suivant qu'on sait ce qui a changé. `mr_nouvelle` : ce qui a changé et que je
 * n'ai pas encore vu ; une ligne vue est supprimée. Les deux sont DE POSTE : « moi » est le compte du jeton. */
const db = require('../connexion');

db.exec(`CREATE TABLE IF NOT EXISTS mr_releve (
  mr_id INTEGER PRIMARY KEY REFERENCES mr(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  forge_maj TEXT,
  remarques INTEGER NOT NULL DEFAULT 0,
  approuve_par TEXT NOT NULL DEFAULT '',
  approuve_par_moi INTEGER NOT NULL DEFAULT 0,
  ci TEXT,
  releve_le TEXT NOT NULL
)`);

db.exec(`CREATE TABLE IF NOT EXISTS mr_nouvelle (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  mr_id INTEGER NOT NULL REFERENCES mr(id) ON DELETE CASCADE,
  genre TEXT NOT NULL,
  qui TEXT NOT NULL DEFAULT '',
  n INTEGER NOT NULL DEFAULT 1,
  at TEXT NOT NULL
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_mr_nouvelle_mr ON mr_nouvelle (mr_id, genre)');
