'use strict';
/* LA VUE D'ENSEMBLE de la carte des workflows, au-dessus des diagrammes d'état.
   Un schéma d'architecture : chaque composant du sujet dessiné UNE fois, dans le couloir de sa
   couche (écrans, API, asynchrone, données, externe — « autre » pour un composant déduit qu'on
   n'a pas su ranger), les liaisons de tous les workflows en trait pâle, et le workflow choisi
   (`wfChoisi`, le même que celui du diagramme d'état) tracé en couleur d'accent, ses étapes
   numérotées dans leur ordre réel. Un numéro ouvre la bulle de l'étape — la même que dans le
   diagramme ; un composant, son rôle, sa preuve et les workflows qui le traversent.
   Sans bibliothèque, comme `workflows.js`, et embarquée telle quelle dans l'export HTML. */

const WFV_COUCHES = ['ecran', 'api', 'async', 'donnees', 'externe', 'autre'];
// Hauteur d'une boîte, écart entre deux, haut des couloirs ; la LARGEUR suit la place disponible.
const WFV_BH = 44; const WFV_GY = 24; const WFV_TOP = 46;
let wfvObs = null;
let wfvLargeur = 0;

const wfvCouche = (c) => (WFV_COUCHES.includes(c) ? c : 'autre');

/* Les liaisons d'un workflow, de composant à composant : ses transitions, ou l'ordre des étapes
   s'il n'en a pas. Une transition qui reste dans le même composant ne trace rien. */
function wfvLiaisons(w) {
  const comp = new Map(w.etapes.map((e) => [e.id, e.composant]));
  const tr0 = (w.transitions || []).length ? w.transitions
    : w.etapes.slice(1).map((e, i) => ({ de: w.etapes[i].id, vers: e.id, async: false }));
  return tr0.map((t) => ({ a: comp.get(t.de), b: comp.get(t.vers), async: !!t.async }))
    .filter((l) => l.a && l.b && l.a !== l.b);
}

/* Couloirs et positions : seuls les couloirs occupés, et dans chacun les composants rangés par
   l'endroit moyen où les workflows les traversent — moins de croisements, sans calcul lourd.
   Les couloirs se partagent `dispo` (la largeur de la section), entre 172 et 236 px chacun :
   au-delà de cinq ou six, la figure défile. */
function wfvDisposer(carte, dispo = 0) {
  const connus = new Set((carte.composants || []).map((c) => c.id));
  const rang = new Map();
  for (const w of carte.workflows) {
    w.etapes.forEach((e, i) => {
      if (!connus.has(e.composant)) return;
      const r = rang.get(e.composant) || [];
      r.push(i / Math.max(1, w.etapes.length - 1));
      rang.set(e.composant, r);
    });
  }
  const moy = (id) => { const r = rang.get(id) || [1]; return r.reduce((s, x) => s + x, 0) / r.length; };
  const couloirs = WFV_COUCHES.map((k) => ({ k, comps: (carte.composants || []).filter((c) => wfvCouche(c.couche) === k) }))
    .filter((l) => l.comps.length);
  const lw = dispo ? Math.max(172, Math.min(236, Math.floor((dispo - 26) / Math.max(1, couloirs.length)))) : 236;
  const bw = lw - 52;
  const pos = new Map();
  couloirs.forEach((l, i) => {
    l.comps.sort((a, b) => moy(a.id) - moy(b.id));
    l.comps.forEach((c, j) => pos.set(c.id, { i, j, bw, x: 12 + i * lw + (lw - bw) / 2, y: WFV_TOP + j * (WFV_BH + WFV_GY) }));
  });
  const hauteur = WFV_TOP + Math.max(1, ...couloirs.map((l) => l.comps.length)) * (WFV_BH + WFV_GY) + 8;
  return { couloirs, pos, lw, bw, largeur: 24 + couloirs.length * lw, hauteur };
}

// Le tracé d'une liaison : bord à bord entre deux couloirs, en arc à droite dans un même couloir.
function wfvTrace(P, a, b, decal = 0) {
  const pa = P.get(a); const pb = P.get(b);
  const ya = pa.y + WFV_BH / 2 + decal; const yb = pb.y + WFV_BH / 2 + decal;
  if (pa.i === pb.i) {
    const x = pa.x + pa.bw; const bombe = 26 + Math.abs(pa.j - pb.j) * 6;
    return `M${x},${ya} C${x + bombe},${ya} ${x + bombe},${yb} ${x + 3},${yb}`;
  }
  const versDroite = pa.i < pb.i;
  const x1 = versDroite ? pa.x + pa.bw : pa.x; const x2 = versDroite ? pb.x - 3 : pb.x + pb.bw + 3;
  const m = (x2 - x1) / 2;
  return `M${x1},${ya} C${x1 + m},${ya} ${x2 - m},${yb} ${x2},${yb}`;
}

