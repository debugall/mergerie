'use strict';
/* LE BANC DE L'ORDRE D'UN PLAN : le dépôt commun poussé une fois et déclaré, les tickets du cas posés sur le faux Jira ;
 * pour chaque cas et chaque répétition, un plan créé par l'API comme depuis l'écran (ses tickets, ce dépôt, un chantier),
 * puis « Préparer le prompt » (qui lit Jira et compose la vraie consigne) et « Lancer ». Le banc lit l'ordre que le
 * serveur a tiré du bloc ORDRE — les points du plan, dans leur ordre et avec leur niveau — et le juge.
 *
 * L'agent mesuré répond directement (aucune autre passe ne tourne) : le faux agent des tests ne sert qu'aux témoins. */
const fs = require('node:fs');
const path = require('node:path');
const commun = require('../commun/banc');
const lesCas = require('./cas');

const { git, attendre } = commun;

const adf = (texte) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: texte }] }] });

async function ouvrir({ agent = null, faux = null } = {}) {
  const ctx = await commun.ouvrir({ agent, faux, config: { review_explain: '0' } });
  const r = await ctx.app.configure({ jira_url: ctx.app.gitlabUrl, jira_email: 'eval@example.com', jira_token: 'jeton-eval', jira_watch_minutes: '0' });
  if (r && r.status && r.status !== 200) throw new Error(`réglages Jira refusés : ${r.text}`);
  return ctx;
}

async function preparer(ctx) {
  if (ctx.ordrePlan) return ctx.ordrePlan;
  const distant = path.join(ctx.racine, 'boutique');
  fs.mkdirSync(distant, { recursive: true });
  git(distant, 'init', '-q', '-b', 'main');
  ctx.poserIdentiteGit(distant);
  commun.poserArbre(lesCas.DEPOT, distant);
  git(distant, 'add', '-A'); git(distant, 'commit', '-qm', 'état actuel');
  const r = await ctx.app.api('POST', '/api/repos', { project: 'eval/boutique', url: distant });
  if (r.status !== 200 && r.status !== 201) throw new Error(`dépôt refusé : ${r.text}`);
  const ws = await ctx.app.api('POST', '/api/workspaces', { name: 'Évaluation des plans' });
  if (ws.status !== 200) throw new Error(`chantier refusé : ${ws.text}`);
  ctx.ordrePlan = { repoId: r.body.id, workspaceUid: ws.body.uid };
  return ctx.ordrePlan;
}

function poserTickets(ctx, cas) {
  for (const x of cas.tickets) {
    ctx.app.state.jiraIssues[x.key] = {
      key: x.key,
      fields: {
        summary: x.summary, description: adf(x.description), status: { name: 'À faire', statusCategory: { key: 'new' } },
        issuetype: { name: 'Story' }, project: { key: x.key.split('-')[0], name: 'Boutique' }, updated: '2026-12-01T10:00:00.000+0000',
      },
      comments: [],
    };
  }
}

/* Les témoins : `ideal` (l'ordre du cas, chaque ticket attendant ce dont il dépend), `cle` (les tickets par numéro, sans
   prérequis — il ne lit rien), `muet` (une synthèse, pas de bloc ORDRE). Les blocs portent `{nonce}`, que le faux agent
   remplace par celui du prompt. */
function scenariser(ctx, cas) {
  if (!ctx.mesureFaux) return;
  const bloc = (nom, corps) => `<<<${nom} {nonce}\n${corps}\n${nom} {nonce}>>>`;
  const ligne = (k, i, apres) => `${i + 1}. ${k} | après: ${apres.length ? apres.join(', ') : '-'} | faux agent`;
  let texte;
  if (ctx.scenario === 'muet') texte = 'Les tickets peuvent être faits dans n’importe quel ordre.';
  else {
    const ordre = ctx.scenario === 'cle' ? [...lesCas.cles(cas)].sort((a, b) => Number(a.split('-').pop()) - Number(b.split('-').pop())) : cas.ideal;
    const lignes = ordre.map((k, i) => ligne(k, i, ctx.scenario === 'cle' ? [] : cas.avant.filter(([, b]) => b === k).map(([a]) => a)));
    texte = [bloc('ORDRE', lignes.join('\n')), bloc('SYNTHESE', 'Faux agent.')].join('\n\n');
  }
  ctx.faux.repondrePlan(texte);
  ctx.faux.repondreTexte(null);
  ctx.faux.repondreFichiers({});
  ctx.faux.jouer('*=bien');
}

