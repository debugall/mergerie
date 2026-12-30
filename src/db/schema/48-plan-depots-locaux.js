'use strict';
/* LES DÉPÔTS LOCAUX LUS PAR UN PLAN DE TICKETS (« Ordonnancer »). Des projets d'un répertoire local de ce poste,
   lus EN PLUS des dépôts clonés : `jira_plan.local_dirs_json` porte le choix (`[{ root_id, name }]`),
   `task.local_dirs_json` le recopie sur l'exploration que le plan lance — le lanceur y résout les dossiers au moment
   du run, et un dossier disparu entre-temps est dit dans le journal, pas lu. De POSTE des deux côtés : un chemin
   d'ici ne veut rien dire ailleurs. */
const db = require('../connexion');

try { db.exec("ALTER TABLE jira_plan ADD COLUMN local_dirs_json TEXT NOT NULL DEFAULT '[]'"); } catch { /* déjà présente */ }
try { db.exec('ALTER TABLE task ADD COLUMN local_dirs_json TEXT'); } catch { /* déjà présente */ }
/* UN PLAN SUR DÉPÔTS LOCAUX SEULS n'a aucun clone à explorer : sa session est une QUESTION (lecture seule, son
   propre dossier de travail) qui lit ces dossiers — `question.local_dirs_json` — et le plan la retient dans
   `jira_plan.question_id`, à la place de `task_id`. */
try { db.exec('ALTER TABLE question ADD COLUMN local_dirs_json TEXT'); } catch { /* déjà présente */ }
try { db.exec('ALTER TABLE jira_plan ADD COLUMN question_id INTEGER'); } catch { /* déjà présente */ }
