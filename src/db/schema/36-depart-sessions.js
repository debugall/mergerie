'use strict';
/* LE POINT DE DÉPART D'UNE SESSION DE CODAGE, et le REJEU qui en repart.
 *
 * `base_branch` dit « partie de main », pas « partie de QUEL main » : main bouge, et rejouer la même consigne
 * plus tard (avec un autre modèle, un autre agent) sur un autre commit ne compare plus rien. Les bornes des passes
 * (`agent_pass.base_sha`) ne suffisent pas non plus : seule la dernière survit.
 *
 * - `start_sha` / `start_ref` : le commit d'où la PREMIÈRE passe est partie, et la référence qui le désignait
 *   (`origin/main`, `origin/<branche>`, `<branche>` locale, ou le SHA d'un rejeu). Écrits une fois, jamais effacés.
 * - `replay_sha` : à la création d'un rejeu, le commit d'où créer la branche de travail, au lieu de
 *   `origin/<base>`. Sans effet une fois la branche créée.
 * Hors dépôt, un dossier qui est un dépôt git a les mêmes deux colonnes (son HEAD avant la première passe).
 * Après les `CREATE TABLE` de `04-sessions` et `05-passes-pieces`, comme toute migration. */
const db = require('../connexion');

try { db.exec('ALTER TABLE task_target ADD COLUMN start_sha TEXT'); } catch { /* déjà présente */ }
try { db.exec('ALTER TABLE task_target ADD COLUMN start_ref TEXT'); } catch { /* déjà présente */ }
try { db.exec('ALTER TABLE task_target ADD COLUMN replay_sha TEXT'); } catch { /* déjà présente */ }
try { db.exec('ALTER TABLE local_task_dir ADD COLUMN start_sha TEXT'); } catch { /* déjà présente */ }
try { db.exec('ALTER TABLE local_task_dir ADD COLUMN replay_sha TEXT'); } catch { /* déjà présente */ }
