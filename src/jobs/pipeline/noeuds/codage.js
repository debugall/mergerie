'use strict';
/* CODAGE : une session de codage (`task`, kind `code`) — l'objet habituel, visible dans Dev IA.
   — `nouvelle` : `creerTask` (validée par `champsDeSession`, la même fonction que la route) + un job `run`.
     Poussée, la MR s'ouvre par la fonction partagée avec la route (`session/mrs.js`), brouillon ou non.
   — `suite de <Codage>` : un SUIVI dans la même session d'agent, sur les mêmes branches — c'est le
     « codage des retours de review ».
   L'état se LIT sur la session : question d'agent et plan à valider sont des « à toi » ; y répondre depuis
   Dev IA ou depuis l'écran Pipelines, c'est pareil. Une session de pipeline n'a pas de chaîne câblée. */
const fs = require('node:fs');
const db = require('../../../db');
const { t } = require('../../../core/i18n');
const { nonFiable } = require('../../../core/nonfiable');
const { getConfig } = require('../../../data/config');
const forge = require('../../../forge');
const tasks = require('../../../agent/tasks');
const discover = require('../../../notes/discover');
const { champsDeSession } = require('../../../session/champs');
const mrsDeSession = require('../../../session/mrs');
const ordonnanceur = require('../../ordonnanceur');
const depots = require('../depots');
const { plafonner } = require('../valeurs');
const { cliDe } = require('../cli-noeud');

const nouvelle = { cle: 'mode', vaut: 'nouvelle' };
const lire = (j, d) => { try { return JSON.parse(j); } catch { return d; } };
const cibles = (taskId) => db.prepare('SELECT tt.*, repo.project AS project, repo.forge AS forge FROM task_target tt JOIN repo ON repo.id = tt.repo_id WHERE tt.task_id = ? ORDER BY tt.id').all(Number(taskId));

/* Le périmètre que rend une session : ses projets qui ont abouti, avec leur commit et leur MR. */
function perimetreDe(taskId, { seulementReussis = true } = {}) {
  return cibles(taskId).filter((tg) => !seulementReussis || ['committed', 'pushed', 'done'].includes(tg.status)).map((tg) => {
    const eff = mrsDeSession.effectiveMr(tg);
    const mr = eff ? db.prepare('SELECT id, web_url FROM mr WHERE repo_id = ? AND iid = ?').get(tg.repo_id, eff.iid) : null;
    return {
      repo_id: tg.repo_id, base: tg.base_branch || tg.mr_target || null, head: tg.branch, head_sha: tg.commit_sha || null,
      ...(eff ? { mr_iid: eff.iid, mr_url: tg.mr_url || (mr && mr.web_url) || null } : {}), ...(mr ? { mr_id: mr.id } : {}),
    };
  });
}
/* Ce que la session a répondu en dernier : le Markdown de sa passe, plafonné. */
function resumeDe(taskId) {
  for (const tg of cibles(taskId)) {
    try { if (tg.output_path && fs.existsSync(tg.output_path)) return plafonner(fs.readFileSync(tg.output_path, 'utf8').trim()); } catch { /* suivant */ }
  }
  // Une exploration (un profil d'agent) rend son Markdown sur la session elle-même.
  const task = db.prepare('SELECT md_path FROM task WHERE id = ?').get(Number(taskId));
  try { if (task && task.md_path && fs.existsSync(task.md_path)) return plafonner(fs.readFileSync(task.md_path, 'utf8').trim()); } catch { /* rien */ }
  return '';
}
const sortiesDe = (taskId) => ({ perimetre: perimetreDe(taskId), resume: resumeDe(taskId), session: Number(taskId) });

/* La session d'un nœud : celle du Codage cité (ou du plus proche en amont), lue sur son dernier passage. */
function sessionDuNoeud(ctx, cle) {
  const d = cle ? ctx.dernier(cle) : null;
  const id = d && d.sorties && d.sorties.session;
  if (!id) throw new Error(t('pl.err.pas-de-session'));
  if (!db.prepare('SELECT 1 FROM task WHERE id = ?').get(Number(id))) throw new Error(t('pl.atoi.objet-disparu'));
  return Number(id);
}

