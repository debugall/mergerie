'use strict';
/* GitLab client: only what the steps call. API v4, `PRIVATE-TOKEN` header. A draft is a title prefixed with
   `Draft: `; marking it ready removes the prefix. A project is its path (`group/sub/project`), encoded. */
const cfgModule = require('./config');
const { request } = require('./http');

const kind = 'gitlab';
const gitUser = 'oauth2';
const DRAFT = /^\s*(\[draft\]|\(draft\)|draft:|wip:)\s*/i;

function apiBase() {
  const url = cfgModule.config.forgeUrl || 'https://gitlab.com';
  return /\/api\/v4$/.test(url) ? url : `${url}/api/v4`;
}
const call = (method, p, body) => request(`${apiBase()}${p}`, {
  method, body, service: 'GitLab', authVars: 'FORGE_TOKEN', headers: { 'PRIVATE-TOKEN': cfgModule.config.forgeToken },
});
const enc = (project) => encodeURIComponent(project);

/* `https://host/group/sub/project.git` → `group/sub/project`. */
function projectFromUrl(url) {
  const u = new URL(url);
  return decodeURIComponent(u.pathname).replace(/^\/+/, '').replace(/\.git$/, '').replace(/\/+$/, '');
}

const identity = () => call('GET', '/user');
async function defaultBranch(project) { return (await call('GET', `/projects/${enc(project)}`)).default_branch; }
const toMr = (m) => m && ({ iid: m.iid, url: m.web_url, title: m.title, draft: m.draft === true || m.work_in_progress === true || DRAFT.test(String(m.title || '')) });

async function findMr(project, { source }) {
  const list = await call('GET', `/projects/${enc(project)}/merge_requests?state=opened&source_branch=${encodeURIComponent(source)}`);
  return Array.isArray(list) && list.length ? toMr(list[0]) : null;
}
async function createMr(project, { source, target, title, description, draft }) {
  const clean = String(title).replace(DRAFT, '');
  return toMr(await call('POST', `/projects/${enc(project)}/merge_requests`, {
    source_branch: source, target_branch: target, title: draft ? `Draft: ${clean}` : clean, description,
  }));
}
async function markReady(project, iid) {
  const m = await call('GET', `/projects/${enc(project)}/merge_requests/${iid}`);
  if (!toMr(m).draft) return toMr(m);
  return toMr(await call('PUT', `/projects/${enc(project)}/merge_requests/${iid}`, { title: String(m.title).replace(DRAFT, '') }));
}
/* Creates the comment, or updates the one that carries this marker (an invisible HTML line at its top). */
async function comment(project, iid, text, { marker }) {
  const tag = `<!-- pipeline:${marker} -->`;
  const body = `${tag}\n${text}`;
  const notes = await call('GET', `/projects/${enc(project)}/merge_requests/${iid}/notes?per_page=100`);
  const mine = (Array.isArray(notes) ? notes : []).find((n) => String(n.body || '').startsWith(tag));
  if (mine) return call('PUT', `/projects/${enc(project)}/merge_requests/${iid}/notes/${mine.id}`, { body });
  return call('POST', `/projects/${enc(project)}/merge_requests/${iid}/notes`, { body });
}

module.exports = { kind, gitUser, projectFromUrl, identity, defaultBranch, findMr, createMr, markReady, comment };
