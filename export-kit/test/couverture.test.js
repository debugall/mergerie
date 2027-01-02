'use strict';
/* THE COVERAGE NET. Every outcome of every step of pipeline.json must be taken by at least one path of
   chemins.test.js — and each path checks, when it runs, that the real trace is the expected one. An outcome
   may escape only for a stated reason: its step type declares it impossible (`impossible` in
   test/scenarios/<type>.js), or it is listed with its reason in test/non-prouve.json (also in README.md).
   A step added by hand to pipeline.js without its path fails here. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PATHS } = require('./chemins.test');

const ROOT = path.join(__dirname, '..');
const graph = JSON.parse(fs.readFileSync(path.join(ROOT, 'pipeline.json'), 'utf8'));
const notProven = JSON.parse(fs.readFileSync(path.join(__dirname, 'non-prouve.json'), 'utf8'));
const scenario = (n) => {
  const f = path.join(__dirname, 'scenarios', `${n.type}.js`);
  return fs.existsSync(f) ? require(f) : null; // eslint-disable-line global-require, import/no-dynamic-require
};
/* The outcomes of a step: those its type declares in its scenario (condition: oui / non; trigger: fait). */
function outcomes(n) {
  if (n.type === 'condition') return ['oui', 'non'];
  if (/^declencheur\./.test(n.type)) return ['fait'];
  const s = scenario(n);
  return s ? [...new Set((s.cas || []).map((c) => c.issue))] : ['fait', 'echec'];
}
/* `quand`: the step parameters an impossible case is restricted to. */
const applies = (c, n) => !c.quand || Object.entries(c.quand).every(([k, v]) => ((n.params || {})[k]) === v);
function impossible(n, issue) {
  const c = (((scenario(n) || {}).cas) || []).find((x) => x.issue === issue && x.impossible && applies(x, n));
  return c ? c.impossible : null;
}

test('every outcome of every step is taken by a path, or its reason is written', () => {
  const taken = new Set(PATHS.flatMap((p) => p.attendu.trace));
  const missing = [];
  for (const n of graph.noeuds) {
    for (const issue of outcomes(n)) {
      if (taken.has(`${n.cle} ${issue}`)) continue;
      if (impossible(n, issue)) continue;
      if (notProven.some((x) => x.noeud === n.cle && x.issue === issue && String(x.raison || '').trim())) continue;
      missing.push(`${n.cle} ${issue}`);
    }
  }
  assert.deepEqual(missing, [], 'outcomes taken by no path and listed nowhere');
});

test('every end of the run is taken: fini, and seuil when the graph has a bounded loop', () => {
  const ends = new Set(PATHS.flatMap((p) => p.attendu.trace.filter((l) => l.startsWith('#fin '))));
  assert.ok(ends.has('#fin fini'), 'a path ends well');
  if (graph.fleches.some((f) => f.max != null && !f.epuisee)) assert.ok(ends.has('#fin seuil'), 'a path reaches the bound of a loop');
  if (graph.noeuds.some((n) => !/^declencheur\./.test(n.type) && n.type !== 'condition')) assert.ok(ends.has('#fin erreur'), 'a path ends in error');
});

test('no path is listed twice, and every path names its checks', () => {
  const names = PATHS.map((p) => p.nom);
  assert.equal(new Set(names).size, names.length);
  for (const p of PATHS) assert.ok(p.attendu && Number.isInteger(p.attendu.exit) && Array.isArray(p.attendu.trace), p.nom);
});

test('the not-proven list names steps of the graph', () => {
  const keys = new Set(graph.noeuds.map((n) => n.cle));
  for (const x of notProven) assert.ok(keys.has(x.noeud), x.noeud);
});
