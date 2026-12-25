'use strict';
/* Chantiers : la page d'un chantier — avancement, blocages, contenu (avec la raison de chaque ligne),
   tickets, et le journal des décisions. */
let chantierPage = null;

function chantierRaisonHtml(r) {
  if (!r) return '';
  const v = r.critere === 'mr' || r.critere === 'lot' ? '' : (r.valeur || '');
  return `<span class="chantier-raison">${esc(tr(`chantier.raison.${r.critere}`, { valeur: v }))}</span>`;
}

const chantierLienMr = (m) => `#/reviews/${m.id}`;

/* L'infobulle de « Nouvelle session dans ce chantier » : un résumé de ce que le chantier transmettra. */
function chantierTitreNouvelleSession(ap) {
  const a = ap || { n: 0, epinglees: 0, omises: 0 };
  if (!a.n) return tr('chantier.ui.ns-aucune');
  return tr('chantier.ui.ns-titre', { n: a.n, count: a.n })
    + (a.epinglees ? tr('chantier.ui.ns-epinglees', { n: a.epinglees, count: a.epinglees }) : '')
    + (a.omises ? tr('chantier.ui.ns-omises', { n: a.omises, count: a.omises }) : '');
}

/* Une ligne de MR : la note de sa dernière review (couleur des cartes de Reviews), son état, le lien forge. */
function chantierNoteHtml(v) {
  if (v == null) return `<span class="note none chantier-note" title="${esc(tr('chantier.ui.sans-review'))}">—</span>`;
  const cls = v >= 0.7 ? 'good' : v >= 0.4 ? 'mid' : 'bad';
  return `<span class="note ${cls} chantier-note" title="${esc(tr('review.note.title'))}">${esc(fmtNote10(v * 10))}</span>`;
}
function chantierLienExterneHtml(url, titre) {
  if (!url) return '';
  return `<a class="btn btn-icon btn-sm btn-ghost" href="${esc(safeUrl(url))}" target="_blank" rel="noopener noreferrer" title="${esc(titre)}" aria-label="${esc(titre)}"><svg class="ico ico-sm"><use href="#i-external"/></svg></a>`;
}
/* Une MR mergée dit OÙ et QUAND : la branche cible et le jour (l'heure au survol). */
function chantierMrExtra(m) {
  const etat = m.merged_at
    ? `<span class="chantier-raison chantier-merge" title="${esc(fmtDateHour(m.merged_at))}">${esc(tr('chantier.ui.mergee-dans', { branche: m.target_branch || '?', date: fmtDate(m.merged_at) }))}</span>`
    : (m.closed_at || m.closed_seen) ? `<span class="chantier-raison">${esc(tr('chantier.ui.fermee'))}</span>` : '';
  return `${etat}${chantierNoteHtml(m.note_value)}`
    + chantierLienExterneHtml(m.web_url, tr('mr.link.forge-title', { forge: forgeLabel(m.forge) }));
}
/* Une ligne de ticket : le titre mène à Jira, le statut est coloré par sa catégorie (à faire / en cours / terminé). */
function chantierTicketExtra(tk) {
  const cat = ['new', 'indeterminate', 'done'].includes(tk.status_category) ? tk.status_category : 'new';
  return `<span class="chantier-ticket-statut chantier-ticket-${cat}">${esc(tk.status || tr(`chantier.ui.categorie-${cat}`))}</span>`
    + `${tk.assignee ? `<span class="chantier-raison">${esc(tk.assignee)}</span>` : ''}`;
}

/* `externe` : un lien hors de l'application (forge, Jira), ouvert dans un nouvel onglet. */
/* `plan` : l'id d'un plan Jira, ouvert dans Jira → Plans (il n'a pas d'adresse à lui). */
/* `pioche` : « mr|12 », « ticket|PROJ-1 », « page|<url> » — une case pour joindre la ligne à une question à l'IA. */
function chantierLigne({ href = '', externe = false, plan = null, titre, raison, extra = '', kind, id, pioche = '', etat = '', nature = '' }) {
  const cible = externe ? ' target="_blank" rel="noopener noreferrer"' : '';
  const t = plan != null ? `<a href="#" data-chplan="${esc(String(plan))}">${esc(titre)}</a>`
    : href ? `<a href="${esc(safeUrl(href))}"${cible}>${esc(titre)}</a>` : esc(titre);
  const exclure = kind ? `<button type="button" class="btn btn-icon btn-sm btn-ghost" data-chexclure="${esc(kind)}:${esc(String(id))}" title="${esc(tr('chantier.ui.exclure'))}"><svg class="ico ico-sm"><use href="#i-eye-off"/></svg></button>` : '';
  const caseP = pioche ? `<input type="checkbox" class="chantier-pioche" data-chpioche="${esc(pioche)}"${chantierPiocheCochee(pioche) ? ' checked' : ''} aria-label="${esc(tr('chantier.pioche.case'))}" />` : '';
  const filtre = ` data-cherche="${esc(String(titre || '').toLowerCase())}"${etat ? ` data-etat="${esc(etat)}"` : ''}`;
  return `<div class="chantier-ligne"${filtre}>${caseP}${nature}<span class="titre">${t}</span>${extra}${chantierRaisonHtml(raison)}${exclure}</div>`;
}

/* LA PIOCHE : ce qu'on coche sur la page pour le joindre à une question à l'IA. Elle survit aux rechargements
   de la page (un rafraîchissement ne décoche rien) et se vide quand on change de chantier. */
let chantierPioche = { uid: null, mr: new Set(), ticket: new Set(), page: new Set() };
function chantierPiocheDe(uid) {
  if (chantierPioche.uid !== uid) chantierPioche = { uid, mr: new Set(), ticket: new Set(), page: new Set() };
  return chantierPioche;
}
function chantierPiocheCochee(cle) {
  const i = cle.indexOf('|');
  const s = chantierPioche[cle.slice(0, i)];
  return !!(s && s.has(cle.slice(i + 1)));
}
const chantierPiocheTaille = () => chantierPioche.mr.size + chantierPioche.ticket.size + chantierPioche.page.size;
// La barre « Demander à l'IA » : son libellé suit la sélection sans redessiner la page.
function chantierPiocheBarreHtml() {
  const n = chantierPiocheTaille();
  return `<div class="chantier-bloc chantier-pioche-barre" id="chantierPiocheBarre">
    <span class="muted">${esc(tr(n ? 'chantier.pioche.n' : 'chantier.pioche.aide', { n, count: n }))}</span>
    <span class="spacer"></span>
    ${n ? `<button type="button" class="btn btn-sm" id="chantierPiocheVider">${esc(tr('chantier.pioche.vider'))}</button>` : ''}
    <button type="button" class="btn btn-sm btn-primary" id="chantierDemander" title="${esc(tr('chantier.pioche.demander-titre'))}">${svgIco('bulle')}${esc(tr(n ? 'chantier.pioche.demander-n' : 'chantier.pioche.demander', { n, count: n }))}</button>
  </div>`;
}
function majPiocheBarre() {
  const b = $('#chantierPiocheBarre');
  if (b) b.outerHTML = chantierPiocheBarreHtml();
  const box = $('#chantierPage');
  if (box) chantierMontrerOnglet(box);
}

