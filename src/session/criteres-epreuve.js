'use strict';
/* LE PONT ENTRE LES CRITÈRES ET L'ÉPREUVE DU VÉRIFICATEUR (second lot). Quand le lecteur final dit « ce critère est
 * prouvé par ce test », Mergerie casse la ligne qui réalise le critère (sa LIGNE D'APPUI, citée par le lecteur) et
 * regarde si CE test échoue. Il attrape le test écrit pour cocher la case : celui qui passe, mais ne surveille rien.
 *
 * Seulement les critères retenus « tenu, prouvé » en mode `test`, avec une ligne d'appui. Une épreuve CIBLÉE par merge
 * request (`verify/epreuve.creer(…, { cibles })`) : le contrôle mécanique, le worktree jetable, le témoin et les
 * protections sont ceux de l'épreuve, et son plafond s'applique. Le résultat se lit ensuite critère par critère
 * (`criteres-faits.retenusDe`, `criteres-pur.ponter`) : il ne fait que rétrograder ou ajouter une mention. Manuel,
 * comme l'épreuve ; absent quand l'épreuve est coupée sur ce poste. */

const db = require('../db');
const git = require('../git/git');
const epreuve = require('../verify/epreuve');
const epreuvePur = require('../verify/epreuve-pur');
const { getConfig } = require('../data/config');
const criteres = require('./criteres');
const faits = require('./criteres-faits');

const parse = (j, d) => { try { return j ? JSON.parse(j) : d; } catch { return d; } };

/* Les critères concernés d'une lecture : « tenu, prouvé » en mode `test`, avec une ligne d'appui, rangés par dépôt. Un
   critère sans dépôt, dans une session à un seul projet, appartient à ce projet ; à plusieurs, il n'est pas éprouvable
   (sa ligne d'appui ne dit pas où chercher). */
function concernes(x) {
  const p = criteres.P(x);
  const b = faits.bilanSession(p);
  if (!b || !b.lecture || b.lecture.statut !== 'done' || b.lecture.stale || !b.retenus) return { b, parDepot: new Map(), sansAppui: [] };
  const projets = criteres.tetesCourantes(p);
  const parDepot = new Map();
  const sansAppui = [];
  for (const c of b.criteres) {
    /* Le verdict AVANT l'épreuve (`avant`) : un critère redescendu par une cassure non vue reste éprouvable — sinon,
       sa ligne une fois écartée, il ne repasserait jamais l'épreuve. */
    const lu = b.retenus.get(c.cid);
    const r = lu && lu.avant ? { ...lu.avant, lu: lu.lu } : lu;
    if (c.proof_mode !== 'test' || !r || r.retenu !== 'held' || r.force !== 'proven') continue;
    if (!r.lu || !r.lu.appui) { sansAppui.push(c.cid); continue; }
    const repoId = c.repo_id || (projets.length === 1 ? projets[0].repo_id : null);
    if (!repoId) { sansAppui.push(c.cid); continue; }
    if (!parDepot.has(repoId)) parDepot.set(repoId, []);
    parDepot.get(repoId).push({ cid: c.cid, file: r.lu.appui.file, line: r.lu.appui.line, test: String(r.lu.preuve || '').replace(/^\s*test\s*:\s*/i, '') });
  }
  return { b, parDepot, sansAppui };
}

/** Ce que l'écran montre : le bouton (épreuve active sur le poste et au moins un critère concerné), et les épreuves lancées. */
function etat(x) {
  const p = criteres.P(x);
  let actif = false;
  try { actif = String(getConfig().probe_enabled) === '1'; } catch { actif = false; }
  if (!actif) return { disponible: false, probes: [] };
  const { b, parDepot } = concernes(p);
  const ids = b && b.lecture ? parse((db.prepare('SELECT probe_ids_json FROM criteria_check WHERE id = ?').get(b.lecture.id) || {}).probe_ids_json, []) : [];
  const probes = ids.map((id) => db.prepare('SELECT id, mr_id, status, detected, undetected, invalid, refused, error FROM verifier_probe WHERE id = ?').get(id)).filter(Boolean);
  return { disponible: [...parDepot.values()].some((l) => l.length > 0), n: [...parDepot.values()].reduce((a, l) => a + l.length, 0), probes };
}

