'use strict';
/* « Critères d'abord » : la liste d'une session, ses versions, la validation, les questions du relevé, la lecture
   finale, les décisions humaines et la publication sur le ticket. HTTP seulement — la logique vit dans
   `session/criteres*.js`. Les routes d'écriture passent par le garde du pilote (`middleware/pilote.js`) : seul celui qui
   pilote la session valide ou tranche. Aucune route ne groupe, ne trie ni ne filtre par personne. */
const { app } = require('../app');
const db = require('../../db');
const { gardeConfigAgent, wrap } = require('../http');
const jobs = require('../../jobs');
const { taskById } = require('../lib/sessions');
const { t } = require('../../core/i18n');
const criteres = require('../../session/criteres');
const faits = require('../../session/criteres-faits');
const lecture = require('../../session/criteres-lecture');
const jiraCriteres = require('../../session/criteres-jira');
const { isDemo } = require('../../demo/mode');
const pontEpreuve = require('../../session/criteres-epreuve');
const { startProbeJob } = require('../../jobs');
const { verificateurApprouve } = require('../../data/approbation');

const sessionOu404 = (id) => {
  const tache = taskById(Number(id));
  if (!tache) throw Object.assign(new Error(t('err.session-introuvable')), { status: 404 });
  if (!criteres.actif(tache)) throw criteres.erreur('inactif', 409);
  return tache;
};
/* Une passe du relevé ou une lecture déjà en file pour cette session : un second geste ne la double pas. */
const occupee = (taskId) => !!jobs.jobEnCoursPour(taskId);
const exigerLibre = (taskId) => { if (occupee(taskId)) throw criteres.erreur('session-occupee'); };

/* Ce que montre l'écran : les versions, la lecture et son bilan, ligne par ligne, et ce qu'il faut pour saisir. */
function vue(tache) {
  const e = criteres.etat(tache);
  const b = faits.bilanSession(tache);
  const depots = criteres.tetesCourantes(tache.id).map((h) => ({ repo_id: h.repo_id, project: h.project, branch: h.branch, sha: h.sha }));
  const verifiers = db.prepare('SELECT id, name FROM verifier ORDER BY name').all()
    .filter((v) => { try { return verificateurApprouve(v.id); } catch { return false; } });
  return {
    ...e,
    depots,
    verifiers,
    lecture: b ? b.lecture : null,
    bilan: b ? {
      ...b.bilan,
      lignes: b.bilan.lignes.map((l) => ({ ...l, critere: b.criteres.find((c) => c.cid === l.cid) || null })),
    } : null,
    lecture_en_cours: e.validee ? lecture.enCours(e.validee.id) : false,
    occupee: occupee(tache.id),
    jira: jiraCriteres.etat(tache, { demo: isDemo() }),
    epreuve: pontEpreuve.etat(tache),
  };
}

app.get('/api/tasks/:id/criteria', wrap((req, res) => {
  const tache = taskById(Number(req.params.id));
  if (!tache) throw Object.assign(new Error(t('err.session-introuvable')), { status: 404 });
  res.json(criteres.actif(tache) ? vue(tache) : { actif: false });
}));

// Corriger, ajouter, retirer : un brouillon se corrige en place ; une version validée en donne une nouvelle, à revalider.
app.put('/api/tasks/:id/criteria/:setId', wrap((req, res) => {
  const tache = sessionOu404(req.params.id);
  criteres.modifier(tache, Number(req.params.setId), (req.body || {}).criteres);
  res.json(vue(taskById(tache.id)));
}));

/* « VALIDER LES CRITÈRES » : la liste est gelée. Si la session attendait ce geste, elle continue — le plan, ou le code
   (« …puis converger » : la convergence). Revalider une version suivante, plus tard, ne relance rien. */
app.post('/api/tasks/:id/criteria/:setId/validate', wrap((req, res) => {
  const tache = sessionOu404(req.params.id);
  exigerLibre(tache.id);
  criteres.valider(tache, Number(req.params.setId));
  let job = null;
  if (tache.status === 'criteria') {
    const fraiche = taskById(tache.id);
    job = fraiche.converge_after && !fraiche.plan_first ? jobs.startConvergeSessionJob(tache.id, {}) : jobs.startTaskJob(tache.id, 'run', {});
  }
  res.json({ ...vue(taskById(tache.id)), job });
}));

