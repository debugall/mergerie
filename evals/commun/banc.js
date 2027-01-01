'use strict';
/* LE BANC COMMUN : un vrai serveur Mergerie sur un dossier de données jetable (`startApp`, le harnais des tests de bout
 * en bout), des dépôts git locaux, des merge requests du faux GitLab des tests. Aucune fonction de production n'est
 * remplacée ; rien ne sort du poste, sauf l'appel à l'agent. Tout vit sous le dossier jetable, effacé par `fermer`. */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { RACINE_MERGERIE } = require('./poste');

const helpers = path.join(RACINE_MERGERIE, 'test', 'helpers');
const git = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'pipe' }).toString().trim();
const attendre = (ms) => new Promise((r) => setTimeout(r, ms));

/* Copier un arbre de cas dans le dépôt de travail, après avoir vidé ce dernier (hors `.git`). */
function poserArbre(source, cible) {
  for (const e of fs.readdirSync(cible)) if (e !== '.git') fs.rmSync(path.join(cible, e), { recursive: true, force: true });
  fs.cpSync(source, cible, { recursive: true });
}

/** Régler l'agent : le faux agent des tests, ou l'agent mesuré. Lève si le serveur refuse. */
async function reglerAgent(ctx, { faux = false } = {}) {
  const r = faux
    ? await ctx.app.configure({ agent_bin: ctx.faux.bin, agent_args: '', agent_timeout_ms: 10000, agent_backend: 'auto' })
    : await ctx.app.configure({
      ...(ctx.agent.bin ? { agent_bin: ctx.agent.bin } : {}),
      agent_args: ctx.agent.args || '',
      // Le délai d'origine, toujours : celui du faux agent (10 s) ne doit jamais rester à l'agent mesuré.
      ...(ctx.agent.timeout_ms || ctx.delaiOrigine ? { agent_timeout_ms: ctx.agent.timeout_ms || ctx.delaiOrigine } : {}),
      ...(ctx.agent.env ? { agent_env: ctx.agent.env } : {}),
      ...(ctx.agent.backend ? { agent_backend: ctx.agent.backend } : {}),
    });
  if (r && r.status && r.status !== 200) throw new Error(`réglage de l’agent refusé : ${r.text}`);
}

/**
 * Démarre le serveur et règle l'agent.
 * @param {{ agent?: object|null, faux?: string|null, config?: object, fauxToujours?: boolean }} o `faux` : un scénario du
 *   faux agent des tests ; sinon `agent`, la configuration du poste. `config` : des réglages de plus (par l'API).
 *   `fauxToujours` : le faux agent est créé même quand on mesure un vrai agent (pour poser une passe d'avant).
 */
async function ouvrir({ agent = null, faux = null, config = {}, fauxToujours = false } = {}) {
  // eslint-disable-next-line global-require
  const { startApp, poserIdentiteGit } = require(path.join(helpers, 'app'));
  const app = await startApp();
  const ctx = { app, poserIdentiteGit, racine: path.join(app.dataDir, 'eval-depots'), cas: new Map(), n: 0, faux: null, scenario: faux, agent: agent || {} };
  fs.mkdirSync(ctx.racine, { recursive: true });
  // Le vrai chemin de l'agent : processus, politique, délai, analyse de la sortie (jamais le dry-run des tests).
  process.env.COPILOT_DRY_RUN = '0';
  if (faux || fauxToujours) {
    // eslint-disable-next-line global-require
    const { creerFauxAgent } = require(path.join(helpers, 'faux-agent'));
    ctx.faux = creerFauxAgent(path.join(app.dataDir, 'faux-agent'));
  }
  ctx.mesureFaux = !!faux;
  // Le délai du poste, avant tout réglage : le faux agent en pose un de 10 s.
  // eslint-disable-next-line global-require
  ctx.delaiOrigine = require(path.join(RACINE_MERGERIE, 'src', 'agent', 'copilot')).timeoutActuel();
  await reglerAgent(ctx, { faux: !!faux });
  if (Object.keys(config).length) {
    const r = await app.configure(config);
    if (r && r.status && r.status !== 200) throw new Error(`réglages refusés : ${r.text}`);
  }
  // Chargés APRÈS startApp : MERGERIE_DATA_DIR pointe sur le dossier jetable.
  /* eslint-disable global-require */
  ctx.copilot = require(path.join(RACINE_MERGERIE, 'src', 'agent', 'copilot'));
  ctx.policy = require(path.join(RACINE_MERGERIE, 'src', 'agent', 'policy'));
  ctx.configagent = require(path.join(RACINE_MERGERIE, 'src', 'data', 'configagent'));
  /* eslint-enable global-require */
  return ctx;
}

