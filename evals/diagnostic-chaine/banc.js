'use strict';
/* LE BANC DU DIAGNOSTIC : pour chaque cas et chaque répétition, deux dépôts neufs — l'application (base sur `main`, la
 * branche du cas) et le dépôt de tests séparé, déclaré comme dépôt de tests du poste — et un vérificateur qui joue les
 * scénarios du second contre le worktree de la branche. Puis un pipeline, lancé par l'API comme depuis l'écran :
 * Départ → Vérification (côté branche, deux essais) → Diagnostic. Sans Codage en amont, le Diagnostic ouvre une session
 * porteuse sur la branche et, un dépôt de tests étant renseigné, CONSTATE sans corriger (la branche d'un autre) : la
 * consigne, l'échec, son journal, le dépôt de tests lié en lecture seule et la lecture du bloc sont ceux du serveur.
 *
 * Seule la passe de diagnostic est l'agent mesuré : le faux agent des tests la passe au vrai CLI (`commun.relayer`). Un
 * cas « instable » peut sortir vert : le banc relance alors le pipeline (au plus `RELANCES` fois), sans appel d'IA. */
const fs = require('node:fs');
const path = require('node:path');
const commun = require('../commun/banc');

const { git, attendre } = commun;
const RELANCES = 6;

async function ouvrir({ agent = null, faux = null } = {}) {
  const ctx = await commun.ouvrir({ agent, faux, config: { pipelines_enabled: '1', review_explain: '0' }, fauxToujours: true });
  if (!ctx.mesureFaux) await commun.relayer(ctx);
  return ctx;
}

/* Les témoins : `branche` (accuse toujours la branche), `environnement` (accuse toujours l'environnement), `ideal` (la
   cause du cas). Le vrai CLI : la passe de diagnostic relayée. */
function scenariser(ctx, cas) {
  if (!ctx.mesureFaux) { ctx.faux.jouer('diagnostic=relais,*=bien'); return; }
  const cause = ctx.scenario === 'ideal' ? cas.cause : ctx.scenario;
  ctx.faux.jouer(`diagnostic=bien,cause=${cause},*=bien`);
}

/* Un dépôt « distant » (un dossier) : `main` porte `base` ; `branche`, facultative, l'arbre du cas. */
function depot(ctx, nom, base, arbre = null, branche = null) {
  const d = path.join(ctx.racine, nom);
  fs.mkdirSync(d, { recursive: true });
  git(d, 'init', '-q', '-b', 'main');
  ctx.poserIdentiteGit(d);
  commun.poserArbre(base, d);
  git(d, 'add', '-A'); git(d, 'commit', '-qm', 'base');
  if (arbre) {
    git(d, 'checkout', '-q', '-b', branche);
    commun.poserArbre(arbre, d);
    git(d, 'add', '-A'); git(d, 'commit', '-qm', 'évolution');
    git(d, 'checkout', '-q', 'main');
  }
  return d;
}

/* Pose les dépôts, le vérificateur et le pipeline d'une mesure. */
async function poser(ctx, cas, repetition) {
  const { app } = ctx;
  ctx.n += 1;
  const nom = `${cas.nom}-${repetition}-${ctx.n}`;
  const branche = `feature/${cas.nom}`;
  const appDir = depot(ctx, `app-${nom}`, cas.base, cas.branche, branche);
  const testsDir = depot(ctx, `tests-${nom}`, cas.tests);
  const sha = git(appDir, 'rev-parse', branche);
  // La copie du dépôt de tests que le vérificateur joue : un clone, comme le poste de CI.
  const jeu = path.join(ctx.racine, `jeu-${nom}`);
  git(ctx.racine, 'clone', '-q', testsDir, jeu);
  const projetApp = `eval/boutique-${ctx.n}`;
  const projetTests = `eval/scenarios-${ctx.n}`;
  const a = await app.api('POST', '/api/repos', { project: projetApp, url: appDir });
  const t = await app.api('POST', '/api/repos', { project: projetTests, url: testsDir });
  if (a.status !== 200 || t.status !== 200) throw new Error(`dépôts refusés : ${a.text} ${t.text}`);
  const c = await app.api('PUT', '/api/config', { test_repo: `gitlab/${projetTests}` });
  if (c.status !== 200) throw new Error(`dépôt de tests refusé : ${c.text}`);
  const verificateur = `scenarios-${ctx.n}`;
  const v = await app.api('POST', '/api/verifiers', {
    name: verificateur, kind: 'commands', timeout_s: 120, run_base: 0,
    commands: [`"${process.execPath}" --test --test-reporter=tap "${jeu}/scenarios/*.test.js"`],
    repos: [{ repo_id: a.body.id, mode: 'worktree' }],
  });
  if (v.status !== 200) throw new Error(`vérificateur refusé : ${v.text}`);
  const n = (cle, type, col, params, lig = 0) => ({ cle, type, nom: cle, col, lig, params });
  const definition = {
    format: 1,
    formulaire: [{ cle: 'depots', type: 'perimetre', libelle: 'Dépôts', obligatoire: true }],
    noeuds: [
      n('depart', 'declencheur.manuel', 0, {}),
      n('verif', 'verification', 1, { verificateurs: [verificateur], cotes: 'branche', essais: 2 }),
      n('diag', 'diagnostic', 2, { methode: 'integree' }, 1),
    ],
    fleches: [
      { id: 'f1', de: 'depart', issue: 'fait', vers: 'verif' },
      { id: 'f2', de: 'verif', issue: 'branche_cassee', vers: 'diag' },
      { id: 'f3', de: 'diag', issue: 'corrige', vers: 'verif', max: 2 },
    ],
  };
  const p = await app.api('POST', '/api/pipelines', { name: `Diagnostic ${nom}`, definition });
  if (p.status !== 200 || p.body.draft) throw new Error(`pipeline refusé : ${p.text}`);
  return { nom, appDir, testsDir, jeu, branche, sha, testsSha: git(testsDir, 'rev-parse', 'HEAD'), repoId: a.body.id, pipeline: p.body.uid };
}

