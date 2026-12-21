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

const colonnes = (table) => new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
/* L'âge d'une ligne : sa DERNIÈRE activité (fin, mise à jour), pas sa création — une session reprise hier n'échoit pas. */
const ageDe = (cols) => {
  const c = ['finished_at', 'updated_at', 'created_at', 'started_at'].filter((x) => cols.has(x));
  if (!c.length) return null;
  return c.length === 1 ? c[0] : `COALESCE(${c.join(', ')})`;
};

/* LES DONNÉES VIVANTES NE S'EFFACENT PAS (revue) : un travail en cours, en file, en attente d'une réponse ou commité
   sans être poussé, ce qui en dépend (passes, pièces jointes), et les rapports d'une MR encore ouverte. */
const VIVANTS = "('running', 'queued', 'needs_input', 'committed')";
/* Le parent de chaque portée de passe ou de pièce jointe : une session hors dépôt ou une question vivante garde les
   siennes comme une session de dépôt (revue). */
const PARENT = { task: 'task', local: 'local_task', ask: 'question' };
const vivantDe = (colonne) => Object.entries(PARENT)
  .map(([s, t]) => `(scope ${s === 'task' ? "LIKE 'task%'" : `= '${s}'`} AND ${colonne} IN (SELECT id FROM ${t} WHERE status IN ${VIVANTS}))`)
  .join(' OR ');
const MR_OUVERTE = "SELECT id FROM mr WHERE NOT (status = 'done' OR closed_seen = 1 OR merged_at IS NOT NULL)";
function epargne(table, cols) {
  const c = [];
  if (cols.has('status')) c.push(`COALESCE(status, '') NOT IN ${VIVANTS}`);
  if (table === 'agent_pass') c.push(`NOT (${vivantDe('task_id')})`);
  if (table === 'piece_jointe') c.push(`NOT (${vivantDe('owner_id')})`);
  if (cols.has('mr_id') && (table === 'review' || table === 'review_version')) c.push(`mr_id NOT IN (${MR_OUVERTE})`);
  return c.length ? ` AND ${c.join(' AND ')}` : '';
}

const LOT = 500;

/**
 * Retire de la base locale ce qui a dépassé sa durée. Rend `{ <table>: n }`, ou `null` sans la clé.
 * Par lots (identifiants seuls, puis chaque ligne lue au moment de la retirer) : jamais toute la partie échue en
 * mémoire, jamais une seule transaction qui tiendrait l'écrivain SQLite pendant toute la passe.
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
      const cols = colonnes(table);
      const age = ageDe(cols);
      if (!age) continue;
      const sel = db.prepare(`SELECT rowid AS r FROM ${table} WHERE ${age} IS NOT NULL AND ${age} < ?${epargne(table, cols)} LIMIT ${LOT}`);
      const lire = db.prepare(`SELECT * FROM ${table} WHERE rowid = ?`);
      const del = db.prepare(`DELETE FROM ${table} WHERE rowid = ?`);
      let n = 0;
      for (let lot = sel.all(limite); lot.length; lot = sel.all(limite)) {
        db.transaction(() => {
          for (const { r } of lot) {
            const row = lire.get(r);
            // Ses chemins sont retenus AVANT de partir : le balayage qui suit les laisse à l'équipe.
            try {
              if (row && store.partageable(table, row, ctx)) {
                for (const f of store.fichiersDe(table, row, ctx)) filtre.marquerEchu(f.chemin);
                for (const b of store.binairesDe(table, row, ctx)) filtre.marquerEchu(b.chemin);
              }
            } catch { /* une ligne sans fichier calculable n'en a pas dans le dépôt */ }
            del.run(r);
          }
        })();
        n += lot.length;
      }
      if (n) bilan[table] = n;
    }
  }
  return bilan;
}

module.exports = { purger, PURGEABLES };
