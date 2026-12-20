'use strict';
/* LA RÉTENTION DES DONNÉES PARTAGÉES, LOCALE (secu_action_plan.md, P5, `retention.categories`).
 *
 * Une donnée échue disparaît de la base de CE poste, pas du dépôt partagé : la suppression d'un seul effacerait chez
 * tous, quelle que soit leur propre rétention, et un collègue qui a encore la ligne la réexporterait. Le dépôt se
 * nettoie par l'outil d'administration (`scripts/retention-partagee.js`), qui pose des pierres tombales.
 *
 * Les chemins d'un élément échu sont RETENUS (`partage-filtre.marquerEchu`) : le balayage du store ne les retire pas
 * du dépôt, et l'import ne les fait pas revenir.
 */
const db = require('../db');
const politique = require('../core/politique');
const store = require('./store');
const filtre = require('./partage-filtre');

const JOUR_MS = 24 * 3600 * 1000;

const { PURGEABLES } = require('./categories');

const colonneDate = (table) => {
  const cols = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
  return ['created_at', 'updated_at', 'finished_at', 'started_at'].find((c) => cols.has(c)) || null;
};

/**
 * Retire de la base locale ce qui a dépassé sa durée. Rend `{ <table>: n }`, ou `null` sans la clé.
 * @param {{ maintenant?: number }} [o]
 */
function purger(o = {}) {
  const durees = politique.parametre('retention', 'categories');
  if (!durees) return null;
  const maintenant = o.maintenant || Date.now();
  const bilan = {};
  const ctx = store.contexte();
  for (const [cat, jours] of Object.entries(durees)) {
    const tables = PURGEABLES[cat];
    if (!tables) continue;
    const limite = new Date(maintenant - jours * JOUR_MS).toISOString();
    for (const table of tables) {
      const col = colonneDate(table);
      if (!col) continue;
      const lignes = db.prepare(`SELECT rowid AS r, * FROM ${table} WHERE ${col} IS NOT NULL AND ${col} < ?`).all(limite);
      if (!lignes.length) continue;
      db.transaction(() => {
        for (const row of lignes) {
          // Ses chemins sont retenus AVANT de partir : le balayage qui suit les laisse à l'équipe.
          try {
            if (store.partageable(table, row, ctx)) {
              for (const f of store.fichiersDe(table, row, ctx)) filtre.marquerEchu(f.chemin);
              for (const b of store.binairesDe(table, row, ctx)) filtre.marquerEchu(b.chemin);
            }
          } catch { /* une ligne sans fichier calculable n'en a pas dans le dépôt */ }
          db.prepare(`DELETE FROM ${table} WHERE rowid = ?`).run(row.r);
        }
      })();
      bilan[table] = lignes.length;
    }
  }
  return bilan;
}

module.exports = { purger, PURGEABLES };
