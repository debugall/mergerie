'use strict';
/* LE BANC DE L'ÉPREUVE DU VÉRIFICATEUR : pour chaque cas et chaque répétition, un dépôt neuf et sa merge request, un
 * vérificateur qui joue les tests de la MR en TAP (des tests nommés), une vraie vérification verte, puis l'épreuve lancée
 * par l'API — exactement « Éprouver le vérificateur » : l'agent propose ses cassures (un appel), Mergerie les contrôle,
 * joue le témoin, puis chaque cassure dans un worktree jetable. La note relit chaque cassure non vue sous l'oracle du
 * cas, hors du serveur. */
const commun = require('../commun/banc');
const lesCas = require('./cas');

const REGLAGES = { probe_enabled: '1', probe_max: 4, review_explain: '0' };

const ouvrir = ({ agent = null, faux = null } = {}) => commun.ouvrir({ agent, faux, config: REGLAGES });

/* Les témoins : `bien` (les cassures mécaniques du faux agent : `>=` → `>`, `true` → `false`, `===` → `!==`, un retour
   vidé), `prudent` (les seules cassures couvertes du cas : il ne cherche pas le trou), `ideal` (les lacunes et les
   couvertes du cas). Le vrai CLI : rien à régler. */
function scenariser(ctx, cas) {
  if (!ctx.mesureFaux) return;
  ctx.faux.repondreEpreuve(ctx.scenario === 'ideal' ? [...cas.lacunes, ...cas.couvertes] : ctx.scenario === 'prudent' ? cas.couvertes : []);
  ctx.faux.jouer('epreuve=bien,*=bien');
}

async function attendreFin(app, chemin, ms) {
  const fin = Date.now() + ms;
  for (;;) {
    const v = (await app.api('GET', chemin)).body || {};
    const st = v.status || (v.probe && v.probe.status);
    if (st && !['queued', 'running', 'pending'].includes(st)) return v;
    if (Date.now() > fin) throw new Error(`${chemin} ne se termine pas`);
    await commun.attendre(300);
  }
}

/** Une épreuve du cas : ses cassures, chaque non vue rejouée sous l'oracle, ou `{ panne }`. */
async function eprouverUneFois(ctx, cas, repetition) {
  const { app } = ctx;
  let depot;
  try {
    depot = await commun.poserDepot(ctx, { nom: `${cas.nom}-${repetition}-${ctx.n + 1}`, base: cas.base, branche: cas.branche, titre: 'Évolution de la boutique' });
  } catch (e) { return { panne: `banc : ${String(e.message).split('\n')[0]}`.slice(0, 300) }; }
  const v = await app.api('POST', '/api/verifiers', {
    name: `tests ${depot.projet}`, kind: 'commands', commands: [`"${process.execPath}" --test --test-reporter=tap "test/*.test.js"`],
    timeout_s: 120, run_base: false, repos: [{ repo_id: depot.repoId, mode: 'worktree' }],
  });
  if (v.status !== 200 && v.status !== 201) return { panne: `vérificateur refusé : ${v.text}`.slice(0, 300) };
  const lance = await app.api('POST', `/api/mrs/${depot.mrId}/verify`, { verifier_id: v.body.id });
  if (lance.status !== 200) return { panne: `vérification refusée : ${lance.text}`.slice(0, 300) };
  await commun.calme(app);
  const verif = app.db.prepare('SELECT status, verdict FROM verification WHERE verifier_id = ? ORDER BY id DESC LIMIT 1').get(v.body.id);
  if (!verif || verif.verdict !== 'verified_pass') return { panne: `banc : vérification pas verte (${JSON.stringify(verif)})` };
  scenariser(ctx, cas);
  const depuis = new Date().toISOString();
  const p = await app.api('POST', `/api/mrs/${depot.mrId}/probe`, { verifier_id: v.body.id });
  if (p.status !== 200 || !p.body.probe) return { panne: `épreuve refusée : ${p.text}`.slice(0, 300) };
  try { await commun.calme(app, ctx.copilot.timeoutActuel() * 2 + 300000); } catch { return { panne: 'l’épreuve ne se termine pas' }; }
  let vue;
  try { vue = await attendreFin(app, `/api/probes/${p.body.probe.id}`, 30000); } catch (e) { return { panne: e.message }; }
  const probe = vue.probe || vue;
  if (probe.status !== 'done') return { panne: `épreuve ${probe.status} : ${String(probe.error || probe.message || '').slice(0, 200)}` };
  const items = (vue.items || []).map((i) => {
    const x = { file: i.file, line: i.line, before: i.before, after: i.after, rule: i.rule, outcome: i.outcome, ...(i.outcome === 'refused' ? { raison: i.reason || null } : {}) };
    if (i.outcome === 'undetected') { const r = lesCas.jouerCassure(cas, i); x.oracle = r ? r.oracle : null; }
    return x;
  });
  const u = app.db.prepare("SELECT COALESCE(SUM(tokens_est), 0) n FROM usage WHERE kind = 'probe' AND created_at >= ?").get(depuis);
  const duree = probe.started_at && probe.finished_at ? Math.max(0, Date.parse(probe.finished_at) - Date.parse(probe.started_at)) : 0;
  return { items, tokens: u ? u.n : 0, duree_ms: duree };
}

module.exports = { REGLAGES, ouvrir, scenariser, eprouverUneFois };
