'use strict';
/* Jira client (REST API v3) and the ADF → text converter. Authentication: JIRA_EMAIL set → `Basic email:token`
   (Jira Cloud); empty → `Bearer token` (Jira Data Center). A description already in text (Data Center) is taken
   as is. */
const cfgModule = require('./config');
const { request } = require('./http');
const { t } = require('./textes');

function auth() {
  const c = cfgModule.config;
  return c.jiraEmail ? `Basic ${Buffer.from(`${c.jiraEmail}:${c.jiraToken}`).toString('base64')}` : `Bearer ${c.jiraToken}`;
}
const call = (method, p, body) => request(`${cfgModule.config.jiraUrl}${p}`, {
  method, body, service: 'Jira', authVars: 'JIRA_URL, JIRA_EMAIL, JIRA_TOKEN', headers: { Authorization: auth() },
});

/* ---------- ADF → text (kept from the tested original, reduced to plain text) ---------- */

function marks(text, list) {
  let s = text;
  for (const m of list || []) {
    if (m.type === 'code') s = `\`${s}\``;
    // External content: only http(s) and mailto links are kept.
    else if (m.type === 'link' && m.attrs && /^(https?:|mailto:)/i.test(String(m.attrs.href || ''))) s = `${s} (${m.attrs.href})`;
  }
  return s;
}
function inline(nodes) {
  return (nodes || []).map((n) => {
    if (n.type === 'text') return marks(n.text || '', n.marks);
    if (n.type === 'hardBreak') return '\n';
    if (n.type === 'mention') return `@${(n.attrs && (n.attrs.text || n.attrs.displayName)) || ''}`.replace(/^@@/, '@');
    if (n.type === 'emoji') return (n.attrs && (n.attrs.text || n.attrs.shortName)) || '';
    if (n.type === 'inlineCard' && n.attrs && n.attrs.url) return n.attrs.url;
    return n.content ? inline(n.content) : (n.text || '');
  }).join('');
}
const INLINE = new Set(['text', 'hardBreak', 'mention', 'emoji', 'inlineCard']);
function block(node, depth = 0) {
  if (!node) return '';
  const kids = node.content || [];
  switch (node.type) {
    case 'doc': return kids.map((k) => block(k, depth)).filter((s) => s !== '').join('\n\n');
    case 'paragraph': return inline(kids);
    case 'heading': return `${'#'.repeat(Math.min(6, (node.attrs && node.attrs.level) || 1))} ${inline(kids)}`;
    case 'blockquote': return kids.map((k) => block(k, depth)).join('\n\n').split('\n').map((l) => `> ${l}`).join('\n');
    case 'bulletList':
    case 'orderedList':
      return kids.map((li, i) => {
        const lines = (li.content || []).map((k) => block(k, depth + 1)).join('\n').split('\n');
        const head = `${'  '.repeat(depth)}${node.type === 'orderedList' ? `${i + 1}.` : '-'} ${lines.shift() || ''}`;
        return [head, ...lines.map((l) => `${'  '.repeat(depth + 1)}${l}`)].join('\n');
      }).join('\n');
    case 'listItem': return kids.map((k) => block(k, depth)).join('\n');
    case 'codeBlock': return `\`\`\`${(node.attrs && node.attrs.language) || ''}\n${inline(kids)}\n\`\`\``;
    case 'rule': return '---';
    default:
      // An unknown node gives its text: nothing is lost.
      if (!kids.length) return node.text || '';
      if (kids.every((k) => INLINE.has(k.type))) return inline(kids);
      return kids.map((k) => (INLINE.has(k.type) ? inline([k]) : block(k, depth))).filter((s) => s !== '').join('\n\n');
  }
}
function adfToText(adf) {
  if (adf == null) return '';
  if (typeof adf === 'string') return adf.trim();
  try { return block(adf).replace(/\n{3,}/g, '\n\n').trim(); } catch { return ''; }
}
/* Plain text → minimal ADF: one paragraph per line (Jira v3 requires ADF to create a comment). */
function textToAdf(text) {
  const lines = String(text || '').split('\n');
  return { type: 'doc', version: 1, content: lines.map((l) => (l ? { type: 'paragraph', content: [{ type: 'text', text: l }] } : { type: 'paragraph', content: [] })) };
}

/* ---------- Calls ---------- */

const myself = () => call('GET', '/rest/api/3/myself');

/* → { key, summary, context, url }. `context` = summary + description + the ten last comments, as text. */
async function getIssue(key) {
  const d = await call('GET', `/rest/api/3/issue/${encodeURIComponent(key)}?fields=summary,description,status,issuetype,comment`);
  const f = (d && d.fields) || {};
  const summary = String(f.summary || '');
  const description = adfToText(f.description);
  const comments = ((f.comment && f.comment.comments) || []).slice(-10).map((c) => {
    const who = (c.author && c.author.displayName) || '';
    return `${who ? `${who} : ` : ''}${adfToText(c.body)}`;
  }).filter((x) => x.trim());
  const context = [summary, description, comments.length ? `${t('jira.comments')}\n${comments.map((c) => `- ${c}`).join('\n')}` : ''].filter(Boolean).join('\n\n');
  return { key: d.key || key, summary, context, url: `${cfgModule.config.jiraUrl}/browse/${d.key || key}` };
}

// Case and accents do not matter: « En révision » equals « en revision ».
const fold = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();

/* Finds the transition whose name or target status equals `target`, and applies it. Not found: throws, listing
   the reachable statuses. */
async function transition(key, target) {
  const d = await call('GET', `/rest/api/3/issue/${encodeURIComponent(key)}/transitions`);
  const list = (d && d.transitions) || [];
  const wanted = fold(target);
  const tr = list.find((x) => fold(x.name) === wanted || fold(x.to && x.to.name) === wanted);
  if (!tr) {
    const possible = [...new Set(list.map((x) => (x.to && x.to.name) || x.name).filter(Boolean))].join(', ');
    throw Object.assign(new Error(t('jira.transition-missing', { status: target, key, possible: possible || '—' })), { code: 'TRANSITION' });
  }
  await call('POST', `/rest/api/3/issue/${encodeURIComponent(key)}/transitions`, { transition: { id: tr.id } });
  return tr;
}
const comment = (key, text) => call('POST', `/rest/api/3/issue/${encodeURIComponent(key)}/comment`, { body: textToAdf(text) });

module.exports = { myself, getIssue, transition, comment, adfToText, textToAdf, fold };
