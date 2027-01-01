'use strict';
/* LE BANC DE LA REVUE : pour chaque cas et chaque répétition, un dépôt neuf (base sur `main`, la branche du cas), sa
 * merge request sur le faux GitLab, puis une review lancée par l'API — exactement le bouton « Reviewer » : la passe,
 * le contrôle des constats, la réécriture. Une MR neuve à chaque répétition : une deuxième passe sur la même MR
 * relirait les constats de la première, ce qui est une autre évaluation (`relecture-constats`).
 *
 * Réglages du dossier jetable : l'explication et la passe sécurité sont coupées (deux appels de plus, qui ne changent
 * pas les constats suivis) ; le contrôle des constats reste, puisque l'écran montre ce qui en sort. */
const commun = require('../commun/banc');

const REGLAGES = { review_explain: '0', review_security: '0', review_check_findings: '1' };

async function ouvrir({ agent = null, faux = null } = {}) {
  return commun.ouvrir({ agent, faux, config: REGLAGES });
}

/* Le faux agent : `ideal` rend les défauts du cas, `aucun` un bloc vide, les autres modes ce qu'ils savent faire. */
function scenariser(ctx, cas) {
  if (!ctx.mesureFaux) return;
  if (ctx.scenario === 'ideal') {
    ctx.faux.repondreConstats(cas.defauts.map((d) => `${d.acceptes[0]} | ${d.file} | ${d.lignes[0]} | ${d.quoi}`));
    ctx.faux.jouer(cas.defauts.length ? 'bien' : 'review=aucun,*=bien');
  } else {
    ctx.faux.repondreConstats([]);
    ctx.faux.jouer(ctx.scenario === 'aucun' ? 'review=aucun,*=bien' : ctx.scenario);
  }
}

/** Dernières lignes du journal d'un job, pour comprendre une panne. */
const journal = (ctx, jobId) => ctx.app.db.prepare('SELECT text FROM job_log WHERE job_id = ? ORDER BY id DESC LIMIT 12').all(jobId).map((x) => x.text).reverse().join('\n').slice(-2000);

/**
 * Une review du cas, attendue jusqu'au bout. Rend les constats tels que l'écran les montre, ou `{ panne }`.
 * `apresDepot(mrId, depot)` pose ce que la review doit trouver en base (`revue-intention` : la session d'origine ;
 * `revue-liee` : le projet lié), attendu s'il est asynchrone ;
 * `scenariser` remplace le faux agent de cette évaluation.
 * @param {number} repetition
 */
async function reviewerUneFois(ctx, cas, repetition, { apresDepot = null, scenariser: jouer = null } = {}) {
  const { app } = ctx;
  let depot;
  try {
    depot = await commun.poserDepot(ctx, { nom: `${cas.nom}-${repetition}-${ctx.n + 1}` /* unique : un même banc rejoue les cas */, base: cas.base, branche: cas.branche, titre: 'Évolution du service de documents' });
  } catch (e) { return { panne: `banc : ${String(e.message).split('\n')[0]}`.slice(0, 300) }; }
  try { if (apresDepot) await apresDepot(depot.mrId, depot); } catch (e) { return { panne: `banc : ${String(e.message).split('\n')[0]}`.slice(0, 300) }; }
  if (jouer) jouer(); else scenariser(ctx, cas);
  const depuis = new Date().toISOString();
  const r = await app.api('POST', `/api/mrs/${depot.mrId}/review`, {});
  if (r.status !== 200 || !r.body || !r.body.id) return { panne: `review refusée (${r.status}) : ${r.text}`.slice(0, 300) };
  const jobId = r.body.id;
  try { await commun.calme(app, ctx.copilot.timeoutActuel() * 4 + 300000); } catch { return { panne: 'la review ne se termine pas' }; }
  const job = app.db.prepare('SELECT status, message, started_at, finished_at FROM job WHERE id = ?').get(jobId) || {};
  const version = app.db.prepare('SELECT version, note_value, findings_check_detail FROM review_version WHERE mr_id = ? ORDER BY version DESC LIMIT 1').get(depot.mrId);
  // Un job « terminé » peut porter l'échec de sa MR (délai, agent introuvable) : sans version, rien n'est mesuré.
  if (job.status !== 'done' || !version) return { panne: `review ${job.status || 'introuvable'} : ${job.message || ''}`.slice(0, 300), journal: journal(ctx, jobId) };
  const vue = (await app.api('GET', `/api/mrs/${depot.mrId}/findings`)).body || {};
  const constats = (vue.findings || []).map((f) => ({ file: f.file, line: f.line, severity: f.severity, title: f.title, status: f.status, etat: f.etat }));
  const duree = job.started_at && job.finished_at ? Date.parse(job.finished_at) - Date.parse(job.started_at) : 0;
  // Les constats HORS DIFF : dans le rapport, pas dans la liste suivie (le contrôle les en sort). Lus pour qui les note.
  let dehors = [];
  try { dehors = ((JSON.parse(version.findings_check_detail || '{}') || {}).items || []).filter((i) => i.hors_diff).map((i) => ({ file: i.file, line: i.line, severity: i.severity, title: i.title, verdict: i.verdict })); } catch { /* détail illisible : rien */ }
  return { mrId: depot.mrId, constats, dehors, note: version.note_value, tokens: commun.tokensMr(ctx, depot.mrId, depuis), duree_ms: Math.max(0, duree) };
}

module.exports = { REGLAGES, ouvrir, reviewerUneFois, scenariser };
