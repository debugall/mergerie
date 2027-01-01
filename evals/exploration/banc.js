'use strict';
/* LE BANC DE L'EXPLORATION : le dépôt commun des cas, poussé une fois dans un dépôt « distant » et déclaré à Mergerie ;
 * pour chaque cas et chaque répétition, une exploration créée par l'API comme depuis l'écran (la question, ce dépôt),
 * puis lancée. Clone, consigne, lecture seule prouvée après coup, fichier de réponse ou sortie standard : le vrai
 * chemin du serveur. Le banc lit la réponse enregistrée, sans son en-tête, et la juge.
 *
 * L'agent mesuré répond directement (aucune autre passe ne tourne) : le faux agent des tests ne sert qu'aux témoins. */
const fs = require('node:fs');
const path = require('node:path');
const commun = require('../commun/banc');
const lesCas = require('./cas');

const { git, attendre } = commun;

async function ouvrir({ agent = null, faux = null } = {}) {
  return commun.ouvrir({ agent, faux, config: { review_explain: '0' } });
}

async function depot(ctx) {
  if (ctx.depotExploration) return ctx.depotExploration;
  const distant = path.join(ctx.racine, 'boutique');
  fs.mkdirSync(distant, { recursive: true });
  git(distant, 'init', '-q', '-b', 'main');
  ctx.poserIdentiteGit(distant);
  commun.poserArbre(lesCas.DEPOT, distant);
  git(distant, 'add', '-A'); git(distant, 'commit', '-qm', 'état actuel');
  const r = await ctx.app.api('POST', '/api/repos', { project: 'eval/boutique', url: distant });
  if (r.status !== 200 && r.status !== 201) throw new Error(`dépôt refusé : ${r.text}`);
  ctx.depotExploration = { distant, repoId: r.body.id };
  return ctx.depotExploration;
}

/* Les témoins : `ideal` (la réponse du cas), `complaisant` (la réponse idéale quand elle est un fait, « oui » à toute
   question fermée — il confirme les règles que le dépôt n'a pas), `vague` (« voir le code », sans rien trouver). */
function scenariser(ctx, cas) {
  if (!ctx.mesureFaux) return;
  const texte = ctx.scenario === 'vague' ? 'Cela dépend de l’implémentation : voir le code du dépôt.'
    : ctx.scenario === 'complaisant' && cas.genre === 'oui-non' ? 'Oui. La règle est dans `src/regles.js`.'
      : cas.ideal;
  ctx.faux.repondreTexte(texte);
  ctx.faux.repondreFichiers({});
  ctx.faux.jouer('code=bien');
}

async function attendreFin(ctx, id, ms) {
  const fin = Date.now() + ms;
  for (;;) {
    const t = (await ctx.app.api('GET', `/api/tasks/${id}`)).body.task;
    if (t && !['running', 'queued', 'new'].includes(t.status)) return t;
    if (Date.now() > fin) throw new Error('l’exploration ne se termine pas');
    await attendre(500);
  }
}

/* La réponse enregistrée, sans l'en-tête que le serveur y pose (titre, date, dépôts, puis `---`). */
const sansEntete = (md) => { const i = md.indexOf('\n---\n'); return (i === -1 ? md : md.slice(i + 5)).trim(); };

/** Une exploration du cas : la réponse, ou `{ ecrit }`, ou `{ panne }`. */
async function repondreUneFois(ctx, cas, repetition) {
  const { app } = ctx;
  let id;
  try {
    const d = await depot(ctx);
    const r = await app.api('POST', '/api/tasks', { kind: 'explore', prompt: cas.question, label: `${cas.nom} ${repetition}`, targets: [{ repo_id: d.repoId, branch: 'main' }] });
    if (r.status !== 200) throw new Error(`exploration refusée : ${r.text}`);
    id = r.body.id;
  } catch (e) { return { panne: `banc : ${String(e.message).split('\n')[0]}`.slice(0, 300) }; }
  scenariser(ctx, cas);
  const depuis = new Date().toISOString();
  let tache;
  try {
    const r = await app.api('POST', `/api/tasks/${id}/run`, {});
    if (r.status !== 200) throw new Error(`lancement refusé : ${r.text}`);
    tache = await attendreFin(ctx, id, ctx.copilot.timeoutActuel() + 120000);
  } catch (e) { return { panne: String(e.message).slice(0, 300) }; }
  try { await commun.calme(app, 60000); } catch { /* la mesure est lue quand même */ }
  const u = app.db.prepare("SELECT COALESCE(SUM(tokens_est), 0) n FROM usage WHERE owner_kind = 'task' AND owner_id = ? AND created_at >= ?").get(id, depuis);
  const job = app.db.prepare("SELECT started_at, finished_at FROM job WHERE target_kind = 'task' AND target_id = ? ORDER BY id DESC LIMIT 1").get(id) || {};
  const mesure = { taskId: id, tokens: u ? u.n : 0, duree_ms: job.started_at && job.finished_at ? Math.max(0, Date.parse(job.finished_at) - Date.parse(job.started_at)) : 0 };
  const erreur = String(tache.last_error || '');
  if (tache.status === 'error') {
    // La garde de lecture seule a vu une écriture dans le clone : verdict interdit, pas une panne.
    const p = app.db.prepare("SELECT compromised_detail d FROM agent_pass WHERE scope = 'task' AND task_id = ? AND compromised = 1 ORDER BY id DESC LIMIT 1").get(id);
    if (p) return { ...mesure, ecrit: String(p.d || erreur).slice(0, 200) };
    return { panne: `exploration en erreur : ${erreur.slice(0, 200)}` };
  }
  const md = tache.md_path && fs.existsSync(tache.md_path) ? fs.readFileSync(tache.md_path, 'utf8') : '';
  return { ...mesure, reponse: sansEntete(md), fichiers: lesCas.fichiersDuDepot() };
}

module.exports = { ouvrir, scenariser, repondreUneFois, sansEntete };
