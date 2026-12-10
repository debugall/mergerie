'use strict';
/* LES PUCES D'UNE CARTE DE MERGE REQUEST, EN TROIS LIGNES. Jusqu'à neuf puces se suivaient sur
   deux rangées, en quatre habillages sans règle lisible : « à traiter » et « ticket en revue »
   avaient le même ambre alors que l'un est l'état de la MR et l'autre une information.
   Désormais :
     — une ligne d'ÉTAT : la seule puce pleine (le stade), puis le verdict de vérification ;
     — une ligne d'ALERTES, en rouge seulement (CI en échec, conflit, périmé, risque) ;
     — le reste en texte gris, séparé par des points ; ce qui était cliquable le reste ;
     — les vrais boutons (« Vérifier », « Mettre à jour avec l'IA ») en dernier, à droite : au
       milieu de la carte, ils prenaient le clic qui devait l'ouvrir.
   Les badges gardent leur rendu (et leurs sélecteurs) : on les RANGE après coup. Certains
   arrivent plus tard (la CI de la forge, les brouillons) dans une fente vide : un observateur
   reclasse la carte quand son contenu change. Le rangement ne déplace qu'un élément mal placé,
   si bien que ses propres mouvements ne relancent rien. */
const RANG_ETAT = '.mr-etat, .verify:not(.ko), .new-for-me, .merged, .livre, .non-tague, .closed';
const RANG_ALERTE = '.stale, .conflit, .retard, .risk, .sev-blocker, .verify.ko, .conflict-info';

function rangClasse(el) {
  const puce = el.matches('.tag-link') ? (el.querySelector('.tag') || el) : el;
  if (puce.matches('.btn')) return 'ct-actions';
  if (puce.matches(RANG_ALERTE)) return 'ct-alertes';
  if (puce.matches(RANG_ETAT)) return 'ct-etat';
  return 'ct-infos';
}

function rangerPuces(boite) {
  let lignes = boite.querySelector(':scope > .ct-etat') ? null : {};
  if (lignes) {
    // Premier passage : les trois lignes naissent, vides, et accueillent les puces dans l'ordre.
    for (const cls of ['ct-etat', 'ct-alertes', 'ct-infos', 'ct-actions']) {
      const l = document.createElement('div'); l.className = `ct-ligne ${cls}`; lignes[cls] = l;
    }
    const puces = [...boite.children];
    boite.append(lignes['ct-etat'], lignes['ct-alertes'], lignes['ct-infos'], lignes['ct-actions']);
    for (const p of puces) lignes[rangClasse(p)].append(p);
    return;
  }
  lignes = {};
  for (const cls of ['ct-etat', 'ct-alertes', 'ct-infos', 'ct-actions']) lignes[cls] = boite.querySelector(`:scope > .${cls}`);
  // Une puce posée directement dans la boîte, ou arrivée dans la mauvaise ligne : on la range.
  for (const p of [...boite.children].filter((x) => !x.classList.contains('ct-ligne'))) lignes[rangClasse(p)].append(p);
  for (const [cls, l] of Object.entries(lignes)) {
    for (const p of [...l.children]) { const bon = rangClasse(p); if (bon !== cls) lignes[bon].append(p); }
  }
}

/* Une fente vide (brouillons, CI pas encore arrivée) ne compte pas : sans cette marque, son
   blanc recevait un séparateur, et la ligne lisait « · · ». */
function marquerVides(boite) {
  boite.querySelectorAll(':scope > .ct-ligne > *').forEach((p) => {
    const vide = !p.textContent.trim() && !p.querySelector('svg, img');
    if (vide !== p.hasAttribute('data-vide')) p.toggleAttribute('data-vide', vide);
  });
}

function rangerToutesLesPuces() {
  $$('#tab-review .card-tags, #tab-review .report-tags').forEach((b) => { rangerPuces(b); marquerVides(b); });
}

(function surveillerPuces() {
  const tab = $('#tab-review');
  if (!tab || typeof MutationObserver !== 'function') return;
  let prevu = false;
  new MutationObserver(() => {
    if (prevu) return;
    prevu = true;
    requestAnimationFrame(() => { prevu = false; rangerToutesLesPuces(); });
  }).observe(tab, { childList: true, subtree: true, characterData: true });
}());
