'use strict';
/* Les règles de review spécifiques : lister, créer, modifier, supprimer.
   Extrait de server.js (réorganisation de src/ par couches) : les corps sont ceux du serveur, au mot près. */
const { app } = require('../app');
const db = require('../../db');
const store = require('../../data/store');
const i18n = require('../../core/i18n');
const { t } = i18n;
const groupes = require('../../data/groupes');
const jobs = require('../../jobs');
const mesureRegles = require('../../review/mesure-regles');
const essaiRegle = require('../../review/essai-regle');
const { wrap } = require('../http');
const { auteurs } = require('../lib/partage');

/* Un groupe désigné doit exister : une règle sur un groupe fantôme ne vaudrait nulle part. */
function groupeValide(v) {
  const id = Number(v || 0) || null;
  if (id && !db.prepare('SELECT 1 FROM repo_group WHERE id = ?').get(id)) throw new Error(t('err.group.not-found'));
  return id;
}
/* ---------- Règles de review spécifiques ---------- */
app.get('/api/rules', wrap((req, res) => {
  /* COMBIEN DE MERGE REQUESTS OUVERTES CETTE RÈGLE TOUCHE-T-ELLE ? Une règle qui ne matche
     plus rien reste dans la liste sans qu'on le sache. Le calcul est LOCAL et sans IA : les
     chemins modifiés sont en base, le nom de branche aussi — exactement ce que la règle
     regarde. Sur quelques centaines de merge requests, c'est instantané. */
  const ouvertes = db.prepare(`SELECT repo_id, source_branch, changed_paths FROM mr
    WHERE status IN ('to_review','reviewed') AND (closed_seen IS NULL OR closed_seen = 0)`).all()
    .map((m) => ({ ...m, chemins: String(m.changed_paths || '').split('\n').filter(Boolean) }));
  const regles = db.prepare('SELECT * FROM review_rule ORDER BY id').all().map((r) => {
    const n = ouvertes.filter((m) => groupes.declencheurs(r, { repoId: m.repo_id, branche: m.source_branch, chemins: m.chemins })).length;
    return { ...r, open_mrs: n };
  });
  /* QUI A ÉCRIT CETTE RÈGLE, lu dans git. Une règle alimente chaque review : elle peut changer
     légitimement, et on ne la soumet à aucune porte — mais on DIT qui l'a posée, pour qu'une
     consigne inattendue ait un nom à côté d'elle. De l'information, pas une barrière. */
  const parQui = auteurs('review_rule', regles);
  const mesures = mesureRegles.mesures();
  res.json(regles.map((r) => ({ ...r, author: parQui.get(r.id) || null, measure: mesures.get(r.uid) || null })));
}));
/* ---------- L'essai à blanc d'une règle sur une merge request ---------- */
/* `rule` : l'id de la règle ; absent, le formulaire d'ajout. */
function uidDe(ruleId) {
  if (!ruleId) return '';
  const r = db.prepare('SELECT uid FROM review_rule WHERE id = ?').get(Number(ruleId));
  if (!r) throw new Error(t('err.regle-introuvable'));
  return r.uid;
}
const dernierJob = (uid) => db.prepare(`SELECT j.id, j.status, j.message FROM job j JOIN rule_trial x ON x.id = j.target_id
  WHERE j.kind = 'rule-trial' AND j.target_kind = 'rule-trial' AND x.rule_uid = ? ORDER BY j.id DESC LIMIT 1`).get(uid) || null;
const enCours = (job) => !!job && ['queued', 'running'].includes(job.status);
app.get('/api/rules/trial', wrap((req, res) => {
  const uid = uidDe(req.query.rule);
  const job = dernierJob(uid);
  res.json({ trial: essaiRegle.dernier(uid), job, running: enCours(job) });
}));
app.get('/api/rules/trial/mrs', wrap((req, res) => res.json(essaiRegle.choix())));
app.post('/api/rules/trial', wrap((req, res) => {
  const b = req.body || {};
  const uid = uidDe(b.rule_id);
  const job = dernierJob(uid);
  if (enCours(job)) { res.json({ job }); return; }   // un second clic, un second onglet : un seul appel payé
  res.json({ job: jobs.startEssaiRegleJob(essaiRegle.creer(uid, b.mr_id, essaiRegle.lireRegle(b))) });
}));
app.post('/api/rules', wrap((req, res) => {
  const branch_match = (req.body && req.body.branch_match || '').trim();
  const path_match = (req.body && req.body.path_match || '').trim();
  const label = (req.body && req.body.label || '').trim();
  const content = (req.body && req.body.content || '').trim();
  // Une règle doit avoir au moins un déclencheur (branche OU chemin) et un contenu.
  if ((!branch_match && !path_match) || !content) throw new Error(t('err.rule-needs-trigger'));
  // A/Réglages 2 : 0 ou absent = « tous les dépôts », c'est-à-dire le comportement d'avant.
  const repoId = Number((req.body && req.body.repo_id) || 0) || null;
  const groupId = groupeValide((req.body || {}).group_id);
  res.json(store.ecrire('review_rule', () => db.prepare(
    `INSERT INTO review_rule (branch_match, path_match, label, content, repo_id, group_id, enabled, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?)`,
  ).run(branch_match, path_match, label, content, repoId, groupId, new Date().toISOString()).lastInsertRowid));
}));
app.put('/api/rules/:id', wrap((req, res) => {
  const cur = db.prepare('SELECT * FROM review_rule WHERE id = ?').get(Number(req.params.id));
  if (!cur) throw new Error(t('err.regle-introuvable'));
  const { branch_match, path_match, label, content, enabled } = req.body || {};
  res.json(store.ecrire('review_rule', () => {
    db.prepare('UPDATE review_rule SET branch_match = ?, path_match = ?, label = ?, content = ?, repo_id = ?, group_id = ?, enabled = ? WHERE id = ?').run(
      branch_match != null ? String(branch_match).trim() : cur.branch_match,
      path_match != null ? String(path_match).trim() : (cur.path_match || ''),
      label != null ? String(label).trim() : (cur.label || ''),
      content != null ? String(content).trim() : cur.content,
      (req.body || {}).repo_id === undefined ? cur.repo_id : (Number(req.body.repo_id) || null),
      (req.body || {}).group_id === undefined ? cur.group_id : groupeValide(req.body.group_id),
      enabled == null ? cur.enabled : (enabled ? 1 : 0),
      cur.id,
    );
    return cur.id;
  }));
}));
app.delete('/api/rules/:id', wrap((req, res) => {
  const r = db.prepare('SELECT uid FROM review_rule WHERE id = ?').get(Number(req.params.id));
  store.supprimer('review_rule', Number(req.params.id));
  if (r && r.uid) db.prepare('DELETE FROM rule_trial WHERE rule_uid = ?').run(r.uid);
  res.json({ ok: true });
}));
