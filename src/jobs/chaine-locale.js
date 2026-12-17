'use strict';
/* LA CHAÎNE DE VALIDATION D'UNE SESSION HORS DÉPÔT. La chaîne (`chaine-verif.js`) vérifie des PROJETS de session
   sur dépôt : leur branche, leur SHA, la base d'où ils partent ; son diagnostic et son étape tests reprennent la
   session pour corriger ou écrire. Plutôt qu'une seconde chaîne, la session hors dépôt en reçoit une SESSION DE
   VALIDATION sur dépôt — kind `code`, rattachée par `task.local_task_id` —, dont les projets sont les dépôts
   reconnus de ses dossiers POUSSÉS (remote `origin`, comme la merge request : `apres-local.depotDuDossier`), à
   leur branche et à leur SHA. Tout le reste est la chaîne ordinaire, sur cette session.

   — Ce qui se corrige (diagnostic, tests écrits) l'est dans le CLONE DE MERGERIE et part sur la branche
     distante, comme la convergence hors dépôt : le dossier de l'utilisateur le rattrape par `git pull`.
   — Un dossier sans branche poussée, ou dont le remote n'est pas un dépôt enregistré, n'entre pas dans la
     chaîne ; le journal dit lequel et pourquoi.
   — Chaque fin de passe resynchronise : un nouveau SHA poussé rend la branche à revérifier, un dossier poussé
     depuis entre dans la chaîne. */
const fs = require('node:fs');
const db = require('../db');
const git = require('../git/git');
const localdirs = require('../data/localdirs');
const localgit = require('../session/localgit');
const { t } = require('../core/i18n');
const tasks = require('../agent/tasks');
const chaineVerif = require('./chaine-verif');
const { depotDuDossier } = require('./apres-local');
const { jobLocalEnCoursPour } = require('./ordonnanceur');

const maintenant = () => new Date().toISOString();

const sessionDeValidation = (localId) => db.prepare('SELECT * FROM task WHERE local_task_id = ? ORDER BY id DESC LIMIT 1').get(Number(localId));

/* Les projets que la chaîne vérifiera : un par dossier poussé dont le dépôt est reconnu. */
function projetsDe(lt, onLog) {
  const dossiers = db.prepare(`SELECT * FROM local_task_dir WHERE task_id = ? AND git_status = 'pushed' AND commit_sha IS NOT NULL
    ORDER BY id`).all(lt.id);
  const out = [];
  for (const d of dossiers) {
    const { repo, code } = depotDuDossier(d.dir_hash);
    if (!repo) { onLog(t(`log.chaine.local.skipped-${code}`, { label: d.dir_label || '?' })); continue; }
    // Le dépôt reconnu, retenu sur le dossier : la frise y range les vérificateurs qui le couvrent.
    if (d.repo_id !== repo.id) db.prepare('UPDATE local_task_dir SET repo_id = ? WHERE id = ?').run(repo.id, d.id);
    out.push({ repo_id: repo.id, branch: d.branch || lt.branch, base_branch: d.base_branch || null,
      commit_sha: d.commit_sha, mr_iid: d.mr_iid || null, mr_url: d.mr_url || null });
  }
  return out;
}

/* La session de validation, créée à la première fois, tenue à jour ensuite : demande, libellé, chaîne et projets
   (SHA, base, MR). Un dossier retiré de la session hors dépôt quitte la chaîne. */
