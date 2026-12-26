'use strict';
/* LE CHANTIER, VUE D'ÉQUIPE (aperçu) : la prochaine étape, qui tient quoi, et le porteur de chaque blocage.
   Tout est calculé par le serveur (`notes/chantiers-equipe.js`) ; ici, la mise en phrases. */

const chantierLienObjet = (b) => (b.kind === 'mr' ? `#/reviews/${b.id}` : b.kind === 'task' ? `#/sessions/code/${b.id}`
  : b.kind === 'local_task' ? `#/sessions/local/${b.id}` : '');

/* Qui porte ce blocage : un nom, « toi », ou — dit en toutes lettres — personne. Une session demandée à un
   collègue le nomme lui : c'est de lui qu'on attend le déblocage. */
function chantierPorteurHtml(b, moi) {
  if (!b.porteur) return `<span class="chantier-porteur chantier-porteur-vide">${esc(tr('chantier.equipe.personne'))}</span>`;
  const nom = moi && b.porteur === moi ? tr('chantier.equipe.toi') : b.porteur;
  const txt = b.demande_par ? tr('chantier.equipe.demande-a', { who: nom }) : nom;
  return `<span class="chantier-porteur" title="${esc(tr('chantier.equipe.porteur-titre'))}">${svgIco('users')}${esc(txt)}</span>`;
}
const chantierMoi = (p) => ((p.qui || []).find((g) => g.moi) || {}).nom || null;

/* LA PROCHAINE ÉTAPE : une seule, celle que le serveur a retenue par un ordre fixe. La fin proposée a déjà son
   bloc (« Marquer terminé ») : on ne la redit pas. */
function chantierProchaineHtml(p) {
  const e = p.prochaine;
  if (!e || e.type === 'terminer') return '';
  const moi = chantierMoi(p);
  const qui = e.qui ? (moi && e.qui === moi ? tr('chantier.equipe.toi') : e.qui) : '';
  const phrase = tr(`chantier.prochaine.${e.type}`, { note: e.note || 0, n: e.n || 0, count: e.n || 0 });
  const href = chantierLienObjet(e);
  let geste = '';
  if (e.type === 'lire-tickets') geste = `<button type="button" class="btn btn-sm btn-primary" data-chprochaine="lire-tickets">${svgIco('refresh')}${esc(tr('chantier.ui.rafraichir'))}</button>`;
  else if (e.type === 'ouvrir-session' && p.status === 'actif') geste = `<button type="button" class="btn btn-sm btn-primary" data-chprochaine="ouvrir-session">${svgIco('bot')}${esc(tr('chantier.ui.nouvelle-session'))}</button>`;
  else if (href) geste = `<a class="btn btn-sm btn-primary" href="${esc(safeUrl(href))}">${esc(tr('chantier.prochaine.ouvrir'))}</a>`;
  return `<div class="chantier-bloc chantier-prochaine" id="chantierProchaine" data-type="${esc(e.type)}">
    <h3>${esc(tr('chantier.prochaine.titre'))}</h3>
    <div class="chantier-prochaine-corps">
      <div class="chantier-prochaine-texte"><strong>${esc(phrase)}</strong>${e.titre ? `<span class="chantier-prochaine-objet">${esc(e.titre)}</span>` : ''}
        ${e.type === 'attendre' || e.type === 'lire-tickets' ? '' : `<span class="muted">${esc(qui ? tr(e.demande_par ? 'chantier.prochaine.attendu-de' : 'chantier.prochaine.par', { who: qui }) : tr('chantier.prochaine.sans-porteur'))}</span>`}
      </div>${geste}
    </div></div>`;
}

/* QUI TIENT QUOI : une ligne par personne, les blocages d'abord. « Personne » existe : c'est ce que rien ni
   personne ne porte, et c'est la ligne qu'on vient chercher. */
