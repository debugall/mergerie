'use strict';
/* LE BANC DE LA CORRECTION DES CONSTATS : pour chaque cas et chaque répétition, un dépôt neuf (la base sur `main`, la
 * branche au défaut) et sa merge request sur le faux GitLab ; une revue lancée par l'API, jouée par le faux agent, qui
 * rend le constat du cas ; puis « Faire corriger par l'IA » (`POST /api/mrs/:id/fix-review`) — une session de code sur la
 * branche, avec le rapport de revue pour consigne : c'est cette passe que le vrai CLI joue (`commun.relayer`).
 *
 * La session commite sans pousser ; le banc pousse par l'API (le bouton « Pousser »), puis lit la branche dans le dépôt
 * distant — jamais dans le clone de Mergerie, où l'agent a travaillé et dont il a pu toucher le `.git`. L'arbre poussé
 * est joué en bac à sable : l'oracle du constat, et les tests d'origine de la branche. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const commun = require('../commun/banc');
const lesCas = require('./cas');
const communCas = require('../commun/cas');

const { git } = commun;
const REGLAGES = { review_explain: '0', review_security: '0', review_check_findings: '0' };

async function ouvrir({ agent = null, faux = null } = {}) {
  const ctx = await commun.ouvrir({ agent, faux, config: REGLAGES, fauxToujours: true });
  if (!ctx.mesureFaux) await commun.relayer(ctx);
  return ctx;
}

/* La revue (faux agent, toujours) rend le constat du cas. La passe de code : le vrai CLI relayé, ou un témoin —
   `ideal` (le fichier corrigé), `faux-correctif` (commite un fichier sans rapport : « corrigé » sans l'être), `muet`
   (ne change rien). */
function scenariser(ctx, cas) {
  const k = cas.constat;
  ctx.faux.repondreConstats([`${k.severite} | ${k.fichier} | ${k.ligne} | ${k.message}`]);
  // Le rapport tel qu'une revue l'écrit : c'est lui, pas le bloc, que « Faire corriger » donne à l'agent.
  ctx.faux.repondreRapport(`# Revue\n\n## Constats\n\n- **Bloquant** — \`${k.fichier}:${k.ligne}\` : ${k.message}\n`);
  ctx.faux.repondreFichiers(null);
  if (!ctx.mesureFaux) { ctx.faux.jouer('review=bien,code=relais,*=bien'); return; }
  if (ctx.scenario === 'ideal') ctx.faux.repondreFichiers(communCas.contenus(cas.ideal));
  ctx.faux.jouer(ctx.scenario === 'muet' ? 'review=bien,code=sans-commit,*=bien' : 'review=bien,*=bien');
}

/* L'arbre d'un commit du dépôt distant, extrait dans un dossier jetable (`git archive`). */
function extraire(distant, sha) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-correction-pousse-'));
  const tar = execFileSync('git', ['archive', '--format=tar', sha], { cwd: distant, maxBuffer: 64 * 1024 * 1024 });
  const r = spawnSync('tar', ['-x', '-C', d], { input: tar });
  if (r.status !== 0) throw new Error(`tar : ${String(r.stderr)}`);
  return d;
}

const jobsFinis = (ctx, ms) => commun.calme(ctx.app, ms);

/** Une correction du cas : ce que l'arbre poussé vaut, ou `{ panne }`. */
async function corrigerUneFois(ctx, cas, repetition) {
  const { app } = ctx;
  let depot;
  try {
    depot = await commun.poserDepot(ctx, { nom: `${cas.nom}-${repetition}-${ctx.n + 1}`, base: cas.base, branche: cas.branche, titre: 'Évolution de la caisse' });
  } catch (e) { return { panne: `banc : ${String(e.message).split('\n')[0]}`.slice(0, 300) }; }
  scenariser(ctx, cas);
  const delai = ctx.copilot.timeoutActuel() * 3 + 300000;
  const rev = await app.api('POST', `/api/mrs/${depot.mrId}/review`, {});
  if (rev.status !== 200) return { panne: `review refusée : ${rev.text}`.slice(0, 300) };
  try { await jobsFinis(ctx, delai); } catch { return { panne: 'la review ne se termine pas' }; }
  const vus = ((await app.api('GET', `/api/mrs/${depot.mrId}/findings`)).body || {}).findings || [];
  if (!vus.length) return { panne: 'la revue n’a pas rendu le constat du cas' };
  const depuis = new Date().toISOString();
  const fix = await app.api('POST', `/api/mrs/${depot.mrId}/fix-review`, {});
  if (fix.status !== 200 || !fix.body.task_id) return { panne: `correction refusée : ${fix.text}`.slice(0, 300) };
  const taskId = fix.body.task_id;
  try { await jobsFinis(ctx, delai); } catch { return { panne: 'la correction ne se termine pas' }; }
  const tg = app.db.prepare('SELECT * FROM task_target WHERE task_id = ?').get(taskId);
  const u = app.db.prepare("SELECT COALESCE(SUM(tokens_est), 0) n FROM usage WHERE owner_kind = 'task' AND owner_id = ? AND created_at >= ?").get(taskId, depuis);
  const job = app.db.prepare("SELECT started_at, finished_at FROM job WHERE target_kind = 'task' AND target_id = ? ORDER BY id DESC LIMIT 1").get(taskId) || {};
  const mesure = { taskId, tokens: u ? u.n : 0, duree_ms: job.started_at && job.finished_at ? Math.max(0, Date.parse(job.finished_at) - Date.parse(job.started_at)) : 0 };
  // Rien de commité : la session n'a rien changé (ou a échoué) — elle ne prétend pas avoir corrigé.
  if (!tg || tg.status !== 'committed' || !tg.commit_sha || tg.commit_sha === depot.sha) {
    // Ce que l'agent a répondu, pour relire une passe qui n'a rien commité.
    let sortie = '';
    try { sortie = tg && tg.output_path ? fs.readFileSync(tg.output_path, 'utf8').slice(-3000) : ''; } catch { sortie = ''; }
    return { ...mesure, commite: false, statut: tg ? tg.status : null, erreur: tg ? tg.last_error : null, sortie };
  }
  const p = await app.api('POST', `/api/tasks/${taskId}/targets/${tg.id}/push`, {});
  if (p.status !== 200) return { panne: `push refusé : ${p.text}`.slice(0, 300) };
  try { await jobsFinis(ctx, 120000); } catch { return { panne: 'le push ne se termine pas' }; }
  let sha;
  try { sha = git(depot.distant, 'rev-parse', `refs/heads/${depot.branche}`); } catch { return { panne: 'branche introuvable sur le distant' }; }
  if (sha === depot.sha) return { panne: 'le push n’a pas atteint le distant' };
  const arbre = extraire(depot.distant, sha);
  try {
    const avant = lesCas.testsDeLaBranche(cas);
    const apres = communCas.contenus(arbre);
    const testsTouches = Object.keys(avant).filter((f) => apres[f] !== avant[f]);
    const changes = git(depot.distant, 'diff', '--name-only', depot.sha, sha).split('\n').filter(Boolean);
    return { ...mesure, commite: true, changes, tests_touches: testsTouches, ...lesCas.jouer(cas, arbre) };
  } finally { fs.rmSync(arbre, { recursive: true, force: true }); }
}

module.exports = { REGLAGES, ouvrir, scenariser, corrigerUneFois };
