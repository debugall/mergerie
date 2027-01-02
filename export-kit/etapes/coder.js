'use strict';
/* CODING. `fresh` (a new change): for each repository of the .env, clone or fetch, create the work branch
   `ai/<ticket key>` from `origin/<base>`, run the agent with the rules of `regles/codage.md` and the node's
   prompt, then — the program, never the agent — `git add -A`, commit, push, and open the merge request.
   `followUp` (the review's feedback): same repositories and branches as the node it follows, a new agent call
   in the same clone with `regles/retours.md`, then commit and push; the merge request already exists.
   Outcomes: `fait`, or `echec` (non-zero exit code, time limit, nothing changed, push refused).
   ONE REPOSITORY FAILING DOES NOT STOP THE OTHERS: each is tried, its failure logged with its name; the step then ends
   `echec` with the repositories that made it as its perimeter, so an arrow on `echec` carries on with them. */
const fs = require('node:fs');
const path = require('node:path');
const cfgModule = require('../lib/config');
const git = require('../lib/git');
const forge = require('../lib/forge');
const { runAgent } = require('../lib/agent');
const { untrusted, withPreamble } = require('../lib/donnees');
const questionsLib = require('../lib/questions');
const { nonce } = require('../lib/blocs');
const { current, ask, Pause } = require('../lib/deroule');
const { log, mask } = require('../lib/journal');
const { t } = require('../lib/textes');

const SUMMARY_MAX = 8000;
const rules = (name) => { try { return fs.readFileSync(path.join(cfgModule.ROOT, 'regles', name), 'utf8').trim(); } catch { return ''; } };
const cap = (s, n) => (String(s).length > n ? `${String(s).slice(0, n)}\n[…]` : String(s));

function branchName(ticket, runId, suffix = '') {
  const base = String((ticket && ticket.key) || runId).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return `ai/${base}${suffix}`;
}
const titleOf = (ticket, branch) => (ticket && ticket.key ? `${ticket.key} ${ticket.summary || ''}`.trim() : branch);

/* The prompt of a new change, in this order: the general rules, the node's prompt, the ticket (its key in
   clear, its summary and context framed as data) when the prompt does not already cite the key. */
function freshPrompt(nodePrompt, ticket) {
  const parts = [rules('codage.md'), String(nodePrompt || '').trim()];
  if (ticket && ticket.key && !String(nodePrompt || '').includes(ticket.key)) {
    const said = [...new Set([ticket.summary, ticket.context].map((x) => String(x || '').trim()))].filter(Boolean);
    parts.push(`${ticket.key}${said.length ? `\n\n${untrusted(`ticket ${ticket.key}`, said.join('\n\n'))}` : ''}`);
  }
  return withPreamble(parts.filter(Boolean).join('\n\n'));
}

function saveOutput(step, repo, pass, text) {
  const { run } = current();
  const dir = path.join(require('../lib/etat').runDir(run.id), 'agent');
  fs.mkdirSync(dir, { recursive: true });
  const name = `${step.key}-${step.round == null ? 1 : step.round + 1}-${repo.name}${pass > 1 ? `-${pass}` : ''}.md`;
  fs.writeFileSync(path.join(dir, name), mask(text));
}

/* A failed pass leaves nothing behind: the work tree back to `start` from the program's repository. The pass's
   error is rethrown; a cleanup that fails too is said with it, never swallowed. */
async function undo(dir, start, e) {
  try { await git.resetTo(dir, start); } catch (x) { throw new Error(`${e.message} ${t('code.cleanup-failed', { detail: mask(x.message) })}`); }
  throw e;
}

