'use strict';
/* CE QUI PEUT EXÉCUTER LE CODE D'UNE MERGE REQUEST SANS UN CLIC. Une vérification lance les commandes du projet sur
 * le code de la branche : c'est le code de son auteur qui tourne sur ce poste. Partie seule — à la découverte
 * (`app/lib/decouverte.js`) ou dans un pipeline à déclencheur automatique (`jobs/pipeline/noeuds/verification.js`) —,
 * elle suit UNE règle, ici, pour que les deux chemins ne divergent pas :
 *   — l'origine doit être SÛRE et LOCALE : `is_fork === 0`. Un fork porte le code de quelqu'un qui n'a pas accès au
 *     projet ; une origine inconnue (la forge n'a pas dit les projets source et cible) est refusée aussi ;
 *   — l'auteur : seules MES merge requests (reconnues par l'identifiant de forge), sauf choix explicite de
 *     « tous les auteurs » (`verif_auto_authors = 'all'`).
 * Ce qui est refusé garde le geste manuel : exécuter reste possible, en le voulant. */
const db = require('../db');
const { mrDeMoi } = require('./forge-identite');

/** Rend `null` (permis) ou la raison du refus : `fork`, `origine` (inconnue) ou `auteur`.
 *  @param {{ is_fork?: number|null, author?: string, author_username?: string, forge?: string, repo_id?: number }} mr
 *  @param {{ tousAuteurs?: boolean }} [opts] */
async function refusExecutionAuto(mr, { tousAuteurs = false } = {}) {
  if (!mr) return 'origine';
  if (mr.is_fork !== 0) return mr.is_fork ? 'fork' : 'origine';
  if (tousAuteurs) return null;
  // La forge de la MR décide de « qui je suis » : une ligne `mr` seule ne la porte pas, son dépôt si.
  const avecForge = mr.forge ? mr : { ...mr, forge: (db.prepare('SELECT forge FROM repo WHERE id = ?').get(Number(mr.repo_id)) || {}).forge };
  return (await mrDeMoi(avecForge)) === true ? null : 'auteur';
}

module.exports = { refusExecutionAuto };