function synchroniserSession(lt, projets) {
  let s = sessionDeValidation(lt.id);
  const libelle = t('task.chaine.local-label', { label: lt.label || String(lt.prompt || '').split('\n')[0].slice(0, 80) });
  if (!s) {
    const id = tasks.creerTask({
      kind: 'code', prompt: lt.prompt, label: libelle, autoPush: true, commitMessage: lt.commit_message || null,
      targets: projets.map((p) => ({ repo_id: p.repo_id, branch: p.branch, base_branch: p.base_branch })),
    });
    db.prepare('UPDATE task SET local_task_id = ? WHERE id = ?').run(lt.id, id);
    s = db.prepare('SELECT * FROM task WHERE id = ?').get(id);
  }
  db.prepare(`UPDATE task SET prompt = ?, label = ?, auto_push = 1, verify_chain = ?, verify_chain_skill = ?, verify_chain_scenario = ?,
    status = CASE WHEN status IN ('new', 'error') THEN 'pushed' ELSE status END, updated_at = ? WHERE id = ?`)
    .run(lt.prompt, libelle, lt.verify_chain, lt.verify_chain_skill || null, lt.verify_chain_scenario || null, maintenant(), s.id);
  const cibles = db.prepare('SELECT * FROM task_target WHERE task_id = ?').all(s.id);
  const garde = new Set();
  for (const p of projets) {
    let tg = cibles.find((c) => c.repo_id === p.repo_id && c.branch === p.branch);
    if (!tg) {
      tasks.insertTargets(s.id, [{ repo_id: p.repo_id, branch: p.branch, base_branch: p.base_branch }]);
      tg = db.prepare('SELECT * FROM task_target WHERE task_id = ? AND repo_id = ? AND branch = ? ORDER BY id DESC LIMIT 1').get(s.id, p.repo_id, p.branch);
    }
    garde.add(tg.id);
    // Le SHA que le dossier vient de pousser : c'est la tête de la branche distante.
    const sha = p.commit_sha;
    db.prepare(`UPDATE task_target SET commit_sha = ?, base_branch = COALESCE(?, base_branch), mr_iid = COALESCE(?, mr_iid),
      mr_url = COALESCE(?, mr_url), status = CASE WHEN status = 'running' THEN status ELSE 'pushed' END, last_error = NULL, updated_at = ? WHERE id = ?`)
      .run(sha, p.base_branch, p.mr_iid, p.mr_url, maintenant(), tg.id);
  }
  for (const c of cibles) if (!garde.has(c.id)) db.prepare('DELETE FROM task_target WHERE id = ?').run(c.id);
  return s.id;
}

/* Une passe hors dépôt vient de finir (code, suivi, convergence) : la chaîne démarre, ou reprend là où elle en
   est. Sans chaîne choisie, sans branche, ou sans dossier poussé reconnu : rien. Rend l'id de la session de
   validation, ou null. */
async function synchroniser(localId, onLog = () => {}) {
  const lt = db.prepare('SELECT * FROM local_task WHERE id = ?').get(Number(localId));
  if (!lt || !lt.branch || !chaineVerif.idsChaine(lt).length) return null;
  const projets = projetsDe(lt, onLog);
  if (!projets.length) { onLog(t('log.chaine.skipped', { raison: t('err.chaine.nothing-pushed') })); return null; }
  const id = synchroniserSession(lt, projets);
  onLog(t('log.chaine.local.session', { id }));
  await chaineVerif.apresSession(id, onLog);
  return id;
}

/* LES CORRECTIONS À RÉCUPÉRER. Ce que la chaîne corrige (diagnostic, correction demandée, tests écrits) part du clone
   de Mergerie sur la branche distante : le projet de la session de validation avance, le dossier de l'utilisateur non.
   Un dossier est en retard quand le SHA de son projet n'est plus celui qu'il a poussé. */
function aRecuperer(lt, val) {
  const out = [];
  const dossiers = db.prepare(`SELECT * FROM local_task_dir WHERE task_id = ? AND git_status = 'pushed' AND repo_id IS NOT NULL
    ORDER BY id`).all(lt.id);
  for (const d of dossiers) {
    const tg = db.prepare('SELECT * FROM task_target WHERE task_id = ? AND repo_id = ? AND branch = ? ORDER BY id DESC LIMIT 1')
      .get(val.id, d.repo_id, d.branch || lt.branch);
    if (tg && tg.commit_sha && tg.commit_sha !== d.commit_sha) out.push({ d, tg });
  }
  return out;
}

/* AVANCER UN DOSSIER JUSQU'À LA CORRECTION — en avance rapide seulement, et seulement quand rien ne peut s'y perdre :
   aucune passe hors dépôt en cours, le dossier sur la branche de la session, aucune modification de fichier suivi,
   aucun commit local que la branche distante n'a pas (sinon ce n'est plus une avance rapide). Les fichiers non
   suivis restent : git refuse de lui-même d'en écraser un. Rend `{ ok }` ou `{ ok: false, raison }`. */
