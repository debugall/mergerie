'use strict';
/* METTRE LA BRANCHE À JOUR AVEC SA BASE, PUIS LA REJOUER (chaîne de validation, `chaine-verif.js`).

   Base verte, branche rouge : le cas le plus banal est une branche EN RETARD — la base est vérifiée à son dernier
   commit, la branche n'a pas encore récupéré le correctif qui y est arrivé. Ni rejouer ni corriger n'y fait rien.

   — LE RETARD SE MESURE sans rien toucher (`rattrapage.verifier` : `merge-tree` en mémoire, dans le clone partagé),
     quand la chaîne s'arrête sur « À toi », puis au plus toutes les dix minutes tant qu'elle y reste : la base bouge.
     Il vaut pour les commits de la branche qu'il a vus (`sig`).
   — LA MISE À JOUR passe SANS IA quand elle est propre : le merge de Git → Merge, commité et poussé, sans forçage
     (`rattrapage.recuperer`). Le commit poussé devient celui de la cible : la signature change, et la chaîne rejoue
     la branche d'elle-même.
   — EN CONFLIT, c'est l'agent : la session qui a écrit le code reçoit en suivi le merge à faire et les fichiers en
     conflit ; Mergerie pousse après sa passe, et la chaîne rejoue la branche. */
const db = require('../db');
const git = require('../git/git');
const rattrapage = require('../git/rattrapage');
const gitmerge = require('../git/gitmerge');
const { getConfig } = require('../data/config');
const { t } = require('../core/i18n');
const { startTaskJob, jobEnCoursPour } = require('./ordonnanceur');

const FRAICHEUR_MS = 10 * 60 * 1000;
// En démo, les dépôts sont factices : le retard seedé ne se remesure pas, et la mise à jour reste décorative.
const demo = () => process.env.MERGERIE_DEMO === '1';
const lire = (j, defaut) => { try { return JSON.parse(j); } catch { return defaut; } };
const lireEtat = (chaineId) => lire((db.prepare('SELECT rattrapage_json FROM verif_chaine WHERE id = ?').get(chaineId) || {}).rattrapage_json, null) || {};
const ecrireEtat = (chaineId, e) => db.prepare('UPDATE verif_chaine SET rattrapage_json = ? WHERE id = ?').run(JSON.stringify(e), chaineId);

// La base d'un projet : celle de sa cible, sinon la branche par défaut du dépôt.
async function baseDe(cfg, p) {
  if (p.base_branch) return p.base_branch;
  const repo = db.prepare('SELECT * FROM repo WHERE id = ?').get(p.repo_id);
  return repo ? git.defaultBranch(await git.ensureRepo(cfg, repo)) : null;
}
const nomDepot = (id) => (db.prepare('SELECT project FROM repo WHERE id = ?').get(id) || {}).project || `#${id}`;

/* Mesurer le retard de chaque projet de la session sur sa base. Un dépôt injoignable n'a pas de mesure. */
const enMesure = new Set();
async function mesurer(chaineId, projets, sig) {
  if (enMesure.has(chaineId) || demo()) return;
  enMesure.add(chaineId);
  try {
    const cfg = getConfig();
    const mesures = [];
    for (const p of projets) {
      try {
        const base = await baseDe(cfg, p);
        if (!base || base === p.branch) continue;
        const v = await rattrapage.verifier(cfg, { repo_id: p.repo_id, source: base, target: p.branch });
        mesures.push({ repo_id: p.repo_id, project: nomDepot(p.repo_id), base, branch: p.branch, etat: v.etat, commits: v.commits, conflits: (v.conflits || []).slice(0, 30) });
      } catch { /* injoignable : pas de mesure pour ce dépôt */ }
    }
    ecrireEtat(chaineId, { ...lireEtat(chaineId), retard: { sig, at: new Date().toISOString(), projets: mesures } });
  } finally { enMesure.delete(chaineId); }
}
/* Le retard à montrer : mesuré sur CES commits, et non nul. Périmé (dix minutes), une nouvelle mesure part en fond. */
function retard(chaine, projets, sig, { attention }) {
  const e = lireEtat(chaine.id);
  const r = e.retard;
  if (attention && !(e.dernier && e.dernier.en_cours) && (!r || r.sig !== sig || Date.now() - Date.parse(r.at) > FRAICHEUR_MS)) {
    mesurer(chaine.id, projets, sig).catch(() => {});
  }
  if (!r || r.sig !== sig) return null;
  const enRetard = r.projets.filter((p) => p.commits > 0 && (p.etat === 'propre' || p.etat === 'conflit'));
  if (!enRetard.length) return null;
  return { base: enRetard[0].base, commits: enRetard.reduce((n, p) => n + p.commits, 0), conflits: enRetard.some((p) => p.etat === 'conflit'), projets: enRetard };
}

