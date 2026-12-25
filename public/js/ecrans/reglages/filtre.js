'use strict';
/* Réglages : le filtre du menu de gauche, « Annuler » de la barre des modifications, et les sections dans la palette. */
// @expose reglagesPaletteActions

/* ---------- Le filtre ----------
   Douze sections et cent soixante-dix champs : on savait ce qu'on cherchait (« densité », « jeton »), pas où
   c'était rangé. Le filtre cherche dans le nom de la section, sa description et les libellés de son panneau ; il
   MASQUE des entrées du menu, il ne touche ni à la section ouverte ni à une valeur saisie. */
const rgNorme = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const rgEntrees = () => $$('#tab-admin .reglages-menu [data-sub]');

function rgTexteSection(b) {
  const panneau = document.getElementById(`sub-${b.dataset.sub}`);
  return rgNorme(`${b.textContent} ${b.title} ${panneau ? panneau.textContent : ''}`);
}

function filtrerReglages() {
  const champ = $('#reglagesFiltre');
  if (!champ) return;
  const mots = rgNorme(champ.value).split(/\s+/).filter(Boolean);
  let vus = 0;
  for (const b of rgEntrees()) {
    const texte = mots.length ? rgTexteSection(b) : '';
    const garde = mots.every((m) => texte.includes(m));
    b.classList.toggle('filtre-cache', !garde);
    if (garde && !b.hidden) vus++;
  }
  // Un intertitre de famille sans entrée visible ne titre plus rien.
  let famille = null; let reste = 0;
  const clore = () => { if (famille) famille.classList.toggle('filtre-cache', reste === 0); };
  for (const el of $$('#tab-admin .reglages-menu > *')) {
    if (el.classList.contains('reglages-famille')) { clore(); famille = el; reste = 0; }
    else if (el.dataset.sub && !el.hidden && !el.classList.contains('filtre-cache')) reste++;
  }
  clore();
  const rien = $('#reglagesFiltreRien');
  if (rien) rien.hidden = vus > 0;
}

(() => {
  const champ = $('#reglagesFiltre');
  if (!champ) return;
  champ.setAttribute('aria-label', tr('settings.filtre.ph'));
  champ.addEventListener('input', filtrerReglages);
  champ.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const premier = rgEntrees().find((b) => !b.hidden && !b.classList.contains('filtre-cache'));
      if (premier) premier.click();
    } else if (e.key === 'Escape' && champ.value) {
      // Échap vide le filtre avant de faire quoi que ce soit d'autre.
      e.preventDefault(); e.stopPropagation();
      champ.value = ''; filtrerReglages();
    }
  });
})();

/* ---------- « Annuler » ----------
   Rend au formulaire ce que le serveur tient : la barre disparaît, les boutons perdent leur marque. Rien n'est
   envoyé — c'est l'inverse d'« Enregistrer », pas une remise aux valeurs d'usine. */
(() => {
  const annuler = $('#reglagesBarreAnnuler');
  if (!annuler) return;
  annuler.addEventListener('click', async () => {
    configFrappe = 0;
    marquerConfig(false);
    try { await loadConfig(); toast(tr('settings.barre.annule')); } catch { /* le rechargement est best-effort */ }
  });
})();

/* ---------- Les sections dans la palette ----------
   « densité », « jeton », « rétention » ne trouvaient rien : la palette connaissait l'onglet Réglages, pas ce
   qu'il contient. Une entrée par section, dont le libellé porte la description — celle du menu, donc une seule
   phrase à tenir à jour, et les sections des plugins viennent avec. */
function reglagesPaletteActions() {
  return rgEntrees().filter((b) => !b.hidden).map((b) => ({
    label: tr('settings.palette', { nom: b.textContent.trim(), detail: b.title }),
    tab: 'admin',
    strict: true,   // sa description est dans son libellé : pas de correspondance en sous-séquence
    run: () => { navTab('admin'); showAdminSub(b.dataset.sub); },
  }));
}
