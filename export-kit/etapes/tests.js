'use strict';
/* TESTS: an agent pass on each branch of the perimeter that writes the tests of what was coded — or, when tests
   already cover it, says which in a COUVERT block at the pass's nonce (`par: <path>` per test, `raison: …`), changing
   nothing. A cited path must be safe (relative, no `..`, no `.git`) and exist in the branch's last commit.
   Reached again from a red verification (its arrow back here), the prompt carries the failure: fix the tests.
   Outcomes: `ecrits` (tests written in a repository: committed and pushed), `couvert` (every repository covered),
   `echec` (the agent failed, wrote nothing and named no covering test, or named one that is not there).
   Outputs: perimetre (every repository), perimetre_tests (those where tests were written), fichiers, couvert_par. */
const { untrusted, withPreamble } = require('../lib/donnees');
const { nonce, extract } = require('../lib/blocs');
const git = require('../lib/git');
const { current } = require('../lib/deroule');
const { log, mask } = require('../lib/journal');
const { t } = require('../lib/textes');
const { workOnBranches, outcome, rules } = require('./coder');

const redOf = (failures) => (failures || []).find((f) => f && f.verdict && f.verdict.ok === false) || null;

/* A path cited by the agent, or null when it is not one we read: relative, no `..`, no `.git`, no control char. */
function safePath(raw) {
  const s = String(raw || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!s || s.startsWith('/') || /^[A-Za-z]:/.test(s) || /[\u0000-\u001f]/.test(s)) return null;
  const parts = s.split('/');
  if (parts.some((x) => x === '..' || /^\.git$/i.test(x))) return null;
  return parts.filter((x) => x && x !== '.').join('/') || null;
}

/* The COUVERT block: `{ par: [paths], raison }`, or `{ refus }` — or null without a block. */
function readCovered(text, n) {
  const { block } = extract(text, 'COUVERT', n);
  if (block == null) return null;
  const par = [...String(block).matchAll(/^\s*par\s*:\s*(.+)$/gmi)].map((m) => m[1].trim());
  const raison = mask(((String(block).match(/^\s*raison\s*:\s*(.+)$/mi) || [])[1] || '').trim()).slice(0, 1000);
  if (!par.length) return { refus: t('tests.covered-empty') };
  const paths = [];
  for (const p of par.slice(0, 10)) {
    // « <repository>:<path> » is accepted too: the repository is this one.
    const i = p.indexOf(':');
    const s = safePath(i > 0 && !/^[A-Za-z]:/.test(p) ? p.slice(i + 1) : p);
    if (!s) return { refus: t('tests.covered-unsafe', { path: mask(p).slice(0, 200) }) };
    paths.push(s);
  }
  return { par: paths, raison };
}

async function writeTests({ perimeter, expected = '', failures = [] } = {}) {
  const { step } = current();
  const red = redOf(failures);
  const n = nonce();
  const v = red ? red.verdict : null;
  const basePrompt = withPreamble([
    rules('tests.md'),
    String(expected || '').trim() ? `${t('tests.expected')}\n\n${String(expected).trim()}` : '',
    v ? `${t('tests.fix', { name: v.verificateur || '?', command: v.commande || '?' })}\n\n${untrusted(`output of ${v.verificateur || 'verifier'}`, mask(v.extrait_log || '')) || t('diag.no-output')}` : '',
  ].filter(Boolean).join('\n\n')) + `\n\n---\n${t('prompt.covered', { nonce: n })}`;
  const covered = new Map();
  const { r, summary, written } = await workOnBranches({
    perimeter,
    basePrompt,
    message: t('tests.commit', { key: step.key }),
    nothing: async ({ output, dir, p }) => {
      const c = readCovered(output, n);
      if (!c) throw new Error(t('tests.nothing'));
      if (c.refus) throw new Error(c.refus);
      for (const f of c.par) {
        const there = await git.run(['cat-file', '-e', `HEAD:${f}`], { cwd: dir, allowFail: true }); // eslint-disable-line no-await-in-loop
        if (there.code !== 0) throw new Error(t('tests.covered-missing', { path: f, repo: p.depot }));
      }
      covered.set(p.depot, c);
      log(t('tests.covered', { repo: p.depot, paths: c.par.join(', ') }));
      return { ...p };
    },
  });
  const o = outcome(r, summary);
  const perimetre = o.outputs.perimetre;
  const issue = o.issue !== 'fait' ? 'echec' : (written.size ? 'ecrits' : 'couvert');
  const couvertPar = [...covered.entries()].map(([depot, c]) => `${depot}: ${c.par.join(', ')}${c.raison ? ` — ${c.raison}` : ''}`).join('\n');
  return {
    issue,
    ...(o.reason ? { reason: o.reason } : {}),
    outputs: {
      perimetre,
      perimetre_tests: perimetre.filter((p) => written.has(p.depot)),
      fichiers: [],
      couvert_par: couvertPar,
      resume: o.outputs.resume,
    },
    link: o.link,
  };
}

module.exports = writeTests;
module.exports.readCovered = readCovered;
module.exports.safePath = safePath;