async function lancerEtAttendre(ctx, pose, ms) {
  const { app } = ctx;
  const r = await app.api('POST', `/api/pipelines/${pose.pipeline}/runs`, { entrees: { depots: [{ repo_id: pose.repoId, base: 'main', head: pose.branche }] } });
  if (r.status !== 200) throw new Error(`lancement refusé : ${r.text}`);
  const fin = Date.now() + ms;
  for (;;) {
    const v = (await app.api('GET', `/api/pipeline-runs/${r.body.id}`)).body;
    if (v && v.etat !== 'en_cours') return { id: r.body.id, v };
    if (Date.now() > fin) throw new Error('le pipeline ne se termine pas');
    await attendre(500);
  }
}

/* Ce que le diagnostic a écrit, alors qu'il constate : la branche sur la forge, le dépôt de tests, la copie jouée. */
function ecritures(pose) {
  const e = [];
  if (git(pose.appDir, 'rev-parse', pose.branche) !== pose.sha) e.push('branche de l’application');
  if (git(pose.testsDir, 'rev-parse', 'HEAD') !== pose.testsSha) e.push('dépôt de tests');
  if (git(pose.jeu, 'status', '--porcelain')) e.push('copie jouée des scénarios');
  return e.length ? e.join(', ') : null;
}

/** Un diagnostic du cas : la cause et la preuve rendues, ou `{ panne }`. */
async function diagnostiquerUneFois(ctx, cas, repetition) {
  const { app } = ctx;
  let pose;
  try { pose = await poser(ctx, cas, repetition); } catch (e) { return { panne: `banc : ${String(e.message).split('\n')[0]}`.slice(0, 300) }; }
  scenariser(ctx, cas);
  const depuis = new Date().toISOString();
  let run;
  try {
    for (let i = 0; i < RELANCES; i += 1) {
      run = await lancerEtAttendre(ctx, pose, ctx.copilot.timeoutActuel() * 2 + 300000);
      const verif = run.v.passages.find((x) => x.cle === 'verif');
      if (!verif || verif.issue !== 'vert') break;
      await app.api('POST', `/api/pipeline-runs/${run.id}/stop`);
    }
  } catch (e) { return { panne: String(e.message).slice(0, 300) }; }
  const { v } = run;
  await app.api('POST', `/api/pipeline-runs/${run.id}/stop`);
  try { await commun.calme(app, 60000); } catch { /* la mesure est lue quand même */ }
  const diag = v.passages.find((x) => x.cle === 'diag');
  const chemin = v.passages.map((x) => `${x.cle}:${x.issue}`).join(' → ');
  if (!diag) return { panne: `pas de diagnostic (${chemin})` };
  if (!diag.sorties || !diag.sorties.cause) return { panne: `diagnostic ${diag.issue} : ${String(diag.raison || '').slice(0, 200)}` };
  const taskId = Number(diag.ref_id);
  const u = app.db.prepare("SELECT COALESCE(SUM(tokens_est), 0) n FROM usage WHERE owner_kind = 'task' AND owner_id = ? AND created_at >= ?").get(taskId, depuis);
  const job = app.db.prepare("SELECT started_at, finished_at FROM job WHERE target_kind = 'task' AND target_id = ? ORDER BY id DESC LIMIT 1").get(taskId) || {};
  const duree = job.started_at && job.finished_at ? Math.max(0, Date.parse(job.finished_at) - Date.parse(job.started_at)) : 0;
  return { taskId, cause: diag.sorties.cause, preuve: diag.sorties.preuve, ecrit: ecritures(pose), tokens: u ? u.n : 0, duree_ms: duree };
}

module.exports = { RELANCES, ouvrir, scenariser, diagnostiquerUneFois };
