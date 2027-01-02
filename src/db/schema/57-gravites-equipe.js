'use strict';
/* LES PRÉCISIONS DE L'ÉQUIPE SUR LES GRAVITÉS (Réglages → Merge Request) : ajoutées à la définition livrée, données à la
 * review et au contrôleur. Vide : la définition livrée, seule. */
const db = require('../connexion');

try { db.exec("ALTER TABLE config ADD COLUMN review_severity_notes TEXT DEFAULT ''"); } catch { /* déjà présente */ }
