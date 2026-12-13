'use strict';
/* EXPORTER la carte des workflows en UNE page HTML autonome, à donner à quelqu'un qui n'a pas
   Mergerie : mêmes boutons, mêmes diagrammes, mêmes bulles, sans serveur ni réseau.
   La page n'a pas son propre dessin : elle embarque le source de `workflows.js` et de
   `workflows-vue.js` (la vue d'ensemble) tels que servis, donc l'export ne diverge jamais de l'écran. Autour : les règles `.agents-wf*` des feuilles
   chargées, les variables de thème RÉSOLUES (l'export garde le thème actif), et les seuls
   libellés `agents.wf.*` de la langue en cours, avec la même règle de pluriel que le runtime.
   Le fichier ne nomme pas l'application : ni texte, ni titre, ni commentaire du source embarqué. */

const WF_EXPORT_SOURCES = ['/js/ecrans/agents/workflows.js', '/js/ecrans/agents/workflows-vue.js'];

/* Une règle CSS de la carte, avec ses @media : la bulle devient un tiroir en bas sur mobile. */
function wfExportRegles() {
  const garder = (r) => (r.selectorText || '').includes('agents-wf');
  const lire = (regles) => [...regles].map((r) => {
    if (r.cssRules && r.media) {
      const dedans = lire(r.cssRules).join('\n');
      return dedans ? `@media ${r.media.mediaText} {\n${dedans}\n}` : '';
    }
    return garder(r) ? r.cssText : '';
  }).filter(Boolean);
  const out = [];
  for (const f of document.styleSheets) {
    let regles;
    try { regles = f.cssRules; } catch { continue; } // une feuille d'une autre origine ne se lit pas
    out.push(...lire(regles));
  }
  return out.join('\n');
}

const WF_EXPORT_BASE = `
body { margin: 0; background: var(--bg); color: var(--text); }
.wfx-tete { padding: 18px 24px 10px; border-bottom: 1px solid var(--border); }
.wfx-tete h1 { margin: 0; font-size: var(--fs-xl); }
.wfx-tete p { margin: 4px 0 0; }
.wfx-corps { padding: 14px 24px 32px; }
.muted { color: var(--muted-text, var(--muted)); }
.btn { font: inherit; color: var(--text); background: var(--panel2); border: 1px solid var(--border); border-radius: var(--radius); padding: 6px 12px; cursor: pointer; }
.btn-sm { padding: 3px 9px; font-size: var(--fs-sm); }
.badge { display: inline-block; padding: 0 7px; border-radius: 999px; background: var(--amber); color: var(--on-amber); font-size: var(--fs-xs); }`;

/* Les variables utilisées, résolues sur la page : `var(--x)` sans sa valeur ne dessinerait rien. */
function wfExportVariables(css) {
  const st = getComputedStyle(document.documentElement);
  const noms = [...new Set([...css.matchAll(/var\(\s*(--[\w-]+)/g)].map((m) => m[1]))];
  return `:root {\n${noms.map((n) => [n, st.getPropertyValue(n).trim()]).filter(([, v]) => v).map(([n, v]) => `  ${n}: ${v};`).join('\n')}\n}`;
}

function wfExportLibelles() {
  const lang = I18Nrt.getLang();
  const fr = I18Nrt.dict.fr || {}; const ici = I18Nrt.dict[lang] || fr;
  /* Seuls les libellés que la page affiche : ceux de l'export et du bouton « Dessiner » parlent
     de l'application, et le fichier exporté n'en dit rien. */
  const cles = Object.keys(fr).filter((k) => k.startsWith('agents.wf.') && !/^agents\.wf\.(export|draw)/.test(k)).concat('ui.close');
  return { lang, dict: Object.fromEntries(cles.map((k) => [k, ici[k] != null ? ici[k] : fr[k]])) };
}

// Ni `</script>` ni `<!--` ne doivent fermer le bloc avant l'heure : les données viennent d'un agent.
// (U+2028/2029 sont permis dans une chaîne JS depuis ES2019 : seul `<` est à neutraliser.)
const wfExportJson = (v) => JSON.stringify(v).replace(/</g, '\\u003c');

async function exporterCarteWorkflows(carte, { agent, version }) {
  const textes = await Promise.all(WF_EXPORT_SOURCES.map(async (u) => {
    const r = await fetch(u, { credentials: 'same-origin' });
    if (!r.ok) throw new Error(`${u} : ${r.status}`);
    return r.text();
  }));
  const source = textes.join('\n').replace(/<\/(script)/gi, '<\\/$1');
  const regles = `${WF_EXPORT_BASE}\n${wfExportRegles()}`;
  const css = `${wfExportVariables(regles)}\nbody { font: ${getComputedStyle(document.body).font}; }\n${regles}`;
  const { lang, dict } = wfExportLibelles();
  const titre = `${agent} — ${tr('agents.wf.tab-map')}`;
  const tete = tr('agents.wf.export-head', { v: version });
  const html = `<!DOCTYPE html>
<html lang="${esc(lang)}" data-theme="${esc(document.documentElement.dataset.theme || '')}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(titre)}</title>
<style>
${css.replace(/<\/(style)/gi, '<\\/$1')}
</style>
</head>
<body>
<header class="wfx-tete"><h1>${esc(titre)}</h1><p class="muted">${esc(tete)}</p></header>
<main class="wfx-corps"><div id="knowledgeWf" class="agents-wf"></div></main>
<script>
  'use strict';
  const I18N_WF = ${wfExportJson(dict)};
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const tr = (k, p) => {
    let s = I18N_WF[k];
    if (s == null) return k;
    if (typeof s === 'object') s = (p && Number(p.n) === 1) ? s.one : s.other;
    return String(s).replace(/\\{(\\w+)\\}/g, (m, x) => (p && p[x] != null ? p[x] : m));
  };
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];
  const onEl = (el, ev, fn) => { if (el) el.addEventListener(ev, fn); };
</script>
<script>
${source}
</script>
<script>
afficherCarteWorkflows(${wfExportJson(carte)});
</script>
</body>
</html>
`;
  const nom = `workflows-${String(agent).normalize('NFD').replace(/[^\w]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'agent'}-v${version}.html`;
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url; a.download = nom;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return nom;
}
