'use strict';
/* Checks run before any action, right after the configuration: Node version, git, the agent binary, the forge
   token, the Jira token when Jira is needed. Each failure names what to fix. Returns the list of problems. */
const cfgModule = require('./config');
const agent = require('./agent');
const git = require('./git');
const forge = require('./forge');
const jira = require('./jira');
const { mask } = require('./journal');
const { t } = require('./textes');

function nodeOk(v = process.versions.node) {
  const [maj, min] = v.split('.').map(Number);
  return maj > 22 || (maj === 22 && min >= 9);
}

async function check({ jira: needsJira = false } = {}) {
  const cfg = cfgModule.config;
  const problems = [];
  if (!nodeOk()) problems.push(t('check.node', { version: process.versions.node }));
  if (!(await git.version())) problems.push(t('check.git'));
  const v = await agent.version();
  if (!v.ok) problems.push(v.error === 'ENOENT' ? t('check.agent-missing', { cmd: cfg.agentCmd }) : t('check.agent-failed', { cmd: cfg.agentCmd, detail: mask(v.error || v.output || '') }));
  try { await forge.identity(); } catch (e) { problems.push(t('check.forge', { detail: e.message })); }
  if (needsJira) { try { await jira.myself(); } catch (e) { problems.push(t('check.jira', { detail: e.message })); } }
  return problems;
}

module.exports = { check, nodeOk };
