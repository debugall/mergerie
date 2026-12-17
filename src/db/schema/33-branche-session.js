'use strict';
/* LA BRANCHE OÙ LA SESSION A EU LIEU, dossier par dossier (`local_task_dir`). Relire la branche du
   dépôt en direct dirait celle d'AUJOURD'HUI : un `git checkout` fait depuis dans le dossier
   changerait ce qu'affiche une session déjà passée. Elle est donc notée au lancement de chaque
   passe, après la branche de travail éventuelle — c'est sur elle que l'agent a travaillé. Locale
   au poste, comme `branch` et `base_branch`. */
const db = require('../connexion');

try { db.exec('ALTER TABLE local_task_dir ADD COLUMN branche_session TEXT'); } catch { /* déjà présente */ }