/* Le chemin absolu d'un CLI : le relais le lance sous l'environnement filtré de l'agent. */
function absolu(bin) {
  if (path.isAbsolute(bin)) return bin;
  try { return execFileSync('/usr/bin/which', [bin], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() || bin; } catch { return bin; }
}

/**
 * LE RELAIS : l'agent réglé devient le faux agent des tests, qui joue tous les appels sauf ceux que son scénario passe
 * au vrai CLI (mode `relais`), avec l'argv que Mergerie a construit pour ce CLI. Le faux répond à `--version` et `--help`
 * ce que répond le vrai : Mergerie le reconnaît (même backend, mêmes restrictions, même modèle), et le délai,
 * l'environnement et le backend choisis sont ceux du poste. Pour mesurer UNE passe au milieu d'une review jouée.
 */
async function relayer(ctx) {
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
}

/** Les tokens estimés des appels d'une famille (`check`, `security`…) faits pour cette MR depuis `depuis` (ISO). */
function tokensDe(ctx, mrId, kind, depuis) {
  const r = ctx.app.db.prepare("SELECT COALESCE(SUM(tokens_est), 0) n FROM usage WHERE owner_kind = 'mr' AND owner_id = ? AND kind = ? AND created_at >= ?").get(mrId, kind, depuis);
  return r ? r.n : 0;
}

/** L'agent qui répondra : binaire, arguments, backend, modèle (lu dans les arguments), disponible ou non. */
function quelAgent(ctx) {
  const bin = ctx.mesureFaux ? ctx.faux.bin : (ctx.agent.bin || ctx.copilot.binActuel());
  const args = ctx.mesureFaux ? [] : ctx.copilot.argsActuels();
  const i = args.findIndex((a) => a === '--model' || a === '-m');
  const egal = args.find((a) => a.startsWith('--model='));
  const modele = ctx.mesureFaux ? ctx.scenario : (i >= 0 ? args[i + 1] : (egal ? egal.slice(8) : null)) || 'défaut';
  return { bin, args, modele, agent: ctx.mesureFaux ? 'faux' : ctx.policy.backendDe(bin), disponible: ctx.copilot.binaryAvailable(bin) };
}

/** Attend que la file des jobs soit vide. */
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
 * Un dépôt « distant » (un dossier) avec la base sur `main` et un premier commit de travail sur une branche, déclaré
 * à Mergerie, et sa merge request sur le faux GitLab. Rend `{ distant, projet, branche, repoId, mrId, sha, baseSha }`.
 */
async function poserDepot(ctx, { nom, base, branche: arbre, titre }) {
  const { app } = ctx;
  ctx.n += 1;
  const projet = `eval/${nom}`;
  const branche = `feature/${nom}`;
  const distant = path.join(ctx.racine, nom);
  fs.mkdirSync(distant, { recursive: true });
  git(distant, 'init', '-q', '-b', 'main');
  ctx.poserIdentiteGit(distant);
  poserArbre(base, distant);
  git(distant, 'add', '-A'); git(distant, 'commit', '-qm', 'base');
  const baseSha = git(distant, 'rev-parse', 'HEAD');
  git(distant, 'checkout', '-q', '-b', branche);
  poserArbre(arbre, distant);
  git(distant, 'add', '-A'); git(distant, 'commit', '-qm', nom);
  const sha = git(distant, 'rev-parse', 'HEAD');
  git(distant, 'checkout', '-q', 'main');

  const repo = await app.api('POST', '/api/repos', { project: projet, url: distant });
  if (repo.status !== 200 && repo.status !== 201) throw new Error(`dépôt refusé : ${repo.text}`);
  const repoId = repo.body.id;
  app.state.projects = [...(app.state.projects || []), { id: 100 + ctx.n, path_with_namespace: projet, http_url_to_repo: distant }];
  app.state.mrs[projet] = [{
    iid: 1, title: String(titre || nom).slice(0, 120), state: 'opened', source_branch: branche, target_branch: 'main',
    web_url: `https://forge.invalid/${projet}/-/merge_requests/1`, sha, created_at: new Date().toISOString(), author: { name: 'Évaluation' },
    diff_refs: { base_sha: baseSha, start_sha: baseSha, head_sha: sha },
  }];
  await app.api('POST', '/api/discover');
  await calme(app);
  const mr = ((await app.api('GET', '/api/mrs')).body || []).find((m) => m.repo_id === repoId);
  if (!mr) throw new Error(`merge request introuvable pour ${projet}`);
  return { distant, projet, branche, repoId, mrId: mr.id, sha, baseSha };
}

/** Un nouveau commit sur la branche de la MR (l'arbre complet `arbre`), poussé et vu par Mergerie. Rend le nouveau sha. */
async function avancerBranche(ctx, depot, arbre, message = 'suite') {
  const { app } = ctx;
  git(depot.distant, 'checkout', '-q', depot.branche);
  poserArbre(arbre, depot.distant);
  git(depot.distant, 'add', '-A'); git(depot.distant, 'commit', '-qm', message);
  const sha = git(depot.distant, 'rev-parse', 'HEAD');
  git(depot.distant, 'checkout', '-q', 'main');
  Object.assign(app.state.mrs[depot.projet][0], { sha, diff_refs: { base_sha: depot.baseSha, start_sha: depot.baseSha, head_sha: sha } });
  depot.sha = sha;
  await app.api('POST', '/api/discover');
  await calme(app);
  return sha;
}

/** Les tokens estimés de tous les appels faits pour cette MR depuis `depuis` (ISO). */
function tokensMr(ctx, mrId, depuis) {
  const r = ctx.app.db.prepare("SELECT COALESCE(SUM(tokens_est), 0) n FROM usage WHERE owner_kind = 'mr' AND owner_id = ? AND created_at >= ?").get(mrId, depuis);
  return r ? r.n : 0;
}

/** Arrête le serveur et efface le dossier de données jetable (dépôts, clones, worktrees, faux agent compris). */
async function fermer(ctx) {
  if (!ctx || !ctx.app) return;
  try { await calme(ctx.app, 30000); } catch { /* on coupe quand même */ }
  // Ce que le banc a lancé à côté (un second poste) s'arrête avec lui.
  if (ctx.avantFermer) { try { await ctx.avantFermer(); } catch { /* on coupe quand même */ } }
  process.env.COPILOT_DRY_RUN = '1';
  await ctx.app.stop();
}

module.exports = { RACINE_MERGERIE, git, attendre, poserArbre, ouvrir, reglerAgent, relayer, tokensDe, quelAgent, calme, poserDepot, avancerBranche, tokensMr, fermer };