function wfvSvg(carte, w, dispo = 0) {
  const G = wfvDisposer(carte, dispo);
  const P = G.pos; const BW = G.bw;
  const fonds = G.couloirs.map((l, i) => `<rect class="agents-wfv-couloir" x="${12 + i * G.lw + 4}" y="4" width="${G.lw - 8}" height="${G.hauteur - 8}" rx="8"/>
    <text class="agents-wfv-tete" x="${12 + i * G.lw + G.lw / 2}" y="27" text-anchor="middle">${esc(tr(`agents.wf.ov.couche.${l.k}`))} · ${l.comps.length}</text>`).join('');
  // Toutes les liaisons, une fois chacune et sans sens : le fond sur lequel le chemin se lit.
  const vues = new Set(); let pales = '';
  for (const x of carte.workflows) {
    for (const l of wfvLiaisons(x)) {
      const cle = [l.a, l.b].sort().join('|');
      if (vues.has(cle) || !P.has(l.a) || !P.has(l.b)) continue;
      vues.add(cle);
      pales += `<path class="agents-wfv-lien" d="${wfvTrace(P, l.a, l.b)}"/>`;
    }
  }
  const surChemin = new Set(w ? w.etapes.map((e) => e.composant).filter((c) => P.has(c)) : []);
  let chemin = '';
  if (w) {
    const faits = new Set();
    for (const l of wfvLiaisons(w)) {
      if (!P.has(l.a) || !P.has(l.b) || faits.has(`${l.a}>${l.b}`)) continue;
      faits.add(`${l.a}>${l.b}`);
      // L'aller et le retour entre deux mêmes composants ne se superposent pas.
      const decal = faits.has(`${l.b}>${l.a}`) ? 6 : 0;
      chemin += `<path class="agents-wfv-chemin${l.async ? ' agents-wfv-async' : ''}" d="${wfvTrace(P, l.a, l.b, decal)}" marker-end="url(#wfvM)"/>`;
    }
  }
  const boites = (carte.composants || []).filter((c) => P.has(c.id)).map((c) => {
    const p = P.get(c.id); const ll = wfCouper(c.nom, Math.floor(BW / 7.4));
    const cls = ['agents-wfv-comp', w ? (surChemin.has(c.id) ? 'agents-wfv-on' : 'agents-wfv-pale') : '',
      c.derive ? 'agents-wfv-derive' : '', c.preuve && !c.preuve.ok ? 'agents-wfv-sans' : ''].filter(Boolean).join(' ');
    return `<g class="${cls}" data-c="${esc(c.id)}" tabindex="0" role="button" aria-label="${esc(c.nom)}" transform="translate(${p.x},${p.y})">
      <rect class="agents-wfv-boite" width="${BW}" height="${WFV_BH}" rx="7"/>${ll.map((t, i) => `<text class="agents-wfv-nom" x="${BW / 2}" y="${WFV_BH / 2 + 4 + (i - (ll.length - 1) / 2) * 15}" text-anchor="middle">${esc(t)}</text>`).join('')}</g>`;
  }).join('');
  // Les numéros : l'ordre réel des étapes, posés en rang sur le bord haut de leur composant.
  let pas = '';
  if (w) {
    const parComp = new Map();
    w.etapes.forEach((e, i) => {
      if (!P.has(e.composant)) return;
      const k = (parComp.get(e.composant) || 0); parComp.set(e.composant, k + 1);
      const p = P.get(e.composant);
      const parLigne = Math.max(4, Math.floor((BW - 8) / 21));
      const ligne = Math.floor(k / parLigne); const cx = p.x + 14 + (k % parLigne) * 21; const cy = ligne ? p.y + WFV_BH : p.y;
      pas += `<g class="agents-wfv-pas" data-e="${esc(e.id)}" data-n="${i + 1}" tabindex="0" role="button" aria-label="${esc(tr('agents.wf.ov.step-aria', { n: i + 1, title: e.titre }))}" transform="translate(${cx},${cy})"><circle r="9.5"/><text y="4" text-anchor="middle">${i + 1}</text><title>${esc(e.titre)}</title></g>`;
    });
  }
  const mk = '<marker id="wfvM" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path class="agents-wfv-pointe" d="M0,0 L10,5 L0,10 z"/></marker>';
  return `<svg width="${G.largeur}" height="${G.hauteur}" role="img" aria-label="${esc(tr('agents.wf.ov.aria', { name: w ? w.nom : '' }))}"><defs>${mk}</defs>${fonds}${pales}${boites}${chemin}${pas}</svg>`;
}

