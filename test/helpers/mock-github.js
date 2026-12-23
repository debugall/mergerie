'use strict';
/* Faux serveur GitHub pour les tests de bout en bout.

   Même principe que mock-gitlab.js : on remplace l'API distante par un serveur local
   piloté par les tests, ce qui exerce le VRAI client (src/github.js) — sa pagination
   par header Link, ses en-têtes obligatoires, sa normalisation PR → MR. Un mock de
   module ne prouverait rien du code réellement exécuté en production. */

const http = require('http');

function freshState() {
  return {
    token: 'gh-test-token',
    userHeaders: {},         // en-têtes de GET /user : x-oauth-scopes, github-authentication-token-expiration
    repos: [],               // [{ id, full_name, clone_url, ssh_url, default_branch }]
    pulls: {},               // project -> [pr]
    prCommits: {},           // `${project}#${number}` -> [{ sha }] rendus par /pulls/:n/commits (le plus ancien d'abord)
    branches: {},            // project -> [{ name, protected, commit:{ sha, commit:{...} } }]
    tags: {},                // project -> [{ name, commit:{ sha } }]
    commits: {},             // project -> [commit] (le plus récent d'abord)
    events: {},              // project -> [event] : les pushes de TOUTES les branches
    files: {},               // `${project}#${n}` -> [{ filename, previous_filename }]
    compare: {},             // `${project}` -> { behind_by, ahead_by } rendus par /compare/base...head
    reviewComments: {},      // `${project}#${n}` -> [comment]
    reviews: {},             // `${project}#${n}` -> [{ id, user:{login}, state }]
    resolvedThreads: {},     // `${project}#${n}` -> Set(rootId) — l'état « résolu », GraphQL seulement
    checkRuns: {},           // sha -> [{ status, conclusion, html_url }]
    statuses: {},            // sha -> [{ state, target_url }]
    jobLogs: {},             // id de job Actions -> texte brut ; servi par une redirection vers un stockage signé
    workflows: {},           // project -> [{ id, name, path, state, dispatch }] ; `dispatch` faux → 422 au déclenchement
    dispatches: [],          // { project, workflow, ref, inputs } déclenchés
    blobAuth: [],            // l'en-tête Authorization reçu par ce stockage (il ne doit jamais y arriver)
    issueComments: {},       // `${project}#${n}` -> [comment]
    reactions: {},           // `${project}#${n}` -> { '+1': n } rendus par /issues (liste)
    issueReactions: {},      // `${project}#${n}` -> [{ id, content, user:{ login } }] (/issues/:n/reactions)
    rulesets: {},            // project -> [ruleset]
    calls: [],               // journal { method, path, body }
    fail: {},                // fragment de chemin -> { status, body }
    mergeRefuses: false,     // vrai = l'API accepte mais la PR reste ouverte
    // Vérifications d'en-têtes : le client DOIT les envoyer (403 sinon, en vrai).
    sawUserAgent: true,
    nextNumber: 100,
    nextId: 5000,
    // Taille de page : 1 force la pagination par header Link (2 pages au moins).
    perPage: 1,
  };
}

const state = freshState();
function reset() { Object.assign(state, freshState()); }

function json(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(payload === null ? '' : JSON.stringify(payload));
}

/* Pagination GitHub : on renvoie une tranche + un header `Link` vers la suivante.
   C'est exactement ce que le client doit savoir suivre (pas de compteur de pages). */
function paged(res, req, query, arr) {
  const per = Math.min(Number(query.get('per_page') || 30), state.perPage || 100);
  const page = Number(query.get('page') || 1);
  const start = (page - 1) * per;
  const slice = arr.slice(start, start + per);
  const headers = { 'Content-Type': 'application/json' };
  if (start + per < arr.length) {
    const u = new URL(req.url, state.base);
    u.searchParams.set('page', String(page + 1));
    u.searchParams.set('per_page', String(per));
    headers.Link = `<${state.base}${u.pathname}${u.search}>; rel="next"`;
  }
  res.writeHead(200, headers);
  res.end(JSON.stringify(slice));
}

const prState = (pr) => (pr.merged ? 'closed' : pr.state);

