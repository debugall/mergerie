'use strict';
/* CE QUI TOURNE, EN HAUT À DROITE DE TOUS LES ÉCRANS. La section « En cours » de la Supervision, sans quitter
   l'écran où l'on est : l'icône tourne et compte les sessions en cours (le nombre vient de `/api/status`, déjà
   relu) ; son panneau les liste — étape courante, projets, depuis quand — et ouvre leur carte. Le cockpit
   n'est demandé qu'à l'ouverture, puis relu toutes les trois secondes tant que le panneau reste ouvert. Les
   « à toi » ont leur pastille dans le menu : le panneau les rappelle d'une ligne, sans les compter deux fois. */
let activiteTimer = null;
let activiteATOi = 0;
let activiteHtml = '';   // relu toutes les 3 s : rien ne change, rien ne se réécrit (survol, focus)

/* Appelée à chaque état de l'application (`statut.js`). */
function majActivite(s) {
  const n = Number(s.tasksEnCours) || 0;
  activiteATOi = Number(s.tasksAToi) || 0;   // lancements de pipeline arrêtés compris (`jobs/attentes.js`)
  // Le voyant du Live : un job qui tourne ou qui attend, quel que soit l'onglet.
  const live = $('#liveBtn');
  if (live) live.classList.toggle('running', !!s.running || Number(s.queued) > 0 || n > 0);
  const btn = $('#activiteBtn');
  if (!btn) return;
  btn.classList.toggle('running', n > 0);
  $('#activiteN').textContent = n;
  $('#activiteN').hidden = !n;
  btn.setAttribute('aria-label', n ? tr('cockpit.activite.running', { n, count: n }) : tr('cockpit.activite.idle'));
  if (!$('#activitePanel').hidden) chargerActivite();
}

function activiteLigne(l) {
  const local = l.kind === 'local';
  const id = local ? l.local_id : l.task_id;
  const wf = l.workflow || {};
  const e = (wf.etapes || [])[wf.courante];
  const etape = l.job && l.job.en_file ? tr('cockpit.job.queued') : e ? friseLibelle(e) : tr('cockpit.job.running');
  const projets = (l.projets || []).map((p) => p.project).join(', ');
  const depuis = e && e.depuis ? `<span data-frise-depuis="${esc(e.depuis)}">${esc(friseDepuis(e.depuis))}</span>` : '';
  return `<button type="button" class="activite-ligne" data-activite-open="${id}" data-kind="${local ? 'local' : 'code'}">
    <span><span class="activite-titre">#${id} ${esc(l.label || '')} · ${esc(etape)}</span>
    <span class="activite-meta">${esc(projets)}${projets && depuis ? ' · ' : ''}${depuis}</span></span>
    <svg class="ico ico-sm" aria-hidden="true"><use href="#i-right"/></svg>
  </button>`;
}

async function chargerActivite() {
  const panel = $('#activitePanel');
  let d;
  try { d = await api('/cockpit'); } catch (err) { panel.innerHTML = `<p class="activite-vide">${esc(explainError(err.message))}</p>`; return; }
  if (panel.hidden) return;
  const lignes = d.en_cours || [];
  const html = `<h4>${esc(tr('cockpit.sec.en_cours'))} (${lignes.length})</h4>
    ${lignes.length ? lignes.map(activiteLigne).join('') : `<p class="activite-vide">${esc(tr('cockpit.activite.empty'))}</p>`}
    <div class="activite-pied">
      ${activiteATOi ? `<button type="button" class="activite-ligne activite-atoi" data-activite-sup><span>${esc(tr('nav.tasks.a-toi', { n: activiteATOi, count: activiteATOi }))}</span><svg class="ico ico-sm" aria-hidden="true"><use href="#i-right"/></svg></button>` : ''}
      <button type="button" class="activite-ligne" data-activite-sup><span>${esc(tr('cockpit.activite.open'))}</span><svg class="ico ico-sm" aria-hidden="true"><use href="#i-right"/></svg></button>
    </div>`;
  if (html !== activiteHtml) { activiteHtml = html; panel.innerHTML = html; }
}

function ouvrirPanneauActivite() {
  $('#activitePanel').hidden = false;
  activiteHtml = '';
  $('#activiteBtn').setAttribute('aria-expanded', 'true');
  chargerActivite();
  if (!activiteTimer) activiteTimer = setInterval(() => { if (!document.hidden) chargerActivite(); }, 3000);
}
function fermerPanneauActivite() {
  $('#activitePanel').hidden = true;
  $('#activiteBtn').setAttribute('aria-expanded', 'false');
  if (activiteTimer) { clearInterval(activiteTimer); activiteTimer = null; }
}

$('#activiteBtn').addEventListener('click', () => { if ($('#activitePanel').hidden) ouvrirPanneauActivite(); else fermerPanneauActivite(); });
$('#activitePanel').addEventListener('click', (e) => {
  const o = e.target.closest('[data-activite-open]');
  if (o) { fermerPanneauActivite(); ouvrirSession(Number(o.dataset.activiteOpen), o.dataset.kind); return; }
  if (e.target.closest('[data-activite-sup]')) {
    fermerPanneauActivite();
    navTab('task');
    const sup = $('#tab-task .subnav [data-vue="cockpit"]');
    if (sup) sup.click();
  }
});
document.addEventListener('click', (e) => { if (!$('#activitePanel').hidden && !e.target.closest('.activite')) fermerPanneauActivite(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#activitePanel').hidden) fermerPanneauActivite(); });
