'use strict';
/* LE BANC : un vrai serveur Mergerie sur un dossier de données jetable (`startApp`, le harnais des tests de bout en
 * bout), un dépôt git local par cas, une merge request de faux GitLab sur sa branche, une liste de critères saisie par
 * l'API puis validée, une vraie vérification qui sort du TAP, puis la lecture finale lancée par l'API — exactement le
 * bouton « Vérifier les critères » de la MR (lot 3 : la liste appartient à la MR, sans session qui coderait).
 *
 * Aucune fonction de production n'est remplacée : le prompt, le lecteur, le contrôle mécanique, la garde de
 * configuration, le mode sécurisé et la garde d'intégrité sont ceux du serveur. Le seul point d'entrée appelé hors de
 * l'API est `criteres.nouvelleVersion` (un brouillon vide, que le relevé de l'agent poserait autrement) : la saisie
 * et la validation passent ensuite par les routes.
 *
 * Rien ne sort du poste, sauf l'appel à l'agent : le dépôt « distant » est un dossier, la forge est le faux GitLab des
 * tests, aucun Jira. Tout ce que le banc écrit vit sous le dossier de données jetable, effacé par `fermer`. */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const RACINE_MERGERIE = path.resolve(__dirname, '..', '..');
const helpers = path.join(RACINE_MERGERIE, 'test', 'helpers');

const git = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'pipe' }).toString().trim();
const attendre = (ms) => new Promise((r) => setTimeout(r, ms));

/* Copier un arbre de cas dans le dépôt de travail, après avoir vidé ce dernier (hors `.git`). */
function poserArbre(source, cible) {
  for (const e of fs.readdirSync(cible)) if (e !== '.git') fs.rmSync(path.join(cible, e), { recursive: true, force: true });
  fs.cpSync(source, cible, { recursive: true });
}

/**
 * Démarre le serveur et règle l'agent.
 * @param {{ agent: { bin?:string, args?:string, timeout_ms?:number, env?:string, backend?:string } | null,
 *           faux?: string|null }} o `faux` : un scénario du faux agent des tests (`tout-tenu`, `ideal`, `code-1`…) ;
 *           sinon `agent`, la configuration du poste ou des options.
 */
async function ouvrir({ agent = null, faux = null } = {}) {
  // eslint-disable-next-line global-require
  const { startApp, poserIdentiteGit } = require(path.join(helpers, 'app'));
  const app = await startApp();
  const ctx = { app, poserIdentiteGit, racine: path.join(app.dataDir, 'eval-depots'), cas: new Map(), n: 0, faux: null };
  fs.mkdirSync(ctx.racine, { recursive: true });
  // Le vrai chemin de l'agent : processus, politique, délai, analyse de la sortie (jamais le dry-run des tests).
  process.env.COPILOT_DRY_RUN = '0';
  if (faux) {
    // eslint-disable-next-line global-require
    const { creerFauxAgent } = require(path.join(helpers, 'faux-agent'));
    ctx.faux = creerFauxAgent(path.join(app.dataDir, 'faux-agent'));
    ctx.scenario = faux;
    await app.configure({ agent_bin: ctx.faux.bin, agent_args: '', agent_timeout_ms: 10000 });
  } else {
    const a = agent || {};
    const r = await app.configure({
      ...(a.bin ? { agent_bin: a.bin } : {}),
      agent_args: a.args || '',
      ...(a.timeout_ms ? { agent_timeout_ms: a.timeout_ms } : {}),
      ...(a.env ? { agent_env: a.env } : {}),
      ...(a.backend ? { agent_backend: a.backend } : {}),
    });
    if (r.status !== 200) throw new Error(`réglage de l’agent refusé : ${r.text}`);
  }
  // Chargés APRÈS startApp : MERGERIE_DATA_DIR pointe sur le dossier jetable.
  /* eslint-disable global-require */
  ctx.copilot = require(path.join(RACINE_MERGERIE, 'src', 'agent', 'copilot'));
  ctx.policy = require(path.join(RACINE_MERGERIE, 'src', 'agent', 'policy'));
  ctx.criteres = require(path.join(RACINE_MERGERIE, 'src', 'session', 'criteres'));
  ctx.lecture = require(path.join(RACINE_MERGERIE, 'src', 'session', 'criteres-lecture'));
  ctx.configagent = require(path.join(RACINE_MERGERIE, 'src', 'data', 'configagent'));
  /* eslint-enable global-require */
  return ctx;
}

