'use strict';
/* « CE QUI M'ATTEND » (`jobs/attentes.js`) est relu par la pastille du menu, le brief et le Live, toutes les
 * quelques secondes. Ses candidats se trouvent par statut (une question, un plan : sans limite d'âge) ou par date
 * (une erreur, une chaîne arrêtée : les trois derniers jours) — sans ces index, chaque relecture parcourait toute
 * la table `task`, qui ne fait que grandir. Après les `CREATE TABLE` de `04-sessions` et des sessions hors dépôt. */
const db = require('../connexion');

db.exec('CREATE INDEX IF NOT EXISTS idx_task_status ON task(status)');
db.exec('CREATE INDEX IF NOT EXISTS idx_task_updated ON task(updated_at)');
db.exec('CREATE INDEX IF NOT EXISTS idx_task_target_status ON task_target(status)');
db.exec('CREATE INDEX IF NOT EXISTS idx_local_task_status ON local_task(status)');
db.exec('CREATE INDEX IF NOT EXISTS idx_local_task_updated ON local_task(updated_at)');
