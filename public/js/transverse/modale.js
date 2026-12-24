'use strict';
/* Fermeture d'une modale au clic sur le fond : `fermerAuFond` (une modale réduite sort du dock) ; le focus
   de toutes les modales (entrée, boucle de Tab, retour au déclencheur). */
/* ---------- Fermeture d'une modale au clic sur le fond ----------
   Deux gestes se ressemblaient et n'ont rien à voir l'un avec l'autre.

   Un `click` naît sur l'ANCÊTRE COMMUN du mousedown et du mouseup. Sélectionner du texte dans
   un champ et relâcher trois pixels en dehors vise donc le FOND, tout comme tirer la poignée
   de redimensionnement d'un textarea : la modale se fermait — et emportait la saisie — alors
   que personne n'avait cliqué à côté. On exige donc que la pression AIT COMMENCÉ sur le fond.

   Reste le vrai clic à côté. Tant que rien n'a été saisi il ferme, et c'est ce qu'on veut :
   on ouvre une modale, on change d'avis, ça doit rester rapide. Dès qu'il y a une saisie il
   ne l'emporte plus ; la modale bat une fois et rappelle Échap, plutôt qu'une deuxième modale
   par-dessus la première. Le drapeau se lève sur `input`/`change`, qui ne partent QUE d'une
   action humaine : remplir les champs à l'ouverture ne salit donc rien. */
function fermerAuFond(sel, close, { salissable = true } = {}) {
  const modal = $(sel);
  if (!modal) return;
  // Sans fonction de fermeture, masquer SUFFIT — et un clic au fond ne doit pas jeter une
  // erreur parce que l'appelant n'en avait pas à donner.
  const fermer = close || (() => { modal.hidden = true; });
  let depart = null;
  modal.addEventListener('pointerdown', (e) => { depart = e.target; });
  if (salissable) {
    const marquer = (e) => {
      /* Un champ de recherche filtre la vue, il ne se saisit pas : le protéger empêcherait
         de fermer une modale qu'on a seulement parcourue. Le `.cb-search` d'un combo est
         dans ce cas — le choix, lui, atterrit dans l'input caché, qui émet son `change`
         et compte donc bien comme une saisie. */
      const el = e.target;
      if (el.type === 'search' || el.classList.contains('search') || el.classList.contains('cb-search')) return;
      modal.dataset.saisi = '1';
    };
    modal.addEventListener('input', marquer);
    modal.addEventListener('change', marquer);
    /* Chaque ouverture repart d'une modale vierge — et chaque fermeture aussi, au cas où
       elle serait rouverte sans repasser par sa fonction d'ouverture. Une RÉDUCTION, elle,
       n'est ni l'une ni l'autre : la saisie est toujours là, et son drapeau doit l'être
       aussi, sinon la fenêtre reprise se laisserait fermer d'un clic au fond avec tout ce
       qu'on y avait écrit. Reparaître, en revanche, la sort du dock quel que soit le chemin
       (la puce, ou son ouvreur qui la remplit à neuf). */
    new MutationObserver(() => {
      if (modal.dataset.reduite) { if (!modal.hidden) sortirDuDock(modal); return; }
      delete modal.dataset.saisi;
    }).observe(modal, { attributes: true, attributeFilter: ['hidden'] });
  }
  modal.addEventListener('click', (e) => {
    if (e.target !== modal || depart !== modal) return;
    depart = null;
    if (modal.dataset.saisi) { refuserFermeture(modal); return; }
    fermer();
  });
  /* Réductible = « saisissable ». Voir le bloc qui suit : la règle est une conséquence, pas
     une liste à tenir à jour. */
  if (salissable) poserBoutonReduire(modal, fermer);
}

/* ---------- « × » : fermer, en haut à droite, partout ----------
   Trois conventions cohabitaient : « – » seul en haut, « Fermer » en bas, « Fermer (Échap) » en haut. La règle est
   maintenant une : « – » range la fenêtre (saisie gardée), « × » la ferme. Le « × » passe par le VRAI bouton
   d'annulation ou de fermeture quand la fenêtre en a un — certaines rendent une promesse, d'autres remettent un
   état à zéro en se fermant — et à défaut par la fonction de fermeture, ou la masque. */
const BOUTONS_DE_SORTIE = '#confirmCancel, #taskCancel, #ticketCancel, #bulkCancel, #verifyPickCancel';
function fermerModale(modal, fermer) {
  const sortie = modal.querySelector(BOUTONS_DE_SORTIE)
    || $$('.modal-box button[id$="Cancel"], .modal-box button[id$="Close"], .modal-box button[id$="Fermer"]', modal).find((b) => !b.disabled);
  if (sortie) sortie.click();
  else if (fermer) fermer();
  else modal.hidden = true;
}
function boutonFermerModale(modal, fermer) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'modal-fermer';
  b.dataset.i18nTitle = 'ui.modal.fermer.title';
  b.dataset.i18nAria = 'ui.modal.fermer';
  b.title = tr('ui.modal.fermer.title');
  b.setAttribute('aria-label', tr('ui.modal.fermer'));
  b.innerHTML = '<svg class="ico ico-sm"><use href="#i-close"/></svg>';
  b.addEventListener('click', () => fermerModale(modal, fermer));
  return b;
}
/* Les fenêtres qui ne se réduisent pas (confirmation, choix, lecture) reçoivent le « × » seul. Celles qui ont déjà
   leur rangée d'outils, ou leur propre tête avec son bouton, gardent la leur. Appelée une fois, après que chaque
   écran a déclaré ses modales (`demarrage.js`). */
