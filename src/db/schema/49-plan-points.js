'use strict';
/* LES POINTS D'UN PLAN DE TICKETS, VALIDÉS UN À UN. Le plan propose un ordre ; le développeur le lit et VALIDE les
   points au fur et à mesure. Un point validé est FIGÉ : son texte et ses prérequis sont gardés ici (`frozen_json`) et
   remis à chaque nouvelle version, quoi que l'agent ait rendu. Il peut ensuite être lancé (une session de codage,
   retenue dans `jira_plan_item_session`), passé à « traité » à la main, et recevoir un résultat écrit ou déposé
   (`jira_plan_item_result`) que le suivi suivant donne à l'agent. Un ticket à créer peut être relié après coup à un
   ticket Jira existant (`jira_key`). De poste, comme le plan. */
const db = require('../connexion');

db.exec(`CREATE TABLE IF NOT EXISTS jira_plan_item (
  id INTEGER PRIMARY KEY,
  plan_id INTEGER NOT NULL REFERENCES jira_plan(id) ON DELETE CASCADE,
  ref TEXT NOT NULL,                       -- la clé Jira, ou NOUVEAU-n
  state TEXT NOT NULL DEFAULT 'proposed' CHECK (state IN ('proposed','validated','done')),
  frozen_json TEXT,                        -- { raison, apres, nouveau, titre, markdown, complement } au moment de la validation
  jira_key TEXT,                           -- un ticket à créer relié à un ticket Jira existant
  jira_summary TEXT,
  jira_url TEXT,
  state_by TEXT,
  state_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (plan_id, ref)
)`);
db.exec(`CREATE TABLE IF NOT EXISTS jira_plan_item_session (
  id INTEGER PRIMARY KEY,
  plan_id INTEGER NOT NULL REFERENCES jira_plan(id) ON DELETE CASCADE,
  ref TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('task','local_task')),
  session_id INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (plan_id, ref, kind, session_id)
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_jira_plan_item_session ON jira_plan_item_session(kind, session_id)');
db.exec(`CREATE TABLE IF NOT EXISTS jira_plan_item_result (
  id INTEGER PRIMARY KEY,
  plan_id INTEGER NOT NULL REFERENCES jira_plan(id) ON DELETE CASCADE,
  ref TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  file_path TEXT,
  file_name TEXT,
  file_mime TEXT,
  author TEXT,
  created_at TEXT NOT NULL
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_jira_plan_item_result ON jira_plan_item_result(plan_id, ref)');
