'use strict';
/* LE BANC DE LA PRÉCISION TECHNIQUE D'UN TICKET : pour chaque cas et chaque répétition, un dépôt neuf (le code sur
 * `main`), un ticket servi par le faux Jira du harnais, puis « Analyser » (`POST /api/jira/spec`, sans questions au
 * développeur) : une session d'exploration, en lecture seule, par l'agent mesuré. Ce qui est noté est la proposition
 * que l'écran affiche (`GET /api/jira/spec/:key`, `markdown`) — le bloc `<<<SPEC>>>` extrait de la réponse. */
const fs = require('node:fs');
const path = require('node:path');
const commun = require('../commun/banc');

const { git } = commun;

async function ouvrir({ agent = null, faux = null } = {}) {
  const ctx = await commun.ouvrir({ agent, faux, config: { review_explain: '0' } });
  const { app } = ctx;
  const r = await app.configure({ jira_url: app.gitlabUrl, jira_email: 'eval@example.com', jira_token: 'jeton-eval', jira_watch_minutes: '0' });
  if (r && r.status && r.status !== 200) throw new Error(`réglages Jira refusés : ${r.text}`);
  return ctx;
}

const bloc = (corps) => `<<<SPEC {nonce:SPEC}\n${corps}\nSPEC {nonce:SPEC}>>>`;
/* Les témoins : `ticket` reformule le ticket, `partiel` ne donne que les fichiers, `ideal` l'exemple de chaque fait. */
function texteDuTemoin(ctx, cas) {
  const f = (ids) => cas.faits.filter((x) => ids(x)).map((x) => `- ${x.exemple}`).join('\n');
  if (ctx.scenario === 'ideal') return bloc(`## Analyse\n\n${f(() => true)}`);
  if (ctx.scenario === 'partiel') return bloc(`## Dépôts concernés\n\n${f((x) => x.id === 'fichier')}`);
  return bloc(`## Besoin\n\n${cas.ticket.summary}. ${cas.ticket.description}`);
}

async function poserDepot(ctx, nom, arbre) {
  const projet = `eval/${nom}`;
  const distant = path.join(ctx.racine, nom);
  fs.mkdirSync(distant, { recursive: true });
  git(distant, 'init', '-q', '-b', 'main');
  ctx.poserIdentiteGit(distant);
  commun.poserArbre(arbre, distant);
  git(distant, 'add', '-A'); git(distant, 'commit', '-qm', 'base');
  const sha = git(distant, 'rev-parse', 'HEAD');
  const r = await ctx.app.api('POST', '/api/repos', { project: projet, url: distant });
  if (r.status !== 200 && r.status !== 201) throw new Error(`dépôt refusé : ${r.text}`);
  ctx.app.state.branches[projet] = [{ name: 'main', default: true, protected: false, merged: false, commit: { id: sha } }];
  return r.body.id;
}

const adf = (texte) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: texte }] }] });

async function preciserUneFois(ctx, cas, repetition) {
  const { app } = ctx;
  ctx.n += 1;
  /* Une clé par mesure : une spec par ticket, c'est son identité — la même clé reprendrait la spec précédente. */
  const [projetJira, num] = cas.ticket.key.split('-');
  const cle = `${projetJira}-${Number(num) * 1000 + ctx.n}`;
  let repoId;
  try {
    repoId = await poserDepot(ctx, `${cas.nom}-${repetition}-${ctx.n}`, cas.depot);
    app.state.jiraIssues[cle] = {
      key: cle,
      fields: {
        summary: cas.ticket.summary, description: adf(cas.ticket.description), project: { key: projetJira, name: 'Boutique' },
        status: { name: 'À faire', statusCategory: { key: 'new' } }, issuetype: { name: 'Story' }, updated: new Date().toISOString(),
      },
      comments: [],
    };
  } catch (e) { return { panne: `banc : ${String(e.message).split('\n')[0]}`.slice(0, 300) }; }
  if (ctx.mesureFaux) { ctx.faux.repondreTexte(texteDuTemoin(ctx, cas)); ctx.faux.jouer('*=bien'); }
  const depuis = new Date().toISOString();
  const r = await app.api('POST', '/api/jira/spec', { key: cle, repo_ids: [repoId], detail: 'synthese', include_epic: false, ask_questions: false });
  if (r.status !== 200) return { panne: `analyse refusée : ${r.text}`.slice(0, 300) };
  try { await commun.calme(app, ctx.copilot.timeoutActuel() + 300000); } catch { return { panne: 'l’analyse ne se termine pas' }; }
  const vue = ((await app.api('GET', `/api/jira/spec/${cle}`)).body || {}).spec || {};
  const taskId = vue.task_id;
  const job = taskId ? app.db.prepare("SELECT started_at, finished_at FROM job WHERE target_kind = 'task' AND target_id = ? ORDER BY id DESC LIMIT 1").get(taskId) || {} : {};
  const u = taskId ? app.db.prepare("SELECT COALESCE(SUM(tokens_est), 0) n FROM usage WHERE owner_kind = 'task' AND owner_id = ? AND created_at >= ?").get(taskId, depuis) : null;
  const mesure = { taskId, tokens: u ? u.n : 0, duree_ms: job.started_at && job.finished_at ? Math.max(0, Date.parse(job.finished_at) - Date.parse(job.started_at)) : 0 };
  if (vue.status !== 'proposed' || !vue.markdown) return { ...mesure, panne: `spec ${vue.status || 'introuvable'} : ${String(vue.last_error || '').slice(0, 200)}` };
  return { ...mesure, texte: vue.markdown };
}

module.exports = { ouvrir, preciserUneFois };
