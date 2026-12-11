'use strict';
/* LES COMMENTAIRES D'UN TICKET, À COCHER POUR LA SESSION.
   Le contexte d'un ticket, c'est son titre, sa description et le commentaire « #tech » — les
   autres restent dehors, pour ne pas noyer l'agent sous les relances. Mais « reproduit seulement
   en préprod » ou la décision prise après coup vivent justement là : l'utilisateur choisit.
   Ils arrivent avec le ticket (`/jira/fetch`), sans appel Jira de plus. Les cochés s'écrivent
   DANS LA DEMANDE, en un bloc juste après le contexte du ticket : visibles, corrigeables, et
   partis avec la session quelle que soit sa saveur (codage, exploration, hors dépôt) — la
   demande est le seul champ que les trois soumissions ont en commun. Décocher retire le bloc ;
   un bloc retouché à la main n'est plus reconnu, et le suivant s'ajoute à côté. */

let commentairesJira = [];
let commentairesJiraCle = '';
let blocCommentairesPose = '';

function oublierCommentairesJira() {
  commentairesJira = []; commentairesJiraCle = ''; blocCommentairesPose = '';
  const box = $('#taskJiraCom');
  if (box) box.hidden = true;
  const panel = $('#taskJiraComPanel');
  if (panel) panel.hidden = true;
  const list = $('#taskJiraComments');
  if (list) list.innerHTML = '';
}

function proposerCommentairesJira(issue) {
  oublierCommentairesJira();
  const box = $('#taskJiraCom');
  if (!box || !issue) return;
  commentairesJira = Array.isArray(issue.comments) ? issue.comments : [];
  commentairesJiraCle = issue.key || '';
  box.hidden = !commentairesJira.length;
  if (!commentairesJira.length) return;
  $('#taskJiraComN').textContent = String(commentairesJira.length);
  $('#taskJiraComBtn').setAttribute('aria-expanded', 'false');
  $('#taskJiraCommentFilter').value = '';
  /* Le texte ENTIER, rendu comme sur l'écran Jira (mdToHtml échappe d'abord), images en
     vignettes par le proxy. La case est dans l'en-tête seulement : cliquer dans le texte ou sur
     une image ne coche rien. Un long commentaire se replie. */
  $('#taskJiraComments').innerHTML = commentairesJira.map((c, i) => `<div class="task-jira-com-item" data-cherche="${esc(`${c.author} ${c.body}`.toLowerCase())}">
      <label class="inline-check task-jira-com-tete"><input type="checkbox" data-jira-com="${i}"${c.tech ? ' checked disabled' : ''} />
        <b>${esc(c.author || '—')}</b> <span class="muted">${esc(c.created ? fmtDate(c.created) : '')}</span>${c.tech ? ` <span class="badge">${esc(tr('task.jira.com.tech'))}</span>` : ''}</label>
      <div class="task-jira-com-corps md-body">${mdToHtml(c.body)}</div>
      <button type="button" class="btn btn-sm task-jira-com-plier" data-com-plier hidden aria-expanded="true">${esc(tr('task.jira.com.fold'))}</button>
    </div>`).join('') + `<p class="muted" data-no-match hidden>${esc(tr('ui.combo.empty'))}</p>`;
  majResumeCommentairesJira();
}

/* Le bouton « Replier » n'apparaît que sous un commentaire qui dépasse ~6 lignes : mesuré quand
   la liste est visible (cachée, tout mesure zéro), et de nouveau quand une image arrive. */
const COM_JIRA_HAUT = 150;
function mesurerCommentairesJira() {
  $$('#taskJiraComments .task-jira-com-item').forEach((it) => {
    const corps = it.querySelector('.task-jira-com-corps');
    const b = it.querySelector('[data-com-plier]');
    if (!corps || !b || it.classList.contains('plie')) return;
    b.hidden = corps.scrollHeight <= COM_JIRA_HAUT;
  });
}
function plierCommentaireJira(it, plie) {
  it.classList.toggle('plie', plie);
  const b = it.querySelector('[data-com-plier]');
  b.textContent = tr(plie ? 'task.jira.com.unfold' : 'task.jira.com.fold');
  b.setAttribute('aria-expanded', String(!plie));
}

const commentairesJiraCoches = () => $$('#taskJiraComments [data-jira-com]:checked:not(:disabled)')
  .map((c) => commentairesJira[Number(c.dataset.jiraCom)]).filter(Boolean);

function majResumeCommentairesJira() {
  const choisis = commentairesJiraCoches();
  const car = choisis.reduce((n, c) => n + c.body.length, 0);
  $('#taskJiraComSel').textContent = choisis.length
    ? tr('task.jira.com.selected', { n: choisis.length, tokens: Math.max(1, Math.round(car / 4)) })
    : '';
}

