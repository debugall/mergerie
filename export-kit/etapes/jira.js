'use strict';
/* JIRA: `read` a ticket, move it to a `status` (JIRA_STATUT_FIN; empty → the step is skipped, and the log says
   so), `comment` on it (ADF, one paragraph per line). Outcomes: `fait`, `echec` (the reachable statuses are
   listed when the target one is not). */
const jira = require('../lib/jira');
const { log } = require('../lib/journal');
const { t } = require('../lib/textes');

const keyOf = (k) => String(k || '').trim().toUpperCase();

async function read({ key }) {
  const ticket = await jira.getIssue(keyOf(key));
  return { issue: 'fait', outputs: { ticket }, link: ticket.url };
}

async function status({ key, status: target }) {
  const k = keyOf(key);
  if (!String(target || '').trim()) { log(t('jira.status-skipped')); return { issue: 'fait', outputs: {} }; }
  if (!k) throw new Error(t('jira.no-key'));
  await jira.transition(k, target);
  log(t('jira.status-done', { key: k, status: target }));
  return { issue: 'fait', outputs: {} };
}

async function comment({ key, text }) {
  const k = keyOf(key);
  if (!k) throw new Error(t('jira.no-key'));
  await jira.comment(k, text);
  log(t('jira.commented', { key: k }));
  return { issue: 'fait', outputs: {} };
}

module.exports = { read, status, comment };
