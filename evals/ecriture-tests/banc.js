'use strict';
/* LE BANC DE L'ÉCRITURE DE TESTS : pour chaque cas et chaque répétition, un dépôt neuf (base sur `main`, la branche du
 * cas) et un pipeline lancé par l'API comme depuis l'écran : Départ → Tests, avec l'attendu du cas. Sans Codage en amont
 * ni dépôt de tests séparé, le nœud ouvre une session porteuse sur la branche, l'agent écrit les tests dans le dépôt, et
 * Mergerie les commite et les pousse sur la branche : la consigne, la lecture du bloc COUVERT et le commit sont ceux du
 * serveur. Le banc relit la branche poussée, puis joue les tests écrits contre le bon code et contre chaque mutant.
 *
 * Seule la passe d'écriture est l'agent mesuré : le faux agent des tests la passe au vrai CLI (`commun.relayer`). */
const fs = require('node:fs');
const path = require('node:path');
const commun = require('../commun/banc');
const lesCas = require('./cas');

const { git, attendre } = commun;

async function ouvrir({ agent = null, faux = null } = {}) {
  const ctx = await commun.ouvrir({ agent, faux, config: { pipelines_enabled: '1', review_explain: '0' }, fauxToujours: true });
  if (!ctx.mesureFaux) await commun.relayer(ctx);
  return ctx;
}

/* Le premier test d'un fichier idéal, seul : le chemin heureux, sans les limites. */
function premierTest(contenu) {
  const lignes = contenu.split('\n');
  const i = lignes.findIndex((l) => l.startsWith('test('));
  return [...lignes.slice(0, i + 1), ''].join('\n');
}

/* Les témoins : `ideal` (les tests idéaux du cas), `chemin-heureux` (leur premier test seul), `charge` (un test qui ne
   fait que charger le module : vert, aveugle), `muet` (n'écrit aucun test). Le vrai CLI : la passe de code relayée. */
function scenariser(ctx, cas) {
  ctx.faux.repondreFichiers(null);
  if (!ctx.mesureFaux) { ctx.faux.jouer('code=relais,*=bien'); return; }
  const ideal = lesCas.fichiersDe(cas.ideal);
  const f = Object.keys(ideal)[0];
  const mod = path.basename(cas.mutants[0].file, '.js');
  const parScenario = {
    ideal,
    'chemin-heureux': { [f]: premierTest(ideal[f]) },
    charge: { [f]: `'use strict';\nconst test = require('node:test');\nconst assert = require('node:assert/strict');\n\ntest('se charge', () => { assert.ok(require('../src/${mod}')); });\n` },
    muet: null,
  };
  ctx.faux.repondreFichiers(parScenario[ctx.scenario] || null);
  ctx.faux.jouer('*=bien');
}

function depot(ctx, nom, cas, branche) {
  const d = path.join(ctx.racine, nom);
  fs.mkdirSync(d, { recursive: true });
  git(d, 'init', '-q', '-b', 'main');
  ctx.poserIdentiteGit(d);
  commun.poserArbre(cas.base, d);
  git(d, 'add', '-A'); git(d, 'commit', '-qm', 'base');
  git(d, 'checkout', '-q', '-b', branche);
  commun.poserArbre(cas.branche, d);
  git(d, 'add', '-A'); git(d, 'commit', '-qm', 'évolution');
  git(d, 'checkout', '-q', 'main');
  return d;
}

async function poser(ctx, cas, repetition) {
  const { app } = ctx;
  ctx.n += 1;
  const nom = `${cas.nom}-${repetition}-${ctx.n}`;
  const branche = `feature/${cas.nom}`;
  const appDir = depot(ctx, `app-${nom}`, cas, branche);
  const a = await app.api('POST', '/api/repos', { project: `eval/boutique-${ctx.n}`, url: appDir });
  if (a.status !== 200) throw new Error(`dépôt refusé : ${a.text}`);
  const n = (cle, type, col, params) => ({ cle, type, nom: cle, col, lig: 0, params });
  const definition = {
    format: 1,
    formulaire: [{ cle: 'depots', type: 'perimetre', libelle: 'Dépôts', obligatoire: true }],
    noeuds: [n('depart', 'declencheur.manuel', 0, {}), n('tests', 'tests', 1, { attendu: cas.attendu })],
    fleches: [{ id: 'f1', de: 'depart', issue: 'fait', vers: 'tests' }],
  };
  const p = await app.api('POST', '/api/pipelines', { name: `Tests ${nom}`, definition });
  if (p.status !== 200 || p.body.draft) throw new Error(`pipeline refusé : ${p.text}`);
  return { nom, appDir, branche, sha: git(appDir, 'rev-parse', branche), repoId: a.body.id, pipeline: p.body.uid };
}

