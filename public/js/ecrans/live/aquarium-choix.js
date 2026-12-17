'use strict';
/* Live, l'aquarium : QUELS DÉPÔTS Y NAGENT. Par défaut, les onze plus actifs de la semaine (une alvéole chacun, dans
   `carte.js`). Le bouton « Dépôts » ouvre la liste de TOUS les dépôts suivis, avec sa recherche (qui masque des
   lignes sans rien décocher), pour en montrer ou en masquer — onze au plus à la fois.
   Le choix ne s'enregistre nulle part : il vit le temps de la page, un rechargement rend l'affichage par défaut.
   EN PLEIN ÉCRAN (`liveAquaPlein`), l'aquarium couvre tout le Live et prend vingt-quatre dépôts au lieu de onze ;
   en sortant, les onze premiers du même choix restent. */
const liveAquaChoix = { montres: null, cle: '' };   // `montres` : null = par défaut, sinon l'ensemble des projets choisis

// Les dépôts de l'aquarium, dans l'ordre de l'activité (le plus actif au centre) : le choix, sinon les plus actifs.
function liveAquaMontres(tous) {
  const liste = tous || [];
  const choisis = liveAquaChoix.montres ? liste.filter((d) => liveAquaChoix.montres.has(d.project)) : liste;
  return choisis.slice(0, liveAlveoles().length);
}

/* La liste : bâtie quand les dépôts suivis changent, sinon seulement ses cases remises à jour — une relecture du Live
   (toutes les trois minutes) ne fait perdre ni la recherche ni la case qui a le focus. */
function liveAquaChoixRendre() {
  const box = $('#liveAquaDepots');
  const panneau = $('#liveAquaChoix');
  if (!box || !panneau || panneau.hidden) return;
  const tous = liveCarteEtat.tous || [];
  const cle = tous.map((d) => d.project).join('\n');
  if (cle !== liveAquaChoix.cle || !box.firstElementChild) {
    liveAquaChoix.cle = cle;
    box.innerHTML = tous.length
      ? tous.map((d) => `<label class="repo-multi-item" data-cherche="${esc(d.project.toLowerCase())}"><input type="checkbox" value="${esc(d.project)}" /> <span class="live-aqua-choix-nom">${esc(d.project)}</span> <span class="muted live-aqua-choix-act">${esc(tr('live.aqua.pick.activity', { n: d.activite }))}</span></label>`).join('')
        + `<span class="muted" data-no-match hidden>${esc(tr('live.aqua.pick.no-match'))}</span>`
      : `<span class="muted">${esc(tr('live.map.empty'))}</span>`;
    filtrerLignes($('#liveAquaDepotsFilter'), box);
  }
  const montres = new Set(liveAquaMontres(tous).map((d) => d.project));
  const plein = montres.size >= liveAlveoles().length;
  $$('input[type="checkbox"]', box).forEach((c) => {
    c.checked = montres.has(c.value);
    c.disabled = !c.checked && plein;   // onze alvéoles : il faut en masquer un pour en montrer un autre
  });
  $('#liveAquaChoixNote').textContent = tr(plein ? 'live.aqua.pick.full' : 'live.aqua.pick.count', { n: montres.size, max: liveAlveoles().length });
  $('#liveAquaDefaut').disabled = !liveAquaChoix.montres;
}

function liveAquaChoixOuvrir(ouvrir) {
  const panneau = $('#liveAquaChoix');
  if (!panneau) return;
  panneau.hidden = !ouvrir;
  $$('#liveCarte .live-aqua-choisir').forEach((b) => b.setAttribute('aria-expanded', String(ouvrir)));
  if (!ouvrir) return;
  liveAquaChoixRendre();
  $('#liveAquaDepotsFilter').focus();
}

document.addEventListener('click', (e) => {
  if (!e.target.closest) return;
  if (e.target.closest('#liveCarte .live-aqua-choisir, #liveCarte .live-carte-reste')) {
    liveAquaChoixOuvrir($('#liveAquaChoix').hidden);
    return;
  }
  if (e.target.closest('#liveCarte .live-aqua-plein')) { liveAquaPlein(!liveCarteEtat.plein); return; }
  if (e.target.closest('#liveAquaFermer')) { liveAquaChoixOuvrir(false); return; }
  if (e.target.closest('#liveAquaDefaut')) {
    liveAquaChoix.montres = null;
    liveRendreCarte(liveCarteEtat.tous);
    return;
  }
  // Un clic ailleurs referme le panneau.
  const panneau = $('#liveAquaChoix');
  if (panneau && !panneau.hidden && !e.target.closest('#liveAquaChoix')) liveAquaChoixOuvrir(false);
});
/* L'aquarium en plein écran : la zone couvre le Live (`.is-aqua-plein`), reste en veille même si des agents
   travaillent (`liveBasculer`), et la carte se redessine sur la grille de vingt-quatre places. */
function liveAquaPlein(plein) {
  const zone = $('#liveVue .live-zone[data-zone="agents"]');
  if (!zone || liveCarteEtat.plein === plein) return;
  liveCarteEtat.plein = plein;
  zone.classList.toggle('is-aqua-plein', plein);
  liveBasculer();
  liveRendreCarte(liveCarteEtat.tous);
  const b = $('#liveCarte .live-aqua-plein');
  if (b) b.focus();
}

/* Échap ferme d'abord le panneau, puis le plein écran — un pas à la fois. En capture, avant `live.js` qui
   fermerait tout le Live. */
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  const panneau = $('#liveAquaChoix');
  if (panneau && !panneau.hidden) {
    e.stopPropagation();
    liveAquaChoixOuvrir(false);
    const b = $('#liveCarte .live-aqua-choisir');
    if (b) b.focus();
  } else if (liveCarteEtat.plein) {
    e.stopPropagation();
    liveAquaPlein(false);
  }
}, true);
document.addEventListener('change', (e) => {
  const c = e.target.closest && e.target.closest('#liveAquaDepots input[type="checkbox"]');
  if (!c) return;
  const tous = liveCarteEtat.tous || [];
  const s = new Set(liveAquaMontres(tous).map((d) => d.project));
  if (c.checked) s.add(c.value); else s.delete(c.value);
  liveAquaChoix.montres = s;
  liveRendreCarte(tous);
});
document.addEventListener('input', (e) => {
  if (e.target.id === 'liveAquaDepotsFilter') filtrerLignes(e.target, $('#liveAquaDepots'));
});
