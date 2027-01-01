'use strict';
/* LE BANC DE LA CONNAISSANCE PÉRIMÉE : pour chaque cas et chaque répétition, un dépôt neuf déclaré à Mergerie, un agent de
 * domaine créé par l'API sur ce dépôt (sans cartographie : `later`), sa connaissance posée telle que le cas l'écrit
 * (« Corriger à la main »), puis « Demander » avec la question du cas. Le prompt, le fichier `knowledge.md` écrit pour
 * l'agent, le bloc STALE au nonce de l'agent et son rangement sur la version en service : le vrai chemin du serveur.
 * Le banc lit les écarts rangés pour CE run et les juge note par note.
 *
 * L'agent mesuré répond directement (aucune autre passe ne tourne) : le faux agent des tests ne sert qu'aux témoins. */
const fs = require('node:fs');
const path = require('node:path');
const commun = require('../commun/banc');
const lesCas = require('./cas');

const { git } = commun;

async function ouvrir({ agent = null, faux = null } = {}) {
  const ctx = await commun.ouvrir({ agent, faux, config: { review_explain: '0' } });
  // eslint-disable-next-line global-require
  ctx.protocole = require(path.join(commun.RACINE_MERGERIE, 'src', 'agent', 'protocol'));
  return ctx;
}

/* Les témoins : `ideal` (un écart par note périmée), `tout` (chaque note signalée, justes comprises), `muet` (une
   réponse sans bloc STALE). Le bloc porte le nonce de l'agent, calculé comme le serveur le calcule. */
function scenariser(ctx, cas, agentId, projet) {
  if (!ctx.mesureFaux) return;
  const nonce = ctx.protocole.nonceAgentRun(agentId);
  const ecarts = ctx.scenario === 'ideal' ? lesCas.ecartsIdeaux(cas, projet)
    : ctx.scenario === 'tout' ? cas.notes.map((n) => ({ project: projet, path: n.chemin, note: `ne colle plus : ${n.texte}` })) : [];
  const bloc = ecarts.length ? `\n\n<<<STALE ${nonce}\n${ecarts.map((g) => `${g.project} | ${g.path} | ${g.note}`).join('\n')}\nSTALE ${nonce}>>>\n` : '';
  ctx.faux.repondreTexte(`# Réponse\n\nLu dans le dépôt (faux agent).${bloc}`);
  ctx.faux.repondreFichiers({});
  ctx.faux.jouer('*=bien');
}

/** Un « Demander » du cas : les écarts rangés pour ce run, ou `{ panne }`. */
async function demanderUneFois(ctx, cas, repetition) {
  const { app } = ctx;
  ctx.n += 1;
  const projet = `eval/${cas.nom}-${repetition}-${ctx.n}`;
  let agentId;
  try {
    const distant = path.join(ctx.racine, `${cas.nom}-${repetition}-${ctx.n}`);
    fs.mkdirSync(distant, { recursive: true });
    git(distant, 'init', '-q', '-b', 'main');
    ctx.poserIdentiteGit(distant);
    commun.poserArbre(cas.depot, distant);
    git(distant, 'add', '-A'); git(distant, 'commit', '-qm', 'état actuel');
    const r = await app.api('POST', '/api/repos', { project: projet, url: distant });
    if (r.status !== 200 && r.status !== 201) throw new Error(`dépôt refusé : ${r.text}`);
    const a = await app.api('POST', '/api/agents/domain', { later: true, name: `Domaine ${cas.nom} ${ctx.n}`, subject: cas.sujet, repos: [{ repo_id: r.body.id }] });
    if (![200, 201].includes(a.status) || !a.body.id) throw new Error(`agent refusé : ${a.text}`);
    agentId = a.body.id;
    const k = await app.api('PUT', `/api/agents/${agentId}/knowledge`, { content: cas.connaissance });
    if (k.status !== 200) throw new Error(`connaissance refusée : ${k.text}`);
  } catch (e) { return { panne: `banc : ${String(e.message).split('\n')[0]}`.slice(0, 300) }; }
  scenariser(ctx, cas, agentId, projet);
  const depuis = new Date().toISOString();
  const run = await app.api('POST', `/api/agents/${agentId}/run`, { mode: 'ask', question: cas.question });
  if (run.status !== 200) return { panne: `« Demander » refusé : ${run.text}`.slice(0, 300) };
  const taskId = run.body.task && (run.body.task.id || run.body.task);
  try { await commun.calme(app, ctx.copilot.timeoutActuel() + 300000); } catch { return { panne: 'la question ne se termine pas' }; }
  const tache = app.db.prepare('SELECT status, last_error, md_path FROM task WHERE id = ?').get(taskId);
  if (!tache || tache.status !== 'done') return { panne: `question en erreur : ${String((tache && tache.last_error) || (tache && tache.status) || '?').slice(0, 200)}` };
  const v = app.db.prepare("SELECT gaps_json FROM agent_knowledge WHERE agent_id = ? AND status = 'active' ORDER BY version DESC LIMIT 1").get(agentId);
  let gaps = [];
  try { gaps = JSON.parse((v && v.gaps_json) || '[]').filter((g) => g.task_id === taskId); } catch { gaps = []; }
  const u = app.db.prepare("SELECT COALESCE(SUM(tokens_est), 0) n FROM usage WHERE owner_kind = 'task' AND owner_id = ? AND created_at >= ?").get(taskId, depuis);
  const job = app.db.prepare("SELECT started_at, finished_at FROM job WHERE target_kind = 'task' AND target_id = ? ORDER BY id DESC LIMIT 1").get(taskId) || {};
  let reponse = '';
  try { reponse = tache.md_path ? fs.readFileSync(tache.md_path, 'utf8').slice(-3000) : ''; } catch { reponse = ''; }
  return {
    taskId, agentId, ecarts: gaps.map((g) => ({ project: g.project, path: g.path, note: g.note })), reponse,
    tokens: u ? u.n : 0, duree_ms: job.started_at && job.finished_at ? Math.max(0, Date.parse(job.finished_at) - Date.parse(job.started_at)) : 0,
  };
}

module.exports = { ouvrir, scenariser, demanderUneFois };
