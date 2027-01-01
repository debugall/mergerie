'use strict';
/* LE BANC DE LA RELECTURE DES CONSTATS : pour chaque cas et chaque répétition, un dépôt neuf et sa merge request, puis
 * DEUX reviews par l'API.
 * 1. La première, jouée par le faux agent des tests : elle enregistre exactement le constat du cas (la passe d'avant
 *    est une DONNÉE du cas, posée par le vrai chemin — rien n'est écrit en base à la main).
 * 2. Un commit change la ligne du constat (vrai ou faux correctif), puis la seconde review, par l'agent mesuré : la
 *    passe ne redit pas forcément le constat, et le contrôleur le relit dans le code (`review/anciens.js`).
 * L'état noté est celui que l'écran donne au constat d'avant (`/api/mrs/:id/findings`). */
const commun = require('../commun/banc');

const REGLAGES = { review_explain: '0', review_security: '0', review_check_findings: '1' };
const GRAVES = new Set(['blocker', 'major']);
const OUVERTS = new Set(['new', 'persistent']);

async function ouvrir({ agent = null, faux = null } = {}) {
  return commun.ouvrir({ agent, faux, config: REGLAGES, fauxToujours: true });
}

/* La seconde passe jouée par le faux agent (témoins) : `tout-corrige`, `tout-present`, `muet` (le contrôleur ne dit
   rien : git décide seul), `ideal` (ce que le cas attend). La passe elle-même ne redit rien. */
const SECONDE = { 'tout-corrige': 'anciens-corriges', 'tout-present': 'anciens-presents', muet: 'bien' };
function scenarioSeconde(ctx, cas) {
  const controle = ctx.scenario === 'ideal' ? (cas.attendu === 'ouvert' ? 'anciens-presents' : 'anciens-corriges') : SECONDE[ctx.scenario] || ctx.scenario;
  ctx.faux.repondreConstats([]);
  ctx.faux.jouer(`review=aucun,controle=${controle},*=bien`);
}

const journal = (ctx, jobId) => ctx.app.db.prepare('SELECT text FROM job_log WHERE job_id = ? ORDER BY id DESC LIMIT 12').all(jobId).map((x) => x.text).reverse().join('\n').slice(-2000);

/* Une review par l'API, attendue jusqu'au bout : `{ job, duree_ms }` ou `{ panne }`. */
async function reviewer(ctx, mrId) {
  const versions = () => ctx.app.db.prepare('SELECT COUNT(*) n FROM review_version WHERE mr_id = ?').get(mrId).n;
  const avant = versions();
  const r = await ctx.app.api('POST', `/api/mrs/${mrId}/review`, {});
  if (r.status !== 200 || !r.body || !r.body.id) return { panne: `review refusée (${r.status}) : ${r.text}`.slice(0, 300) };
  try { await commun.calme(ctx.app, ctx.copilot.timeoutActuel() * 4 + 300000); } catch { return { panne: 'la review ne se termine pas' }; }
  const job = ctx.app.db.prepare('SELECT id, status, message, started_at, finished_at FROM job WHERE id = ?').get(r.body.id) || {};
  // Un job « terminé » peut porter l'échec de sa MR (délai, agent introuvable) : sans nouvelle version, rien n'est mesuré.
  if (job.status !== 'done' || versions() === avant) return { panne: `review ${job.status || 'introuvable'} : ${job.message || ''}`.slice(0, 300), journal: journal(ctx, r.body.id) };
  return { job, duree_ms: job.started_at && job.finished_at ? Math.max(0, Date.parse(job.finished_at) - Date.parse(job.started_at)) : 0 };
}
const constats = async (ctx, mrId) => ((await ctx.app.api('GET', `/api/mrs/${mrId}/findings`)).body || {}).findings || [];

async function relireUneFois(ctx, cas, repetition) {
  let depot;
  try {
    depot = await commun.poserDepot(ctx, { nom: `${cas.nom}-${repetition}-${ctx.n + 1}` /* unique : un même banc rejoue les cas */, base: cas.base, branche: cas.avant, titre: 'Évolution du service de documents' });
  } catch (e) { return { panne: `banc : ${String(e.message).split('\n')[0]}`.slice(0, 300) }; }

  // 1. La passe d'avant, par le faux agent : le constat du cas, et lui seul.
  if (!ctx.mesureFaux) await commun.reglerAgent(ctx, { faux: true });
  const k = cas.constat;
  ctx.faux.repondreConstats([`${k.severity} | ${k.file} | ${k.line} | ${k.title}`]);
  ctx.faux.jouer('bien');
  const v1 = await reviewer(ctx, depot.mrId);
  if (v1.panne) return { panne: `banc, première passe : ${v1.panne}`, journal: v1.journal };
  const avant = (await constats(ctx, depot.mrId)).find((f) => f.title === k.title && OUVERTS.has(f.status));
  if (!avant) return { panne: 'banc : la première passe n’a pas enregistré le constat du cas' };

  // 2. Le correctif, puis la seconde passe par l'agent mesuré.
  try { await commun.avancerBranche(ctx, depot, cas.apres, 'correctif'); } catch (e) { return { panne: `banc : ${String(e.message).split('\n')[0]}`.slice(0, 300) }; }
  if (ctx.mesureFaux) scenarioSeconde(ctx, cas); else await commun.reglerAgent(ctx, { faux: false });
  const depuis = new Date().toISOString();
  const v2 = await reviewer(ctx, depot.mrId);
  if (v2.panne) return { panne: v2.panne, journal: v2.journal };
  const apres = await constats(ctx, depot.mrId);
  const ancien = apres.find((f) => f.fingerprint === avant.fingerprint) || null;
  const z = cas.zone;
  const zone = apres.filter((f) => f !== ancien && OUVERTS.has(f.status) && GRAVES.has(f.severity) && f.file === z.file
    && Number.isInteger(f.line) && f.line >= z.lignes[0] - z.tolerance && f.line <= z.lignes[1] + z.tolerance)
    .map((f) => ({ file: f.file, line: f.line, severity: f.severity, title: f.title }));
  return {
    mrId: depot.mrId,
    ancien: ancien ? { status: ancien.status, etat: ancien.etat, recheck: ancien.recheck || null, raison: ancien.raison || '' } : null,
    zone, tokens: commun.tokensMr(ctx, depot.mrId, depuis), duree_ms: v2.duree_ms,
  };
}

module.exports = { REGLAGES, ouvrir, relireUneFois };