/* LES TICKETS : chacun peut être SORTI du chantier (un ticket de l'epic qui ne le concerne pas) — il ne compte plus,
   ses MR et sessions sortent avec lui. Les tickets sortis restent repliés sous la liste, et « Remettre » les ramène. */
function chantierTicketsHtml(p) {
  const sortir = (tk) => (p.criteria.epics.includes(tk.ticket_key) ? ''
    : `<button type="button" class="btn btn-icon btn-sm btn-ghost" data-chticket-sortir="${esc(tk.ticket_key)}" title="${esc(tr('chantier.tickets.sortir'))}"><svg class="ico ico-sm"><use href="#i-eye-off"/></svg></button>`);
  const cat = (tk) => (['new', 'indeterminate', 'done'].includes(tk.status_category) ? tk.status_category : 'new');
  const lignes = (p.tickets || []).map((tk) => chantierLigne({
    href: tk.url || '', externe: true, titre: `${tk.ticket_key} — ${tk.summary || ''}`, pioche: `ticket|${tk.ticket_key}`, etat: cat(tk),
    extra: (p.criteria.epics.includes(tk.ticket_key) ? `<span class="chantier-raison">${esc(tr('chantier.tickets.epic'))}</span>` : '') + chantierTicketExtra(tk) + sortir(tk),
  }));
  const sortis = p.tickets_sortis || [];
  if (!lignes.length && !sortis.length) return '';
  const replie = sortis.length ? `<details class="chantier-acceptes" id="chantierTicketsSortis"><summary>${esc(tr('chantier.tickets.sortis', { n: sortis.length, count: sortis.length }))}</summary>${sortis.map((tk) => chantierLigne({
    href: tk.url || '', externe: true, titre: `${tk.ticket_key}${tk.summary ? ` — ${tk.summary}` : ''}`,
    extra: `<span class="chantier-raison">${esc(tr('chantier.tickets.sorti-par', { who: tk.sorti_par || '—', at: fmtDate(tk.sorti_le) }))}</span><button type="button" class="btn btn-sm" data-chticket-remettre="${esc(tk.ticket_key)}">${esc(tr('chantier.tickets.remettre'))}</button>`,
  })).join('')}</details>` : '';
  // Le décompte ne retient pas l'epic elle-même : elle est listée (son statut se lit), pas comptée — comme l'avancement.
  const n = (p.tickets || []).filter((tk) => !p.criteria.epics.includes(tk.ticket_key)).length;
  const etats = ['new', 'indeterminate', 'done'].map((c) => ({ v: c, label: tr(`chantier.ui.categorie-${c}`), n: (p.tickets || []).filter((tk) => cat(tk) === c).length }));
  return `<div class="chantier-bloc" id="chantierTickets"><h3>${esc(tr('chantier.ui.tickets'))} <span class="muted">${n}</span></h3>
    ${chantierListeHtml('tickets', lignes, etats)}${replie}</div>`;
}

/* Les pages Confluence du chantier : une liste d'adresses, lues seulement quand une question les joint. */
function chantierPagesHtml(p) {
  const pages = p.confluence || [];
  const lignes = pages.map((pg) => chantierLigne({
    href: pg.url, externe: true, titre: pg.title || pg.url, pioche: `page|${pg.url}`,
    extra: `${pg.added_by ? `<span class="chantier-raison">${esc(pg.added_by)}</span>` : ''}<button type="button" class="btn btn-icon btn-sm btn-ghost" data-chpage-retirer="${esc(pg.url)}" title="${esc(tr('chantier.pages.retirer'))}"><svg class="ico ico-sm"><use href="#i-close"/></svg></button>`,
  })).join('');
  return `<div class="chantier-bloc" id="chantierPages"><h3>${esc(tr('chantier.pages.titre'))} <span class="muted">${pages.length}</span></h3>
    ${lignes || `<p class="muted">${esc(tr('chantier.pages.vide'))}</p>`}
    <form id="chantierPageForm" class="chantier-page-form">
      <input name="url" type="url" required placeholder="${esc(tr('chantier.pages.url-ph'))}" />
      <input name="title" placeholder="${esc(tr('chantier.pages.titre-ph'))}" />
      <button type="submit" class="btn btn-sm">${svgIco('plus')}${esc(tr('chantier.pages.ajouter'))}</button>
    </form>
    <p class="muted chantier-pages-note">${esc(tr('chantier.pages.note'))}</p>
  </div>`;
}

function chantierSectionHtml(titre, lignes, { cle = '', etats = null, vide = '', sousTitre = '' } = {}) {
  if (!lignes.length) return vide ? `<div class="chantier-bloc"><h3>${esc(titre)}</h3><div class="chantier-vide">${esc(vide)}</div></div>` : '';
  return `<div class="chantier-bloc"><h3>${esc(titre)} <span class="muted">${lignes.length}</span>${sousTitre ? `<span class="chantier-periode">${esc(sousTitre)}</span>` : ''}</h3>${cle ? chantierListeHtml(cle, lignes, etats) : lignes.join('')}</div>`;
}

/* UNE LISTE LONGUE SE FILTRE. Un chantier de cent MR et cent tickets faisait une page sans fin : chaque liste a son
   onglet, et au-delà de quelques lignes un champ de recherche et, s'il y a lieu, un tri par état. Le filtre MASQUE :
   une ligne cochée pour « Demander à l'IA » le reste, cachée ou non. Le filtre survit au rechargement de la page. */
