'use strict';
/* Chantiers : la liste, la création et la modification (critères, périmètre de dépôts). */
// @expose loadChantiers, ouvrirChantier, nouveauChantierDepuisEpic, ouvrirPlanDeChantier
const CHANTIERS = { rows: [], ouvert: null, edition: null };

const chantierCles = (v) => String(v || '').split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
// La même forme que le serveur (`notes/chantiers.js`, CLE_TICKET) : il ÉCARTE en silence une clé mal formée.
const CHANTIER_CLE = /^[A-Z][A-Z0-9]+-\d+$/;

/* ---------- Le champ à étiquettes : plusieurs epics, plusieurs tickets ----------
   Une étiquette par clé, retirée par sa croix ; la saisie en cours reste dans le champ. Entrée, virgule, espace
   ou un collage posent les clés ; une clé mal formée RESTE dans le champ, marquée — le serveur l'aurait
   écartée sans un mot. */
function chantierClesZone(nom) { return $(`#chantierForm [data-cles="${nom}"]`); }
function chantierClesPoser(nom, liste) {
  const zone = chantierClesZone(nom); if (!zone) return;
  zone.querySelectorAll('.chantier-cle').forEach((c) => c.remove());
  const champ = zone.querySelector('input');
  for (const k of [...new Set(liste || [])]) {
    champ.insertAdjacentHTML('beforebegin', `<span class="chantier-cle" data-cle="${esc(k)}">${esc(k)}<button type="button" class="chantier-cle-retirer" data-cle-retirer aria-label="${esc(tr('chantier.ui.cle-retirer', { cle: k }))}">×</button></span>`);
  }
  champ.value = '';
  champ.classList.remove('is-invalid');
  champ.removeAttribute('title');
}
const chantierClesValeurs = (nom) => $$(`#chantierForm [data-cles="${nom}"] .chantier-cle`).map((c) => c.dataset.cle);
/* Pose ce qui est saisi ; rend false s'il reste une clé mal formée dans le champ. */
function chantierClesValider(nom) {
  const zone = chantierClesZone(nom); if (!zone) return true;
  const champ = zone.querySelector('input');
  const saisies = chantierCles(champ.value.toUpperCase());
  const bonnes = saisies.filter((k) => CHANTIER_CLE.test(k));
  const mauvaises = saisies.filter((k) => !CHANTIER_CLE.test(k));
  if (bonnes.length) chantierClesPoser(nom, [...chantierClesValeurs(nom), ...bonnes]);
  champ.value = mauvaises.join(' ');
  champ.classList.toggle('is-invalid', mauvaises.length > 0);
  if (mauvaises.length) champ.title = tr('chantier.ui.cle-invalide', { cles: mauvaises.join(', ') }); else champ.removeAttribute('title');
  return !mauvaises.length;
}
$$('#chantierForm [data-cles]').forEach((zone) => {
  const nom = zone.dataset.cles;
  const champ = zone.querySelector('input');
  champ.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ',' || e.key === ';' || e.key === ' ') && champ.value.trim()) {
      e.preventDefault();
      chantierClesValider(nom);
    } else if (e.key === 'Backspace' && !champ.value) {
      const der = zone.querySelectorAll('.chantier-cle');
      if (der.length) { der[der.length - 1].remove(); }
    }
  });
  // Un collage « PAY-1, PAY-2 PAY-3 » se pose d'un coup.
  champ.addEventListener('input', () => { if (/[\s,;]/.test(champ.value)) chantierClesValider(nom); });
  champ.addEventListener('blur', () => { if (champ.value.trim()) chantierClesValider(nom); });
  zone.addEventListener('click', (e) => {
    const x = e.target.closest('[data-cle-retirer]');
    if (x) { e.preventDefault(); x.closest('.chantier-cle').remove(); champ.focus(); return; }
    if (e.target === zone) champ.focus();
  });
});
const chantierRepoRef = (r) => `${r.forge || 'gitlab'}/${r.project}`;

function chantierBarreHtml(av) {
  const tk = av && av.tickets;
  if (!tk || !tk.total) return '';
  const pc = (n) => Math.round((n / tk.total) * 100);
  return `<div class="chantier-barre" title="${esc(tr('chantier.ui.barre', { done: tk.done, total: tk.total }))}">
    <span class="fait" style="width:${pc(tk.done)}%"></span><span class="encours" style="width:${pc(tk.indeterminate)}%"></span></div>`;
}