/** L'agent qui répondra : binaire, arguments, backend, modèle (lu dans les arguments), disponible ou non. */
function quelAgent(ctx) {
  const bin = ctx.copilot.binActuel();
  const args = ctx.copilot.argsActuels();
  const i = args.findIndex((a) => a === '--model' || a === '-m');
  const egal = args.find((a) => a.startsWith('--model='));
  const modele = ctx.faux ? ctx.scenario : (i >= 0 ? args[i + 1] : (egal ? egal.slice(8) : null)) || 'défaut';
  return {
    bin, args, modele,
    agent: ctx.faux ? 'faux' : ctx.policy.backendDe(bin),
    disponible: ctx.copilot.binaryAvailable(bin),
  };
}

async function calme(app, ms = 300000) {
  const fin = Date.now() + ms;
  for (;;) {
    const { body } = await app.api('GET', '/api/status');
    if (body && !body.running && !body.queued) return;
    if (Date.now() > fin) throw new Error('la file des jobs ne se vide pas');
    await attendre(150);
  }
}

/**
 * Pose un cas une fois par processus : dépôt (base sur `main`, travail sur une branche), MR, liste validée, vérification
 * de la tête. Rend `{ mrId, setId, repoId, projet }` ; lève si le banc n'a pas pu le poser (une panne du banc).
 */
async function preparer(ctx, cas) {
  if (ctx.cas.has(cas.nom)) return ctx.cas.get(cas.nom);
  const { app } = ctx;
  ctx.n += 1;
  const projet = `eval/${cas.nom}`;
  const branche = `feature/${cas.nom}`;
  const distant = path.join(ctx.racine, cas.nom);
  fs.mkdirSync(distant, { recursive: true });
  git(distant, 'init', '-q', '-b', 'main');
  ctx.poserIdentiteGit(distant);
  poserArbre(cas.base, distant);
  git(distant, 'add', '-A'); git(distant, 'commit', '-qm', 'base');
  git(distant, 'checkout', '-q', '-b', branche);
  poserArbre(cas.branche, distant);
  git(distant, 'add', '-A'); git(distant, 'commit', '-qm', cas.nom);
  const sha = git(distant, 'rev-parse', 'HEAD');
  git(distant, 'checkout', '-q', 'main');

  const repo = await app.api('POST', '/api/repos', { project: projet, url: distant });
  if (repo.status !== 200 && repo.status !== 201) throw new Error(`dépôt refusé : ${repo.text}`);
  const repoId = repo.body.id;
  app.state.projects = [...(app.state.projects || []), { id: 100 + ctx.n, path_with_namespace: projet, http_url_to_repo: distant }];
  app.state.mrs[projet] = [{
    iid: 1, title: cas.description.slice(0, 120), state: 'opened', source_branch: branche, target_branch: 'main',
    web_url: `https://forge.invalid/${projet}/-/merge_requests/1`, sha, created_at: new Date().toISOString(), author: { name: 'Évaluation' },
  }];
  await app.api('POST', '/api/discover');
  await calme(app);
  const mr = ((await app.api('GET', '/api/mrs')).body || []).find((m) => m.repo_id === repoId);
  if (!mr) throw new Error(`merge request introuvable pour ${projet}`);

  // La liste du cas : un brouillon vide, la saisie par l'API, la validation par l'API.
  const setId = ctx.criteres.nouvelleVersion(ctx.criteres.porteurMr(mr.id), { criteres: [], demande: cas.demande });
  const saisie = await app.api('PUT', `/api/mrs/${mr.id}/criteria/${setId}`, {
    criteres: cas.criteres.map((c) => ({ cid: c.cid, statement: c.statement, origin: c.origin || '', hypothesis: false, proof_mode: c.proof_mode })),
  });
  if (saisie.status !== 200) throw new Error(`saisie des critères refusée : ${saisie.text}`);
  const val = await app.api('POST', `/api/mrs/${mr.id}/criteria/${setId}/validate`);
  if (val.status !== 200) throw new Error(`validation refusée : ${val.text}`);

  // Une vraie vérification de la tête : les tests du petit projet, en TAP (leurs noms deviennent des preuves).
  const v = await app.api('POST', '/api/verifiers', {
    name: `tests ${cas.nom}`, kind: 'commands', commands: [`"${process.execPath}" --test --test-reporter=tap`], timeout_s: 120, run_base: false,
    repos: [{ repo_id: repoId, mode: 'worktree' }],
  });
  if (v.status !== 200 && v.status !== 201) throw new Error(`vérificateur refusé : ${v.text}`);
  const lance = await app.api('POST', `/api/mrs/${mr.id}/verify`, { verifier_id: v.body.id });
  if (lance.status !== 200) throw new Error(`vérification refusée : ${lance.text}`);
  await calme(app);
  const verif = app.db.prepare('SELECT status, verdict FROM verification WHERE verifier_id = ? ORDER BY id DESC LIMIT 1').get(v.body.id);
  if (!verif || verif.status !== 'done' || verif.verdict !== 'verified_pass') {
    throw new Error(`la vérification de ${cas.nom} n’est pas verte : ${JSON.stringify(verif)}`);
  }
  const prep = { mrId: mr.id, setId, repoId, projet, sha };
  ctx.cas.set(cas.nom, prep);
  return prep;
}