function handle(req, res, pathname, query, body) {
  /* Le stockage signé où GitHub redirige le journal d'un job : un autre « hôte », qui ne doit pas voir
     le jeton : servi avant le contrôle d'authentification, et l'en-tête reçu est noté. */
  const blob = /^\/blob\/job-(\d+)\.txt$/.exec(pathname);
  if (blob) {
    state.blobAuth.push(req.headers.authorization || null);
    if (query.get('sig') !== 'ok' || !(blob[1] in state.jobLogs)) return json(res, 403, { message: 'signature' });
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end(state.jobLogs[blob[1]]);
  }
  // Authentification (Bearer) et User-Agent : sans lui, GitHub répond 403 en vrai.
  const auth = req.headers.authorization || '';
  if (auth !== `Bearer ${state.token}`) return json(res, 401, { message: 'Bad credentials' });
  if (!req.headers['user-agent']) {
    state.sawUserAgent = false;
    return json(res, 403, { message: 'Request forbidden by administrative rules. Please make sure your request has a User-Agent header.' });
  }
  for (const [frag, err] of Object.entries(state.fail)) {
    if (pathname.includes(frag)) return json(res, err.status || 500, err.body || { message: 'boom' });
  }

  if (pathname === '/user') {
    res.writeHead(200, { 'Content-Type': 'application/json', ...state.userHeaders });
    return res.end(JSON.stringify({ login: 'testeur', id: 1 }));
  }
  /* GraphQL, réduit à ce que le client demande : les fils de review d'une PR (id, résolu,
     premier commentaire) et les deux mutations de résolution. L'id de fil est `T<rootId>`. */
  if (pathname === '/graphql' && req.method === 'POST') {
    const q = String(body.query || '');
    const v = body.variables || {};
    if (/reviewThreads/.test(q)) {
      const key = `${v.owner}/${v.name}#${v.n}`;
      const roots = (state.reviewComments[key] || []).filter((c) => !c.in_reply_to_id);
      const done = state.resolvedThreads[key] || new Set();
      return json(res, 200, { data: { repository: { pullRequest: { reviewThreads: { nodes: roots.map((c) => ({ id: `T${c.id}`, isResolved: done.has(c.id), comments: { nodes: [{ databaseId: c.id }] } })) } } } } });
    }
    const mm2 = /(resolveReviewThread|unresolveReviewThread)/.exec(q);
    if (mm2) {
      const rootId = Number(String(v.id || '').replace(/^T/, ''));
      for (const [key, list] of Object.entries(state.reviewComments)) {
        if (!list.some((c) => c.id === rootId)) continue;
        const done = (state.resolvedThreads[key] = state.resolvedThreads[key] || new Set());
        if (mm2[1] === 'resolveReviewThread') done.add(rootId); else done.delete(rootId);
        return json(res, 200, { data: { [mm2[1]]: { thread: { isResolved: done.has(rootId) } } } });
      }
      return json(res, 200, { errors: [{ message: 'Could not resolve to a node' }] });
    }
    if (/markPullRequestReadyForReview/.test(q)) {
      const pr = Object.values(state.pulls).flat().find((p) => p.node_id === v.id);
      if (!pr) return json(res, 200, { errors: [{ message: 'Could not resolve to a node' }] });
      pr.draft = false;
      return json(res, 200, { data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } });
    }
    return json(res, 200, { errors: [{ message: 'unsupported query (mock)' }] });
  }
  if (pathname === '/user/repos') return paged(res, req, query, state.repos);

  const m = /^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/.exec(pathname);
  if (!m) return json(res, 404, { message: 'Not Found' });
  const project = `${m[1]}/${m[2]}`;
  const rest = m[3] || '';

  const pullsOf = () => state.pulls[project] || [];
  const branchesOf = () => state.branches[project] || [];
  const tagsOf = () => state.tags[project] || [];

  // --- Dépôt (branche par défaut) ---
  if (rest === '') {
    const r = state.repos.find((x) => x.full_name === project);
    return json(res, 200, r || { full_name: project, default_branch: 'main' });
  }

  // --- Comparaison base...head (le retard d'une branche sur sa cible) ---
  if (rest.startsWith('/compare/') && req.method === 'GET') {
    const c = state.compare[project] || { behind_by: 0, ahead_by: 0 };
    return json(res, 200, { status: c.behind_by ? 'diverged' : 'ahead', ...c, commits: [] });
  }

  // --- Pull requests ---
  if (rest === '/pulls' && req.method === 'GET') {
    const wanted = query.get('state') || 'open';
    const all = pullsOf().filter((p) => wanted === 'all' || prState(p) === wanted);
    return paged(res, req, query, all);
  }
  if (rest === '/pulls' && req.method === 'POST') {
    // GitHub refuse une 2e PR ouverte sur la même branche source (422).
    const dup = pullsOf().find((p) => p.state === 'open' && !p.merged && p.head.ref === body.head);
    if (dup) return json(res, 422, { message: `A pull request already exists for ${body.head}.` });
    const number = state.nextNumber++;
    const src = branchesOf().find((b) => b.name === body.head);
    const pr = {
      number, node_id: `PR_${project}#${number}`, title: body.title, draft: !!body.draft, state: 'open', merged: false, merged_at: null,
      head: { ref: body.head, sha: (src && src.commit.sha) || `sha-${number}` },
      base: { ref: body.base, sha: 'base-sha' },
      html_url: `https://github.test/${project}/pull/${number}`,
      created_at: new Date().toISOString(),
      user: { login: 'testeur' },
    };
    (state.pulls[project] = state.pulls[project] || []).push(pr);
    return json(res, 201, pr);
  }
  let mm = /^\/pulls\/(\d+)(\/.*)?$/.exec(rest);
  if (mm) {
    const number = Number(mm[1]);
    const sub = mm[2] || '';
    const pr = pullsOf().find((p) => p.number === number);
    if (!pr) return json(res, 404, { message: 'Not Found' });
    const key = `${project}#${number}`;
    if (sub === '' && req.method === 'GET') return json(res, 200, pr);
    if (sub === '' && req.method === 'PATCH') {
      if (body.base != null) pr.base = { ...(pr.base || {}), ref: body.base };
      return json(res, 200, pr);
    }
    if (sub === '/merge' && req.method === 'PUT') {
      if (!state.mergeRefuses) { pr.merged = true; pr.merged_at = new Date().toISOString(); pr.state = 'closed'; }
      return json(res, 200, { merged: !state.mergeRefuses, message: 'ok' });
    }
    if (sub === '/files' && req.method === 'GET') return paged(res, req, query, state.files[key] || []);
    if (sub === '/commits' && req.method === 'GET') return paged(res, req, query, state.prCommits[key] || []);
    if (sub === '/reviews' && req.method === 'GET') return paged(res, req, query, state.reviews[key] || []);
    if (sub === '/reviews' && req.method === 'POST') {
      const r = { id: state.nextId++, user: { login: 'testeur' }, state: body.event === 'APPROVE' ? 'APPROVED' : body.event === 'REQUEST_CHANGES' ? 'CHANGES_REQUESTED' : 'COMMENTED', body: body.body || '' };
      (state.reviews[key] = state.reviews[key] || []).push(r);
      return json(res, 200, r);
    }
    mm = /^\/reviews\/(\d+)\/dismissals$/.exec(sub);
    if (mm && req.method === 'PUT') {
      const r = (state.reviews[key] || []).find((x) => x.id === Number(mm[1]));
      if (!r) return json(res, 404, { message: 'Not Found' });
      r.state = 'DISMISSED';
      return json(res, 200, r);
    }
    if (sub === '/comments' && req.method === 'GET') return paged(res, req, query, state.reviewComments[key] || []);
    if (sub === '/comments' && req.method === 'POST') {
      const c = {
        id: state.nextId++, body: body.body, path: body.path, line: body.line,
        side: body.side || 'RIGHT', commit_id: body.commit_id,
        user: { login: 'testeur' }, created_at: new Date().toISOString(), in_reply_to_id: null,
      };
      (state.reviewComments[key] = state.reviewComments[key] || []).push(c);
      return json(res, 201, c);
    }
    mm = /^\/comments\/(\d+)\/replies$/.exec(sub);
    if (mm && req.method === 'POST') {
      const rootId = Number(mm[1]);
      const root = (state.reviewComments[key] || []).find((c) => c.id === rootId);
      if (!root) return json(res, 404, { message: 'Not Found' });
      const c = {
        id: state.nextId++, body: body.body, path: root.path, line: root.line, side: root.side,
        user: { login: 'testeur' }, created_at: new Date().toISOString(), in_reply_to_id: rootId,
      };
      state.reviewComments[key].push(c);
      return json(res, 201, c);
    }
    return json(res, 404, { message: 'Not Found' });
  }

  /* --- Modification d'un commentaire ---
     GitHub range les commentaires de review et ceux d'issue sous DEUX ressources
     distinctes, hors du chemin de la PR. Les deux sont mockées : c'est précisément
     l'aiguillage entre elles que le code doit faire correctement. */
  mm = /^\/pulls\/comments\/(\d+)$/.exec(rest);
  if (mm && req.method === 'PATCH') {
    const id = Number(mm[1]);
    for (const list of Object.values(state.reviewComments)) {
      const c = list.find((x) => x.id === id);
      if (c) { c.body = body.body; return json(res, 200, c); }
    }
    return json(res, 404, { message: 'Not Found' });
  }
  mm = /^\/issues\/comments\/(\d+)$/.exec(rest);
  if (mm && req.method === 'PATCH') {
    const id = Number(mm[1]);
    for (const list of Object.values(state.issueComments)) {
      const c = list.find((x) => x.id === id);
      if (c) { c.body = body.body; return json(res, 200, c); }
    }
    return json(res, 404, { message: 'Not Found' });
  }

  // --- Issues (la liste contient les pull requests, avec leurs réactions) ---
  if (rest === '/issues' && req.method === 'GET') {
    const wanted = query.get('state') || 'open';
    const all = pullsOf().filter((p) => wanted === 'all' || prState(p) === wanted).map((p) => ({
      number: p.number, title: p.title, state: p.state, pull_request: { url: `pulls/${p.number}` },
      reactions: (() => {
        const r = { '+1': 0, '-1': 0, ...(state.reactions[`${project}#${p.number}`] || {}) };
        r['+1'] += (state.issueReactions[`${project}#${p.number}`] || []).filter((x) => x.content === '+1').length;
        return r;
      })(),
    }));
    return paged(res, req, query, all);
  }

  // --- Réactions d'une issue (le 👍 d'une PR est une réaction `+1` sur son issue) ---
  mm = /^\/issues\/(\d+)\/reactions(?:\/(\d+))?$/.exec(rest);
  if (mm) {
    const key = `${project}#${Number(mm[1])}`;
    const l = (state.issueReactions[key] = state.issueReactions[key] || []);
    if (!mm[2] && req.method === 'GET') {
      const content = query.get('content');
      return paged(res, req, query, l.filter((r) => !content || r.content === content));
    }
    if (!mm[2] && req.method === 'POST') {
      const deja = l.find((r) => r.content === body.content && r.user.login === 'testeur');
      if (deja) return json(res, 200, deja);   // GitHub : 200 quand la réaction existe déjà
      const r = { id: state.nextId++, content: body.content, user: { login: 'testeur' } };
      l.push(r);
      return json(res, 201, r);
    }
    if (mm[2] && req.method === 'DELETE') {
      const i = l.findIndex((r) => r.id === Number(mm[2]));
      if (i < 0) return json(res, 404, { message: 'Not Found' });
      l.splice(i, 1);
      return json(res, 204, null);
    }
  }

  // --- Issue comments (commentaires généraux d'une PR) ---
  mm = /^\/issues\/(\d+)\/comments$/.exec(rest);
  if (mm) {
    const key = `${project}#${Number(mm[1])}`;
    if (req.method === 'GET') return paged(res, req, query, state.issueComments[key] || []);
    const c = { id: state.nextId++, body: body.body, user: { login: 'testeur' }, created_at: new Date().toISOString() };
    (state.issueComments[key] = state.issueComments[key] || []).push(c);
    return json(res, 201, c);
  }

  // --- Gestes Actions : relancer un job, les jobs en échec d'un run, annuler un run, déclencher un workflow ---
  const checksDe = () => Object.values(state.checkRuns).flat();
  const duRun = (c, run) => new RegExp(`/actions/runs/${run}/`).test(String(c.html_url || ''));
  mm = /^\/actions\/jobs\/(\d+)\/rerun$/.exec(rest);
  if (mm && req.method === 'POST') {
    const c = checksDe().find((x) => String(x.id) === mm[1]);
    if (!c) return json(res, 404, { message: 'Not Found' });
    Object.assign(c, { status: 'queued', conclusion: null });
    return json(res, 201, {});
  }
  mm = /^\/actions\/runs\/(\d+)\/(rerun-failed-jobs|cancel)$/.exec(rest);
  if (mm && req.method === 'POST') {
    const cs = checksDe().filter((c) => duRun(c, mm[1]));
    if (!cs.length) return json(res, 404, { message: 'Not Found' });
    for (const c of cs) {
      if (mm[2] === 'rerun-failed-jobs' && ['failure', 'cancelled', 'timed_out'].includes(c.conclusion)) Object.assign(c, { status: 'queued', conclusion: null });
      if (mm[2] === 'cancel' && c.status !== 'completed') Object.assign(c, { status: 'completed', conclusion: 'cancelled' });
    }
    return json(res, mm[2] === 'cancel' ? 202 : 201, {});
  }
  if (rest === '/actions/workflows' && req.method === 'GET') {
    const ws = state.workflows[project] || [];
    return json(res, 200, { total_count: ws.length, workflows: ws });
  }
  mm = /^\/actions\/workflows\/([^/]+)\/dispatches$/.exec(rest);
  if (mm && req.method === 'POST') {
    const id = decodeURIComponent(mm[1]);
    const w = (state.workflows[project] || []).find((x) => String(x.id) === id || x.path.endsWith(`/${id}`));
    if (!w) return json(res, 404, { message: 'Not Found' });
    if (!w.dispatch) return json(res, 422, { message: "Workflow does not have 'workflow_dispatch' trigger" });
    state.dispatches.push({ project, workflow: String(w.id), ref: body.ref, inputs: body.inputs });
    return json(res, 204, null);
  }
  // --- Journal d'un job Actions : 302 vers le stockage signé ---
  mm = /^\/actions\/jobs\/(\d+)\/logs$/.exec(rest);
  if (mm && req.method === 'GET') {
    if (!(mm[1] in state.jobLogs)) return json(res, 404, { message: 'Not Found' });
    res.writeHead(302, { Location: `${state.base}/blob/job-${mm[1]}.txt?sig=ok` });
    return res.end();
  }
  // --- CI d'un commit : check-runs et statut combiné ---
  mm = /^\/commits\/([^/]+)\/check-runs$/.exec(rest);
  if (mm && req.method === 'GET') return json(res, 200, { total_count: (state.checkRuns[mm[1]] || []).length, check_runs: state.checkRuns[mm[1]] || [] });
  mm = /^\/commits\/([^/]+)\/status$/.exec(rest);
  if (mm && req.method === 'GET') return json(res, 200, { state: 'pending', statuses: state.statuses[mm[1]] || [] });

  // --- Branches ---
  if (rest === '/branches' && req.method === 'GET') {
    const onlyProtected = query.get('protected') === 'true';
    return paged(res, req, query, branchesOf().filter((b) => !onlyProtected || b.protected));
  }
  mm = /^\/branches\/(.+)$/.exec(rest);
  if (mm && req.method === 'GET') {
    const b = branchesOf().find((x) => x.name === decodeURIComponent(mm[1]));
    return b ? json(res, 200, b) : json(res, 404, { message: 'Branch not found' });
  }

  // --- Tags / commits ---
  if (rest === '/tags' && req.method === 'GET') return paged(res, req, query, tagsOf());
  // Événements du dépôt : c'est par là qu'on connaît les pushes hors branche par défaut.
  if (rest.startsWith('/events') && req.method === 'GET') return json(res, 200, state.events[project] || []);
  if (rest === '/commits' && req.method === 'GET') return json(res, 200, state.commits[project] || []);
  mm = /^\/commits\/(.+)$/.exec(rest);
  if (mm && req.method === 'GET') {
    const ref = decodeURIComponent(mm[1]);
    const b = branchesOf().find((x) => x.name === ref);
    const sha = b ? b.commit.sha : ref;
    const known = (state.commits[project] || []).find((c) => c.sha === sha);
    return json(res, 200, known || { sha, commit: { message: 'commit', author: { name: 'Testeur', date: null }, committer: { date: null } }, html_url: '' });
  }

  // --- Refs (écritures : branches et tags) ---
  if (rest === '/git/refs' && req.method === 'POST') {
    const ref = String(body.ref || '');
    let mb = /^refs\/heads\/(.+)$/.exec(ref);
    if (mb) {
      if (branchesOf().some((b) => b.name === mb[1])) return json(res, 422, { message: 'Reference already exists' });
      (state.branches[project] = state.branches[project] || []).push({ name: mb[1], protected: false, commit: { sha: body.sha, commit: {} } });
      return json(res, 201, { ref, object: { sha: body.sha } });
    }
    mb = /^refs\/tags\/(.+)$/.exec(ref);
    if (mb) {
      if (tagsOf().some((x) => x.name === mb[1])) return json(res, 422, { message: 'Reference already exists' });
      (state.tags[project] = state.tags[project] || []).push({ name: mb[1], commit: { sha: body.sha } });
      return json(res, 201, { ref, object: { sha: body.sha } });
    }
    return json(res, 422, { message: 'bad ref' });
  }
  if (rest === '/git/tags' && req.method === 'POST') {
    // Objet de tag annoté : renvoie son propre SHA (distinct du commit pointé).
    return json(res, 201, { sha: `tagobj-${body.tag}`, tag: body.tag, object: { sha: body.object, type: 'commit' } });
  }
  mm = /^\/git\/refs\/heads\/(.+)$/.exec(rest);
  if (mm && req.method === 'DELETE') {
    const name = decodeURIComponent(mm[1]);
    const list = state.branches[project] || [];
    const i = list.findIndex((b) => b.name === name);
    if (i === -1) return json(res, 422, { message: 'Reference does not exist' });
    if (list[i].protected) return json(res, 403, { message: 'Protected branch' });
    list.splice(i, 1);
    return json(res, 204, null);
  }
  mm = /^\/git\/refs\/tags\/(.+)$/.exec(rest);
  if (mm && req.method === 'DELETE') {
    const name = decodeURIComponent(mm[1]);
    const list = state.tags[project] || [];
    const i = list.findIndex((x) => x.name === name);
    if (i === -1) return json(res, 422, { message: 'Reference does not exist' });
    list.splice(i, 1);
    return json(res, 204, null);
  }
  mm = /^\/git\/ref\/tags\/(.+)$/.exec(rest);
  if (mm && req.method === 'GET') {
    const name = decodeURIComponent(mm[1]);
    const tg = tagsOf().find((x) => x.name === name);
    return tg ? json(res, 200, { ref: `refs/tags/${name}`, object: { sha: tg.commit.sha, type: 'commit' } })
      : json(res, 404, { message: 'Not Found' });
  }

  // --- Rulesets (tags protégés) ---
  if (rest === '/rulesets' && req.method === 'GET') return paged(res, req, query, state.rulesets[project] || []);

  return json(res, 404, { message: `Not Found (${rest})` });
}

function start() {
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const u = new URL(req.url, state.base || 'http://localhost');
      let body = {};
      if (raw) { try { body = JSON.parse(raw); } catch { body = {}; } }
      state.calls.push({ method: req.method, path: u.pathname + u.search, body });
      // GitHub Enterprise sert l'API sous /api/v3 : c'est ce que construit le client
      // quand une URL d'instance est configurée (cas des tests).
      // GraphQL vit à `/api/graphql` (GitHub Enterprise), à côté de `/api/v3` : même serveur ici.
      const pathname = u.pathname.replace(/^\/api\/v3/, '').replace(/^\/api\/graphql$/, '/graphql');
      try { return handle(req, res, pathname, u.searchParams, body); }
      catch (e) { return json(res, 500, { message: e.message }); }
    });
  });
  return new Promise((resolve) => {
    srv.listen(0, '127.0.0.1', () => {
      const url = `http://127.0.0.1:${srv.address().port}`;
      state.base = url;
      resolve({ url, close: () => new Promise((r) => srv.close(r)) });
    });
  });
}

module.exports = { start, state, reset };
