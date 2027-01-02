'use strict';
/* GitHub client: only what the steps call. REST with `Authorization: Bearer`, API version 2022-11-28. A draft
   pull request is `draft: true`; marking it ready exists only in GraphQL (`markPullRequestReadyForReview`).
   A project is `owner/repo`. FORGE_URL is the API base: https://api.github.com, or https://host/api/v3 for
   GitHub Enterprise (GraphQL then lives at https://host/api/graphql). */
const cfgModule = require('./config');
const { request } = require('./http');
const { mask } = require('./journal');

const kind = 'github';
const gitUser = 'x-access-token';

const apiBase = () => cfgModule.config.forgeUrl || 'https://api.github.com';
const headers = () => ({ Authorization: `Bearer ${cfgModule.config.forgeToken}`, 'X-GitHub-Api-Version': '2022-11-28', Accept: 'application/vnd.github+json' });
const call = (method, p, body) => request(`${apiBase()}${p}`, { method, body, service: 'GitHub', authVars: 'FORGE_TOKEN', headers: headers() });
function graphqlUrl() {
  const base = apiBase();
  if (/\/api\/v3$/.test(base)) return base.replace(/\/api\/v3$/, '/api/graphql');
  return `${base}/graphql`;
}
async function graphql(query, variables) {
  const d = await request(graphqlUrl(), { method: 'POST', body: { query, variables }, service: 'GitHub', authVars: 'FORGE_TOKEN', headers: headers() });
  if (d && Array.isArray(d.errors) && d.errors.length) throw new Error(`GitHub GraphQL: ${mask(d.errors.map((e) => e.message).join(' ; ')).slice(0, 300)}`);
  return d && d.data;
}

function projectFromUrl(url) {
  const u = new URL(url);
  return decodeURIComponent(u.pathname).replace(/^\/+/, '').replace(/\.git$/, '').replace(/\/+$/, '');
}

const identity = () => call('GET', '/user');
async function defaultBranch(project) { return (await call('GET', `/repos/${project}`)).default_branch; }
const toMr = (p) => p && ({ iid: p.number, url: p.html_url, title: p.title, draft: p.draft === true, nodeId: p.node_id });

async function findMr(project, { source }) {
  const owner = project.split('/')[0];
  const list = await call('GET', `/repos/${project}/pulls?state=open&head=${encodeURIComponent(`${owner}:${source}`)}`);
  return Array.isArray(list) && list.length ? toMr(list[0]) : null;
}
async function createMr(project, { source, target, title, description, draft }) {
  return toMr(await call('POST', `/repos/${project}/pulls`, { head: source, base: target, title, body: description, ...(draft ? { draft: true } : {}) }));
}
async function markReady(project, iid) {
  const pr = toMr(await call('GET', `/repos/${project}/pulls/${iid}`));
  if (!pr.draft) return pr;
  await graphql('mutation($id:ID!){ markPullRequestReadyForReview(input:{pullRequestId:$id}){ pullRequest { isDraft } } }', { id: pr.nodeId });
  return { ...pr, draft: false };
}
async function comment(project, iid, text, { marker }) {
  const tag = `<!-- pipeline:${marker} -->`;
  const body = `${tag}\n${text}`;
  const list = await call('GET', `/repos/${project}/issues/${iid}/comments?per_page=100`);
  const mine = (Array.isArray(list) ? list : []).find((c) => String(c.body || '').startsWith(tag));
  if (mine) return call('PATCH', `/repos/${project}/issues/comments/${mine.id}`, { body });
  return call('POST', `/repos/${project}/issues/${iid}/comments`, { body });
}

module.exports = { kind, gitUser, projectFromUrl, identity, defaultBranch, findMr, createMr, markReady, comment };
