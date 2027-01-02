'use strict';
/* DÉSIGNER UN DÉPÔT ET UN VÉRIFICATEUR PAR LEUR CLÉ NATURELLE. Dans un document de pipeline, un dépôt
   s'écrit `forge:projet` (`gitlab:grp/app`) et un vérificateur par son nom : un export reste lisible sur un
   autre poste. Les ids sont résolus au lancement. */
const db = require('../../db');
const { t } = require('../../core/i18n');
const path = require('node:path');
const localrepos = require('../../git/localrepos');
const { REF_SURE } = require('./valeurs');

const cleDepot = (repo) => `${repo.forge || 'gitlab'}:${repo.project}`;
function depotParCle(cle) {
  if (cle == null) return null;
  if (typeof cle === 'number' || /^\d+$/.test(String(cle))) return db.prepare('SELECT * FROM repo WHERE id = ?').get(Number(cle)) || null;
  const s = String(cle);
  const i = s.indexOf(':');
  if (i > 0) {
    const r = db.prepare('SELECT * FROM repo WHERE COALESCE(forge, \'gitlab\') = ? AND project = ?').get(s.slice(0, i), s.slice(i + 1));
    if (r) return r;
  }
  return db.prepare('SELECT * FROM repo WHERE project = ?').get(s) || null;
}
const verificateurParNom = (nom) => (typeof nom === 'number' || /^\d+$/.test(String(nom))
  ? db.prepare('SELECT * FROM verifier WHERE id = ?').get(Number(nom))
  : db.prepare('SELECT * FROM verifier WHERE name = ?').get(String(nom))) || null;

/* Un vérificateur tel que l'export le livre (`verificateurs.json`, export-pipeline.md § 10) : son nom, ses
   commandes dans l'ordre, son délai, s'il rejoue la base. Les dépôts : `*` — il tourne sur tout le périmètre, comme
   ici ; une commande « globale » devient une commande comme les autres. `null` : inconnu de ce poste. */
function verificateurExporte(nom) {
  const v = verificateurParNom(nom);
  if (!v) return null;
  const commandes = db.prepare('SELECT command FROM verifier_command WHERE verifier_id = ? ORDER BY position').all(v.id).map((c) => String(c.command || '').trim()).filter(Boolean);
  if (!commandes.length && String(v.command || '').trim()) commandes.push(String(v.command).trim());
  // Les NOMS de ses variables partent (`env` : le programme les rend à ses commandes, valeurs dans son .env), jamais les valeurs.
  let env = [];
  try { env = JSON.parse(v.env_keys || '[]'); } catch { env = []; }
  env = [...new Set((Array.isArray(env) ? env : []).map(String).filter((k) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k)))];
  return { nom: v.name, depots: ['*'], commandes, delai_s: Number(v.timeout_s) > 0 ? Number(v.timeout_s) : 900, rejouer_sur_base: !!v.run_base, ...(env.length ? { env } : {}) };
}

/* Une saisie de dépôts — [{ depot | repo_id, base, head }] — devient un périmètre :
   [{ repo_id, base, head, head_sha: null }]. Un dépôt inconnu, deux fois le même, une ref douteuse : refus. */
