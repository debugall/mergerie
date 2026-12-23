'use strict';
/* LES CASES COCHÉES D'UNE LONGUE LISTE, VUES SANS LA FAIRE BOUGER.
   Une liste de dépôts à cocher en compte des dizaines. Remonter les cochés en tête au clic faisait sauter la ligne
   sous le curseur, et l'on perdait sa place à chaque case. La liste reste donc immobile ; au-dessus, un résumé :
   le nombre, une pastille par coché (✕ décoche, le nom amène à la ligne), et « Cochés seulement », qui masque les
   autres sans rien décocher — cumulable avec le filtre de l'écran, qui masque par `hidden`, celui-ci par un attribut.

   `boite` : l'élément STABLE qui contient les lignes (une liste redessinée à l'intérieur est suivie par un
   observateur) ; le résumé se pose juste avant `avant`, ou avant `boite`. Une case cochée par le code, sans
   événement, se rattrape par `selectionMaj(boite)`. */
const SEL_PASTILLES = 12;   // au-delà, « +N » : la pastille de trop renvoie à « Cochés seulement »
const selOptions = new WeakMap();

function selectionCochee(boite, { ligne, coche, nom = null, avant = null, vide = null }) {
  if (!boite || selOptions.has(boite)) return;
  const resume = document.createElement('div');
  resume.className = 'sel-resume';
  (avant || boite).before(resume);
  selOptions.set(boite, { ligne, coche, nom, vide, resume, prevu: false });
  boite.addEventListener('change', (e) => { if (e.target.matches && e.target.matches(coche)) selectionMaj(boite); });
  // Un écran qui redessine ses lignes (innerHTML) : le résumé suit sans qu'il ait à le dire.
  new MutationObserver(() => selPlanifier(boite)).observe(boite, { childList: true, subtree: true });
  resume.addEventListener('click', (e) => selClic(boite, e));
  selectionMaj(boite);
}

function selPlanifier(boite) {
  const o = selOptions.get(boite);
  if (!o || o.prevu) return;
  o.prevu = true;
  queueMicrotask(() => { o.prevu = false; selectionMaj(boite); });
}

const selNomDe = (o, l) => (o.nom ? o.nom(l) : ((l.querySelector('label span') || l.querySelector('span') || l).textContent || '').trim());

function selectionMaj(boite) {
  const o = selOptions.get(boite);
  if (!o) return;
  const lignes = $$(o.ligne, boite);
  const cochees = [];
  lignes.forEach((l, i) => {
    const c = l.querySelector(o.coche);
    const oui = !!(c && c.checked);
    if (oui) cochees.push({ i, nom: selNomDe(o, l) });
    l.dataset.selIndex = String(i);
    if (oui) delete l.dataset.selOff; else l.dataset.selOff = '1';
  });
  // Plus rien de coché : « Cochés seulement » montrerait une liste vide, on rend la liste entière.
  if (!cochees.length) delete boite.dataset.selSeuls;
  const seuls = !!boite.dataset.selSeuls;
  const html = cochees.length
    ? `<span class="sel-compte">${esc(tr('ui.sel.count', { n: cochees.length, count: cochees.length }))}</span>`
      + cochees.slice(0, SEL_PASTILLES).map((c) => `<span class="sel-pastille"><button type="button" class="sel-aller" data-sel-aller="${c.i}" title="${esc(tr('ui.sel.go'))}">${esc(c.nom)}</button><button type="button" class="sel-retirer" data-sel-retirer="${c.i}" aria-label="${esc(tr('ui.sel.remove', { name: c.nom }))}" title="${esc(tr('ui.sel.remove', { name: c.nom }))}">×</button></span>`).join('')
      + (cochees.length > SEL_PASTILLES ? `<button type="button" class="sel-plus" data-sel-seuls-on>${esc(tr('ui.sel.more', { n: cochees.length - SEL_PASTILLES }))}</button>` : '')
      + `<button type="button" class="btn btn-sm sel-seuls" data-sel-seuls aria-pressed="${seuls}" title="${esc(tr('ui.sel.only-tip'))}">${esc(tr('ui.sel.only'))}</button>`
    : `<span class="muted sel-compte">${esc(o.vide || tr('ui.sel.none'))}</span>`;
  if (o.resume.innerHTML !== html) o.resume.innerHTML = html;
}

function selClic(boite, e) {
  const o = selOptions.get(boite);
  const b = e.target.closest && e.target.closest('button');
  if (!o || !b) return;
  const ligneN = (n) => $$(o.ligne, boite).find((l) => l.dataset.selIndex === String(n));
  if (b.dataset.selRetirer != null) {
    const c = (ligneN(b.dataset.selRetirer) || document.createElement('i')).querySelector(o.coche);
    if (c) { c.checked = false; c.dispatchEvent(new Event('change', { bubbles: true })); }
    return;
  }
  if (b.dataset.selAller != null) {
    const l = ligneN(b.dataset.selAller);
    if (!l) return;
    l.scrollIntoView({ block: 'nearest' });
    l.classList.remove('sel-eclat');
    void l.offsetWidth;   // relancer l'animation si l'on clique deux fois de suite
    l.classList.add('sel-eclat');
    return;
  }
  if (b.hasAttribute('data-sel-seuls') || b.hasAttribute('data-sel-seuls-on')) {
    if (boite.dataset.selSeuls && !b.hasAttribute('data-sel-seuls-on')) delete boite.dataset.selSeuls;
    else boite.dataset.selSeuls = '1';
    selectionMaj(boite);
  }
}
