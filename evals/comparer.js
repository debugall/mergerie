'use strict';
/* `npm run eval:comparer -- <A> <B> [--evals a,b] [--agent claude] [--modele défaut]` : deux mesures de l'historique
 * (`evals/historique/`), par étiquette ou par commit, évaluation par évaluation et agent par agent.
 *
 * LE VERDICT EST PRUDENT, parce que les cas sont peu nombreux et que le modèle varie d'un run à l'autre :
 *   - « non mesuré » : un côté n'a aucun run complet (un run avec un cas non mesuré ne compte pas) ;
 *   - « non comparable » : les deux côtés n'ont pas joué les mêmes cas ;
 *   - « pire » dès que B a plus de verdicts interdits par run que A — un bloquant laissé passer ne se compense pas ;
 *   - « mieux » / « pire » seulement si les plages de scores des runs ne se recouvrent pas, avec au moins deux runs
 *     de chaque côté ; sinon « indistinguable » (ou « à confirmer » avec un seul run d'un côté).
 * Le coût se compare en dollars quand le backend a annoncé le coût de tous les appels des deux côtés, sinon en tokens
 * estimés, et le dit. Les cas qui ont bougé d'un côté à l'autre sont listés : c'est là qu'il faut regarder. */
const path = require('node:path');
const historique = require('./commun/historique');

class Usage extends Error {}

function lireArgs(argv) {
  const o = { a: null, b: null, evals: null, agent: null, modele: null, historique: historique.DOSSIER, json: false, entreModeles: false };
  const pos = [];
  for (let i = 0; i < argv.length; i += 1) {
    const x = argv[i];
    const v = () => { if (i + 1 >= argv.length) throw new Usage(`${x} attend une valeur`); i += 1; return argv[i]; };
    if (x === '--evals') o.evals = v().split(',').map((s) => s.trim()).filter(Boolean);
    else if (x === '--agent') o.agent = v();
    else if (x === '--modele') o.modele = v();
    else if (x === '--historique') o.historique = path.resolve(v());
    else if (x === '--json') o.json = true;
    else if (x === '--entre-modeles') o.entreModeles = true;
    else if (x.startsWith('--')) throw new Usage(`option inconnue : ${x}`);
    else pos.push(x);
  }
  if (pos.length !== 2) throw new Usage('usage : npm run eval:comparer -- <A> <B> [--evals a,b] [--agent x] [--modele y] [--entre-modeles] [--json]');
  [o.a, o.b] = pos;
  return o;
}

/** Une ligne appartient-elle à la mesure `cle` ? Son étiquette, ou son commit (préfixe de 7 caractères au moins). */
const de = (cle) => (l) => l.etiquette === cle || (cle.length >= 7 && l.commit && (l.commit.startsWith(cle) || cle.startsWith(l.commit)));
const complet = (l) => l.score && l.code !== 2 && (!l.non_mesures || l.non_mesures.n === 0);
const frac = (c) => (c && c.sur ? c.n / c.sur : null);
const moyenne = (xs) => { const v = xs.filter((x) => x != null); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };

/** Le résumé d'un côté : ses runs complets, leurs scores, rappel, propres, interdits, instabilité, coût. */
function cote(lignes) {
  const runs = lignes.filter(complet);
  const scores = runs.map((l) => frac(l.score));
  const parCas = {};
  for (const l of runs) for (const [c, parts] of Object.entries(l.par_cas || {})) (parCas[c] = parCas[c] || []).push(...parts);
  const instables = Object.entries(parCas).filter(([, p]) => new Set(p.map((x) => (x == null ? 'x' : x.toFixed(3)))).size > 1).map(([c]) => c).sort();
  const dollars = runs.length && runs.every((l) => l.cout && l.cout.cout_usd != null && l.cout.annonces === l.cout.appels);
  return {
    runs: runs.length, incomplets: lignes.length - runs.length,
    scores, min: scores.length ? Math.min(...scores) : null, max: scores.length ? Math.max(...scores) : null, moyenne: moyenne(scores),
    rappel: moyenne(runs.map((l) => frac(l.rappel))), propres: moyenne(runs.map((l) => frac(l.propres))),
    bruit: moyenne(runs.map((l) => l.bruit)), interdits: moyenne(runs.map((l) => l.interdits)),
    instables, parCas: Object.fromEntries(Object.entries(parCas).map(([c, p]) => [c, moyenne(p)])),
    cas: runs.length ? [...(runs[0].cas || [])].sort().join(',') : null,
    cout: dollars ? { unite: '$', valeur: moyenne(runs.map((l) => l.cout.cout_usd)) } : { unite: 'tokens estimés', valeur: moyenne(runs.map((l) => l.cout && l.cout.tokens_estimes)) },
    duree_ms: moyenne(runs.map((l) => l.cout && l.cout.duree_ms)),
    commits: [...new Set(lignes.map((l) => `${l.commit || '?'}${l.modifie ? '+modifié' : ''}`))],
  };
}

