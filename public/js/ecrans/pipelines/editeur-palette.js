'use strict';
/* LA PALETTE DE L'ÉDITEUR (pipeline.md, « Éditeur », « L'aide de la palette ») : les types du catalogue par
   famille, le champ « Chercher un nœud » — qui cherche aussi dans la phrase et le « Quand l'utiliser » de
   l'aide —, un bouton `?` par élément (la fiche, aide.js) et un `+` (poser sans souris). Glisser un élément
   sur le canevas le pose dans la case visée. Et le petit menu « choisir un type », qui sert à insérer un
   nœud sur une flèche, à en changer le type, à en créer un depuis « Ensuite → ». */

const PLED_FAMILLES = ['declencheur', 'operation', 'controle'];

const plEdSansAccent = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
function plEdChercheType(type) {
  return plEdSansAccent([plEdNomType(type), plEdLib(`pl.aide.${type}.phrase`, ''), plEdLib(`pl.aide.${type}.quand`, '')].join(' '));
}
function plEdTypesParFamille(ed) {
  return PLED_FAMILLES.map((famille) => ({ famille, types: (ed.cat.types || []).filter((t) => t.famille === famille) })).filter((g) => g.types.length);
}
/* Masquer ce qui ne correspond pas, et le titre d'une famille dont plus rien ne reste. */
function plEdFiltrerTypes(liste, saisie) {
  const q = plEdSansAccent(saisie).trim();
  let visibles = 0;
  for (const el of $$('[data-cherche]', liste)) { el.hidden = !!q && !el.dataset.cherche.includes(q); if (!el.hidden) visibles += 1; }
  for (const h of $$('[data-famille]', liste)) h.hidden = !$$(`[data-cherche][data-de-famille="${h.dataset.famille}"]`, liste).some((el) => !el.hidden);
  const vide = liste.querySelector('[data-no-match]');
  if (vide) vide.hidden = visibles > 0;
}

function plEdPaletteRendre(ed) {
  const el = ed.els.palette;
  const groupes = plEdTypesParFamille(ed).map((g) => `<h4 class="pl-palette-famille" data-famille="${g.famille}">${esc(plEdLib(`pl.famille.${g.famille}`, g.famille))}</h4>`
    + g.types.map((t) => {
      const nom = plEdNomType(t.type);
      return `<div class="pl-palette-el" data-type="${esc(t.type)}" data-teinte="${plEdTeinte(ed, t.type)}" data-de-famille="${g.famille}" data-cherche="${esc(plEdChercheType(t.type))}">
        <span class="pl-palette-nom"${t.plugin ? ` title="${esc(tr('pled.palette.plugin', { nom: t.plugin }))}"` : ''}>${esc(nom)}${t.plugin ? ' <span class="pl-palette-plugin">⧉</span>' : ''}</span>
        ${ed.editable ? `<button type="button" class="pl-palette-plus" data-ajouter="${esc(t.type)}" title="${esc(tr('pled.palette.ajouter', { nom }))}" aria-label="${esc(tr('pled.palette.ajouter', { nom }))}">+</button>` : ''}
        <button type="button" class="pl-aide-bouton" data-aide="${esc(t.type)}" aria-expanded="false" title="${esc(tr('pled.aide.a-quoi', { nom }))}" aria-label="${esc(tr('pled.aide.a-quoi', { nom }))}">?</button>
      </div>`;
    }).join('')).join('');
  el.innerHTML = `<input type="search" class="search pl-palette-cherche" autocomplete="off" placeholder="${esc(tr('pled.palette.chercher'))}" aria-label="${esc(tr('pled.palette.chercher'))}" />
    <div class="pl-palette-liste">${groupes}<p class="pl-palette-vide" data-no-match hidden>${esc(tr('pled.palette.aucun'))}</p></div>`;
  const liste = el.querySelector('.pl-palette-liste');
  const champ = el.querySelector('.pl-palette-cherche');
  champ.addEventListener('input', () => plEdFiltrerTypes(liste, champ.value));
  liste.addEventListener('click', (e) => {
    const aide = e.target.closest('[data-aide]');
    if (aide) { plEdAideBasculer(ed, aide.dataset.aide, aide); return; }
    const plus = e.target.closest('[data-ajouter]');
    if (plus) ed.ajouter(plus.dataset.ajouter, null);
  });
  if (ed.editable) liste.addEventListener('pointerdown', (e) => { const item = e.target.closest('.pl-palette-el'); if (item && e.button === 0 && !e.target.closest('button')) plEdGlisserDePalette(ed, e, item); });
}