function perimetreDepuis(saisie, { exigerHead = false } = {}) {
  const out = [];
  const vus = new Set();
  for (const x of Array.isArray(saisie) ? saisie : []) {
    const repo = depotParCle(x.repo_id != null ? x.repo_id : x.depot);
    if (!repo) throw new Error(t('pl.err.depot-inconnu', { depot: String(x.depot || x.repo_id || '?') }));
    if (vus.has(repo.id)) throw new Error(t('pl.err.depot-deux-fois', { depot: repo.project }));
    vus.add(repo.id);
    const base = String(x.base || '').trim() || null;
    const head = String(x.head || '').trim() || null;
    for (const ref of [base, head]) if (ref && !REF_SURE.test(ref)) throw new Error(t('pl.err.ref-refusee', { ref }));
    if (exigerHead && !head) throw new Error(t('pl.err.branche-requise', { depot: repo.project }));
    out.push({ repo_id: repo.id, base, head, head_sha: x.head_sha || null,
      ...(x.mr_iid ? { mr_iid: x.mr_iid, mr_url: x.mr_url || null } : {}), ...(x.mr_id ? { mr_id: x.mr_id } : {}) });
  }
  return out;
}
/* Le périmètre d'une merge request connue de Mergerie. */
function perimetreDeMr(mrId) {
  const mr = db.prepare('SELECT * FROM mr WHERE id = ?').get(Number(mrId));
  if (!mr) throw new Error(t('pl.err.mr-inconnue', { id: String(mrId) }));
  return [{ repo_id: mr.repo_id, base: mr.target_branch, head: mr.source_branch, head_sha: mr.current_sha || mr.head_sha || null, mr_iid: mr.iid, mr_url: mr.web_url || null, mr_id: mr.id }];
}
/* La ligne `mr` d'un élément de périmètre : par son id, sinon par dépôt + iid, sinon par branche. */
function mrDe(p) {
  if (!p) return null;
  if (p.mr_id) { const m = db.prepare('SELECT * FROM mr WHERE id = ?').get(Number(p.mr_id)); if (m) return m; }
  if (p.mr_iid) { const m = db.prepare('SELECT * FROM mr WHERE repo_id = ? AND iid = ?').get(p.repo_id, p.mr_iid); if (m) return m; }
  if (p.head) return db.prepare('SELECT * FROM mr WHERE repo_id = ? AND source_branch = ? AND (closed_seen IS NULL OR closed_seen = 0) ORDER BY id DESC LIMIT 1').get(p.repo_id, p.head) || null;
  return null;
}
const depot = (id) => db.prepare('SELECT * FROM repo WHERE id = ?').get(Number(id)) || null;

/* LES BRANCHES D'UN ÉLÉMENT DE PÉRIMÈTRE SONT-ELLES CELLES DU DÉPÔT ? Un élément né d'une merge request porte le NOM
   de sa branche source ; venue d'un fork, cette branche vit ailleurs, et son nom peut être celui d'une branche du
   dépôt (`main`). La résoudre en `origin/<nom>` ferait merger — et pousser — dans une branche que personne n'a
   désignée. Sûr : pas de merge request (les branches ont été choisies), ou une merge request d'origine locale
   CONNUE (`is_fork === 0`, la même règle que l'exécution automatique). Origine inconnue : refusé. */
function branchesDuDepot(p) {
  if (!p || (!p.mr_id && !p.mr_iid)) return true;
  const mr = mrDe(p);
  return !!mr && mr.is_fork === 0;
}

/* LES DOSSIERS D'UN « CODAGE HORS DÉPÔT » : un chemin absolu de CE poste, accepté seulement s'il est un projet d'un
   répertoire local déclaré (Réglages → Dépôts) — un dessin importé ou partagé ne fait pas travailler un agent
   n'importe où sur le disque. `chemin résolu -> libellé`. */
function projetsDuPoste() {
  const m = new Map();
  for (const r of localrepos.roots()) {
    let liste = [];
    try { liste = localrepos.projects(r.id); } catch { /* répertoire illisible : aucun projet */ }
    for (const p of liste) m.set(path.resolve(p.path), `${r.label || path.basename(r.path)}/${p.name}`);
  }
  return m;
}
const dossierConnu = (chemin) => typeof chemin === 'string' && !!chemin.trim() && projetsDuPoste().has(path.resolve(chemin.trim()));

module.exports = { cleDepot, depotParCle, verificateurParNom, verificateurExporte, perimetreDepuis, perimetreDeMr, mrDe, depot, branchesDuDepot, projetsDuPoste, dossierConnu };
