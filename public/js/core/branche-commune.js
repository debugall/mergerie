'use strict';
/* LA MÊME BRANCHE POUR PLUSIEURS DÉPÔTS, tapée une fois : un champ, « Appliquer », un bilan. Elle n'est posée que là où
   elle existe ; ailleurs la ligne garde ce qu'elle avait, et le bilan nomme ces dépôts. L'écran dit quels dépôts sont
   visés et comment la poser ; ici, la question à la forge et le compte rendu. */

/** `ids` : les dépôts visés. Rend l'ensemble de ceux qui ont la branche, ou null si la demande a échoué. */
async function depotsAyantBranche(bloc, branche, ids) {
  try {
    const d = await busy(bloc.querySelector('.bc-poser'), () => api('/git/branche-presente', { method: 'POST', body: { branch: branche, repo_ids: ids } }));
    const noms = (l) => l.map((id) => (repoOptions.find((r) => r.id === id) || {}).project || `#${id}`).sort().join(', ');
    const total = new Set(ids).size;
    brancheCommuneBilan(bloc, [
      d.presents.length ? tr('ui.bc.posee', { branche, n: d.presents.length, count: d.presents.length, total }) : '',
      d.absents.length ? tr('ui.bc.absente', { noms: noms(d.absents) }) : '',
      d.injoignables.length ? tr('ui.bc.injoignables', { noms: noms(d.injoignables) }) : '',
    ].filter(Boolean).join(' '));
    return new Set(d.presents);
  } catch (err) { toast(explainError(err.message), true); return null; }
}
function brancheCommuneBilan(bloc, texte) {
  const bilan = bloc.querySelector('.bc-bilan');
  bilan.textContent = texte;
  bilan.hidden = !texte;
}
/** `poser(bloc, branche)` : ce que l'écran fait du nom tapé. */
function cablerBrancheCommune(bloc, poser) {
  const champ = bloc.querySelector('.bc-nom'); const bouton = bloc.querySelector('.bc-poser');
  const lancer = () => { const b = champ.value.trim(); if (b) poser(bloc, b); else champ.focus(); };
  bouton.addEventListener('click', lancer);
  // Entrée applique la branche, sans envoyer le formulaire qui contient le champ.
  champ.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    if (!bouton.disabled) lancer();
  });
}
