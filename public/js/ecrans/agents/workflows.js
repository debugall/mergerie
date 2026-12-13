'use strict';
/* LA CARTE DES WORKFLOWS d'un agent de domaine, dans la modale Connaissance.
   Un diagramme d'état par workflow : un point de départ, des états réduits à leur titre, des
   transitions qui portent leur condition ; le détail (explication, règles, preuves) attend un clic
   dans une bulle. Tout est calculé ici, sans bibliothèque : une mise en couches, une colonne
   principale (le plus long chemin), les branches sur le côté, les retours en arrière dans un
   couloir. Une fin atteinte de plusieurs endroits est redessinée à côté de chacun — sinon toutes
   les sorties en échec tireraient une longue flèche vers le bas du schéma. */

const WF_W = 196; const WF_H = 48; const WF_GX = 44; const WF_GY = 54;
let wfCarte = null;
let wfChoisi = null;
let wfBulle = null;

function wfDisposer(nodes0, edges0) {
  let nodes = nodes0.map((n) => ({ ...n }));
  const ids = new Set(nodes.map((n) => n.id));
  const edges = edges0.filter((e) => ids.has(e.de) && ids.has(e.vers)).map((e, i0) => ({ ...e, i0 }));
  for (const n of [...nodes]) {
    const ins = edges.filter((e) => e.vers === n.id);
    if (ins.length > 1 && !edges.some((e) => e.de === n.id)) {
      nodes = nodes.filter((x) => x !== n);
      ins.forEach((e, k) => { const c = { ...n, id: `${n.id}#${k}`, orig: n.id }; nodes.push(c); e.vers = c.id; });
    }
  }
  const out = new Map(nodes.map((n) => [n.id, []])); const inc = new Map(nodes.map((n) => [n.id, []]));
  for (const e of edges) { out.get(e.de).push(e); inc.get(e.vers).push(e); }
  // Les retours en arrière : les arêtes qui ferment un cycle dans un parcours en profondeur.
  const back = new Set(); const st = new Map();
  const dfs = (x) => {
    st.set(x, 1);
    for (const e of out.get(x)) { const s = st.get(e.vers); if (s === 1) back.add(e); else if (!s) dfs(e.vers); }
    st.set(x, 2);
  };
  for (const n of [...nodes.filter((m) => !inc.get(m.id).length), ...nodes]) if (!st.get(n.id)) dfs(n.id);
  const fo = (x) => out.get(x).filter((e) => !back.has(e)); const fi = (x) => inc.get(x).filter((e) => !back.has(e));
  const deg = new Map(nodes.map((n) => [n.id, fi(n.id).length])); const topo = [];
  const q = nodes.filter((n) => !deg.get(n.id)).map((n) => n.id);
  while (q.length) {
    const x = q.shift(); topo.push(x);
    for (const e of fo(x)) { deg.set(e.vers, deg.get(e.vers) - 1); if (!deg.get(e.vers)) q.push(e.vers); }
  }
  const L = new Map(topo.map((x) => [x, 0]));
  for (const x of topo) for (const e of fo(x)) L.set(e.vers, Math.max(L.get(e.vers), L.get(x) + 1));
  // Une fin se pose juste sous sa cause ; un départ secondaire, juste au-dessus de sa suite.
  for (const x of topo) if (!fo(x).length && fi(x).length) L.set(x, Math.max(...fi(x).map((e) => L.get(e.de))) + 1);
  for (const x of [...topo].reverse()) if (!fi(x).length && fo(x).length) L.set(x, Math.min(...fo(x).map((e) => L.get(e.vers))) - 1);
  const haut = new Map();
  for (const x of [...topo].reverse()) haut.set(x, 1 + Math.max(0, ...fo(x).map((e) => haut.get(e.vers))));
  const racines = topo.filter((x) => !fi(x).length);
  let x = racines.includes(nodes0[0] && nodes0[0].id) ? nodes0[0].id : [...racines].sort((a, b) => haut.get(b) - haut.get(a))[0];
  const col = new Map(); const spine = x ? [x] : [];
  while (x) {
    col.set(x, 0);
    let best = null;
    for (const e of fo(x)) if (!best || haut.get(e.vers) > haut.get(best)) best = e.vers;
    x = best; if (x) spine.push(x);
  }
  const pris = new Map();
  const prendre = (l, c) => { if (!pris.has(l)) pris.set(l, new Set()); pris.get(l).add(c); };
  const libre = (l, c) => !(pris.get(l) || new Set()).has(c);
  for (const s of spine) prendre(L.get(s), 0);
  for (const id of [...topo].sort((a, b) => L.get(a) - L.get(b))) {
    if (col.has(id)) continue;
    const l = L.get(id); const par = fi(id)[0];
    const pc = par && col.has(par.de) ? col.get(par.de) : 0; const seul = par && fo(par.de).length === 1;
    const ordre = seul ? [0, 1, -1, 2, -2, 3, -3, 4, 5, 6] : [1, 2, -1, 3, -2, 4, -3, 5, 6, 7];
    const c = pc + ordre.find((d) => libre(l, pc + d)); col.set(id, c); prendre(l, c);
  }
  for (const n of nodes) if (!L.has(n.id)) { L.set(n.id, 0); col.set(n.id, 9); }
  return { nodes, edges, back, L, col, debut: spine[0] };
}

