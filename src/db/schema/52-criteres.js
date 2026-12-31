'use strict';
/* LES CRITÈRES D'ACCEPTATION D'UNE SESSION DE CODAGE (`src/session/criteres*.js`) : relevés par une passe en lecture
   seule avant le plan, validés et gelés par un humain, puis jugés sur la branche par un lecteur neuf. Cinq tables
   LOCALES à ce poste (les sessions se partagent une à une, leurs critères non dans cette version) :
   - `criteria_set` : une VERSION de la liste d'une session (brouillon, validée, remplacée) ;
   - `criterion` : un critère d'une version, à l'identifiant stable d'une version à l'autre (`C1`, `C2`…) ;
   - `criteria_check` : une lecture finale, sur les têtes qu'elle a lues ;
   - `criterion_verdict` : ce que le lecteur a dit d'un critère (le verdict RETENU se recalcule à la lecture,
     contre les vérifications du moment : la colonne `retained_verdict` garde celui de l'instant du verdict) ;
   - `criterion_decision` : ce qu'un humain a tranché, pour une version et des têtes.
   La péremption se calcule (têtes lues contre têtes courantes), elle ne se stocke pas. Les verdicts et décisions sont
   des CODES (`held`, `not_held`, `unverifiable`, `dropped`), traduits à l'affichage. */
const db = require('../connexion');

try { db.exec('ALTER TABLE task ADD COLUMN criteria_first INTEGER DEFAULT 0'); } catch { /* déjà présente */ }
/* LES NOMS DES TESTS VERTS D'UNE VÉRIFICATION (jusqu'à 20 000, `verify.MAX_VERTS`), À PART de `head_run_json` : la liste des
   merge requests relit `head_run_json` de chaque vérification, et 20 000 noms y pèsent 1,7 Mo par ligne. Seuls les critères
   et l'épreuve lisent cette colonne. Les lignes d'avant gardent leurs noms dans `head_run_json` (un document partagé est
   immuable : on ne le réécrit pas) ; leurs lecteurs s'y rabattent. */
try { db.exec('ALTER TABLE verification ADD COLUMN head_passed_json TEXT'); } catch { /* déjà présente */ }

/* LE PROPRIÉTAIRE D'UNE LISTE (lot 3) : une session (`task_id`) OU une merge request (`mr_id`), jamais les deux. Une MR
   issue d'une session à critères n'a pas de liste à elle : elle lit celle de la session. */
db.exec(`CREATE TABLE IF NOT EXISTS criteria_set (
  id INTEGER PRIMARY KEY,
  task_id INTEGER REFERENCES task(id) ON DELETE CASCADE,
  mr_id INTEGER REFERENCES mr(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft','validated','replaced')),
  list_hash TEXT,
  demand_hash TEXT NOT NULL,
  validated_by TEXT,
  validated_at TEXT,
  pass_n INTEGER,
  questions_json TEXT,
  feedback TEXT,
  jira_key TEXT,
  jira_comment_id TEXT,
  jira_verdict_comment_id TEXT,
  demand_text TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (task_id, version),
  CHECK ((task_id IS NULL) <> (mr_id IS NULL))
)`);
/* Une base créée avant le lot 3 : les colonnes s'ajoutent (la contrainte « l'un ou l'autre » n'y est pas). */
try { db.exec('ALTER TABLE criteria_set ADD COLUMN mr_id INTEGER REFERENCES mr(id) ON DELETE CASCADE'); } catch { /* déjà présente */ }
try { db.exec('ALTER TABLE criteria_set ADD COLUMN demand_text TEXT'); } catch { /* déjà présente */ }
db.exec('CREATE INDEX IF NOT EXISTS idx_criteria_set_task ON criteria_set(task_id, version)');
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_criteria_set_mr ON criteria_set(mr_id, version) WHERE mr_id IS NOT NULL');

db.exec(`CREATE TABLE IF NOT EXISTS criterion (
  id INTEGER PRIMARY KEY,
  set_id INTEGER NOT NULL REFERENCES criteria_set(id) ON DELETE CASCADE,
  cid TEXT NOT NULL,
  position INTEGER NOT NULL,
  statement TEXT NOT NULL,
  origin TEXT NOT NULL DEFAULT '',
  hypothesis INTEGER NOT NULL DEFAULT 0,
  proof_mode TEXT NOT NULL CHECK (proof_mode IN ('test','verificateur','lecture')),
  verifier_id INTEGER,
  repo_id INTEGER,
  UNIQUE (set_id, cid)
)`);