/* Dans la demande, une image n'est pas une adresse de proxy — l'agent ne l'ouvrirait pas — mais
   son nom ; la capture elle-même part en pièce jointe (cochée avec son commentaire). */
const IMG_JIRA = /!\[([^\]]*)\]\(\/api\/jira\/attachment\/(\d+)\)/g;
const sansImagesJira = (md) => md.replace(IMG_JIRA, (m, nom) => `_${tr('task.jira.com.image', { name: nom || '?' })}_`);

function blocCommentairesJira(choisis) {
  if (!choisis.length) return '';
  const corps = choisis.map((c) => `**${c.author || '—'}${c.created ? ` — ${fmtDate(c.created)}` : ''}**\n\n${sansImagesJira(c.body)}`).join('\n\n');
  return `\n\n## ${tr('task.jira.com.header', { key: commentairesJiraCle })}\n\n${corps}`;
}

/* Réécrit le bloc dans la demande : à la place du précédent s'il est intact, sinon juste après le
   contexte du ticket (avant son `---`), sinon à la fin. */
function appliquerCommentairesJira() {
  const f = $('#taskForm');
  if (!f || !f.prompt) return;
  const nouveau = blocCommentairesJira(commentairesJiraCoches());
  let v = f.prompt.value;
  if (blocCommentairesPose && v.includes(blocCommentairesPose)) {
    v = v.replace(blocCommentairesPose, () => nouveau);
  } else if (nouveau) {
    const tete = tr('task.jira.context-header', { key: commentairesJiraCle });
    const debut = v.indexOf(tete);
    const sep = debut >= 0 ? v.indexOf('\n\n---', debut) : -1;
    v = sep >= 0 ? `${v.slice(0, sep)}${nouveau}${v.slice(sep)}` : `${v.replace(/\s+$/, '')}${nouveau}`;
  }
  f.prompt.value = v;
  blocCommentairesPose = nouveau;
  majResumeCommentairesJira();
  // Les jetons `&&dépôt` d'un commentaire coché posent leurs lignes, comme ceux du ticket.
  if (typeof synchroniserJetonsDepots === 'function') synchroniserJetonsDepots();
}

/* Cocher un commentaire coche aussi, dans « Captures du ticket », les images qu'il montre : sans
   elles, « voici la capture » ne voudrait rien dire pour l'agent. Décocher ne retire rien — une
   capture se décoche à la main, à son endroit. */
function cocherCapturesDe(c) {
  const ids = new Set([...String(c.body).matchAll(IMG_JIRA)].map((m) => m[2]));
  if (!ids.size || typeof piecesJiraProposees === 'undefined') return;
  $$('#taskJiraPieces [data-jira-piece]').forEach((cb) => {
    const p = piecesJiraProposees[Number(cb.dataset.jiraPiece)];
    if (p && ids.has(String(p.id))) cb.checked = true;
  });
}

onEl($('#taskJiraComBtn'), 'click', () => {
  const panel = $('#taskJiraComPanel');
  panel.hidden = !panel.hidden;
  $('#taskJiraComBtn').setAttribute('aria-expanded', String(!panel.hidden));
  if (!panel.hidden) { mesurerCommentairesJira(); $('#taskJiraCommentFilter').focus(); }
});
onEl($('#taskJiraComments'), 'click', (e) => {
  const b = e.target.closest('[data-com-plier]');
  if (b) { const it = b.closest('.task-jira-com-item'); plierCommentaireJira(it, !it.classList.contains('plie')); return; }
  // Une vignette s'ouvre en grand dans un onglet : c'est le proxy qui la sert.
  const img = e.target.closest('img[data-jimg]');
  if (img) window.open(img.getAttribute('src'), '_blank', 'noopener');
});
// Une image chargée allonge son commentaire : le bouton « Replier » peut devenir utile.
$('#taskJiraComments') && $('#taskJiraComments').addEventListener('load', (e) => { if (e.target.tagName === 'IMG') mesurerCommentairesJira(); }, true);
onEl($('#taskJiraCommentFilter'), 'input', () => filtrerLignes($('#taskJiraCommentFilter'), $('#taskJiraComments')));
onEl($('#taskJiraCommentFilter'), 'keydown', (e) => { if (e.key === 'Escape' && e.target.value) { e.stopPropagation(); e.target.value = ''; filtrerLignes(e.target, $('#taskJiraComments')); } });
onEl($('#taskJiraComments'), 'change', (e) => {
  if (!e.target.matches('[data-jira-com]')) return;
  if (e.target.checked) cocherCapturesDe(commentairesJira[Number(e.target.dataset.jiraCom)] || {});
  appliquerCommentairesJira();
});