async function attendrePlan(ctx, id, ms) {
  const fin = Date.now() + ms;
  for (;;) {
    const p = (await ctx.app.api('GET', `/api/jira/plans/${id}`)).body;
    if (p && ['done', 'error', 'needs_input'].includes(p.status)) return p;
    if (Date.now() > fin) throw new Error('le plan ne se termine pas');
    await attendre(500);
  }
}

/** Un plan du cas : ses points dans l'ordre (`{ ref, level }`), ou `{ panne }`. */
async function repondreUneFois(ctx, cas, repetition) {
  const { app } = ctx;
  let p;
  try {
    const d = await preparer(ctx);
    poserTickets(ctx, cas);
    const c = await app.api('POST', '/api/jira/plans', { label: `${cas.nom} ${repetition}`, ticket_keys: lesCas.cles(cas), repo_ids: [d.repoId], workspace_uid: d.workspaceUid, ask_questions: false });
    if (c.status !== 200) throw new Error(`plan refusé : ${c.text}`);
    const pr = await app.api('POST', `/api/jira/plans/${c.body.id}/prepare`, {});
    if (pr.status !== 200) throw new Error(`préparation refusée : ${pr.text}`);
    p = pr.body;
  } catch (e) { return { panne: `banc : ${String(e.message).split('\n')[0]}`.slice(0, 300) }; }
  scenariser(ctx, cas);
  const depuis = new Date().toISOString();
  let fin;
  try {
    const r = await app.api('POST', `/api/jira/plans/${p.id}/run`, {});
    if (r.status !== 200) throw new Error(`lancement refusé : ${r.text}`);
    fin = await attendrePlan(ctx, p.id, ctx.copilot.timeoutActuel() + 120000);
  } catch (e) { return { panne: String(e.message).slice(0, 300) }; }
  try { await commun.calme(app, 60000); } catch { /* la mesure est lue quand même */ }
  const taskId = fin.task_id;
  const tache = taskId ? app.db.prepare('SELECT status, last_error FROM task WHERE id = ?').get(taskId) : null;
  const u = taskId ? app.db.prepare("SELECT COALESCE(SUM(tokens_est), 0) n FROM usage WHERE owner_kind = 'task' AND owner_id = ? AND created_at >= ?").get(taskId, depuis) : null;
  const job = taskId ? app.db.prepare("SELECT started_at, finished_at FROM job WHERE target_kind = 'task' AND target_id = ? ORDER BY id DESC LIMIT 1").get(taskId) || {} : {};
  const mesure = { taskId, planId: p.id, tokens: u ? u.n : 0, duree_ms: job.started_at && job.finished_at ? Math.max(0, Date.parse(job.finished_at) - Date.parse(job.started_at)) : 0 };
  // Le plan est en erreur parce que la réponse n'a pas d'ordre lisible : l'agent a répondu, mal — une mesure.
  if (fin.status === 'error' && !(tache && tache.status === 'done')) return { panne: `plan en erreur : ${String(fin.last_error || '').slice(0, 200)}` };
  if (fin.status === 'needs_input') return { panne: 'le plan attend une réponse (questions désactivées)' };
  const items = (fin.items || []).filter((x) => !x.outside && !x.new).map((x) => ({ ref: x.ref, level: x.level }));
  return { ...mesure, items, nouveaux: (fin.items || []).filter((x) => x.new).map((x) => x.ref) };
}

module.exports = { ouvrir, scenariser, repondreUneFois };
