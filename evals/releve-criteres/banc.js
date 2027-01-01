'use strict';
/* LE BANC DU RELEVÉ DES CRITÈRES : pour chaque cas et chaque répétition, un dépôt neuf (une petite boutique, base sur
 * `main`) et sa merge request, puis un relevé lancé par l'API — exactement « Relever les critères » de la MR : la demande
 * du cas envoyée telle quelle, la BASE lue dans un worktree détaché, le vrai prompt, la vraie lecture du bloc. La note lit
 * la version que le relevé a écrite (ses critères et ses questions). Un appel à l'agent par mesure. */
const fs = require('node:fs');
const path = require('node:path');
const commun = require('../commun/banc');

async function ouvrir({ agent = null, faux = null } = {}) {
  const ctx = await commun.ouvrir({ agent, faux });
  // eslint-disable-next-line global-require
  ctx.criteres = require(`${commun.RACINE_MERGERIE}/src/session/criteres`);
  return ctx;
}

/* Les témoins : `bien` (les deux critères par défaut du faux agent : une remise de 10 % dès 100 €, un affichage sur la
   facture — à côté, sauf par hasard), `question` (pose toujours ses questions), `ideal` (le `quoi` de chaque critère
   attendu, tiré de la demande ; ses questions sur une demande trop mince). */
function scenariser(ctx, cas) {
  if (!ctx.mesureFaux) return;
  // Rien d'écrit : le faux agent rend alors ses deux critères par défaut (`[]` serait une liste vide, rendue telle quelle).
  fs.writeFileSync(path.join(ctx.faux.dir, 'criteres-reponse'), '');
  if (ctx.scenario !== 'ideal') { ctx.faux.jouer(`criteres=${ctx.scenario}`); return; }
  if (!cas.criteres.length) { ctx.faux.jouer('criteres=question'); return; }
  ctx.faux.repondreCriteres(cas.criteres.map((k, i) => ({ id: `C${i + 1}`, enonce: k.quoi, origine: k.quoi, hypothese: false, mode: 'test' })));
  ctx.faux.jouer('criteres=bien');
}

const journal = (ctx, jobId) => ctx.app.db.prepare('SELECT text FROM job_log WHERE job_id = ? ORDER BY id DESC LIMIT 12').all(jobId).map((x) => x.text).reverse().join('\n').slice(-2000);

/** Un relevé du cas : les critères et les questions de la version écrite, ou `{ panne }`. */
async function releverUneFois(ctx, cas, repetition) {
  const { app } = ctx;
  let depot;
  try {
    depot = await commun.poserDepot(ctx, { nom: `${cas.nom}-${repetition}-${ctx.n + 1}` /* unique : un même banc rejoue les cas */, base: cas.base, branche: cas.branche, titre: cas.demande.split('\n')[0] });
  } catch (e) { return { panne: `banc : ${String(e.message).split('\n')[0]}`.slice(0, 300) }; }
  scenariser(ctx, cas);
  const depuis = new Date().toISOString();
  const dernierJob = app.db.prepare('SELECT COALESCE(MAX(id), 0) n FROM job').get().n;
  const r = await app.api('POST', `/api/mrs/${depot.mrId}/criteria/releve`, { demande: cas.demande });
  if (r.status !== 200) return { panne: `relevé refusé (${r.status}) : ${r.text}`.slice(0, 300) };
  try { await commun.calme(app, ctx.copilot.timeoutActuel() * 2 + 120000); } catch { return { panne: 'le relevé ne se termine pas' }; }
  const job = app.db.prepare('SELECT id, status, message, started_at, finished_at FROM job WHERE id > ? ORDER BY id DESC LIMIT 1').get(dernierJob) || {};
  const p = ctx.criteres.porteurMr(depot.mrId);
  const set = ctx.criteres.brouillon(p);
  if (job.status !== 'done' || !set) return { panne: `relevé ${job.status || 'introuvable'} : ${job.message || ''}`.slice(0, 300), journal: job.id ? journal(ctx, job.id) : null };
  const criteres = ctx.criteres.criteresDe(set.id).map((c) => ({ statement: c.statement, origin: c.origin, hypothesis: !!c.hypothesis }));
  const qs = ctx.criteres.parse(set.questions_json, []) || [];
  const questions = qs.length;
  if (!criteres.length && !questions) return { panne: `relevé sans critère ni question (${set.pass_error || '?'})`, journal: journal(ctx, job.id) };
  const duree = job.started_at && job.finished_at ? Math.max(0, Date.parse(job.finished_at) - Date.parse(job.started_at)) : 0;
  return { mrId: depot.mrId, criteres, questions, textesQuestions: qs.map((q) => String((q && (q.question || q.text)) || q).slice(0, 300)), tokens: commun.tokensMr(ctx, depot.mrId, depuis), duree_ms: duree };
}

module.exports = { ouvrir, scenariser, releverUneFois };
