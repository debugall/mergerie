'use strict';
/* A FAKE FORGE for the tests: a `node:http` server playing GitLab OR GitHub (the forge of this export), reduced
   to what the program calls, and serving a bare git repository over smart HTTP (`git http-backend`), with the
   token checked on every request.
   Failures are set with `panne` (FAUSSE_FORGE_PANNE): a comma-separated list of `name` or `name@n` (from the
   n-th call of that kind on):
     401           every API call is refused
     push-refuse   pushes are refused (403)
     mr-existe     a merge request is already open on the work branch before the run
     prete-500     marking a merge request ready answers 500
     mr-500        creating a merge request answers 500
     commentaire-500  commenting a merge request answers 500 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn, execFileSync } = require('node:child_process');

function parsePannes(s) {
  const out = {};
  for (const p of String(s || '').split(',').map((x) => x.trim()).filter(Boolean)) {
    const [name, n] = p.split('@');
    out[name] = Number(n) || 1;
  }
  return out;
}

function git(args, cwd) { return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } }).toString(); }

function makeBareRepo(root, project) {
  const bare = path.join(root, `${project}.git`);
  fs.mkdirSync(path.dirname(bare), { recursive: true });
  git(['init', '-q', '--bare', '-b', 'main', bare], root);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-seed-'));
  git(['init', '-q', '-b', 'main'], work);
  fs.writeFileSync(path.join(work, 'README.md'), '# demo\n');
  fs.writeFileSync(path.join(work, 'app.js'), "'use strict';\nmodule.exports = () => 1;\n");
  git(['add', '-A'], work);
  git(['-c', 'user.name=seed', '-c', 'user.email=seed@example.invalid', 'commit', '-q', '-m', 'init'], work);
  git(['push', '-q', bare, 'main'], work);
  fs.rmSync(work, { recursive: true, force: true });
  return bare;
}

async function startForge({ kind, token, project, panne = '', branch = null }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fausse-forge-'));
  const bare = makeBareRepo(root, project);
  const pannes = parsePannes(panne);
  const counts = {};
  const hit = (name) => { counts[name] = (counts[name] || 0) + 1; return pannes[name] && counts[name] >= pannes[name]; };
  const state = { mrs: [], pushes: 0, readyCalls: 0, requests: [], authSeen: [] };
  let nextNote = 100;
  const backend = path.join(execFileSync('git', ['--exec-path']).toString().trim(), 'git-http-backend');

  function newMr({ source, target, title, description, draft }) {
    const iid = state.mrs.length + 1;
    const mr = { iid, source, target, title, description: description || '', draft: !!draft, notes: [], node_id: `PR_${iid}` };
    state.mrs.push(mr);
    return mr;
  }
  if (pannes['mr-existe'] && branch) newMr({ source: branch, target: 'main', title: kind === 'gitlab' ? 'Draft: already there' : 'already there', draft: true });

  const json = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(body === undefined ? '' : JSON.stringify(body)); };
  const readBody = (req) => new Promise((r) => { let s = ''; req.on('data', (d) => { s += d; }); req.on('end', () => { try { r(s ? JSON.parse(s) : {}); } catch { r({}); } }); });

  function gitHttp(req, res, u) {
    const auth = String(req.headers.authorization || '');
    const pass = auth.startsWith('Basic ') ? Buffer.from(auth.slice(6), 'base64').toString().split(':').slice(1).join(':') : '';
    if (pass !== token) { res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="forge"' }); res.end(); return; }
    const receive = u.pathname.endsWith('/git-receive-pack') || u.searchParams.get('service') === 'git-receive-pack';
    if (receive && req.method === 'GET') {
      state.pushes += 1;
      if (hit('push-refuse')) { res.writeHead(403, { 'Content-Type': 'text/plain' }); res.end('push refused by the fake forge'); return; }
    }
    const child = spawn(backend, [], {
      env: {
        PATH: process.env.PATH, GIT_PROJECT_ROOT: root, GIT_HTTP_EXPORT_ALL: '1', PATH_INFO: u.pathname,
        QUERY_STRING: u.search.slice(1), REQUEST_METHOD: req.method, CONTENT_TYPE: req.headers['content-type'] || '',
        REMOTE_USER: 'test', REMOTE_ADDR: '127.0.0.1',
      },
    });
    req.pipe(child.stdin);
    let head = Buffer.alloc(0);
    let inBody = false;
    child.stdout.on('data', (d) => {
      if (inBody) { res.write(d); return; }
      head = Buffer.concat([head, d]);
      let end = head.indexOf('\r\n\r\n');
      let skip = 4;
      if (end === -1) { end = head.indexOf('\n\n'); skip = 2; }
      if (end === -1) return;
      let status = 200;
      const headers = {};
      for (const line of head.slice(0, end).toString().split(/\r?\n/)) {
        const i = line.indexOf(':');
        if (i === -1) continue;
        const k = line.slice(0, i).trim();
        const v = line.slice(i + 1).trim();
        if (k.toLowerCase() === 'status') status = parseInt(v, 10) || 200; else headers[k] = v;
      }
      res.writeHead(status, headers);
      inBody = true;
      res.write(head.slice(end + skip));
    });
    child.stdout.on('end', () => res.end());
  }

  const gitlab = async (req, res, p, u) => {
    if (String(req.headers['private-token'] || '') !== token || pannes['401']) { json(res, 401, { message: '401 Unauthorized' }); return; }
    const proj = `/projects/${encodeURIComponent(project)}`;
    if (p === '/user') { json(res, 200, { id: 1, username: 'robot' }); return; }
    if (p === proj) { json(res, 200, { path_with_namespace: project, default_branch: 'main' }); return; }
    const toApi = (m) => ({ iid: m.iid, title: m.title, draft: /^draft:/i.test(m.title), source_branch: m.source, target_branch: m.target, web_url: `http://forge.invalid/${project}/-/merge_requests/${m.iid}`, description: m.description });
    if (p === `${proj}/merge_requests` && req.method === 'GET') { json(res, 200, state.mrs.filter((m) => m.source === u.searchParams.get('source_branch')).map(toApi)); return; }
    if (p === `${proj}/merge_requests` && req.method === 'POST') {
      if (hit('mr-500')) { json(res, 500, { message: 'boom' }); return; }
      const b = await readBody(req);
      json(res, 201, toApi(newMr({ source: b.source_branch, target: b.target_branch, title: b.title, description: b.description, draft: /^draft:/i.test(b.title) })));
      return;
    }
    const m = p.match(new RegExp(`^${proj.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/merge_requests/(\\d+)(/notes(?:/(\\d+))?)?$`));
    const mr = m && state.mrs.find((x) => x.iid === Number(m[1]));
    if (!mr) { json(res, 404, { message: '404 Not found' }); return; }
    if (!m[2] && req.method === 'GET') { json(res, 200, toApi(mr)); return; }
    if (!m[2] && req.method === 'PUT') {
      state.readyCalls += 1;
      if (hit('prete-500')) { json(res, 500, { message: 'boom' }); return; }
      const b = await readBody(req);
      if (b.title) { mr.title = b.title; mr.draft = /^draft:/i.test(b.title); }
      json(res, 200, toApi(mr));
      return;
    }
    if (m[2] && req.method === 'GET') { json(res, 200, mr.notes); return; }
    if (m[2] && (req.method === 'POST' || req.method === 'PUT')) {
      if (hit('commentaire-500')) { json(res, 500, { message: 'boom' }); return; }
      const b = await readBody(req);
      if (m[3]) { const n = mr.notes.find((x) => x.id === Number(m[3])); if (n) { n.body = b.body; n.updates = (n.updates || 0) + 1; } json(res, 200, n); return; }
      const n = { id: nextNote += 1, body: b.body };
      mr.notes.push(n);
      json(res, 201, n);
      return;
    }
    json(res, 404, { message: 'not found' });
  };

  const github = async (req, res, p, u) => {
    if (String(req.headers.authorization || '') !== `Bearer ${token}` || pannes['401']) { json(res, 401, { message: 'Bad credentials' }); return; }
    const repo = `/repos/${project}`;
    const owner = project.split('/')[0];
    const toApi = (m) => ({ number: m.iid, title: m.title, draft: m.draft, node_id: m.node_id, head: { ref: m.source }, base: { ref: m.target }, html_url: `http://forge.invalid/${project}/pull/${m.iid}`, body: m.description });
    if (p === '/user') { json(res, 200, { login: 'robot' }); return; }
    if (p === '/graphql' && req.method === 'POST') {
      const b = await readBody(req);
      if (/markPullRequestReadyForReview/.test(b.query || '')) {
        state.readyCalls += 1;
        if (hit('prete-500')) { json(res, 500, { message: 'boom' }); return; }
        const mr = state.mrs.find((x) => x.node_id === (b.variables || {}).id);
        if (!mr) { json(res, 200, { errors: [{ message: 'not found' }] }); return; }
        mr.draft = false;
        json(res, 200, { data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } });
        return;
      }
      json(res, 200, { errors: [{ message: 'unknown query' }] });
      return;
    }
    if (p === repo) { json(res, 200, { full_name: project, default_branch: 'main' }); return; }
    if (p === `${repo}/pulls` && req.method === 'GET') {
      const head = u.searchParams.get('head') || '';
      json(res, 200, state.mrs.filter((m) => `${owner}:${m.source}` === head).map(toApi));
      return;
    }
    if (p === `${repo}/pulls` && req.method === 'POST') {
      if (hit('mr-500')) { json(res, 500, { message: 'boom' }); return; }
      const b = await readBody(req);
      json(res, 201, toApi(newMr({ source: b.head, target: b.base, title: b.title, description: b.body, draft: b.draft })));
      return;
    }
    let m = p.match(/\/pulls\/(\d+)$/);
    if (m && p.startsWith(repo)) { const mr = state.mrs.find((x) => x.iid === Number(m[1])); json(res, mr ? 200 : 404, mr ? toApi(mr) : { message: 'Not Found' }); return; }
    m = p.match(/\/issues\/(\d+)\/comments$/);
    if (m && p.startsWith(repo)) {
      const mr = state.mrs.find((x) => x.iid === Number(m[1]));
      if (!mr) { json(res, 404, { message: 'Not Found' }); return; }
      if (req.method === 'GET') { json(res, 200, mr.notes); return; }
      if (hit('commentaire-500')) { json(res, 500, { message: 'boom' }); return; }
      const b = await readBody(req);
      const n = { id: nextNote += 1, body: b.body };
      mr.notes.push(n);
      json(res, 201, n);
      return;
    }
    m = p.match(/\/issues\/comments\/(\d+)$/);
    if (m && req.method === 'PATCH') {
      if (hit('commentaire-500')) { json(res, 500, { message: 'boom' }); return; }
      const b = await readBody(req);
      for (const mr of state.mrs) { const n = mr.notes.find((x) => x.id === Number(m[1])); if (n) { n.body = b.body; n.updates = (n.updates || 0) + 1; json(res, 200, n); return; } }
      json(res, 404, { message: 'Not Found' });
      return;
    }
    json(res, 404, { message: 'Not Found' });
  };

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://local');
    state.requests.push(`${req.method} ${u.pathname}`);
    state.authSeen.push(String(req.headers.authorization || req.headers['private-token'] || ''));
    if (/\.git\//.test(u.pathname)) { gitHttp(req, res, u); return; }
    const p = kind === 'gitlab' ? u.pathname.replace(/^\/api\/v4/, '') : u.pathname;
    Promise.resolve((kind === 'gitlab' ? gitlab : github)(req, res, p, u)).catch((e) => json(res, 500, { message: e.message }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    url: base,
    repoUrl: `${base}/${project}.git`,
    bare,
    state,
    /* The content of a branch on the forge (what was really pushed). */
    branchFiles(branch) { try { return git(['ls-tree', '-r', '--name-only', branch], bare).split('\n').filter(Boolean); } catch { return null; } },
    branchLog(branch) { try { return git(['log', '--format=%s', `main..${branch}`], bare).split('\n').filter(Boolean); } catch { return []; } },
    close: () => new Promise((r) => { server.closeAllConnections(); server.close(() => { fs.rmSync(root, { recursive: true, force: true }); r(); }); }),
  };
}

module.exports = { startForge, parsePannes };
