'use strict';
/* `npm run eval:rapport [-- --sortie f.html] [--comparer A B] [--entre-modeles] [--evals a,b]` : une page HTML autonome
 * (aucune ressource extérieure, aucun script) qui montre l'historique des évaluations (`evals/historique/`) à un humain :
 *   - par évaluation, une ligne par étiquette et par agent · modèle : score moyen et plage des runs, rappel, propres,
 *     verdicts interdits, bruit, cas instables, coût et durée par run, commits ;
 *   - la grille des cas : la part juste de chaque cas, par étiquette — là où une version ou un modèle se distingue ;
 *   - les runs non mesurables, avec leur raison (jamais comptés comme un score) ;
 *   - avec `--comparer A B`, le verdict prudent de `eval:comparer` en tête.
 * Par défaut dans `evals/rapport.html` (ignoré par git : il se régénère). Tout texte venu de l'historique est échappé. */
const fs = require('node:fs');
const path = require('node:path');
const historique = require('./commun/historique');
const comparer = require('./comparer');

class Usage extends Error {}

function lireArgs(argv) {
  const o = { sortie: path.join(__dirname, 'rapport.html'), historique: historique.DOSSIER, a: null, b: null, evals: null, entreModeles: false };
  for (let i = 0; i < argv.length; i += 1) {
    const x = argv[i];
    const v = () => { if (i + 1 >= argv.length) throw new Usage(`${x} attend une valeur`); i += 1; return argv[i]; };
    if (x === '--sortie') o.sortie = path.resolve(v());
    else if (x === '--historique') o.historique = path.resolve(v());
    else if (x === '--comparer') { o.a = v(); o.b = v(); }
    else if (x === '--evals') o.evals = v().split(',').map((s) => s.trim()).filter(Boolean);
    else if (x === '--entre-modeles') o.entreModeles = true;
    else throw new Usage(`option inconnue : ${x}`);
  }
  return o;
}

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = (x) => (x == null ? '—' : `${Math.round(x * 100)} %`);
const sec = (ms) => (ms == null ? '—' : ms >= 60000 ? `${Math.floor(ms / 60000)} min ${Math.round((ms % 60000) / 1000)} s` : `${Math.round(ms / 1000)} s`);
const cout = (c) => (c.cout.valeur == null ? '—' : c.cout.unite === '$' ? `${c.cout.valeur.toFixed(2)} $` : `~${Math.round(c.cout.valeur).toLocaleString('fr-FR')} tok.`);
/* La couleur d'une part juste : rouge → orange → vert ; « — » gris. */
const teinte = (x) => (x == null ? 'var(--vide)' : x >= 0.999 ? 'var(--ok)' : x >= 0.5 ? 'var(--moyen)' : 'var(--ko)');
/* LA SYNTHÈSE : pour chaque appel au LLM (une évaluation), chaque modèle testé et son score de RÉFÉRENCE — celui que
   `seuils.json` enregistre (deux runs, le seuil en dessous), ou à défaut la moyenne de la dernière mesure de l'historique
   (un modèle local, par exemple, qu'on n'a pas encore fixé en seuil). Puis, pour chaque cas de la liste ACTUELLE, ce qu'il
   vérifie (sa description) et son dernier résultat par modèle. Le faux agent n'est pas un modèle : ses témoins vont dans
   les détails. Une variante (« défaut, sans le contexte… ») n'est pas un modèle non plus. */