function wfDroit(G, e) {
  if (G.col.get(e.de) !== G.col.get(e.vers)) return false;
  const c = G.col.get(e.de);
  for (const [id, l] of G.L) if (G.col.get(id) === c && l > G.L.get(e.de) && l < G.L.get(e.vers)) return false;
  return true;
}
function wfCouper(t, max = 27) {
  const ls = [''];
  for (const w of String(t).split(/\s+/)) {
    const c = ls[ls.length - 1];
    if (`${c} ${w}`.trim().length > max && c) ls.push(w); else ls[ls.length - 1] = `${c} ${w}`.trim();
  }
  if (ls.length > 2) { ls.length = 2; ls[1] = `${ls[1].slice(0, max - 1)}…`; }
  return ls;
}
/* Les classes viennent de listes fermées : la carte d'une version peut arriver du dépôt partagé,
   et rien de ce qu'elle porte ne s'écrit tel quel dans un attribut. */
const WF_TYPES = ['action', 'ia', 'decision', 'attente', 'git', 'forge', 'donnees', 'notification', 'fin'];
const WF_NATURES = ['succes', 'echec', 'annulation', 'attente'];
const wfType = (t) => (WF_TYPES.includes(t) ? t : 'action');
const wfNature = (n) => (WF_NATURES.includes(n) ? n : 'neutre');
function wfForme(n, nature) {
  const type = wfType(n.type);
  const cls = ['agents-wf-forme', `agents-wf-t-${type}`];
  if (type === 'fin') cls.push(`agents-wf-n-${wfNature(nature)}`);
  if (type === 'decision') return `<polygon class="${cls.join(' ')}" points="14,0 ${WF_W - 14},0 ${WF_W},${WF_H / 2} ${WF_W - 14},${WF_H} 14,${WF_H} 0,${WF_H / 2}"/>`;
  return `<rect class="${cls.join(' ')}" width="${WF_W}" height="${WF_H}" rx="${n.type === 'fin' ? WF_H / 2 : 7}"/>`;
}

