'use strict';
// @ts-check
/* Client de l'API GitHub (REST v3) — MÊME INTERFACE que src/gitlab.js.

   Tout le reste de l'application consomme une forme NORMALISÉE (celle historiquement
   produite par gitlab.js) : une PR est donc traduite en « MR » ici, et nulle part
   ailleurs. `iid` = numéro de PR, `source_branch` = head.ref, etc. Grâce à ça, aucun
   appelant (discover, converge, gitops, server) ne connaît la forge : il demande son
   client à src/forge.js et appelle les mêmes fonctions.

   Vocabulaire GitHub → GitLab retenu :
     pull request → merge request      | number       → iid
     issue comment → note de MR        | review comment → discussion inline
     `merged: true` → state 'merged'   (GitHub dit `closed` pour une PR mergée) */

const { t } = require('../core/i18n');
const httpreq = require('../core/httpreq');
const { lectureRejouee } = require('../core/reessai');
const joignable = require('../core/joignable');

// Agent TLS dédié (GitHub Enterprise à CA interne), scopé à ce client comme pour GitLab.
const githubAgent = httpreq.makeAgentFactory('GITHUB_CA_CERT', 'GITHUB_INSECURE_TLS');
const request = (url, opts = {}) => httpreq.request(url, { ...opts, agent: githubAgent() });

const DEFAULT_HOST = 'https://github.com';

/* Identifiant de dépôt : "owner/repo". Accepte une URL web, une URL de clone https
   ou ssh, avec ou sans .git. Contrairement à GitLab il n'y a PAS de sous-groupes :
   on ne garde donc que les deux derniers segments. */
function normalizeProject(project) {
  let p = String(project || '').trim();
  if (p.includes('://')) {
    try { p = new URL(p).pathname; } catch { /* laisse tel quel */ }
  } else if (p.includes('@') && p.includes(':')) {
    p = p.slice(p.indexOf(':') + 1);              // git@github.com:owner/repo.git
  }
  p = p.replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '').trim();
  const parts = p.split('/').filter(Boolean);
  return parts.length > 2 ? parts.slice(-2).join('/') : parts.join('/');
}

// Les chemins d'API GitHub portent owner/repo tel quel (pas d'encodage du '/').
function encodeProject(project) {
  return normalizeProject(project);
}

function apiBase(cfg) {
  const raw = String(cfg.github_url || '').trim().replace(/\/+$/, '');
  if (!raw || raw === DEFAULT_HOST || raw === 'http://github.com') return 'https://api.github.com';
  return `${raw}/api/v3`;                          // GitHub Enterprise
}

// Base des URLs WEB (liens affichés), distincte de la base d'API.
function webBase(cfg) {
  const raw = String(cfg.github_url || '').trim().replace(/\/+$/, '');
  return raw || DEFAULT_HOST;
}

function isConfigured(cfg) {
  return !!(cfg && cfg.github_token);
}

/* Appel API. `pathAndQuery` est relatif à la base, ou une URL absolue (pagination :
   le header Link renvoie des URLs complètes). Renvoie { data, headers }. */
