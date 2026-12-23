'use strict';
/* LES TAGS DÉJÀ VUS, par dépôt : ce qui permet de dire qu'un tag vient d'APPARAÎTRE (`notes/tags.js`, événement
 * `tag.created`). Ne se remplit que tant que quelqu'un écoute cet événement (un pipeline armé, un plugin). */
const db = require('../connexion');

db.exec(`CREATE TABLE IF NOT EXISTS tag_vu (
  repo_id INTEGER NOT NULL REFERENCES repo(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  sha TEXT,
  vu_le TEXT NOT NULL,
  PRIMARY KEY (repo_id, name)
)`);
