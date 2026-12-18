'use strict';
/* Chantiers : la liste, la création et la modification (critères, périmètre de dépôts). */
// @expose loadChantiers, ouvrirChantier, nouveauChantierDepuisEpic
const CHANTIERS = { rows: [], ouvert: null, edition: null };

const chantierCles = (v) => String(v || '').split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
const chantierRepoRef = (r) => `${r.forge || 'gitlab'}/${r.project}`;

function chantierBarreHtml(av) {
  const tk = av && av.tickets;
  if (!tk || !tk.total) return '';
  const pc = (n) => Math.round((n / tk.total) * 100);
  return `<div class="chantier-barre" title="${esc(tr('chantier.ui.barre', { done: tk.done, total: tk.total }))}">
    <span class="fait" style="width:${pc(tk.done)}%"></span><span class="encours" style="width:${pc(tk.indeterminate)}%"></span></div>`;
}

function renderChantiers() {
  const box = $('#chantierListe'); if (!box) return;
  const q = String(($('#chantierRecherche') || {}).value || '').trim().toLowerCase();
  const fermes = !!($('#chantierVoirFermes') || {}).checked;
  const rows = CHANTIERS.rows.filter((w) => (fermes || w.status === 'actif')
    && (!q || `${w.name} ${w.goal}`.toLowerCase().includes(q)));
  if (!rows.length) {
    box.innerHTML = emptyState({ icon: 'grid', title: tr('chantier.ui.vide-titre'), text: tr('chantier.ui.vide-texte') });
    return;
  }
  box.innerHTML = rows.map((w) => {
    const av = w.avancement || { tickets: {}, mrs: {} };
    return `<button type="button" class="chantier-carte${w.uid === CHANTIERS.ouvert ? ' active' : ''}" data-chantier="${esc(w.uid)}">
      <span class="chantier-carte-nom">${esc(w.name)} <span class="chantier-statut chantier-statut-${esc(w.status)}">${esc(tr(`chantier.statut.${w.status}`))}</span>${w.shared ? ` <svg class="ico chantier-carte-partage" aria-label="${esc(tr('chantier.ui.partage'))}"><title>${esc(tr('chantier.ui.partage'))}</title><use href="#i-users"/></svg>` : ''}</span>
      ${chantierBarreHtml(av)}
      <span class="chantier-carte-pied">
        ${av.tickets && av.tickets.total ? `<span>${esc(tr('chantier.ui.tickets-n', { done: av.tickets.done, total: av.tickets.total }))}</span>` : ''}
        <span>${esc(tr('chantier.ui.mrs-n', { n: av.mrs.ouvertes || 0, count: av.mrs.ouvertes || 0 }))}</span>
        ${w.blocages ? `<span class="chantier-bloque">${esc(tr('chantier.ui.blocages-n', { n: w.blocages, count: w.blocages }))}</span>` : ''}
        ${av.fin_proposee ? `<span class="chantier-statut chantier-statut-actif">${esc(tr('chantier.ui.fin-courte'))}</span>` : ''}
      </span>
    </button>`;
  }).join('');
}

async function loadChantiers() {
  try { CHANTIERS.rows = await api('/workspaces'); } catch (e) { toast(e.message, true); return; }
  renderChantiers();
  const ouvert = CHANTIERS.ouvert && CHANTIERS.rows.find((w) => w.uid === CHANTIERS.ouvert);
  if (ouvert) await chargerPageChantier(ouvert.uid);
  else {
    const premier = CHANTIERS.rows.find((w) => w.status === 'actif');
    if (premier) await ouvrirChantier(premier.uid, { sansNav: true });
    else { CHANTIERS.ouvert = null; $('#chantierPage').innerHTML = ''; }
  }
}

async function ouvrirChantier(uid, { sansNav = false } = {}) {
  if (!sansNav) navTab('chantiers');
  CHANTIERS.ouvert = uid;
  renderChantiers();
  await chargerPageChantier(uid);
}