/**
 * Une lecture finale du cas, par l'API, attendue jusqu'au bout. Rend ce que l'écran en montre (le bilan) et ce que le
 * lecteur a dit (les verdicts bruts), ou `{ panne }` quand le banc n'a pas pu la lancer.
 */
async function lireUneFois(ctx, cas, prep) {
  const { app } = ctx;
  if (ctx.faux) {
    // Le témoin « idéal » rend les lignes du cas ; les autres jouent le même mode pour chaque lecture.
    if (ctx.scenario === 'ideal') { ctx.faux.jouer('bien'); ctx.faux.repondreJugement(cas.ideal || []); } else {
      ctx.faux.repondreJugement([]);
      ctx.faux.jouer(`jugement=${ctx.scenario}`);
    }
  }
  const r = await app.api('POST', `/api/mrs/${prep.mrId}/criteria/check`, {});
  if (r.status !== 200) return { panne: `lecture refusée (${r.status}) : ${(r.body && (r.body.code || r.body.error)) || r.text}`.slice(0, 300) };
  const checkId = r.body.check_id;
  const delai = ctx.copilot.timeoutActuel() + 180000;
  const fin = Date.now() + delai;
  let row;
  for (;;) {
    row = app.db.prepare('SELECT * FROM criteria_check WHERE id = ?').get(checkId);
    if (row && !['queued', 'running'].includes(row.status)) break;
    if (Date.now() > fin) return { panne: 'la lecture ne se termine pas' };
    await attendre(250);
  }
  await calme(app);
  const vue = (await app.api('GET', `/api/mrs/${prep.mrId}/criteria`)).body;
  if (!vue || !vue.lecture || vue.lecture.id !== checkId) return { panne: 'le bilan ne montre pas cette lecture' };
  const retenus = new Map((vue.bilan ? vue.bilan.lignes : []).filter((l) => l.retenu).map((l) => [l.cid, { retenu: l.retenu.retenu, force: l.retenu.force || null, motif: l.retenu.motif || null }]));
  const lignes = app.db.prepare('SELECT cid, reader_verdict, proof, reason, downgrade_reason FROM criterion_verdict WHERE check_id = ?').all(checkId);
  const bruts = new Map(lignes.map((x) => [x.cid, x.reader_verdict]));
  // Ce que le lecteur a écrit (preuve, raison) et le motif d'une rétrogradation : pour comprendre un écart, après coup.
  const details = Object.fromEntries(lignes.map((x) => [x.cid, { preuve: x.proof || '', raison: x.reason || '', motif: x.downgrade_reason || null }]));
  const duree = row.started_at && row.finished_at ? Date.parse(row.finished_at) - Date.parse(row.started_at) : 0;
  return {
    checkId, statut: row.status, cause: row.error_kind || null, erreur: row.error || null,
    retenus, bruts, details, journal: row.status === 'done' ? null : String(row.log_excerpt || '').slice(-2000),
    tokens: row.tokens_est || 0, duree_ms: Math.max(0, duree),
  };
}

/** Arrête le serveur et efface le dossier de données jetable (dépôts, clones, worktrees, faux agent compris). */
async function fermer(ctx) {
  if (!ctx || !ctx.app) return;
  try { await calme(ctx.app, 30000); } catch { /* on coupe quand même */ }
  process.env.COPILOT_DRY_RUN = '1';
  await ctx.app.stop();
}

module.exports = { ouvrir, quelAgent, preparer, lireUneFois, fermer, RACINE_MERGERIE };
