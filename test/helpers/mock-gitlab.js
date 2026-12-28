'use strict';
/* Faux serveur GitLab + Jira pour les tests de bout en bout.

   L'application ne parle au monde extérieur que par ces deux API HTTP (et par git,
   couvert séparément avec de vrais dépôts locaux). En les remplaçant par un serveur
   local piloté par les tests, on exerce le VRAI client (gitlab.js / jira.js), la vraie
   pagination et la vraie gestion d'erreur — contrairement à un mock de module, qui
   ne prouverait rien du code réellement exécuté en production. */

const http = require('http');

// État mutable : chaque test le façonne avant d'appeler l'application.
function freshState() {
  return {
    token: 'test-token',
    tokenInfo: null,         // /personal_access_tokens/self : { scopes, expires_at, name } ; null = 404 (GitLab ancien)
    projects: [],            // [{ id, path_with_namespace, name_with_namespace, http_url_to_repo, ssh_url_to_repo }]
    mrs: {},                 // project -> [mr]
    branches: {},            // project -> [{ name, default, protected, merged, commit:{ id, committed_date, author_name } }]
    commits: {},             // project -> [{ id, short_id, title, author_name, committed_date, web_url }] (le plus récent d'abord)
    tags: {},                // project -> [{ name, target, message, commit:{ id, committed_date } }]
    compare: {},             // project -> [commit] rendus par /repository/compare (commits depuis la review)
    commitMrs: {},           // project -> { sha -> [mr] } rendus par /repository/commits/:sha/merge_requests
    events: {},              // project -> [{ action_name:'pushed', created_at, author:{name}, push_data:{ ref, ref_type, commit_from, commit_to, commit_count } }]
    refPipelines: {},        // project -> { ref -> [{ id, status, web_url, sha }] } rendus par /pipelines?ref=
    jiraStatusChanged: {},   // KEY -> date ISO du dernier changement d'état (JQL `status CHANGED DURING`)
    jiraAssignedAt: {},      // KEY -> date ISO de l'affectation au compte courant (JQL `assignee CHANGED TO currentUser() DURING`)
    protectedBranches: {},   // project -> [name]
    protectedTags: {},       // project -> [name]
    discussions: {},         // `${project}!${iid}` -> [discussion]
    approvals: {},           // `${project}!${iid}` -> [username] (qui a approuvé)
    awards: {},              // `${project}!${iid}` -> [{ id, name, user:{ username } }] (award emoji : 👍 = `thumbsup`)
    pipelines: {},           // `${project}!${iid}` -> [{ id, status, web_url }] (le plus récent d'abord)
    pipelineJobs: {},        // id de pipeline -> [{ id, name, stage, status, duration, web_url, allow_failure }]
    jobTraces: {},           // id de job -> texte brut du journal (`/jobs/:id/trace`)
    changes: {},             // `${project}!${iid}` -> [{ new_path }]
    mrCommits: {},           // `${project}!${iid}` -> [{ id }] rendus par /merge_requests/:iid/commits (le plus récent d'abord)
    jiraIssues: {},          // KEY -> { key, fields }
    jiraFail: null,          // { status, body } pour forcer un refus Jira
    jiraFields: [],          // /rest/api/3/field : champs de l'instance (dont le sprint)
    jiraProjectStatuses: {}, // clé projet -> [{ id, name, statuses:[…] }] (par type de ticket)
    /* Les catalogues que lisent les filtres (Jira → Stats) ; null = Jira n'en sert aucun (404).
       { projects: [{ key, name }], priorities: [nom], labels: [nom],
         meta: { CLE: { issueTypes, components, versions } }, boards: { CLE: [{ id }] }, sprints: { idTableau: [sprint] } } */
    jiraCatalogue: null,
    jiraCommentDenied: false, // vrai = Jira refuse la mise à jour d'un commentaire (403), comme pour celui d'un collègue
    confluencePages: {},     // id de page -> { title, storage } servis sous /wiki/api/v2/pages/:id
    calls: [],               // journal { method, path, body } pour les assertions
    fail: {},                // path fragment -> { status, body } pour forcer une erreur
    mergeRefuses: false,     // vrai = GitLab répond 200 sans merger (cas réel à couvrir)
    nextIid: 100,
    nextNoteId: 700,
  };
}

const state = freshState();

function reset() {
  Object.assign(state, freshState());
}

function json(res, status, payload) {
  const body = payload === null ? '' : JSON.stringify(payload);
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(body);
}

// Les projets arrivent encodés (grp%2Fapp) dans le chemin.
function projectOf(raw) {
  return decodeURIComponent(raw);
}

