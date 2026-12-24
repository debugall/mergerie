'use strict';
/* Les cartes de session une fois rendues : un seul bouton principal, des icônes nommées. */
/* ============ La carte de session, après son rendu ============
   Cinq familles de cartes (codage, exploration, hors dépôt, question libre, récurrente), cinq rendus, refaits
   toutes les secondes et demie pendant un job. Ce qui vaut pour TOUTES est posé ici, sur le DOM rendu, par un
   observateur de `#tab-task` — aucune famille n'a à s'en souvenir :
   — UN SEUL BOUTON PRINCIPAL, et c'est le prochain geste attendu. Une carte arrêtée sur « Confirmer : c'est
     couvert » portait aussi « Relancer » en bleu, plus gros et plus haut : l'œil partait sur le mauvais bouton ;
   — CHAQUE ICÔNE A UN NOM pour un lecteur d'écran, celui de son infobulle.
   Les actions secondaires restent en ICÔNES dans la colonne, et les cartes ENTIÈRES : ni menu « ⋯ », ni repli. */

/* UN SEUL BOUTON PRINCIPAL. L'action attendue vit dans le corps de la carte (la frise et son « Continuer », le
   plan à approuver, la question à laquelle répondre) : dès qu'elle existe, la colonne d'actions s'efface devant
   elle. Sinon la colonne garde UN bouton fort — pousser ou ouvrir les MR avant « Relancer », qui refait du
   travail déjà fait. Les formulaires repliés (suivi, plan) gardent leur bouton d'envoi : ils sont cachés. */
function unSeulPrincipal(carte) {
  const forts = $$('.btn-primary', carte).filter((b) => !b.closest('[hidden]'));
  if (forts.length <= 1) return;
  const corps = forts.filter((b) => !b.closest('.task-actions'));
  const garde = corps[0]
    || forts.find((b) => b.matches('[data-tpushall], [data-tmrall]'))
    || forts[0];
  /* SANS TRANSITION. `.btn` anime sa couleur et son fond : rétrogradé tel quel, le bouton passait un instant par un
     texte clair sur fond clair — un clignotement à chaque rendu de la liste, et un contraste sous le seuil AA pendant
     ce temps. On coupe l'animation le temps du changement de classe. */
  for (const b of forts) {
    if (b === garde) continue;
    b.style.transition = 'none';
    b.classList.remove('btn-primary');
    requestAnimationFrame(() => { b.style.transition = ''; });
  }
}

/* Une icône seule doit avoir un nom pour un lecteur d'écran : son infobulle le lui donne. */
function nommerIcones(carte) {
  for (const b of $$('button[title]:not([aria-label])', carte)) {
    if (!b.textContent.trim()) b.setAttribute('aria-label', b.getAttribute('title'));
  }
}

let cartesEnCours = false;
function parerCartes() {
  if (cartesEnCours) return;
  cartesEnCours = true;
  try {
    const cartes = $$('#tab-task .task-row').filter((c) => !c.closest('[hidden]'));
    for (const c of cartes) {
      unSeulPrincipal(c);
      nommerIcones(c);
    }
  } finally {
    cartesObs.takeRecords();     // ce qu'on vient de poser n'est pas un nouveau rendu
    cartesEnCours = false;
  }
}
const cartesObs = new MutationObserver(() => parerCartes());
cartesObs.observe($('#tab-task'), { childList: true, subtree: true });