/* LE POURCENTAGE D'AVANCEMENT : les tickets terminés quand le chantier en a, sinon les MR mergées parmi ses MR
   (mergées + ouvertes). Ni l'un ni l'autre : rien — un 0 % sur un chantier vide ferait croire à un retard. */
function chantierPourcentage(av) {
  const tk = av && av.tickets;
  if (tk && tk.total) return { pc: Math.round((tk.done / tk.total) * 100), titre: tr('chantier.ui.pc-tickets', { done: tk.done, total: tk.total }) };
  const m = (av && av.mrs) || {};
  const total = (m.merged || 0) + (m.ouvertes || 0);
  if (total) return { pc: Math.round(((m.merged || 0) / total) * 100), titre: tr('chantier.ui.pc-mrs', { done: m.merged || 0, total }) };
  return null;
}

function renderChantiers() {
  const box = $('#chantierListe'); if (!box) return;
  const q = String(($('#chantierRecherche') || {}).value || '').trim().toLowerCase();
  const fermes = !!($('#chantierVoirFermes') || {}).checked;
  const rows = CHANTIERS.rows.filter((w) => (fermes || w.status === 'actif')
    && (!q || `${w.name} ${w.goal}`.toLowerCase().includes(q)));
  if (!rows.length) {
    box.innerHTML = emptyState({ icon: 'target', title: tr('chantier.ui.vide-titre'), text: tr('chantier.ui.vide-texte') });
    return;
  }
  box.innerHTML = rows.map((w) => {
    const av = w.avancement || { tickets: {}, mrs: {} };
    return `<button type="button" class="chantier-carte${w.uid === CHANTIERS.ouvert ? ' active' : ''}" data-chantier="${esc(w.uid)}">
      <span class="chantier-carte-nom">${esc(w.name)} <span class="chantier-statut chantier-statut-${esc(w.status)}">${esc(tr(`chantier.statut.${w.status}`))}</span>${w.shared ? ` <svg class="ico chantier-carte-partage" aria-label="${esc(tr('chantier.ui.partage'))}"><title>${esc(tr('chantier.ui.partage'))}</title><use href="#i-users"/></svg>` : ''}</span>
      ${(() => {
    /* Des critères Jira jamais lus : l'avancement est inconnu, pas nul — « tickets à lire » plutôt que « 0 % ». */
    if (chantierTicketsALire(w)) return `<span class="chantier-carte-avance"><span class="chantier-carte-pc chantier-carte-a-lire" title="${esc(tr('chantier.equipe.a-lire'))}">${esc(tr('chantier.equipe.a-lire-court'))}</span></span>`;
    const p = chantierPourcentage(av);
    // Sans ticket, la barre suit les MR mergées : même forme, une seule couleur.
    const barre = chantierBarreHtml(av) || (p ? `<div class="chantier-barre" title="${esc(p.titre)}"><span class="fait" style="width:${p.pc}%"></span></div>` : '');
    return p ? `<span class="chantier-carte-avance">${barre}<span class="chantier-carte-pc" title="${esc(p.titre)}">${esc(tr('chantier.ui.pc', { pc: p.pc }))}</span></span>` : '';
  })()}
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
  majPastilleChantiers(CHANTIERS.rows);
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
  if (CHANTIERS.ouvert !== uid || !$('#chantierPlan').hidden) fermerVuePlan();   // un autre chantier : son plan ouvert se referme
  CHANTIERS.ouvert = uid;
  renderChantiers();
  await chargerPageChantier(uid);
}

/* Une adresse `#/chantiers/<uid>/plans/<id>` : le chantier, puis son plan à la place de sa page. */
async function ouvrirPlanDeChantier(uid, id) {
  await ouvrirChantier(uid);
  if (chantierPage && chantierPage.uid === uid) await ouvrirPlanDepuisChantier(id, chantierPage);
}

/* ---------- Le formulaire : créer ou modifier ---------- */
function renderChantierRepos(choisis) {
  const box = $('#chantierRepos'); if (!box) return;
  const sel = new Set(choisis || []);
  box.innerHTML = (repoOptions || []).map((r) => `<label data-filtre="${esc(r.project.toLowerCase())}"><input type="checkbox" value="${esc(chantierRepoRef(r))}"${sel.has(chantierRepoRef(r)) ? ' checked' : ''} /> ${esc(r.project)}</label>`).join('')
    || `<span class="chantier-vide">${esc(tr('chantier.ui.aucun-depot'))}</span>`;
}

/* L'AGENT DE DOMAINE du chantier : un combo à recherche parmi les agents qui portent un sujet. Un agent choisi par un
   collègue et absent de ce poste garde sa valeur (son uid) : on l'affiche comme tel, enregistrer ne l'efface pas. */
function renderChantierAgent(w) {
  const box = $('#chantierAgentBox'); if (!box) return;
  const a = w && w.agent;
  const uid = (w && w.agent_uid) || '';
  const label = a ? a.name : (uid ? tr('chantier.agent.absent-court') : '');
  box.innerHTML = comboHtml('chantier-agent-uid', { value: uid, label, ph: tr('chantier.agent.ph') });
  wireCombo(box, 'chantier-agent-uid', async () => {
    let liste = [];
    try { liste = (await api('/agents')).filter((x) => x.knowledge_prompt); } catch { liste = []; }
    return [{ value: '', label: tr('chantier.agent.aucun') }, ...liste.map((x) => ({ value: x.uid, label: x.name }))];
  });
}

async function ouvrirFormChantier(w = null, preRempli = {}) {
  const f = $('#chantierForm');
  CHANTIERS.edition = w ? w.uid : null;
  $('#chantierFormTitre').textContent = tr(w ? 'chantier.ui.modifier-titre' : 'chantier.ui.nouveau');
  const c = (w && w.criteria) || { epics: [], tickets: [], branches: [], repos: [] };
  f.elements.name.value = w ? w.name : (preRempli.name || '');
  f.elements.goal.value = w ? w.goal : (preRempli.goal || '');
  chantierClesPoser('epics', preRempli.epics || c.epics || []);
  chantierClesPoser('tickets', c.tickets || []);
  f.elements.branches.value = (c.branches || []).join(', ');
  renderChantierAgent(w);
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
  const epicsOk = chantierClesValider('epics');
  const ticketsOk = chantierClesValider('tickets');
  if (!epicsOk || !ticketsOk) {
    toast(tr('chantier.ui.cles-a-corriger'), true);
    (epicsOk ? f.elements.tickets : f.elements.epics).focus();
    return;
  }
  const corps = {
    name: f.elements.name.value, goal: f.elements.goal.value,
    criteria: {
      epics: chantierClesValeurs('epics'), tickets: chantierClesValeurs('tickets'),
      branches: chantierCles(f.elements.branches.value),
      repos: $$('#chantierRepos input:checked').map((i) => i.value),
    },
    agent_uid: ($('#chantierAgentBox .chantier-agent-uid') || {}).value || '',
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

/* LA PASTILLE DU MENU : ce qui bloque dans les chantiers ACTIFS. Sans elle il fallait ouvrir l'écran pour savoir
   qu'un chantier attendait quelqu'un. Relue à l'ouverture de l'application puis toutes les cinq minutes, fenêtre
   visible et menu affiché seulement ; l'écran ouvert la recale à chaque chargement. */
function majPastilleChantiers(rows) {
  const el = $('#navChantiersBloque');
  if (!el) return;
  const n = (rows || []).filter((w) => w.status === 'actif').reduce((s, w) => s + (Number(w.blocages) || 0), 0);
  el.textContent = n;
  el.hidden = !n;
  const bulle = tr('nav.chantiers.bloque', { n, count: n });
  el.dataset.tip = bulle;
  el.title = '';
  el.setAttribute('aria-label', bulle);
}
(async () => {
  if (document.readyState === 'loading') await new Promise((r) => document.addEventListener('DOMContentLoaded', r, { once: true }));
  const relire = async () => {
    const b = $('nav button[data-tab="chantiers"]');
    if (!b || b.hidden || document.hidden) return;
    try { majPastilleChantiers(await api('/workspaces')); } catch { /* hors ligne : la pastille garde son dernier état */ }
  };
  relire();
  setInterval(relire, 300000);
})();