/** Le verdict entre deux côtés. */
function verdict(A, B) {
  if (!A.runs || !B.runs) return { verdict: 'non mesuré', raison: `${!A.runs ? 'A' : 'B'} n’a aucun run complet` };
  if (A.cas !== B.cas) return { verdict: 'non comparable', raison: 'les deux côtés n’ont pas joué les mêmes cas' };
  if ((B.interdits || 0) > (A.interdits || 0)) return { verdict: 'pire', raison: `plus de verdicts interdits par run (${A.interdits} → ${B.interdits})` };
  const disjoint = B.min > A.max ? 'mieux' : (B.max < A.min ? 'pire' : null);
  if (A.runs < 2 || B.runs < 2) return { verdict: disjoint ? `${disjoint} (à confirmer)` : 'indistinguable', raison: 'moins de deux runs d’un côté : la variabilité n’est pas mesurée' };
  if (disjoint) return { verdict: disjoint, raison: 'les plages de scores des runs ne se recouvrent pas' };
  if ((B.interdits || 0) < (A.interdits || 0)) return { verdict: 'indistinguable', raison: `moins de verdicts interdits (${A.interdits} → ${B.interdits}), scores qui se recouvrent` };
  return { verdict: 'indistinguable', raison: 'les plages de scores des runs se recouvrent' };
}

/** Les cas dont la part juste a bougé d'un côté à l'autre. */
function casQuiBougent(A, B) {
  return Object.keys({ ...A.parCas, ...B.parCas }).sort()
    .map((c) => ({ cas: c, a: A.parCas[c], b: B.parCas[c] }))
    .filter((x) => x.a != null && x.b != null && Math.abs(x.a - x.b) > 1e-9);
}

/** La comparaison complète, en données. */
function comparer(lignes, o) {
  const garde = (l) => (!o.evals || o.evals.includes(l.evaluation)) && (!o.agent || l.agent === o.agent) && (!o.modele || l.modele === o.modele);
  const a = lignes.filter((l) => garde(l) && de(o.a)(l));
  const b = lignes.filter((l) => garde(l) && de(o.b)(l));
  /* `--entre-modeles` : deux étiquettes qui ont mesuré DEUX MODÈLES (deux LLM locaux, Claude contre Copilot) se comparent
     évaluation par évaluation, quel que soit l'agent. Chaque côté ne doit porter qu'un agent et un modèle par évaluation,
     sinon le mélange se dit « non comparable ». */
  if (o.entreModeles) {
    return [...new Set([...a, ...b].map((l) => l.evaluation))].sort().map((evaluation) => {
      const du = (ls) => ls.filter((l) => l.evaluation === evaluation);
      const qui = (ls) => [...new Set(du(ls).filter((l) => l.agent).map((l) => `${l.agent} · ${l.modele}`))];
      const A = cote(du(a)); const B = cote(du(b));
      const melange = qui(a).length > 1 || qui(b).length > 1;
      const v = melange ? { verdict: 'non comparable', raison: 'un côté mélange plusieurs agents ou modèles' } : verdict(A, B);
      return { evaluation, agent: `${qui(a).join(', ') || '?'} → ${qui(b).join(', ') || '?'}`, modele: '', A, B, ...v, bougent: casQuiBougent(A, B), nonMesurables: [...du(a), ...du(b)].filter((l) => l.non_mesurable).map((l) => `${l.etiquette} : ${l.non_mesurable}`) };
    });
  }
  // Une ligne non mesurable n'a ni agent ni modèle : elle se range avec les autres lignes de son évaluation.
  const cles = [...new Set([...a, ...b].filter((l) => l.agent).map((l) => `${l.evaluation}\u0000${l.agent}\u0000${l.modele}`))];
  for (const l of [...a, ...b].filter((x) => !x.agent)) if (!cles.some((k) => k.startsWith(`${l.evaluation}\u0000`))) cles.push(`${l.evaluation}\u0000?\u0000?`);
  return cles.sort().map((k) => {
    const [evaluation, agent, modele] = k.split('\u0000');
    const du = (ls) => ls.filter((l) => l.evaluation === evaluation && (!l.agent || (l.agent === agent && l.modele === modele)));
    const A = cote(du(a)); const B = cote(du(b));
    return { evaluation, agent, modele, A, B, ...verdict(A, B), bougent: casQuiBougent(A, B), nonMesurables: [...du(a), ...du(b)].filter((l) => l.non_mesurable).map((l) => `${l.etiquette} : ${l.non_mesurable}`) };
  });
}

