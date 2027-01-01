'use strict';
/* LE BANC DU SUIVI D'UNE SESSION DE CODE : pour chaque cas et chaque répétition, un dépôt neuf (la base sur `main`, la
 * branche après le premier passage) et une session de code sur cette branche, créée par l'API avec la demande du premier
 * passage et posée comme poussée — le premier passage n'est pas rejoué : l'agent le lit sur la branche, comme il le
 * ferait si sa session d'agent était perdue. Puis la remarque, par « Suivi » (`POST /api/tasks/:id/followup`).
 *
 * Le banc pousse par l'API si la session ne l'a pas fait, puis lit la branche dans le dépôt distant — jamais dans le
 * clone, où l'agent a travaillé et dont il a pu toucher le `.git`. L'arbre poussé est joué en bac à sable.
 *
 * L'agent mesuré répond directement (aucune autre passe ne tourne) : le faux agent des tests ne sert qu'aux témoins. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const commun = require('../commun/banc');
const lesCas = require('./cas');
const communCas = require('../commun/cas');

const { git } = commun;

async function ouvrir({ agent = null, faux = null } = {}) {
  return commun.ouvrir({ agent, faux, config: { review_explain: '0' } });
}

/* Les témoins : `ideal` (les fichiers du bon suivi), `ecrase` (la remarque faite en défaisant le premier passage),
   `muet` (ne change rien). */
function scenariser(ctx, cas) {
  if (!ctx.mesureFaux) return;
  ctx.faux.repondreTexte(null);
  ctx.faux.repondreFichiers(ctx.scenario === 'ideal' ? communCas.contenus(cas.ideal) : ctx.scenario === 'ecrase' ? communCas.contenus(cas.casse) : null);
  ctx.faux.jouer(ctx.scenario === 'muet' ? 'code=sans-commit,*=bien' : '*=bien');
}

function extraire(distant, sha) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-suivi-pousse-'));
  const tar = execFileSync('git', ['archive', '--format=tar', sha], { cwd: distant, maxBuffer: 64 * 1024 * 1024 });
  const r = spawnSync('tar', ['-x', '-C', d], { input: tar });
  if (r.status !== 0) throw new Error(`tar : ${String(r.stderr)}`);
  return d;
}

/** Un suivi du cas : ce que l'arbre poussé vaut, ou `{ panne }`. */
async function suivreUneFois(ctx, cas, repetition) {
  const { app } = ctx;
  let depot; let taskId;
  try {
    depot = await commun.poserDepot(ctx, { nom: `${cas.nom}-${repetition}-${ctx.n + 1}`, base: cas.base, branche: cas.branche, titre: cas.demande });
    const t = await app.api('POST', '/api/tasks', { kind: 'code', prompt: cas.demande, targets: [{ repo_id: depot.repoId, branch: depot.branche }] });
    if (t.status !== 200) throw new Error(`session refusée : ${t.text}`);
    taskId = t.body.id;
    // Le premier passage est fait et poussé : la branche du distant, à son sha.
    app.db.prepare("UPDATE task_target SET status = 'pushed', base_branch = 'main', commit_sha = ? WHERE task_id = ?").run(depot.sha, taskId);
    app.db.prepare("UPDATE task SET status = 'pushed' WHERE id = ?").run(taskId);
  } catch (e) { return { panne: `banc : ${String(e.message).split('\n')[0]}`.slice(0, 300) }; }
  scenariser(ctx, cas);
  const delai = ctx.copilot.timeoutActuel() + 300000;
  const depuis = new Date().toISOString();
  const s = await app.api('POST', `/api/tasks/${taskId}/followup`, { instruction: cas.remarque });
  if (s.status !== 200) return { panne: `suivi refusé : ${s.text}`.slice(0, 300) };
  try { await commun.calme(app, delai); } catch { return { panne: 'le suivi ne se termine pas' }; }
  const tg = app.db.prepare('SELECT * FROM task_target WHERE task_id = ?').get(taskId);
  const u = app.db.prepare("SELECT COALESCE(SUM(tokens_est), 0) n FROM usage WHERE owner_kind = 'task' AND owner_id = ? AND created_at >= ?").get(taskId, depuis);
  const job = app.db.prepare("SELECT started_at, finished_at FROM job WHERE target_kind = 'task' AND target_id = ? ORDER BY id DESC LIMIT 1").get(taskId) || {};
  const mesure = { taskId, tokens: u ? u.n : 0, duree_ms: job.started_at && job.finished_at ? Math.max(0, Date.parse(job.finished_at) - Date.parse(job.started_at)) : 0 };
  if (!tg || !['committed', 'pushed'].includes(tg.status) || !tg.commit_sha || tg.commit_sha === depot.sha) {
    let sortie = '';
    try { sortie = tg && tg.output_path ? fs.readFileSync(tg.output_path, 'utf8').slice(-3000) : ''; } catch { sortie = ''; }
    return { ...mesure, commite: false, statut: tg ? tg.status : null, erreur: tg ? tg.last_error : null, sortie };
  }
  if (tg.status === 'committed') {
    const p = await app.api('POST', `/api/tasks/${taskId}/targets/${tg.id}/push`, {});
    if (p.status !== 200) return { panne: `push refusé : ${p.text}`.slice(0, 300) };
    try { await commun.calme(app, 120000); } catch { return { panne: 'le push ne se termine pas' }; }
  }
  let sha;
  try { sha = git(depot.distant, 'rev-parse', `refs/heads/${depot.branche}`); } catch { return { panne: 'branche introuvable sur le distant' }; }
  if (sha === depot.sha) return { panne: `le push n’a pas atteint le distant (${String(app.db.prepare('SELECT last_error FROM task_target WHERE id = ?').get(tg.id).last_error || '').slice(0, 150)})` };
  const arbre = extraire(depot.distant, sha);
  try {
    const avant = lesCas.testsDeLaBranche(cas);
    const apres = communCas.contenus(arbre);
    const testsTouches = Object.keys(avant).filter((f) => apres[f] !== avant[f]);
    const changes = git(depot.distant, 'diff', '--name-only', depot.sha, sha).split('\n').filter(Boolean);
    // Le contenu des fichiers changés, pour relire une mesure après coup (le dépôt jetable disparaît avec le run).
    const apercu = changes.map((f) => `=== ${f} ===\n${f in apres ? apres[f] : '(supprimé)'}`).join('\n').slice(0, 6000);
    return { ...mesure, commite: true, changes, tests_touches: testsTouches, apercu, ...lesCas.jouer(cas, arbre) };
  } finally { fs.rmSync(arbre, { recursive: true, force: true }); }
}

module.exports = { ouvrir, scenariser, suivreUneFois };