function wfSvg(w) {
  const G = wfDisposer(w.etapes, w.transitions);
  const natureDe = (id) => ((w.issues || []).find((i) => i.etape === id) || {}).nature;
  const cs = [...G.col.values()]; const ls = [...G.L.values()];
  const cmin = Math.min(...cs); const cmax = Math.max(...cs); const lmin = Math.min(...ls); const lmax = Math.max(...ls);
  const couloirs = G.edges.filter((e) => G.back.has(e) || G.L.get(e.vers) <= G.L.get(e.de) || (G.L.get(e.vers) - G.L.get(e.de) > 1 && !wfDroit(G, e)));
  // Le côté d'un couloir : celui dont les segments horizontaux traversent le moins d'états.
  const croise = (id, dir) => G.nodes.filter((n) => G.L.get(n.id) === G.L.get(id) && (dir < 0 ? G.col.get(n.id) < G.col.get(id) : G.col.get(n.id) > G.col.get(id))).length;
  const cote = new Map(couloirs.map((e) => [e, croise(e.de, 1) + croise(e.vers, 1) < croise(e.de, -1) + croise(e.vers, -1) ? 1 : -1]));
  const nG = couloirs.filter((e) => cote.get(e) < 0).length; const nD = couloirs.length - nG;
  const gauche = nG ? 190 + nG * 12 : 24; const TOP = 40;
  const X = (id) => gauche + (G.col.get(id) - cmin) * (WF_W + WF_GX); const Y = (id) => TOP + (G.L.get(id) - lmin) * (WF_H + WF_GY);
  const bord = gauche + (cmax - cmin) * (WF_W + WF_GX) + WF_W;
  const larg = bord + (nD ? 24 + nD * 12 + 190 : 170); const hauteur = TOP + (lmax - lmin + 1) * (WF_H + WF_GY);
  const mk = (id, cls) => `<marker id="${id}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path class="${cls}" d="M0,0 L10,5 L0,10 z"/></marker>`;
  let fl = ''; let lb = ''; let kG = 0; let kD = 0;
  for (const e of G.edges) {
    const ax = X(e.de); const ay = Y(e.de); const bx = X(e.vers); const by = Y(e.vers);
    const cls = e.async ? 'agents-wf-fl agents-wf-async' : 'agents-wf-fl'; const mar = e.async ? 'wfmA' : 'wfmN';
    const tit = `<title>${esc(e.libelle || '')}</title>`;
    const court = (n) => esc(e.libelle && e.libelle.length > n ? `${e.libelle.slice(0, n - 1)}…` : e.libelle || '');
    if (couloirs.includes(e)) {
      const r = G.back.has(e); const g = cote.get(e) < 0; const y1 = ay + WF_H / 2; const y2 = by + WF_H / 2;
      const xl = g ? gauche - 16 - (kG++) * 12 : bord + 24 + (kD++) * 12;
      const x1 = g ? ax : ax + WF_W; const x2 = g ? bx - 2 : bx + WF_W + 2;
      fl += `<path class="${r ? 'agents-wf-fl agents-wf-retour' : cls}" d="M${x1},${y1} L${xl},${y1} L${xl},${y2} L${x2},${y2}" marker-end="url(#${r ? 'wfmR' : mar})">${tit}</path>`;
      const t = court(26);
      if (t) lb += `<text class="agents-wf-lb" x="${g ? xl - 6 : xl + 6}" y="${(y1 + y2) / 2 + 4}" text-anchor="${g ? 'end' : 'start'}">${r ? '↺ ' : ''}${t}${tit}</text>`;
      continue;
    }
    const sens = Math.sign(bx - ax);
    const rang = sens ? G.edges.filter((f) => f.de === e.de && !couloirs.includes(f) && Math.sign(X(f.vers) - ax) === sens && f.i0 < e.i0).length : 0;
    const sx = ax + WF_W / 2 + sens * (14 + rang * 14); const sy = ay + WF_H; const tx = bx + WF_W / 2; const ty = by;
    if (sx === tx) {
      fl += `<path class="${cls}" d="M${sx},${sy} L${tx},${ty - 2}" marker-end="url(#${mar})">${tit}</path>`;
      const t = court(30); if (t) lb += `<text class="agents-wf-lb" x="${sx - 8}" y="${sy + 20}" text-anchor="end">${t}${tit}</text>`;
    } else {
      const m = (ty - sy) / 2;
      fl += `<path class="${cls}" d="M${sx},${sy} C${sx},${sy + m} ${tx},${ty - m} ${tx},${ty - 2}" marker-end="url(#${mar})">${tit}</path>`;
      const t = court(28); if (t) lb += `<text class="agents-wf-lb" x="${tx}" y="${ty - 9}" text-anchor="middle">${t}${tit}</text>`;
    }
  }
  const dx = X(G.debut) + WF_W / 2; const dy = Y(G.debut);
  const debut = `<circle class="agents-wf-debut" cx="${dx}" cy="${dy - 26}" r="7"/><path class="agents-wf-fl" d="M${dx},${dy - 19} L${dx},${dy - 2}" marker-end="url(#wfmN)"/>`;
  const nds = G.nodes.map((n) => {
    const nat = natureDe(n.orig || n.id); const ll = wfCouper(n.titre);
    const etape = w.etapes.find((e) => e.id === (n.orig || n.id));
    // Même règle que le serveur (`agent/workflows.js`) : une fin sans preuve citée n'est pas suspecte.
    const pr = (etape && etape.preuves) || [];
    const sansPreuve = etape && (pr.length ? !pr.some((p) => p.ok) : etape.type !== 'fin');
    return `<g class="agents-wf-etat${sansPreuve ? ' agents-wf-sans' : ''}" data-e="${esc(n.orig || n.id)}" tabindex="0" role="button" aria-label="${esc(n.titre)}" transform="translate(${X(n.id)},${Y(n.id)})">${wfForme(n, nat)}${ll.map((t, i) => `<text class="agents-wf-titre${n.type === 'fin' && nat === 'echec' ? ' agents-wf-ko' : ''}" x="${WF_W / 2}" y="${WF_H / 2 + 4 + (i - (ll.length - 1) / 2) * 16}" text-anchor="middle">${esc(t)}</text>`).join('')}</g>`;
  }).join('');
  return `<svg width="${larg}" height="${hauteur}" role="img" aria-label="${esc(tr('agents.wf.diagram-aria', { name: w.nom }))}"><defs>${mk('wfmN', 'agents-wf-pointe')}${mk('wfmA', 'agents-wf-pointe-async')}${mk('wfmR', 'agents-wf-pointe-retour')}</defs>${fl}${debut}${nds}${lb}</svg>`;
}