/* La merge request ouverte de la branche d'un projet du porteur : l'épreuve en a besoin (son vérificateur vert). Une MR
   porteuse : elle-même. */
function mrDe(p, repoId) {
  if (p.kind === 'mr') return p.mr;
  const tg = db.prepare('SELECT branch FROM task_target WHERE task_id = ? AND repo_id = ? ORDER BY id LIMIT 1').get(p.id, repoId);
  if (!tg) return null;
  return db.prepare(`SELECT * FROM mr WHERE repo_id = ? AND source_branch = ? AND COALESCE(is_fork, 0) = 0 AND COALESCE(closed_seen, 0) = 0
    AND merged_at IS NULL ORDER BY id DESC LIMIT 1`).get(repoId, tg.branch) || null;
}

/* Une ligne d'appui déjà ÉCARTÉE par un humain (mémoire de l'épreuve) : le critère reste inchangé, « non éprouvé ». */
async function marquerEcartees(cfg, repoId, sha, cibles) {
  const repo = db.prepare('SELECT * FROM repo WHERE id = ?').get(repoId);
  const cles = new Set(db.prepare('SELECT line_key FROM verifier_probe_dismissal WHERE repo_id = ?').all(repoId).map((d) => d.line_key));
  if (!repo || !cles.size) return cibles;
  const clone = git.cloneDirFor(cfg, repo);
  const out = [];
  for (const c of cibles) {
    let texte = null;
    try { texte = String(await git.showFile(clone, sha, c.file)).split('\n')[c.line - 1]; } catch { texte = null; }
    out.push(texte != null && cles.has(epreuvePur.cleLigne(c.file, texte)) ? { ...c, ecartee: true } : c);
  }
  return out;
}

/**
 * Crée une épreuve ciblée par merge request concernée ; le job part de la route (`startProbeJob`).
 * @returns {Promise<{ probes: any[] }>}
 */
async function preparer(x, verifierId) {
  const p = criteres.P(x);
  const cfg = getConfig();
  if (String(cfg.probe_enabled) !== '1') throw criteres.erreur('epreuve-coupee');
  const { b, parDepot } = concernes(p);
  if (!parDepot.size) throw criteres.erreur('rien-a-eprouver');
  // Chaque dépôt doit avoir sa MR AVANT d'en créer une seule : sinon la première épreuve resterait « en file », sans job.
  const plan = [...parDepot].map(([repoId, cibles]) => ({ repoId, cibles, mr: mrDe(p, repoId) }));
  if (plan.some((x) => !x.mr)) throw criteres.erreur('epreuve-sans-mr');
  const probes = [];
  try {
    for (const { repoId, cibles, mr } of plan) {
      const tete = (b.lecture.heads || []).find((h) => Number(h.repo_id) === Number(repoId));
      const marquees = await marquerEcartees(cfg, repoId, tete ? tete.sha : mr.current_sha, cibles);
      probes.push(await epreuve.creer(mr.id, verifierId || null, cfg, { cibles: marquees, criteriaCheckId: b.lecture.id }));
    }
  } catch (e) {
    // Une création échoue en route : celles déjà faites ne partiront jamais — conclues, pas laissées en file.
    for (const x of probes) epreuve.conclureAnnulee(x.id);
    throw e;
  }
  db.prepare('UPDATE criteria_check SET probe_ids_json = ? WHERE id = ?').run(JSON.stringify(probes.map((p) => p.id)), b.lecture.id);
  return { probes };
}

module.exports = { concernes, etat, preparer };
