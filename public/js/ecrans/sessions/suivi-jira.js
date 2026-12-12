'use strict';
/* LES COMMENTAIRES DU TICKET, DANS UN SUIVI.
   Une session née d'un ticket y revient souvent : « la recette dit que… » vit dans un commentaire
   écrit APRÈS le lancement. Le formulaire de suivi propose donc les commentaires du ticket de la
   session, à cocher : le coché s'écrit EN TEXTE dans le champ du suivi — on l'enrichit, on le
   corrige, c'est lui qui part —, et ses captures rejoignent les pièces du suivi.
   Le ticket : celui de la création (`task.jira_key`), sinon celui que la branche ou la MR désigne.
   UN appel Jira par ticket et par page, au premier clic, jamais au rendu : la carte se redessine
   toutes les secondes et demie pendant un job. L'état vit hors du DOM, par formulaire, pour la
   même raison — `restoreTaskForms` le rend au formulaire redessiné. */

const suiviJiraTickets = new Map();   // clé du ticket → Promise des commentaires
const suiviJiraEtat = new Map();      // formulaire (cleFormSuivi) → { cle, ouvert, coches, bloc, images }

const cleTicketSession = (t) => t.jira_key || ((t.targets || []).find((tg) => tg.ticket_key) || {}).ticket_key || '';

/* Ticket inconnu (session d'avant, branche sans clé) : un petit champ pour le dire. La clé lue avec succès est
   retenue sur la session (`PUT /tasks/:id/jira-key`) — au rendu suivant, le bouton nomme le ticket. */
const CLE_JIRA = /^[A-Z][A-Z0-9]{0,20}-[1-9][0-9]{0,9}$/;   // la règle du serveur (`jira.cleValide`)
function suiviJiraHtml(t) {
  const cle = cleTicketSession(t);
  if (!cle) {
    return `<div class="followup-jira" data-ticket="" data-task="${t.id}">
    <input type="text" class="followup-jira-cle" data-garde="ticket" placeholder="${esc(tr('task.followup.jira.key-ph'))}" aria-label="${esc(tr('task.followup.jira.key-ph'))}" autocomplete="off" spellcheck="false" />
    <button type="button" class="btn btn-sm" data-followjira aria-expanded="false"><svg class="ico ico-sm"><use href="#i-tag"/></svg>${esc(tr('task.followup.jira.btn-free'))}</button>
    <span class="muted followup-jira-sel"></span>
    <div class="followup-jira-panel" hidden></div>
  </div>`;
  }
  return `<div class="followup-jira" data-ticket="${esc(cle)}">
    <button type="button" class="btn btn-sm" data-followjira aria-expanded="false"><svg class="ico ico-sm"><use href="#i-tag"/></svg>${esc(tr('task.followup.jira.btn', { key: cle }))}</button>
    <span class="muted followup-jira-sel"></span>
    <div class="followup-jira-panel" hidden></div>
  </div>`;
}

function etatSuiviJira(form) {
  const cle = cleFormSuivi(form);
  const box = form.querySelector('.followup-jira');
  let e = suiviJiraEtat.get(cle);
  // Un formulaire redessiné a perdu la clé saisie de son `data-ticket` : l'état la garde.
  if (!box.dataset.ticket && e && e.cle) box.dataset.ticket = e.cle;
  const ticket = box.dataset.ticket;
  if (!e || e.cle !== ticket) {
    e = { cle: ticket, ouvert: false, coches: new Set(), bloc: '', images: new Set() };
    suiviJiraEtat.set(cle, e);
  }
  return e;
}

function commentairesDuTicket(cle) {
  if (!suiviJiraTickets.has(cle)) {
    const p = api('/jira/fetch', { method: 'POST', body: { key: cle } }).then((d) => (d && d.comments) || []);
    p.catch(() => suiviJiraTickets.delete(cle));   // un échec se retente au clic suivant
    suiviJiraTickets.set(cle, p);
  }
  return suiviJiraTickets.get(cle);
}

function rendreSuiviJira(form, comments) {
  const e = etatSuiviJira(form);
  const panel = form.querySelector('.followup-jira-panel');
  const btn = form.querySelector('[data-followjira]');
  panel.hidden = !e.ouvert;
  btn.setAttribute('aria-expanded', String(e.ouvert));
  form.querySelector('.followup-jira-sel').textContent = e.coches.size ? tr('task.followup.jira.selected', { n: e.coches.size }) : '';
  if (!e.ouvert || !comments) return;
  if (!comments.length) { panel.innerHTML = `<p class="muted">${esc(tr('task.followup.jira.none'))}</p>`; return; }
  const filtre = panel.querySelector('.followup-jira-filtre');
  const valeur = filtre ? filtre.value : '';
  panel.innerHTML = `<input type="search" class="followup-jira-filtre" autocomplete="off" placeholder="${esc(tr('task.jira.com.filter'))}" value="${esc(valeur)}" />
    <div class="task-jira-com-list followup-jira-list">${comments.map((c) => `<div class="task-jira-com-item" data-cherche="${esc(`${c.author} ${c.body}`.toLowerCase())}">
      <label class="inline-check task-jira-com-tete"><input type="checkbox" data-fjcom="${esc(c.id)}"${e.coches.has(c.id) ? ' checked' : ''} />
        <b>${esc(c.author || '—')}</b> <span class="muted">${esc(c.created ? fmtDate(c.created) : '')}</span>${c.tech ? ` <span class="badge">${esc(tr('task.jira.com.tech'))}</span>` : ''}</label>
      <div class="task-jira-com-corps md-body">${mdToHtml(c.body)}</div>
    </div>`).join('')}<p class="muted" data-no-match hidden>${esc(tr('ui.combo.empty'))}</p></div>`;
  if (valeur) filtrerLignes(panel.querySelector('.followup-jira-filtre'), panel.querySelector('.followup-jira-list'));
}

