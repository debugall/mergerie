'use strict';
/* REVIEW. For each repository of the perimeter that has a merge request: the diff `origin/<base>...<branch>`
   (cut beyond 200 000 characters, and the prompt says so), the rules of `regles/review.md`, the diff and the
   merge request title framed as data, and the format instruction with a nonce drawn for the pass. The agent
   runs READ-ONLY in the clone. It ends its report with a VERDICT block; without a readable block the note is
   looked for in the text; without any note, the outcome is `echec` (the raw report stays in etat/<id>/agent/).
   A review that wrote in the clone it should only read: its changes are thrown away, never committed.
   Outputs: rapport (20 000 characters at most), note (the lowest), bloquants, majeurs, mineurs, perimetre. */
const fs = require('node:fs');
const path = require('node:path');
const cfgModule = require('../lib/config');
const git = require('../lib/git');
const forge = require('../lib/forge');
const etat = require('../lib/etat');
const verdict = require('../lib/verdict');
const { runAgent } = require('../lib/agent');
const { untrusted, withPreamble } = require('../lib/donnees');
const { nonce } = require('../lib/blocs');
const { current } = require('../lib/deroule');
const { log, mask } = require('../lib/journal');
const { t } = require('../lib/textes');

const DIFF_MAX = 200000;
const REPORT_MAX = 20000;
const rules = () => { try { return fs.readFileSync(path.join(cfgModule.ROOT, 'regles', 'review.md'), 'utf8').trim(); } catch { return ''; } };
const cap = (s, n) => (String(s).length > n ? `${String(s).slice(0, n)}\n[…]` : String(s));

async function reviewOne(step, p) {
  const repo = cfgModule.config.repos.find((r) => r.name === p.depot) || { name: p.depot, dir: p.dossier };
  const dir = git.absDir(repo);
  if (!(await git.isClean(dir))) await git.discardChanges(dir);
  await git.checkout(dir, p.head);
  const start = await git.head(dir);
  let diff = await git.diff(dir, p.base, p.head);
  const cut = diff.length > DIFF_MAX;
  if (cut) diff = diff.slice(0, DIFF_MAX);
  const n = nonce();
  const prompt = withPreamble([
    rules(),
    cut ? t('review.diff-cut', { max: DIFF_MAX }) : '',
    untrusted(`diff ${p.projet}`, diff),
    untrusted(`merge request title ${p.projet}`, p.titre || p.head),
  ].filter(Boolean).join('\n\n')) + verdict.instruction(n);
  const res = await runAgent({ flavor: 'read', cwd: dir, prompt, promptDir: path.join(etat.runDir(current().run.id), 'prompts') });
  const round = step.round == null ? 1 : step.round + 1;
  fs.writeFileSync(path.join(etat.runDir(current().run.id), 'agent', `${step.key}-${round}-${repo.name}.md`), mask(`${res.output}${res.error ? `\n\n--- stderr ---\n${res.error}` : ''}`));
  // Read-only: whatever the agent wrote in its folder is thrown away, never committed nor pushed. A nested
  // repository is refused first; a cleanup that fails is an error of its own, never swallowed.
  let drift = null;
  try { git.refuseNested(dir); } catch (e) { drift = e; }
  if (drift || !(await git.isClean(dir))) {
    if (!drift) log(t('review.drift', { repo: repo.name }));
    let cleanup = null;
    try { await git.resetTo(dir, start); } catch (x) { cleanup = new Error(t('code.cleanup-failed', { detail: mask(x.message) })); }
    if (drift) throw drift;
    if (cleanup) throw cleanup;
  }
  if (res.timedOut) throw new Error(t('agent.timeout', { seconds: cfgModule.config.agentTimeoutS }));
  if (res.code !== 0) throw new Error(t('agent.exit', { code: res.code, detail: mask(String(res.error || res.output).trim()).slice(-300) }));
  const v = verdict.parse(res.output, n);
  if (!v) throw new Error(t('review.no-verdict'));
  if (v.fromText) log(t('review.note-from-text', { note: v.note }));
  return { p, v, repo };
}

async function review({ perimeter }) {
  const { step, run } = current();
  const withMr = (perimeter || []).filter((p) => p.mr_iid);
  if (!withMr.length) throw new Error(t('review.no-mr'));
  const results = [];
  for (const p of withMr) results.push(await reviewOne(step, p)); // eslint-disable-line no-await-in-loop
  const round = step.round == null ? 1 : step.round + 1;
  const rapport = cap(mask(results.map((r) => (results.length > 1 ? `## ${r.p.projet}\n\n${r.v.report}` : r.v.report)).join('\n\n')), REPORT_MAX);
  const totals = results.reduce((a, r) => { const c = verdict.counts(r.v.findings); return { bloquants: a.bloquants + c.bloquants, majeurs: a.majeurs + c.majeurs, mineurs: a.mineurs + c.mineurs }; }, { bloquants: 0, majeurs: 0, mineurs: 0 });
  const note = Math.min(...results.map((r) => r.v.note));
  fs.writeFileSync(path.join(etat.runDir(run.id), 'rapports', `${step.key}-${round}.md`), mask(rapport));
  run.derniers_rapports = { ...(run.derniers_rapports || {}), [step.key]: { rapport, perimetre: withMr } };
  if (cfgModule.config.reviewPublish === 'chaque') {
    for (const p of withMr) await forge.comment(p.projet, p.mr_iid, rapport, { marker: step.key }); // eslint-disable-line no-await-in-loop
  }
  log(t('review.note', { note, bloquants: totals.bloquants, majeurs: totals.majeurs, mineurs: totals.mineurs }));
  return { issue: 'fait', outputs: { rapport, note, ...totals, perimetre: perimeter }, link: (withMr[0] || {}).mr_url || '' };
}

module.exports = review;