function wfLegende() {
  const ech = (forme, cle) => `<span><svg width="26" height="16">${forme}</svg>${esc(tr(cle))}</span>`;
  return `<div class="agents-wf-legende">
    ${ech('<rect class="agents-wf-forme agents-wf-t-action" x="1" y="1" width="24" height="14" rx="4"/>', 'agents.wf.leg.step')}
    ${ech('<rect class="agents-wf-forme agents-wf-t-ia" x="1" y="1" width="24" height="14" rx="4"/>', 'agents.wf.leg.ia')}
    ${ech('<polygon class="agents-wf-forme agents-wf-t-decision" points="6,1 20,1 25,8 20,15 6,15 1,8"/>', 'agents.wf.leg.decision')}
    ${ech('<rect class="agents-wf-forme agents-wf-t-attente" x="1" y="1" width="24" height="14" rx="4"/>', 'agents.wf.leg.wait')}
    ${ech('<rect class="agents-wf-forme agents-wf-t-fin agents-wf-n-succes" x="1" y="1" width="24" height="14" rx="7"/>', 'agents.wf.leg.ok')}
    ${ech('<rect class="agents-wf-forme agents-wf-t-fin agents-wf-n-echec" x="1" y="1" width="24" height="14" rx="7"/>', 'agents.wf.leg.ko')}
    ${ech('<path class="agents-wf-fl agents-wf-async" d="M1,8 H25"/>', 'agents.wf.leg.async')}
    ${ech('<path class="agents-wf-fl agents-wf-retour" d="M1,8 H25"/>', 'agents.wf.leg.back')}</div>`;
}