async function avancerDossier(lt, d, tg, onLog) {
  if (jobLocalEnCoursPour(lt.id)) return { ok: false, raison: 'busy' };
  const cwd = localdirs.cheminDe(d.dir_hash);
  if (!cwd || !fs.existsSync(cwd)) return { ok: false, raison: 'missing' };
  const branche = d.branch || lt.branch;
  if ((await localgit.brancheCourante(cwd)) !== branche) return { ok: false, raison: 'branch' };
  const sale = (await git.run('git', ['status', '--porcelain', '--untracked-files=no'], { cwd })).stdout.trim();
  if (sale) return { ok: false, raison: 'dirty' };
  try {
    await git.run('git', ['fetch', '--quiet', 'origin', `+refs/heads/${branche}:refs/remotes/origin/${branche}`], { cwd });
    await git.run('git', ['cat-file', '-e', `${tg.commit_sha}^{commit}`], { cwd });
  } catch { return { ok: false, raison: 'fetch' }; }
  try { await git.run('git', ['merge-base', '--is-ancestor', 'HEAD', tg.commit_sha], { cwd }); } catch { return { ok: false, raison: 'ahead' }; }
  try { await git.run('git', ['merge', '--ff-only', '--quiet', tg.commit_sha], { cwd }); } catch { return { ok: false, raison: 'merge' }; }
  db.prepare('UPDATE local_task_dir SET commit_sha = ?, updated_at = ? WHERE id = ?').run(tg.commit_sha, maintenant(), d.id);
  onLog(t('log.chaine.local.pulled', { label: d.dir_label || '?', sha: tg.commit_sha.slice(0, 8) }));
  return { ok: true };
}

/* Récupérer dans les dossiers ce que la chaîne a poussé : après chaque passe de la session de validation, et sur
   demande depuis la carte. Ce qui ne peut pas avancer reste « à récupérer », avec sa raison. */
async function rapatrier(localId, onLog = () => {}) {
  const lt = db.prepare('SELECT * FROM local_task WHERE id = ?').get(Number(localId));
  const val = lt ? sessionDeValidation(lt.id) : null;
  if (!lt || !val) return [];
  const res = [];
  for (const { d, tg } of aRecuperer(lt, val)) {
    let r;
    try { r = await avancerDossier(lt, d, tg, onLog); } catch { r = { ok: false, raison: 'merge' }; }
    if (!r.ok) onLog(t('log.chaine.local.pull-skipped', { label: d.dir_label || '?', raison: t(`local.chaine.pull.why.${r.raison}`) }));
    res.push({ dir_id: d.id, label: d.dir_label || '?', sha: tg.commit_sha, ...r });
  }
  return res;
}

/* Pour la carte hors dépôt : la session de validation, l'état de sa chaîne, et les dossiers en retard sur elle. */
function resume(localId) {
  const s = sessionDeValidation(localId);
  if (!s) return null;
  const c = chaineVerif.resume(s.id);
  const lt = db.prepare('SELECT * FROM local_task WHERE id = ?').get(Number(localId));
  const retard = lt ? aRecuperer(lt, s).map(({ d, tg }) => ({ dir_id: d.id, label: d.dir_label || '?', sha: tg.commit_sha })) : [];
  return { task_id: s.id, status: c ? c.status : null, a_recuperer: retard };
}

/* La chaîne de la session hors dépôt a changé à l'édition : sa session de validation prend la nouvelle liste (vide :
   plus de chaîne), et ce qu'un vérificateur retiré avait lancé s'arrête. */
function apresEdition(localId) {
  const s = sessionDeValidation(localId);
  if (!s) return { arretees: 0 };
  const lt = db.prepare('SELECT verify_chain FROM local_task WHERE id = ?').get(Number(localId)) || {};
  db.prepare('UPDATE task SET verify_chain = ?, updated_at = ? WHERE id = ?').run(lt.verify_chain || null, maintenant(), s.id);
  return chaineVerif.apresEdition(s.id);
}

/* La session hors dépôt est supprimée : sa session de validation part avec elle (elle n'a pas de sens seule). */
function supprimer(localId) {
  const s = sessionDeValidation(localId);
  if (s) tasks.supprimerTask(s.id);
}

module.exports = { synchroniser, resume, apresEdition, supprimer, sessionDeValidation, rapatrier };