function handleGitlab(req, res, pathname, query, body) {
  const seg = pathname.replace(/^\/api\/v4/, '');
  if (req.headers['private-token'] !== state.token) {
    return json(res, 401, { message: '401 Unauthorized' });
  }
  // Panne forcée par le test (ex. dépôt inaccessible) — prioritaire sur tout le reste.
  for (const [frag, err] of Object.entries(state.fail)) {
    if (seg.includes(frag)) return json(res, err.status || 500, err.body || { message: 'boom' });
  }
  const page = Number(query.get('page') || 1);
  // Une seule page de résultats : la 2e est toujours vide (le client s'arrête dessus).
  const paged = (arr) => (page > 1 ? [] : arr);

  let m;
  // Compte associé au jeton — sert à savoir quels commentaires sont les miens.
  if (seg === '/user') return json(res, 200, { id: 1, username: 'testeur', name: 'Testeur' });
  if (seg === '/personal_access_tokens/self') return state.tokenInfo ? json(res, 200, state.tokenInfo) : json(res, 404, { message: '404 Not Found' });
  // GET /projects (liste des projets accessibles)
  if (seg.startsWith('/projects?') || seg === '/projects') return json(res, 200, paged(state.projects));

  // /projects/:id/...
  m = /^\/projects\/([^/?]+)(\/[^?]*)?/.exec(seg);
  if (!m) return json(res, 404, { message: '404 Not Found' });
  const project = projectOf(m[1]);
  const rest = (m[2] || '').replace(/\?.*$/, '');

  const mrsOf = () => state.mrs[project] || [];
  const branchesOf = () => state.branches[project] || [];
  const tagsOf = () => state.tags[project] || [];
  const commitsOf = () => state.commits[project] || [];

  // --- Merge requests ---
  if (rest === '/merge_requests' && req.method === 'GET') {
    const wanted = query.get('state');
    const all = mrsOf().filter((x) => !wanted || wanted === 'all' || x.state === wanted);
    // Comme GitLab, `upvotes` compte aussi les 👍 posés par award emoji.
    const pouces = (x) => (state.awards[`${project}!${x.iid}`] || []).filter((a) => a.name === 'thumbsup').length;
    /* Comme GitLab, chaque merge request dit de quel projet elle vient et vers lequel elle va : même projet sauf si
       le test pose autre chose (un fork, ou `null` pour une réponse qui ne le dit pas). */
    const avecProjets = (x) => ({ source_project_id: 1, target_project_id: 1, ...x });
    return json(res, 200, paged(all.map((x) => avecProjets(pouces(x) ? { ...x, upvotes: (Number(x.upvotes) || 0) + pouces(x) } : x))));
  }
  if (rest === '/merge_requests' && req.method === 'POST') {
    // GitLab refuse une 2e MR ouverte sur la même branche source (409). Le mock doit
    // le faire aussi, sinon un doublon passerait inaperçu ici et exploserait en prod.
    const dup = mrsOf().find((x) => x.state === 'opened' && x.source_branch === body.source_branch);
    if (dup) {
      return json(res, 409, { message: [`Another open merge request already exists for this source branch: !${dup.iid}`] });
    }
    const iid = state.nextIid++;
    const mr = {
      iid,
      title: body.title,
      draft: /^\s*(draft|wip)\s*:/i.test(String(body.title || '')),
      state: 'opened',
      source_branch: body.source_branch,
      target_branch: body.target_branch,
      web_url: `https://gitlab.test/${project}/-/merge_requests/${iid}`,
      sha: `sha-${iid}`,
      created_at: new Date().toISOString(),
      author: { name: 'Testeur' },
      diff_refs: { base_sha: 'base1', start_sha: 'start1', head_sha: 'head1' },
    };
    (state.mrs[project] = state.mrs[project] || []).push(mr);
    return json(res, 201, mr);
  }
  m = /^\/merge_requests\/(\d+)(\/.*)?$/.exec(rest);
  if (m) {
    const iid = Number(m[1]);
    const sub = m[2] || '';
    const mr = mrsOf().find((x) => x.iid === iid);
    if (!mr) return json(res, 404, { message: '404 Merge Request Not Found' });
    const key = `${project}!${iid}`;
    // Comme la liste (et comme GitLab) : le détail dit de quel projet la merge request vient, sauf si le test pose autre chose.
    if (sub === '' && req.method === 'GET') return json(res, 200, { source_project_id: 1, target_project_id: 1, ...mr });
    if (sub === '' && req.method === 'PUT') {
      if (body.title != null) { mr.title = body.title; mr.draft = /^\s*(draft|wip)\s*:/i.test(mr.title); }
      if (body.target_branch != null) mr.target_branch = body.target_branch;
      return json(res, 200, mr);
    }
    if (sub === '/merge' && req.method === 'PUT') {
      mr.state = state.mergeRefuses ? 'opened' : 'merged';
      return json(res, 200, mr);
    }
    if (sub === '/changes' && req.method === 'GET') {
      return json(res, 200, { ...mr, changes: state.changes[key] || [] });
    }
    if (sub.startsWith('/commits') && req.method === 'GET') return json(res, 200, paged(state.mrCommits[key] || []));
    if (sub === '/notes' && req.method === 'POST') {
      /* `failNextNote` : un refus de la forge, à la demande. Il sert à prouver qu'un échec de
         publication ne laisse PAS de trace « publié » — sans lui, ce chemin ne se teste pas. */
      if (state.failNextNote) { state.failNextNote = false; return json(res, 403, { message: 'accès refusé' }); }
      return json(res, 201, { id: 900 + (state.calls.length), body: body.body });
    }
    /* Approbations, résolution d'un fil, pipelines : le verdict que la forge lit. */
    if (sub === '/approve' && req.method === 'POST') {
      const l = (state.approvals[key] = state.approvals[key] || []);
      if (!l.includes('testeur')) l.push('testeur');
      return json(res, 201, { id: iid, approved_by: l.map((u) => ({ user: { username: u } })) });
    }
    if (sub === '/unapprove' && req.method === 'POST') {
      state.approvals[key] = (state.approvals[key] || []).filter((u) => u !== 'testeur');
      return json(res, 201, { id: iid });
    }
    if (sub === '/approvals' && req.method === 'GET') {
      const l = state.approvals[key] || [];
      return json(res, 200, { approvals_required: 1, approvals_left: l.length ? 0 : 1, approved_by: l.map((u) => ({ user: { username: u } })) });
    }
    /* Award emoji : le 👍 posé sur la merge request. GitLab refuse un doublon (404 « already
       awarded » en vrai) — le mock aussi, pour qu'un double POST ne passe pas inaperçu ici. */
    if (sub.startsWith('/award_emoji')) {
      const l = (state.awards[key] = state.awards[key] || []);
      if (sub === '/award_emoji' && req.method === 'GET') return json(res, 200, paged(l));
      if (sub === '/award_emoji' && req.method === 'POST') {
        if (l.some((a) => a.name === body.name && a.user.username === 'testeur')) return json(res, 404, { message: '404 Award Emoji Name has already been taken' });
        const a = { id: state.nextNoteId++, name: body.name, user: { username: 'testeur', name: 'Testeur' } };
        l.push(a);
        return json(res, 201, a);
      }
      const ma = /^\/award_emoji\/(\d+)$/.exec(sub);
      if (ma && req.method === 'DELETE') {
        const i = l.findIndex((a) => a.id === Number(ma[1]));
        if (i < 0) return json(res, 404, { message: '404 Not found' });
        if (l[i].user.username !== 'testeur') return json(res, 403, { message: '403 Forbidden' });
        l.splice(i, 1);
        return json(res, 204, null);
      }
    }
    if (sub === '/pipelines' && req.method === 'GET') return json(res, 200, state.pipelines[key] || []);
    m = /^\/discussions\/([^/]+)$/.exec(sub);
    if (m && req.method === 'PUT') {
      const disc = (state.discussions[key] || []).find((d) => d.id === decodeURIComponent(m[1]));
      if (!disc) return json(res, 404, { message: '404 Discussion Not Found' });
      for (const n of disc.notes) n.resolved = !!body.resolved;
      return json(res, 200, disc);
    }
    if (sub === '/discussions' && req.method === 'GET') {
      return json(res, 200, paged(state.discussions[key] || []));
    }
    if (sub === '/discussions' && req.method === 'POST') {
      const disc = {
        id: `disc-${(state.discussions[key] || []).length + 1}`,
        // id de note UNIQUE dans toute la MR : c'est lui que vise une modification.
        notes: [{ id: state.nextNoteId++, body: body.body, system: false, author: { name: 'Testeur', username: 'testeur' }, position: body.position || null }],
      };
      (state.discussions[key] = state.discussions[key] || []).push(disc);
      return json(res, 201, disc);
    }
    m = /^\/discussions\/([^/]+)\/notes$/.exec(sub);
    if (m && req.method === 'POST') {
      const disc = (state.discussions[key] || []).find((d) => d.id === decodeURIComponent(m[1]));
      if (!disc) return json(res, 404, { message: '404 Discussion Not Found' });
      const note = { id: state.nextNoteId++, body: body.body, system: false, author: { name: 'Testeur', username: 'testeur' } };
      disc.notes.push(note);
      return json(res, 201, note);
    }
    /* Modification d'une note : GitLab n'a qu'une route, quelle que soit la famille de
       commentaire — on cherche donc dans toutes les discussions de la MR. */
    m = /^\/notes\/([^/]+)$/.exec(sub);
    if (m && req.method === 'PUT') {
      for (const disc of state.discussions[key] || []) {
        const note = disc.notes.find((n) => String(n.id) === decodeURIComponent(m[1]));
        if (note) { note.body = body.body; return json(res, 200, note); }
      }
      return json(res, 404, { message: '404 Note Not Found' });
    }
    return json(res, 404, { message: '404 Not Found' });
  }

  /* Les pushs vus par GitLab (`events?action=pushed`) et le pipeline d'une BRANCHE (`pipelines?ref=`),
     pour Notes → Période : posés par le test ; sans eux, des listes vides. */
  if (rest === '/events' && req.method === 'GET') {
    const action = query.get('action');
    return json(res, 200, paged((state.events[project] || []).filter((e) => !action || e.action_name === action)));
  }
  /* Les jobs d'un pipeline, et le journal brut d'un job (du texte, pas du JSON) : la CI en détail. */
  m = /^\/pipelines\/(\d+)\/jobs$/.exec(rest);
  if (m && req.method === 'GET') return json(res, 200, paged(state.pipelineJobs[m[1]] || []));
  /* Les gestes sur la CI : comme GitLab, relancer un pipeline ne reprend que ses jobs en échec ou annulés,
     l'annuler arrête ce qui tourne ou attend ; un job se relance fini, s'annule en cours, se lance manuel. */
  const pipelineParId = (id) => Object.values(state.pipelines).flat().find((x) => String(x.id) === String(id));
  m = /^\/pipelines\/(\d+)\/(retry|cancel)$/.exec(rest);
  if (m && req.method === 'POST') {
    const p = pipelineParId(m[1]);
    if (!p) return json(res, 404, { message: '404 Not found' });
    for (const j of state.pipelineJobs[m[1]] || []) {
      if (m[2] === 'retry' && ['failed', 'canceled'].includes(j.status)) j.status = 'pending';
      if (m[2] === 'cancel' && ['running', 'pending', 'created'].includes(j.status)) j.status = 'canceled';
    }
    p.status = m[2] === 'retry' ? 'running' : 'canceled';
    return json(res, 201, p);
  }
  m = /^\/jobs\/(\d+)\/(retry|cancel|play)$/.exec(rest);
  if (m && req.method === 'POST') {
    const j = Object.values(state.pipelineJobs).flat().find((x) => String(x.id) === m[1]);
    if (!j) return json(res, 404, { message: '404 Not found' });
    const permis = { retry: ['failed', 'success', 'canceled'], cancel: ['running', 'pending'], play: ['manual'] }[m[2]];
    if (!permis.includes(j.status)) return json(res, 400, { message: `400 job is ${j.status}` });
    j.status = m[2] === 'cancel' ? 'canceled' : 'pending';
    return json(res, 201, j);
  }
  /* Un nouveau pipeline sur une ref : il rejoint la liste de la MR dont c'est la branche (le plus récent d'abord). */
  if (rest === '/pipeline' && req.method === 'POST') {
    const mr = mrsOf().find((x) => x.source_branch === body.ref);
    if (!mr) return json(res, 400, { message: { base: ['Reference not found'] } });
    const p = { id: 7000 + state.calls.length, status: 'pending', ref: body.ref, sha: mr.sha, web_url: `https://gitlab.test/${project}/-/pipelines/new`, variables: body.variables || [] };
    (state.pipelines[`${project}!${mr.iid}`] = state.pipelines[`${project}!${mr.iid}`] || []).unshift(p);
    return json(res, 201, p);
  }
  m = /^\/jobs\/(\d+)\/trace$/.exec(rest);
  if (m && req.method === 'GET') {
    if (!(m[1] in state.jobTraces)) return json(res, 404, { message: '404 Not found' });
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end(state.jobTraces[m[1]]);
  }
  /* Un pipeline par son id : c'est lui qui porte `coverage` (la liste d'une MR ne la porte pas). */
  m = /^\/pipelines\/(\d+)$/.exec(rest);
  if (m && req.method === 'GET') {
    const p = Object.values(state.pipelines).flat().find((x) => String(x.id) === m[1]);
    return p ? json(res, 200, { coverage: null, ...p }) : json(res, 404, { message: '404 Not found' });
  }
  if (rest === '/pipelines' && req.method === 'GET') {
    const ref = query.get('ref');
    return json(res, 200, ((state.refPipelines[project] || {})[ref] || []).slice(0, 1));
  }

  // --- Commits (dernier commit d'un projet) ---
  if (rest === '/repository/commits' && req.method === 'GET') return json(res, 200, paged(commitsOf()));
  /* Les merge requests qui contiennent un commit (passe 3 du rattrapage d'une période) : posées
     par le test dans `state.commitMrs[project][sha]` ; sans elles, GitLab répond une liste vide. */
  m = /^\/repository\/commits\/([^/]+)\/merge_requests$/.exec(rest);
  if (m && req.method === 'GET') {
    const sha = decodeURIComponent(m[1]);
    return json(res, 200, ((state.commitMrs || {})[project] || {})[sha] || []);
  }
  /* Comparaison entre deux SHA (commits arrivés depuis la review) : la liste est posée par le
     test dans `state.compare[project]` ; sans elle, GitLab répond une comparaison vide. */
  if (rest === '/repository/compare' && req.method === 'GET') {
    return json(res, 200, { commits: (state.compare && state.compare[project]) || [] });
  }

  // --- Refs (branches / tags) ---
  if (rest === '/repository/branches' && req.method === 'GET') return json(res, 200, paged(branchesOf()));
  if (rest === '/repository/branches' && req.method === 'POST') {
    if (branchesOf().some((b) => b.name === body.branch)) return json(res, 400, { message: 'Branch already exists' });
    const src = branchesOf().find((b) => b.name === body.ref);
    const b = { name: body.branch, default: false, protected: false, merged: false, commit: { id: (src && src.commit.id) || body.ref } };
    (state.branches[project] = state.branches[project] || []).push(b);
    return json(res, 201, b);
  }
  m = /^\/repository\/branches\/(.+)$/.exec(rest);
  if (m && req.method === 'GET') {
    const b = branchesOf().find((x) => x.name === decodeURIComponent(m[1]));
    return b ? json(res, 200, b) : json(res, 404, { message: '404 Branch Not Found' });
  }
  if (m && req.method === 'DELETE') {
    const name = decodeURIComponent(m[1]);
    const list = state.branches[project] || [];
    const i = list.findIndex((b) => b.name === name);
    if (i === -1) return json(res, 404, { message: '404 Branch Not Found' });
    if ((state.protectedBranches[project] || []).includes(name)) return json(res, 403, { message: 'protected branch' });
    list.splice(i, 1);
    return json(res, 204, null);
  }
  if (rest === '/repository/tags' && req.method === 'GET') return json(res, 200, paged(tagsOf()));
  if (rest === '/repository/tags' && req.method === 'POST') {
    if (tagsOf().some((x) => x.name === body.tag_name)) return json(res, 400, { message: 'Tag already exists' });
    const src = branchesOf().find((b) => b.name === body.ref);
    const tag = {
      name: body.tag_name, target: `tagobj-${body.tag_name}`, message: body.message || '',
      commit: { id: (src && src.commit.id) || body.ref, committed_date: new Date().toISOString() },
    };
    (state.tags[project] = state.tags[project] || []).push(tag);
    return json(res, 201, tag);
  }
  m = /^\/repository\/tags\/(.+)$/.exec(rest);
  if (m && req.method === 'GET') {
    const tg = tagsOf().find((x) => x.name === decodeURIComponent(m[1]));
    return tg ? json(res, 200, tg) : json(res, 404, { message: '404 Tag Not Found' });
  }
  if (m && req.method === 'DELETE') {
    const name = decodeURIComponent(m[1]);
    const list = state.tags[project] || [];
    const i = list.findIndex((x) => x.name === name);
    if (i === -1) return json(res, 404, { message: '404 Tag Not Found' });
    list.splice(i, 1);
    return json(res, 204, null);
  }
  if (rest === '/protected_branches') return json(res, 200, paged((state.protectedBranches[project] || []).map((name) => ({ name }))));
  if (rest === '/protected_tags') return json(res, 200, paged((state.protectedTags[project] || []).map((name) => ({ name }))));

  return json(res, 404, { message: `404 Not Found (${rest})` });
}