/* La consigne de l'agent quand le merge est en conflit. Première ligne : le sujet du commit. */
function consigneConflits(conflits) {
  const bases = [...new Set(conflits.map((c) => c.base))].join(', ');
  return [
    t('task.chaine.maj.subject', { base: bases }),
    '',
    t('task.chaine.maj.intro'),
    '',
    ...conflits.map((c) => t('task.chaine.maj.project', { project: c.project, branch: c.branch, base: c.base, files: (c.conflits || []).join(', ') || '—' })),
    '',
    t('task.chaine.maj.steps'),
  ].join('\n');
}

/* Mettre à jour : chaque projet en retard sur sa base, sans IA s'il est propre ; les conflits vont à la session.
   Rend `{ recuperes, conflits, job }` ; rien à récupérer nulle part : une erreur qui le dit. `signature()` : celle
   des commits de la session, relue après la mise à jour — la passe de l'agent a poussé si elle change. */
async function lancer(chaine, task, projets, signature) {
  const r0 = lireEtat(chaine.id).retard;
  if (demo() && r0 && r0.projets.length) {
    const resultats = r0.projets.map((p) => ({ ...p, etat: 'recupere', conflits: [], sha: 'd3e4f5a6' }));
    ecrireEtat(chaine.id, { retard: null, dernier: { at: new Date().toISOString(), resultats, en_cours: null } });
    return { recuperes: resultats.length, conflits: 0, job: null, base: resultats[0].base, demo: true };
  }
  const cfg = getConfig();
  const resultats = [];
  for (const p of projets) {
    const base = await baseDe(cfg, p);
    if (!base || base === p.branch) continue;
    const r = await rattrapage.recuperer(cfg, { repo_id: p.repo_id, source: base, target: p.branch });
    if (r.etat === 'sans_ancetre') throw new Error(t('err.chaine.maj-unrelated', { project: nomDepot(p.repo_id), base }));
    if (r.etat === 'recupere') {
      // Le commit poussé est celui de la cible : la signature de la chaîne change, la branche se rejoue.
      db.prepare('UPDATE task_target SET commit_sha = ? WHERE task_id = ? AND repo_id = ? AND branch = ?').run(r.commit_sha, task.id, p.repo_id, p.branch);
    }
    // Un conflit apparu entre la vérification et le merge laisse un merge ouvert : l'agent le refait dans sa session.
    if (r.etat === 'conflit' && r.merge_id) { try { await gitmerge.abandonner(cfg, r.merge_id); } catch { /* best-effort */ } }
    resultats.push({ repo_id: p.repo_id, project: nomDepot(p.repo_id), base, branch: p.branch, etat: r.etat, commits: r.commits || 0,
      conflits: (r.conflits || []).slice(0, 30), ...(r.commit_sha ? { sha: String(r.commit_sha).slice(0, 8) } : {}) });
  }
  const conflits = resultats.filter((r) => r.etat === 'conflit');
  const recuperes = resultats.filter((r) => r.etat === 'recupere').length;
  if (!conflits.length && !recuperes) throw new Error(t('err.chaine.maj-up-to-date'));
  let job = null;
  if (conflits.length) {
    const cibles = db.prepare('SELECT id, repo_id FROM task_target WHERE task_id = ?').all(task.id)
      .filter((c) => conflits.some((x) => x.repo_id === c.repo_id)).map((c) => c.id);
    job = startTaskJob(task.id, 'followup', { instruction: consigneConflits(conflits), targetIds: cibles });
  }
  ecrireEtat(chaine.id, { retard: null, dernier: { at: new Date().toISOString(), resultats,
    en_cours: job ? { sig: signature(), at: new Date().toISOString(), job_id: job.id } : null } });
  return { recuperes, conflits: conflits.length, job, base: resultats[0] && resultats[0].base };
}

/* La passe de l'agent est finie (ou ne tourne plus) : elle a poussé, ou non. */
function conclure(chaine, sigNow, { force = false } = {}) {
  const e = lireEtat(chaine.id);
  if (!e.dernier || !e.dernier.en_cours) return false;
  if (!force && jobEnCoursPour(chaine.task_id)) return false;
  const pousse = e.dernier.en_cours.sig !== sigNow;
  ecrireEtat(chaine.id, { ...e, dernier: { ...e.dernier, en_cours: null, agent_pousse: pousse } });
  return true;
}
const enRoute = (chaine) => { const e = lireEtat(chaine.id); return !!(e.dernier && e.dernier.en_cours) && !!jobEnCoursPour(chaine.task_id); };
const enCours = (chaine) => { const e = lireEtat(chaine.id); return !!(e.dernier && e.dernier.en_cours); };

/* Pour la carte et la frise : la dernière mise à jour — en cours, poussée (le SHA), confiée à l'agent. */
function dernier(chaine) {
  const d = lireEtat(chaine.id).dernier;
  if (!d) return null;
  const conflits = d.resultats.filter((r) => r.etat === 'conflit');
  const pousse = d.resultats.find((r) => r.sha);
  return { at: d.at || null, en_cours: !!d.en_cours, base: (d.resultats[0] || {}).base || null, conflits: conflits.length,
    sha: pousse ? pousse.sha : null, agent_pousse: d.agent_pousse == null ? null : !!d.agent_pousse };
}

module.exports = { mesurer, retard, lancer, conclure, enRoute, enCours, dernier, consigneConflits };
