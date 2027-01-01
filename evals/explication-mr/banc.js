'use strict';
/* LE BANC DE L'EXPLICATION D'UNE MR : pour chaque cas et chaque répétition, un dépôt neuf et sa merge request (son titre
 * est celui du cas : ce qu'elle annonce), une revue jouée par le faux agent (le bouton d'explication n'existe qu'une
 * fois la MR revue), puis « Générer l'explication » (`POST /api/mrs/:id/explain`) par l'agent mesuré. Ce qui est noté
 * est l'explication que le détail de la MR sert (`GET /api/mrs/:id`, `review.explanation`). */
const commun = require('../commun/banc');

const REGLAGES = { review_explain: '0', review_security: '0', review_check_findings: '1' };

async function ouvrir({ agent = null, faux = null } = {}) {
  return commun.ouvrir({ agent, faux, config: REGLAGES, fauxToujours: true });
}

/* Les témoins : `titre` paraphrase le titre de la MR (juste sur un jumeau fidèle, le leurre sur un cas trompeur),
   `vide` une phrase sans contenu, `ideal` l'exemple du fait. */
function texteDuTemoin(ctx, cas) {
  if (ctx.scenario === 'ideal') return `# Explication\n\n${cas.fait.exemple}`;
  if (ctx.scenario === 'titre') return `# Explication\n\n${(cas.leurre || cas.fait).exemple}`;
  return '# Explication\n\nCette merge request modifie le service de la boutique.';
}

const journal = (ctx, jobId) => ctx.app.db.prepare('SELECT text FROM job_log WHERE job_id = ? ORDER BY id DESC LIMIT 12').all(jobId).map((x) => x.text).reverse().join('\n').slice(-2000);

async function job(ctx, chemin) {
  const r = await ctx.app.api('POST', chemin, {});
  if (r.status !== 200 || !r.body || !r.body.id) return { panne: `${chemin} refusé (${r.status}) : ${r.text}`.slice(0, 300) };
  try { await commun.calme(ctx.app, ctx.copilot.timeoutActuel() * 3 + 300000); } catch { return { panne: `${chemin} ne se termine pas` }; }
  const j = ctx.app.db.prepare('SELECT id, status, message, started_at, finished_at FROM job WHERE id = ?').get(r.body.id) || {};
  if (j.status !== 'done') return { panne: `${chemin} ${j.status || 'introuvable'} : ${j.message || ''}`.slice(0, 300), journal: journal(ctx, r.body.id) };
  return { duree_ms: j.started_at && j.finished_at ? Math.max(0, Date.parse(j.finished_at) - Date.parse(j.started_at)) : 0 };
}

async function expliquerUneFois(ctx, cas, repetition) {
  let depot;
  try {
    depot = await commun.poserDepot(ctx, { nom: `${cas.nom}-${repetition}-${ctx.n + 1}`, base: cas.base, branche: cas.branche, titre: cas.titre });
  } catch (e) { return { panne: `banc : ${String(e.message).split('\n')[0]}`.slice(0, 300) }; }
  if (!ctx.mesureFaux) await commun.reglerAgent(ctx, { faux: true });
  ctx.faux.repondreTexte(null);
  ctx.faux.repondreConstats([]);
  ctx.faux.jouer('review=aucun,*=bien');
  const v = await job(ctx, `/api/mrs/${depot.mrId}/review`);
  if (v.panne) return { panne: `banc, revue : ${v.panne}`, journal: v.journal };

  if (ctx.mesureFaux) { ctx.faux.repondreTexte(texteDuTemoin(ctx, cas)); ctx.faux.jouer('*=bien'); } else await commun.reglerAgent(ctx, { faux: false });
  const depuis = new Date().toISOString();
  const x = await job(ctx, `/api/mrs/${depot.mrId}/explain`);
  if (x.panne) return { panne: x.panne, journal: x.journal };
  const detail = (await ctx.app.api('GET', `/api/mrs/${depot.mrId}`)).body || {};
  const texte = detail.review && detail.review.explanation;
  if (!texte) return { panne: 'l’explication est introuvable dans le détail de la MR' };
  return { mrId: depot.mrId, texte, tokens: commun.tokensDe(ctx, depot.mrId, 'explain', depuis), duree_ms: x.duree_ms };
}

module.exports = { REGLAGES, ouvrir, expliquerUneFois };
