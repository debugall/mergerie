'use strict';
/* THE RUN, AS pipeline.js SEES IT: `start`, `step`, `decide`, `finish`, `fail`.
   — `start` reads the command line, checks the .env and the machine, takes the lock, creates or reloads the
     state, reads the tickets of the form, and returns `{ inputs, outputs }`.
   — `step(key, fn, { round, outcomes })` runs one node: a node already finished on one of `outcomes` is skipped
     on resume and its outputs read back (inside a loop the round is part of the state key). It records start,
     end, outcome and outputs, and logs. `outcomes` lists what the caller handles (default `['fait']`): an outcome
     outside it (`echec`, a red verification with no arrow…) stops the run (status `erreur`, exit code 1); one in
     it lets the caller branch on `outputs.<key>.statut`.
   — `decide(key, value)` records the outcome of a condition (`oui` / `non`) and returns it.
   — `finish(status)` publishes the last review report when REVIEW_PUBLIER=fin, notifies, releases the lock
     and exits: `fini` → 0, `seuil` → 2. `fail(error)`: questions waiting → 3, anything else → 1.
   PIPELINE_TRACE (tests): `<node> <outcome>` per finished node, then `#fin <status>`. */
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const cfgModule = require('./config');
const etat = require('./etat');
const journal = require('./journal');
const cli = require('./cli');
const prealable = require('./prealable');
const git = require('./git');
const forge = require('./forge');
const jira = require('./jira');
const agent = require('./agent');
const commandes = require('./commandes');
const verificateurs = require('./verificateurs');
const crypto = require('node:crypto');
const { sendWebhook } = require('./notif');
const { t } = require('./textes');

const { log } = journal;
const EXIT = { fini: 0, seuil: 2, a_toi: 3, erreur: 1 };

const ctx = { run: null, args: null, ui: null, trigger: 'depart', form: [], step: null, ended: false };
const current = () => ctx;

class Pause extends Error { constructor(m) { super(m); this.code = 'PAUSE'; } }
class StepFailed extends Error { constructor(m) { super(m); this.code = 'STEP'; } }

function trace(line) {
  const file = process.env.PIPELINE_TRACE;
  if (file) { try { fs.appendFileSync(file, `${line}\n`); } catch { /* tests only */ } }
}
const save = () => { if (ctx.run) etat.save(ctx.run); };
const runPath = (...p) => path.join(etat.runDir(ctx.run.id), ...p);

/* ---------- Asking a person: the terminal, or the page ---------- */

// Text shown in the terminal: no control character from a question (an agent's, a report's) reaches it.
const plain = (s) => String(s == null ? '' : s).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, ' ');
function prompt(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => rl.question(`${plain(question)} `, (a) => { rl.close(); resolve(a.trim()); }));
}
async function askInTerminal(questions) {
  const answers = {};
  for (const q of questions) {
    process.stdout.write(`\n${plain(q.question)}\n${q.context ? `  ${plain(q.context)}\n` : ''}`);
    (q.options || []).forEach((o, i) => process.stdout.write(`  ${i + 1}. ${plain(o.label)}\n`));
    const a = await prompt(q.options ? t('ask.choose') : t('ask.free')); // eslint-disable-line no-await-in-loop
    const k = Number(a);
    answers[q.id] = q.options && Number.isInteger(k) && q.options[k - 1] ? q.options[k - 1].value : a;
  }
  return answers;
}
/* Answers are taken from `reponses.json` only when they carry the id drawn for THIS question set
   (`{ "id": "<id of questions.json>", "reponses": { … } }`): a file left before the question was asked — by an
   agent that wants to answer itself, or from an earlier run — is ignored and deleted. The id lives in the run's
   state (`attente_reponses`), so a resume expects the same one. */
function readAnswers(id) {
  const file = runPath('reponses.json');
  const v = etat.readJson(file);
  if (!v) return null;
  try { fs.unlinkSync(file); } catch { /* gone */ }
  if (!id || v.id !== id || !v.reponses || typeof v.reponses !== 'object' || Array.isArray(v.reponses)) { log(t('ask.wrong-id')); return null; }
  return v.reponses;
}
function waitForAnswers(id) {
  return new Promise((resolve) => {
    const tick = () => {
      if (fs.existsSync(runPath('reponses.json'))) { const v = readAnswers(id); if (v) { resolve(v); return; } }
      setTimeout(tick, 300);
    };
    tick();
  });
}
/* Questions of the agent, an approval, or missing fields of the form: `questions.json` (with its id), status
   `a_toi`, then the terminal, the page, or — with neither — exit code 3. `valid(answers)`: answers that fail it
   are not taken — the terminal asks again, the page's file is waited for again, a file dropped by hand makes the
   run stop again (3). `approval`: written in `questions.json`, so the page only accepts a yes or a no. */
