'use strict';
/* Les critères d'acceptation : la liste d'un PORTEUR — une session (« Critères d'abord ») ou une merge request (lot 3) —,
   ses versions, la validation, les questions du relevé, la lecture finale, les décisions humaines, la publication sur le
   ticket et l'épreuve. HTTP seulement — la logique vit dans `session/criteres*.js`.

   UN SEUL JEU DE ROUTES, MONTÉ DEUX FOIS : `/api/tasks/:id/criteria…` et `/api/mrs/:id/criteria…`. Côté MR, le porteur
   est la session d'origine si elle vise des critères (`porteurPourMr`), sinon la MR : une MR issue d'une session agit
   sur la liste de la session (un nouveau relevé en fait une nouvelle version). N'importe qui valide, auteur ou non.
   Ce qui part à l'agent se montre avant (`…/releve/preview`, `…/check/preview`). Aucune route ne groupe, ne trie ni
   ne filtre par personne. */
const { app } = require('../app');
const db = require('../../db');
const { mrById, wrap } = require('../http');
const jobs = require('../../jobs');
const { taskById } = require('../lib/sessions');
const { t } = require('../../core/i18n');
const criteres = require('../../session/criteres');
const faits = require('../../session/criteres-faits');
const lecture = require('../../session/criteres-lecture');
const releve = require('../../session/criteres-releve');
const jiraCriteres = require('../../session/criteres-jira');
const { isDemo } = require('../../demo/mode');
const pontEpreuve = require('../../session/criteres-epreuve');
const { startProbeJob } = require('../../jobs');
const { verificateurApprouve } = require('../../data/approbation');

/* ------------------------------------------------------------------ résoudre le porteur */

const sessionOu404 = (id) => {
  const tache = taskById(Number(id));
  if (!tache) throw Object.assign(new Error(t('err.session-introuvable')), { status: 404 });
  return tache;
};
/* Les deux montages : comment lire le porteur d'une requête, et si elle vient d'une MR (`depuisMr`). */
const MONTAGES = [
  {
    prefixe: '/api/tasks/:id/criteria',
    porteur: (req) => criteres.porteurTache(sessionOu404(req.params.id)),
    depuisMr: false,
  },
  {
    prefixe: '/api/mrs/:id/criteria',
    porteur: (req) => {
      const mr = mrById(Number(req.params.id));
      if (!mr) throw Object.assign(new Error(t('err.mr-introuvable')), { status: 404 });
      return criteres.porteurPourMr(mr.id);
    },
    depuisMr: true,
  },
];
/* Le porteur, relu (une session change de statut pendant un geste) et actif. */
const relu = (p) => (p.kind === 'task' ? criteres.porteurTache(taskById(p.id)) : criteres.porteurMr(p.id));
function actifOu409(p) {
  if (!criteres.actif(p)) throw criteres.erreur('inactif', 409);
  return p;
}

/* Une passe du relevé ou une lecture déjà en file pour ce porteur : un second geste ne la double pas. */
const occupe = (p) => (p.kind === 'task' ? !!jobs.jobEnCoursPour(p.id) : jobs.jobCriteresPourMr(p.id));
/* Est-ce un RELEVÉ qui l'occupe ? Le premier d'une session passe par son lancement : tout job y relève tant que rien n'est validé. */
function releveEnCours(p) {
  if (p.kind === 'mr') return jobs.jobCriteresPourMr(p.id, 'releve');
  const j = jobs.jobEnCoursPour(p.id);
  return !!j && (j.entry.action === 'criteria-releve' || !criteres.validee(p));
}
const exigerLibre = (p) => { if (occupe(p)) throw criteres.erreur('session-occupee'); };

/* Un relevé, une lecture : le job de la session, ou celui de la MR. */
function lancer(p, action, opts) {
  // Un relevé d'une liste déjà validée laisse la session telle quelle, comme la lecture (`runners/task.js`).
  if (p.kind === 'task') {
    const laisserEtat = action !== 'releve' || !!criteres.validee(p);
    return jobs.startTaskJob(p.id, action === 'releve' ? 'criteria-releve' : 'criteria-check', { ...opts, ...(laisserEtat ? { laisserEtat: true } : {}) });
  }
  return jobs.startCriteresMrJob(p.id, action, opts);
}

