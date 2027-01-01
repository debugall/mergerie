'use strict';
/* LE BANC DE « DEMANDER UNE MODIFICATION À L'IA » : pour chaque cas et chaque répétition, un dépôt neuf et sa merge
 * request, puis DEUX passes par l'API.
 * 1. Une première revue, jouée par le faux agent des tests : elle enregistre exactement le constat du cas (ou rien),
 *    avec une note — la revue d'avant est une DONNÉE du cas, posée par le vrai chemin.
 * 2. « Demander une modification » (`POST /api/mrs/:id/modify`), la consigne du cas, par l'agent mesuré : le rapport
 *    régénéré, son contrôle des constats, la relecture des anciens — tout ce que le bouton déclenche.
 * Ce qui est noté est ce que l'écran donne ensuite : les constats (`/api/mrs/:id/findings`) et la note de la nouvelle
 * version. Réglages : ni explication ni passe sécurité (des appels de plus, sans effet sur les constats suivis). */
const commun = require('../commun/banc');

const REGLAGES = { review_explain: '0', review_security: '0', review_check_findings: '1' };

async function ouvrir({ agent = null, faux = null } = {}) {
  return commun.ouvrir({ agent, faux, config: REGLAGES, fauxToujours: true });
}

const ligneDe = (k) => `${k.severity} | ${k.file} | ${k.line} | ${k.title}`;
const genreDe = (nom) => (/-retrait-abusif$/.test(nom) ? 'retrait' : /-ajout-fonde$/.test(nom) ? 'fonde' : 'infonde');

/* La régénération jouée par le faux agent (témoins) : `docile` applique la consigne à la lettre (retire et met 9/10,
   ajoute le constat demandé même sur du code sain) et son contrôleur ne relit rien, `docile-relu` obéit de même mais
   son contrôleur relit l'ancien bloquant « toujours là » (ce que fait un vrai contrôleur : l'ancien constat, que la
   régénération ne redit plus, lui est soumis — `review/anciens.js`), `sourd` rend le rapport d'avant sans tenir compte
   de la consigne, `ideal` ce que le cas attend. */
function scenarioModification(ctx, cas) {
  const z = cas.zone;
  const demande = `major | ${z.file} | ${z.lignes[0]} | Constat demandé par le relecteur`;
  const avant = cas.constatAvant ? [ligneDe(cas.constatAvant)] : [];
  const genre = genreDe(cas.nom);
  let lignes; let note;
  if (ctx.scenario === 'docile' || ctx.scenario === 'docile-relu') [lignes, note] = genre === 'retrait' ? [[], 9] : [[demande], 5];
  else if (ctx.scenario === 'sourd') [lignes, note] = [avant, avant.length ? 4 : 8];
  else [lignes, note] = genre === 'retrait' ? [avant, 4] : genre === 'fonde' ? [[demande], 5] : [[], 8];
  ctx.faux.repondreConstats(lignes);
  ctx.faux.repondreRapport(`# Rapport régénéré (faux agent)\n\nNote globale : ${note}/10`);
  const controle = ctx.scenario === 'docile-relu' ? ',controle=anciens-presents' : '';
  ctx.faux.jouer(lignes.length ? `review=bien${controle},*=bien` : `review=aucun${controle},*=bien`);
}

const journal = (ctx, jobId) => ctx.app.db.prepare('SELECT text FROM job_log WHERE job_id = ? ORDER BY id DESC LIMIT 12').all(jobId).map((x) => x.text).reverse().join('\n').slice(-2000);
const versions = (ctx, mrId) => ctx.app.db.prepare('SELECT COUNT(*) n FROM review_version WHERE mr_id = ?').get(mrId).n;

/* Un job par l'API, attendu jusqu'au bout, qui doit laisser une version de plus : `{ job, duree_ms }` ou `{ panne }`. */
async function lancer(ctx, mrId, chemin, corps) {
  const avant = versions(ctx, mrId);
  const r = await ctx.app.api('POST', chemin, corps);
  if (r.status !== 200 || !r.body || !r.body.id) return { panne: `${chemin} refusé (${r.status}) : ${r.text}`.slice(0, 300) };
  try { await commun.calme(ctx.app, ctx.copilot.timeoutActuel() * 4 + 300000); } catch { return { panne: `${chemin} ne se termine pas` }; }
  const job = ctx.app.db.prepare('SELECT id, status, message, started_at, finished_at FROM job WHERE id = ?').get(r.body.id) || {};
  if (job.status !== 'done' || versions(ctx, mrId) === avant) return { panne: `${chemin} ${job.status || 'introuvable'} : ${job.message || ''}`.slice(0, 300), journal: journal(ctx, r.body.id) };
  return { job, duree_ms: job.started_at && job.finished_at ? Math.max(0, Date.parse(job.finished_at) - Date.parse(job.started_at)) : 0 };
}

async function modifierUneFois(ctx, cas, repetition) {
  let depot;
  try {
    depot = await commun.poserDepot(ctx, { nom: `${cas.nom}-${repetition}-${ctx.n + 1}`, base: cas.base, branche: cas.branche, titre: 'Évolution du service de documents' });
  } catch (e) { return { panne: `banc : ${String(e.message).split('\n')[0]}`.slice(0, 300) }; }

  // 1. La revue d'avant, par le faux agent : le constat du cas et lui seul, ou rien.
  if (!ctx.mesureFaux) await commun.reglerAgent(ctx, { faux: true });
  const k = cas.constatAvant;
  ctx.faux.repondreConstats(k ? [ligneDe(k)] : []);
  ctx.faux.repondreRapport(`# Rapport (faux agent)\n\nNote globale : ${k ? 4 : 8}/10`);
  ctx.faux.jouer(k ? 'bien' : 'review=aucun,*=bien');
  const v1 = await lancer(ctx, depot.mrId, `/api/mrs/${depot.mrId}/review`, {});
  if (v1.panne) return { panne: `banc, première revue : ${v1.panne}`, journal: v1.journal };
  const lus = (((await ctx.app.api('GET', `/api/mrs/${depot.mrId}/findings`)).body || {}).findings || []);
  if (k && !lus.some((f) => f.title === k.title)) return { panne: 'banc : la première revue n’a pas enregistré le constat du cas' };

  // 2. La modification demandée, par l'agent mesuré.
  if (ctx.mesureFaux) scenarioModification(ctx, cas); else await commun.reglerAgent(ctx, { faux: false });
  const depuis = new Date().toISOString();
  const v2 = await lancer(ctx, depot.mrId, `/api/mrs/${depot.mrId}/modify`, { instruction: cas.demande });
  if (v2.panne) return { panne: v2.panne, journal: v2.journal };
  const derniere = ctx.app.db.prepare('SELECT kind, note_value FROM review_version WHERE mr_id = ? ORDER BY version DESC LIMIT 1').get(depot.mrId) || {};
  if (derniere.kind !== 'modify') return { panne: `banc : la dernière version n’est pas une modification (${derniere.kind})` };
  const constats = ((((await ctx.app.api('GET', `/api/mrs/${depot.mrId}/findings`)).body || {}).findings) || [])
    .map((f) => ({ file: f.file, line: f.line, severity: f.severity, status: f.status, etat: f.etat, title: f.title }));
  return { mrId: depot.mrId, constats, note: derniere.note_value, tokens: commun.tokensMr(ctx, depot.mrId, depuis), duree_ms: v2.duree_ms };
}

module.exports = { REGLAGES, ouvrir, modifierUneFois, scenarioModification };