function poserBoutonsFermer() {
  for (const modal of $$('.modal')) {
    const boite = modal.querySelector('.modal-box');
    if (!boite || boite.querySelector('.modal-outils') || boite.matches('.pl-fenetre, .palette-box, .atl-fus-box, .notes-brief-box')) continue;
    const rangee = document.createElement('div');
    rangee.className = 'modal-outils';
    rangee.appendChild(boutonFermerModale(modal));
    boite.prepend(rangee);
    boite.classList.add('modal-fermable');
  }
}

/* ---------- Le focus d'une modale ----------
   Trente-trois modales, chacune ouverte par son écran (`modal.hidden = false`) : aucune fonction
   d'ouverture commune où poser la règle. Elle se pose donc sur l'attribut `hidden`, comme la mise au
   premier plan (core/champs.js), et vaut pour toutes d'un coup.

   Sans elle, le focus restait sur le bouton qui avait ouvert la fenêtre : Tab parcourait la page
   CACHÉE derrière, et Entrée y lançait une review qu'on ne voyait pas partir.

   - à l'ouverture, le focus entre : premier champ de saisie, à défaut la boîte elle-même. L'écran
     qui place lui-même son focus (le prompt d'une session, « Confirmer ») garde la main — on ne
     passe qu'après lui, et seulement s'il n'a rien choisi ;
   - Tab et Maj+Tab bouclent dans la modale du dessus ;
   - à la fermeture, le focus revient sur ce qui avait ouvert, s'il est encore à l'écran. */
(() => {
  const CIBLES = 'a[href], button, input:not([type="hidden"]), select, textarea, summary, [tabindex]';
  const declencheurs = new WeakMap();
  const boiteDe = (modale) => modale.querySelector('.modal-box') || modale;
  const focusables = (modale) => $$(CIBLES, modale)
    .filter((el) => !el.disabled && el.tabIndex >= 0 && el.getClientRects().length);
  /* La modale du dessus : le plus grand z-index calculé (la confirmation, puis la dernière ouverte). */
  const duDessus = () => $$('.modal:not([hidden])')
    .map((m) => [Number(getComputedStyle(m).zIndex) || 0, m])
    .reduce((haut, c) => (!haut || c[0] >= haut[0] ? c : haut), null);

  function decrire(modale) {
    const boite = boiteDe(modale);
    if (!boite.hasAttribute('role')) boite.setAttribute('role', 'dialog');
    boite.setAttribute('aria-modal', 'true');
    if (!boite.hasAttribute('tabindex')) boite.setAttribute('tabindex', '-1');
    const titre = boite.querySelector('h2, h3');
    if (titre && !boite.hasAttribute('aria-labelledby') && !boite.hasAttribute('aria-label')) {
      if (!titre.id) titre.id = `${modale.id || 'modale'}Titre`;
      boite.setAttribute('aria-labelledby', titre.id);
    }
  }
  function entrer(modale) {
    decrire(modale);
    const actif = document.activeElement;
    if (modale.contains(actif)) return;   // l'écran a déjà placé son focus
    if (actif && actif !== document.body) declencheurs.set(modale, actif);
    const champ = $$('textarea, select, input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"])', modale)
      .find((el) => !el.disabled && !el.readOnly && el.tabIndex >= 0 && el.getClientRects().length);
    (champ || boiteDe(modale)).focus({ preventScroll: true });
  }
  function sortir(modale) {
    const d = declencheurs.get(modale);
    declencheurs.set(modale, null);
    const actif = document.activeElement;
    /* On ne reprend le focus à personne : seulement s'il est tombé nulle part (la modale vient de
       disparaître sous lui). */
    if (!d || !d.isConnected || !d.getClientRects().length) return;
    if (actif && actif !== document.body && !modale.contains(actif)) return;
    d.focus({ preventScroll: true });
  }
  const obs = new MutationObserver((muts) => {
    for (const m of muts) { if (m.target.hidden) sortir(m.target); else entrer(m.target); }
  });
  const brancher = () => $$('.modal').forEach((m) => obs.observe(m, { attributes: true, attributeFilter: ['hidden'] }));
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', brancher);
  else brancher();

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab' || e.defaultPrevented) return;
    const haut = duDessus();
    if (!haut) return;
    const modale = haut[1];
    const f = focusables(modale);
    const actif = document.activeElement;
    const premier = f[0]; const dernier = f[f.length - 1];
    if (!f.length) { e.preventDefault(); boiteDe(modale).focus({ preventScroll: true }); return; }
    if (!modale.contains(actif)) { e.preventDefault(); (e.shiftKey ? dernier : premier).focus(); return; }
    if (e.shiftKey && (actif === premier || actif === boiteDe(modale))) { e.preventDefault(); dernier.focus(); return; }
    if (!e.shiftKey && actif === dernier) { e.preventDefault(); premier.focus(); }
  }, true);
})();

