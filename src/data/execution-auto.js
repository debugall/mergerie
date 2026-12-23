'use strict';
/* CE QUI PEUT EXÉCUTER LE CODE D'UNE MERGE REQUEST SANS UN CLIC. Une vérification lance les commandes du projet sur
 * le code de la branche : c'est le code de son auteur qui tourne sur ce poste. Partie seule — à la découverte
 * (`app/lib/decouverte.js`) ou dans un pipeline à déclencheur automatique (`jobs/pipeline/noeuds/verification.js`) —,
 * elle suit UNE règle, ici, pour que les deux chemins ne divergent pas :
 *   — l'origine doit être SÛRE et LOCALE : `is_fork === 0`. Un fork porte le code de quelqu'un qui n'a pas accès au
 *     projet ; une origine inconnue (la forge n'a pas dit les projets source et cible) est refusée aussi ;
 *   — l'auteur : seules MES merge requests (reconnues par l'identifiant de forge), sauf choix explicite de
 *     « tous les auteurs » (`verif_auto_authors = 'all'`) — et ce choix ne compte que s'il est APPROUVÉ sur ce
 *     poste : arrivé par la synchro sans être vu ici, il ne vaut rien (la règle des automatismes, `approbation`).
 * Ce qui est refusé garde le geste manuel : exécuter reste possible, en le voulant. */
const db = require('../db');
const configModule = require('./config');
const approbation = require('./approbation');
const { mrDeMoi } = require('./forge-identite');

/** « Tous les auteurs » choisi ET approuvé sur ce poste. */
const tousAuteursApprouve = () => configModule.getConfig().verif_auto_authors === 'all'
  && approbation.configApprouvee(configModule.configBrute());

/** Rend `null` (permis) ou la raison du refus : `fork`, `origine` (inconnue) ou `auteur`.
 *  @param {{ is_fork?: number|null, author?: string, author_username?: string, forge?: string, repo_id?: number }} mr */
async function refusExecutionAuto(mr) {
  if (!mr) return 'origine';
  if (mr.is_fork !== 0) return mr.is_fork ? 'fork' : 'origine';
  if (tousAuteursApprouve()) return null;
  // La forge de la MR décide de « qui je suis » : une ligne `mr` seule ne la porte pas, son dépôt si.
  const avecForge = mr.forge ? mr : { ...mr, forge: (db.prepare('SELECT forge FROM repo WHERE id = ?').get(Number(mr.repo_id)) || {}).forge };
  return (await mrDeMoi(avecForge)) === true ? null : 'auteur';
}

/* TOUTES les merge requests qu'un élément de périmètre peut désigner — pas seulement la plus récente : par son id,
   son iid, sa branche source (fermées comprises : une branche homonyme d'une MR de fork ne la « blanchit » pas) et
   le commit vérifié. Fermé par défaut : une seule refusée suffit à refuser l'élément. */
function mrsDuPerimetre(p) {
  if (!p || !p.repo_id) return [];
  const par = new Map();
  const ajouter = (lignes) => { for (const m of lignes) par.set(m.id, m); };
  if (p.mr_id) ajouter(db.prepare('SELECT * FROM mr WHERE id = ?').all(Number(p.mr_id)));
  if (p.mr_iid) ajouter(db.prepare('SELECT * FROM mr WHERE repo_id = ? AND iid = ?').all(p.repo_id, p.mr_iid));
  if (p.head) ajouter(db.prepare('SELECT * FROM mr WHERE repo_id = ? AND source_branch = ?').all(p.repo_id, p.head));
  if (p.head_sha && /^[0-9a-f]{7,40}$/i.test(String(p.head_sha))) {
    ajouter(db.prepare('SELECT * FROM mr WHERE repo_id = ? AND (current_sha = ? OR head_sha = ?)').all(p.repo_id, p.head_sha, p.head_sha));
  }
  return [...par.values()];
}

/** Le premier refus parmi les éléments d'un ou plusieurs périmètres : `{ mr, raison }`, ou `null`. Un élément qui ne
 *  désigne aucune merge request est une branche du dépôt lui-même (poussée par qui y a droit) : il passe. */
async function refusPerimetreAuto(perimetres) {
  for (const p of perimetres.flat()) {
    const mrs = mrsDuPerimetre(p);
    // Une MR NOMMÉE (id, iid) mais introuvable : on ne sait pas d'où vient ce code — refusé.
    const nommee = (p.mr_id && !mrs.some((m) => m.id === Number(p.mr_id))) || (p.mr_iid && !mrs.some((m) => Number(m.iid) === Number(p.mr_iid)));
    if (nommee) return { mr: { iid: p.mr_iid || '?', repo_id: p.repo_id }, raison: 'origine' };
    for (const mr of mrs) {
      // eslint-disable-next-line no-await-in-loop
      const raison = await refusExecutionAuto(mr);
      if (raison) return { mr, raison };
    }
  }
  return null;
}

module.exports = { refusExecutionAuto, refusPerimetreAuto, mrsDuPerimetre, tousAuteursApprouve };