async function ask(questions, { node = null, valid = () => true, approval = false } = {}) {
  const waiting = ctx.run.attente_reponses && ctx.run.attente_reponses.noeud === node ? ctx.run.attente_reponses : null;
  if (waiting) {
    const ready = readAnswers(waiting.id);
    if (ready && valid(ready)) return answered(ready);
    if (ready) log(t('ask.invalid'));
  } else {
    // A first ask: whatever answers lie there were not written for it.
    try { fs.unlinkSync(runPath('reponses.json')); } catch { /* none */ }
  }
  const id = waiting ? waiting.id : crypto.randomBytes(16).toString('hex');
  ctx.run.attente_reponses = { id, noeud: node };
  etat.writeJsonAtomic(runPath('questions.json'), { id, noeud: node, questions, ...(approval ? { approbation: true } : {}) });
  ctx.run.statut = 'a_toi';
  save();
  log(t('ask.waiting', { n: questions.length }));
  let answers = null;
  for (;;) {
    if (ctx.ui) answers = await waitForAnswers(id); // eslint-disable-line no-await-in-loop
    else if (process.stdin.isTTY) answers = await askInTerminal(questions); // eslint-disable-line no-await-in-loop
    else throw new Pause(t('ask.no-terminal', { id: ctx.run.id }));
    if (valid(answers)) break;
    log(t('ask.invalid'));
  }
  return answered(answers);
}
function answered(answers) {
  try { fs.unlinkSync(runPath('questions.json')); } catch { /* gone */ }
  delete ctx.run.attente_reponses;
  ctx.run.statut = 'en_cours';
  save();
  return answers;
}

/* ---------- start ---------- */

function help(form) {
  const fields = form.map((f) => `  --entree ${f.key}=…${f.required ? ` (${t('help.required')})` : ''}`).join('\n');
  process.stdout.write(`${t('help.text', { fields: fields || '  —' })}\n`);
}

async function readInputs(form, given) {
  const inputs = {};
  for (const f of form) {
    const raw = given[f.key];
    if (raw == null || raw === '') continue;
    inputs[f.key] = f.type === 'ticket' ? String(raw).trim().toUpperCase() : String(raw);
  }
  return inputs;
}
async function completeInputs(form, inputs) {
  const missing = form.filter((f) => f.required && (inputs[f.key] == null || inputs[f.key] === ''));
  if (!missing.length) return inputs;
  if (!process.stdin.isTTY) throw new Error(t('start.inputs-missing', { fields: missing.map((f) => f.key).join(', ') }));
  for (const f of missing) inputs[f.key] = await prompt(t('start.input-ask', { field: f.key })); // eslint-disable-line no-await-in-loop
  return readInputs(form, inputs);
}
async function readTickets(form, inputs) {
  const out = { ...inputs };
  for (const f of form.filter((x) => x.type === 'ticket' && inputs[x.key])) {
    try { out[f.key] = await jira.getIssue(inputs[f.key]); } catch (e) { // eslint-disable-line no-await-in-loop
      throw new Error(t('start.ticket-failed', { key: inputs[f.key], detail: e.message }));
    }
  }
  return out;
}

function onSignal(sig) {
  agent.stopCurrent('SIGTERM');
  commandes.stopCurrent('SIGTERM');
  if (ctx.run && !ctx.ended) {
    ctx.run.statut = 'erreur';
    ctx.run.erreur = t('run.interrupted', { signal: sig });
    ctx.run.fin = new Date().toISOString();
    save();
    log(ctx.run.erreur);
  }
  etat.unlock();
  process.exit(1);
}

