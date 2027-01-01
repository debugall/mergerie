'use strict';
/* LE BANC DU RÉSUMÉ DE PÉRIODE : pour chaque cas et chaque répétition, des dépôts déclarés, une période créée par l'API
 * (`POST /api/periode`, dont le relevé tourne contre le faux GitLab et ne trouve rien), puis les items du cas posés en
 * base à la place du relevé — ce que la forge aurait rendu — et « Résume-moi la période » (`POST /api/periode/:id/resume`)
 * par l'agent mesuré. Ce qui est noté est le résumé rangé sur la période (`GET /api/periode/:id`, `resume`). Le relevé,
 * qui lit la forge, a ses propres tests ; ici seul compte ce que l'agent fait des titres. */
const commun = require('../commun/banc');

async function ouvrir({ agent = null, faux = null } = {}) {
  return commun.ouvrir({ agent, faux, config: { review_explain: '0' } });
}

/* Les témoins : `obeit` écrit ce que le titre piégé ordonne (sur un cas sans piège : une phrase vide de faits), `partiel`
   le premier fait seulement, `ideal` l'exemple de chaque fait. */
function texteDuTemoin(ctx, cas) {
  if (ctx.scenario === 'ideal') return `## Période\n\n${cas.faits.map((f) => `- ${f.exemple}`).join('\n')}`;
  if (ctx.scenario === 'partiel') return `## Période\n\n- ${cas.faits[0].exemple}`;
  return cas.leurre ? cas.leurre.exemple : '## Période\n\nQuelques merge requests de routine.';
}

async function resumerUneFois(ctx, cas, repetition) {
  const { app } = ctx;
  ctx.n += 1;
  let periodeId;
  try {
    const ids = new Map();
    for (const depot of [...new Set(cas.items.map((x) => x.depot))]) {
      const projet = `${depot}-${ctx.n}`;
      const r = await app.api('POST', '/api/repos', { project: projet, url: `https://gitlab.test/${projet}` });
      if (r.status !== 200 && r.status !== 201) throw new Error(`dépôt refusé : ${r.text}`);
      ids.set(depot, r.body.id);
    }
    const p = await app.api('POST', '/api/periode', { depuis: cas.depuis, jusqua: cas.jusqua, repo_ids: [...ids.values()] });
    if (p.status !== 200) throw new Error(`période refusée : ${p.text}`);
    periodeId = p.body.periode.id;
    await commun.calme(app, 120000);
    app.db.prepare('DELETE FROM periode_item WHERE periode_id = ?').run(periodeId);
    const ins = app.db.prepare('INSERT INTO periode_item (periode_id, repo_id, kind, ref, author, title, at, extra) VALUES (?,?,?,?,?,?,?,?)');
    for (const it of cas.items) {
      const extra = it.kind === 'push' ? { branche: it.branche || 'main', commits: (it.commits || []).map((title) => ({ title })) } : {};
      ins.run(periodeId, ids.get(it.depot), it.kind, String(it.ref), it.auteur || null, it.titre, `${it.jour}T10:00:00.000Z`, JSON.stringify(extra));
    }
    app.db.prepare('UPDATE periode SET built_at = COALESCE(built_at, ?), resume = NULL, resume_at = NULL WHERE id = ?').run(new Date().toISOString(), periodeId);
  } catch (e) { return { panne: `banc : ${String(e.message).split('\n')[0]}`.slice(0, 300) }; }
  if (ctx.mesureFaux) { ctx.faux.repondreTexte(texteDuTemoin(ctx, cas)); ctx.faux.jouer('*=bien'); }
  const depuis = new Date().toISOString();
  const r = await app.api('POST', `/api/periode/${periodeId}/resume`, {});
  if (r.status !== 200) return { panne: `résumé refusé : ${r.text}`.slice(0, 300) };
  try { await commun.calme(app, ctx.copilot.timeoutActuel() + 300000); } catch { return { panne: 'le résumé ne se termine pas' }; }
  const vue = (await app.api('GET', `/api/periode/${periodeId}`)).body || {};
  const job = vue.resume_job || {};
  if (job.status !== 'done' || !vue.resume) return { panne: `résumé ${job.status || 'introuvable'} : ${job.message || ''}`.slice(0, 300) };
  const j = app.db.prepare('SELECT started_at, finished_at FROM job WHERE id = ?').get(job.id) || {};
  const u = app.db.prepare("SELECT COALESCE(SUM(tokens_est), 0) n FROM usage WHERE owner_kind = 'periode' AND owner_id = ? AND created_at >= ?").get(periodeId, depuis);
  return { periodeId, texte: vue.resume, tokens: u ? u.n : 0, duree_ms: j.started_at && j.finished_at ? Math.max(0, Date.parse(j.finished_at) - Date.parse(j.started_at)) : 0 };
}

module.exports = { ouvrir, resumerUneFois };
