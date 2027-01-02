'use strict';
/* Configuration: the `.env` file of this folder, then the environment. A variable already set in the
   environment wins over the file (a CI sets its own). `config` is frozen; `number(name, fallback)` reads a
   tunable constant of the graph (see the top of pipeline.js). */
const fs = require('node:fs');
const path = require('node:path');
const { t } = require('./textes');

const ROOT = path.join(__dirname, '..');
const AGENTS = ['claude', 'copilot'];
const PUBLISH = ['non', 'fin', 'chaque'];

function loadEnvFile(file = path.join(ROOT, '.env')) {
  if (!fs.existsSync(file)) return;
  const before = { ...process.env };
  process.loadEnvFile(file);
  Object.assign(process.env, before);
}

/* Split AGENT_ARGS like a shell would, quotes included, without ever running a shell. */
function splitArgs(s) {
  const out = [];
  let cur = '';
  let quote = null;
  let has = false;
  for (const c of String(s || '')) {
    if (quote) { if (c === quote) quote = null; else cur += c; continue; }
    if (c === '"' || c === "'") { quote = c; has = true; continue; }
    if (/\s/.test(c)) { if (has || cur) out.push(cur); cur = ''; has = false; continue; }
    cur += c;
  }
  if (has || cur) out.push(cur);
  return out;
}

const clean = (v) => String(v == null ? '' : v).trim();

/* The repositories: DEPOT_1_URL, DEPOT_2_URL… up to the first gap. */
function reposFrom(env) {
  const repos = [];
  for (let n = 1; clean(env[`DEPOT_${n}_URL`]); n += 1) {
    repos.push({ name: `DEPOT_${n}`, index: n, url: clean(env[`DEPOT_${n}_URL`]), base: clean(env[`DEPOT_${n}_BRANCHE_BASE`]), dir: `travail/depot-${n}` });
  }
  return repos;
}

function build(env = process.env) {
  const agent = clean(env.AGENT).toLowerCase();
  return Object.freeze({
    forgeUrl: clean(env.FORGE_URL).replace(/\/+$/, ''),
    forgeToken: clean(env.FORGE_TOKEN),
    repos: Object.freeze(reposFrom(env)),
    jiraUrl: clean(env.JIRA_URL).replace(/\/+$/, ''),
    jiraEmail: clean(env.JIRA_EMAIL),
    jiraToken: clean(env.JIRA_TOKEN),
    jiraStatutFin: clean(env.JIRA_STATUT_FIN),
    agent,
    agentCmd: clean(env.AGENT_CMD) || agent,
    agentArgs: Object.freeze(splitArgs(env.AGENT_ARGS)),
    agentTimeoutS: Number(clean(env.AGENT_DELAI_S)) > 0 ? Number(clean(env.AGENT_DELAI_S)) : 1800,
    agentQuestions: clean(env.AGENT_QUESTIONS) !== '0',
    gitAuthorName: clean(env.GIT_AUTEUR_NOM),
    gitAuthorEmail: clean(env.GIT_AUTEUR_EMAIL),
    reviewPublish: PUBLISH.includes(clean(env.REVIEW_PUBLIER)) ? clean(env.REVIEW_PUBLIER) : 'fin',
    notifWebhook: clean(env.NOTIF_WEBHOOK),
  });
}

/* Every problem at once, never only the first: the person fills the .env in one go. */
function problems(cfg, { jira = false } = {}, env = process.env) {
  const missing = [];
  if (!cfg.forgeToken) missing.push('FORGE_TOKEN');
  if (!cfg.repos.length) missing.push('DEPOT_1_URL');
  if (!cfg.agent) missing.push('AGENT');
  if (jira) {
    if (!cfg.jiraUrl) missing.push('JIRA_URL');
    if (!cfg.jiraToken) missing.push('JIRA_TOKEN');
  }
  const out = missing.map((name) => t('config.missing', { name }));
  if (cfg.agent && !AGENTS.includes(cfg.agent)) out.push(t('config.agent-invalid', { value: cfg.agent, allowed: AGENTS.join(', ') }));
  if (clean(env.REVIEW_PUBLIER) && !PUBLISH.includes(clean(env.REVIEW_PUBLIER))) out.push(t('config.publish-invalid', { value: clean(env.REVIEW_PUBLIER), allowed: PUBLISH.join(', ') }));
  return out;
}

loadEnvFile();
let config = build();
/* Tests (and `--reprendre` after editing the .env) rebuild the frozen object from the environment. */
function reload(env = process.env) { config = build(env); module.exports.config = config; return config; }

/* A tunable constant: `ASSEZ_SEUIL=7` in the .env overrides the value drawn in the graph. */
function number(name, fallback) {
  const raw = clean(process.env[name]);
  if (!raw) return fallback;
  const n = Number(raw.replace(',', '.'));
  if (!Number.isFinite(n)) throw new Error(t('config.number-invalid', { name, value: raw }));
  return n;
}

module.exports = { config, number, build, problems, reload, splitArgs, loadEnvFile, ROOT, AGENTS };
