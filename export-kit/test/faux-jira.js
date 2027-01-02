'use strict';
/* A FAKE JIRA for the tests (REST API v3, reduced to what the program calls), plus the notification webhook
   (`POST /webhook`). Failures with `panne` (FAUX_JIRA_PANNE), `name` or `name@n`:
     401                 every call is refused
     ticket-404          the ticket does not exist
     transition-absente  the target status is not among the transitions
     commentaire-500     commenting answers 500
     webhook-500         the webhook answers 500 */
const http = require('node:http');
const { parsePannes } = require('./fausse-forge');

const adf = (text) => ({ type: 'doc', version: 1, content: text.split('\n').map((l) => ({ type: 'paragraph', content: l ? [{ type: 'text', text: l }] : [] })) });

async function startJira({ email, token, panne = '', issues = {} }) {
  const pannes = parsePannes(panne);
  const counts = {};
  const hit = (name) => { counts[name] = (counts[name] || 0) + 1; return pannes[name] && counts[name] >= pannes[name]; };
  const state = { transitions: [], comments: [], webhooks: [], reads: 0 };
  const expected = email ? `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}` : `Bearer ${token}`;
  const json = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(body === undefined ? '' : JSON.stringify(body)); };
  const readBody = (req) => new Promise((r) => { let s = ''; req.on('data', (d) => { s += d; }); req.on('end', () => { try { r(s ? JSON.parse(s) : {}); } catch { r({}); } }); });
  const TRANSITIONS = [{ id: '11', name: 'Démarrer', to: { name: 'En cours' } }, { id: '21', name: 'Passer en revue', to: { name: 'En review' } }, { id: '31', name: 'Terminer', to: { name: 'Terminé' } }];

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://local');
    if (u.pathname === '/webhook' && req.method === 'POST') {
      const b = await readBody(req);
      state.webhooks.push(b.text);
      if (hit('webhook-500')) { json(res, 500, { error: 'boom' }); return; }
      json(res, 200, { ok: true });
      return;
    }
    if (String(req.headers.authorization || '') !== expected || pannes['401']) { json(res, 401, { errorMessages: ['Unauthorized'] }); return; }
    if (u.pathname === '/rest/api/3/myself') { json(res, 200, { accountId: 'abc', displayName: 'Robot' }); return; }
    const m = u.pathname.match(/^\/rest\/api\/3\/issue\/([^/]+)(\/transitions|\/comment)?$/);
    if (!m) { json(res, 404, { errorMessages: ['not found'] }); return; }
    const key = decodeURIComponent(m[1]).toUpperCase();
    const issue = issues[key];
    if (!issue || (!m[2] && hit('ticket-404'))) { json(res, 404, { errorMessages: ['Issue does not exist or you do not have permission to see it.'] }); return; }
    if (!m[2]) {
      state.reads += 1;
      json(res, 200, { key, fields: { summary: issue.summary, description: adf(issue.description || ''), status: { name: 'En cours' }, issuetype: { name: 'Story' }, comment: { comments: (issue.comments || []).map((c) => ({ author: { displayName: 'Alice' }, body: adf(c) })) } } });
      return;
    }
    if (m[2] === '/transitions' && req.method === 'GET') { json(res, 200, { transitions: pannes['transition-absente'] ? TRANSITIONS.slice(0, 1) : TRANSITIONS }); return; }
    if (m[2] === '/transitions' && req.method === 'POST') {
      const b = await readBody(req);
      const tr = TRANSITIONS.find((x) => x.id === (b.transition || {}).id);
      if (!tr) { json(res, 400, { errorMessages: ['Transition is not valid'] }); return; }
      state.transitions.push({ key, to: tr.to.name });
      json(res, 204);
      return;
    }
    if (m[2] === '/comment' && req.method === 'POST') {
      if (hit('commentaire-500')) { json(res, 500, { errorMessages: ['boom'] }); return; }
      const b = await readBody(req);
      state.comments.push({ key, body: b.body });
      json(res, 201, { id: String(state.comments.length) });
      return;
    }
    json(res, 404, { errorMessages: ['not found'] });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  return { url, webhook: `${url}/webhook`, state, close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) };
}

module.exports = { startJira, adf };