/* LA BRANCHE LUE RÉÉCRIT-ELLE LES RÈGLES DE L'AGENT ? Demandé avant de lancer, pour que l'écran propose l'accord
   (`avecConfigAgent`) ; le job refait l'examen sur le commit qu'il lit (`criteres-releve.poserWorktrees`).
   Ce qui est lu — la BASE pour le relevé, la TÊTE pour la lecture — se compare toujours à la branche par défaut du
   dépôt (`base` null), jamais à la base : celle-ci est choisie par la session ou par l'auteur de la MR, et une tête bâtie
   sur une base qui porte un `CLAUDE.md` en hérite sans que le diff tête/base le montre. */
function gardes(p, body, { surBase = false } = {}) {
  return releve.garde(p, { surBase, accord: (body && body.accept_agent_config) || null });
}

/* Ce que montre l'écran : les versions, la lecture et son bilan, ligne par ligne, et ce qu'il faut pour saisir. */
function vue(x) {
  const p = criteres.P(x);
  const e = criteres.etat(p);
  const b = faits.bilanSession(p);
  const depots = criteres.tetesCourantes(p).map((h) => ({ repo_id: h.repo_id, project: h.project, branch: h.branch, sha: h.sha }));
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
    occupee: occupe(p),
    releve_en_cours: releveEnCours(p),
    jira: jiraCriteres.etat(p, { demo: isDemo() }),
    epreuve: pontEpreuve.etat(p),
    ...(p.kind === 'task' ? { task_id: p.id } : { mr_id: p.id }),
  };
}

/* Les options d'un relevé reçues d'un corps : la demande vue et ajustée, les retours, la version d'où il repart. */
function optsReleve(body, extra = {}) {
  const b = body || {};
  return { ...extra, ...(b.demande != null ? { demande: String(b.demande).slice(0, 20000) } : {}) };
}

/* ------------------------------------------------------------------ les routes, montées deux fois */

