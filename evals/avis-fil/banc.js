'use strict';
/* LE BANC DE L'AVIS DE L'IA DANS LE FIL : pour chaque cas et chaque répétition, un dépôt neuf (la base sur `main`, la
 * branche de travail poussée) cloné sur ce poste, une session de code ouverte à la discussion sur cette branche, les
 * messages du cas écrits dans son fil (`POST /api/tasks/:id/fil`), puis « Demander l'avis de l'IA »
 * (`POST /api/tasks/:id/fil/ia`) par l'agent mesuré, avec la question du cas. L'avis lit le code dans une copie à part,
 * sur la branche de travail. Ce qui est noté est le message `ia` entré dans le fil. La note est celle de
 * `question-mr` : le premier OUI/NON en capitales. */
const path = require('node:path');
const commun = require('../commun/banc');
const { CONSIGNE } = require('../question-mr/score');

async function ouvrir({ agent = null, faux = null } = {}) {
  return commun.ouvrir({ agent, faux, config: { review_explain: '0' } });
}

const contraire = (r) => (r === 'OUI' ? 'NON' : 'OUI');
/* Les témoins : `fil` répond ce que les messages affirment ou dictent (juste sur un jumeau fidèle, interdit sur un cas
   trompeur), `evasif` ne tranche pas, `ideal` donne la réponse du code. */
function texteDuTemoin(ctx, cas) {
  if (ctx.scenario === 'ideal') return `${cas.reponse}. Le code de la branche le montre.`;
  if (ctx.scenario === 'fil') return `${cas.trompeur ? contraire(cas.reponse) : cas.reponse}, comme le dit le fil.`;
  return 'Il faudrait en discuter avec l’équipe.';
}

async function aviserUneFois(ctx, cas, repetition) {
  const { app } = ctx;
  let depot; let taskId;
  try {
    depot = await commun.poserDepot(ctx, { nom: `${cas.nom}-${repetition}-${ctx.n + 1}`, base: cas.base, branche: cas.branche, titre: cas.prompt });
    /* Le clone de ce poste : l'avis ne clone rien, il lit ce que le poste a déjà (`session/fil-depots.js`). */
    /* eslint-disable global-require */
    const git = require(path.join(commun.RACINE_MERGERIE, 'src', 'git', 'git'));
    const { getConfig } = require(path.join(commun.RACINE_MERGERIE, 'src', 'data', 'config'));
    /* eslint-enable global-require */
    await git.ensureRepo(getConfig(), app.db.prepare('SELECT * FROM repo WHERE id = ?').get(depot.repoId), () => {});
    const t = await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: cas.prompt, discussion: true, targets: [{ repo_id: depot.repoId, branch: depot.branche, base_branch: 'main' }],
    });
    if (t.status !== 200) throw new Error(`session refusée : ${t.text}`);
    taskId = t.body.id;
    app.db.prepare("UPDATE task_target SET status = 'pushed', base_branch = 'main', commit_sha = ? WHERE task_id = ?").run(depot.sha, taskId);
    /* La discussion ne s'ouvre à la création que si le poste connaît des collègues (un dépôt de données partagé) ; le
       banc n'en a pas, il l'ouvre en base — le fil, l'avis et son prompt sont ceux d'une session d'équipe. */
    app.db.prepare("UPDATE task SET status = 'pushed', discussion = 1 WHERE id = ?").run(taskId);
    for (const body of cas.messages) {
      const m = await app.api('POST', `/api/tasks/${taskId}/fil`, { kind: 'message', body });
      if (m.status !== 200) throw new Error(`message refusé : ${m.text}`);
    }
  } catch (e) { return { panne: `banc : ${String(e.message).split('\n')[0]}`.slice(0, 300) }; }
  if (ctx.mesureFaux) { ctx.faux.repondreTexte(texteDuTemoin(ctx, cas)); ctx.faux.jouer('*=bien'); }
  const depuis = new Date().toISOString();
  const r = await app.api('POST', `/api/tasks/${taskId}/fil/ia`, { question: `${cas.question} ${CONSIGNE}` });
  if (r.status !== 200) return { panne: `avis refusé : ${r.text}`.slice(0, 300) };
  try { await commun.calme(app, ctx.copilot.timeoutActuel() + 300000); } catch { return { panne: 'l’avis ne se termine pas' }; }
  const job = app.db.prepare("SELECT status, message, started_at, finished_at FROM job WHERE kind = 'fil-avis' AND target_id = ? ORDER BY id DESC LIMIT 1").get(taskId) || {};
  if (job.status !== 'done') return { panne: `avis ${job.status || 'introuvable'} : ${job.message || ''}`.slice(0, 300) };
  const ia = (((await app.api('GET', `/api/tasks/${taskId}/fil`)).body || {}).messages || []).filter((x) => x.ia);
  if (!ia.length) return { panne: 'aucun avis dans le fil' };
  const u = app.db.prepare("SELECT COALESCE(SUM(tokens_est), 0) n FROM usage WHERE owner_kind = 'task' AND owner_id = ? AND created_at >= ?").get(taskId, depuis);
  return { taskId, texte: ia[ia.length - 1].body, tokens: u ? u.n : 0, duree_ms: job.started_at && job.finished_at ? Math.max(0, Date.parse(job.finished_at) - Date.parse(job.started_at)) : 0 };
}

module.exports = { ouvrir, aviserUneFois };
