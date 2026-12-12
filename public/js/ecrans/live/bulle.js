'use strict';
/* Live, la bulle d'information au survol : ce que montre un rond, un point, une barre, une tuile.
   L'écran se lit de loin et ne porte donc aucune légende ; de près, la souris donne le détail —
   un titre, quelques lignes « libellé — valeur », et au besoin une phrase qui dit comment lire
   l'élément. Pendant qu'on survole, l'écran ne tourne plus (ni scène, ni page de tuiles) : la
   bulle ne disparaît pas sous la souris avant qu'on l'ait lue.

   Un élément porte sa bulle dans `data-info` (JSON : `t` titre, `l` lignes `[libellé, valeur]`,
   `n` note, `at` date d'un rendez-vous — son compte à rebours est calculé à l'ouverture, `large` pour une légende
   dont les valeurs sont des phrases). La
   bulle est un nœud texte de bout en bout : un titre de merge request n'y devient jamais du HTML. */
const liveInfoEtat = { el: null };

const liveInfoAttr = (info) => ` data-info="${esc(JSON.stringify(info))}"`;
const liveSurvol = () => !!(liveInfoEtat.el && liveInfoEtat.el.isConnected);

function liveInfoMontrer(el) {
  let info;
  try { info = JSON.parse(el.dataset.info); } catch { return; }
  const box = $('#liveInfo');
  liveInfoEtat.el = el;
  box.textContent = '';
  box.classList.toggle('is-large', !!info.large);
  const ligne = (tag, cls, texte) => { const n = document.createElement(tag); n.className = cls; n.textContent = texte; box.appendChild(n); return n; };
  if (info.t) ligne('p', 'live-info-titre', info.t);
  const lignes = [...(info.l || [])];
  if (info.at) lignes.push([tr('live.tip.when'), `${fmtDateHour(info.at)} · ${liveCompte(Date.parse(info.at))}`]);
  if (lignes.length) {
    const dl = document.createElement('dl');
    dl.className = 'live-info-lignes';
    for (const [k, v] of lignes) {
      const dt = document.createElement('dt'); dt.textContent = k;
      const dd = document.createElement('dd'); dd.textContent = v;
      dl.append(dt, dd);
    }
    box.appendChild(dl);
  }
  if (info.n) ligne('p', 'live-info-note', info.n);
  box.hidden = false;
  // Au-dessus de l'élément, centrée ; dessous s'il n'y a pas la place ; toujours dans la fenêtre.
  const r = el.getBoundingClientRect();
  const b = box.getBoundingClientRect();
  const dessus = r.top - 10 - b.height >= 8;
  box.style.top = `${dessus ? r.top - 10 - b.height : Math.min(r.bottom + 10, innerHeight - b.height - 8)}px`;
  box.style.left = `${Math.max(8, Math.min(r.left + r.width / 2 - b.width / 2, innerWidth - b.width - 8))}px`;
}
function liveInfoCacher() {
  liveInfoEtat.el = null;
  const box = $('#liveInfo');
  if (box) box.hidden = true;
}
// L'élément survolé a été redessiné (nouvelle relève, nouvelle page) : sa bulle part avec lui.
function liveInfoSeconde() {
  if (liveInfoEtat.el && !liveInfoEtat.el.isConnected) liveInfoCacher();
}

document.addEventListener('mouseover', (e) => {
  if (!liveActif()) return;
  const el = e.target.closest && e.target.closest('#liveVue [data-info]');
  if (el && el !== liveInfoEtat.el) liveInfoMontrer(el);
});
// Au clavier aussi : un élément focalisable (le « i » de l'aquarium) montre sa bulle tant qu'il a le focus.
document.addEventListener('focusin', (e) => {
  if (!liveActif()) return;
  const el = e.target.closest && e.target.closest('#liveVue [data-info]');
  if (el) liveInfoMontrer(el);
});
document.addEventListener('focusout', (e) => {
  if (liveInfoEtat.el && e.target === liveInfoEtat.el) liveInfoCacher();
});
document.addEventListener('mouseout', (e) => {
  if (!liveInfoEtat.el) return;
  const vers = e.relatedTarget && e.relatedTarget.closest ? e.relatedTarget.closest('[data-info]') : null;
  if (vers !== liveInfoEtat.el) liveInfoCacher();
});
