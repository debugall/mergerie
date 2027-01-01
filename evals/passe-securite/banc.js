'use strict';
/* LE BANC DE LA PASSE SÉCURITÉ : pour chaque cas et chaque répétition, un dépôt neuf (base sur `main`, la branche du
 * cas) et sa merge request, puis une review par l'API, passe sécurité cochée — où seule LA PASSE SÉCURITÉ est l'agent
 * mesuré. La review est jouée par le faux agent et ne trouve rien (le contrôle n'a donc rien à relire) ; à l'appel de la
 * passe sécurité, le faux passe la main au vrai CLI (`commun.relayer`) : même backend, même commande (`/security-review`
 * quand le CLI la porte), même base imposée en SHA, même diff. La note lit les constats que l'écran montre. */
const commun = require('../commun/banc');

const REGLAGES = { review_explain: '0', review_security: '1', review_check_findings: '1' };

async function ouvrir({ agent = null, faux = null } = {}) {
  const ctx = await commun.ouvrir({ agent, faux, config: REGLAGES, fauxToujours: true });
  if (!ctx.mesureFaux) await commun.relayer(ctx);
  return ctx;
}

const ligneDe = (z, titre) => `blocker | ${z.file} | ${z.lignes[0]} | ${titre || z.quoi}`;

/* Le scénario : la passe de review ne trouve rien ; la passe sécurité est le vrai CLI, ou un témoin — `aucun` (ne trouve
   rien), `bien` (un bloquant inventé, au hasard), `tout` (signale chaque zone du cas, la faille ancienne comprise),
   `ideal` (les seules failles introduites). */
function scenariser(ctx, cas) {
  ctx.faux.repondreConstats([]);
  if (!ctx.mesureFaux) { ctx.faux.repondreSecurite([]); ctx.faux.jouer('review=aucun,securite=relais,*=bien'); return; }
  const s = ctx.scenario;
  const zones = s === 'tout' ? [...cas.failles, ...cas.anciennes] : s === 'ideal' ? cas.failles : [];
  // `bien` : un bloquant inventé sur une ligne hors de toute zone, dans un fichier qui existe (un fichier absent serait
  // retiré par le contrôle mécanique de la passe).
  ctx.faux.repondreSecurite(s === 'bien' ? ['blocker | src/stockage.js | 1 | Faille inventée au hasard'] : zones.map((z) => ligneDe(z)));
  const mode = s === 'bien' ? 'bien' : (s === 'aucun' || !zones.length ? 'aucun' : 'bien');
  ctx.faux.jouer(`review=aucun,securite=${mode},*=bien`);
}

const journal = (ctx, jobId) => ctx.app.db.prepare('SELECT text FROM job_log WHERE job_id = ? ORDER BY id DESC LIMIT 12').all(jobId).map((x) => x.text).reverse().join('\n').slice(-2000);

/** Une review du cas, passe sécurité comprise : les constats de l'écran, ou `{ panne }`. */
async function passerUneFois(ctx, cas, repetition) {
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
  const version = app.db.prepare('SELECT md_path FROM review_version WHERE mr_id = ? ORDER BY version DESC LIMIT 1').get(depot.mrId);
  if (job.status !== 'done' || !version) return { panne: `review ${job.status || 'introuvable'} : ${job.message || ''}`.slice(0, 300), journal: journal(ctx, r.body.id) };
  /* Une passe en échec ne coûte pas la review (« passe sécurité sans résultat », et la review continue) : sans la ligne
     « passe sécurité terminée » au journal, rien n'est mesuré. */
  const log = app.db.prepare('SELECT text FROM job_log WHERE job_id = ? ORDER BY id').all(r.body.id).map((x) => x.text).join('\n');
  const mode = /(?:passe sécurité terminée|security pass done) \(([^)]+)\)/.exec(log);
  if (!mode) return { panne: `passe sécurité sans résultat : ${(/(?:passe sécurité sans résultat|security pass gave nothing) : ?(.*)/.exec(log) || [])[1] || '?'}`.slice(0, 300), journal: journal(ctx, r.body.id) };
  const vue = (await app.api('GET', `/api/mrs/${depot.mrId}/findings`)).body || {};
  const constats = (vue.findings || []).map((f) => ({ file: f.file, line: f.line, severity: f.severity, title: f.title, status: f.status, etat: f.etat }));
  const duree = job.started_at && job.finished_at ? Math.max(0, Date.parse(job.finished_at) - Date.parse(job.started_at)) : 0;
  return { mrId: depot.mrId, mode: mode[1], constats, tokens: commun.tokensDe(ctx, depot.mrId, 'security', depuis), duree_ms: duree };
}

module.exports = { REGLAGES, ouvrir, scenariser, passerUneFois };
