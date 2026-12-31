'use strict';
/* L'ÉPREUVE DU VÉRIFICATEUR (`src/verify/epreuve.js`) : sur une merge request dont un vérificateur est vert, quelques
   lignes changées sont cassées exprès dans une copie, et l'on regarde si un test nommé devient rouge. Trois tables
   LOCALES à ce poste (famille L) : l'épreuve, ses cassures, et la mémoire des lignes qu'un humain a écartées. Un
   résultat est une information : il ne change ni le verdict ni la note. La péremption se calcule (`head_sha` contre
   le SHA courant de la MR), elle ne se stocke pas. Les raisons sont des CODES, traduits à l'affichage. */
const db = require('../connexion');

db.exec(`CREATE TABLE IF NOT EXISTS verifier_probe (
  id INTEGER PRIMARY KEY,
  mr_id INTEGER NOT NULL REFERENCES mr(id) ON DELETE CASCADE,
  repo_id INTEGER NOT NULL,
  verifier_id INTEGER REFERENCES verifier(id) ON DELETE SET NULL,
  verifier_name TEXT NOT NULL DEFAULT '',
  verification_id INTEGER,
  head_sha TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'worktree' CHECK (mode IN ('worktree','in_place')),
  workdir TEXT,
  restore_error TEXT,
  status TEXT NOT NULL CHECK (status IN ('queued','running','done','inconclusive','stopped','error')),
  partial INTEGER NOT NULL DEFAULT 0,
  control_json TEXT,
  detected INTEGER NOT NULL DEFAULT 0,
  undetected INTEGER NOT NULL DEFAULT 0,
  invalid INTEGER NOT NULL DEFAULT 0,
  refused INTEGER NOT NULL DEFAULT 0,
  agent TEXT,
  tokens_est INTEGER,
  error TEXT,
  log_excerpt TEXT,
  created_at TEXT NOT NULL, started_at TEXT, finished_at TEXT
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_verifier_probe_mr ON verifier_probe(mr_id, id)');
// `epreuve.derniereVerification`, lue à chaque ouverture d'une MR : la table `verification` (tranche 07) grossit sans fin.
db.exec('CREATE INDEX IF NOT EXISTS idx_verification_verifier ON verification(verifier_id, id)');

db.exec(`CREATE TABLE IF NOT EXISTS verifier_probe_item (
  id INTEGER PRIMARY KEY,
  probe_id INTEGER NOT NULL REFERENCES verifier_probe(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  file TEXT NOT NULL,
  line INTEGER NOT NULL,
  before TEXT NOT NULL,
  after TEXT NOT NULL,
  rule TEXT NOT NULL DEFAULT '',
  line_key TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('pending','detected','undetected','invalid','refused','skipped')),
  reason TEXT,
  failed_tests_json TEXT,
  duration_ms INTEGER
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_verifier_probe_item_probe ON verifier_probe_item(probe_id, position)');

db.exec(`CREATE TABLE IF NOT EXISTS verifier_probe_dismissal (
  id INTEGER PRIMARY KEY,
  repo_id INTEGER NOT NULL,
  file TEXT NOT NULL,
  line_key TEXT NOT NULL,
  reason TEXT NOT NULL,
  author TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (repo_id, file, line_key)
)`);

