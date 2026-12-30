'use strict';
/* LES FICHIERS ET LES DÉPÔTS LOCAUX D'UN CHANTIER (tranche 47).
 *
 * FICHIERS — des documents déposés dans le chantier : on les ouvre depuis sa page, on les coche pour les joindre
 * à une question, à une session ou à un plan lancés depuis lui. Le binaire reste sur ce poste ; « Partager » se
 * coche FICHIER PAR FICHIER, et ne vaut que si le chantier lui-même est partagé (`store-registry`). Le nom
 * d'origine ne sert qu'à l'affichage : le fichier écrit sur disque porte l'uid de sa ligne.
 *
 * DÉPÔTS LOCAUX — des projets d'un répertoire local de ce poste, proposés déjà choisis à la création d'une
 * session « Codage sur dépôt local » depuis le chantier. Rien d'autre : aucun rattachement automatique. */

const fs = require('fs');
const path = require('path');
const db = require('../db');
const { ulid } = require('../core/ulid');
const { t } = require('../core/i18n');
const { DATA_DIR, ensureDir } = require('../core/paths');
const identite = require('../core/identite');
const localrepos = require('../git/localrepos');
const store = require('../data/store');

const MAX_FICHIERS = 50;
const MAX_LOCAUX = 20;
const maintenant = () => new Date().toISOString();
function erreur(cle, params, status = 400) {
  const e = new Error(t(cle, params));
  e.status = status;
  return e;
}
const chantier = (uid) => {
  const w = db.prepare('SELECT uid, shared FROM workspace WHERE uid = ?').get(String(uid || ''));
  if (!w) throw erreur('err.chantier.introuvable', {}, 404);
  return w;
};
/* L'uid d'un chantier peut venir du dépôt de l'équipe (un chantier reçu) : il devient un nom de dossier, donc rien
   d'autre qu'un identifiant — jamais un chemin. */
const dossierDe = (uid) => {
  if (!/^[0-9A-Za-z_-]{1,64}$/.test(String(uid))) throw erreur('err.chantier.introuvable', {}, 404);
  return path.join(DATA_DIR, 'chantiers', String(uid));
};

/* ---------- Fichiers ---------- */

const vue = (r) => ({
  uid: r.uid, name: r.name, mime: r.mime || null, size: r.size || 0, shared: !!r.shared,
  added_by: r.added_by || null, created_at: r.created_at,
  // Reçu de l'équipe sans son binaire, ou effacé du disque : la ligne le dit plutôt que d'ouvrir une page vide.
  present: fs.existsSync(r.path),
});
const lister = (uid) => db.prepare('SELECT * FROM workspace_file WHERE workspace_uid = ? ORDER BY created_at, uid').all(String(uid || '')).map(vue);