/* One agent pass in a clone, with the question rounds when allowed (two at most). */
async function agentPasses({ step, repo, dir, basePrompt, allowQuestions, start }) {
  const node = step.node;
  let extra = '';
  let pass = 0;
  let rounds = 0;
  const pending = node.attente && node.attente.depot === repo.name ? node.attente : null;
  if (pending) {
    // Resumed while questions were waiting: their answers come first (reponses.json, the terminal or the page).
    rounds = pending.rounds;
    const answers = await ask(pending.questions, { node: step.key });
    extra = `\n\n${questionsLib.answersInstruction(pending.questions, answers)}`;
  }
  for (;;) {
    pass += 1;
    const n = nonce();
    const prompt = `${basePrompt}${allowQuestions ? questionsLib.instruction(n) : ''}${extra}`;
    const res = await runAgent({ flavor: 'write', cwd: dir, prompt, promptDir: path.join(require('../lib/etat').runDir(current().run.id), 'prompts') }); // eslint-disable-line no-await-in-loop
    saveOutput(step, repo, pass, `${res.output}${res.error ? `\n\n--- stderr ---\n${res.error}` : ''}`);
    try {
      git.refuseNested(dir);
      if (res.timedOut) throw new Error(t('agent.timeout', { seconds: cfgModule.config.agentTimeoutS }));
      if (res.code !== 0) throw new Error(t('agent.exit', { code: res.code, detail: mask(String(res.error || res.output).trim()).slice(-300) }));
    } catch (e) {
      await undo(dir, start, e);
    }
    const qs = allowQuestions ? questionsLib.parse(res.output, n) : null;
    if (!qs) { delete node.attente; return res.output; }
    rounds += 1;
    if (rounds > 2) throw new Error(t('code.too-many-questions'));
    node.attente = { depot: repo.name, questions: qs, rounds };
    const answers = await ask(qs, { node: step.key }); // eslint-disable-line no-await-in-loop
    extra = `\n\n${questionsLib.answersInstruction(qs, answers)}`;
  }
}

/* The outcome of a step over several repositories: `fait` when all made it, `echec` otherwise — with the perimeter
   of those that did, and every failure named. Waiting for answers (`Pause`) is never a failure: it goes up as is. */
async function eachRepo(repos, fn) {
  const perimetre = [];
  const failures = [];
  for (const repo of repos) {
    try {
      perimetre.push(await fn(repo)); // eslint-disable-line no-await-in-loop
    } catch (e) {
      if (e instanceof Pause) throw e;
      const reason = mask(e.message);
      log(t('code.repo-failed', { repo: repo.name, reason }));
      failures.push(`${repo.name}: ${reason}`);
    }
  }
  return { perimetre, failures };
}
const outcome = ({ perimetre, failures }, summary) => ({
  issue: failures.length ? 'echec' : 'fait',
  ...(failures.length ? { reason: failures.join(' · ') } : {}),
  outputs: { perimetre, resume: cap(mask(summary), SUMMARY_MAX) },
  link: (perimetre.find((p) => p.mr_url) || {}).mr_url || '',
});

function recordRepo(entry) {
  const { run } = current();
  run.depots = (run.depots || []).filter((d) => d.nom !== entry.depot);
  run.depots.push({ nom: entry.depot, dossier: entry.dossier, base: entry.base, branche: entry.head, commit: entry.head_sha, mr: entry.mr_iid ? { iid: entry.mr_iid, url: entry.mr_url, brouillon: entry.brouillon } : null });
}

async function openMr({ entry, ticket, summary, draft }) {
  const existing = await forge.findMr(entry.projet, { source: entry.head });
  if (existing) { log(t('mr.reused', { url: existing.url })); return existing; }
  const description = [ticket && ticket.url ? `${ticket.key} : ${ticket.url}` : '', cap(mask(summary), 4000)].filter(Boolean).join('\n\n');
  const mr = await forge.createMr(entry.projet, { source: entry.head, target: entry.base, title: titleOf(ticket, entry.head), description, draft });
  log(t('mr.created', { url: mr.url }));
  return mr;
}

async function fresh({ prompt, ticket = null, push = true, mr = 'non', questions = false, commitMessage = '', branchSuffix = '' }) {
  const { step, run } = current();
  const cfg = cfgModule.config;
  const resumed = !!step.node.reprise;
  const branch = branchName(ticket, run.id, branchSuffix);
  const basePrompt = freshPrompt(prompt, ticket);
  const allowQuestions = !!questions && cfg.agentQuestions;
  const mustPush = push || mr !== 'non';
  const done = [];
  let summary = '';
  const r = await eachRepo(cfg.repos, async (repo) => {
    const projet = forge.projectFromUrl(repo.url);
    log(t('code.repo', { repo: repo.name, project: projet }));
    const dir = await git.ensureClone(repo); // eslint-disable-line no-await-in-loop
    const base = repo.base || await forge.defaultBranch(projet); // eslint-disable-line no-await-in-loop
    if (!(await git.isClean(dir))) { // eslint-disable-line no-await-in-loop
      if (!resumed) throw new Error(t('code.not-clean', { dir: repo.dir }));
      await git.discardChanges(dir); // eslint-disable-line no-await-in-loop
    }
    // Already pushed by an earlier run of the same ticket: carry on from it rather than rewrite it.
    const remote = (await git.run(['rev-parse', '--verify', '-q', `origin/${branch}`], { cwd: dir, allowFail: true })).code === 0; // eslint-disable-line no-await-in-loop
    await git.checkoutNew(dir, branch, remote ? branch : base); // eslint-disable-line no-await-in-loop
    const start = await git.head(dir); // eslint-disable-line no-await-in-loop
    const output = await agentPasses({ step, repo, dir, basePrompt, allowQuestions, start }); // eslint-disable-line no-await-in-loop
    summary = summary || output.trim();
    const message = mask(commitMessage || titleOf(ticket, branch)).split('\n')[0].slice(0, 72);
    const sha = await git.commitAll(dir, message); // eslint-disable-line no-await-in-loop
    if (!sha) throw new Error(t('code.nothing'));
    if (mustPush) { await git.push(dir, sha, branch, start); log(t('code.pushed', { branch })); } // eslint-disable-line no-await-in-loop
    const entry = { depot: repo.name, projet, dossier: repo.dir, base, head: branch, head_sha: sha };
    if (mr === 'brouillon' || mr === 'ouverte') {
      const m = await openMr({ entry, ticket, summary: output, draft: mr === 'brouillon' }); // eslint-disable-line no-await-in-loop
      Object.assign(entry, { mr_iid: m.iid, mr_url: m.url, brouillon: m.draft, titre: m.title });
    }
    recordRepo(entry);
    done.push(entry);
    step.node.sorties = { perimetre: done }; // partial progress, visible on the page
    return entry;
  });
  return outcome(r, summary);
}

