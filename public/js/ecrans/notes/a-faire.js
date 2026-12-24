'use strict';
/* « À FAIRE », EN HAUT À DROITE DE TOUS LES ÉCRANS. Le brief vivait dans Notes, et ne se voyait
   qu'une fois le matin : ce qui réclamait un geste à 15 h attendait le lendemain. La pastille
   compte les constats de « À faire maintenant » (sessions bloquées, remarques jamais envoyées,
   vérifications rouges…) ; son panneau en montre les cinq premiers, avec leurs gestes. Relue
   toutes les minutes sur la version LÉGÈRE du brief (`?leger=1`), et chaque fois que le brief
   complet se charge. */
let aFaireDernier = null;

function majAFaire(d) {
  aFaireDernier = d;
  const btn = $('#aFaireBtn');
  if (!btn) return;
  const n = Number(d && d.now_total) || 0;
  $('#aFaireN').textContent = n;
  $('#aFaireN').hidden = !n;
  btn.classList.toggle('notes-afaire-actif', n > 0);
  btn.setAttribute('aria-label', n ? tr('notes.afaire.n', { n, count: n }) : tr('notes.afaire.none'));
  if (!$('#aFairePanel').hidden) rendreAFaire();
  // Le menu dit la même chose que le brief : ce qui attend dans Reviews s'ajoute à sa pastille orange.
  majPastilleReviews({ brouillons: (d && d.drafts || []).length, dormantes: (d && d.stale_mrs || []).length });
}

async function chargerAFaire() {
  try { majAFaire(await api(`/brief?leger=1${briefTout() ? '' : '&moi=1'}`)); } catch { /* hors ligne : la pastille garde son dernier état */ }
}

function rendreAFaire() {
  const panel = $('#aFairePanel');
  const d = aFaireDernier || {};
  const lignes = briefMaintenantHtml(d);
  const n = Number(d.now_total) || 0;
  panel.innerHTML = `<h4>${esc(tr('notes.brief.now.title'))}${n ? ` (${n})` : ''}</h4>
    ${lignes ? `<div class="brief notes-afaire-lignes">${lignes}</div>` : `<p class="activite-vide">${esc(tr('notes.afaire.none'))}</p>`}
    <div class="activite-pied">
      <button type="button" class="activite-ligne" data-afaire-brief><span>${esc(tr('notes.afaire.open'))}</span><svg class="ico ico-sm" aria-hidden="true"><use href="#i-right"/></svg></button>
    </div>`;
}

function ouvrirAFaire() {
  $('#aFairePanel').hidden = false;
  $('#aFaireBtn').setAttribute('aria-expanded', 'true');
  rendreAFaire();
  chargerAFaire();
}
function fermerAFaire() {
  $('#aFairePanel').hidden = true;
  $('#aFaireBtn').setAttribute('aria-expanded', 'false');
}

$('#aFaireBtn').addEventListener('click', () => { if ($('#aFairePanel').hidden) ouvrirAFaire(); else fermerAFaire(); });
$('#aFairePanel').addEventListener('click', (e) => {
  if (e.target.closest('[data-afaire-brief]')) { fermerAFaire(); ouvrirBrief(); return; }
  /* Un geste qui MÈNE ailleurs (ouvrir, répondre, reviewer) referme le panneau ; écarter une ligne,
     cocher une todo ou la reporter le laisse ouvert — la liste se recale sur place. */
  if (e.target.closest('[data-brief-hide], [data-todo-check], .todo-snooze, [data-snooze]')) return;
  if (e.target.closest('button, .brief-clickable')) fermerAFaire();
});
document.addEventListener('click', (e) => { if (!$('#aFairePanel').hidden && !e.target.closest('.notes-afaire')) fermerAFaire(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#aFairePanel').hidden) fermerAFaire(); });

(async () => {
  if (document.readyState === 'loading') await new Promise((r) => document.addEventListener('DOMContentLoaded', r, { once: true }));
  chargerAFaire();
  setInterval(() => { if (!document.hidden) chargerAFaire(); }, 60000);
})();
