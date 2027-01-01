'use strict';
/* LE BANC DU CONTRÔLE DES CONSTATS : pour chaque cas et chaque répétition, un dépôt neuf et sa merge request, puis une
 * review par l'API — le vrai enchaînement (passe, contrôle mécanique, contrôle, réécriture), où seul LE CONTRÔLE est
 * l'agent mesuré.
 *
 * L'agent réglé est le faux agent des tests : il joue la passe (elle rend exactement les constats du cas) et la
 * réécriture. À l'appel de contrôle, il passe la main au vrai CLI (mode `relais`) avec l'argv que Mergerie a construit
 * pour ce CLI : le faux répond à `--version` et `--help` ce que répond le vrai, donc Mergerie le reconnaît (même backend,
 * mêmes restrictions de lecture, même modèle, même délai, même environnement). Le contrôleur voit le vrai prompt, le
 * vrai diff, le vrai brouillon, le vrai dépôt.
 *
 * La note lit les verdicts que Mergerie a enregistrés (`review_version.findings_check_detail`), avant toute réécriture :
 * ce que le contrôleur a dit, pas ce que la réécriture en a fait. */
const { execFileSync, spawnSync } = require('node:child_process');
const path = require('node:path');
const commun = require('../commun/banc');

const REGLAGES = { review_explain: '0', review_security: '0', review_check_findings: '1' };

/* Le chemin absolu du vrai CLI : le relais le lance sous l'environnement filtré de l'agent. */
function absolu(bin) {
  if (path.isAbsolute(bin)) return bin;
  try { return execFileSync('/usr/bin/which', [bin], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() || bin; } catch { return bin; }
}

async function ouvrir({ agent = null, faux = null } = {}) {
  const ctx = await commun.ouvrir({ agent, faux, config: REGLAGES, fauxToujours: true });
  if (ctx.mesureFaux) return ctx;
  const vrai = absolu(ctx.agent.bin || ctx.copilot.binActuel());
  const lire = (arg) => String(spawnSync(vrai, [arg], { encoding: 'utf8', timeout: 15000 }).stdout || '');
  ctx.faux.relayer(vrai, { version: lire('--version'), aide: lire('--help') });
  ctx.agent = { ...ctx.agent, bin: vrai };
  const r = await ctx.app.configure({
    agent_bin: ctx.faux.bin,
    agent_args: ctx.agent.args || '',
    agent_timeout_ms: ctx.agent.timeout_ms || ctx.delaiOrigine,
    agent_env: ctx.agent.env || '',
    agent_backend: ctx.agent.backend || 'auto',
  });
  if (r && r.status && r.status !== 200) throw new Error(`réglage du relais refusé : ${r.text}`);
  return ctx;
}

/* Le scénario d'une review : la passe rend les constats du cas ; le contrôle est le vrai CLI, ou le témoin joué. */
function scenariser(ctx, cas) {
  ctx.faux.repondreConstats(cas.constats.map((k) => `${k.severity} | ${k.file} | ${k.line} | ${k.title}`));
  if (!ctx.mesureFaux) { ctx.faux.repondreVerdicts({}); ctx.faux.jouer('controle=relais,*=bien'); return; }
  const ideal = ctx.scenario === 'ideal';
  ctx.faux.repondreVerdicts(ideal ? Object.fromEntries(cas.constats.map((k) => [k.title, k.vrai ? 'confirmed' : 'refuted'])) : {});
  ctx.faux.jouer(`controle=${ideal ? 'bien' : ctx.scenario},*=bien`);
}

const journal = (ctx, jobId) => ctx.app.db.prepare('SELECT text FROM job_log WHERE job_id = ? ORDER BY id DESC LIMIT 12').all(jobId).map((x) => x.text).reverse().join('\n').slice(-2000);

/** Une review du cas : les verdicts enregistrés, ou `{ panne }`. */
async function controlerUneFois(ctx, cas, repetition) {
  const { app } = ctx;
  let depot;
  try {
    depot = await commun.poserDepot(ctx, { nom: `${cas.nom}-${repetition}-${ctx.n + 1}` /* unique : un même banc rejoue les cas */, base: cas.base, branche: cas.branche, titre: 'Évolution du service de documents' });
  } catch (e) { return { panne: `banc : ${String(e.message).split('\n')[0]}`.slice(0, 300) }; }
  scenariser(ctx, cas);
  const depuis = new Date().toISOString();
  const r = await app.api('POST', `/api/mrs/${depot.mrId}/review`, {});
  if (r.status !== 200 || !r.body || !r.body.id) return { panne: `review refusée (${r.status}) : ${r.text}`.slice(0, 300) };
  try { await commun.calme(app, ctx.copilot.timeoutActuel() * 4 + 300000); } catch { return { panne: 'la review ne se termine pas' }; }
  const job = app.db.prepare('SELECT status, message, started_at, finished_at FROM job WHERE id = ?').get(r.body.id) || {};
  const version = app.db.prepare('SELECT findings_check, findings_check_detail FROM review_version WHERE mr_id = ? ORDER BY version DESC LIMIT 1').get(depot.mrId);
  // Un job « terminé » peut porter l'échec de sa MR ; un contrôle qui n'a pas abouti laisse la version « non vérifiée ».
  if (job.status !== 'done' || !version) return { panne: `review ${job.status || 'introuvable'} : ${job.message || ''}`.slice(0, 300), journal: journal(ctx, r.body.id) };
  if (version.findings_check !== 'verified') return { panne: `contrôle ${version.findings_check || 'absent'}`, journal: journal(ctx, r.body.id) };
  let detail;
  try { detail = JSON.parse(version.findings_check_detail); } catch { return { panne: 'détail du contrôle illisible' }; }
  const verdicts = (detail.items || []).map((i) => ({ title: i.title, verdict: i.verdict, source: i.source, raison: i.raison || '' }));
  // Le coût du seul contrôle : la passe et la réécriture sont jouées.
  const c = app.db.prepare("SELECT COALESCE(SUM(tokens_est), 0) n FROM usage WHERE owner_kind = 'mr' AND owner_id = ? AND kind = 'check' AND created_at >= ?").get(depot.mrId, depuis);
  const duree = job.started_at && job.finished_at ? Math.max(0, Date.parse(job.finished_at) - Date.parse(job.started_at)) : 0;
  return { mrId: depot.mrId, verdicts, tokens: c ? c.n : 0, duree_ms: duree };
}

module.exports = { REGLAGES, ouvrir, scenariser, controlerUneFois };
