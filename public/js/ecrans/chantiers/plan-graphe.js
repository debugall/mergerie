'use strict';
/* LE GRAPHE D'UN PLAN : ce qui se fait avant quoi, et ce qui peut se faire EN PARALLÈLE.
 *
 * Une colonne par étape (le serveur les calcule : `levels`), de gauche à droite ; les points d'une même colonne
 * n'attendent rien l'un de l'autre. Un trait relie un point à chacun de ses prérequis. Chaque nœud est un bouton :
 * le cliquer montre le détail du point sous le graphe. Validé : vert ; traité : vert et coché — et l'état est écrit
 * dans le nœud, la couleur seule ne dit rien à qui ne la voit pas.
 *
 * Les nœuds sont du HTML posé en absolu sur un SVG qui ne porte que les traits : un libellé long se coupe par une
 * ellipse, le bouton se parcourt au clavier, et les deux thèmes viennent des mêmes variables que le reste. */
const PLAN_GRAPHE = { l: 208, h: 58, dx: 54, dy: 12, tete: 24 };

function planGrapheHtml(v, selection) {
  const items = v.items || [];
  const niveaux = (v.levels || []).filter((n) => n.length);
  if (!items.length || !niveaux.length) return '';
  const g = PLAN_GRAPHE;
  const par = new Map(items.map((x) => [x.ref, x]));
  const pos = new Map();
  niveaux.forEach((refs, c) => refs.forEach((ref, r) => pos.set(ref, { x: c * (g.l + g.dx), y: g.tete + r * (g.h + g.dy) })));
  const largeur = niveaux.length * g.l + (niveaux.length - 1) * g.dx;
  const hauteur = g.tete + Math.max(...niveaux.map((n) => n.length)) * (g.h + g.dy) - g.dy;
  const traits = items.flatMap((x) => (x.after || []).map((a) => {
    const p = pos.get(a); const q = pos.get(x.ref);
    if (!p || !q) return '';
    const [x1, y1, x2, y2] = [p.x + g.l, p.y + g.h / 2, q.x, q.y + g.h / 2];
    const m = Math.max(24, (x2 - x1) / 2);
    const vif = selection && (selection === a || selection === x.ref);
    return `<path class="plan-trait${vif ? ' is-sel' : ''}" d="M${x1} ${y1} C${x1 + m} ${y1} ${x2 - m} ${y2} ${x2} ${y2}" />`;
  })).join('');
  const tetes = niveaux.map((refs, c) => `<span class="plan-etape" style="left:${c * (g.l + g.dx)}px;width:${g.l}px">${esc(tr('jira.plan.point.etape', { n: c + 1 }))}${
    refs.length > 1 ? ` <span class="muted">· ${esc(tr('jira.plan.point.parallele', { n: refs.length }))}</span>` : ''}</span>`).join('');
  const noeuds = niveaux.flat().map((ref) => {
    const x = par.get(ref); const p = pos.get(ref);
    if (!x) return '';
    const etat = tr(`jira.plan.item.state.${x.state}`);
    const marque = x.state === 'done' ? `${svgIco('check')}${esc(etat)}` : x.state === 'validated' ? esc(etat) : (x.new ? esc(tr('jira.plan.new-status')) : '');
    const nom = x.jira ? `${x.ref} → ${x.jira.key}` : x.ref;
    return `<button type="button" class="plan-noeud is-${esc(x.state)}${x.new ? ' is-new' : ''}${selection === ref ? ' is-sel' : ''}" data-point="${esc(ref)}"
        data-cherche="${esc(`${nom} ${x.title || ''}`.toLowerCase())}" aria-pressed="${selection === ref}"
        aria-label="${esc(`${nom} — ${x.title || ''} — ${etat}`)}" title="${esc(`${nom} — ${x.title || ''}`)}"
        style="left:${p.x}px;top:${p.y}px;width:${g.l}px;height:${g.h}px">
      <span class="plan-noeud-tete"><span class="plan-noeud-ref">${esc(nom)}</span><span class="plan-noeud-etat">${marque}</span></span>
      <span class="plan-noeud-titre">${esc(x.title || '')}</span>
    </button>`;
  }).join('');
  return `<div class="plan-graphe-cadre" tabindex="0" role="group" aria-label="${esc(tr('jira.plan.point.graphe'))}">
      <div class="plan-graphe" style="width:${largeur}px;height:${hauteur}px">
        <svg class="plan-traits" width="${largeur}" height="${hauteur}" viewBox="0 0 ${largeur} ${hauteur}" aria-hidden="true">${traits}</svg>
        ${tetes}${noeuds}
      </div>
    </div>`;
}
