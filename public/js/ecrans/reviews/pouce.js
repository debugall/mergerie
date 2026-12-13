'use strict';
/* LE 👍 DE LA FORGE, dans l'en-tête du rapport : combien de pouces la merge request porte sur la
   forge, si le mien y est, et le geste qui pose ou retire le mien.

   Le compte affiché au rendu vient de la ligne `mr` (la découverte l'a lu, zéro appel) ; l'état
   exact — compte ET « le mien » — est relu à part, un appel à l'ouverture du détail. Le clic est
   optimiste (le bouton bascule tout de suite), mais l'état final est celui que la forge rend ; un
   refus remet le bouton comme il était et le dit dans un toast. */
function boutonPouce(m) {
  const n = Number(m && m.upvotes) || 0;
  return `<button type="button" id="aThumb" class="reviews-pouce" aria-pressed="false" data-count="${n}"
    title="${esc(tr('report.thumb.add', { forge: forgeLabel(m.forge) }))}">${svgIco('thumbs-up')}<span class="reviews-pouce-n">${n}</span></button>`;
}

function peindrePouce(b, m, etat) {
  if (!b || !etat) return;
  const forge = forgeLabel(m.forge);
  b.dataset.count = String(etat.count);
  b.dataset.unknown = '0';
  b.setAttribute('aria-pressed', etat.byMe ? 'true' : 'false');
  b.querySelector('.reviews-pouce-n').textContent = String(etat.count);
  const autres = (etat.by || []).filter(Boolean);
  b.title = [tr(etat.byMe ? 'report.thumb.mine' : 'report.thumb.add', { forge }),
    autres.length ? tr('report.thumb.by', { who: autres.join(', ') }) : ''].filter(Boolean).join('\n');
}

function brancherPouce(m, id) {
  const b = $('#aThumb');
  if (!b) return;
  api(`/mrs/${id}/thumbs`).then((etat) => peindrePouce(b, m, etat)).catch(() => {
    // Forge muette : le compte de la découverte reste, mais on ne prétend pas savoir si le mien y est.
    b.dataset.unknown = '1';
    b.title = tr('report.thumb.unknown', { forge: forgeLabel(m.forge) });
  });
  b.addEventListener('click', async () => {
    if (b.getAttribute('aria-busy') === 'true') return;
    const avant = { count: Number(b.dataset.count) || 0, byMe: b.getAttribute('aria-pressed') === 'true' };
    const titre = b.title;
    const on = !avant.byMe;
    b.setAttribute('aria-busy', 'true');
    peindrePouce(b, m, { count: Math.max(0, avant.count + (on ? 1 : -1)), byMe: on, by: [] });
    try {
      const etat = await api(`/mrs/${id}/thumbs`, { method: 'POST', body: { on } });
      peindrePouce(b, m, etat);
      // La carte de la liste porte le même compte : on la met d'accord sans recharger la liste.
      const ligne = reportRows.find((x) => x.id === id) || toReviewRows.find((x) => x.id === id);
      if (ligne) ligne.upvotes = etat.count;
    } catch (e) {
      peindrePouce(b, m, { count: avant.count, byMe: avant.byMe, by: [] });
      b.title = titre;
      toast(explainError(e.message), true);
    } finally {
      b.removeAttribute('aria-busy');
    }
  });
}
