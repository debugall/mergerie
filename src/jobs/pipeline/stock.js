'use strict';
/* CE QUI EST ÉCRIT D'UN LANCEMENT, et rien d'autre : le lancement (`pipeline_run`), ses passages
   (`pipeline_run_node`), son journal. Le moteur (`moteur.js`) et les actions (`actions.js`) lisent et
   écrivent par ici ; aucune règle d'avancement ne vit dans ce module. */
const db = require('../../db');

const horloge = { maintenant: () => new Date() };
const iso = () => horloge.maintenant().toISOString();
const lireJson = (j, defaut) => { if (j == null || j === '') return defaut; try { return JSON.parse(j); } catch { return defaut; } };

const ATTENTE_VIDE = () => ({ arrivees: [], pauses: [], atoi: [] });
const COMPTEURS_VIDES = () => ({ emprunts: {}, accordes: {}, parcours: {} });

function decoderRun(r) {
  if (!r) return null;
  return {
    ...r,
    definition: lireJson(r.definition_json, { format: 1, formulaire: [], noeuds: [], fleches: [] }),
    entrees: lireJson(r.inputs_json, {}),
    compteurs: { ...COMPTEURS_VIDES(), ...lireJson(r.compteurs_json, {}) },
    attente: { ...ATTENTE_VIDE(), ...lireJson(r.attente_json, {}) },
    notifie: lireJson(r.notifie_json, {}),
    item: lireJson(r.item_json, null),
  };
}
const lireRun = (id) => decoderRun(db.prepare('SELECT * FROM pipeline_run WHERE id = ?').get(Number(id)));

function ecrireRun(id, patch) {
  const cols = { ...patch };
  for (const [k, col] of [['definition', 'definition_json'], ['compteurs', 'compteurs_json'], ['attente', 'attente_json'], ['notifie', 'notifie_json'], ['entrees', 'inputs_json']]) {
    if (k in cols) { cols[col] = JSON.stringify(cols[k]); delete cols[k]; }
  }
  const noms = Object.keys(cols);
  if (!noms.length) return;
  db.prepare(`UPDATE pipeline_run SET ${noms.map((k) => `${k} = @${k}`).join(', ')} WHERE id = @id`).run({ ...cols, id: Number(id) });
}

function decoderPassage(p) {
  if (!p) return null;
  const entrees = lireJson(p.inputs_json, {});
  return {
    ...p,
    cle: p.node_key,
    entrees: entrees.entrees || {},
    params: entrees.params || {},
    state: lireJson(p.state_json, null),
    sorties: lireJson(p.outputs_json, null),
    via: lireJson(p.via_json, []),
  };
}
const passages = (runId) => db.prepare('SELECT * FROM pipeline_run_node WHERE run_id = ? ORDER BY id').all(Number(runId)).map(decoderPassage);
const passage = (id) => decoderPassage(db.prepare('SELECT * FROM pipeline_run_node WHERE id = ?').get(Number(id)));
const actifs = (runId) => passages(runId).filter((p) => p.issue == null);
const nombrePassages = (runId) => db.prepare('SELECT COUNT(*) n FROM pipeline_run_node WHERE run_id = ?').get(Number(runId)).n;

function creerPassage({ runId, cle, tour, entrees, params, via, state = null, reprisDe = null }) {
  const info = db.prepare(`INSERT INTO pipeline_run_node (run_id, node_key, tour, inputs_json, state_json, via_json, repris_de, started_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(Number(runId), cle, tour, JSON.stringify({ entrees: entrees || {}, params: params || {} }),
    state == null ? null : JSON.stringify(state), JSON.stringify(via || []), reprisDe, iso());
  return Number(info.lastInsertRowid);
}
function ecrirePassage(id, patch) {
  const cols = { ...patch };
  if ('state' in cols) { cols.state_json = cols.state == null ? null : JSON.stringify(cols.state); delete cols.state; }
  if ('sorties' in cols) { cols.outputs_json = cols.sorties == null ? null : JSON.stringify(cols.sorties); delete cols.sorties; }
  const noms = Object.keys(cols);
  if (!noms.length) return;
  db.prepare(`UPDATE pipeline_run_node SET ${noms.map((k) => `${k} = @${k}`).join(', ')} WHERE id = @id`).run({ ...cols, id: Number(id) });
}
/* Le dernier passage TERMINÉ de chaque nœud (issue réelle : ni rejoué, ni arrêté). */
function derniersFinis(runId) {
  const par = new Map();
  for (const p of passages(runId)) {
    if (p.issue == null || String(p.issue).startsWith('_')) continue;
    par.set(p.cle, p);
  }
  return par;
}
const dernierTour = (runId, cle) => (db.prepare('SELECT MAX(tour) t FROM pipeline_run_node WHERE run_id = ? AND node_key = ?').get(Number(runId), cle).t || 0);

function journal(runId, cle, tour, texte, pipelineUid = null) {
  db.prepare('INSERT INTO pipeline_run_log (run_id, pipeline_uid, node_key, tour, at, texte) VALUES (?, ?, ?, ?, ?, ?)')
    .run(runId == null ? null : Number(runId), pipelineUid, cle || null, tour || null, iso(), String(texte).slice(0, 4000));
}
const lireJournal = (runId) => db.prepare('SELECT id, node_key, tour, at, texte FROM pipeline_run_log WHERE run_id = ? ORDER BY id').all(Number(runId));

/* Les lancements qui ne sont ni terminés ni arrêtés. */
const ouverts = () => db.prepare('SELECT id FROM pipeline_run WHERE finished_at IS NULL AND stopped_at IS NULL ORDER BY id').all().map((r) => r.id);
const nonTermines = (uid) => db.prepare('SELECT id FROM pipeline_run WHERE pipeline_uid = ? AND finished_at IS NULL ORDER BY id').all(uid).map((r) => r.id);

/* Marquer un job comme appartenant à un lancement : c'est par là que la fin du job retrouve le lancement. */
function marquerJob(jobId, runId) {
  if (!jobId) return;
  try { db.prepare('UPDATE job SET pipeline_run_id = ? WHERE id = ?').run(Number(runId), Number(jobId)); } catch { /* le lien est un confort */ }
}
const marquerObjet = (table, id, runId) => {
  if (!['task', 'verification', 'convergence_run'].includes(table) || !id) return;
  try { db.prepare(`UPDATE ${table} SET pipeline_run_id = ? WHERE id = ?`).run(Number(runId), Number(id)); } catch { /* idem */ }
};

module.exports = {
  horloge, iso, lireJson, ATTENTE_VIDE, COMPTEURS_VIDES,
  lireRun, ecrireRun, passages, passage, actifs, nombrePassages, creerPassage, ecrirePassage, derniersFinis, dernierTour,
  journal, lireJournal, ouverts, nonTermines, marquerJob, marquerObjet,
};