/* ---------- Le formulaire : créer ou modifier ---------- */
function renderChantierRepos(choisis) {
  const box = $('#chantierRepos'); if (!box) return;
  const sel = new Set(choisis || []);
  box.innerHTML = (repoOptions || []).map((r) => `<label data-filtre="${esc(r.project.toLowerCase())}"><input type="checkbox" value="${esc(chantierRepoRef(r))}"${sel.has(chantierRepoRef(r)) ? ' checked' : ''} /> ${esc(r.project)}</label>`).join('')
    || `<span class="chantier-vide">${esc(tr('chantier.ui.aucun-depot'))}</span>`;
}

async function ouvrirFormChantier(w = null, preRempli = {}) {
  const f = $('#chantierForm');
  CHANTIERS.edition = w ? w.uid : null;
  $('#chantierFormTitre').textContent = tr(w ? 'chantier.ui.modifier-titre' : 'chantier.ui.nouveau');
  const c = (w && w.criteria) || { epics: [], tickets: [], branches: [], repos: [] };
  f.elements.name.value = w ? w.name : (preRempli.name || '');
  f.elements.goal.value = w ? w.goal : (preRempli.goal || '');
  f.elements.epics.value = (preRempli.epics || c.epics || []).join(', ');
  f.elements.tickets.value = (c.tickets || []).join(', ');
  f.elements.branches.value = (c.branches || []).join(', ');
  if (!repoOptions || !repoOptions.length) await loadRepoOptions();
  $('#chantierReposFiltre').value = '';
  renderChantierRepos(c.repos);
  $('#chantierModal').hidden = false;
  f.elements.name.focus();
}

/* Jira → « Créer un chantier » sur une epic : le formulaire pré-rempli, l'humain enregistre. */
async function nouveauChantierDepuisEpic(cle, resume = '') {
  navTab('chantiers');
  await ouvrirFormChantier(null, { name: resume ? `${cle} — ${resume}`.slice(0, 120) : cle, epics: [cle] });
}

$('#chantierNouveau') && $('#chantierNouveau').addEventListener('click', () => ouvrirFormChantier());
const fermerFormChantier = () => { $('#chantierModal').hidden = true; };
$('#chantierAnnuler') && $('#chantierAnnuler').addEventListener('click', fermerFormChantier);
// Un clic sur le fond ferme, comme Échap (`demarrage.js`) ; un clic DANS le formulaire, non.
$('#chantierModal') && $('#chantierModal').addEventListener('mousedown', (e) => { if (e.target === e.currentTarget) fermerFormChantier(); });
$('#chantierRecherche') && $('#chantierRecherche').addEventListener('input', renderChantiers);
$('#chantierVoirFermes') && $('#chantierVoirFermes').addEventListener('change', renderChantiers);
// Le filtre CACHE des dépôts, il ne décoche rien.
$('#chantierReposFiltre') && $('#chantierReposFiltre').addEventListener('input', (e) => {
  const q = e.target.value.trim().toLowerCase();
  $$('#chantierRepos label').forEach((l) => { l.hidden = !!q && !l.dataset.filtre.includes(q); });
});
$('#chantierForm') && $('#chantierForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.currentTarget;
  const corps = {
    name: f.elements.name.value, goal: f.elements.goal.value,
    criteria: {
      epics: chantierCles(f.elements.epics.value), tickets: chantierCles(f.elements.tickets.value),
      branches: chantierCles(f.elements.branches.value),
      repos: $$('#chantierRepos input:checked').map((i) => i.value),
    },
  };
  await busy(f.querySelector('[type=submit]'), async () => {
    let w;
    try {
      w = CHANTIERS.edition
        ? await api(`/workspaces/${CHANTIERS.edition}`, { method: 'PUT', body: corps })
        : await api('/workspaces', { method: 'POST', body: corps });
    } catch (err) { toast(err.message, true); return; }
    fermerFormChantier();
    if (w.lecture && w.lecture.erreur) toast(tr('chantier.ui.jira-echec', { detail: w.lecture.erreur }), true);
    CHANTIERS.ouvert = w.uid;
    await loadChantiers();
  });
});
$('#chantierListe') && $('#chantierListe').addEventListener('click', (e) => {
  const b = e.target.closest('[data-chantier]');
  if (b) ouvrirChantier(b.dataset.chantier, { sansNav: true });
});