/* Glisser un élément de la palette : une étiquette suit le pointeur, la case visée s'allume, et le nœud s'y pose. */
function plEdGlisserDePalette(ed, ev, item) {
  ev.preventDefault();
  const type = item.dataset.type;
  const depart = { x: ev.clientX, y: ev.clientY };
  let fantome = null, visee = null;
  const surZone = (e) => {
    const sous = document.elementFromPoint(e.clientX, e.clientY);
    return !!sous && ed.els.zone.contains(sous) && !sous.closest('.pl-outils, .pl-fiche, .pl-avis');
  };
  const bouger = (e) => {
    if (!fantome) {
      if (Math.hypot(e.clientX - depart.x, e.clientY - depart.y) < 5) return;
      fantome = document.createElement('div');
      fantome.className = 'pl-palette-fantome';
      fantome.dataset.teinte = item.dataset.teinte;
      fantome.textContent = plEdNomType(type);
      ed.racine.appendChild(fantome);
      ed.geste = 'palette';
    }
    fantome.style.left = `${e.clientX + 10}px`; fantome.style.top = `${e.clientY + 8}px`;
    if (surZone(e)) { const p = ed.versPlan(e.clientX, e.clientY); visee = plEdCibleA(ed, p.x, p.y); plEdMontrerCible(ed, visee.rect); }
    else { visee = null; plEdMontrerCible(ed, null); }
  };
  const finir = (e) => {
    window.removeEventListener('pointermove', bouger);
    window.removeEventListener('pointerup', finir);
    window.removeEventListener('pointercancel', finir);
    if (!fantome) return;
    fantome.remove();
    ed.geste = null;
    plEdMontrerCible(ed, null);
    if (e.type === 'pointerup' && visee && surZone(e)) { ed.ajouter(type, visee.cible); ed.els.zone.focus({ preventScroll: true }); }
  };
  window.addEventListener('pointermove', bouger);
  window.addEventListener('pointerup', finir);
  window.addEventListener('pointercancel', finir);
}

/* Le menu « choisir un type » : une recherche, les types par famille. Rend le type choisi, ou null (Échap,
   clic ailleurs). `sauf` : un type à ne pas proposer (celui qu'on quitte). */
function plEdChoisirType(ed, { x, y, titre, sauf = null, ancre = null } = {}) {
  const precedent = ed.racine.querySelector('.pl-menu');
  if (precedent) precedent.dispatchEvent(new CustomEvent('pl-fermer'));
  const menu = document.createElement('div');
  menu.className = 'pl-menu';
  menu.setAttribute('role', 'dialog');
  menu.setAttribute('aria-label', titre || tr('pled.menu.type'));
  menu.innerHTML = `<p class="pl-menu-titre">${esc(titre || tr('pled.menu.type'))}</p>
    <input type="search" class="search pl-menu-cherche" autocomplete="off" placeholder="${esc(tr('pled.palette.chercher'))}" aria-label="${esc(tr('pled.palette.chercher'))}" />
    <div class="pl-menu-liste">${plEdTypesParFamille(ed).map((g) => `<h4 class="pl-palette-famille" data-famille="${g.famille}">${esc(plEdLib(`pl.famille.${g.famille}`, g.famille))}</h4>`
      + g.types.filter((t) => t.type !== sauf).map((t) => `<button type="button" class="pl-menu-el" data-choix="${esc(t.type)}" data-teinte="${plEdTeinte(ed, t.type)}" data-de-famille="${g.famille}" data-nom="${esc(plEdSansAccent(plEdNomType(t.type)))}" data-cherche="${esc(plEdChercheType(t.type))}">${esc(plEdNomType(t.type))}</button>`).join('')).join('')}
      <p class="pl-palette-vide" data-no-match hidden>${esc(tr('pled.palette.aucun'))}</p></div>`;
  ed.racine.appendChild(menu);
  const r = ancre ? ancre.getBoundingClientRect() : null;
  const gx = r ? r.left : x, gy = r ? r.bottom + 4 : y;
  menu.style.left = `${Math.max(8, Math.min(gx, window.innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(gy, window.innerHeight - menu.offsetHeight - 8))}px`;
  const champ = menu.querySelector('.pl-menu-cherche'), liste = menu.querySelector('.pl-menu-liste');
  return new Promise((resoudre) => {
    const fermer = (type) => {
      document.removeEventListener('pointerdown', dehors, true);
      menu.remove();
      if (ancre && ancre.isConnected) ancre.focus();
      resoudre(type || null);
    };
    function dehors(e) { if (!menu.contains(e.target)) fermer(null); }
    menu.addEventListener('pl-fermer', () => fermer(null));
    champ.addEventListener('input', () => plEdFiltrerTypes(liste, champ.value));
    liste.addEventListener('click', (e) => { const b = e.target.closest('[data-choix]'); if (b) fermer(b.dataset.choix); });
    menu.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); fermer(null); }
      else if (e.key === 'Enter' && e.target === champ) {
        // Entrée prend le seul qui reste — ou, à plusieurs, le premier dont le NOM contient la saisie (la recherche lit aussi l'aide).
        const restants = $$('[data-choix]', liste).filter((b) => !b.hidden);
        const q = plEdSansAccent(champ.value).trim();
        const vise = restants.length === 1 ? restants[0] : (q ? restants.find((b) => b.dataset.nom.includes(q)) : null);
        if (vise) { e.preventDefault(); fermer(vise.dataset.choix); }
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const restants = $$('[data-choix]', liste).filter((b) => !b.hidden);
        const i = restants.indexOf(document.activeElement);
        const suivant = restants[(i + (e.key === 'ArrowDown' ? 1 : -1) + restants.length) % restants.length] || restants[0];
        if (suivant) { e.preventDefault(); suivant.focus(); }
      }
    });
    document.addEventListener('pointerdown', dehors, true);
    champ.focus();
  });
}