db.exec(`CREATE TABLE IF NOT EXISTS criteria_check (
  id INTEGER PRIMARY KEY,
  set_id INTEGER NOT NULL REFERENCES criteria_set(id) ON DELETE CASCADE,
  task_id INTEGER REFERENCES task(id) ON DELETE CASCADE,
  mr_id INTEGER REFERENCES mr(id) ON DELETE CASCADE,
  heads_json TEXT,
  status TEXT NOT NULL CHECK (status IN ('queued','running','done','error','stopped')),
  agent TEXT,
  tokens_est INTEGER,
  error TEXT,
  log_excerpt TEXT,
  probe_ids_json TEXT,
  instruction TEXT,
  created_at TEXT NOT NULL, started_at TEXT, finished_at TEXT
)`);
try { db.exec('ALTER TABLE criteria_check ADD COLUMN mr_id INTEGER REFERENCES mr(id) ON DELETE CASCADE'); } catch { /* déjà présente */ }
// La consigne facultative donnée au lecteur : elle oriente le verdict, elle se garde avec lui.
try { db.exec('ALTER TABLE criteria_check ADD COLUMN instruction TEXT'); } catch { /* déjà présente */ }
/* LA CAUSE D'UN ÉCHEC, typée (le texte d'`error` est traduit) : `unreadable` (réponse sans bloc lisible), `drift` (l'agent a
   écrit dans ce qu'il devait seulement lire) — deux fautes du lecteur — ou `outage` (agent en erreur, délai, CLI absent,
   lecture interrompue) : une panne, qui ne dit rien du jugement. `evals/lecteur-criteres` compte les unes, écarte l'autre. */
try { db.exec('ALTER TABLE criteria_check ADD COLUMN error_kind TEXT'); } catch { /* déjà présente */ }
/* L'origine d'une MR (`SQL_ORIGINE` : la session d'un dépôt et d'une branche) se cherche pour chaque MR ouverte dès
   qu'une liste existe : sans cet index, chaque recherche parcourait toute la table. */
db.exec('CREATE INDEX IF NOT EXISTS idx_task_target_repo_branch ON task_target(repo_id, branch, id)');
/* LE FILIGRANE DES VERDICTS RETENUS (`criteres-faits.retenusEnCache`) : un compteur que TOUTE écriture sur les
   vérifications et les épreuves fait avancer — création, fin, réécriture par un import, suppression par une purge. Tenu
   par des déclencheurs, il ne dépend d'aucun chemin de code : un cache invalidé par le code oublierait le suivant.
   Recréés à chaque démarrage, comme ceux du stockage (`17-store.js`) : un corps d'une version antérieure ne reste pas. */
db.exec('DROP INDEX IF EXISTS idx_verification_en_cours');
db.exec('CREATE TABLE IF NOT EXISTS criteria_watermark (id INTEGER PRIMARY KEY CHECK (id = 1), rev INTEGER NOT NULL DEFAULT 0)');
db.exec('INSERT OR IGNORE INTO criteria_watermark (id, rev) VALUES (1, 0)');
for (const table of ['verification', 'verifier_probe', 'verifier_probe_item']) {
  for (const evenement of ['INSERT', 'UPDATE', 'DELETE']) {
    const nom = `trg_crit_rev_${table}_${evenement.toLowerCase()}`;
    db.exec(`DROP TRIGGER IF EXISTS ${nom}`);
    db.exec(`CREATE TRIGGER ${nom} AFTER ${evenement} ON ${table} BEGIN UPDATE criteria_watermark SET rev = rev + 1 WHERE id = 1; END`);
  }
}
db.exec('CREATE INDEX IF NOT EXISTS idx_criteria_check_task ON criteria_check(task_id, id)');

db.exec(`CREATE TABLE IF NOT EXISTS criterion_verdict (
  id INTEGER PRIMARY KEY,
  check_id INTEGER NOT NULL REFERENCES criteria_check(id) ON DELETE CASCADE,
  cid TEXT NOT NULL,
  reader_verdict TEXT NOT NULL CHECK (reader_verdict IN ('held','not_held','unverifiable')),
  retained_verdict TEXT CHECK (retained_verdict IN ('held','not_held','unverifiable')),
  strength TEXT CHECK (strength IN ('proven','reading')),
  proof TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  downgrade_reason TEXT,
  anchor_file TEXT,
  anchor_line INTEGER,
  probe_item_id INTEGER,
  probe_outcome TEXT,
  probe_tests_json TEXT,
  UNIQUE (check_id, cid)
)`);

db.exec(`CREATE TABLE IF NOT EXISTS criterion_decision (
  id INTEGER PRIMARY KEY,
  set_id INTEGER NOT NULL REFERENCES criteria_set(id) ON DELETE CASCADE,
  cid TEXT NOT NULL,
  heads_json TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('held','not_held','dropped')),
  reason TEXT NOT NULL,
  author TEXT,
  created_at TEXT NOT NULL
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_criterion_decision_set ON criterion_decision(set_id, cid, id)');

/* LE PONT AVEC L'ÉPREUVE (second lot) : une épreuve CIBLÉE reçoit ses lignes imposées (la ligne d'appui de chaque
   critère « tenu, prouvé » en mode `test`, avec le test cité), et la lecture des critères qui l'a demandée. La table
   de l'épreuve vient de la tranche 51 : la colonne se pose ici, après elle. */
try { db.exec('ALTER TABLE verifier_probe ADD COLUMN targets_json TEXT'); } catch { /* déjà présente */ }
try { db.exec('ALTER TABLE verifier_probe ADD COLUMN criteria_check_id INTEGER'); } catch { /* déjà présente */ }