/* Transitions proposées par le faux Jira. « En cours » est indispensable : c'est le seul
   état qui alimente le compteur du menu (catégorie `indeterminate`). */
const TRANSITIONS_MOCK = [
  { id: '21', name: 'En cours', to: { name: 'En cours', statusCategory: { key: 'indeterminate' } } },
  { id: '31', name: 'Terminé', to: { name: 'Terminé', statusCategory: { key: 'done' } } },
];

function handleJira(req, res, pathname, body = {}) {
  // Panne Jira forcée par le test, corps compris : c'est ce corps qui doit remonter à l'écran.
  if (state.jiraFail) return json(res, state.jiraFail.status || 500, state.jiraFail.body || {});
  const auth = req.headers.authorization || '';
  if (!auth.startsWith('Basic ')) return json(res, 401, { errorMessages: ['unauthorized'] });
  state.jiraAuth = auth;
  // Utilisateur courant (pour cocher « moi » par défaut).
  if (pathname === '/rest/api/3/field') return json(res, 200, state.jiraFields || []);
  // Statuts du workflow d'un projet, groupés par type de ticket — comme le vrai Jira.
  const ps = /^\/rest\/api\/3\/project\/([^/]+)\/statuses$/.exec(pathname);
  if (ps) {
    const cle = decodeURIComponent(ps[1]);
    if (!state.jiraProjectStatuses[cle]) return json(res, 404, { errorMessages: ['No project could be found'] });
    return json(res, 200, state.jiraProjectStatuses[cle]);
  }
  /* Les catalogues des filtres. Les sprints clos sont servis par pages de deux, pour éprouver la pagination. */
  const cat = state.jiraCatalogue;
  const q = new URL(req.url, 'http://localhost').searchParams;
  if (pathname === '/rest/api/3/project/search') return cat ? json(res, 200, { values: cat.projects || [], isLast: true }) : json(res, 404, {});
  if (pathname === '/rest/api/3/priority') return cat ? json(res, 200, (cat.priorities || []).map((name) => ({ name }))) : json(res, 404, {});
  if (pathname === '/rest/api/3/label') return cat ? json(res, 200, { values: cat.labels || [], isLast: true }) : json(res, 404, {});
  const pm = /^\/rest\/api\/3\/project\/([^/]+)$/.exec(pathname);
  if (pm) { const m = cat && cat.meta && cat.meta[decodeURIComponent(pm[1])]; return m ? json(res, 200, m) : json(res, 404, {}); }
  if (pathname === '/rest/agile/1.0/board') {
    const b = cat && cat.boards && cat.boards[q.get('projectKeyOrId')];
    return b ? json(res, 200, { values: b, isLast: true }) : json(res, 404, {});
  }
  const sp = /^\/rest\/agile\/1\.0\/board\/([^/]+)\/sprint$/.exec(pathname);
  if (sp) {
    const tous = (cat && cat.sprints && cat.sprints[sp[1]]) || [];
    const etats = String(q.get('state') || '').split(',');
    const choisis = tous.filter((s) => etats.includes(s.state));
    if (!etats.includes('closed')) return json(res, 200, { values: choisis, isLast: true });
    const debut = Number(q.get('startAt') || 0);
    return json(res, 200, { values: choisis.slice(debut, debut + 2), isLast: debut + 2 >= choisis.length });
  }
  if (pathname === '/rest/api/3/myself') return json(res, 200, { accountId: 'me-test', displayName: 'Testeur courant', avatarUrls: {} });
  // Qui peut être assigné dans des projets (`jiraAssignable`, tableau d'utilisateurs Jira bruts).
  /* Recherche. Le mock ne parle pas JQL, mais il en comprend les DEUX formes que le produit
     émet — `key IN (…)` (tickets surveillés) et `statusCategory = "In Progress"` (compteur du
     menu). Sans ça, un test de surveillance passerait quoi qu'on demande, et ne prouverait rien. */
  if (/^\/rest\/api\/3\/search/.test(pathname)) {
    let jql = String(new URL(req.url, 'http://localhost').searchParams.get('jql') || '');
    let issues = Object.values(state.jiraIssues);
    if (/issuetype = Epic/i.test(jql)) issues = issues.filter((i) => i.fields && i.fields.issuetype && i.fields.issuetype.name === 'Epic');
    /* Notes → Période : « les miens ou ces clés », les changements d'état et les affectations
       DANS une fenêtre (`CHANGED … DURING`), lus dans `jiraStatusChanged` / `jiraAssignedAt`. */
    const borne = (x) => Date.parse(String(x).trim().replace(/^"|"$/g, '').replace(' ', 'T'));
    const miens = /\(assignee = currentUser\(\) OR key IN \(([^)]*)\)\)/i.exec(jql);
    if (miens) {
      const set = new Set(miens[1].split(',').map((k) => k.trim().toUpperCase()));
      issues = issues.filter((i) => set.has(String(i.key).toUpperCase()) || (i.fields && i.fields.assignee && i.fields.assignee.accountId === 'me-test'));
      jql = jql.replace(miens[0], '');
    }
    /* Jira → Stats, la plage de mouvement : un seul bloc OR (créé / mis à jour / statut, assigné,
       priorité, résolution changés). Le mock le lit d'un coup — créé ou mis à jour dans la plage,
       ou statut changé dans la plage (`jiraStatusChanged`) — puis le RETIRE de la JQL, sinon le
       `status CHANGED DURING` plus bas le rejouerait seul, en ET. */
    const mvt = /\(\(created >= "([^"]+)" AND created <= "([^"]+)"\) OR \(updated >= [^)]+\)(?: OR \w+ CHANGED DURING \([^)]+\))+\)/i.exec(jql);
    if (mvt) {
      const [a, b] = [borne(mvt[1]), borne(mvt[2])];
      const dedans = (x) => { const d = Date.parse(String(x || '').replace(/(\d{2})(\d{2})$/, '$1:$2')); return Number.isFinite(d) && d >= a && d <= b; };
      issues = issues.filter((i) => dedans(i.fields && i.fields.created) || dedans(i.fields && i.fields.updated) || dedans(state.jiraStatusChanged[i.key]));
      jql = jql.replace(mvt[0], '');
    }
    /* Jira → Stats, le délai entre deux statuts : les tickets ARRIVÉS dans un statut (dans une
       fenêtre, le cas échéant), lus dans leur `changelog` — que le mock rend tel qu'il est posé
       sur le ticket, comme Jira avec `expand=changelog`. */
    const arrivee = /status CHANGED TO "([^"]+)"(?: DURING \(([^,]+),([^)]+)\))?/i.exec(jql);
    if (arrivee) {
      const [a, b] = arrivee[2] ? [borne(arrivee[2]), borne(arrivee[3])] : [-Infinity, Infinity];
      issues = issues.filter((i) => (((i.changelog || {}).histories) || []).some((h) => {
        const d = Date.parse(h.created);
        return d >= a && d <= b && (h.items || []).some((it) => it.field === 'status' && it.toString === arrivee[1]);
      }));
    }
    const chg = /status CHANGED DURING \(([^,]+),([^)]+)\)/i.exec(jql);
    if (chg) {
      const [a, b] = [borne(chg[1]), borne(chg[2])];
      issues = issues.filter((i) => { const d = Date.parse(state.jiraStatusChanged[i.key] || ''); return d >= a && d <= b; });
    }
    const aff = /assignee CHANGED TO currentUser\(\) DURING \(([^,]+),([^)]+)\)/i.exec(jql);
    if (aff) {
      const [a, b] = [borne(aff[1]), borne(aff[2])];
      issues = issues.filter((i) => { const d = Date.parse(state.jiraAssignedAt[i.key] || ''); return d >= a && d <= b; });
    }
    // « mis à jour depuis N jours » : la fenêtre d'activité du filtre Assignés.
    const rel = /updated\s*>=\s*-(\d+)d/i.exec(jql);
    if (rel) {
      const depuis = Date.now() - Number(rel[1]) * 86400000;
      issues = issues.filter((i) => Date.parse((i.fields && i.fields.updated) || '') >= depuis);
    }
    const keys = /key\s+IN\s*\(([^)]*)\)/i.exec(jql);
    if (keys) {
      const set = new Set(keys[1].split(',').map((k) => k.trim().replace(/^"|"$/g, '').toUpperCase()));
      issues = issues.filter((i) => set.has(String(i.key).toUpperCase()));
    }
    const asg = /assignee\s+IN\s*\(([^)]*)\)/i.exec(jql);
    if (asg) {
      const set = new Set(asg[1].split(',').map((a) => a.trim().replace(/^"|"$/g, '')));
      issues = issues.filter((i) => i.fields && i.fields.assignee && set.has(i.fields.assignee.accountId));
    }
    const prj = /project\s+IN\s*\(([^)]*)\)/i.exec(jql);
    if (prj) {
      const set = new Set(prj[1].split(',').map((k) => k.trim().replace(/^"|"$/g, '')));
      issues = issues.filter((i) => i.fields && i.fields.project && set.has(i.fields.project.key));
    }
    /* `parent = "KEY"` : les enfants d'une epic (hiérarchie unifiée de Jira Cloud). */
    const par = /parent\s*=\s*"?([A-Z][A-Z0-9]+-\d+)"?/i.exec(jql);
    if (par) {
      const cle = par[1].toUpperCase();
      issues = issues.filter((i) => i.fields && i.fields.parent && String(i.fields.parent.key).toUpperCase() === cle);
    }
    /* Jira → Stats : les filtres de champ partent en JQL (`issuetype IN`, `labels IN`, `priority IN`). */
    const champIn = (nom, lire) => {
      const m = new RegExp(`(?:^|\\s)${nom}\\s+IN\\s*\\(([^)]*)\\)`, 'i').exec(jql);
      if (!m) return;
      const set = new Set(m[1].split(',').map((x) => x.trim().replace(/^"|"$/g, '')));
      issues = issues.filter((i) => lire(i.fields || {}).some((v) => set.has(v)));
    };
    champIn('issuetype', (f) => [f.issuetype && f.issuetype.name]);
    // Un champ personnalisé par identifiant (`cf[10030] IN (…)`) : l'équipe, par son id ou son nom.
    const cfm = /cf\[(\d+)\]\s+IN\s*\(([^)]*)\)/i.exec(jql);
    if (cfm) {
      const set = new Set(cfm[2].split(',').map((x) => x.trim().replace(/^"|"$/g, '')));
      issues = issues.filter((i) => { const v = (i.fields || {})[`customfield_${cfm[1]}`]; return v && (set.has(String(v.id)) || set.has(String(v.name))); });
    }
    champIn('labels', (f) => f.labels || []);
    champIn('priority', (f) => [f.priority && f.priority.name]);
    const nonStat = /status\s+NOT\s+IN\s*\(([^)]*)\)/i.exec(jql);
    if (nonStat) {
      const exclus = new Set(nonStat[1].split(',').map((x) => x.trim().replace(/^"|"$/g, '')));
      issues = issues.filter((i) => !(i.fields && i.fields.status && exclus.has(i.fields.status.name)));
    }
    const spr = /sprint\s+IN\s*\(([^)]*)\)/i.exec(jql);
    if (spr) {
      const ids = new Set(spr[1].split(',').map((x) => x.trim()));
      issues = issues.filter((i) => {
        const v = i.fields && i.fields.customfield_10020;
        return Array.isArray(v) && v.some((sp) => ids.has(String(sp.id)));
      });
    }
    // « Mes tickets » et les stats écartent les terminés PAR Jira : le mock doit le faire aussi,
    // sinon « Inclure les terminés » ne changerait rien de visible et ne prouverait rien.
    if (/statusCategory\s*!=\s*"?Done"?/i.test(jql)) {
      issues = issues.filter((i) => !(i.fields && i.fields.status && i.fields.status.statusCategory && i.fields.status.statusCategory.key === 'done'));
    }
    if (/statusCategory\s*=\s*"?In Progress"?/i.test(jql)) {
      issues = issues.filter((i) => i.fields && i.fields.status
        && i.fields.status.statusCategory && i.fields.status.statusCategory.key === 'indeterminate');
    }
    return json(res, 200, { issues, total: issues.length });
  }
  // Pièce jointe : métadonnées puis contenu binaire (proxy de téléchargement).
  const ac = /^\/rest\/api\/3\/attachment\/content\/(\d+)/.exec(pathname);
  if (ac) { res.writeHead(200, { 'content-type': 'text/plain' }); res.end(`contenu-${ac[1]}`); return undefined; }
  const am = /^\/rest\/api\/3\/attachment\/(\d+)$/.exec(pathname);
  if (am) return json(res, 200, { id: am[1], filename: `fichier-${am[1]}.txt`, mimeType: 'text/plain', size: 12 });
  // Commentaires d'un ticket (avant /issue/:key, dont c'est un sous-chemin).
  const cm = /^\/rest\/api\/3\/issue\/([^/?]+)\/comment(?:\/(\d+))?/.exec(pathname);
  if (cm) {
    const issue = state.jiraIssues[decodeURIComponent(cm[1])];
    if (req.method === 'POST') {
      /* Commentaire créé : RANGÉ sur le ticket avec un id, comme le vrai serveur — c'est ce
         qui permet de prouver qu'une relance MET À JOUR ce commentaire-là au lieu d'en empiler
         un autre. Le corps rendu est celui posté (le test de régression historique lit les
         octets envoyés, pas ceci). */
      state.jiraCommentSeq = (state.jiraCommentSeq || 100) + 1;
      const cree = { id: String(state.jiraCommentSeq), author: { displayName: 'Testeur', accountId: 'me-test' }, created: '2026-07-25T12:00:00.000+0000', body: body.body || { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Nouveau commentaire' }] }] } };
      if (issue) { issue.comments = issue.comments || []; issue.comments.push(cree); }
      return json(res, 201, cree);
    }
    if (req.method === 'PUT') {
      if (state.jiraCommentDenied) return json(res, 403, { errorMessages: ['You do not have permission to edit this comment'] });
      const existant = issue && (issue.comments || []).find((c) => String(c.id) === String(cm[2]));
      if (!existant) return json(res, 404, { errorMessages: ['Comment does not exist'] });
      existant.body = body.body || existant.body;
      existant.updated = '2026-07-26T12:00:00.000+0000';
      return json(res, 200, existant);
    }
    return json(res, 200, { comments: (issue && issue.comments) || [] });
  }
  // Transitions (changement d'état) : GET liste, POST applique (204).
  const tr = /^\/rest\/api\/3\/issue\/([^/?]+)\/transitions/.exec(pathname);
  if (tr) {
    if (req.method === 'POST') {
      /* Une transition APPLIQUE le nouvel état sur le ticket : sans ça, un test qui vérifie
         l'effet d'un changement d'état (statut de la liste, compteur du menu) passerait quoi
         qu'on fasse, et ne prouverait rien. */
      const demande = String((body.transition && body.transition.id) || '');
      const cible = TRANSITIONS_MOCK.find((x) => String(x.id) === demande);
      const issue = state.jiraIssues[decodeURIComponent(tr[1])];
      if (issue && cible) {
        issue.fields = issue.fields || {};
        issue.fields.status = { name: cible.to.name, statusCategory: { key: cible.to.statusCategory.key } };
      }
      res.writeHead(204); res.end(); return undefined;
    }
    return json(res, 200, { transitions: TRANSITIONS_MOCK });
  }
  // v3 pour l'outil ; v2 pour le script exporté (description et commentaires en texte).
  const m = /^\/rest\/api\/[23]\/issue\/([^/?]+)/.exec(pathname);
  if (!m) return json(res, 404, { errorMessages: ['not found'] });
  const key = decodeURIComponent(m[1]);
  const issue = state.jiraIssues[key];
  if (!issue) return json(res, 404, { errorMessages: [`Issue ${key} does not exist`] });
  return json(res, 200, issue);
}

/* Confluence Cloud, le strict nécessaire : une page par id, en `storage` (XHTML), avec le même
   compte que Jira. Absente → 404 ; `state.confluencePages[id] = { status: 403 }` force un refus. */
function handleConfluence(req, res, pathname) {
  const auth = req.headers.authorization || '';
  if (!auth.startsWith('Basic ') && !auth.startsWith('Bearer ')) return json(res, 401, { message: 'unauthorized' });
  const m = /^\/wiki\/(?:api\/v2\/pages|rest\/api\/content)\/(\d+)/.exec(pathname);
  if (!m) return json(res, 404, { message: 'no route' });
  const page = state.confluencePages[m[1]];
  if (!page) return json(res, 404, { message: 'No page' });
  if (page.status && page.status !== 200) return json(res, page.status, { message: 'forbidden' });
  return json(res, 200, { id: m[1], title: page.title || `Page ${m[1]}`, body: { storage: { value: page.storage || '', representation: 'storage' } } });
}

// Démarre le faux serveur sur un port libre. Renvoie { url, close }.
function start() {
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const u = new URL(req.url, 'http://localhost');
      let body = {};
      if (raw) { try { body = JSON.parse(raw); } catch { body = {}; } }
      state.calls.push({ method: req.method, path: u.pathname + u.search, body });
      try {
        if (u.pathname.startsWith('/api/v4')) return handleGitlab(req, res, u.pathname, u.searchParams, body);
        if (u.pathname.startsWith('/rest/api') || u.pathname.startsWith('/rest/agile')) return handleJira(req, res, u.pathname, body);
        if (u.pathname.startsWith('/wiki/')) return handleConfluence(req, res, u.pathname);
        return json(res, 404, { message: 'no route' });
      } catch (e) {
        return json(res, 500, { message: e.message });
      }
    });
  });
  return new Promise((resolve) => {
    srv.listen(0, '127.0.0.1', () => {
      resolve({
        url: `http://127.0.0.1:${srv.address().port}`,
        close: () => new Promise((r) => srv.close(r)),
      });
    });
  });
}

module.exports = { start, state, reset };
