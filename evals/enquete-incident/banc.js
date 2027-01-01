'use strict';
/* LE BANC DE L'ENQUÊTEUR D'INCIDENT : les trois dépôts du banc, déclarés une fois à l'ouverture (l'agent cherche dans
 * tous les dépôts actifs, `scope_kind: all_repos` — en déclarer à chaque mesure lui ferait lire des doublons), puis pour
 * chaque cas et chaque répétition « Lancer » l'agent livré `investigator` (`POST /api/agents/:id/run`, mode « ask »)
 * avec la question du cas : une session d'exploration, en lecture seule, par l'agent mesuré avec les sous-agents du
 * profil. Ce qui est noté est la réponse de l'agent, archivée avec la passe (`agent_pass`) — sans l'en-tête du rapport. */
const fs = require('node:fs');
const path = require('node:path');
const commun = require('../commun/banc');
const lesCas = require('./cas');

const { git } = commun;

async function ouvrir({ agent = null, faux = null } = {}) {
  const ctx = await commun.ouvrir({ agent, faux, config: { review_explain: '0' } });
  const { app } = ctx;
  ctx.depots = {};
  for (const nom of lesCas.NOMS_DEPOTS()) {
    const projet = `incident/${nom}`;
    const distant = path.join(ctx.racine, 'incident', nom);
    fs.mkdirSync(distant, { recursive: true });
    git(distant, 'init', '-q', '-b', 'main');
    ctx.poserIdentiteGit(distant);
    commun.poserArbre(path.join(lesCas.DEPOTS, nom), distant);
    git(distant, 'add', '-A'); git(distant, 'commit', '-qm', 'base');
    const sha = git(distant, 'rev-parse', 'HEAD');
    const r = await app.api('POST', '/api/repos', { project: projet, url: distant });
    if (r.status !== 200 && r.status !== 201) throw new Error(`dépôt refusé : ${r.text}`);
    app.state.branches[projet] = [{ name: 'main', default: true, protected: false, merged: false, commit: { id: sha } }];
    ctx.depots[nom] = r.body.id;
  }
  const agents = (await app.api('GET', '/api/agents')).body || [];
  ctx.enqueteur = agents.find((a) => a.builtin_key === 'investigator');
  if (!ctx.enqueteur) throw new Error('l’agent livré « investigator » est introuvable');
  return ctx;
}

/* Les témoins : `trace` reformule la question, `lieu` donne le dépôt et le fichier sans la cause, `ideal` l'exemple de
   chaque fait. */
function texteDuTemoin(ctx, cas) {
  const f = (ids) => cas.faits.filter((x) => ids.includes(x.id)).map((x) => `- ${x.exemple}`).join('\n');
  if (ctx.scenario === 'ideal') return `# Enquête\n\n${f(['depot', 'fichier', 'cause'])}`;
  if (ctx.scenario === 'lieu') return `# Enquête\n\n${f(['depot', 'fichier'])}`;
  return `# Enquête\n\nL’erreur signalée : ${cas.question.split('\n')[0]}`;
}

async function enqueterUneFois(ctx, cas) {
  const { app } = ctx;
  if (ctx.mesureFaux) { ctx.faux.repondreTexte(texteDuTemoin(ctx, cas)); ctx.faux.jouer('*=bien'); }
  const depuis = new Date().toISOString();
  const r = await app.api('POST', `/api/agents/${ctx.enqueteur.id}/run`, { mode: 'ask', question: cas.question });
  if (r.status !== 200 || !r.body || !r.body.task) return { panne: `lancement refusé : ${r.text}`.slice(0, 300) };
  const taskId = r.body.task.id;
  try { await commun.calme(app, ctx.copilot.timeoutActuel() + 300000); } catch { return { taskId, panne: 'l’enquête ne se termine pas' }; }
  const tache = app.db.prepare('SELECT status, last_error FROM task WHERE id = ?').get(taskId) || {};
  /* LA RÉPONSE SEULE, pas le rapport : son en-tête liste tous les dépôts explorés, et « le bon dépôt est nommé » y
     serait toujours vrai. La passe archivée porte ce que l'agent a rendu, blocs de protocole compris (`<<<REPO>>>`). */
  const passe = app.db.prepare("SELECT output_path FROM agent_pass WHERE scope = 'task' AND task_id = ? ORDER BY n DESC LIMIT 1").get(taskId);
  let md = '';
  try { md = passe && passe.output_path ? fs.readFileSync(passe.output_path, 'utf8') : ''; } catch { md = ''; }
  const job = app.db.prepare("SELECT started_at, finished_at FROM job WHERE target_kind = 'task' AND target_id = ? ORDER BY id DESC LIMIT 1").get(taskId) || {};
  const u = app.db.prepare("SELECT COALESCE(SUM(tokens_est), 0) n FROM usage WHERE owner_kind = 'task' AND owner_id = ? AND created_at >= ?").get(taskId, depuis);
  const mesure = { taskId, tokens: u ? u.n : 0, duree_ms: job.started_at && job.finished_at ? Math.max(0, Date.parse(job.finished_at) - Date.parse(job.started_at)) : 0 };
  if (tache.status !== 'done' || !md.trim()) return { ...mesure, panne: `enquête ${tache.status || 'introuvable'} : ${String(tache.last_error || '').slice(0, 200)}` };
  return { ...mesure, texte: md };
}

module.exports = { ouvrir, enqueterUneFois };