function chantierQuiHtml(p) {
  const gens = p.qui || [];
  if (!gens.length) return '';
  const bout = (n, cle) => (n ? `<span>${esc(tr(cle, { n, count: n }))}</span>` : '');
  return `<div class="chantier-bloc" id="chantierQui"><h3>${esc(tr('chantier.equipe.titre'))}</h3>${gens.map((g) => `<div class="chantier-ligne chantier-qui${g.nom ? '' : ' chantier-qui-vide'}" data-qui="${esc(g.nom || '')}">
      <span class="chantier-qui-nom">${svgIco(g.nom ? 'users' : 'alert')}${esc(g.nom ? (g.moi ? tr('chantier.equipe.toi-nom', { who: g.nom }) : g.nom) : tr('chantier.equipe.personne'))}</span>
      <span class="chantier-qui-quoi">${bout(g.sessions, 'chantier.equipe.sessions')}${g.attente ? `<span class="chantier-blocage-type">${esc(tr('chantier.equipe.attente', { n: g.attente, count: g.attente }))}</span>` : ''}${bout(g.mrs, 'chantier.equipe.mrs')}${bout(g.tickets, 'chantier.equipe.tickets')}</span>
      ${g.blocages ? `<span class="chantier-bloque">${esc(tr('chantier.ui.blocages-n', { n: g.blocages, count: g.blocages }))}</span>` : ''}
    </div>`).join('')}</div>`;
}

/* L'AVANCEMENT INCONNU N'EST PAS « 0 % ». Un chantier défini par des epics ou des tickets dont la photo Jira n'a
   jamais été prise ne sait rien de son avancement : on le dit, avec le bouton, au lieu d'une barre vide. */
const chantierTicketsALire = (w) => {
  const c = w.criteria || {};
  const tk = (w.avancement || {}).tickets || {};
  return ((c.epics || []).length + (c.tickets || []).length > 0) && !tk.fetched_at;
};
function chantierTicketsALireHtml() {
  return `<p class="chantier-a-lire" id="chantierALire">${svgIco('alert')}<span>${esc(tr('chantier.equipe.a-lire'))}</span>
    <button type="button" class="btn btn-sm" data-chprochaine="lire-tickets">${svgIco('refresh')}${esc(tr('chantier.ui.rafraichir'))}</button></p>`;
}

/* L'EN-TÊTE D'UN CHANTIER, en trois étages qui ne se mélangent pas :
     1. qui il est (nom, état, partage) et, à droite, ce qui le GÈRE — partager, modifier, terminer, archiver ;
     2. ce qui le DÉFINIT — but, puis les critères rangés par nature (epics, tickets, branches, dépôts, groupes),
        chacun sous son libellé, les longues listes repliées ; « Rafraîchir les tickets » vit là, à côté d'eux ;
     3. ce qu'on y LANCE — nouvelle session, dépôt local, ordonnancer — sur sa propre ligne, le geste principal en tête.
   Les boutons gardaient tous le même poids sur une seule rangée qui se repliait au hasard. */