/* (Re)dessine la vue d'ensemble pour le workflow choisi. Appelée par `wfMontrer`, et quand la
   largeur de la section change (onglet masqué au premier rendu, fenêtre redimensionnée). */
function wfvDessiner() {
  const box = $('#knowledgeWf .agents-wfv');
  if (!box || !wfCarte) return;
  const comps = wfCarte.composants || [];
  if (!comps.length) { box.hidden = true; return; }
  box.hidden = false;
  wfvLargeur = box.clientWidth;
  if (typeof ResizeObserver === 'function') {
    if (wfvObs) wfvObs.disconnect();
    wfvObs = new ResizeObserver(() => {
      const b = $('#knowledgeWf .agents-wfv');
      if (b && b.clientWidth && Math.abs(b.clientWidth - wfvLargeur) > 8) wfvDessiner();
    });
    wfvObs.observe(box);
  }
  const w = wfCarte.workflows.find((x) => x.id === wfChoisi) || null;
  const ech = (forme, cle) => `<span><svg width="26" height="16">${forme}</svg>${esc(tr(cle))}</span>`;
  box.innerHTML = `<h4>${esc(tr('agents.wf.ov.title'))}</h4>
    <p class="muted agents-wfv-aide">${esc(tr('agents.wf.ov.hint'))}${comps.every((c) => c.derive) ? ` ${esc(tr('agents.wf.ov.derived-all'))}` : ''}</p>
    <div class="agents-wfv-fig">${wfvSvg(wfCarte, w, wfvLargeur)}</div>
    <div class="agents-wf-legende">
      ${ech('<path class="agents-wfv-chemin" d="M1,8 H25"/>', 'agents.wf.ov.leg.path')}
      ${ech('<path class="agents-wfv-chemin agents-wfv-async" d="M1,8 H25"/>', 'agents.wf.leg.async')}
      ${ech('<path class="agents-wfv-lien" d="M1,8 H25"/>', 'agents.wf.ov.leg.other')}
      ${ech('<rect class="agents-wfv-boite agents-wfv-derive-leg" x="1" y="1" width="24" height="14" rx="4"/>', 'agents.wf.ov.leg.derived')}</div>`;
}

/* La bulle d'un composant : sa couche, son rôle, sa preuve, et les workflows qui le traversent
   — un bouton par workflow, qui le choisit (le clic est pris par `workflows.js`). */
function wfvOuvrirComposant(g) {
  const c = (wfCarte.composants || []).find((x) => x.id === g.dataset.c);
  if (!c) return;
  const passent = wfCarte.workflows.map((w) => ({ w, n: w.etapes.map((e, i) => (e.composant === c.id ? i + 1 : 0)).filter(Boolean) }))
    .filter((x) => x.n.length);
  wfPoserBulle(g, `<span class="agents-wf-k">${esc(tr(`agents.wf.ov.couche.${wfvCouche(c.couche)}`))}${c.derive ? ` · ${esc(tr('agents.wf.ov.derived'))}` : ''}</span>
    <h4>${esc(c.nom)}</h4>${c.role ? `<p>${esc(c.role)}</p>` : ''}${c.derive ? `<p class="muted">${esc(tr('agents.wf.ov.derived-hint'))}</p>` : ''}
    ${c.preuve ? `<div class="agents-wf-t">${esc(tr('agents.wf.code'))}</div><p class="agents-wf-code">${wfPreuvesHtml([c.preuve])}</p>` : ''}
    <div class="agents-wf-t">${esc(tr('agents.wf.ov.passes'))}</div>
    ${passent.length ? `<ul class="agents-wfv-passent">${passent.map((x) => `<li><button type="button" class="agents-wf-lien" data-w="${esc(x.w.id)}">${esc(x.w.nom)}</button> <span class="muted">${esc(tr('agents.wf.ov.steps', { n: x.n.length, list: x.n.join(', ') }))}</span></li>`).join('')}</ul>`
    : `<p class="muted">${esc(tr('agents.wf.ov.passes-none'))}</p>`}`);
}