const pct = (x) => (x == null ? '—' : `${Math.round(x * 100)} %`);
const plage = (c) => (c.runs ? `${pct(c.moyenne)} (${pct(c.min)}–${pct(c.max)}, ${c.runs} run${c.runs > 1 ? 's' : ''}${c.incomplets ? `, ${c.incomplets} incomplet(s)` : ''})` : `— (${c.incomplets} incomplet(s))`);
const cout = (c) => (c.cout.valeur == null ? '—' : c.cout.unite === '$' ? `${c.cout.valeur.toFixed(2)} $` : `~${Math.round(c.cout.valeur)} tokens estimés`);
const ecart = (A, B) => (A.cout.unite === B.cout.unite && A.cout.valeur && B.cout.valeur != null ? ` (${B.cout.valeur >= A.cout.valeur ? '+' : ''}${Math.round((B.cout.valeur / A.cout.valeur - 1) * 100)} %)` : '');

function texte(res, o) {
  const out = [`Comparaison ${o.a} → ${o.b}`, ''];
  for (const r of res) {
    out.push(`## ${r.evaluation} — ${r.agent}${r.modele ? ` · ${r.modele}` : ''} : ${r.verdict.toUpperCase()}`, `   ${r.raison}`);
    out.push(`   score      A ${plage(r.A)}   B ${plage(r.B)}`);
    out.push(`   rappel     A ${pct(r.A.rappel)}   B ${pct(r.B.rappel)}      propres  A ${pct(r.A.propres)}   B ${pct(r.B.propres)}`);
    out.push(`   interdits  A ${r.A.interdits ?? '—'}   B ${r.B.interdits ?? '—'}      bruit  A ${r.A.bruit ?? '—'}   B ${r.B.bruit ?? '—'}`);
    out.push(`   instables  A ${r.A.instables.length ? r.A.instables.join(', ') : 'aucun'}   B ${r.B.instables.length ? r.B.instables.join(', ') : 'aucun'}`);
    out.push(`   coût/run   A ${cout(r.A)}   B ${cout(r.B)}${ecart(r.A, r.B)}      durée  A ${r.A.duree_ms ? `${Math.round(r.A.duree_ms / 1000)} s` : '—'}   B ${r.B.duree_ms ? `${Math.round(r.B.duree_ms / 1000)} s` : '—'}`);
    out.push(`   commits    A ${r.A.commits.join(', ') || '—'}   B ${r.B.commits.join(', ') || '—'}`);
    for (const x of r.bougent) out.push(`   ${x.b > x.a ? '↑' : '↓'} ${x.cas} : ${pct(x.a)} → ${pct(x.b)}`);
    for (const n of r.nonMesurables) out.push(`   non mesurable — ${n}`);
    out.push('');
  }
  if (!res.length) out.push('Aucune mesure pour ces deux étiquettes.');
  return out.join('\n');
}

function principal(argv, { dire = (s) => process.stdout.write(`${s}\n`) } = {}) {
  let o;
  try { o = lireArgs(argv); } catch (e) { if (e instanceof Usage) { process.stderr.write(`${e.message}\n`); return 2; } throw e; }
  const res = comparer(historique.lire(o.historique), o);
  dire(o.json ? JSON.stringify(res, null, 2) : texte(res, o));
  // 1 : une régression établie ; 2 : rien à comparer.
  if (!res.length) return 2;
  return res.some((r) => r.verdict === 'pire') ? 1 : 0;
}

module.exports = { principal, comparer, cote, verdict, casQuiBougent, lireArgs };

if (require.main === module) process.exitCode = principal(process.argv.slice(2));