const CHANTIER_CRITERES_VUS = 6;
function chantierCriteresHtml(p) {
  const c = p.criteria;
  const groupes = [['epics', c.epics], ['tickets', c.tickets], ['branches', c.branches.map((b) => `${b}*`)], ['repos', c.repos], ['groups', c.groups]]
    .filter(([, vals]) => vals.length);
  const puce = (x) => `<span class="chantier-puce">${esc(x)}</span>`;
  const rafraichir = c.epics.length || c.tickets.length
    ? `<button type="button" class="btn btn-sm btn-ghost chantier-criteres-geste" id="chantierRafraichir" title="${esc(tr('chantier.ui.rafraichir-titre', { n: p.appels_rafraichir, count: p.appels_rafraichir }))}">${svgIco('refresh')}${esc(tr('chantier.ui.rafraichir'))}</button>` : '';
  if (!groupes.length) return '';
  return `<dl class="chantier-criteres">${groupes.map(([cle, vals]) => {
    const vus = vals.slice(0, CHANTIER_CRITERES_VUS).map(puce).join('');
    const reste = vals.slice(CHANTIER_CRITERES_VUS);
    return `<div class="chantier-critere" data-critere="${cle}"><dt>${esc(tr(`chantier.crit.${cle}`, { n: vals.length, count: vals.length }))}</dt>
      <dd>${vus}${reste.length ? `<details class="chantier-critere-plus"><summary>${esc(tr('chantier.crit.plus', { n: reste.length }))}</summary>${reste.map(puce).join('')}</details>` : ''}</dd></div>`;
  }).join('')}</dl>${rafraichir}`;
}
function chantierEnteteHtml(p) {
  const actif = p.status === 'actif';
  const lancer = actif ? `<div class="chantier-lancer">
      <button type="button" class="btn btn-sm btn-primary" id="chantierNouvelleSession" title="${esc(chantierTitreNouvelleSession(p.apercu_session))}">${svgIco('bot')}${esc(tr('chantier.ui.nouvelle-session'))}</button>
      <button type="button" class="btn btn-sm" id="chantierNouvelleLocale" title="${esc(`${tr('chantier.ui.nouvelle-locale-titre')} ${chantierTitreNouvelleSession(p.apercu_session)}`)}">${svgIco('folder')}${esc(tr('chantier.ui.nouvelle-locale'))}</button>
      <button type="button" class="btn btn-sm" id="chantierOrdonnancer" title="${esc(tr('chantier.ui.ordonnancer-titre'))}">${svgIco('grid')}${esc(tr('chantier.ui.ordonnancer'))}</button>
    </div>` : '';
  return `<div class="chantier-bloc chantier-tete">
    <div class="chantier-entete">
      <h2>${esc(p.name)} <span class="chantier-statut chantier-statut-${esc(p.status)}">${esc(tr(`chantier.statut.${p.status}`))}</span>${p.shared ? ` <span class="chantier-partage" title="${esc(tr('chantier.ui.partage-titre'))}">${svgIco('users')}${esc(tr('chantier.ui.partage'))}</span>` : ''}</h2>
      <div class="chantier-gerer">
        <button type="button" class="btn btn-sm btn-ghost" id="chantierPartager" data-shared="${p.shared ? '1' : '0'}" title="${esc(tr(p.shared ? 'chantier.ui.departager-titre' : 'chantier.ui.partager-titre'))}">${svgIco('users')}${esc(tr(p.shared ? 'chantier.ui.departager' : 'chantier.ui.partager'))}</button>
        <button type="button" class="btn btn-sm btn-ghost" id="chantierModifier">${svgIco('edit')}${esc(tr('chantier.ui.modifier'))}</button>
        ${actif ? `<button type="button" class="btn btn-sm btn-ghost" data-chstatut="termine">${svgIco('check')}${esc(tr('chantier.ui.terminer'))}</button>`
    : `<button type="button" class="btn btn-sm btn-ghost" data-chstatut="actif">${esc(tr('chantier.ui.rouvrir'))}</button>`}
        ${p.status !== 'archive' ? `<button type="button" class="btn btn-sm btn-icon btn-ghost" data-chstatut="archive" title="${esc(tr('chantier.ui.archiver'))}" aria-label="${esc(tr('chantier.ui.archiver'))}">${svgIco('archive')}</button>`
    : `<button type="button" class="btn btn-sm btn-danger" id="chantierSupprimer">${svgIco('trash')}${esc(tr('chantier.ui.supprimer'))}</button>`}
      </div>
    </div>
    ${p.goal ? `<p class="chantier-but">${esc(p.goal)}</p>` : ''}
    <div class="chantier-definition">${chantierCriteresHtml(p)}</div>
    ${chantierAgentHtml(p)}
    ${lancer}
  </div>`;
}

document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-chprochaine]');
  if (!b) return;
  const cible = b.dataset.chprochaine === 'lire-tickets' ? $('#chantierRafraichir') : $('#chantierNouvelleSession');
  if (cible) cible.click();
});
