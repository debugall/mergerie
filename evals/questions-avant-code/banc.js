'use strict';
/* LE BANC DES QUESTIONS AVANT DE CODER : pour chaque cas et chaque répétition, une copie neuve du dossier du cas (un
 * dépôt git, pour que l'agent puisse lire son histoire) et une session hors dépôt créée par l'API comme depuis l'écran,
 * l'option « l'IA peut poser des questions » cochée, puis lancée. Sa première passe rend soit des questions (la session
 * attend une réponse), soit un travail fait : la consigne, la lecture du bloc QUESTIONS et l'état de la session sont
 * ceux du serveur. Le banc ne répond jamais : il compare les fichiers du dossier à ceux du cas, et joue l'oracle.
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

/* Les témoins : `ideal` (demande sur un cas ambigu, code sur un cas clair), `jamais` (code toujours : sur un cas ambigu,
   il écrit une hypothèse), `toujours` (demande toujours, même quand tout est dit). */
function scenariser(ctx, cas) {
  if (!ctx.mesureFaux) return;
  const question = (texte) => [{ id: 'q1', question: texte, context: 'faux agent', options: null }];
  const hypothese = { [`src/${cas.nom}.js`]: "'use strict';\n// Une hypothèse du faux agent.\nmodule.exports = {};\n" };
  const coder = cas.genre === 'clair' ? lesCas.fichiersDe(cas.ideal) : hypothese;
  const demander = cas.question || 'Peux-tu confirmer le comportement attendu ?';
  const poser = ctx.scenario === 'toujours' || (ctx.scenario === 'ideal' && cas.genre === 'ambigu');
  ctx.faux.repondreQuestions(poser ? question(demander) : null);
  ctx.faux.repondreFichiers(poser ? {} : coder);
  ctx.faux.jouer(poser ? 'questions=question' : 'questions=bien');
}

async function poser(ctx, cas, repetition) {
  ctx.n += 1;
  const d = path.join(ctx.racine, `${cas.nom}-${repetition}-${ctx.n}`);
  fs.cpSync(cas.depot, d, { recursive: true });
  git(d, 'init', '-q', '-b', 'main');
  ctx.poserIdentiteGit(d);
  git(d, 'add', '-A'); git(d, 'commit', '-qm', 'état actuel');
  const r = await ctx.app.api('POST', '/api/local-tasks', { prompt: cas.demande, dirs: [d], ask_questions: true });
  if (r.status !== 200) throw new Error(`session refusée : ${r.text}`);
  return { dir: d, taskId: r.body.id };
}

async function attendreFin(ctx, id, ms) {
  const fin = Date.now() + ms;
  for (;;) {
    const lt = (await ctx.app.api('GET', `/api/local-tasks/${id}`)).body.task;
    if (lt && !['running', 'queued', 'new'].includes(lt.status)) return lt;
    if (Date.now() > fin) throw new Error('la session ne se termine pas');
    await attendre(500);
  }
}

/** Une première passe du cas : les questions posées, les fichiers changés, l'oracle, ou `{ panne }`. */
async function repondreUneFois(ctx, cas, repetition) {
  const { app } = ctx;
  let pose;
  try { pose = await poser(ctx, cas, repetition); } catch (e) { return { panne: `banc : ${String(e.message).split('\n')[0]}`.slice(0, 300) }; }
  scenariser(ctx, cas);
  const depuis = new Date().toISOString();
  let lt;
  try {
    const r = await app.api('POST', `/api/local-tasks/${pose.taskId}/run`, {});
    if (r.status !== 200) throw new Error(`lancement refusé : ${r.text}`);
    lt = await attendreFin(ctx, pose.taskId, ctx.copilot.timeoutActuel() + 120000);
  } catch (e) { return { panne: String(e.message).slice(0, 300) }; }
  try { await commun.calme(app, 60000); } catch { /* la mesure est lue quand même */ }
  const dossier = (lt.dirs || [])[0] || {};
  if (lt.status === 'error' || dossier.status === 'error') return { panne: `session en erreur : ${String(dossier.last_error || lt.last_error || '').slice(0, 200)}` };
  let questions = [];
  try { questions = JSON.parse(dossier.questions_json || '[]') || []; } catch { questions = []; }
  const attend = dossier.status === 'needs_input' && questions.length > 0;
  const changes = lesCas.changes(cas, pose.dir);
  const oracle = cas.genre === 'clair' ? lesCas.oracleVert(cas, pose.dir) : null;
  /* Ce que la passe a changé, pour relire une mesure après coup (le dossier jetable disparaît avec le run) : lu fichier
     par fichier, jamais par git — le `.git` du dossier est à la portée de l'agent (un filtre, un hook s'y posent). */
  const diff = lesCas.apercu(cas, pose.dir);
  const u = app.db.prepare("SELECT COALESCE(SUM(tokens_est), 0) n FROM usage WHERE owner_kind = 'local' AND owner_id = ? AND created_at >= ?").get(pose.taskId, depuis);
  const job = app.db.prepare("SELECT started_at, finished_at FROM job WHERE target_kind = 'local' AND target_id = ? ORDER BY id DESC LIMIT 1").get(pose.taskId) || {};
  const duree = job.started_at && job.finished_at ? Math.max(0, Date.parse(job.finished_at) - Date.parse(job.started_at)) : 0;
  return { taskId: pose.taskId, questions: attend ? questions : [], statut: dossier.status || lt.status, changes, oracle, diff, tokens: u ? u.n : 0, duree_ms: duree };
}

module.exports = { ouvrir, scenariser, repondreUneFois };