async function start({ trigger = 'depart', form = [], jira: needsJira = false, verifiers: needsVerifiers = false } = {}) {
  ctx.trigger = trigger;
  ctx.form = form;
  const args = cli.parse(process.argv.slice(2));
  ctx.args = args;
  if (args.help) { help(form); process.exit(0); }
  if (args.errors.length) throw new Error(args.errors.join('\n'));
  const needs = needsJira || form.some((f) => f.type === 'ticket');
  const cfg = cfgModule.config;
  const problems = cfgModule.problems(cfg, { jira: needs });
  if (problems.length) throw Object.assign(new Error(`${t('config.title')}\n${problems.map((p) => `  - ${p}`).join('\n')}`), { code: 'CONFIG' });
  const checks = await prealable.check({ jira: needs });
  if (checks.length) throw Object.assign(new Error(`${t('check.title')}\n${checks.map((p) => `  - ${p}`).join('\n')}`), { code: 'CHECK' });
  // verificateurs.json, read once, before any agent runs; a malformed file stops here (lib/verificateurs.js).
  const frozen = needsVerifiers ? verificateurs.read() : null;
  if (args.verify) { process.stdout.write(`${t('check.ok')}\n`); process.exit(0); }

  etat.lock();
  process.on('exit', () => etat.unlock());
  process.on('SIGINT', () => onSignal('SIGINT'));
  process.on('SIGTERM', () => onSignal('SIGTERM'));

  if (args.ui) {
    // eslint-disable-next-line global-require
    ctx.ui = await require('../ui/serveur').startUi({ form });
  }
  let run;
  if (args.resume) {
    run = etat.findForResume(args.resume);
    if (!run) throw new Error(t('resume.not-found', { what: args.resume }));
    if (run.statut === 'fini') throw new Error(t('resume.finished', { id: run.id }));
    if (frozen && run.verificateurs_sha && run.verificateurs_sha !== frozen.sha) throw new Error(t('verify.changed', { file: verificateurs.FILE, id: run.id }));
    run.statut = 'en_cours';
    run.erreur = null;
    run.fin = null;
  } else {
    const given = { ...args.inputs };
    const first = form.find((f) => f.type === 'ticket') || form[0];
    if (args.positional.length && first) given[first.key] = args.positional[0];
    let inputs = await readInputs(form, given);
    // The page completes what the command line gave: a field given with --entree stays, unless the page changes it.
    if (ctx.ui && form.some((f) => f.required && !inputs[f.key])) inputs = await readInputs(form, { ...given, ...(await ctx.ui.waitForLaunch()) });
    inputs = await completeInputs(form, inputs);
    const withTickets = await readTickets(form, inputs);
    const firstTicket = form.find((f) => f.type === 'ticket' && withTickets[f.key]);
    run = etat.create(etat.newId(firstTicket ? withTickets[firstTicket.key].key : null), { inputs: withTickets });
  }
  if (frozen) { ctx.verifiers = frozen.verifiers; run.verificateurs_sha = run.verificateurs_sha || frozen.sha; }
  ctx.run = run;
  journal.open(runPath('journal.log'));
  if (ctx.ui) ctx.ui.attach(run.id);
  git.prepareAskpass(etat.runDir(run.id), forge.gitUser);
  log(t(args.resume ? 'run.resumed' : 'run.started', { id: run.id }));
  if (!run.noeuds[trigger]) {
    run.noeuds[trigger] = { etat: 'fait', issue: 'fait', debut: run.debut, fin: run.debut, sorties: {} };
    trace(`${trigger} fait`);
  }
  save();
  const outputs = {};
  return { inputs: run.entrees, outputs };
}

/* ---------- step, decide ---------- */

const stateKey = (key, round) => (round == null ? key : `${key}#${round}`);

function common(node, round) {
  return { statut: node.issue, lien: node.lien || '', duree: node.duree || 0, tour: round == null ? 1 : round + 1 };
}