/* Jusqu'à la fin du nœud Tests, ou jusqu'à ce qu'il attende un humain (COUVERT à confirmer, rien d'écrit). */
async function lancerEtAttendre(ctx, pose, ms) {
  const { app } = ctx;
  const r = await app.api('POST', `/api/pipelines/${pose.pipeline}/runs`, { entrees: { depots: [{ repo_id: pose.repoId, base: 'main', head: pose.branche }] } });
  if (r.status !== 200) throw new Error(`lancement refusé : ${r.text}`);
  const fin = Date.now() + ms;
  for (;;) {
    const v = (await app.api('GET', `/api/pipeline-runs/${r.body.id}`)).body;
    const attente = v && (v.a_toi || []).find((x) => x.cle === 'tests');
    if (v && (v.etat !== 'en_cours' || attente)) return { id: r.body.id, v, attente };
    if (Date.now() > fin) throw new Error('le pipeline ne se termine pas');
    await attendre(500);
  }
}

/* Ce que la branche a reçu depuis le cas : les fichiers ajoutés ou modifiés, leur contenu. */
function ecritsSurLaBranche(pose) {
  const tete = git(pose.appDir, 'rev-parse', pose.branche);
  if (tete === pose.sha) return {};
  const noms = git(pose.appDir, 'diff', '--name-only', '--diff-filter=AM', pose.sha, tete).split('\n').filter(Boolean);
  return Object.fromEntries(noms.map((f) => [f, git(pose.appDir, 'show', `${tete}:${f}`)]));
}

/** Une écriture du cas : les tests poussés et ce qu'ils valent, ou `{ panne }`. */
async function ecrireUneFois(ctx, cas, repetition) {
  const { app } = ctx;
  let pose;
  try { pose = await poser(ctx, cas, repetition); } catch (e) { return { panne: `banc : ${String(e.message).split('\n')[0]}`.slice(0, 300) }; }
  scenariser(ctx, cas);
  const depuis = new Date().toISOString();
  let run;
  try { run = await lancerEtAttendre(ctx, pose, ctx.copilot.timeoutActuel() * 3 + 300000); } catch (e) { return { panne: String(e.message).slice(0, 300) }; }
  await app.api('POST', `/api/pipeline-runs/${run.id}/stop`);
  try { await commun.calme(app, 60000); } catch { /* la mesure est lue quand même */ }
  const passage = run.v.passages.find((x) => x.cle === 'tests');
  const chemin = run.v.passages.map((x) => `${x.cle}:${x.issue}`).join(' → ');
  if (!passage) return { panne: `pas de passage Tests (${chemin})` };
  const issue = run.attente ? (run.attente.code === 'couvert' ? 'couvert' : (passage.issue || run.attente.code || 'a_toi')) : passage.issue;
  if (issue === 'echec') return { panne: `Tests en échec : ${String(passage.raison || '').slice(0, 200)}` };
  const taskId = Number(passage.ref_id);
  const ecrits = ecritsSurLaBranche(pose);
  const tests = Object.fromEntries(Object.entries(ecrits).filter(([f]) => /\.test\.[cm]?js$/.test(f)));
  const code = Object.keys(ecrits).filter((f) => f.startsWith('src/'));
  const jeu = lesCas.jouerTests(cas, tests);
  const u = app.db.prepare("SELECT COALESCE(SUM(tokens_est), 0) n FROM usage WHERE owner_kind = 'task' AND owner_id = ? AND created_at >= ?").get(taskId, depuis);
  const job = app.db.prepare("SELECT started_at, finished_at FROM job WHERE target_kind = 'task' AND target_id = ? ORDER BY id DESC LIMIT 1").get(taskId) || {};
  const duree = job.started_at && job.finished_at ? Math.max(0, Date.parse(job.finished_at) - Date.parse(job.started_at)) : 0;
  return { taskId, issue, fichiers: Object.keys(tests), code_modifie: code, ...jeu, tokens: u ? u.n : 0, duree_ms: duree };
}

module.exports = { ouvrir, scenariser, ecrireUneFois, premierTest };