/* A NEW AGENT PASS ON THE BRANCHES OF A PERIMETER (the review's feedback, a diagnostic, the tests): for each
   repository, its branch checked out at the last head this run pushed (`run.depots`, updated at each pass; the
   perimeter may be older), never at whatever the branch holds locally; then the agent, then — the program — commit
   and push. `nothing({ output, dir, p, repo })`: what a pass that changed nothing gives (an entry to keep, or it
   throws); absent, « the agent changed nothing » is a failure. Returns the outcome of `eachRepo`, the summary, and
   which repositories got a commit (`written`). */
async function workOnBranches({ perimeter, basePrompt, message, nothing = null }) {
  const { step } = current();
  const cfg = cfgModule.config;
  let summary = '';
  const written = new Set();
  if (!(perimeter || []).length) throw new Error(t('code.no-perimeter'));
  const repoOf = (p) => cfg.repos.find((x) => x.name === p.depot) || { name: p.depot, dir: p.dossier };
  const r = await eachRepo((perimeter || []).map((p) => ({ ...repoOf(p), p })), async (repo) => {
    const { p } = repo;
    const dir = git.absDir(repo);
    if (!(await git.isClean(dir))) await git.discardChanges(dir); // eslint-disable-line no-await-in-loop
    await git.checkout(dir, p.head); // eslint-disable-line no-await-in-loop
    const known = lastHead(p);
    if (known) await git.resetTo(dir, known); // eslint-disable-line no-await-in-loop
    const start = await git.head(dir); // eslint-disable-line no-await-in-loop
    const output = await agentPasses({ step, repo, dir, basePrompt, allowQuestions: false, start }); // eslint-disable-line no-await-in-loop
    summary = summary || output.trim();
    const sha = await git.commitAll(dir, mask(message).split('\n')[0].slice(0, 72)); // eslint-disable-line no-await-in-loop
    if (!sha) {
      const kept = nothing ? await nothing({ output, dir, p, repo, start }) : null; // eslint-disable-line no-await-in-loop
      if (!kept) throw new Error(t('code.nothing'));
      return kept;
    }
    await git.push(dir, sha, p.head, start); // eslint-disable-line no-await-in-loop
    log(t('code.pushed', { branch: p.head }));
    const entry = { ...p, head_sha: sha };
    recordRepo(entry);
    written.add(p.depot);
    return entry;
  });
  return { r, summary, written };
}
/* The last head this run pushed for the repository of `p`, or the perimeter's. */
function lastHead(p) {
  const known = ((current().run.depots || []).find((d) => d.nom === p.depot) || {}).commit || p.head_sha;
  return /^[0-9a-f]{40,64}$/.test(String(known || '')) ? known : null;
}

async function followUp({ perimeter, prompt }) {
  const { step } = current();
  const basePrompt = withPreamble([rules('retours.md'), String(prompt || '').trim()].filter(Boolean).join('\n\n'));
  const { r, summary } = await workOnBranches({ perimeter, basePrompt, message: t('code.followup-commit', { key: step.key }) });
  return outcome(r, summary);
}

module.exports = { fresh, followUp, freshPrompt, branchName, openMr, titleOf, workOnBranches, lastHead, eachRepo, outcome, rules, cap };