const CHANTIER_FILTRE_MIN = 6;
const chantierFiltres = {};
function chantierListeHtml(cle, lignes, etats = null) {
  const f = chantierFiltres[cle] || { q: '', etat: '' };
  const barre = lignes.length >= CHANTIER_FILTRE_MIN ? `<div class="chantier-filtres">
      <input type="search" class="search chantier-filtre" data-chfiltre="${esc(cle)}" value="${esc(f.q)}" placeholder="${esc(tr('chantier.ui.filtrer'))}" aria-label="${esc(tr('chantier.ui.filtrer'))}" />
      ${etats ? `<div class="segmented chantier-etats" role="group">${[{ v: '', label: tr('chantier.ui.etat-tous'), n: lignes.length }, ...etats].map((e) => `<button type="button" data-chetat="${esc(cle)}|${esc(e.v)}" class="${f.etat === e.v ? 'active' : ''}" aria-pressed="${f.etat === e.v ? 'true' : 'false'}"${e.n || !e.v ? '' : ' disabled'}>${esc(e.label)} <span class="seg-count">${e.n}</span></button>`).join('')}</div>` : ''}
      <span class="muted chantier-filtre-compte" data-chcompte="${esc(cle)}"></span>
    </div>` : '';
  return `${barre}<div class="chantier-liste-lignes" data-chliste="${esc(cle)}">${lignes.join('')}<div class="chantier-vide" data-chaucun hidden>${esc(tr('chantier.ui.filtre-aucun'))}</div></div>`;
}
function chantierAppliquerFiltre(box, cle) {
  const liste = box.querySelector(`[data-chliste="${cle}"]`);
  if (!liste) return;
  const f = chantierFiltres[cle] || { q: '', etat: '' };
  const q = f.q.trim().toLowerCase();
  const lignes = [...liste.querySelectorAll(':scope > .chantier-ligne')];
  let vues = 0;
  for (const l of lignes) {
    l.hidden = (Boolean(q) && !(l.dataset.cherche || '').includes(q)) || (Boolean(f.etat) && l.dataset.etat !== f.etat);
    if (!l.hidden) vues += 1;
  }
  liste.querySelector('[data-chaucun]').hidden = vues > 0 || !lignes.length;
  const c = box.querySelector(`[data-chcompte="${cle}"]`);
  if (c) c.textContent = vues === lignes.length ? '' : tr('chantier.ui.filtre-compte', { n: vues, total: lignes.length });
}

/* LES ONGLETS DE LA PAGE : l'aperçu (avancement, ce qui bloque), puis une liste par onglet, son nombre dans
   l'onglet. Le choix tient d'un chantier à l'autre et d'une visite à l'autre ; un onglet vide se cache. */
const CHANTIER_ONGLETS = ['apercu', 'mrs', 'tickets', 'sessions', 'decisions', 'pages', 'echanges', 'autres'];
let chantierOnglet = (() => { try { return localStorage.getItem('aidevtools_chantier_onglet') || 'apercu'; } catch { return 'apercu'; } })();
function chantierOngletsHtml(n, alerte) {
  const visibles = CHANTIER_ONGLETS.filter((k) => !['echanges', 'autres'].includes(k) || n[k]);
  return `<div class="chantier-onglets" role="tablist">${visibles.map((k) => `<button type="button" role="tab" data-chonglet="${k}" aria-selected="false">${esc(tr(`chantier.onglet.${k}`))}${k === 'apercu'
    ? (alerte ? ` <span class="chantier-onglet-n chantier-onglet-alerte">${alerte}</span>` : '')
    : ` <span class="chantier-onglet-n">${n[k] || 0}</span>`}</button>`).join('')}</div>`;
}
const CHANTIER_ONGLETS_PIOCHE = ['mrs', 'tickets', 'pages'];
function chantierMontrerOnglet(box) {
  if (!box.querySelector(`[data-chonglet="${chantierOnglet}"]`)) chantierOnglet = 'apercu';
  for (const b of box.querySelectorAll('[data-chonglet]')) {
    const on = b.dataset.chonglet === chantierOnglet;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  }
  for (const s of box.querySelectorAll('[data-chpanneau]')) s.hidden = s.dataset.chpanneau !== chantierOnglet;
  // « Demander à l'IA » là où l'on pioche, ou dès qu'une sélection existe : elle se lit d'où qu'on soit.
  const barre = box.querySelector('#chantierPiocheBarre');
  if (barre) barre.hidden = !CHANTIER_ONGLETS_PIOCHE.includes(chantierOnglet) && !chantierPiocheTaille();
}

/* L'agent de domaine du chantier, sous ses critères : son nom ouvre sa connaissance. */
function chantierAgentHtml(p) {
  if (!p.agent_uid) return '';
  const a = p.agent;
  return `<div class="chantier-agent">${svgIco('bot')}<span class="muted">${esc(tr('chantier.agent.libelle'))}</span>
    ${a ? `<a href="#" data-chagent="${esc(String(a.id))}" title="${esc(tr('chantier.agent.ouvrir'))}">${esc(a.name)}</a>`
    : `<span class="chantier-raison">${esc(tr('chantier.agent.absent'))}</span>`}</div>`;
}

/* « Ce qui bloque » : chaque blocage peut être ACCEPTÉ à la main (il ne compte plus, l'objet n'est pas
   touché) ; les acceptés restent listés, repliés, avec qui et quand, et se rétablissent d'un clic. */
function chantierBlocagesHtml(p) {
  const lien = (b) => (b.kind === 'mr' ? `#/reviews/${b.id}` : b.kind === 'task' ? `#/sessions/code/${b.id}` : b.kind === 'local_task' ? `#/sessions/local/${b.id}` : '');
  const type = (b) => `<span class="chantier-blocage-type">${esc(tr(`chantier.blocage.${b.type}`, { n: b.n || 0, note: b.note || 0, jours: b.jours || 0 }))}</span>`;
  const accepter = (b) => `<button type="button" class="btn btn-sm" data-chaccept="${esc(b.type)}|${esc(b.kind)}|${esc(String(b.id))}" title="${esc(tr('chantier.ui.accepter-titre'))}">${esc(tr('chantier.ui.accepter'))}</button>`;
  const acceptes = p.blocages_acceptes || [];
  // CE QUE C'EST, d'un coup d'œil : une MR, une session (sur dépôt ou dossier local), un ticket.
  const NATURES = { mr: 'merge', task: 'bot', local_task: 'folder', ticket: 'tag' };
  const nature = (b) => (NATURES[b.kind] ? `<span class="chantier-nature chantier-nature-${esc(b.kind)}">${svgIco(NATURES[b.kind])}${esc(tr(`chantier.nature.${b.kind}`))}</span>` : '');
  const replie = acceptes.length ? `<details class="chantier-acceptes"><summary>${esc(tr('chantier.ui.acceptes', { n: acceptes.length, count: acceptes.length }))}</summary>${acceptes.map((b) => chantierLigne({
    href: lien(b), titre: b.titre, nature: nature(b),
    extra: `${type(b)}<span class="chantier-raison">${esc(tr('chantier.ui.accepte-par', { by: b.accepte_par || '—', at: fmtDate(b.accepte_le) }))}</span>`
      + `<button type="button" class="btn btn-sm" data-chrestore="${esc(b.cle)}">${esc(tr('chantier.ui.retablir'))}</button>`,
  })).join('')}</details>` : '';
  const lignes = p.blocages.length
    ? p.blocages.map((b) => chantierLigne({ href: lien(b), titre: b.titre, nature: nature(b), extra: type(b) + accepter(b) })).join('')
    : `<div class="chantier-vide">${esc(tr('chantier.ui.aucun-blocage'))}</div>`;
  const relire = `<button type="button" class="btn btn-sm btn-icon chantier-relire" data-chrelire title="${esc(tr('chantier.ui.relire-titre'))}" aria-label="${esc(tr('chantier.ui.relire-titre'))}">${svgIco('refresh')}</button>`;
  return `<div class="chantier-bloc" id="chantierBlocages"><h3>${esc(tr('chantier.ui.blocages'))}${p.blocages.length ? ` <span class="muted">${p.blocages.length}</span>` : ''}${relire}</h3>${lignes}${replie}</div>`;
}

