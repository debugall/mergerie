'use strict';
/* LA SESSION D'ÉQUIPE (`session-equipe.md`) — discuter autour d'une session, du prompt à la merge request.
 *
 *   — `session_message` : le FIL. Une ligne par message, un fichier par ligne dans le dossier de la session
 *     (`sessions/<uid>/fil/<uid>.json`), signé par le commit git de son auteur : pas de colonne « auteur », git le
 *     sait (`data/auteurs.js`). `kind` : `message` (du texte), `accord` (« c'est bon pour moi »), `demande`
 *     (l'auteur demande l'avis de `cible`), `prompt` (le prompt ou les dépôts ont changé), `reprise` (quelqu'un
 *     a repris la session sur son poste). Désignée par l'uid de sa session, jamais par un id local : un message
 *     reçu avant sa session attend simplement qu'elle arrive.
 *   — sur `task` : `discussion` (le fil est ouvert), `participants_json` (ceux dont l'avis compte),
 *     `prompt_changed_at` (un accord antérieur ne vaut plus), `handed_to` (« laisser la main » après une reprise).
 *     Les quatre voyagent dans `session.json`.
 *   — LES ÉTAPES (lot 2). `session_message.etape` : où en était la session quand le message a été écrit
 *     (préparation, plan, question, code, review, tests, mr) — la discussion se relit étape par étape. Et
 *     « demander l'avis de l'équipe » : `task.avis_at` / `avis_etape` / `avis_note`, posés par l'auteur ; tant
 *     qu'un participant n'a pas écrit depuis, la session est dans son « À faire ». Un message `demande` sans
 *     `cible` est cette demande-là, adressée à tous.
 *   — L'AVIS DE L'IA (lot 3). Un message `ia = 1` est la réponse d'un agent, demandée par celui qui l'a commité
 *     (`question` : ce qu'il lui a demandé, facultatif). Pas un nouveau `kind` : c'est un message, il se lit et se
 *     reprend comme un autre — mais il ne vaut ni accord ni réponse à une demande d'avis.
 * Après le `CREATE TABLE task` du noyau. */
const db = require('../connexion');

db.exec(`CREATE TABLE IF NOT EXISTS session_message (
  uid TEXT PRIMARY KEY,
  session_uid TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'message' CHECK (kind IN ('message', 'accord', 'demande', 'prompt', 'reprise')),
  body TEXT NOT NULL DEFAULT '',
  cible TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_session_message ON session_message(session_uid, created_at)');

try { db.exec('ALTER TABLE task ADD COLUMN discussion INTEGER NOT NULL DEFAULT 0'); } catch { /* déjà présente */ }
try { db.exec('ALTER TABLE task ADD COLUMN participants_json TEXT'); } catch { /* déjà présente */ }
try { db.exec('ALTER TABLE task ADD COLUMN prompt_changed_at TEXT'); } catch { /* déjà présente */ }
try { db.exec('ALTER TABLE task ADD COLUMN handed_to TEXT'); } catch { /* déjà présente */ }
try { db.exec('ALTER TABLE session_message ADD COLUMN etape TEXT'); } catch { /* déjà présente */ }
try { db.exec('ALTER TABLE task ADD COLUMN avis_at TEXT'); } catch { /* déjà présente */ }
try { db.exec('ALTER TABLE task ADD COLUMN avis_etape TEXT'); } catch { /* déjà présente */ }
try { db.exec('ALTER TABLE task ADD COLUMN avis_note TEXT'); } catch { /* déjà présente */ }
try { db.exec('ALTER TABLE session_message ADD COLUMN ia INTEGER NOT NULL DEFAULT 0'); } catch { /* déjà présente */ }
try { db.exec('ALTER TABLE session_message ADD COLUMN question TEXT'); } catch { /* déjà présente */ }
