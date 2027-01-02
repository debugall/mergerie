'use strict';
/* THE LOCAL PAGE (`--ui`). Listens on 127.0.0.1, on a free port. Refuses any request whose Host header is not
   `127.0.0.1:<port>` or `localhost:<port>` (a web page elsewhere cannot reach it through a DNS trick). Every API
   call — GET /api/etat too: it shows the run and its log — needs the token drawn at start, given in the opened
   URL (`#<token>`) and sent back as the `X-Jeton` header, compared in constant time. The page and the graph carry
   nothing of the run and are served without it.
     GET  /              the page            GET /graphe.svg    the graph
     GET  /api/etat      etat.json, the waiting questions, the last twenty lines of the log
     POST /api/lancer    { entrees }: starts the run
     POST /api/repondre  { id, reponses }: answers the waiting questions (`id`: the one of questions.json), or an
                         approval (`decision`: oui | non only), written to reponses.json with that id */
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const etat = require('../lib/etat');
const journal = require('../lib/journal');
const { t } = require('../lib/textes');

const DIR = __dirname;
/* Constant-time comparison of the X-Jeton header with the token. */
function tokenOk(given, token) {
  const a = Buffer.from(String(given || ''));
  const b = Buffer.from(token);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const MAX_BODY = 100000;

function openBrowser(url) {
  const cmd = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  try { spawn(cmd[0], cmd[1], { stdio: 'ignore', detached: true }).unref(); } catch { /* the URL is printed anyway */ }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let s = '';
    req.on('data', (d) => { s += d; if (s.length > MAX_BODY) { reject(new Error('too large')); req.destroy(); } });
    req.on('end', () => { try { resolve(s ? JSON.parse(s) : {}); } catch (e) { reject(e); } });
  });
}

function startUi({ form = [] } = {}) {
  const token = crypto.randomBytes(16).toString('hex');
  let runId = null;
  let launch = null;
  const launched = new Promise((resolve) => { launch = resolve; });
  let launchedOnce = false;

  const send = (res, status, body, type = 'application/json; charset=utf-8') => {
    res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
  };

  const server = http.createServer(async (req, res) => {
    const port = server.address().port;
    if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(String(req.headers.host || ''))) { send(res, 403, { error: 'host' }); return; }
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    if (url.pathname.startsWith('/api/') && !tokenOk(req.headers['x-jeton'], token)) { send(res, 403, { error: t('ui.token') }); return; }
    try {
      if (req.method === 'GET' && url.pathname === '/') { send(res, 200, fs.readFileSync(path.join(DIR, 'index.html')), 'text/html; charset=utf-8'); return; }
      if (req.method === 'GET' && url.pathname === '/graphe.svg') { send(res, 200, fs.readFileSync(path.join(DIR, 'graphe.svg')), 'image/svg+xml'); return; }
      if (req.method === 'GET' && url.pathname === '/api/etat') {
        const run = runId ? etat.load(runId) : null;
        const q = runId ? etat.readJson(path.join(etat.runDir(runId), 'questions.json')) : null;
        const textes = etat.readJson(path.join(DIR, '..', 'lib', 'textes.json'), {});
        send(res, 200, {
          etat: run, questions: q, formulaire: form, lance: launchedOnce || !!runId,
          journal: runId ? journal.tail(path.join(etat.runDir(runId), 'journal.log'), 20) : [],
          textes: Object.fromEntries(Object.entries(textes).filter(([k]) => k.startsWith('page.'))),
        });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/lancer') {
        if (launchedOnce || runId) { send(res, 409, { error: t('ui.already') }); return; }
        const body = await readBody(req);
        launchedOnce = true;
        launch((body && body.entrees) || {});
        send(res, 200, { ok: true });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/repondre') {
        if (!runId || !fs.existsSync(path.join(etat.runDir(runId), 'questions.json'))) { send(res, 409, { error: t('ui.no-question') }); return; }
        const body = await readBody(req);
        const waiting = etat.readJson(path.join(etat.runDir(runId), 'questions.json'), {}) || {};
        const answers = body && body.reponses && typeof body.reponses === 'object' && !Array.isArray(body.reponses) ? body.reponses : {};
        // An approval takes a yes or a no, nothing else (the program checks it again when it reads the file).
        // The id of the waiting questions: an answer written for another question set is refused.
        if (!waiting.id || !body || body.id !== waiting.id) { send(res, 400, { error: t('ui.answer-invalid') }); return; }
        if (waiting.approbation && !(typeof answers.decision === 'string' && ['oui', 'non'].includes(answers.decision))) { send(res, 400, { error: t('ui.answer-invalid') }); return; }
        const kept = waiting.approbation
          ? { decision: String(answers.decision), commentaire: String(answers.commentaire || '').slice(0, 2000) }
          : Object.fromEntries(Object.entries(answers).slice(0, 20).map(([k, v]) => [String(k).slice(0, 40), String(v == null ? '' : v).slice(0, 4000)]));
        etat.writeJsonAtomic(path.join(etat.runDir(runId), 'reponses.json'), { id: waiting.id, reponses: kept });
        send(res, 200, { ok: true });
        return;
      }
      send(res, 404, { error: 'not found' });
    } catch (e) {
      send(res, 400, { error: journal.mask(e.message) });
    }
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const url = `http://127.0.0.1:${server.address().port}/#${token}`;
      journal.log(t('ui.open', { url }));
      if (process.stdout.isTTY) openBrowser(url);
      resolve({
        url,
        token,
        waitForLaunch: () => launched,
        attach(id) { runId = id; },
        close(cb) { server.close(() => cb && cb()); server.closeAllConnections(); },
      });
    });
  });
}

module.exports = { startUi };