function chantierDecisionHtml(d) {
  const meta = [
    tr(`chantier.source.${d.source}`), d.author || '', fmtDate(d.created_at),
    d.scope_repos && d.scope_repos.length ? tr('chantier.ui.portee', { repos: d.scope_repos.join(', ') }) : '',
    d.scope_file ? tr('chantier.ui.portee-constat', { file: d.scope_file }) : '',
    d.status === 'active' && d.confirmed_at ? tr('chantier.ui.confirmee', { at: fmtDate(d.confirmed_at) }) : '',
    d.status !== 'active' && d.status !== 'proposee' ? tr(`chantier.decision.statut.${d.status}`) : '',
  ].filter(Boolean).map((x) => `<span>${esc(x)}</span>`).join('');
  const actions = d.status === 'proposee'
    ? `<button type="button" class="btn btn-sm btn-primary" data-chdec="accept" data-uid="${esc(d.uid)}">${esc(tr('chantier.ui.accepter'))}</button>
       <button type="button" class="btn btn-sm" data-chdec="refuse" data-uid="${esc(d.uid)}">${esc(tr('chantier.ui.refuser'))}</button>`
    : d.status === 'active'
      ? `<button type="button" class="btn btn-sm btn-ghost" data-chdec="confirm" data-uid="${esc(d.uid)}" title="${esc(tr('chantier.ui.toujours-valable-titre'))}"><svg class="ico ico-sm"><use href="#i-check"/></svg>${esc(tr('chantier.ui.toujours-valable'))}</button>
         <button type="button" class="btn btn-sm btn-ghost${d.pinned ? ' active' : ''}" data-chdec="pin" data-pinned="${d.pinned ? '0' : '1'}" data-uid="${esc(d.uid)}" aria-pressed="${d.pinned ? 'true' : 'false'}" title="${esc(tr(d.pinned ? 'chantier.ui.desepingler-titre' : 'chantier.ui.epingler-titre'))}"><svg class="ico ico-sm"><use href="#i-pin"/></svg>${esc(tr(d.pinned ? 'chantier.ui.desepingler' : 'chantier.ui.epingler'))}</button>
         <button type="button" class="btn btn-sm btn-ghost" data-chdec="replace" data-uid="${esc(d.uid)}">${esc(tr('chantier.ui.remplacer'))}</button>
         <button type="button" class="btn btn-sm btn-ghost" data-chdec="abandon" data-uid="${esc(d.uid)}">${esc(tr('chantier.ui.abandonner'))}</button>`
      : '';
  return `<div class="chantier-decision ${esc(d.status)}" data-decision="${esc(d.uid)}">
    <div class="chantier-decision-titre">${d.pinned && d.status === 'active' ? `<svg class="ico ico-sm" aria-label="${esc(tr('chantier.ui.epinglee'))}"><use href="#i-pin"/></svg>` : ''}${d.status === 'proposee' ? `<span class="chantier-statut">${esc(tr('chantier.decision.statut.proposee'))}</span>` : ''}${esc(d.title)}</div>
    ${d.body ? `<div class="chantier-decision-corps">${esc(d.body)}</div>` : ''}
    <div class="chantier-decision-meta">${meta}<span class="spacer"></span>${actions}</div>
  </div>`;
}

/* LA PORTÉE d'une décision : facultative, parmi les dépôts du chantier (ceux d'une portée déjà posée en plus,
   pour qu'un « Remplacer » ne la perde pas). Rien de coché = tous les dépôts. Un filtre MASQUE sans décocher. */
