'use strict';
/* La pastille « chantier » des cartes de MR et de session (`workspace.md` § 9) : un clic ouvre le chantier.
   Ici, dans `transverse/`, parce que Reviews et Dev IA l'affichent tous deux. */

function chantierPastillesHtml(liste) {
  return (liste || []).map((w) => `<button type="button" class="chantier-pastille" data-chantier-ouvrir="${esc(w.uid)}" title="${esc(tr('chantier.ui.pastille-titre', { name: w.name }))}">◆ ${esc(w.name)}</button>`).join('');
}
// Ce que la pastille affiche, pour la signature d'une carte qui ne se redessine que si elle change.
const chantierSig = (liste) => (liste || []).map((w) => w.uid).join(',');
/* LE FILTRE « CHANTIER » de Reviews et Dev IA : '' = tous, '-' = hors chantier, sinon un uid. */
function chantierFiltreAccepte(filtre, liste) {
  if (!filtre) return true;
  if (filtre === '-') return !(liste || []).length;
  return (liste || []).some((w) => w.uid === filtre);
}

/* Les options d'un filtre « Chantier », tirées des pastilles des lignes : rien à charger, et un chantier
   qui n'a rien dans la liste n'y propose pas un choix qui la viderait. Caché quand aucune ligne n'en a. */
function majFiltreChantier(select, boite, rows) {
  if (!select) return;
  const vus = new Map();
  for (const r of rows || []) for (const w of r.chantiers || []) vus.set(w.uid, w.name);
  const garde = select.value;
  const options = [['', tr('chantier.filtre.tous')], ...[...vus].sort((a, b) => a[1].localeCompare(b[1])), ['-', tr('chantier.filtre.aucun')]];
  const sig = options.map((o) => o.join('=')).join('|');
  if (select.dataset.sig !== sig) {
    select.innerHTML = options.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('');
    select.dataset.sig = sig;
    select.value = options.some(([v]) => v === garde) ? garde : '';
  }
  if (boite) boite.hidden = !vus.size && !select.value;
}

document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-chantier-ouvrir]');
  if (!b) return;
  e.preventDefault();
  e.stopPropagation();
  ouvrirChantier(b.dataset.chantierOuvrir);
}, true);

/* UN FICHIER DE CHANTIER, tel qu'une session ou un plan le joint : `{ name, data }` (data URL), ou null s'il n'est
   plus lisible sur ce poste. Ici, dans `transverse/` : la fenêtre de session et le plan le joignent tous deux. */
async function chantierFichierEnPiece(uid, f) {
  try {
    const rep = await fetch(`/api/workspaces/${encodeURIComponent(uid)}/files/${encodeURIComponent(f.uid)}`);
    if (!rep.ok) return null;
    const blob = await rep.blob();
    const data = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob); });
    return { name: f.name, data };
  } catch { return null; }
}