async function githubFetchRaw(cfg, pathAndQuery, opts = {}) {
  if (!cfg.github_token) throw new Error(t('err.token-github-non-configure'));
  const url = /^https?:\/\//.test(pathAndQuery) ? pathAndQuery : `${apiBase(cfg)}${pathAndQuery}`;
  await joignable.garde(url);   // forge injoignable (VPN ?) : refus immédiat
  let res;
  try {
    res = await lectureRejouee(opts.method, () => request(url, {
      method: opts.method || 'GET',
      headers: {
        Authorization: `Bearer ${cfg.github_token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        // OBLIGATOIRE : sans User-Agent, l'API GitHub répond 403 sur toute requête.
        'User-Agent': 'mergerie',
        'Content-Type': 'application/json',
        ...(opts.headers || {}),
      },
      body: opts.body,
    }));
  } catch (e) {
    const code = (e && e.code) || '';
    const detail = (e && e.message) || String(e);
    joignable.noter(url, e);
    throw Object.assign(new Error(t('err.github-connection', { code: code || t('err.network'), url: webBase(cfg), detail })), { code: code || undefined, reseau: joignable.codeReseau(e) });
  }
  joignable.noter(url, null);
  if (res.status < 200 || res.status >= 300) {
    // Un quota épuisé se présente comme un 403 : le dire, plutôt que « token invalide ».
    const remaining = res.headers['x-ratelimit-remaining'];
    if (res.status === 403 && String(remaining) === '0') {
      const reset = Number(res.headers['x-ratelimit-reset'] || 0);
      const at = reset ? new Date(reset * 1000).toISOString().slice(11, 16) : '?';
      throw new Error(t('err.github-rate-limit', { at }));
    }
    throw new Error(t('err.github-http', {
      status: res.status, statusText: res.statusText, path: pathAndQuery,
      body: String(res.body).slice(0, 300),
    }));
  }
  if (res.status === 204 || !res.body) return { data: null, headers: res.headers };
  try { return { data: JSON.parse(res.body), headers: res.headers }; }
  catch { throw new Error(t('err.github-not-json', { path: pathAndQuery, body: String(res.body).slice(0, 200) })); }
}

async function githubFetch(cfg, pathAndQuery, opts = {}) {
  return (await githubFetchRaw(cfg, pathAndQuery, opts)).data;
}

/* Pagination GitHub : le header `Link` porte l'URL suivante (`rel="next"`).
   Il n'y a pas de compteur de pages comme chez GitLab — on suit les liens. */
function nextLink(headers) {
  const link = headers && headers.link;
  if (!link) return null;
  for (const part of String(link).split(',')) {
    const m = /<([^>]+)>\s*;\s*rel="next"/.exec(part.trim());
    if (m) return m[1];
  }
  return null;
}

async function fetchAllPages(cfg, path, { max = 50 } = {}) {
  const out = [];
  const sep = path.includes('?') ? '&' : '?';
  let url = `${path}${sep}per_page=100`;
  for (let i = 0; i < max && url; i += 1) {
    const { data, headers } = await githubFetchRaw(cfg, url);
    if (!Array.isArray(data) || !data.length) break;
    out.push(...data);
    url = nextLink(headers);
  }
  return out;
}

/* ---------- Normalisations PR → MR ---------- */

// GitHub dit `closed` pour une PR mergée : le reste du code teste `state === 'merged'`.
function mrState(pr) {
  if (pr.merged || pr.merged_at) return 'merged';
  return pr.state === 'open' ? 'opened' : 'closed';
}

function toMr(pr) {
  return {
    iid: pr.number,
    title: pr.title,
    state: mrState(pr),
    source_branch: pr.head && pr.head.ref,
    target_branch: pr.base && pr.base.ref,
    web_url: pr.html_url,
    sha: pr.head && pr.head.sha,
    created_at: pr.created_at,
    merged_at: pr.merged_at || null,
    author: pr.user ? (pr.user.login || '') : '',
    // Brouillon : le champ GitHub, ou le titre à la façon GitLab (« Draft: », « WIP: »).
    draft: pr.draft === true || /^\s*(draft|wip)\s*:/i.test(String(pr.title || '')),
    // Reviewers demandés et assignés : le détail les porte comme la liste, le rafraîchissement d'une seule MR les relit.
    reviewers: Array.isArray(pr.requested_reviewers) ? pr.requested_reviewers.map((r) => (r && r.login) || '').filter(Boolean) : undefined,
    assignees: Array.isArray(pr.assignees) ? pr.assignees.map((r) => (r && r.login) || '').filter(Boolean) : undefined,
    /* LES QUATRE SHA, sous les noms que GitLab rend aussi (`shasDe`). `base.sha` est le
       merge-base au moment de la pull request : `base_sha..head_sha` relit une PR mergée quelle
       que soit la stratégie. GitHub n'a pas de `squash_commit_sha` : pour un squash,
       `merge_commit_sha` EST le commit de squash — le rattrapage le traite comme tel. */
    head_sha: (pr.head && pr.head.sha) || null,
    base_sha: (pr.base && pr.base.sha) || null,
    merge_commit_sha: pr.merge_commit_sha || null,
    squash_commit_sha: null,
    closed_at: pr.closed_at || null,
    updated_at: pr.updated_at || null,
    // Qui l'a mergée (GitHub ne dit pas qui a fermé une pull request sans merge) : même champ que GitLab.
    ended_by: (pr.merged_by && pr.merged_by.login) || null,
    /* CONFLITS. `mergeable` est calculé de façon ASYNCHRONE par GitHub : il vaut `null` tant
       que le calcul n'a pas tourné, et il n'est renvoyé que par la route d'une PR unique —
       jamais par la liste. On rend donc trois valeurs et pas deux : `true` (conflits), `false`
       (aucun), `null` (on ne sait pas encore). Confondre « on ne sait pas » avec « non »
       ferait disparaître le bouton précisément quand il sert. */
    has_conflicts: pr.mergeable === false || pr.mergeable_state === 'dirty' ? true
      : (pr.mergeable === true ? false : null),
    // Équivalent des diff_refs GitLab : seul head_sha est requis (commentaire inline).
    diff_refs: {
      base_sha: (pr.base && pr.base.sha) || null,
      start_sha: (pr.base && pr.base.sha) || null,
      head_sha: (pr.head && pr.head.sha) || null,
    },
  };
}

/* ---------- Merge requests (pull requests) ---------- */

async function listOpenMRs(cfg, project, pattern) {
  const items = await fetchAllPages(cfg, `/repos/${encodeProject(project)}/pulls?state=open`);
  const p = (pattern || '').trim();
  /* LES 👍 ne sont PAS dans `/pulls` : GitHub les porte sur l'« issue » de la pull request
     (`reactions.+1`). Un seul appel de plus par dépôt, la liste des issues ouvertes (qui
     contient les pull requests), plutôt qu'un appel par pull request. Si cet appel échoue,
     les compteurs restent à zéro : une réaction n'empêche pas de découvrir une merge request. */
  const pouces = new Map();
  try {
    const issues = await fetchAllPages(cfg, `/repos/${encodeProject(project)}/issues?state=open`);
    for (const it of issues) {
      if (it && it.pull_request && it.reactions) pouces.set(it.number, Number(it.reactions['+1']) || 0);
    }
  } catch { /* best-effort */ }
  return items
    .filter((pr) => !p || ((pr.head && pr.head.ref) || '').includes(p))
    .map((pr) => {
      const m = toMr(pr);
      return {
        iid: m.iid, title: m.title, source_branch: m.source_branch, target_branch: m.target_branch,
        web_url: m.web_url, sha: m.sha, created_at: m.created_at, author: m.author,
        // Même champ que GitLab : la dernière fois que la pull request a bougé (`notes/nouvelles.js`).
        updated_at: m.updated_at || null,
        /* ⚠ GitHub ne calcule `mergeable` QUE sur le détail d'une pull request, jamais dans la
           liste : `has_conflicts` vaut donc presque toujours `null` ici, et c'est exact — on
           ne sait pas. Le champ est quand même transmis pour ne pas dépendre de ce détail
           d'API, et parce que le badge sait déjà ne rien afficher sur un `null`.
           `draft`, lui, EST dans la liste, et les demandes de review aussi. */
        // Même chose côté GitHub : le corps de la pull request est dans la liste (`body`).
        description: String(pr.body || '').slice(0, 4000),
        has_conflicts: m.has_conflicts,
        draft: pr.draft === true || /^\s*(draft|wip)\s*:/i.test(String(pr.title || '')),
        reviewers: Array.isArray(pr.requested_reviewers)
          ? pr.requested_reviewers.map((r) => (r && r.login) || '').filter(Boolean) : [],
        assignees: Array.isArray(pr.assignees)
          ? pr.assignees.map((r) => (r && r.login) || '').filter(Boolean) : [],
        upvotes: pouces.get(pr.number) || 0,
        // Mêmes champs que GitLab (vérification automatique) : identifiant, et fork ou non —
        // une branche de tête sans dépôt est celle d'un fork supprimé.
        author_username: (pr.user && pr.user.login) || '',
        is_fork: !(pr.head && pr.head.repo) || !(pr.base && pr.base.repo)
          || pr.head.repo.full_name !== pr.base.repo.full_name,
      };
    });
}

async function getMergeRequest(cfg, project, iid) {
  return toMr(await githubFetch(cfg, `/repos/${encodeProject(project)}/pulls/${iid}`));
}

/* LE RETARD DE LA BRANCHE SUR SA CIBLE — même forme que GitLab (`behind_by` entier, `null` si la
   forge ne sait pas). GitHub ne le met sur la pull request que sous une protection de branche
   (`mergeable_state: 'behind'`, un booléen) : la comparaison `cible...source` le compte toujours.
   Une branche venue d'un FORK vit dans un autre dépôt : la comparaison demanderait `owner:branche`,
   qu'on n'a pas — on rend `null` plutôt qu'un compte faux. */
async function divergence(cfg, project, mr) {
  if (mr.is_fork === true || !mr.source_branch || !mr.target_branch) return { behind_by: null, has_conflicts: null };
  const c = await githubFetch(cfg, `/repos/${encodeProject(project)}/compare/${encodeURIComponent(mr.target_branch)}...${encodeURIComponent(mr.source_branch)}`);
  const n = c && c.behind_by;
  return { behind_by: Number.isInteger(n) && n >= 0 ? n : null, has_conflicts: null };
}

/* TOUTES LES PULL REQUESTS — ou celles touchées depuis une date (`updatedAfter`). L'API n'a pas
   de `since` sur les pull requests : la liste est triée par `updated_at` décroissant, et la
   pagination S'ARRÊTE à la première page dont le dernier élément est plus ancien que la borne. */
async function listAllMRs(cfg, project, { updatedAfter = null } = {}) {
  const enc = encodeProject(project);
  const out = [];
  let url = `/repos/${enc}/pulls?state=all&sort=updated&direction=desc&per_page=100`;
  for (let i = 0; i < 50 && url; i += 1) {
    const { data, headers } = await githubFetchRaw(cfg, url);
    if (!Array.isArray(data) || !data.length) break;
    out.push(...data);
    const dernier = data[data.length - 1];
    if (updatedAfter && dernier && dernier.updated_at && dernier.updated_at < updatedAfter) break;
    url = nextLink(headers);
  }
  return out
    .filter((pr) => !updatedAfter || !pr.updated_at || pr.updated_at >= updatedAfter)
    .map((pr) => ({
      iid: pr.number, state: mrState(pr),
      source_branch: pr.head && pr.head.ref, target_branch: pr.base && pr.base.ref,
      merged_at: pr.merged_at, web_url: pr.html_url, title: pr.title,
      author: (pr.user && (pr.user.login || pr.user.name)) || '',
      created_at: pr.created_at || null,
      updated_at: pr.updated_at || null,
      // Une PR fermée SANS merge : `closed_at` posé, `merged_at` vide.
      closed_at: pr.merged_at ? null : (pr.closed_at || null),
      sha: (pr.head && pr.head.sha) || null,
    }));
}

/* La ref que GitHub conserve pour chaque pull request, même après le merge et la suppression
   de la branche. Pure. */
function mrHeadRef(iid) { return `refs/pull/${iid}/head`; }

/* QUELLES PULL REQUESTS ONT INTRODUIT CE COMMIT. GitHub associe aussi les commits RÉÉCRITS par
   un rebase-merge : c'est ce qui fait de cet appel le dernier recours du rattrapage. */
async function mergeRequestsOfCommit(cfg, project, sha) {
  const enc = encodeProject(project);
  const items = await githubFetch(cfg, `/repos/${enc}/commits/${encodeURIComponent(sha)}/pulls`);
  return (Array.isArray(items) ? items : [])
    .filter((pr) => pr && (pr.merged_at || pr.merged))
    .map((pr) => ({ iid: pr.number, merged_at: pr.merged_at || null, target_branch: (pr.base && pr.base.ref) || null }));
}

/* Création d'une PR. ⚠ Contrairement à GitLab, l'API GitHub n'accepte NI le squash NI
   la suppression de la branche à la création : ce sont des décisions de merge. Les deux
   options éventuellement choisies ici sont donc mémorisées côté application (table `mr`)
   et appliquées au moment du merge. */
async function createMergeRequest(cfg, project, { source_branch, target_branch, title, draft }) {
  const pr = await githubFetch(cfg, `/repos/${encodeProject(project)}/pulls`, {
    method: 'POST',
    body: JSON.stringify({ head: source_branch, base: target_branch, title, ...(draft ? { draft: true } : {}) }),
  });
  return toMr(pr);
}

// La branche CIBLE d'une PR change : c'est sa `base`.
async function retargetMergeRequest(cfg, project, iid, target) {
  const pr = await githubFetch(cfg, `/repos/${encodeProject(project)}/pulls/${iid}`, { method: 'PATCH', body: JSON.stringify({ base: target }) });
  return toMr(pr);
}

/* Merge. GitHub renvoie `{ merged, message }` et NON la PR : on relit la PR pour
   rendre l'état normalisé que l'appelant teste (`state === 'merged'`).

   Les deux options du merge n'ont PAS la même forme que chez GitLab :
   - « squash » est une MÉTHODE de merge (`merge_method`), pas un drapeau ;
   - la suppression de la branche source n'existe pas dans l'API de merge : c'est un
     appel séparé, fait APRÈS coup et en best-effort (un merge réussi ne doit pas être
     signalé en échec parce que la branche n'a pas pu être supprimée). */
async function mergeMergeRequest(cfg, project, iid, opts = {}) {
  const enc = encodeProject(project);
  const body = opts.squash ? { merge_method: 'squash' } : {};
  await githubFetch(cfg, `/repos/${enc}/pulls/${iid}/merge`, { method: 'PUT', body: JSON.stringify(body) });
  const mr = await getMergeRequest(cfg, project, iid);
  if (opts.removeSourceBranch && mr && mr.state === 'merged' && mr.source_branch) {
    try { await deleteBranch(cfg, project, mr.source_branch); }
    catch { /* branche protégée ou déjà supprimée : le merge, lui, a bien eu lieu */ }
  }
  return mr;
}

// Fichiers modifiés par une PR (badge « risque » + règles par chemin).
/* Même contrat que côté GitLab : les chemins ET la taille du changement en un appel. GitHub,
   lui, compte les lignes pour nous (`additions` / `deletions` par fichier). */
async function listMrChanges(cfg, project, iid, { manifeste = null } = {}) {
  const files = await fetchAllPages(cfg, `/repos/${encodeProject(project)}/pulls/${iid}/files`);
  const out = []; const manifests = []; const gitlinks = [];
  let additions = 0; let deletions = 0;
  for (const f of files) {
    if (f.filename) out.push(f.filename);
    if (f.previous_filename) out.push(f.previous_filename);   // renommage : les deux chemins comptent
    // Un sous-module : GitHub ne donne pas le mode, mais son patch est un « Subproject commit ».
    if (f.filename && /^[-+]Subproject commit /m.test(f.patch || '')) gitlinks.push(f.filename);
    additions += Number(f.additions) || 0;
    deletions += Number(f.deletions) || 0;
    // Le `patch` d'un manifeste est gardé (dépendances) ; GitHub l'omet sur un fichier trop gros ou binaire.
    if (manifeste && f.filename && manifeste(f.filename)) manifests.push({ path: f.filename, diff: f.patch || '' });
  }
  return { paths: [...new Set(out)], gitlinks: [...new Set(gitlinks)], files: files.length, additions, deletions, manifests };
}

async function listMrChangedPaths(cfg, project, iid) {
  return (await listMrChanges(cfg, project, iid)).paths;
}

/* LES COMMITS D'UNE PULL REQUEST, du plus ancien au plus récent (l'ordre de GitHub). L'API en rend
   250 AU PLUS : au-delà, la liste est tronquée et on le dit — une inclusion ne se calcule jamais sur
   une liste partielle. Trois pages de 100 suffisent à atteindre la coupe. */
const GITHUB_MAX_PR_COMMITS = 250;
async function listMrCommits(cfg, project, iid) {
  const items = await fetchAllPages(cfg, `/repos/${encodeProject(project)}/pulls/${iid}/commits`, { max: 3 });
  const shas = items.map((c) => c.sha).filter(Boolean);
  return { shas, truncated: shas.length >= GITHUB_MAX_PR_COMMITS };
}

/* ---------- Commentaires ----------
   GitLab a UN concept (discussion = fil de notes, inline si `position`).
   GitHub en a DEUX : les issue comments (généraux) et les review comments (inline,
   chaînés par `in_reply_to_id`). On reconstruit la forme GitLab :
   - un issue comment devient un fil d'une seule note, sans position, d'id `issue-<id>` ;
   - les review comments sont groupés par racine, l'id du fil est celui de la racine.
   Le préfixe `issue-` permet à replyToDiscussion de savoir sur quelle API répondre. */

function toNote(c, position) {
  const login = (c.user && c.user.login) || '';
  return {
    id: c.id,
    body: c.body,
    system: false,                       // pas d'équivalent des notes système GitLab
    created_at: c.created_at,
    resolved: false,                     // posé ensuite par `reviewThreads` (GraphQL), quand il répond
    // `username` autant que `name` : c'est sur lui que se compare l'auteur d'un
    // commentaire au compte du jeton, comme côté GitLab.
    author: { name: login, username: login },
    position: position || null,
  };
}

// Position GitHub → position GitLab (le front lit new_path/old_path/new_line/old_line).
function toPosition(c) {
  if (!c.path) return null;
  const onLeft = c.side === 'LEFT';
  const line = c.line != null ? c.line : c.original_line;
  return {
    new_path: onLeft ? null : c.path,
    old_path: onLeft ? c.path : null,
    new_line: onLeft ? null : (line != null ? line : null),
    old_line: onLeft ? (line != null ? line : null) : null,
  };
}

/* ---------- GraphQL, pour ce que REST ne sait pas : l'état « résolu » d'un fil ----------
   Résoudre une conversation n'existe qu'en GraphQL (`resolveReviewThread`), et REST ne dit pas
   non plus si un fil l'est. On interroge les fils de la PR une fois, et on retrouve chaque fil
   par le `databaseId` de son premier commentaire — c'est l'id de racine que le reste du code
   manipule. Best-effort : sans GraphQL (jeton fine-grained sans droit, GHE ancien), les fils
   s'affichent sans état, comme avant. */
async function graphql(cfg, query, variables) {
  const base = apiBase(cfg).replace(/\/api\/v3$/, '/api');
  const url = /api\.github\.com$/.test(apiBase(cfg)) ? 'https://api.github.com/graphql' : `${base}/graphql`;
  const d = await githubFetch(cfg, url, { method: 'POST', body: JSON.stringify({ query, variables }) });
  if (d && d.errors && d.errors.length) throw new Error(d.errors.map((e) => e.message).join(' ; '));
  return d && d.data;
}
async function reviewThreads(cfg, project, iid) {
  const [owner, name] = encodeProject(project).split('/');
  const d = await graphql(cfg, `query($owner:String!,$name:String!,$n:Int!){ repository(owner:$owner,name:$name){ pullRequest(number:$n){
      reviewThreads(first:100){ nodes { id isResolved comments(first:1){ nodes { databaseId } } } } } } }`,
  { owner, name, n: Number(iid) });
  const nodes = (((d || {}).repository || {}).pullRequest || {}).reviewThreads;
  const out = new Map();   // rootId (databaseId) -> { threadId, resolved }
  for (const th of (nodes && nodes.nodes) || []) {
    const c = th.comments && th.comments.nodes && th.comments.nodes[0];
    if (c && c.databaseId != null) out.set(String(c.databaseId), { threadId: th.id, resolved: !!th.isResolved });
  }
  return out;
}
async function resolveDiscussion(cfg, project, iid, discussionId, resolved) {
  const id = String(discussionId || '');
  if (id.startsWith('issue-')) throw new Error(t('err.github-resolve-general'));
  const fils = await reviewThreads(cfg, project, iid);
  const fil = fils.get(id);
  if (!fil) throw new Error(t('err.github-thread-introuvable'));
  const mutation = resolved ? 'resolveReviewThread' : 'unresolveReviewThread';
  await graphql(cfg, `mutation($id:ID!){ ${mutation}(input:{threadId:$id}){ thread { isResolved } } }`, { id: fil.threadId });
  return { ok: true, resolved: !!resolved };
}

/* Un brouillon devient prêt : REST ne sait pas le faire, c'est la mutation GraphQL
   `markPullRequestReadyForReview`, sur l'identifiant de nœud de la PR. Déjà prête, rien ne part. */
async function markMergeRequestReady(cfg, project, iid) {
  const pr = await githubFetch(cfg, `/repos/${encodeProject(project)}/pulls/${iid}`);
  if (!pr || !pr.draft) return toMr(pr);
  await graphql(cfg, 'mutation($id:ID!){ markPullRequestReadyForReview(input:{pullRequestId:$id}){ pullRequest { isDraft } } }', { id: pr.node_id });
  return toMr({ ...pr, draft: false });
}

/* Approuver : UNE review `APPROVE`, sans commentaire — jamais N commentaires inline. */
async function approveMergeRequest(cfg, project, iid) {
  const enc = encodeProject(project);
  await githubFetch(cfg, `/repos/${enc}/pulls/${iid}/reviews`, { method: 'POST', body: JSON.stringify({ event: 'APPROVE' }) });
  return { ok: true };
}
async function unapproveMergeRequest(cfg, project, iid) {
  const enc = encodeProject(project);
  const me = (await currentUser(cfg)).username;
  const reviews = await fetchAllPages(cfg, `/repos/${enc}/pulls/${iid}/reviews`);
  const mienne = reviews.filter((r) => r.user && r.user.login === me && r.state === 'APPROVED').pop();
  if (!mienne) return { ok: true, noop: true };
  await githubFetch(cfg, `/repos/${enc}/pulls/${iid}/reviews/${mienne.id}/dismissals`, {
    method: 'PUT', body: JSON.stringify({ message: 'Approval withdrawn from Mergerie' }),
  });
  return { ok: true };
}
/* Qui a approuvé : la DERNIÈRE review de chaque compte fait foi (une demande de changements
   après une approbation l'annule). */
async function approvalState(cfg, project, iid, me) {
  const enc = encodeProject(project);
  const reviews = await fetchAllPages(cfg, `/repos/${enc}/pulls/${iid}/reviews`);
  const derniere = new Map();
  for (const r of reviews) {
    if (!r.user || !r.user.login || r.state === 'COMMENTED' || r.state === 'PENDING') continue;
    derniere.set(r.user.login, r.state);
  }
  const approvedBy = [...derniere.entries()].filter(([, st]) => st === 'APPROVED').map(([login]) => login);
  return { approvedBy, byMe: !!(me && approvedBy.includes(me)), required: 0, left: 0 };
}
/* Le 👍 : une réaction `+1` sur l'« issue » de la pull request (c'est là que GitHub les porte,
   pas sur `/pulls`). Même forme que GitLab : `{ count, byMe, myId, by }`. */
function normaliserPouces(reactions, me) {
  const pouces = (Array.isArray(reactions) ? reactions : []).filter((r) => r && r.content === '+1');
  const mien = me ? pouces.find((r) => r.user && r.user.login === me) : null;
  return {
    count: pouces.length,
    byMe: !!mien,
    myId: mien ? String(mien.id) : null,
    by: pouces.map((r) => (r.user && r.user.login) || '').filter(Boolean),
  };
}
async function mrThumbs(cfg, project, iid, me) {
  const reactions = await fetchAllPages(cfg, `/repos/${encodeProject(project)}/issues/${iid}/reactions?content=%2B1`);
  return normaliserPouces(reactions, me);
}
async function addMrThumb(cfg, project, iid) {
  // 201 si créée, 200 si elle existait déjà : les deux veulent dire « mon pouce y est ».
  await githubFetch(cfg, `/repos/${encodeProject(project)}/issues/${iid}/reactions`, {
    method: 'POST', body: JSON.stringify({ content: '+1' }),
  });
  return { ok: true };
}
async function removeMrThumb(cfg, project, iid, id) {
  await githubFetch(cfg, `/repos/${encodeProject(project)}/issues/${iid}/reactions/${encodeURIComponent(id)}`, { method: 'DELETE' });
  return { ok: true };
}
/* L'état de la CI sur la tête de la PR : check-runs (Actions, apps) ET le statut combiné (les
   « statuses » historiques), agrégés en un seul mot. */
async function pipelineStatus(cfg, project, iid, sha) {
  const enc = encodeProject(project);
  let head = sha;
  if (!head) { const pr = await githubFetch(cfg, `/repos/${enc}/pulls/${iid}`); head = pr && pr.head && pr.head.sha; }
  if (!head) return { state: 'none', url: null, label: '', coverage: null };
  return pipelineDuSha(cfg, enc, head, `${webBase(cfg)}/${enc}/pull/${iid}/checks`);
}

/* LE PIPELINE D'UNE BRANCHE (Notes → Période, « pipeline rouge sur main ») : GitHub n'a de CI
   que par SHA — on résout la ref, puis le même verdict que pour une pull request. */
async function refPipeline(cfg, project, ref) {
  const enc = encodeProject(project);
  const c = await githubFetch(cfg, `/repos/${enc}/commits/${encodeURIComponent(ref)}`);
  const head = c && c.sha;
  if (!head) return { state: 'none', url: null, label: '', sha: null, at: null };
  const r = await pipelineDuSha(cfg, enc, head, `${webBase(cfg)}/${enc}/commits/${encodeURIComponent(ref)}`);
  return { ...r, sha: head, at: null };
}

/* Les check-runs en échec de la tête de la branche ; seul un job GitHub Actions a un journal (`jobLog`, même id). */
async function refPipelineEchecs(cfg, project, ref) {
  const enc = encodeProject(project);
  const c = await githubFetch(cfg, `/repos/${enc}/commits/${encodeURIComponent(ref)}`);
  if (!c || !c.sha) return [];
  const runs = await githubFetch(cfg, `/repos/${enc}/commits/${c.sha}/check-runs?per_page=100`);
  return ((runs && runs.check_runs) || []).filter((r) => etatCheckRun(r) === 'failed')
    .map((r) => ({ id: String(r.id), name: r.name || '', stage: (r.app && r.app.name) || '', url: r.html_url || r.details_url || null, logs: !!(r.app && r.app.slug === 'github-actions') }));
}

/* GitHub n'expose pas les pushs hors webhooks (les `events` du dépôt sont partiels et expirent
   vite) : `null` dit à l'appelant de regrouper les commits directs par l'heuristique. */
async function pushEvents() { return null; }

/* Le verdict CI d'un SHA : check-runs + statut combiné, le pire l'emporte. */
async function pipelineDuSha(cfg, enc, head, urlRepli) {
  const [runs, combined] = await Promise.all([
    githubFetch(cfg, `/repos/${enc}/commits/${head}/check-runs?per_page=100`).catch(() => null),
    githubFetch(cfg, `/repos/${enc}/commits/${head}/status`).catch(() => null),
  ]);
  const items = ((runs && runs.check_runs) || []).map((r) => ({
    etat: r.status !== 'completed' ? 'running' : ({ success: 'success', neutral: 'success', skipped: 'canceled', cancelled: 'canceled', failure: 'failed', timed_out: 'failed', action_required: 'failed', stale: 'pending' }[r.conclusion] || 'pending'),
    url: r.html_url || r.details_url || null,
  }));
  for (const st of (combined && combined.statuses) || []) {
    items.push({ etat: st.state === 'success' ? 'success' : st.state === 'pending' ? 'running' : 'failed', url: st.target_url || null });
  }
  if (!items.length) return { state: 'none', url: null, label: '', coverage: null };
  const url = (items.find((i) => i.etat === 'failed') || items[0]).url || urlRepli;
  const state = items.some((i) => i.etat === 'failed') ? 'failed'
    : items.some((i) => i.etat === 'running') ? 'running'
      : items.every((i) => i.etat === 'success' || i.etat === 'canceled') ? (items.some((i) => i.etat === 'success') ? 'success' : 'canceled') : 'pending';
  // GitHub n'a pas de couverture native (Codecov & co. ne publient qu'un check) : jamais de chiffre ici.
  return { state, url, label: `${items.length}`, coverage: null };
}

/* LE DÉTAIL DE LA CI SUR LA TÊTE DE LA PR, même forme que GitLab : les check-runs (un job GitHub Actions est un
   check-run de même id, d'où son journal) et les statuts historiques (sans journal : leur lien seulement). Lu au
   clic sur le badge, jamais dans le rafraîchissement de la liste. */
function etatCheckRun(r) {
  if (r.status !== 'completed') return r.status === 'in_progress' ? 'running' : 'pending';
  return { success: 'success', neutral: 'success', skipped: 'skipped', cancelled: 'canceled', failure: 'failed', timed_out: 'failed', action_required: 'failed', stale: 'pending' }[r.conclusion] || 'pending';
}
async function pipelineDetail(cfg, project, iid, sha) {
  const enc = encodeProject(project);
  let head = sha;
  if (!head) { const pr = await githubFetch(cfg, `/repos/${enc}/pulls/${iid}`); head = pr && pr.head && pr.head.sha; }
  const repli = `${webBase(cfg)}/${enc}/pull/${iid}/checks`;
  if (!head) return { state: 'none', url: null, label: '', jobs: [] };
  const [runs, combined] = await Promise.all([
    githubFetch(cfg, `/repos/${enc}/commits/${head}/check-runs?per_page=100`).catch(() => null),
    githubFetch(cfg, `/repos/${enc}/commits/${head}/status`).catch(() => null),
  ]);
  const secondes = (a, b) => (a && b ? Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 1000)) : null);
  const jobs = ((runs && runs.check_runs) || []).map((r) => {
    const actions = !!(r.app && r.app.slug === 'github-actions');
    // Le run Actions d'un job se lit dans son adresse (`/actions/runs/<run>/job/<job>`) : pas d'appel de plus.
    const run = actions ? ((/\/actions\/runs\/(\d+)/.exec(String(r.html_url || r.details_url || '')) || [])[1] || null) : null;
    return {
      id: String(r.id), name: r.name || '', stage: (r.app && r.app.name) || '', state: etatCheckRun(r),
      duration: secondes(r.started_at, r.completed_at), url: r.html_url || r.details_url || null,
      allow_failure: false, failure_reason: null, logs: actions && r.status === 'completed',
      run, gestes: actions && r.status === 'completed' ? ['relancer'] : [],
    };
  });
  for (const st of (combined && combined.statuses) || []) {
    jobs.push({
      id: `status:${st.context || st.id}`, name: st.context || '', stage: 'status',
      state: st.state === 'success' ? 'success' : st.state === 'pending' ? 'running' : 'failed',
      duration: null, url: st.target_url || null, allow_failure: false, failure_reason: st.description || null, logs: false,
    });
  }
  if (!jobs.length) return { state: 'none', url: null, label: '', sha: head, jobs, gestes: ['nouveau'] };
  const st = jobs.map((j) => j.state);
  const state = st.includes('failed') ? 'failed' : st.includes('running') ? 'running' : st.includes('pending') ? 'pending'
    : st.includes('success') ? 'success' : 'canceled';
  const url = (jobs.find((j) => j.state === 'failed') || jobs[0]).url || repli;
  /* Les gestes portent sur les RUNS Actions (un statut ou un check d'une autre application ne se relance pas
     d'ici) : relancer les jobs en échec d'un run, annuler un run qui tourne, déclencher un workflow. */
  const gestes = ['nouveau'];
  if (runsDe(jobs, ['failed', 'canceled']).length) gestes.unshift('relancer-echecs');
  if (runsDe(jobs, ['running', 'pending']).length) gestes.unshift('annuler');
  return { state, url, label: `${jobs.length}`, sha: head, jobs, gestes };
}
const runsDe = (jobs, etats) => [...new Set(jobs.filter((j) => j.run && etats.includes(j.state)).map((j) => j.run))];

const exigerId = (v) => { if (!/^\d{1,20}$/.test(String(v))) throw new Error(t('err.ci-job-invalide')); return String(v); };
async function relancerJob(cfg, project, jobId) {
  return githubFetch(cfg, `/repos/${encodeProject(project)}/actions/jobs/${exigerId(jobId)}/rerun`, { method: 'POST', body: '{}' });
}
// GitHub n'annule pas un job seul, ni ne « lance » un job manuel : ces gestes n'y sont jamais proposés.
async function annulerJob() { throw new Error(t('err.ci-geste-github')); }
async function lancerJob() { throw new Error(t('err.ci-geste-github')); }
async function relancerEchecs(cfg, project, iid, sha) {
  const runs = runsDe((await pipelineDetail(cfg, project, iid, sha)).jobs, ['failed', 'canceled']);
  if (!runs.length) throw new Error(t('err.ci-rien-a-relancer'));
  for (const r of runs) await githubFetch(cfg, `/repos/${encodeProject(project)}/actions/runs/${exigerId(r)}/rerun-failed-jobs`, { method: 'POST', body: '{}' });
  return { ok: true, n: runs.length };
}
async function annulerPipeline(cfg, project, iid, sha) {
  const runs = runsDe((await pipelineDetail(cfg, project, iid, sha)).jobs, ['running', 'pending']);
  if (!runs.length) throw new Error(t('err.ci-rien-a-annuler'));
  for (const r of runs) await githubFetch(cfg, `/repos/${encodeProject(project)}/actions/runs/${exigerId(r)}/cancel`, { method: 'POST', body: '{}' });
  return { ok: true, n: runs.length };
}
/* Déclencher un workflow sur une branche (`workflow_dispatch`) : seul un workflow qui déclare ce déclencheur
   l'accepte — GitHub répond 422 sinon, et la route le dit. Les variables deviennent ses `inputs`. */
/** @param {any} cfg @param {string} project @param {string} ref @param {{ variables?: { key: string, value: string }[], workflow?: string }} [opts] */
async function lancerPipeline(cfg, project, ref, { variables = [], workflow = '' } = {}) {
  const w = String(workflow || '');
  if (!/^(?:\d{1,20}|[A-Za-z0-9_.-]{1,200}\.ya?ml)$/.test(w)) throw new Error(t('err.ci-workflow-requis'));
  const inputs = Object.fromEntries(variables.map((v) => [v.key, v.value]));
  await githubFetch(cfg, `/repos/${encodeProject(project)}/actions/workflows/${encodeURIComponent(w)}/dispatches`, {
    method: 'POST', body: JSON.stringify({ ref, inputs }),
  });
  return { ok: true, url: `${webBase(cfg)}/${encodeProject(project)}/actions` };
}
async function listerWorkflows(cfg, project) {
  const d = await githubFetch(cfg, `/repos/${encodeProject(project)}/actions/workflows?per_page=100`);
  return ((d && d.workflows) || []).filter((w) => w.state === 'active')
    .map((w) => ({ id: String(w.id), name: w.name || w.path, path: w.path || '' }));
}

/* LE JOURNAL D'UN JOB GITHUB ACTIONS : l'API répond 302 vers un stockage signé, à lire SANS le jeton (l'adresse
   porte sa propre signature, et le jeton n'a rien à faire chez un autre hôte). En texte brut. */
async function jobLog(cfg, project, jobId) {
  if (!/^\d+$/.test(String(jobId))) throw new Error(t('err.ci-job-invalide'));
  if (!cfg.github_token) throw new Error(t('err.token-github-non-configure'));
  const chemin = `/repos/${encodeProject(project)}/actions/jobs/${jobId}/logs`;
  const entetes = { Authorization: `Bearer ${cfg.github_token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'mergerie' };
  let res;
  try { res = await request(`${apiBase(cfg)}${chemin}`, { headers: entetes }); }
  catch (e) { throw new Error(t('err.github-connection', { code: (e && e.code) || t('err.network'), url: webBase(cfg), detail: (e && e.message) || String(e) })); }
  if (res.status >= 300 && res.status < 400 && res.headers.location) {
    try { res = await request(String(res.headers.location), { headers: { 'User-Agent': 'mergerie' } }); }
    catch (e) { throw new Error(t('err.github-connection', { code: (e && e.code) || t('err.network'), url: webBase(cfg), detail: (e && e.message) || String(e) })); }
  }
  if (res.status < 200 || res.status >= 300) {
    throw new Error(t('err.github-http', { status: res.status, statusText: res.statusText, path: chemin, body: String(res.body).slice(0, 300) }));
  }
  return String(res.body || '');
}

async function listMrDiscussions(cfg, project, iid) {
  const enc = encodeProject(project);
  const [review, general, fils] = await Promise.all([
    fetchAllPages(cfg, `/repos/${enc}/pulls/${iid}/comments`),
    fetchAllPages(cfg, `/repos/${enc}/issues/${iid}/comments`),
    reviewThreads(cfg, project, iid).catch(() => new Map()),
  ]);
  const threads = new Map();            // id de racine -> discussion
  const order = [];
  for (const c of review) {
    const rootId = c.in_reply_to_id || c.id;
    if (!threads.has(rootId)) { threads.set(rootId, { id: String(rootId), notes: [] }); order.push(rootId); }
    const note = toNote(c, toPosition(c));
    const fil = fils.get(String(rootId));
    if (fil) note.resolved = fil.resolved;
    threads.get(rootId).notes.push(note);
  }
  const out = order.map((id) => threads.get(id));
  for (const c of general) out.push({ id: `issue-${c.id}`, notes: [toNote(c, null)] });
  return out;
}

// Commentaire général de MR = issue comment.
async function postMrNote(cfg, project, iid, body) {
  return githubFetch(cfg, `/repos/${encodeProject(project)}/issues/${iid}/comments`, {
    method: 'POST', body: JSON.stringify({ body }),
  });
}

/* Commentaire inline. GitHub veut commit_id + path + line + side, là où GitLab veut
   une `position` complète : on dérive l'un de l'autre. Sans position → issue comment. */
async function postMrDiscussion(cfg, project, iid, body, position) {
  const enc = encodeProject(project);
  if (!position) return postMrNote(cfg, project, iid, body);
  const onLeft = position.new_line == null && position.old_line != null;
  const payload = {
    body,
    commit_id: position.head_sha,
    path: onLeft ? (position.old_path || position.new_path) : (position.new_path || position.old_path),
    side: onLeft ? 'LEFT' : 'RIGHT',
    line: Number(onLeft ? position.old_line : position.new_line),
  };
  const c = await githubFetch(cfg, `/repos/${enc}/pulls/${iid}/comments`, {
    method: 'POST', body: JSON.stringify(payload),
  });
  return { id: String(c.id), notes: [toNote(c, toPosition(c))] };
}

/* Modifie un commentaire déjà posté. GitHub range les commentaires de review (inline) et
   ceux d'issue (généraux) sous deux ressources distinctes, avec des identifiants de
   familles différentes : il faut savoir laquelle viser. GitLab, lui, n'a qu'une route —
   d'où ce paramètre présent dans le contrat commun mais ignoré là-bas. */
async function updateNote(cfg, project, iid, noteId, body, opts = {}) {
  const enc = encodeProject(project);
  const kind = opts.inline ? 'pulls' : 'issues';
  return githubFetch(cfg, `/repos/${enc}/${kind}/comments/${encodeURIComponent(noteId)}`, {
    method: 'PATCH', body: JSON.stringify({ body }),
  });
}

/* Compte associé au jeton — sert à savoir quels commentaires sont les miens, et quelles pull
   requests. Le nom affiché vient avec, pour la même raison que côté GitLab (même contrat). */
async function currentUser(cfg) {
  const u = await githubFetch(cfg, '/user');
  return { username: (u && u.login) || '', name: (u && u.name) || '' };
}

// Réponse à un fil : `discussionId` est l'id de la note RACINE (ou `issue-<id>`).
async function replyToDiscussion(cfg, project, iid, discussionId, body) {
  const enc = encodeProject(project);
  const id = String(discussionId || '');
  if (id.startsWith('issue-')) return postMrNote(cfg, project, iid, body);
  return githubFetch(cfg, `/repos/${enc}/pulls/${iid}/comments/${encodeURIComponent(id)}/replies`, {
    method: 'POST', body: JSON.stringify({ body }),
  });
}

/* ---------- Dépôts, branches, commits ---------- */

async function listAccessibleProjects(cfg) {
  const items = await fetchAllPages(cfg, '/user/repos?sort=pushed&affiliation=owner,collaborator,organization_member');
  return items.map((r) => ({
    id: r.id,
    project: r.full_name,
    name: r.full_name,
    url: r.clone_url,
    ssh_url: r.ssh_url,
  }));
}

async function defaultBranch(cfg, project) {
  const r = await githubFetch(cfg, `/repos/${encodeProject(project)}`);
  return (r && r.default_branch) || null;
}

async function listBranches(cfg, project) {
  const enc = encodeProject(project);
  const [items, def] = await Promise.all([
    fetchAllPages(cfg, `/repos/${enc}/branches`),
    defaultBranch(cfg, project).catch(() => null),
  ]);
  return { branches: items.map((b) => b.name), default: def };
}

// Branches AVEC leur SHA de tête (aperçu et restauration de l'onglet Git).
async function listBranchesFull(cfg, project) {
  const enc = encodeProject(project);
  const [items, def] = await Promise.all([
    fetchAllPages(cfg, `/repos/${enc}/branches`),
    defaultBranch(cfg, project).catch(() => null),
  ]);
  return items.map((b) => ({
    name: b.name,
    sha: b.commit && b.commit.sha,
    default: b.name === def,
    protected: !!b.protected,
    merged: false,                       // pas exposé par l'API branches
    committed_date: (b.commit && b.commit.commit && b.commit.commit.committer
      && b.commit.commit.committer.date) || null,
    author: (b.commit && b.commit.commit && b.commit.commit.author
      && b.commit.commit.author.name) || '',
  }));
}

/* Tags. `GET /tags` ne donne ni la date ni la nature (annoté ou non) — les obtenir
   coûterait un appel par tag. On renvoie donc le nom et le SHA du commit, ce dont
   dépendent l'aperçu, la suppression et la restauration ; la date reste vide. */
async function listTags(cfg, project) {
  const items = await fetchAllPages(cfg, `/repos/${encodeProject(project)}/tags`);
  return items.map((x) => ({
    name: x.name,
    sha: x.commit && x.commit.sha,
    target: null,
    message: '',
    annotated: false,
    committed_date: null,
    created_at: null,
    author: '',
  }));
}

// Refs protégées : GitHub porte le drapeau sur la branche elle-même.
async function listProtectedBranches(cfg, project) {
  try {
    const items = await fetchAllPages(cfg, `/repos/${encodeProject(project)}/branches?protected=true`);
    return items.map((b) => b.name);
  } catch { return []; }                 // droits insuffisants : on n'empêche pas l'aperçu
}

/* Tags protégés : l'API « tag protection » historique est retirée, remplacée par les
   rulesets. Best-effort — en cas d'échec on renvoie [] : GitHub refusera de toute
   façon la suppression côté serveur, et gitops journalise l'échec ligne par ligne. */
async function listProtectedTags(cfg, project) {
  try {
    const items = await fetchAllPages(cfg, `/repos/${encodeProject(project)}/rulesets`);
    const names = [];
    for (const rs of items) {
      const inc = (rs.conditions && rs.conditions.ref_name && rs.conditions.ref_name.include) || [];
      for (const ref of inc) {
        const m = /^refs\/tags\/(.+)$/.exec(String(ref));
        if (m) names.push(m[1]);
      }
    }
    return names;
  } catch { return []; }
}

// Dernier commit de la branche par défaut, rendu à la forme GitLab (dashboard).
// Normalise un commit GitHub vers la forme commune (celle de GitLab).
function versCommit(c) {
  if (!c) return null;
  const commit = c.commit || {};
  return {
    id: c.sha,
    short_id: String(c.sha || '').slice(0, 8),
    title: String(commit.message || '').split('\n')[0],
    author_name: (commit.author && commit.author.name) || (c.author && c.author.login) || '',
    committed_date: (commit.committer && commit.committer.date) || (commit.author && commit.author.date) || null,
    web_url: c.html_url || '',
  };
}

/* Dernier commit, TOUTES BRANCHES confondues.
 *
 * `/commits` ne connaît que la branche par défaut, et GitHub n'a pas d'équivalent du
 * `all=true` de GitLab. Les ÉVÉNEMENTS du dépôt, eux, portent les pushes de toutes les
 * branches : on y prend le plus récent, puis on relit le commit désigné pour disposer des
 * mêmes champs qu'ailleurs (lien web, date de commit).
 *
 * Deux limites assumées, d'où le repli : les événements expirent au bout de 90 jours, et
 * l'API peut être absente selon l'instance. Dans ces cas on retombe sur la branche par
 * défaut — une information partielle vaut mieux qu'une ligne absente du tableau. */
async function latestCommit(cfg, project) {
  const enc = encodeProject(project);
  try {
    const evts = await githubFetch(cfg, `/repos/${enc}/events?per_page=30`);
    const push = (Array.isArray(evts) ? evts : []).find((e) => e && e.type === 'PushEvent');
    const p = (push && push.payload) || {};
    const dernier = (p.commits || [])[(p.commits || []).length - 1];
    const sha = p.head || (dernier && dernier.sha);
    if (sha) {
      const c2 = versCommit(await githubFetch(cfg, `/repos/${enc}/commits/${encodeURIComponent(sha)}`));
      if (c2) return c2;
    }
  } catch { /* événements indisponibles : on retombe sur la branche par défaut */ }

  const items = await githubFetch(cfg, `/repos/${enc}/commits?per_page=1`);
  return versCommit(Array.isArray(items) && items.length ? items[0] : null);
}

/* Commits d'une PÉRIODE — pendant GitHub de `gitlab.commitsBetween`, même forme en sortie.

   Différence assumée : GitHub ne sait pas lister « toutes branches » en un appel. Il
   faudrait énumérer les branches puis paginer chacune — des dizaines d'appels par dépôt,
   pour un compte qui compterait plusieurs fois les commits partagés. On s'en tient donc à
   la branche par défaut, et l'écran le dit plutôt que de laisser croire à un compte complet. */
/* Pendant GitHub de `gitlab.commitsSince` : les commits arrivés depuis la review, même forme
   en sortie. `compare` répond en un appel — et c'est le seul moment où on le demande. */
async function commitsSince(cfg, project, fromSha, toSha) {
  const enc = encodeProject(project);
  const d = await githubFetch(cfg, `/repos/${enc}/compare/${encodeURIComponent(fromSha)}...${encodeURIComponent(toSha)}`);
  return ((d && d.commits) || []).map((c) => {
    const cm = (c && c.commit) || {};
    return {
      sha: String(c.sha || '').slice(0, 8),
      title: String(cm.message || '').split('\n')[0],
      author: (cm.author && cm.author.name) || (c.author && c.author.login) || '',
      date: (cm.author && cm.author.date) || null,
    };
  });
}

async function commitsBetween(cfg, project, sinceIso, untilIso, maxPages = 12) {
  const enc = encodeProject(project);
  const out = [];
  let partiel = false;
  for (let page = 1; ; page += 1) {
    if (page > maxPages) { partiel = true; break; }
    const q = `since=${encodeURIComponent(sinceIso)}&until=${encodeURIComponent(untilIso)}&per_page=100&page=${page}`;
    const items = await githubFetch(cfg, `/repos/${enc}/commits?${q}`);
    if (!Array.isArray(items) || !items.length) break;
    for (const c of items) {
      const cm = (c && c.commit) || {};
      const auteur = (cm.author && (cm.author.email || cm.author.name)) || (c.author && c.author.login) || '';
      out.push({ date: (cm.author && cm.author.date) || (cm.committer && cm.committer.date) || null, author: auteur });
    }
    if (items.length < 100) break;
  }
  return { commits: out, partiel };
}

/* Une ref précise (branche ou tag), à la forme GitLab, ou null si absente (404).
   Pour un tag on résout la ref puis le commit pointé, afin d'exposer la même
   structure `{ commit: { id, short_id, committed_date, author_name } }`. */
async function getRef(cfg, project, kind, name) {
  const enc = encodeProject(project);
  try {
    if (kind === 'tag') {
      const ref = await githubFetch(cfg, `/repos/${enc}/git/ref/tags/${name.split('/').map(encodeURIComponent).join('/')}`);
      let sha = ref && ref.object && ref.object.sha;
      if (ref && ref.object && ref.object.type === 'tag') {
        const tagObj = await githubFetch(cfg, `/repos/${enc}/git/tags/${sha}`);   // tag annoté → commit pointé
        sha = (tagObj && tagObj.object && tagObj.object.sha) || sha;
      }
      if (!sha) return null;
      const c = await githubFetch(cfg, `/repos/${enc}/commits/${sha}`);
      return {
        name,
        commit: {
          id: c.sha,
          short_id: String(c.sha || '').slice(0, 8),
          committed_date: (c.commit && c.commit.committer && c.commit.committer.date) || null,
          author_name: (c.commit && c.commit.author && c.commit.author.name) || '',
        },
      };
    }
    const b = await githubFetch(cfg, `/repos/${enc}/branches/${name.split('/').map(encodeURIComponent).join('/')}`);
    return {
      name: b.name,
      commit: {
        id: b.commit && b.commit.sha,
        short_id: String((b.commit && b.commit.sha) || '').slice(0, 8),
        committed_date: (b.commit && b.commit.commit && b.commit.commit.committer
          && b.commit.commit.committer.date) || null,
        author_name: (b.commit && b.commit.commit && b.commit.commit.author
          && b.commit.commit.author.name) || '',
      },
    };
  } catch (e) {
    if (/\b404\b/.test(String(e && e.message))) return null;    // ref absente de ce dépôt
    throw e;
  }
}

/* ---------- Écritures sur les refs (onglet Git) ---------- */

// GitHub exige un SHA pour créer une ref, là où GitLab accepte un nom de branche.
async function resolveSha(cfg, project, ref) {
  const enc = encodeProject(project);
  const c = await githubFetch(cfg, `/repos/${enc}/commits/${encodeURIComponent(ref)}`);
  return c && c.sha;
}

async function createBranch(cfg, project, branch, ref) {
  const enc = encodeProject(project);
  const sha = /^[0-9a-f]{40}$/i.test(String(ref)) ? String(ref) : await resolveSha(cfg, project, ref);
  return githubFetch(cfg, `/repos/${enc}/git/refs`, {
    method: 'POST', body: JSON.stringify({ ref: `refs/heads/${branch}`, sha }),
  });
}

async function deleteBranch(cfg, project, branch) {
  const enc = encodeProject(project);
  return githubFetch(cfg, `/repos/${enc}/git/refs/heads/${branch.split('/').map(encodeURIComponent).join('/')}`, { method: 'DELETE' });
}

/* Tag. Avec message → objet de tag annoté puis la ref qui le pointe (deux appels,
   comme git le fait) ; sans message → ref directe sur le commit (tag léger). */
async function createTag(cfg, project, tag, ref, message) {
  const enc = encodeProject(project);
  const sha = /^[0-9a-f]{40}$/i.test(String(ref)) ? String(ref) : await resolveSha(cfg, project, ref);
  let target = sha;
  if (message && message.trim()) {
    const obj = await githubFetch(cfg, `/repos/${enc}/git/tags`, {
      method: 'POST',
      body: JSON.stringify({
        tag, message: message.trim(), object: sha, type: 'commit',
        tagger: { name: 'mergerie', email: 'noreply@mergerie.dev', date: new Date().toISOString() },
      }),
    });
    target = (obj && obj.sha) || sha;
  }
  return githubFetch(cfg, `/repos/${enc}/git/refs`, {
    method: 'POST', body: JSON.stringify({ ref: `refs/tags/${tag}`, sha: target }),
  });
}

async function deleteTag(cfg, project, tag) {
  const enc = encodeProject(project);
  return githubFetch(cfg, `/repos/${enc}/git/refs/tags/${tag.split('/').map(encodeURIComponent).join('/')}`, { method: 'DELETE' });
}

// Validation de la connexion (bouton « Tester ») : renvoie le compte associé au token.
async function testConnection(cfg) {
  const u = await githubFetch(cfg, '/user');
  return { login: (u && u.login) || '' };
}

// URL web d'une ref (liens de l'onglet Git) — pendant de refUrl côté GitLab.
function refWebUrl(cfg, project, kind, name) {
  const seg = kind === 'tag' ? 'releases/tag' : 'tree';
  return `${webBase(cfg)}/${normalizeProject(project)}/${seg}/${encodeURIComponent(name)}`;
}

/* L'IDENTITÉ DU JETON DE L'AGENT COPILOT (politique `agents.copilot.identite: jeton`, P2) : à quel compte il
   appartient, et si ce compte est membre ACTIF de l'organisation. `hote` : github.com ou un GitHub Enterprise
   Server. Un 403/404 sur l'appartenance dit « non membre, ou jeton sans `read:org` » — jamais un accord. */
async function appartenanceOrganisation({ hote, token, organisation }) {
  const cfg = { github_url: hote || '', github_token: token };
  /* Un jeton REFUSÉ (401, ou mis en pause après un 401 — P8) n'est pas une panne : ce n'est pas le jeton d'un membre.
     Le message d'erreur porte le statut (le code est perdu dans l'enveloppe de `githubFetchRaw`). */
  const refuse = (e) => /\b401\b|JETON_REJETE/.test(String((e && e.message) || e));
  let moi;
  try { moi = await githubFetch(cfg, '/user'); } catch (e) {
    if (refuse(e)) return { login: null, membre: false, raison: 'jeton-refuse' };
    throw e;
  }
  const login = moi && moi.login;
  let etat = null;
  try {
    const m = await githubFetch(cfg, `/user/memberships/orgs/${encodeURIComponent(organisation)}`);
    etat = m && m.state;
  } catch (e) {
    if (/\b(403|404)\b/.test(String(e && e.message))) return { login, membre: false, raison: 'non-membre-ou-read-org' };
    /* Un jeton que GitHub vient de refuser sur `/user` est mis en pause (P8) : le second appel lève `JETON_REJETE`.
       C'est la même réponse — ce jeton n'est pas celui d'un membre —, pas une panne. */
    if (refuse(e)) return { login, membre: false, raison: 'jeton-refuse' };
    throw e;
  }
  return { login, membre: etat === 'active', raison: etat === 'active' ? null : `etat-${etat || 'inconnu'}` };
}

/* CE QUE LE JETON PEUT, ET JUSQU'À QUAND (P8, action 3) : un `GET /user`, dont on lit les en-têtes — `X-OAuth-Scopes`
   (jetons classiques ; absent pour un jeton fin) et `github-authentication-token-expiration` (absent : sans date). */
/* La sonde de joignabilité (`core/joignable.js`) : un appel court, sans jeton ni réessai. */
async function sonde(cfg) { await request(`${apiBase(cfg)}/zen`, { method: 'GET', headers: { 'User-Agent': 'mergerie' }, timeoutMs: 4000 }); }

async function infoJeton(cfg) {
  if (!cfg.github_token) return null;
  const res = await request(`${apiBase(cfg)}/user`, { headers: {
    Authorization: `Bearer ${cfg.github_token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'mergerie',
  } });
  if (res.status === 401) return { valide: false };
  if (res.status < 200 || res.status >= 300) return { valide: true, inconnu: true };
  const h = res.headers || {};
  const brut = h['x-oauth-scopes'];
  const exp = h['github-authentication-token-expiration'];
  let expire = null;
  if (exp) { const d = new Date(String(exp).replace(' UTC', 'Z').replace(' ', 'T')); expire = Number.isNaN(d.getTime()) ? null : d.toISOString(); }
  return {
    valide: true,
    fin: brut === undefined,   // jeton fin (fine-grained) : ses droits ne se lisent pas dans un en-tête
    scopes: brut === undefined ? null : String(brut).split(',').map((s) => s.trim()).filter(Boolean),
    expire_le: expire,
  };
}

module.exports = {
  infoJeton,
  appartenanceOrganisation,
  // mêmes noms que gitlab.js (contrat commun consommé via src/forge.js)
  listOpenMRs, postMrNote, encodeProject, normalizeProject, listAccessibleProjects, listBranches,
  updateNote, currentUser,
  latestCommit, commitsBetween, commitsSince, getRef, createMergeRequest, markMergeRequestReady, retargetMergeRequest, mergeMergeRequest, getMergeRequest, divergence, postMrDiscussion,
  listMrDiscussions, replyToDiscussion, listBranchesFull, listTags, listProtectedBranches,
  approveMergeRequest, unapproveMergeRequest, approvalState, resolveDiscussion, pipelineStatus, pipelineDetail, jobLog,
  relancerJob, annulerJob, lancerJob, relancerEchecs, annulerPipeline, lancerPipeline, listerWorkflows,
  mrThumbs, addMrThumb, removeMrThumb, normaliserPouces,
  listProtectedTags, listMrChangedPaths, listMrChanges, listMrCommits, createBranch, deleteBranch, createTag, deleteTag, listAllMRs, mrHeadRef, mergeRequestsOfCommit, refPipeline, refPipelineEchecs, pushEvents,
  // propres à GitHub
  isConfigured, testConnection, apiBase, webBase, refWebUrl, sonde,
};