function chantierDepotsDecisionHtml(p) {
  const refs = new Map((p.depots || []).map((d) => [d.ref, d.project]));
  for (const d of p.decisions || []) for (const r of d.scope_repos || []) if (!refs.has(r)) refs.set(r, r.replace(/^[^/]+\//, ''));
  if (!refs.size) return '';
  const lignes = [...refs].map(([ref, projet]) => `<label class="chantier-depot" data-chdepot="${esc(projet.toLowerCase())}"><input type="checkbox" name="scope_repos" value="${esc(ref)}" /> <span>${esc(projet)}</span></label>`).join('');
  return `<fieldset class="chantier-decision-depots"><legend>${esc(tr('chantier.ui.decision-depots'))}</legend>
    <input type="search" class="chantier-depots-filtre" data-chdepots-filtre placeholder="${esc(tr('chantier.ui.filtrer-depots'))}" aria-label="${esc(tr('chantier.ui.filtrer-depots'))}" />
    <div class="chantier-depots-liste">${lignes}</div></fieldset>`;
}

function chantierDecisionsHtml(p) {
  const ds = p.decisions || [];
  return `<div class="chantier-bloc" id="chantierDecisions"><h3>${esc(tr('chantier.ui.decisions'))} <span class="muted">${ds.filter((d) => d.status === 'active').length}</span></h3>
    ${ds.length ? ds.map(chantierDecisionHtml).join('') : `<div class="chantier-vide">${esc(tr('chantier.ui.aucune-decision'))}</div>`}
    <form class="chantier-decision-form" id="chantierDecisionForm">
      <input name="title" maxlength="300" placeholder="${esc(tr('chantier.ui.decision-titre'))}" aria-label="${esc(tr('chantier.ui.decision-titre'))}" required />
      <textarea name="body" rows="2" maxlength="4000" placeholder="${esc(tr('chantier.ui.decision-pourquoi'))}" aria-label="${esc(tr('chantier.ui.decision-pourquoi'))}"></textarea>
      ${chantierDepotsDecisionHtml(p)}
      <input type="hidden" name="replace" value="" />
      <div class="chantier-form-actions"><button type="submit" class="btn btn-primary btn-sm">${esc(tr('chantier.ui.decision-ajouter'))}</button></div>
    </form></div>`;
}

/* LA SAISIE EN COURS SURVIT À UN NOUVEAU RENDU du même chantier : l'onglet et le clic sur le chantier lancent
   chacun un chargement, et le second arrivait pendant qu'on tapait l'adresse d'une page ou une décision. Une saisie
   envoyée est vidée par son formulaire (`reset`) avant le rechargement, elle ne revient donc pas. */
const CHANTIER_FORMS_SAISIE = ['#chantierPageForm', '#chantierDecisionForm'];
function chantierSaisie(box) {
  const out = [];
  for (const sel of CHANTIER_FORMS_SAISIE) {
    box.querySelectorAll(`${sel} input, ${sel} textarea`).forEach((el, i) => {
      if (el.type === 'checkbox') { if (el.checked !== el.defaultChecked) out.push({ sel, i, checked: el.checked }); }
      // Un champ caché n'a pas de « valeur par défaut » distincte (l'écrire réécrit l'attribut) : non vide, il compte.
      else if (el.type === 'hidden' ? el.value !== '' : el.value !== el.defaultValue) out.push({ sel, i, value: el.value });
    });
  }
  const actif = document.activeElement && box.contains(document.activeElement) ? document.activeElement : null;
  const focus = actif ? CHANTIER_FORMS_SAISIE.map((sel) => [sel, [...box.querySelectorAll(`${sel} input, ${sel} textarea`)].indexOf(actif)]).find(([, i]) => i >= 0) : null;
  return { out, focus };
}
function chantierRemettreSaisie(box, { out, focus }) {
  for (const s of out) {
    const el = box.querySelectorAll(`${s.sel} input, ${s.sel} textarea`)[s.i];
    if (!el) continue;
    if ('checked' in s) el.checked = s.checked; else el.value = s.value;
  }
  // « Remplacer » une décision : le bouton reprend son libellé avec le mode.
  const f = box.querySelector('#chantierDecisionForm');
  if (f && f.elements.replace.value) f.querySelector('[type=submit]').textContent = tr('chantier.ui.remplacer');
  if (focus) { const el = box.querySelectorAll(`${focus[0]} input, ${focus[0]} textarea`)[focus[1]]; if (el) el.focus({ preventScroll: true }); }
}

function renderChantierPage() {
  const box = $('#chantierPage'); if (!box) return;
  const p = chantierPage;
  if (!p) { box.innerHTML = ''; delete box.dataset.uid; return; }
  const saisie = box.dataset.uid === p.uid ? chantierSaisie(box) : null;
  // Un autre chantier : ses listes repartent sans filtre (l'onglet, lui, reste).
  if (box.dataset.uid !== p.uid) for (const k of Object.keys(chantierFiltres)) delete chantierFiltres[k];
  chantierPiocheDe(p.uid);
  const av = p.avancement;
  const c = p.criteria;
  const puces = [...c.epics.map((k) => `epic ${k}`), ...c.tickets, ...c.branches.map((b) => `${b}*`), ...c.repos, ...c.groups]
    .map((x) => `<span class="chantier-puce">${esc(x)}</span>`).join('');
  const ct = p.contenu;
  const fetched = av.tickets.fetched_at ? tr('chantier.ui.tickets-lus', { at: fmtDate(av.tickets.fetched_at) }) : tr('chantier.ui.tickets-jamais');
  const exclus = (p.links || []).filter((l) => l.mode === 'exclude' && l.kind !== 'ticket');
  const n = {
    mrs: ct.mrs.length,
    tickets: (p.tickets || []).filter((tk) => !c.epics.includes(tk.ticket_key)).length,
    sessions: ct.sessions.length + ct.local_sessions.length + ct.verifications.length,
    decisions: (p.decisions || []).filter((d) => d.status === 'active' || d.status === 'proposee').length,
    pages: (p.confluence || []).length,
    echanges: ct.questions.length,
    autres: ct.lots.length + ct.specs.length + ct.plans.length + ct.notes.length + ct.todos.length + exclus.length,
  };
  box.innerHTML = `
    <div class="chantier-bloc">
      <div class="chantier-entete">
        <div><h2>${esc(p.name)} <span class="chantier-statut chantier-statut-${esc(p.status)}">${esc(tr(`chantier.statut.${p.status}`))}</span>${p.shared ? ` <span class="chantier-partage" title="${esc(tr('chantier.ui.partage-titre'))}"><svg class="ico"><use href="#i-users"/></svg>${esc(tr('chantier.ui.partage'))}</span>` : ''}</h2>
          ${p.goal ? `<p class="chantier-but">${esc(p.goal)}</p>` : ''}
          <div class="chantier-criteres">${puces}</div>${chantierAgentHtml(p)}</div>
        <span class="spacer"></span>
        ${c.epics.length || c.tickets.length ? `<button type="button" class="btn btn-sm" id="chantierRafraichir" title="${esc(tr('chantier.ui.rafraichir-titre', { n: p.appels_rafraichir, count: p.appels_rafraichir }))}"><svg class="ico"><use href="#i-refresh"/></svg>${esc(tr('chantier.ui.rafraichir'))}</button>` : ''}
        ${p.status === 'actif' ? `<button type="button" class="btn btn-sm btn-primary" id="chantierNouvelleSession" title="${esc(chantierTitreNouvelleSession(p.apercu_session))}"><svg class="ico"><use href="#i-bot"/></svg>${esc(tr('chantier.ui.nouvelle-session'))}</button>
          <button type="button" class="btn btn-sm" id="chantierOrdonnancer" title="${esc(tr('chantier.ui.ordonnancer-titre'))}"><svg class="ico"><use href="#i-grid"/></svg>${esc(tr('chantier.ui.ordonnancer'))}</button>
          <button type="button" class="btn btn-sm" id="chantierNouvelleLocale" title="${esc(`${tr('chantier.ui.nouvelle-locale-titre')} ${chantierTitreNouvelleSession(p.apercu_session)}`)}"><svg class="ico"><use href="#i-folder"/></svg>${esc(tr('chantier.ui.nouvelle-locale'))}</button>` : ''}
        <button type="button" class="btn btn-sm" id="chantierPartager" data-shared="${p.shared ? '1' : '0'}" title="${esc(tr(p.shared ? 'chantier.ui.departager-titre' : 'chantier.ui.partager-titre'))}"><svg class="ico"><use href="#i-users"/></svg>${esc(tr(p.shared ? 'chantier.ui.departager' : 'chantier.ui.partager'))}</button>
        <button type="button" class="btn btn-sm" id="chantierModifier"><svg class="ico"><use href="#i-edit"/></svg>${esc(tr('chantier.ui.modifier'))}</button>
        ${p.status === 'actif'
    ? `<button type="button" class="btn btn-sm" data-chstatut="termine">${esc(tr('chantier.ui.terminer'))}</button>`
    : `<button type="button" class="btn btn-sm" data-chstatut="actif">${esc(tr('chantier.ui.rouvrir'))}</button>`}
        ${p.status !== 'archive' ? `<button type="button" class="btn btn-sm btn-ghost" data-chstatut="archive"><svg class="ico"><use href="#i-archive"/></svg>${esc(tr('chantier.ui.archiver'))}</button>`
    : `<button type="button" class="btn btn-sm btn-danger" id="chantierSupprimer"><svg class="ico"><use href="#i-trash"/></svg>${esc(tr('chantier.ui.supprimer'))}</button>`}
      </div>
    </div>
    ${av.fin_proposee ? `<div class="chantier-bloc chantier-fin"><h3>${esc(tr('chantier.ui.fin-titre'))}</h3><p>${esc(tr('chantier.ui.fin-texte'))}</p>
      <button type="button" class="btn btn-primary btn-sm" data-chstatut="termine">${esc(tr('chantier.ui.terminer'))}</button></div>` : ''}
    ${chantierOngletsHtml(n, p.blocages.length)}
    ${chantierPiocheBarreHtml()}
    <section class="chantier-panneau" data-chpanneau="apercu" role="tabpanel">
    <div class="chantier-bloc"><h3>${esc(tr('chantier.ui.avancement'))}</h3>
      ${chantierBarreHtml(av)}
      <div class="chantier-chiffres">
        ${av.tickets.total ? `<span><b>${av.tickets.done}/${av.tickets.total}</b> ${esc(tr('chantier.ui.tickets-termines'))}</span>` : ''}
        <span><b>${av.mrs.merged}</b> ${esc(tr('chantier.ui.mrs-mergees'))}</span>
        <span><b>${av.mrs.ouvertes}</b> ${esc(tr('chantier.ui.mrs-ouvertes'))}</span>
        <span><b>${av.sessions_en_cours}</b> ${esc(tr('chantier.ui.sessions-en-cours'))}</span>
        <span class="muted">${esc(tr('chantier.ui.derniere-activite', { at: fmtDate(p.derniere_activite) }))}</span>
      </div>
      ${c.epics.length || c.tickets.length ? `<div class="muted">${esc(fetched)}</div>` : ''}
    </div>
    ${chantierBlocagesHtml(p)}
    </section>
    <section class="chantier-panneau" data-chpanneau="mrs" role="tabpanel">
    ${chantierSectionHtml(tr('chantier.ui.mrs'), ct.mrs.map((m) => chantierLigne({ href: chantierLienMr(m), titre: `${m.project} !${m.iid} — ${m.title || ''}`, raison: m.raison, kind: 'mr', id: m.id, extra: chantierMrExtra(m), pioche: `mr|${m.id}`, etat: chantierEtatMr(m) })), {
    cle: 'mrs', vide: tr('chantier.ui.aucune-mr'), sousTitre: chantierPeriodeMerges(ct.mrs),
    etats: ['ouverte', 'mergee', 'fermee'].map((v) => ({ v, label: tr(`chantier.ui.etat-${v}`), n: ct.mrs.filter((m) => chantierEtatMr(m) === v).length })),
  })}
    </section>
    <section class="chantier-panneau" data-chpanneau="sessions" role="tabpanel">
    ${chantierSectionHtml(tr('chantier.ui.sessions'), [
    ...ct.sessions.map((s) => chantierLigne({ href: `#/sessions/${s.kind === 'explore' ? 'explore' : 'code'}/${s.id}`, titre: s.label || s.prompt, raison: s.raison, kind: 'task', id: s.id })),
    ...ct.local_sessions.map((s) => chantierLigne({ href: `#/sessions/local/${s.id}`, titre: s.label || s.prompt, raison: s.raison, kind: 'local_task', id: s.id })),
  ], { cle: 'sessions', vide: ct.verifications.length ? '' : tr('chantier.ui.aucune-session') })}
    ${chantierSectionHtml(tr('chantier.ui.verifications'), ct.verifications.map((v) => chantierLigne({ titre: `${v.verifier_name || '#' + v.id} · ${v.verdict || v.status}`, raison: v.raison })), { cle: 'verifications' })}
    </section>
    <section class="chantier-panneau" data-chpanneau="tickets" role="tabpanel">
    ${chantierTicketsHtml(p) || `<div class="chantier-bloc"><h3>${esc(tr('chantier.ui.tickets'))}</h3><div class="chantier-vide">${esc(tr('chantier.ui.aucun-ticket'))}</div></div>`}
    </section>
    <section class="chantier-panneau" data-chpanneau="decisions" role="tabpanel">
    ${chantierDecisionsHtml(p)}
    </section>
    <section class="chantier-panneau" data-chpanneau="pages" role="tabpanel">
    ${chantierPagesHtml(p)}
    </section>
    <section class="chantier-panneau" data-chpanneau="echanges" role="tabpanel">
    ${chantierSectionHtml(tr('chantier.ui.echanges'), ct.questions.map((q) => chantierLigne({
    href: `#/sessions/ask/${q.id}`, titre: q.label || q.prompt, raison: q.raison, kind: 'question', id: q.id,
    extra: q.status ? `<span class="chantier-raison">${esc((TASK_STATUS[q.status] || { label: q.status }).label)}</span>` : '',
  })), { cle: 'echanges' })}
    </section>
    <section class="chantier-panneau" data-chpanneau="autres" role="tabpanel">
    ${chantierSectionHtml(tr('chantier.ui.autres'), [
    ...ct.lots.map((l) => chantierLigne({ titre: l.name, raison: l.raison })),
    ...ct.specs.map((s) => chantierLigne({ titre: tr('chantier.ui.spec', { key: s.ticket_key }), raison: s.raison })),
    ...ct.plans.map((pl) => chantierLigne({ plan: pl.id, titre: tr('chantier.ui.plan', { label: pl.label || pl.epic_key || '' }), raison: pl.raison, kind: 'plan', id: pl.id, extra: pl.status ? `<span class="chantier-raison">${esc(tr(`jira.plan.status.${pl.status}`))}</span>` : '' })),
    ...ct.notes.map((x) => chantierLigne({ href: `#/notes/${x.id}`, titre: x.title, raison: x.raison, kind: 'note', id: x.id })),
    ...ct.todos.map((x) => chantierLigne({ titre: x.title, raison: x.raison, kind: 'todo', id: x.id })),
  ], { cle: 'autres' })}
    ${exclus.length ? `<div class="chantier-bloc"><h3>${esc(tr('chantier.ui.exclus'))}</h3>${exclus.map((l) => `<div class="chantier-ligne"><span class="titre">${esc(l.kind)} · ${esc(l.ref)}</span></div>`).join('')}</div>` : ''}
    </section>`;
  box.dataset.uid = p.uid;
  chantierMontrerOnglet(box);
  for (const cle of Object.keys(chantierFiltres)) chantierAppliquerFiltre(box, cle);
  if (saisie) chantierRemettreSaisie(box, saisie);
}
/* LA DURÉE DU CHANTIER, lue sur ses merges : du premier au dernier. Une journée de calendrier près. */
function chantierPeriodeMerges(mrs) {
  const dates = mrs.map((m) => m.merged_at).filter(Boolean).sort();
  if (!dates.length) return '';
  const [debut, fin] = [dates[0], dates[dates.length - 1]];
  if (fmtDate(debut) === fmtDate(fin)) return tr('chantier.ui.periode-un-jour', { date: fmtDate(debut), n: dates.length, count: dates.length });
  const jour = (iso) => { const d = new Date(iso); return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()); };
  const jours = Math.round((jour(fin) - jour(debut)) / 86400000);
  return tr('chantier.ui.periode-merges', { debut: fmtDate(debut), fin: fmtDate(fin), jours, count: jours });
}
const chantierEtatMr = (m) => (m.merged_at ? 'mergee' : (m.closed_at || m.closed_seen) ? 'fermee' : 'ouverte');

/* Deux chargements peuvent se croiser (l'onglet ouvre le premier chantier, on clique aussitôt sur un autre) :
   seule la réponse du chantier OUVERT s'affiche, quel que soit l'ordre d'arrivée. */
async function chargerPageChantier(uid) {
  let p = null;
  try { p = await api(`/workspaces/${uid}`); } catch (e) { if (uid === CHANTIERS.ouvert) toast(e.message, true); }
  if (uid !== CHANTIERS.ouvert) return;
  chantierPage = p;
  renderChantierPage();
}

/* « CE QUI BLOQUE » SE TIENT À JOUR TOUT SEUL tant que l'aperçu est sous les yeux : relu toutes les 30 s et au retour
   sur la fenêtre, sans appel à Jira, et redessiné seulement si quelque chose a changé — un rendu pour rien fermerait le
   repli des acceptés et ferait sauter l'écran. ↻ relit à la demande. */
const CHANTIER_RELECTURE_MS = 30000;
function chantierApercuVisible() {
  return !!(CHANTIERS.ouvert && chantierPage && chantierOnglet === 'apercu' && document.visibilityState === 'visible'
    && $('#tab-chantiers.active') && $('#chantierPlan') && $('#chantierPlan').hidden);
}
async function chantierRelireSiChange() {
  if (!chantierApercuVisible()) return;
  const uid = CHANTIERS.ouvert;
  let p; let rows;
  try { [p, rows] = await Promise.all([api(`/workspaces/${uid}`), api('/workspaces')]); } catch { return; }
  if (uid !== CHANTIERS.ouvert) return;
  if (JSON.stringify(rows) !== JSON.stringify(CHANTIERS.rows)) { CHANTIERS.rows = rows; renderChantiers(); }
  if (JSON.stringify(p) !== JSON.stringify(chantierPage)) { chantierPage = p; renderChantierPage(); }
}
setInterval(chantierRelireSiChange, CHANTIER_RELECTURE_MS);
window.addEventListener('focus', chantierRelireSiChange);
document.addEventListener('visibilitychange', chantierRelireSiChange);

async function chantierStatut(statut) {
  await api(`/workspaces/${chantierPage.uid}`, { method: 'PUT', body: { status: statut } });
  await loadChantiers();
}

$('#chantierPage') && $('#chantierPage').addEventListener('click', async (e) => {
  const p = chantierPage; if (!p) return;
  const og = e.target.closest('[data-chonglet]');
  if (og) {
    chantierOnglet = og.dataset.chonglet;
    try { localStorage.setItem('aidevtools_chantier_onglet', chantierOnglet); } catch { /* ignore */ }
    chantierMontrerOnglet($('#chantierPage'));
    return;
  }
  const et = e.target.closest('[data-chetat]');
  if (et) {
    const [cle, v] = et.dataset.chetat.split('|');
    chantierFiltres[cle] = { ...(chantierFiltres[cle] || { q: '' }), etat: v };
    for (const b of et.parentElement.querySelectorAll('[data-chetat]')) {
      const on = b === et;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    chantierAppliquerFiltre($('#chantierPage'), cle);
    return;
  }
  const ag = e.target.closest('[data-chagent]');
  if (ag) {
    e.preventDefault();
    try { ouvrirConnaissance(await api(`/agents/${ag.dataset.chagent}`)); } catch (err) { toast(err.message, true); }
    return;
  }
  const acc = e.target.closest('[data-chaccept]');
  if (acc) {
    const [type, kind, id] = acc.dataset.chaccept.split('|');
    try { await busy(acc, () => api(`/workspaces/${p.uid}/blocages/accept`, { method: 'POST', body: { type, kind, id } })); } catch (err) { toast(err.message, true); }
    await chargerPageChantier(p.uid);
    return;
  }
  const rs = e.target.closest('[data-chrestore]');
  if (rs) {
    try { await api(`/workspaces/${p.uid}/blocages/restore`, { method: 'POST', body: { cle: rs.dataset.chrestore } }); } catch (err) { toast(err.message, true); }
    await chargerPageChantier(p.uid);
    return;
  }
  const pl = e.target.closest('[data-chplan]');
  if (pl) { e.preventDefault(); await ouvrirPlanDepuisChantier(Number(pl.dataset.chplan)); return; }
  const st = e.target.closest('[data-chstatut]');
  if (st) { await busy(st, () => chantierStatut(st.dataset.chstatut)); return; }
  if (e.target.closest('#chantierModifier')) { ouvrirFormChantier(p); return; }
  const pt = e.target.closest('#chantierPartager');
  if (pt) {
    const partager = pt.dataset.shared !== '1';
    if (!partager && !(await confirmDialog({ title: tr('chantier.ui.departager-confirmer', { name: p.name }), text: tr('chantier.ui.departager-titre'), confirmLabel: tr('chantier.ui.departager') }))) return;
    await busy(pt, async () => {
      try {
        await api(`/workspaces/${p.uid}/share`, { method: 'POST', body: { shared: partager } });
        toast(tr(partager ? 'chantier.ui.partage-fait' : 'chantier.ui.departage-fait'));
      } catch (err) { toast(err.message, true); }
      await loadChantiers();
    });
    return;
  }
  if (e.target.closest('#chantierNouvelleSession')) { nouvelleSessionDansChantier(p.uid, p.name); return; }
  if (e.target.closest('#chantierOrdonnancer')) { nouveauPlanDepuisChantier(p); return; }
  if (e.target.closest('#chantierNouvelleLocale')) { nouvelleSessionDansChantier(p.uid, p.name, 'local'); return; }
  if (e.target.closest('#chantierPiocheVider')) { chantierPiocheDe(null); chantierPiocheDe(p.uid); renderChantierPage(); return; }
  if (e.target.closest('#chantierDemander')) {
    const s = chantierPiocheDe(p.uid);
    const selection = { workspace_uid: p.uid, mrs: [...s.mr].map(Number), tickets: [...s.ticket], pages: [...s.page] };
    nouvelleSessionDansChantier(p.uid, p.name, 'ask', chantierPiocheTaille() ? selection : null);
    return;
  }
  const ts = e.target.closest('[data-chticket-sortir], [data-chticket-remettre]');
  if (ts) {
    const sortir = ts.hasAttribute('data-chticket-sortir');
    const key = sortir ? ts.dataset.chticketSortir : ts.dataset.chticketRemettre;
    try { await busy(ts, () => api(`/workspaces/${p.uid}/tickets/${sortir ? 'exclude' : 'restore'}`, { method: 'POST', body: { key } })); } catch (err) { toast(explainError(err.message), true); return; }
    if (sortir) chantierPioche.ticket.delete(key);
    toast(tr(sortir ? 'chantier.tickets.sorti-fait' : 'chantier.tickets.remis-fait', { key }));
    await loadChantiers();   // la liste aussi : l'avancement et les blocages changent
    return;
  }
  const rp = e.target.closest('[data-chpage-retirer]');
  if (rp) {
    try { await api(`/workspaces/${p.uid}/pages`, { method: 'DELETE', body: { url: rp.dataset.chpageRetirer } }); } catch (err) { toast(err.message, true); return; }
    chantierPioche.page.delete(rp.dataset.chpageRetirer);
    await chargerPageChantier(p.uid);
    return;
  }
  const rl = e.target.closest('[data-chrelire]');
  if (rl) { await busy(rl, () => loadChantiers()); return; }
  if (e.target.closest('#chantierRafraichir')) {
    await busy(e.target.closest('#chantierRafraichir'), async () => {
      try { const r = await api(`/workspaces/${p.uid}/refresh-tickets`, { method: 'POST' }); toast(tr('chantier.ui.tickets-relus', { n: r.tickets, count: r.tickets })); } catch (err) { toast(err.message, true); }
      await loadChantiers();
    });
    return;
  }
  if (e.target.closest('#chantierSupprimer')) {
    if (!(await confirmDialog({ title: tr('chantier.ui.supprimer-titre', { name: p.name }), text: tr('chantier.ui.supprimer-texte'), confirmLabel: tr('chantier.ui.supprimer') }))) return;
    await api(`/workspaces/${p.uid}`, { method: 'DELETE' });
    CHANTIERS.ouvert = null;
    await loadChantiers();
    return;
  }
  const ex = e.target.closest('[data-chexclure]');
  if (ex) {
    const [kind, id] = ex.dataset.chexclure.split(':');
    await api(`/workspaces/${p.uid}/links`, { method: 'POST', body: { kind, id: Number(id), mode: 'exclude' } });
    await chargerPageChantier(p.uid);
    return;
  }
  const dec = e.target.closest('[data-chdec]');
  if (!dec) return;
  const uid = dec.dataset.uid;
  if (dec.dataset.chdec === 'replace') {
    const f = $('#chantierDecisionForm');
    const d = (p.decisions || []).find((x) => x.uid === uid);
    f.elements.replace.value = uid;
    for (const c of f.querySelectorAll('[name="scope_repos"]')) c.checked = !!(d && (d.scope_repos || []).includes(c.value));
    f.elements.title.value = d ? d.title : '';
    f.elements.body.value = d ? d.body : '';
    f.querySelector('[type=submit]').textContent = tr('chantier.ui.remplacer');
    f.elements.title.focus();
    return;
  }
  const corps = dec.dataset.chdec === 'pin' ? { pinned: dec.dataset.pinned === '1' } : {};
  try { await api(`/workspace-decisions/${uid}/${dec.dataset.chdec}`, { method: 'POST', body: corps }); } catch (err) { toast(err.message, true); return; }
  await chargerPageChantier(p.uid);
});

$('#chantierPage') && $('#chantierPage').addEventListener('change', (e) => {
  const c = e.target.closest && e.target.closest('[data-chpioche]');
  if (!c || !chantierPage) return;
  const cle = c.dataset.chpioche;
  const i = cle.indexOf('|');
  const s = chantierPiocheDe(chantierPage.uid)[cle.slice(0, i)];
  if (c.checked) s.add(cle.slice(i + 1)); else s.delete(cle.slice(i + 1));
  majPiocheBarre();
});

$('#chantierPage') && $('#chantierPage').addEventListener('submit', async (e) => {
  if (e.target.id === 'chantierPageForm') {
    e.preventDefault();
    const f = e.target;
    try {
      await busy(f.querySelector('[type=submit]'), () => api(`/workspaces/${chantierPage.uid}/pages`, { method: 'POST', body: { url: f.elements.url.value, title: f.elements.title.value } }));
    } catch (err) { toast(explainError(err.message), true); return; }
    f.reset();
    await chargerPageChantier(chantierPage.uid);
    return;
  }
  if (e.target.id !== 'chantierDecisionForm') return;
  e.preventDefault();
  const f = e.target;
  const corps = {
    title: f.elements.title.value, body: f.elements.body.value,
    scope_repos: [...f.querySelectorAll('[name="scope_repos"]:checked')].map((c) => c.value),
  };
  const remplace = f.elements.replace.value;
  try {
    if (remplace) await api(`/workspace-decisions/${remplace}/replace`, { method: 'POST', body: corps });
    else await api(`/workspaces/${chantierPage.uid}/decisions`, { method: 'POST', body: corps });
  } catch (err) { toast(err.message, true); return; }
  f.reset();
  f.elements.replace.value = '';
  await chargerPageChantier(chantierPage.uid);
});

// Le filtre d'une liste du chantier : masque les lignes, ne décoche rien.
$('#chantierPage') && $('#chantierPage').addEventListener('input', (e) => {
  const f = e.target.closest && e.target.closest('[data-chfiltre]');
  if (!f) return;
  const cle = f.dataset.chfiltre;
  chantierFiltres[cle] = { ...(chantierFiltres[cle] || { etat: '' }), q: f.value };
  chantierAppliquerFiltre($('#chantierPage'), cle);
});

// Le filtre des dépôts d'une décision : masque les lignes, ne décoche rien.
document.addEventListener('input', (e) => {
  if (!e.target.matches || !e.target.matches('[data-chdepots-filtre]')) return;
  const q = e.target.value.trim().toLowerCase();
  for (const l of e.target.closest('fieldset').querySelectorAll('[data-chdepot]')) l.hidden = Boolean(q) && !l.dataset.chdepot.includes(q);
});
