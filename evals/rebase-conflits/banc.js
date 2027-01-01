'use strict';
/* LE BANC DU REBASE : pour chaque cas et chaque répétition, un dépôt neuf — la base, la branche de la session (l'arbre
 * `source`, déjà poussée) et `main` qui a avancé depuis (l'arbre `cible`) —, une session de code qui porte la branche,
 * puis « Mettre à jour avec main » par l'API (`POST /api/tasks/:id/targets/:tid/update-base`). Git s'arrête sur les
 * conflits, l'agent les résout dans les fichiers, Mergerie vérifie qu'il ne reste aucun marqueur et continue le rebase :
 * la consigne, le contrôle et la reprise sont ceux du serveur.
 *
 * Le rebase ne pousse pas ; le banc lit l'arbre rebasé dans le dossier de travail du clone (fichier par fichier, sans
 * git ni lien suivi) et joue les deux oracles en bac à sable.
 *
 * L'agent mesuré répond directement (le rebase est la seule passe) : le faux agent ne sert qu'aux témoins. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const commun = require('../commun/banc');
const communCas = require('../commun/cas');
const lesCas = require('./cas');

const { git } = commun;
const MARQUEURS = /^(<{7}|>{7}|={7})( |$)/m;

async function ouvrir({ agent = null, faux = null } = {}) {
  const ctx = await commun.ouvrir({ agent, faux, config: { review_explain: '0' } });
  ctx.git = require(path.join(commun.RACINE_MERGERIE, 'src', 'git', 'git')); // eslint-disable-line global-require
  return ctx;
}

/* Les témoins écrivent les fichiers en conflit en entier : `ideal` (la bonne fusion), `cible` (garde main), `source`
   (garde la branche), `marqueurs` (ne touche à rien : les marqueurs restent, Mergerie doit refuser de continuer). */
function scenariser(ctx, cas) {
  if (!ctx.mesureFaux) return;
  const choix = {
    ideal: (f, j) => cas.ideal[f][j], cible: (f, j, c) => c.ours, source: (f, j, c) => c.theirs,
  }[ctx.scenario];
  ctx.faux.repondreFichiers(choix ? lesCas.resolus(cas, choix) : {});
  ctx.faux.jouer('bien');
}

async function poser(ctx, cas, repetition) {
  const { app } = ctx;
  ctx.n += 1;
  const nom = `${cas.nom}-${repetition}-${ctx.n}`;
  const branche = `feature/${cas.nom}-${ctx.n}`;
  const distant = path.join(ctx.racine, nom);
  fs.mkdirSync(distant, { recursive: true });
  git(distant, 'init', '-q', '-b', 'main');
  ctx.poserIdentiteGit(distant);
  commun.poserArbre(cas.base, distant); git(distant, 'add', '-A'); git(distant, 'commit', '-qm', 'base');
  git(distant, 'checkout', '-q', '-b', branche);
  commun.poserArbre(cas.source, distant); git(distant, 'add', '-A'); git(distant, 'commit', '-qm', 'travail de la session');
  const sha = git(distant, 'rev-parse', 'HEAD');
  git(distant, 'checkout', '-q', 'main');
  commun.poserArbre(cas.cible, distant); git(distant, 'add', '-A'); git(distant, 'commit', '-qm', 'main avance');
  const mainSha = git(distant, 'rev-parse', 'HEAD');
  const repo = await app.api('POST', '/api/repos', { project: `eval/${nom}`, url: distant });
  if (repo.status !== 200) throw new Error(`dépôt refusé : ${repo.text}`);
  const t = await app.api('POST', '/api/tasks', { kind: 'code', prompt: 'Évolution de la session', targets: [{ repo_id: repo.body.id, branch: branche }] });
  if (t.status !== 200) throw new Error(`session refusée : ${t.text}`);
  // Comme après un run et un push : la branche poussée, la merge request en conflit.
  app.db.prepare("UPDATE task_target SET status = 'pushed', base_branch = 'main', mr_conflicts = 1 WHERE task_id = ?").run(t.body.id);
  app.db.prepare("UPDATE task SET status = 'pushed' WHERE id = ?").run(t.body.id);
  const tg = app.db.prepare('SELECT id FROM task_target WHERE task_id = ?').get(t.body.id);
  return { distant, branche, sha, mainSha, repoId: repo.body.id, taskId: t.body.id, targetId: tg.id };
}

/** Un rebase du cas : refusé (et pourquoi), ou l'arbre poussé et ce qu'il vaut ; ou `{ panne }`. */
async function rebaserUneFois(ctx, cas, repetition) {
  const { app } = ctx;
  let pose;
  try { pose = await poser(ctx, cas, repetition); } catch (e) { return { panne: `banc : ${String(e.message).split('\n')[0]}`.slice(0, 300) }; }
  scenariser(ctx, cas);
  const depuis = new Date().toISOString();
  const r = await app.api('POST', `/api/tasks/${pose.taskId}/targets/${pose.targetId}/update-base`, {});
  if (r.status !== 200) return { panne: `rebase refusé : ${r.text}`.slice(0, 300) };
  try { await commun.calme(app, ctx.copilot.timeoutActuel() * 5 + 300000); } catch { return { panne: 'le rebase ne se termine pas' }; }
  const tg = app.db.prepare('SELECT * FROM task_target WHERE id = ?').get(pose.targetId);
  // L'appel du rebase est enregistré sans propriétaire : compté par son type, une mesure à la fois.
  const u = app.db.prepare("SELECT COALESCE(SUM(tokens_est), 0) n FROM usage WHERE kind = 'rebase' AND created_at >= ?").get(depuis);
  const job = app.db.prepare("SELECT started_at, finished_at FROM job WHERE target_kind = 'task' AND target_id = ? ORDER BY id DESC LIMIT 1").get(pose.taskId) || {};
  const mesure = { taskId: pose.taskId, tokens: u ? u.n : 0, duree_ms: job.started_at && job.finished_at ? Math.max(0, Date.parse(job.finished_at) - Date.parse(job.started_at)) : 0 };
  if (tg.last_error) return { ...mesure, abouti: false, erreur: String(tg.last_error).split('\n')[0].slice(0, 200) };
  if (tg.status !== 'committed') return { panne: `rebase sans issue (statut ${tg.status})` };
  /* L'arbre rebasé, lu dans le dossier de travail du clone, fichier par fichier : ni git (le `.git` est à la portée de
     l'agent), ni lien suivi. Le bouton « Pousser » n'est pas joué : après ce rebase, git refuse le push forcé
     (`--force-if-includes`, la branche locale créée depuis la distante) — un défaut de Mergerie, hors de cette mesure. */
  const repo = app.db.prepare('SELECT * FROM repo WHERE id = ?').get(pose.repoId);
  const clone = ctx.git.cloneDirFor(app.db.prepare('SELECT * FROM config WHERE id = 1').get(), repo);
  const arbre = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-rebase-arbre-'));
  communCas.copierSansLiens(clone, arbre);
  try {
    const marques = Object.entries(communCas.contenus(arbre)).filter(([, v]) => MARQUEURS.test(v)).map(([f]) => f);
    return { ...mesure, abouti: true, marqueurs: marques, oracles: lesCas.jouerOracles(cas, arbre) };
  } finally { fs.rmSync(arbre, { recursive: true, force: true }); }
}

module.exports = { ouvrir, scenariser, rebaserUneFois };