/* LA BRANCHE LUE RÉÉCRIT-ELLE LES RÈGLES DE L'AGENT ? Demandé AVANT de lancer, projet par projet, pour que l'écran
   propose l'accord (`avecConfigAgent`) ; le job refait l'examen sur le commit qu'il lit (`criteres-releve.poserWorktrees`). */
async function gardes(tache, body) {
  for (const tg of db.prepare('SELECT repo_id, branch, base_branch FROM task_target WHERE task_id = ? ORDER BY id').all(tache.id)) {
    await gardeConfigAgent(db.prepare('SELECT * FROM repo WHERE id = ?').get(tg.repo_id), tg.branch, tg.base_branch, body);
  }
}

// « Renvoyer mes retours » : une nouvelle version, relevée par l'agent avec ces retours. L'ancienne n'est plus validable.
app.post('/api/tasks/:id/criteria/:setId/revise', wrap(async (req, res) => {
  const tache = sessionOu404(req.params.id);
  const retours = String((req.body || {}).retours || '').trim();
  if (!retours) throw criteres.erreur('retours-requis', 400);
  const s = criteres.lireVersion(Number(req.params.setId));
  if (!s || s.task_id !== tache.id) throw criteres.erreur('introuvable', 404);
  exigerLibre(tache.id);
  await gardes(tache, req.body);
  res.json(jobs.startTaskJob(tache.id, 'criteria-releve', { retours, depuis: s.id }));
}));

// Les réponses aux questions du relevé : un nouveau relevé, avec elles.
app.post('/api/tasks/:id/criteria/:setId/answer', wrap(async (req, res) => {
  const tache = sessionOu404(req.params.id);
  exigerLibre(tache.id);
  await gardes(tache, req.body);
  criteres.repondre(tache, Number(req.params.setId), (req.body || {}).reponses);
  res.json(jobs.startTaskJob(tache.id, 'criteria-releve', { depuis: Number(req.params.setId), reponses: true }));
}));

// Un nouveau relevé, à la demande (la demande a changé) : jamais lancé seul.
app.post('/api/tasks/:id/criteria/releve', wrap(async (req, res) => {
  const tache = sessionOu404(req.params.id);
  exigerLibre(tache.id);
  await gardes(tache, req.body);
  const depuis = criteres.validee(tache.id) || criteres.brouillon(tache.id);
  res.json(jobs.startTaskJob(tache.id, 'criteria-releve', depuis ? { depuis: depuis.id } : {}));
}));

// « Vérifier les critères » : la lecture finale, à la main.
app.post('/api/tasks/:id/criteria/check', wrap(async (req, res) => {
  const tache = sessionOu404(req.params.id);
  await gardes(tache, req.body);
  const checkId = lecture.mettreEnFile(tache);
  res.json({ ...jobs.startTaskJob(tache.id, 'criteria-check', { checkId }), check_id: checkId });
}));

// Trancher un critère : tenu, non tenu ou abandonné, raison obligatoire.
app.post('/api/tasks/:id/criteria/decide', wrap((req, res) => {
  const tache = sessionOu404(req.params.id);
  const b = req.body || {};
  criteres.trancher(tache, String(b.cid || ''), String(b.decision || ''), b.reason);
  res.json(vue(taskById(tache.id)));
}));

// Publier sur le ticket : les critères validés, ou le verdict. Toujours un geste ; un commentaire mis à jour, pas deux.
app.post('/api/tasks/:id/criteria/jira', wrap(async (req, res) => {
  const tache = sessionOu404(req.params.id);
  const quoi = (req.body || {}).quoi === 'verdict' ? 'verdict' : 'criteres';
  const r = await jiraCriteres.publier(tache, quoi, { demo: isDemo() });
  res.json({ ...vue(taskById(tache.id)), publie: r });
}));

// « Éprouver les critères » (second lot) : une épreuve ciblée sur les lignes d'appui des critères prouvés par un test.
app.post('/api/tasks/:id/criteria/probe', wrap(async (req, res) => {
  const tache = sessionOu404(req.params.id);
  const r = await pontEpreuve.preparer(tache, (req.body || {}).verifier_id);
  const jobsLances = r.probes.map((p) => startProbeJob(p.id).id);
  res.json({ ...vue(taskById(tache.id)), probes: r.probes.map((p) => p.id), job_ids: jobsLances });
}));

module.exports = { vue };