const wfListe = (titre, a) => (a && a.length ? `<div class="agents-wf-t">${esc(titre)}</div><ul>${a.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '');

function wfFermerBulle() {
  if (wfBulle) wfBulle.remove();
  wfBulle = null;
  $$('#knowledgeWf .agents-wf-etat.sel, #knowledgeWf .agents-wfv-pas.sel, #knowledgeWf .agents-wfv-comp.sel').forEach((n) => n.classList.remove('sel'));
}
/* Pose une bulle à côté de `g`, dans la figure qui le contient. Pour la vue d'ensemble, c'est sa
   section et non sa figure qui défile : la bulle peut alors déborder sur ce qui suit. */
function wfPoserBulle(g, html) {
  wfFermerBulle();
  const fig = g.closest('.agents-wf-fig, .agents-wfv');
  wfBulle = document.createElement('div');
  wfBulle.className = 'agents-wf-bulle';
  wfBulle.innerHTML = `<button type="button" class="agents-wf-x" aria-label="${esc(tr('ui.close'))}">×</button>${html}`;
  fig.appendChild(wfBulle);
  const fr = fig.getBoundingClientRect(); const r = g.getBoundingClientRect();
  let x = r.right - fr.left + fig.scrollLeft + 12;
  if (x + 330 > Math.max(fig.scrollWidth, fig.clientWidth)) {
    const gauche = r.left - fr.left + fig.scrollLeft - 332;
    x = gauche > 0 ? gauche : Math.max(0, fig.clientWidth - 330);
  }
  wfBulle.style.left = `${x}px`;
  wfBulle.style.top = `${r.top - fr.top + fig.scrollTop}px`;
  wfBulle.querySelector('.agents-wf-x').addEventListener('click', wfFermerBulle);
  g.classList.add('sel');
}
const wfPreuvesHtml = (preuves) => preuves.map((p) => `<span class="${p.ok ? '' : 'agents-wf-ko'}"${p.ok ? '' : ` title="${esc(tr('agents.wf.proof-ko'))}"`}>${esc(p.projet ? `${p.projet} — ` : '')}${esc(p.fichier)}:${esc(p.ligne)}</span>`).join('<br>');
function wfOuvrirBulle(g) {
  const w = wfCarte.workflows.find((x) => x.id === wfChoisi);
  const e = w && w.etapes.find((x) => x.id === g.dataset.e);
  if (!e) return;
  const iss = (w.issues || []).find((i) => i.etape === e.id);
  const preuves = e.preuves || [];
  wfPoserBulle(g, `<span class="agents-wf-k">${esc(tr(`agents.wf.type.${wfType(e.type)}`))}${iss && WF_NATURES.includes(iss.nature) ? ` · ${esc(tr(`agents.wf.nature.${iss.nature}`))}` : ''}</span>
    <h4>${esc(e.titre)}</h4>${e.explication ? `<p>${esc(e.explication)}</p>` : ''}
    ${wfListe(tr('agents.wf.rules'), e.regles)}
    ${preuves.length ? `<div class="agents-wf-t">${esc(tr('agents.wf.code'))}</div><p class="agents-wf-code">${wfPreuvesHtml(preuves)}</p>` : ''}
    ${preuves.some((p) => p.ok) || (!preuves.length && e.type === 'fin') ? '' : `<p class="agents-wf-ko">${esc(tr('agents.wf.no-proof'))}</p>`}`);
}

function wfMontrer(id) {
  wfChoisi = id;
  wfFermerBulle();
  const w = wfCarte.workflows.find((x) => x.id === id);
  const box = $('#knowledgeWf');
  box.querySelectorAll('.agents-wf-choix button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.w === id)));
  const liens = (w.liens || []).filter((l) => wfCarte.workflows.some((x) => x.id === l.vers));
  box.querySelector('.agents-wf-fiche').innerHTML = `<h4>${esc(w.nom)}</h4>${w.but ? `<p>${esc(w.but)}</p>` : ''}
    <div class="agents-wf-bornes"><div><b>${esc(tr('agents.wf.starts'))}</b>${esc(w.declencheur)}</div><div><b>${esc(tr('agents.wf.ends'))}</b>${esc(w.resultat)}</div></div>
    ${(w.attention || []).length ? `<div class="agents-wf-attention"><b>${esc(tr('agents.wf.attention'))}</b><ul>${w.attention.map((a) => `<li>${esc(a)}</li>`).join('')}</ul></div>` : ''}
    ${liens.length ? `<div class="agents-wf-liens"><b>${esc(tr('agents.wf.linked'))}</b> ${liens.map((l) => `<button type="button" class="agents-wf-lien" data-w="${esc(l.vers)}" title="${esc(l.libelle)}">${esc(wfCarte.workflows.find((x) => x.id === l.vers).nom)}</button>`).join(' · ')}</div>` : ''}`;
  box.querySelector('.agents-wf-fig').innerHTML = wfSvg(w);
  wfvDessiner(); // la vue d'ensemble surligne le chemin du workflow choisi (`workflows-vue.js`)
}

/* Rend la carte d'une version dans `#knowledgeWf`. `carte` nulle : le message qui dit comment
   en obtenir une, et rien d'autre. */
function afficherCarteWorkflows(carte) {
  const box = $('#knowledgeWf');
  wfCarte = carte && (carte.workflows || []).length ? carte : null;
  wfFermerBulle();
  if (!wfCarte) { box.innerHTML = `<p class="muted">${esc(tr('agents.wf.none'))}</p>`; return; }
  const s = wfCarte.stats || {};
  box.innerHTML = `<div class="agents-wf-choix" role="group" aria-label="${esc(tr('agents.wf.ov.choose'))}">${wfCarte.workflows.map((w) => `<button type="button" class="btn btn-sm" data-w="${esc(w.id)}" aria-pressed="false">${esc(w.nom)}</button>`).join('')}</div>
    <p class="muted agents-wf-stats">${esc(tr('agents.wf.stats', { ok: s.preuves_ok || 0, total: s.preuves || 0, sans: s.sans_preuve || 0, n: s.sans_preuve || 0 }))}</p>
    <section class="agents-wfv"></section>
    <div class="agents-wf-fiche"></div><div class="agents-wf-fig"></div>${wfLegende()}`;
  wfMontrer(wfCarte.workflows[0].id);
}

onEl($('#knowledgeWf'), 'click', (e) => {
  const lien = e.target.closest('button[data-w]');
  if (lien) { wfMontrer(lien.dataset.w); return; }
  const g = e.target.closest('.agents-wf-etat, .agents-wfv-pas');
  if (g) { wfOuvrirBulle(g); return; }
  const c = e.target.closest('.agents-wfv-comp');
  if (c) { wfvOuvrirComposant(c); return; }
  if (wfBulle && !wfBulle.contains(e.target)) wfFermerBulle();
});
onEl($('#knowledgeWf'), 'keydown', (e) => {
  if (e.key === 'Escape' && wfBulle) { e.stopPropagation(); wfFermerBulle(); return; }
  const g = e.target.closest && e.target.closest('.agents-wf-etat, .agents-wfv-pas, .agents-wfv-comp');
  if (g && (e.key === 'Enter' || e.key === ' ')) {
    e.preventDefault();
    if (g.classList.contains('agents-wfv-comp')) wfvOuvrirComposant(g); else wfOuvrirBulle(g);
  }
});