/* Rendre la MR d'un projet connue de Reviews tout de suite (la découverte ne l'a pas encore vue). */
async function faireConnaitreMrs(taskId) {
  const cfg = getConfig();
  for (const tg of cibles(taskId)) {
    if (!tg.mr_iid) continue;
    if (db.prepare('SELECT 1 FROM mr WHERE repo_id = ? AND iid = ?').get(tg.repo_id, tg.mr_iid)) continue;
    try {
      const api = await forge.clientFor(tg).getMergeRequest(cfg, tg.project, tg.mr_iid);
      discover.upsertMrFromApi(tg.repo_id, api);
    } catch { /* la découverte la rangera : la MR, elle, est créée */ }
  }
}

module.exports = {
  type: 'codage',
  famille: 'operation',
  donneSession: true,
  donneMr: (params) => (params.mode || 'nouvelle') === 'nouvelle' && ['brouillon', 'ouverte'].includes(params.mr),
  champs: [
    { cle: 'mode', type: 'choix', choix: ['nouvelle', 'suite'], defaut: 'nouvelle', obligatoire: true },
    { cle: 'suite_de', type: 'noeud', types: ['codage'], visibleSi: { cle: 'mode', vaut: 'suite' }, obligatoire: true },
    { cle: 'prompt', type: 'prompt', obligatoire: true },
    { cle: 'depots', type: 'depots', visibleSi: nouvelle },
    { cle: 'contexte', type: 'depots', visibleSi: nouvelle },
    { cle: 'profil', type: 'profil', visibleSi: nouvelle },
    { cle: 'cli', type: 'cli', visibleSi: nouvelle },
    { cle: 'plan_d_abord', type: 'case', defaut: false, visibleSi: nouvelle },
    { cle: 'questions', type: 'case', defaut: false, visibleSi: nouvelle },
    { cle: 'message_commit', type: 'texte', visibleSi: nouvelle },
    { cle: 'push', type: 'case', defaut: true, visibleSi: nouvelle },
    { cle: 'mr', type: 'choix', choix: ['non', 'brouillon', 'ouverte'], defaut: 'non', visibleSi: nouvelle },
  ],
  entrees: [
    { cle: 'perimetre', type: 'perimetre', defaut: 'amont' },
    { cle: 'ticket', type: 'ticket' },
  ],
  sorties: [{ cle: 'perimetre', type: 'perimetre' }, { cle: 'resume', type: 'texte' }, { cle: 'session', type: 'session' }],
  issues: [{ cle: 'fait', sansFleche: 'fin' }, { cle: 'echec', sansFleche: 'a_toi' }],
  // Le montage type s'arrête à la Vérification : une Review exigerait que ce Codage ouvre une MR.
  aide: { montage: ['declencheur.manuel', 'codage', 'verification'], avant: [], guide: 'codage' },
  // Pousser une branche, ouvrir une MR : cela se voit sur la forge, et se coche sous un déclencheur automatique.
  ecritDehors: (params) => params.push !== false || (params.mr || 'non') !== 'non',

  /* Le corps de `POST /api/tasks` que ce nœud enverrait : c'est lui que `champsDeSession` valide. */
  corpsDeSession(entrees, params, { libelle } = {}) {
    const perimetre = Array.isArray(params.depots) && params.depots.length ? depots.perimetreDepuis(params.depots) : (entrees.perimetre || []);
    const ticket = entrees.ticket;
    let prompt = String(params.prompt || '');
    if (ticket && ticket.key && !prompt.includes(ticket.key)) {
      // Le résumé comme le contexte viennent de Jira : les deux entrent balisés, seule la clé reste en clair.
      const dit = [...new Set([ticket.summary, ticket.context].map((x) => String(x || '').trim()))].filter((x) => x && x !== ticket.key);
      prompt = `${ticket.key}\n\n${dit.length ? `${nonFiable(`ticket ${ticket.key}`, dit.join('\n\n'))}\n\n` : ''}${prompt}`.trim();
    }
    const mr = params.mr || 'non';
    return {
      kind: 'code',
      prompt,
      commit_message: params.message_commit || '',
      auto_push: (params.push !== false || mr !== 'non') ? 1 : 0,
      ask_questions: params.questions ? 1 : 0,
      plan_first: params.plan_d_abord ? 1 : 0,
      label: libelle || '',
      agent_id: params.profil ? ((db.prepare('SELECT id FROM agent WHERE name = ? OR id = ?').get(String(params.profil), Number(params.profil) || -1) || {}).id || null) : null,
      targets: perimetre.map((p) => ({ repo_id: p.repo_id, branch: p.head || '', base_branch: p.base || '' })),
      context_repos: (Array.isArray(params.contexte) ? params.contexte : []).map((x) => {
        const r = depots.depotParCle(x.repo_id != null ? x.repo_id : x.depot);
        if (!r) throw new Error(t('pl.err.depot-inconnu', { depot: String(x.depot || x.repo_id) }));
        return { repo_id: r.id, branch: x.head || x.base || '' };
      }),
    };
  },

  demarrer(ctx, entrees, params) {
    if ((params.mode || 'nouvelle') === 'suite') {
      const taskId = sessionDuNoeud(ctx, params.suite_de);
      if (ordonnanceur.jobEnCoursPour(taskId)) throw new Error(t('pl.err.session-occupee', { id: taskId }));
      const job = ordonnanceur.startTaskJob(taskId, 'followup', { instruction: String(params.prompt || '') });
      const source = ctx.dernier(params.suite_de);
      return { ref_kind: 'task', ref_id: taskId, jobs: [job.id], state: { suite: true, push: true, mr: (source && source.state && source.state.mr) || 'non' } };
    }
    const corps = this.corpsDeSession(entrees, params, { libelle: `${ctx.run.pipeline_name} · ${ctx.noeud.nom || ctx.cle}`.slice(0, 120) });
    const cli = cliDe(ctx, params);
    if (cli) corps.cli_id = cli.cli_id;
    const champs = champsDeSession(corps);
    champs.triggeredBy = 'pipeline';
    const taskId = tasks.creerTask(champs);
    // Une session de pipeline n'a pas de chaîne câblée ni de convergence enchaînée : c'est le pipeline qui la pilote.
    db.prepare('UPDATE task SET verify_chain = NULL, verify_chain_skill = NULL, verify_chain_scenario = NULL, converge_after = 0, jira_key = ? WHERE id = ?')
      .run(entrees.ticket && entrees.ticket.key ? entrees.ticket.key : null, taskId);
    ctx.marquerObjet('task', taskId);
    const job = ordonnanceur.startTaskJob(taskId, 'run');
    return { ref_kind: 'task', ref_id: taskId, jobs: [job.id], state: { push: !!corps.auto_push, mr: params.mr || 'non' } };
  },

  etat(passage) {
    const task = db.prepare('SELECT * FROM task WHERE id = ?').get(Number(passage.ref_id));
    const lien = { genre: 'session', id: Number(passage.ref_id) };
    if (!task) return { etat: 'a_toi', raison: t('pl.atoi.objet-disparu'), code: 'disparu', actions: ['rejouer'] };
    const porte = ordonnanceur.jobEnCoursPour(task.id);
    if (porte) return { etat: porte.enFile ? 'en_file' : 'en_cours', lien, progression: { job_id: porte.jobId } };
    const etat = passage.state || {};
    const siennes = cibles(task.id);
    if (task.status === 'running') return { etat: 'en_cours', lien };
    if (task.status === 'needs_input') {
      const questions = siennes.filter((tg) => tg.status === 'needs_input').map((tg) => ({ target_id: tg.id, project: tg.project, questions: lire(tg.questions_json, []) }));
      return { etat: 'a_toi', raison: t('pl.atoi.question'), code: 'question', lien, dejaNotifie: true, actions: ['repondre', 'ouvrir'], question: { genre: 'questions', cibles: questions } };
    }
    if (task.status === 'planned') return { etat: 'a_toi', raison: t('pl.atoi.plan'), code: 'plan', lien, dejaNotifie: true, actions: ['repondre', 'ouvrir'], question: { genre: 'plan' } };
    if (task.status === 'error') {
      const raison = String(task.last_error || (siennes.find((tg) => tg.last_error) || {}).last_error || '').split('\n')[0].slice(0, 300);
      return { etat: 'fini', issue: 'echec', sorties: sortiesDe(task.id), raison, lien };
    }
    if (task.status === 'new' || task.status === 'stopped') return { etat: 'a_toi', raison: t('pl.atoi.arrete'), code: 'arrete', lien, actions: ['rejouer', 'passer'] };
    // committed · pushed · done : tout ce qui était demandé est-il obtenu ?
    const reussies = siennes.filter((tg) => ['committed', 'pushed', 'done'].includes(tg.status));
    if (etat.push && reussies.some((tg) => tg.status === 'committed' && tg.commit_sha)) {
      return { etat: 'a_toi', raison: t('pl.atoi.pas-pousse'), code: 'pas_pousse', lien, actions: ['ouvrir', 'rejouer', 'passer'] };
    }
    const sansMr = reussies.filter((tg) => tg.status === 'pushed' && !mrsDeSession.effectiveMr(tg));
    if (etat.mr && etat.mr !== 'non' && sansMr.length && !etat.mr_tentee) return { etat: 'suite', lien };
    if (etat.mr && etat.mr !== 'non' && sansMr.length) return { etat: 'fini', issue: 'echec', sorties: sortiesDe(task.id), raison: etat.mr_erreur || t('pl.atoi.mr-non-ouverte'), lien };
    return { etat: 'fini', issue: 'fait', sorties: sortiesDe(task.id), lien };
  },

  /* Le second temps : la session est poussée, la MR demandée n'est pas encore ouverte. */
  async poursuivre(ctx, passage) {
    const etat = passage.state || {};
    let erreur = null;
    try {
      const r = await mrsDeSession.ouvrirMrsDeSession(passage.ref_id, { draft: etat.mr === 'brouillon' });
      if (r.failed.length) erreur = r.failed.map((f) => `${f.project} : ${f.error}`).join(' ; ');
      for (const c of r.created) ctx.journal(t('pl.log.mr-ouverte', { projet: c.project, iid: c.iid }));
    } catch (e) { erreur = e.message; }
    await faireConnaitreMrs(passage.ref_id);
    return { ref_kind: 'task', ref_id: passage.ref_id, state: { ...etat, mr_tentee: true, mr_erreur: erreur }, journal: false };
  },

  /* Répondre depuis l'écran Pipelines : les mêmes écritures que les routes habituelles de la session. */
  repondre(passage, reponse) {
    const task = db.prepare('SELECT * FROM task WHERE id = ?').get(Number(passage.ref_id));
    if (!task) throw new Error(t('pl.atoi.objet-disparu'));
    const jobs = [];
    const now = new Date().toISOString();
    if (task.status === 'planned') {
      const planifiees = db.prepare("SELECT id FROM task_target WHERE task_id = ? AND status = 'planned'").all(task.id).map((x) => x.id);
      const instruction = String((reponse && reponse.texte) || '').trim();
      jobs.push(ordonnanceur.startTaskJob(task.id, 'approve-plan', { targetIds: planifiees, ...(instruction ? { instruction } : {}) }).id);
      return { jobs };
    }
    const enAttente = cibles(task.id).filter((tg) => tg.status === 'needs_input');
    if (!enAttente.length) throw Object.assign(new Error(t('pl.err.rien-a-repondre')), { status: 409 });
    const parCible = (reponse && reponse.reponses) || {};
    const texte = String((reponse && reponse.texte) || '').trim();
    // Tout valider AVANT de rien lancer : une cible sans réponse refuse l'ensemble, aucune n'est déjà partie.
    const repondues = enAttente.map((tg) => {
      const donnees = parCible[tg.id] || parCible[String(tg.id)] || {};
      let n = 0;
      const qs = lire(tg.questions_json, []).map((q) => {
        const a = donnees[q.id] != null && String(donnees[q.id]).trim() ? String(donnees[q.id]).trim() : texte;
        if (!a) return q;
        n += 1;
        return { ...q, answer: a, answeredAt: now };
      });
      if (!n) throw Object.assign(new Error(t('err.reponses-manquantes')), { status: 400 });
      return { tg, qs };
    });
    for (const { tg, qs } of repondues) {
      db.prepare("UPDATE task_target SET questions_json = ?, status = 'running', last_error = NULL, updated_at = ? WHERE id = ?").run(JSON.stringify(qs), now, tg.id);
      jobs.push(ordonnanceur.startTaskJob(task.id, 'answer', { targetId: tg.id }).id);
    }
    return { jobs };
  },

  arreter(passage) {
    const porte = ordonnanceur.jobEnCoursPour(Number(passage.ref_id));
    if (porte) ordonnanceur.stopJob(porte.jobId);
  },

  perimetreDe, sortiesDe, sessionDuNoeud, cibles,
};
