'use strict';
/* CRÉER UNE SESSION HORS DÉPÔT — l'écriture, sans HTTP. Deux appelants : la route (`POST /api/local-tasks`, le
   formulaire de Dev IA) et le nœud « Codage hors dépôt » d'un pipeline. Ce qui tient au formulaire seul — pièces
   jointes, handle de session fourni, chantier, connaissance — reste dans la route. */
const db = require('../db');
const identite = require('../core/identite');
const { t } = require('../core/i18n');
const localdirs = require('../data/localdirs');
const localgit = require('./localgit');

/* Les choix GIT d'une session hors dépôt, lus du corps. Un nom de branche vide = pas de git du tout :
   les autres cases n'ont alors rien à dire, on les ramène à zéro plutôt que de les garder armées. */
function lireGit(body, actuel = null) {
  const b = body || {};
  const branch = b.branch !== undefined ? String(b.branch || '').trim() : (actuel ? actuel.branch || '' : '');
  if (branch && !localgit.brancheValide(branch)) throw new Error(t('err.local.branch-invalid', { branch }));
  const pris = (k) => (b[k] !== undefined ? !!b[k] : !!(actuel && actuel[k]));
  const converge = !!branch && pris('converge_after');
  const mr = !!branch && (pris('create_mr') || converge);   // converger passe par la MR
  return {
    branch: branch || null,
    commit_message: b.commit_message !== undefined ? (String(b.commit_message || '').trim() || null)
      : (actuel ? actuel.commit_message || null : null),
    auto_push: branch && (pris('auto_push') || mr) ? 1 : 0,   // la MR lit la forge : il faut pousser
    create_mr: mr ? 1 : 0,
    converge_after: converge ? 1 : 0,
  };
}

/**
 * @param {{ prompt: string, dirs: string[], label?: string|null, ask_questions?: any, plan_first?: any, commune?: any, shared?: any,
 *   cliId?: number|null, cliName?: string|null, git: ReturnType<typeof lireGit>, chaine?: any, replays?: Map<string, string> }} c
 * @returns {{ id: number, lignes: Array<{ chemin: string, rowid: number }> }}
 */
function creerLocalTask(c) {
  const now = new Date().toISOString();
  const g = c.git, ch = c.chaine || { verify_chain: null, verify_chain_skill: null, verify_chain_scenario: null };
  const replays = c.replays || new Map();
  const id = Number(db.prepare(`INSERT INTO local_task (prompt, label, ask_questions, plan_first, commune, shared, cli_id, cli_name, status,
      branch, commit_message, auto_push, create_mr, converge_after, verify_chain, verify_chain_skill, verify_chain_scenario, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(c.prompt, c.label || null, c.ask_questions ? 1 : 0, c.plan_first ? 1 : 0, c.commune ? 1 : 0,
      c.shared ? 1 : 0, c.cliId || null, c.cliName || null,
      g.branch, g.commit_message, g.auto_push, g.create_mr, g.converge_after,
      ch.verify_chain, ch.verify_chain_skill, ch.verify_chain_scenario, now, now).lastInsertRowid);
  /* `path` reste à la chaîne vide : la colonne est `NOT NULL` depuis l'origine, et elle est
     GELÉE — le chemin vit désormais dans `local_dir_map`, sur le poste qui le connaît. */
  const ins = db.prepare(`INSERT INTO local_task_dir (task_id, path, dir_hash, dir_label, owner, status, updated_at, replay_sha)
    VALUES (?, '', ?, ?, ?, 'new', ?, ?)`);
  const moi = identite.nom() || null;
  const lignes = [];
  for (const p of [...new Set(c.dirs)]) {
    const { dir_hash: h, dir_label: lbl } = localdirs.declarer(p);
    lignes.push({ chemin: p, rowid: Number(ins.run(id, h, lbl, moi, now, replays.get(p) || null).lastInsertRowid) });
  }
  return { id, lignes };
}

module.exports = { lireGit, creerLocalTask };