const nomModele = (agent, modele) => {
  const a = { claude: 'Claude Code', copilot: 'GitHub Copilot', codex: 'Codex' }[agent] || agent;
  return !modele || modele === 'défaut' ? a : `${modele} (${a})`;
};
const fraction = (x) => { const m = /^(\d+)\/(\d+)$/.exec(String(x || '')); return m ? { n: Number(m[1]), sur: Number(m[2]), part: Number(m[1]) / Number(m[2]) } : null; };
const sansPrefixe = (t) => { const x = String(t || '').replace(/^Évaluation (de la |de l’|de l'|du |des |de )/, ''); return x.charAt(0).toUpperCase() + x.slice(1); };

function synthese(lignes, registre) {
  const evals = Object.keys(registre).map((nom) => {
    let e = null; let cas = []; let seuils = { entrees: [] };
    try { e = registre[nom]().EVALUATION; cas = e.cas.nomsDesCas(); } catch { /* évaluation illisible */ }
    try { seuils = JSON.parse(fs.readFileSync(e.seuils, 'utf8')); } catch { /* pas de seuils */ }
    const description = (k) => { try { const c = e.cas.lireCas(k); return c.description || c.quoi || ''; } catch { return ''; } };
    const miennes = lignes.filter((l) => l.evaluation === nom && l.agent && l.agent !== 'faux');
    const modeles = new Map();   // clé `agent · modèle` → { reference, parCas }
    for (const x of (seuils.entrees || []).filter((y) => y.agent !== 'faux' && fraction(y.score) && !String(y.modele || '').includes(','))) {
      const dernier = Array.isArray(x.runs) && x.runs.length ? x.runs[x.runs.length - 1] : {};
      const f = fraction(x.score);
      modeles.set(`${x.agent} · ${x.modele}`, { agent: x.agent, modele: x.modele, reference: { texte: x.score, part: f.part, seuil: x.seuil, source: `seuils.json · ${x.runs ? x.runs.length : 0} run(s) · ${dernier.date || ''} ${dernier.commit || ''}` } });
    }
    for (const l of miennes) {
      const k = `${l.agent} · ${l.modele}`;
      if (!modeles.has(k)) modeles.set(k, { agent: l.agent, modele: l.modele, reference: null });
    }
    for (const [k, m] of modeles) {
      const siennes = miennes.filter((l) => `${l.agent} · ${l.modele}` === k);
      if (!m.reference && siennes.length) {
        // Pas de seuil : la dernière étiquette mesurée, ses runs complets.
        const derniere = siennes.reduce((a, b) => (String(b.date) > String(a.date) ? b : a));
        const c = comparer.cote(siennes.filter((l) => (l.etiquette || l.commit) === (derniere.etiquette || derniere.commit)));
        m.reference = c.runs ? { texte: pct(c.moyenne), part: c.moyenne, seuil: null, source: `dernière mesure « ${derniere.etiquette || derniere.commit} » · ${c.runs} run(s)` } : null;
      }
      m.parCas = {};
      for (const cs of cas) {
        const avec = siennes.filter((l) => (l.par_cas || {})[cs] && l.par_cas[cs].some((x) => x != null));
        if (!avec.length) continue;
        const derniere = avec.reduce((a, b) => (String(b.date) > String(a.date) ? b : a));
        const parts = avec.filter((l) => (l.etiquette || l.commit) === (derniere.etiquette || derniere.commit)).flatMap((l) => l.par_cas[cs]).filter((x) => x != null);
        m.parCas[cs] = { part: parts.reduce((a, b) => a + b, 0) / parts.length, n: parts.length, etiquette: derniere.etiquette || derniere.commit };
      }
    }
    return { nom, titre: sansPrefixe(e && e.titre), question: (e && e.question) || '', cas: cas.map((k) => ({ nom: k, description: description(k) })), modeles, temoins: (seuils.entrees || []).filter((x) => x.agent === 'faux') };
  });
  // Les colonnes : tous les modèles vus, Claude d'abord, puis par ordre d'apparition.
  const colonnes = [];
  for (const ev of evals) for (const [k, m] of ev.modeles) if (!colonnes.some((c) => c.cle === k)) colonnes.push({ cle: k, nom: nomModele(m.agent, m.modele) });
  colonnes.sort((a, b) => (a.cle === 'claude · défaut' ? -1 : b.cle === 'claude · défaut' ? 1 : 0));
  return { evals, colonnes };
}

/* Une cellule de référence : le score, vert s'il tient son seuil (ou 100 % sans seuil), rouge sinon. */
function celluleReference(r) {
  if (!r) return '<td class="rien">—</td>';
  const tient = r.seuil != null ? r.part + 1e-9 >= r.seuil : null;
  const fond = tient === false ? 'var(--ko)' : teinte(r.part);
  const signe = tient === false ? ' ✗' : (r.seuil != null ? ' ✓' : '');
  return `<td class="ref" style="background:${fond}" title="${esc(`${r.source}${r.seuil != null ? ` · seuil ${pct(r.seuil)}` : ' · pas de seuil'}`)}"><b>${esc(r.texte)}</b>${signe}${r.seuil != null ? `<div class="note">seuil ${pct(r.seuil)}</div>` : '<div class="note">sans seuil</div>'}</td>`;
}
/* Une cellule de cas : ✓ tout juste, ✗ tout faux, la part entre les deux. */
function celluleCas(c) {
  if (!c) return '<td class="rien">—</td>';
  const texte = c.part >= 0.999 ? '✓' : c.part <= 0.001 ? '✗' : pct(c.part);
  return `<td class="cas-res" style="background:${teinte(c.part)}" title="${esc(`${pct(c.part)} · ${c.n} mesure(s) · ${c.etiquette}`)}">${texte}</td>`;
}

function sectionSynthese({ evals, colonnes }) {
  const out = ['<section><h2 id="synthese">Synthèse : chaque appel au LLM, chaque modèle testé</h2>',
    '<table class="principal"><thead><tr><th>Appel au LLM — ce qu’on vérifie</th><th>Cas</th>'
      + colonnes.map((c) => `<th>${esc(c.nom)}</th>`).join('') + '</tr></thead><tbody>'];
  for (const ev of evals) {
    out.push(`<tr class="appel"><td><b>${esc(ev.titre)}</b> <span class="mono note">${esc(ev.nom)}</span><div class="question">${esc(ev.question)}</div></td><td>${ev.cas.length}</td>`
      + colonnes.map((c) => celluleReference((ev.modeles.get(c.cle) || {}).reference)).join('') + '</tr>');
    const avecCas = colonnes.filter((c) => ev.modeles.has(c.cle) && Object.keys(ev.modeles.get(c.cle).parCas || {}).length);
    out.push(`<tr class="detail"><td colspan="${2 + colonnes.length}"><details><summary>Voir les ${ev.cas.length} cas</summary>`);
    if (!avecCas.length) out.push('<p class="note">Aucun résultat par cas dans l’historique pour cette évaluation.</p>');
    out.push(`<table class="cas"><thead><tr><th>Cas</th><th>Ce que le cas vérifie</th>${avecCas.map((c) => `<th>${esc(c.nom)}</th>`).join('')}</tr></thead><tbody>`);
    for (const k of ev.cas) out.push(`<tr><td class="mono">${esc(k.nom)}</td><td class="libre">${esc(k.description)}</td>${avecCas.map((c) => celluleCas(ev.modeles.get(c.cle).parCas[k.nom])).join('')}</tr>`);
    out.push('</tbody></table>');
    if (ev.temoins.length) out.push(`<p class="note">Témoins (faux agent, pour prouver que l’évaluation sait échouer) : ${ev.temoins.map((t) => `${esc(t.modele)} ${esc(t.score)}`).join(' · ')}</p>`);
    out.push('</details></td></tr>');
  }
  out.push('</tbody></table></section>');
  return out.join('\n');
}

const VERDICT = { mieux: 'ok', pire: 'ko', indistinguable: 'neutre', 'non mesuré': 'vide', 'non comparable': 'vide' };

/** Les groupes d'une évaluation : une entrée par étiquette et agent · modèle, dans l'ordre où elles sont apparues. */
function groupes(lignes) {
  const ordre = [];
  const par = new Map();
  for (const l of lignes) {
    const k = `${l.etiquette || l.commit || '?'}\u0000${l.agent ? `${l.agent} · ${l.modele}` : ''}`;
    if (!par.has(k)) { par.set(k, []); ordre.push(k); }
    par.get(k).push(l);
  }
  // Une ligne non mesurable (sans agent) rejoint le groupe mesuré de la même étiquette, s'il y en a un.
  for (const k of ordre.filter((x) => x.endsWith('\u0000'))) {
    const et = k.slice(0, -1);
    const cible = ordre.find((x) => x.startsWith(`${et}\u0000`) && !x.endsWith('\u0000'));
    if (cible) { par.get(cible).push(...par.get(k)); par.delete(k); }
  }
  return ordre.filter((k) => par.has(k)).map((k) => {
    const [etiquette, qui] = k.split('\u0000');
    const ls = par.get(k);
    return { etiquette, qui: qui || '—', lignes: ls, c: comparer.cote(ls), dates: ls.map((l) => l.date).filter(Boolean).sort() };
  });
}

function sectionEvaluation(nom, lignes) {
  const gs = groupes(lignes);
  const cas = [...new Set(lignes.flatMap((l) => Object.keys(l.par_cas || {})))].sort();
  const out = [`<section><h2 id="${esc(nom)}">${esc(nom)}</h2>`];
  out.push('<table class="synthese"><thead><tr><th>Étiquette</th><th>Agent · modèle</th><th>Runs</th><th>Score</th><th>Plage</th><th>Rappel</th><th>Propres</th><th>Interdits</th><th>Bruit</th><th>Instables</th><th>Coût / run</th><th>Durée / run</th><th>Commits</th><th>Dernier run</th></tr></thead><tbody>');
  for (const g of gs) {
    const c = g.c;
    const incomplets = c.incomplets ? ` <span class="note">+${c.incomplets} non mesuré${c.incomplets > 1 ? 's' : ''}</span>` : '';
    out.push(`<tr><td><b>${esc(g.etiquette)}</b></td><td>${esc(g.qui)}</td><td>${c.runs}${incomplets}</td>`
      + `<td><span class="pastille" style="background:${teinte(c.moyenne)}">${pct(c.moyenne)}</span></td><td>${c.runs ? `${pct(c.min)} – ${pct(c.max)}` : '—'}</td>`
      + `<td>${pct(c.rappel)}</td><td>${pct(c.propres)}</td><td class="${c.interdits ? 'alerte' : ''}">${c.interdits == null ? '—' : +c.interdits.toFixed(2)}</td>`
      + `<td>${c.bruit == null ? '—' : +c.bruit.toFixed(2)}</td><td class="libre">${c.instables.length ? esc(c.instables.join(', ')) : 'aucun'}</td>`
      + `<td>${cout(c)}</td><td>${sec(c.duree_ms)}</td><td class="mono">${esc(c.commits.join(', '))}</td><td>${esc((g.dates.pop() || '').slice(0, 16).replace('T', ' '))}</td></tr>`);
  }
  out.push('</tbody></table>');
  if (cas.length && gs.some((g) => g.c.runs)) {
    out.push('<details open><summary>Cas par cas</summary><table class="grille"><thead><tr><th>Cas</th>');
    for (const g of gs) out.push(`<th>${esc(g.etiquette)}<br><span class="note">${esc(g.qui)}</span></th>`);
    out.push('</tr></thead><tbody>');
    for (const k of cas) {
      out.push(`<tr><td class="mono">${esc(k)}</td>`);
      for (const g of gs) {
        const x = g.c.parCas[k];
        out.push(`<td style="background:${teinte(x)}" title="${esc(`${k} — ${g.etiquette}`)}">${pct(x)}</td>`);
      }
      out.push('</tr>');
    }
    out.push('</tbody></table></details>');
  }
  const nm = lignes.filter((l) => l.non_mesurable);
  if (nm.length) {
    out.push('<details><summary>Runs non mesurables</summary><ul>');
    for (const l of nm) out.push(`<li><b>${esc(l.etiquette)}</b> · ${esc((l.date || '').slice(0, 16).replace('T', ' '))} — ${esc(l.non_mesurable)}</li>`);
    out.push('</ul></details>');
  }
  out.push('</section>');
  return out.join('\n');
}

function sectionComparaison(res, o) {
  const out = [`<section class="comparaison"><h2>Comparaison ${esc(o.a)} → ${esc(o.b)}${o.entreModeles ? ' (entre modèles)' : ''}</h2>`,
    '<table class="synthese"><thead><tr><th>Évaluation</th><th>Qui</th><th>Verdict</th><th>Score A</th><th>Score B</th><th>Rappel A → B</th><th>Propres A → B</th><th>Interdits A → B</th><th>Coût A → B</th><th>Cas qui bougent</th></tr></thead><tbody>'];
  for (const r of res) {
    const classe = VERDICT[String(r.verdict).replace(/ \(à confirmer\)$/, '')] || 'neutre';
    const bougent = r.bougent.map((x) => `${x.b > x.a ? '↑' : '↓'} ${esc(x.cas)} ${pct(x.a)} → ${pct(x.b)}`).join('<br>') || '—';
    out.push(`<tr><td><a href="#${esc(r.evaluation)}">${esc(r.evaluation)}</a></td><td>${esc(`${r.agent}${r.modele ? ` · ${r.modele}` : ''}`)}</td>`
      + `<td class="libre"><span class="verdict ${classe}" title="${esc(r.raison)}">${esc(r.verdict)}</span><div class="note">${esc(r.raison)}</div></td>`
      + `<td>${pct(r.A.moyenne)} <span class="note">(${r.A.runs})</span></td><td>${pct(r.B.moyenne)} <span class="note">(${r.B.runs})</span></td>`
      + `<td>${pct(r.A.rappel)} → ${pct(r.B.rappel)}</td><td>${pct(r.A.propres)} → ${pct(r.B.propres)}</td>`
      + `<td>${r.A.interdits ?? '—'} → ${r.B.interdits ?? '—'}</td><td>${cout(r.A)} → ${cout(r.B)}</td><td>${bougent}</td></tr>`);
  }
  if (!res.length) out.push('<tr><td colspan="10">Aucune mesure pour ces deux étiquettes.</td></tr>');
  out.push('</tbody></table></section>');
  return out.join('\n');
}

const STYLE = `
:root { --fond:#fff; --texte:#1d2330; --doux:#667085; --ligne:#e4e7ec; --tete:#f5f6f8;
  --ok:#c9ecd4; --moyen:#fbe3b0; --ko:#f6c6c1; --vide:#eceef2; --alerte:#b42318; color-scheme: light dark; }
@media (prefers-color-scheme: dark) { :root { --fond:#15181e; --texte:#e6e8ec; --doux:#98a2b3; --ligne:#2b303a; --tete:#1d2129;
  --ok:#1f4d33; --moyen:#5c4715; --ko:#5e2320; --vide:#262a33; --alerte:#f97066; } }
body { font: 14px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; background: var(--fond); color: var(--texte); margin: 24px; }
h1 { font-size: 20px; margin: 0 0 4px; } h2 { font-size: 16px; margin: 28px 0 8px; }
.note { color: var(--doux); font-size: 12px; } .mono { font-family: ui-monospace, Menlo, monospace; font-size: 12px; }
nav a { margin-right: 12px; color: inherit; }
table { border-collapse: collapse; margin: 6px 0 10px; } th, td { border: 1px solid var(--ligne); padding: 4px 8px; text-align: left; vertical-align: top; }
th { background: var(--tete); font-weight: 600; font-size: 12px; } td { white-space: nowrap; } td.libre { white-space: normal; min-width: 180px; }
.grille td { text-align: center; min-width: 70px; } .grille td:first-child { text-align: left; }
.pastille { padding: 1px 8px; border-radius: 10px; font-weight: 600; } .alerte { color: var(--alerte); font-weight: 700; }
.verdict { padding: 2px 8px; border-radius: 10px; font-weight: 700; text-transform: uppercase; font-size: 12px; }
.verdict.ok { background: var(--ok); } .verdict.ko { background: var(--ko); } .verdict.neutre, .verdict.vide { background: var(--vide); }
details { margin: 4px 0 8px; } summary { cursor: pointer; color: var(--doux); }
.intro { max-width: 1100px; } .puce { padding: 0 6px; border-radius: 6px; }
table.principal { width: 100%; } table.principal td.ref { text-align: center; min-width: 110px; } td.rien { text-align: center; color: var(--doux); }
tr.appel td { border-top: 2px solid var(--ligne); } .question { color: var(--doux); white-space: normal; max-width: 620px; margin-top: 2px; }
tr.appel td:first-child { white-space: normal; } tr.detail > td { border-top: none; padding: 0 8px 6px; background: var(--fond); }
table.cas td.cas-res { text-align: center; min-width: 90px; font-weight: 700; } table.cas td.libre { max-width: 640px; }
details.technique { margin-top: 28px; }`;

/** La page entière, en texte. */
function page(lignes, o = {}) {
  const gardees = lignes.filter((l) => !o.evals || o.evals.includes(l.evaluation));
  // eslint-disable-next-line global-require
  const registre = o.registre || require('./run').EVALUATIONS;
  const syn = synthese(gardees, Object.fromEntries(Object.entries(registre).filter(([n]) => !o.evals || o.evals.includes(n))));
  const evals = [...new Set(gardees.map((l) => l.evaluation))].sort();
  const res = o.a ? comparer.comparer(gardees, o) : null;
  return `<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Évaluations de Mergerie</title><style>${STYLE}</style></head><body>
<h1>Évaluations de Mergerie</h1>
<p class="intro">Chaque ligne est un <b>appel au LLM</b> que fait Mergerie (la revue, la passe sécurité…), mis à l’épreuve sur des cas connus.
Chaque colonne est un <b>modèle testé</b>. La case donne son <b>score de référence</b> : cas réussis sur cas joués, <span class="puce" style="background:var(--ok)">vert</span> s’il tient son seuil,
<span class="puce" style="background:var(--ko)">rouge</span> sinon, « — » s’il n’a pas été testé. Sous chaque ligne, <b>Voir les cas</b> détaille ce que vérifie chaque cas et le résultat de chaque modèle :
✓ réussi, ✗ raté, un pourcentage s’il varie d’un run à l’autre.</p>
<p class="note">Généré le ${esc(new Date().toISOString().slice(0, 16).replace('T', ' '))} depuis les <span class="mono">seuils.json</span> et <span class="mono">evals/historique/</span> (${gardees.length} run(s)).</p>
${res ? sectionComparaison(res, o) : ''}
${sectionSynthese(syn)}
${evals.length ? `<details class="technique"><summary><b>Détails techniques</b> — rappel, fausses alertes, bruit, coût, durée et historique des runs, par évaluation</summary>
<p class="note"><b>Rappel</b> : ce qui devait être trouvé l’a été · <b>Propres</b> : ce qui devait être laissé tranquille l’a été · <b>Interdits</b> : verdicts interdits par run (un bloquant laissé passer) · un run incomplet ne compte pas.</p>
${evals.map((e) => sectionEvaluation(e, gardees.filter((l) => l.evaluation === e))).join('\n')}</details>` : ''}
</body></html>
`;
}

function principal(argv, { dire = (s) => process.stdout.write(`${s}\n`) } = {}) {
  let o;
  try { o = lireArgs(argv); } catch (e) { if (e instanceof Usage) { process.stderr.write(`${e.message}\nusage : npm run eval:rapport -- [--sortie f.html] [--comparer A B] [--entre-modeles] [--evals a,b]\n`); return 2; } throw e; }
  fs.mkdirSync(path.dirname(o.sortie), { recursive: true });
  fs.writeFileSync(o.sortie, page(historique.lire(o.historique), o));
  dire(`Rapport écrit : ${o.sortie}`);
  return 0;
}

module.exports = { principal, page, lireArgs };

if (require.main === module) process.exitCode = principal(process.argv.slice(2));
