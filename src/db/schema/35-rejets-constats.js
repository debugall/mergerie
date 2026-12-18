'use strict';
/* LES CONSTATS REJETÉS À LA MAIN sur une merge request (« Rejeter », raison obligatoire).
 *
 * Un faux positif que le contrôle des constats n'a pas réfuté revenait à chaque re-review, entrait dans
 * « Corriger » et faisait tourner Converger sur du code qui n'avait pas à changer. Seule une MR de chantier
 * pouvait l'écarter (par une décision du chantier) : cette table vaut pour TOUTE merge request.
 *
 * Désigné par (empreinte, fichier) — l'empreinte est le titre normalisé, d'où la consigne aussi passée aux
 * prompts : une reformulation du titre ne doit pas suffire à le faire revenir. PARTAGÉ avec la MR, dans son
 * fichier (liste `finding_rejections`, comme les commentaires postés) : un rejet vaut pour toute l'équipe.
 * Ni note réécrite, ni contrôle touché : la review suivante ne reçoit plus le constat, sa note en tiendra compte. */
const db = require('../connexion');

db.exec(`CREATE TABLE IF NOT EXISTS finding_rejection (
  id INTEGER PRIMARY KEY,
  uid TEXT UNIQUE,
  mr_id INTEGER NOT NULL REFERENCES mr(id) ON DELETE CASCADE,
  fingerprint TEXT NOT NULL,
  file TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL,
  author TEXT,
  created_at TEXT NOT NULL
)`);
/* PAS DE CONTRAINTE UNIQUE sur (MR, empreinte, fichier) : deux postes peuvent rejeter le même constat avant de se
   synchroniser, et l'import ligne à ligne (par uid) échouerait sur le second. Le doublon est inoffensif ; un
   rejet fait ICI met à jour la ligne existante (`review/rejets.js`). */
db.exec('CREATE INDEX IF NOT EXISTS idx_finding_rejection_mr ON finding_rejection(mr_id)');