/** Dépose un fichier déjà décodé et borné par la route (`{ buf, ext, nom, mime }`, voir `app/lib/pieces`). */
function ajouter(uid, piece, { shared = false } = {}) {
  const w = chantier(uid);
  const n = db.prepare('SELECT COUNT(*) c FROM workspace_file WHERE workspace_uid = ?').get(w.uid).c;
  if (n >= MAX_FICHIERS) throw erreur('err.chantier.fichiers-max', { n: MAX_FICHIERS });
  const fuid = ulid();
  const chemin = path.join(ensureDir(dossierDe(w.uid)), `${fuid}.${piece.ext}`);
  fs.writeFileSync(chemin, piece.buf);
  const quand = maintenant();
  db.prepare(`INSERT INTO workspace_file (uid, workspace_uid, path, name, mime, size, shared, added_by, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(fuid, w.uid, chemin, String(piece.nom).slice(0, 200), piece.mime || null, piece.buf.length, shared ? 1 : 0, identite.nom() || null, quand, quand);
  return vue(db.prepare('SELECT * FROM workspace_file WHERE uid = ?').get(fuid));
}
const ligne = (fuid) => {
  const r = db.prepare('SELECT * FROM workspace_file WHERE uid = ?').get(String(fuid || ''));
  if (!r) throw erreur('err.chantier.fichier-introuvable', {}, 404);
  return r;
};
/** « Partager » d'UN fichier. Décoché, il sort du dépôt de l'équipe : les collègues ne l'ont plus, il reste ici. */
function partager(fuid, shared) {
  const r = ligne(fuid);
  db.prepare('UPDATE workspace_file SET shared = ?, updated_at = ? WHERE uid = ?').run(shared ? 1 : 0, maintenant(), r.uid);
  return vue(ligne(r.uid));
}
/** Retiré pour de bon : la ligne et le binaire de ce poste (et, s'il était partagé, son double dans le dépôt). */
function retirer(fuid) {
  const r = ligne(fuid);
  /* Par le store : le balayage ne reconnaît que les fiches `.json`, le double du binaire dans le dépôt de
     l'équipe resterait orphelin. */
  store.supprimer('workspace_file', db.prepare('SELECT rowid id FROM workspace_file WHERE uid = ?').get(r.uid).id);
  try { fs.rmSync(r.path, { force: true }); } catch { /* déjà parti */ }
  return true;
}
/** Tout ce qu'un chantier supprimé laisse : ses lignes, son dossier, ses dépôts locaux. */
function oublierChantier(uid) {
  for (const f of db.prepare('SELECT rowid id FROM workspace_file WHERE workspace_uid = ?').all(String(uid))) store.supprimer('workspace_file', f.id);
  db.prepare('DELETE FROM workspace_local_dir WHERE workspace_uid = ?').run(String(uid));
  try { fs.rmSync(dossierDe(uid), { recursive: true, force: true }); } catch { /* rien à retirer, ou un uid qui n'est pas un nom de dossier */ }
}
/** Le chantier se partage ou cesse de l'être : ses fichiers cochés suivent (rien ne les a touchés, on les met dans la file). */
function suivrePartage(uid) {
  db.prepare("INSERT INTO store_sale (tbl, rid) SELECT 'workspace_file', rowid FROM workspace_file WHERE workspace_uid = ?").run(String(uid));
}
/** Le fichier à servir : `{ path, name, mime }`, ou null s'il n'est pas (ou plus) sur ce poste. */
function aServir(uid, fuid) {
  const r = db.prepare('SELECT * FROM workspace_file WHERE uid = ? AND workspace_uid = ?').get(String(fuid || ''), String(uid || ''));
  return r && fs.existsSync(r.path) ? { path: r.path, name: r.name, mime: r.mime } : null;
}

/* ---------- Dépôts locaux ---------- */

/** Les dépôts locaux du chantier, avec leur répertoire tel que ce poste le connaît (`absent` s'il a été retiré). */
function listerLocaux(uid) {
  const racines = new Map(localrepos.roots().map((r) => [r.id, r]));
  return db.prepare('SELECT root_id, name, added_at FROM workspace_local_dir WHERE workspace_uid = ? ORDER BY added_at, name').all(String(uid || ''))
    .map((d) => {
      const r = racines.get(d.root_id);
      return { root_id: d.root_id, name: d.name, root: r ? (r.label || r.path) : null, absent: !r };
    });
}
function ajouterLocal(uid, { root_id: rootId, name } = {}) {
  const w = chantier(uid);
  const nom = String(name || '').trim();
  const id = Number(rootId);
  let projets;
  try { projets = localrepos.projects(id); } catch { projets = null; }
  if (!projets || !projets.some((p) => p.name === nom)) throw erreur('err.chantier.local-inconnu');
  const n = db.prepare('SELECT COUNT(*) c FROM workspace_local_dir WHERE workspace_uid = ?').get(w.uid).c;
  if (n >= MAX_LOCAUX) throw erreur('err.chantier.locaux-max', { n: MAX_LOCAUX });
  db.prepare('INSERT OR IGNORE INTO workspace_local_dir (workspace_uid, root_id, name, added_at) VALUES (?,?,?,?)').run(w.uid, id, nom, maintenant());
  return listerLocaux(w.uid);
}
function retirerLocal(uid, { root_id: rootId, name } = {}) {
  const w = chantier(uid);
  db.prepare('DELETE FROM workspace_local_dir WHERE workspace_uid = ? AND root_id = ? AND name = ?').run(w.uid, Number(rootId), String(name || ''));
  return listerLocaux(w.uid);
}

module.exports = { MAX_FICHIERS, lister, ajouter, partager, retirer, oublierChantier, suivrePartage, aServir, listerLocaux, ajouterLocal, retirerLocal };