/* Le bloc, dans le champ du suivi : à la place du précédent s'il est intact, sinon à la fin — un bloc
   retouché à la main est à l'utilisateur, le suivant s'ajoute à côté. */
function appliquerSuiviJira(form, comments) {
  const e = etatSuiviJira(form);
  const choisis = comments.filter((c) => e.coches.has(c.id));
  const nouveau = choisis.length
    ? `## ${tr('task.jira.com.header', { key: e.cle })}\n\n${choisis.map((c) => `**${c.author || '—'}${c.created ? ` — ${fmtDate(c.created)}` : ''}**\n\n${sansImagesJira(c.body)}`).join('\n\n')}`
    : '';
  const champ = form.querySelector('.followup-text');
  let v = champ.value;
  if (e.bloc && v.includes(e.bloc)) v = v.replace(e.bloc, () => nouveau).replace(/\n{3,}$/, '\n');
  else if (nouveau) v = `${v.replace(/\s+$/, '')}${v.trim() ? '\n\n' : ''}${nouveau}`;
  champ.value = v;
  e.bloc = nouveau;
}

/* Les captures d'un commentaire coché partent avec le suivi : sans elles, « voir la capture » ne dirait rien à
   l'agent. Décocher ne retire rien — une pièce se retire à la main, sur sa vignette. */
async function joindreCapturesJira(form, c) {
  const e = etatSuiviJira(form);
  const ids = [...String(c.body).matchAll(IMG_JIRA)].map((m) => ({ nom: m[1], id: m[2] })).filter((x) => !e.images.has(x.id));
  for (const { nom, id } of ids) {
    try {
      const rep = await fetch(`/api/jira/attachment/${encodeURIComponent(id)}`);
      if (!rep.ok) continue;
      const data = await readFileDataURL(await rep.blob());
      e.images.add(id);
      const cle = cleFormSuivi(form);
      suiviImages.set(cle, [...(suiviImages.get(cle) || []), { name: nom || `jira-${id}.png`, data }]);
    } catch { /* capture injoignable : le suivi part sans elle */ }
  }
  // Le formulaire a pu être redessiné pendant le téléchargement : on vise celui qui est en place.
  const actuel = $(`#taskList .mr-create[data-${cleFormSuivi(form).replace(':', '="')}"]`) || form;
  renderSuiviPreviews(actuel);
}

// Après un re-rendu de la carte : le panneau rouvert tel qu'il était, sans nouvel appel.
function restaurerSuiviJira(form) {
  if (!form.querySelector('.followup-jira')) return;
  const e = suiviJiraEtat.get(cleFormSuivi(form));
  if (!e || !suiviJiraTickets.has(e.cle)) return;
  const box = form.querySelector('.followup-jira');
  if (!box.dataset.ticket) box.dataset.ticket = e.cle;
  suiviJiraTickets.get(e.cle).then((comments) => rendreSuiviJira(form, comments), () => {});
}

document.addEventListener('click', async (ev) => {
  const b = ev.target.closest && ev.target.closest('[data-followjira]');
  if (!b) return;
  const form = b.closest('.followup');
  const box = form.querySelector('.followup-jira');
  const saisie = box.querySelector('.followup-jira-cle');
  if (saisie) {
    const cle = saisie.value.trim().toUpperCase();
    if (!CLE_JIRA.test(cle)) { toast(tr('err.task.jira-key-invalid', { key: cle }), true); saisie.focus(); return; }
    if (cle !== box.dataset.ticket) {   // une autre clé : un autre ticket, panneau rouvert sur lui
      box.dataset.ticket = cle;
      const prec = suiviJiraEtat.get(cleFormSuivi(form));
      if (prec) prec.ouvert = false;
    }
  }
  const e = etatSuiviJira(form);
  e.ouvert = !e.ouvert;
  rendreSuiviJira(form, null);
  if (!e.ouvert) return;
  const panel = form.querySelector('.followup-jira-panel');
  panel.innerHTML = `<p class="muted">${esc(tr('ui.loading'))}</p>`;
  try {
    rendreSuiviJira(form, await commentairesDuTicket(e.cle));
    if (saisie && box.dataset.task) api(`/tasks/${box.dataset.task}/jira-key`, { method: 'PUT', body: { key: e.cle } }).catch(() => {});
  } catch (err) { panel.innerHTML = `<p class="t-err">${esc(explainError(err.message))}</p>`; }
});
document.addEventListener('change', async (ev) => {
  const cb = ev.target.closest && ev.target.closest('[data-fjcom]');
  if (!cb) return;
  const form = cb.closest('.followup');
  const e = etatSuiviJira(form);
  const comments = await commentairesDuTicket(e.cle);
  if (cb.checked) e.coches.add(cb.dataset.fjcom); else e.coches.delete(cb.dataset.fjcom);
  appliquerSuiviJira(form, comments);
  rendreSuiviJira(form, comments);
  const c = comments.find((x) => x.id === cb.dataset.fjcom);
  if (cb.checked && c) joindreCapturesJira(form, c);
});
document.addEventListener('keydown', (ev) => {
  if (ev.key !== 'Enter' || !ev.target.classList || !ev.target.classList.contains('followup-jira-cle')) return;
  ev.preventDefault();
  ev.target.closest('.followup-jira').querySelector('[data-followjira]').click();
});
document.addEventListener('input', (ev) => {
  if (!ev.target.classList || !ev.target.classList.contains('followup-jira-filtre')) return;
  filtrerLignes(ev.target, ev.target.closest('.followup-jira-panel').querySelector('.followup-jira-list'));
});