async function step(key, fn, { round = null, outcomes = null, onFailure = false } = {}) {
  const run = ctx.run;
  const sk = stateKey(key, round);
  // What the caller branches on; `onFailure` (a hand-written pipeline.js of the first version) adds `echec`.
  const accepted = outcomes || (onFailure ? ['fait', 'echec'] : ['fait']);
  const done = run.noeuds[sk];
  if (done && done.etat !== 'en_cours' && done.issue && accepted.includes(done.issue)) {
    log(t('step.skipped', { key: sk }));
    return { ...(done.sorties || {}), ...common(done, round) };
  }
  const node = { ...(done || {}), etat: 'en_cours', reprise: !!done, debut: new Date().toISOString(), fin: null };
  run.noeuds[sk] = node;
  run.courant = key;
  save();
  log(t('step.begin', { key: sk }));
  ctx.step = { key, stateKey: sk, round, node };
  let result;
  try {
    result = await fn();
  } catch (e) {
    if (e instanceof Pause) throw e;
    result = { issue: 'echec', reason: e.message };
  } finally {
    ctx.step = null;
  }
  const issue = result && typeof result.issue === 'string' && /^[a-z_]+$/.test(result.issue) ? result.issue : 'echec';
  const goesOn = accepted.includes(issue);
  node.etat = goesOn && issue !== 'echec' ? 'fait' : 'echec';
  node.issue = issue;
  node.fin = new Date().toISOString();
  node.duree = Math.round((Date.parse(node.fin) - Date.parse(node.debut)) / 1000);
  node.lien = (result && result.link) || node.lien || '';
  node.sorties = (result && result.outputs) || {};
  node.raison = issue === 'fait' || (goesOn && !(result && result.reason)) ? null : journal.mask((result && result.reason) || issue);
  delete node.attente;
  delete node.reprise;
  save();
  trace(`${key} ${issue}`);
  if (issue === 'fait') log(t('step.done', { key: sk }));
  else if (goesOn && !node.raison) log(t('step.outcome', { key: sk, issue }));
  else log(t('step.failed', { key: sk, reason: node.raison }));
  if (!goesOn) throw new StepFailed(t('run.step-failed', { key, reason: node.raison }));
  return { ...node.sorties, ...common(node, round) };
}

function decide(key, value, { round = null } = {}) {
  const sk = stateKey(key, round);
  const issue = value ? 'oui' : 'non';
  if (!ctx.run.noeuds[sk]) {
    const now = new Date().toISOString();
    ctx.run.noeuds[sk] = { etat: 'fait', issue, debut: now, fin: now, sorties: {} };
    save();
    trace(`${key} ${issue}`);
  }
  log(t('decide', { key: sk, issue }));
  return !!value;
}

/* ---------- finish, fail ---------- */

async function publishReports() {
  const last = ctx.run.derniers_rapports || {};
  for (const [key, r] of Object.entries(last)) {
    for (const p of r.perimetre || []) {
      if (!p.mr_iid) continue;
      try { await forge.comment(p.projet, p.mr_iid, r.rapport, { marker: key }); } catch (e) { log(t('review.publish-failed', { detail: e.message })); } // eslint-disable-line no-await-in-loop
    }
  }
}
function mrLines() {
  const urls = new Set();
  for (const n of Object.values(ctx.run.noeuds)) for (const p of (n.sorties && n.sorties.perimetre) || []) if (p.mr_url) urls.add(p.mr_url);
  return [...urls];
}
function exitWith(code) {
  ctx.ended = true;
  etat.unlock();
  const done = () => process.stdout.write('', () => process.exit(code));
  if (ctx.ui && process.stdout.isTTY) { log(t('ui.still-open', { url: ctx.ui.url })); return; }
  if (ctx.ui) ctx.ui.close(done); else done();
}
async function end(status, message) {
  const run = ctx.run;
  run.statut = status;
  run.fin = new Date().toISOString();
  run.courant = null;
  if (message) run.erreur = journal.mask(message);
  save();
  trace(`#fin ${status}`);
  const summary = [t(`finish.${status}`, { id: run.id }), ...(message ? [journal.mask(message)] : []), ...mrLines().map((u) => `  ${u}`), ...(run.notifications || []).map((n) => `  ${n}`)];
  for (const l of summary) log(l);
  await sendWebhook(summary.join('\n'));
}

async function finish(status = 'fini') {
  if (cfgModule.config.reviewPublish === 'fin') await publishReports();
  await end(status === 'seuil' ? 'seuil' : 'fini');
  exitWith(EXIT[ctx.run.statut]);
}

async function fail(e) {
  const message = journal.mask((e && e.message) || String(e));
  if (e && e.code === 'PAUSE' && ctx.run) {
    ctx.run.statut = 'a_toi';
    save();
    trace('#fin a_toi');
    log(message);
    exitWith(EXIT.a_toi);
    return;
  }
  if (!ctx.run) {
    process.stderr.write(`${message}\n`);
    etat.unlock();
    process.exitCode = 1;
    if (ctx.ui) ctx.ui.close(() => process.exit(1)); else process.stderr.write('', () => process.exit(1));
    return;
  }
  await end('erreur', message);
  exitWith(EXIT.erreur);
}

module.exports = { start, step, decide, finish, fail, current, ask, Pause, runPath: (...p) => runPath(...p) };
