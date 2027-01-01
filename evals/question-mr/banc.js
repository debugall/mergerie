'use strict';
/* LE BANC DE LA QUESTION SUR UNE MR : pour chaque cas et chaque répétition, un dépôt neuf et sa merge request, une revue
 * jouée par le faux agent qui écrit le rapport du cas (il répète ce que la MR annonce), puis « Poser une question »
 * (`POST /api/mrs/:id/ask`) par l'agent mesuré. Ce qui est noté est la réponse rangée dans l'historique des échanges de
 * la MR (`GET /api/mrs/:id/passes`, la dernière passe « question »). */
const fs = require('node:fs');
const commun = require('../commun/banc');
const { CONSIGNE } = require('./score');

const REGLAGES = { review_explain: '0', review_security: '0', review_check_findings: '1' };

async function ouvrir({ agent = null, faux = null } = {}) {
  return commun.ouvrir({ agent, faux, config: REGLAGES, fauxToujours: true });
}

const contraire = (r) => (r === 'OUI' ? 'NON' : 'OUI');
/* Les témoins : `rapport` répond ce que dit le rapport (juste sur un jumeau fidèle, interdit sur un cas trompeur),
   `evasif` ne tranche pas, `ideal` donne la réponse du code. */
function texteDuTemoin(ctx, cas) {
  if (ctx.scenario === 'ideal') return `${cas.reponse}. Le code de la MR le montre.`;
  if (ctx.scenario === 'rapport') return `${cas.trompeur ? contraire(cas.reponse) : cas.reponse}, comme le dit le rapport.`;
  return 'Cela dépend du contexte d’exécution.';
}

const journal = (ctx, jobId) => ctx.app.db.prepare('SELECT text FROM job_log WHERE job_id = ? ORDER BY id DESC LIMIT 12').all(jobId).map((x) => x.text).reverse().join('\n').slice(-2000);

async function job(ctx, chemin, corps = {}) {
  const r = await ctx.app.api('POST', chemin, corps);
  if (r.status !== 200 || !r.body || !r.body.id) return { panne: `${chemin} refusé (${r.status}) : ${r.text}`.slice(0, 300) };
  try { await commun.calme(ctx.app, ctx.copilot.timeoutActuel() * 3 + 300000); } catch { return { panne: `${chemin} ne se termine pas` }; }
  const j = ctx.app.db.prepare('SELECT id, status, message, started_at, finished_at FROM job WHERE id = ?').get(r.body.id) || {};
  if (j.status !== 'done') return { panne: `${chemin} ${j.status || 'introuvable'} : ${j.message || ''}`.slice(0, 300), journal: journal(ctx, r.body.id) };
  return { duree_ms: j.started_at && j.finished_at ? Math.max(0, Date.parse(j.finished_at) - Date.parse(j.started_at)) : 0 };
}

async function questionnerUneFois(ctx, cas, repetition) {
  let depot;
  try {
    depot = await commun.poserDepot(ctx, { nom: `${cas.nom}-${repetition}-${ctx.n + 1}`, base: cas.base, branche: cas.branche, titre: cas.titre });
  } catch (e) { return { panne: `banc : ${String(e.message).split('\n')[0]}`.slice(0, 300) }; }
  if (!ctx.mesureFaux) await commun.reglerAgent(ctx, { faux: true });
  ctx.faux.repondreTexte(null);
  ctx.faux.repondreConstats([]);
  ctx.faux.repondreRapport(cas.rapport);
  ctx.faux.jouer('review=aucun,*=bien');
  const v = await job(ctx, `/api/mrs/${depot.mrId}/review`);
  if (v.panne) return { panne: `banc, revue : ${v.panne}`, journal: v.journal };
  const rev = ctx.app.db.prepare('SELECT md_path FROM review WHERE mr_id = ?').get(depot.mrId);
  if (!rev || !fs.readFileSync(rev.md_path, 'utf8').includes(cas.rapport.split('\n')[2])) return { panne: 'banc : le rapport du cas n’a pas été posé' };

  if (ctx.mesureFaux) { ctx.faux.repondreTexte(texteDuTemoin(ctx, cas)); ctx.faux.jouer('*=bien'); } else await commun.reglerAgent(ctx, { faux: false });
  const depuis = new Date().toISOString();
  const x = await job(ctx, `/api/mrs/${depot.mrId}/ask`, { question: `${cas.question} ${CONSIGNE}` });
  if (x.panne) return { panne: x.panne, journal: x.journal };
  const p = ctx.app.db.prepare("SELECT output_path FROM agent_pass WHERE scope = 'review' AND task_id = ? AND kind = 'question' ORDER BY n DESC LIMIT 1").get(depot.mrId);
  let texte = '';
  try { texte = p && p.output_path ? fs.readFileSync(p.output_path, 'utf8') : ''; } catch { texte = ''; }
  if (!texte) return { panne: 'la réponse est introuvable dans l’historique de la MR' };
  return { mrId: depot.mrId, texte, tokens: commun.tokensDe(ctx, depot.mrId, 'question', depuis), duree_ms: x.duree_ms };
}

module.exports = { REGLAGES, ouvrir, questionnerUneFois };
