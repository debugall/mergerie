'use strict';
/* Calls to the forge and to Jira (Node's own fetch). The serialized body is masked (FORGE_TOKEN, JIRA_TOKEN →
   ***) before it is sent. An error quotes the body of the answer (300 characters at
   most, masked); 401/403 get a dedicated message naming the variables to fix. */
const { mask } = require('./journal');
const { t } = require('./textes');

async function request(url, { method = 'GET', headers = {}, body, service, authVars }) {
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: { Accept: 'application/json', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
      // Every body that leaves — a comment, a title, a Jira text — is masked here, in one place.
      body: body !== undefined ? mask(JSON.stringify(body)) : undefined,
    });
  } catch (e) {
    throw Object.assign(new Error(mask(t('http.unreachable', { service, url: url.split('?')[0], detail: e.cause ? e.cause.message || e.cause.code : e.message }))), { code: 'NETWORK' });
  }
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw Object.assign(new Error(mask(t('http.auth', { service, status: res.status, vars: authVars }))), { status: res.status, code: 'AUTH' });
    }
    const detail = data && Array.isArray(data.errorMessages) && data.errorMessages.length ? data.errorMessages.join(' ; ') : text;
    throw Object.assign(new Error(mask(t('http.failed', { service, method, status: res.status, detail: mask(String(detail || '')).slice(0, 300) }))), { status: res.status, data });
  }
  return data;
}

module.exports = { request };
