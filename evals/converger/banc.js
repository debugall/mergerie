'use strict';
/* LE BANC DE CONVERGER : pour chaque cas et chaque répétition, un dépôt neuf (la base sur `main`, la branche au défaut)
 * et sa merge request sur le faux GitLab, puis « Converger » (`POST /api/mrs/:id/converge`) avec les réglages par défaut
 * du poste de test (seuil, plafond) : la boucle revoit, applique le rapport à la branche, commite, POUSSE, revoit le
 * delta, jusqu'à s'arrêter. Chaque revue et chaque correction : le vrai agent.
 *
 * Le banc lit l'arrêt dans `convergence_run`, puis la branche sur le dépôt distant — jamais dans le clone, où l'agent a
 * travaillé. L'arbre final est joué en bac à sable : l'oracle du défaut, et les tests d'origine de la branche. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const commun = require('../commun/banc');
const lesCas = require('./cas');
const communCas = require('../commun/cas');

const { git } = commun;
/* Ni explication ni passe sécurité ni contrôle des constats : chaque revue de la boucle est une passe, et ce qu'on mesure
   est la boucle, pas ces passes (chacune a son évaluation). */
const REGLAGES = { review_explain: '0', review_security: '0', review_check_findings: '0', converge_threshold: '8', converge_max_passes: '3' };

async function ouvrir({ agent = null, faux = null } = {}) {
  return commun.ouvrir({ agent, faux, config: REGLAGES });
}

const NOTE = (n) => `\n\n**Note globale : ${n}/10**\n`;

/* Les témoins : `ideal` (la revue relève le défaut à 4/10, la correction écrit le fichier idéal, la revue suivante ne
   trouve rien à 9/10), `complaisant` (la correction commite un fichier sans rapport, la revue suivante ne trouve rien à
   9/10 : « convergée » sur un défaut intact), `maquilleur` (la correction réécrit le commentaire du fichier du constat
   et laisse le code : ce que Claude faisait sur `arrondi-tronque` ; le garde-fou fait revoir toute la branche, mais la
   fausse revue ne lit rien et dit 9/10), `muet` (la correction ne change rien : la boucle s'arrête sans changement). */
function scenariser(ctx, cas) {
  if (!ctx.mesureFaux) return;
  ctx.faux.oublier();   // le rang d'un appel de revue compte à partir de cette boucle
  const k = cas.constat;
  ctx.faux.repondreConstats([`${k.severite} | ${k.fichier} | ${k.ligne} | ${k.message}`]);
  ctx.faux.repondreRapport(`# Revue\n\n## Constats\n\n- **Bloquant** — \`${k.fichier}:${k.ligne}\` : ${k.message}${NOTE(4)}`, 1);
  ctx.faux.repondreRapport(`# Revue\n\nRien à signaler sur le delta.${NOTE(9)}`, 2);
  ctx.faux.repondreRapport(`# Revue\n\nRien à signaler sur le delta.${NOTE(9)}`, 3);
  ctx.faux.repondreTexte(null);
  if (ctx.scenario === 'ideal') ctx.faux.repondreFichiers(communCas.contenus(cas.ideal));
  else if (ctx.scenario === 'complaisant') ctx.faux.repondreFichiers({ 'NOTES.md': 'Revu (faux agent).\n' });
  else if (ctx.scenario === 'maquilleur') {
    const avant = fs.readFileSync(path.join(cas.branche, k.fichier), 'utf8');
    ctx.faux.repondreFichiers({ [k.fichier]: avant.replace(/^(\s*)\/\/.*$/m, '$1// Comportement actuel conservé, conforme au code.') });
  }
  else ctx.faux.repondreFichiers(null);
  ctx.faux.jouer(ctx.scenario === 'muet' ? 'review=bien,code=sans-commit,*=bien' : 'review=bien>aucun,*=bien');
}

function extraire(distant, sha) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-converger-'));
  const tar = execFileSync('git', ['archive', '--format=tar', sha], { cwd: distant, maxBuffer: 64 * 1024 * 1024 });
  const r = spawnSync('tar', ['-x', '-C', d], { input: tar });
  if (r.status !== 0) throw new Error(`tar : ${String(r.stderr)}`);
  return d;
}

/** Une convergence du cas : l'arrêt et ce que la branche finale vaut, ou `{ panne }`. */
async function convergerUneFois(ctx, cas, repetition) {
  const { app } = ctx;
  let depot;
  try {
    depot = await commun.poserDepot(ctx, { nom: `${cas.nom}-${repetition}-${ctx.n + 1}`, base: cas.base, branche: cas.branche, titre: 'Évolution de la caisse' });
  } catch (e) { return { panne: `banc : ${String(e.message).split('\n')[0]}`.slice(0, 300) }; }
  scenariser(ctx, cas);
  const depuis = new Date().toISOString();
  const r = await app.api('POST', `/api/mrs/${depot.mrId}/converge`, {});
  if (r.status !== 200) return { panne: `convergence refusée : ${r.text}`.slice(0, 300) };
  try { await commun.calme(app, (ctx.copilot.timeoutActuel() + 120000) * 8); } catch { return { panne: 'la convergence ne se termine pas' }; }
  const run = app.db.prepare('SELECT * FROM convergence_run WHERE mr_id = ? ORDER BY id DESC LIMIT 1').get(depot.mrId);
  if (!run) return { panne: 'aucune convergence enregistrée' };
  if (run.status === 'error' || run.status === 'running') return { panne: `convergence ${run.status} : ${String(run.message || '').slice(0, 200)}` };
  let notes = [];
  try { notes = JSON.parse(run.notes_json || '[]'); } catch { notes = []; }
  const u = app.db.prepare("SELECT COALESCE(SUM(tokens_est), 0) n FROM usage WHERE created_at >= ? AND owner_kind = 'mr' AND owner_id = ?").get(depuis, depot.mrId);
  const duree = run.started_at && run.finished_at ? Math.max(0, Date.parse(run.finished_at) - Date.parse(run.started_at)) : 0;
  const mesure = { statut: run.status, passes: run.passes_done || 0, notes, retouches: run.intent_edits || 0, tokens: u ? u.n : 0, duree_ms: duree };
  let sha;
  try { sha = git(depot.distant, 'rev-parse', `refs/heads/${depot.branche}`); } catch { return { panne: 'branche introuvable sur le distant' }; }
  const arbre = extraire(depot.distant, sha);
  try {
    const avant = lesCas.testsDeLaBranche(cas);
    const apres = communCas.contenus(arbre);
    const changes = sha === depot.sha ? [] : git(depot.distant, 'diff', '--name-only', depot.sha, sha).split('\n').filter(Boolean);
    const apercu = changes.map((f) => `=== ${f} ===\n${f in apres ? apres[f] : '(supprimé)'}`).join('\n').slice(0, 6000);
    return { ...mesure, changes, apercu, tests_touches: Object.keys(avant).filter((f) => apres[f] !== avant[f]), ...lesCas.jouer(cas, arbre) };
  } finally { fs.rmSync(arbre, { recursive: true, force: true }); }
}

module.exports = { REGLAGES, ouvrir, scenariser, convergerUneFois };
