'use strict';
/* LES REQUÊTES PRÉPARÉES, GARDÉES. `db.prepare(sql)` compile le SQL à chaque appel, et l'application l'appelle dans ses
   boucles : `/api/tasks` recompilait les mêmes requêtes pour chaque session (sa configuration, ses projets), un tiers
   de son temps sur une grosse liste. Un même texte rend désormais la même requête compilée.

   Trois précautions, parce qu'une requête partagée garde ce qu'on lui a fait :
   - ses modes (`pluck`, `raw`, `expand`) sont remis à zéro à chaque remise, sinon un appelant hériterait du mode d'un autre ;
   - une requête encore en cours de lecture (`iterate`) n'est pas resservie : l'appelant en reçoit une neuve ;
   - la mémoire est bornée (les plus anciennes sortent), car un SQL qui porte ses valeurs dans son texte ne se répète pas.
   Posé APRÈS les migrations : rien de ce qui a été compilé ne précède un changement de schéma de démarrage. */
const PLAFOND = 1000;

function memoriserRequetes(db) {
  const preparer = db.prepare.bind(db);
  const memoire = new Map();
  db.prepare = (sql) => {
    let s = memoire.get(sql);
    if (s) {
      if (s.busy) return preparer(sql);
      memoire.delete(sql); memoire.set(sql, s);      // la plus récente en dernier
      if (s.reader) { s.pluck(false); s.raw(false); s.expand(false); }
      return s;
    }
    s = preparer(sql);
    memoire.set(sql, s);
    if (memoire.size > PLAFOND) memoire.delete(memoire.keys().next().value);
    return s;
  };
  db.oublierRequetes = () => memoire.clear();
  return db;
}

module.exports = { memoriserRequetes, PLAFOND };