for (const m of MONTAGES) {
  const P = m.prefixe;
  const lire = (req) => m.porteur(req);

  app.get(P, wrap((req, res) => {
    const p = lire(req);
    res.json(criteres.actif(p) ? vue(p) : { actif: false });
  }));

  // Corriger, ajouter, retirer : un brouillon se corrige en place ; une version validée en donne une nouvelle, à revalider.
  app.put(`${P}/:setId`, wrap((req, res) => {
    const p = actifOu409(lire(req));
    criteres.modifier(p, Number(req.params.setId), (req.body || {}).criteres);
    res.json(vue(relu(p)));
  }));

  /* « VALIDER LES CRITÈRES » : la liste est gelée. Une session qui attendait ce geste (son premier relevé) continue — le
     plan, ou le code (« …puis converger » : la convergence). Revalider une version suivante, plus tard, ne relance rien. */
  app.post(`${P}/:setId/validate`, wrap((req, res) => {
    const p = actifOu409(lire(req));
    exigerLibre(p);
    criteres.valider(p, Number(req.params.setId));
    let job = null;
    if (p.kind === 'task' && p.task.status === 'criteria') {
      const fraiche = taskById(p.id);
      job = fraiche.converge_after && !fraiche.plan_first ? jobs.startConvergeSessionJob(p.id, {}) : jobs.startTaskJob(p.id, 'run', {});
    }
    res.json({ ...vue(relu(p)), job });
  }));

  // « Renvoyer mes retours » : une nouvelle version, relevée par l'agent avec ces retours. L'ancienne n'est plus validable.
  app.post(`${P}/:setId/revise`, wrap(async (req, res) => {
    const p = actifOu409(lire(req));
    await gardes(p, req.body, { surBase: true });
    const retours = String((req.body || {}).retours || '').trim();
    if (!retours) throw criteres.erreur('retours-requis', 400);
    const s = criteres.lireVersion(Number(req.params.setId));
    if (!criteres.aLui(p, s)) throw criteres.erreur('introuvable', 404);
    exigerLibre(p);
    res.json(lancer(p, 'releve', optsReleve(req.body, { retours, depuis: s.id })));
  }));

  // Les réponses aux questions du relevé : un nouveau relevé, avec elles.
  app.post(`${P}/:setId/answer`, wrap(async (req, res) => {
    const p = actifOu409(lire(req));
    await gardes(p, req.body, { surBase: true });
    exigerLibre(p);
    criteres.repondre(p, Number(req.params.setId), (req.body || {}).reponses);
    res.json(lancer(p, 'releve', { depuis: Number(req.params.setId), reponses: true }));
  }));

  /* CE QUI VA PARTIR À L'AGENT DU RELEVÉ : la demande (modifiable) et le prompt entier. `POST` pour l'aperçu d'une
     demande ajustée, `GET` pour celle par défaut. Rien n'est lancé, rien n'est écrit. */
  const apercuReleve = (req, res) => {
    const p = actifOu409(lire(req));
    const b = req.method === 'POST' ? (req.body || {}) : req.query;
    res.json(releve.apercu(p, {
      demande: b.demande != null ? String(b.demande) : null,
      retours: b.retours ? String(b.retours) : '',
      depuis: Number(b.depuis) || null,
      nouveau: !b.depuis,
    }));
  };
  app.get(`${P}/releve/preview`, wrap(apercuReleve));
  app.post(`${P}/releve/preview`, wrap(apercuReleve));

  /* UN NOUVEAU RELEVÉ, à la demande : jamais lancé seul. Il embarque les critères déjà définis (la version validée ou le
     brouillon en cours) et la demande vue et ajustée. Il ne lit que la base, gardée contre la branche par défaut. */
  app.post(`${P}/releve`, wrap(async (req, res) => {
    const p = actifOu409(lire(req));
    await gardes(p, req.body, { surBase: true });
    exigerLibre(p);
    res.json(lancer(p, 'releve', optsReleve(req.body, { nouveau: true })));
  }));

  // Le prompt de la lecture finale tel qu'il partira, avec la consigne facultative de l'humain.
  const apercuLecture = (req, res) => {
    const p = actifOu409(lire(req));
    const b = req.method === 'POST' ? (req.body || {}) : req.query;
    res.json(lecture.apercu(p, { consigne: b.consigne ? String(b.consigne) : '' }));
  };
  app.get(`${P}/check/preview`, wrap(apercuLecture));
  app.post(`${P}/check/preview`, wrap(apercuLecture));

  // « Vérifier les critères » : la lecture finale, à la main.
  app.post(`${P}/check`, wrap(async (req, res) => {
    const p = actifOu409(lire(req));
    await gardes(p, req.body);
    const consigne = String((req.body || {}).consigne || '').trim().slice(0, 4000);
    const checkId = lecture.mettreEnFile(p, { consigne });
    res.json({ ...lancer(p, 'check', { checkId, ...(consigne ? { consigne } : {}) }), check_id: checkId });
  }));

  // Trancher un critère : tenu, non tenu ou abandonné, raison obligatoire.
  app.post(`${P}/decide`, wrap((req, res) => {
    const p = actifOu409(lire(req));
    const b = req.body || {};
    criteres.trancher(p, String(b.cid || ''), String(b.decision || ''), b.reason);
    res.json(vue(relu(p)));
  }));

  // Publier sur le ticket : les critères validés, ou le verdict. Toujours un geste ; un commentaire mis à jour, pas deux.
  app.post(`${P}/jira`, wrap(async (req, res) => {
    const p = actifOu409(lire(req));
    const quoi = (req.body || {}).quoi === 'verdict' ? 'verdict' : 'criteres';
    const r = await jiraCriteres.publier(p, quoi, { demo: isDemo() });
    res.json({ ...vue(relu(p)), publie: r });
  }));

  // « Éprouver les critères » (second lot) : une épreuve ciblée sur les lignes d'appui des critères prouvés par un test.
  app.post(`${P}/probe`, wrap(async (req, res) => {
    const p = actifOu409(lire(req));
    const r = await pontEpreuve.preparer(p, (req.body || {}).verifier_id);
    const jobsLances = r.probes.map((x) => startProbeJob(x.id).id);
    res.json({ ...vue(relu(p)), probes: r.probes.map((x) => x.id), job_ids: jobsLances });
  }));
}

module.exports = { vue };
