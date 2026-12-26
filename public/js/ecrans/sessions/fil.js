'use strict';
/* LE FIL D'UNE SESSION D'ÉQUIPE (`session-equipe.md`), sur sa carte : la discussion, les accords sur le prompt, la
   demande d'avis, et « laisser la main » après une reprise. Le serveur compose tout (`session/fil.js`, servi dans
   `t.fil` avec la liste) ; ici, la mise en page et les gestes. Un message n'agit jamais sur l'agent. */

/* REPLIÉ OU NON : dans le stockage local, parce que la carte se redessine sans prévenir. Ouvert par défaut — une
   discussion qu'il faut déplier est une discussion qu'on ne lit pas. */
const filsReplies = (() => {
  try { return new Set(JSON.parse(localStorage.getItem('mergerie_fils_replies') || '[]').map(String)); } catch { return new Set(); }
})();
function basculerFil(id) {
  if (filsReplies.has(String(id))) filsReplies.delete(String(id)); else filsReplies.add(String(id));
  try { localStorage.setItem('mergerie_fils_replies', JSON.stringify([...filsReplies])); } catch { /* le repli vaut pour cette page */ }
  renderTasks();
}

/* « PRENDRE EN COMPTE » un message : où l'auteur de la session peut le verser, selon l'étape — la remarque sur le
   plan qui attend, un suivi quand la session a déjà tourné, le prompt tant qu'elle n'a pas été lancée. Le geste
   PRÉ-REMPLIT un champ : rien ne part à l'agent sans que l'auteur l'envoie. */
function filReprendreVers(t) {
  const cibles = t.targets || [];
  if (t.local_task_id) return null;
  if (cibles.some((x) => x.status === 'planned' && !x.approbation_en_file)) return 'plan';
  if (t.status === 'new') return 'prompt';
  if (t.kind === 'explore') return (t.md_path || t.status === 'running') ? 'suivi' : null;
  return (t.status === 'running' || cibles.some((x) => ['committed', 'pushed'].includes(x.status) || (x.status === 'error' && x.resume_cmd))) ? 'suivi' : null;
}

function filMessageHtml(x, vers = null, taskId = null) {
  // L'avis d'une IA est signé par celui qui l'a demandé : « IA · demandé par Claire ».
  const qui = x.ia ? (x.mine ? tr('task.fil.ia.qui-moi') : tr('task.fil.ia.qui', { who: x.author || tr('task.reprise.someone') }))
    : (x.mine ? tr('task.fil.moi') : (x.author || tr('task.reprise.someone')));
  const quand = `<span class="fil-quand muted" data-when="${esc(x.created_at || '')}">${esc(fmtDateTime(x.created_at))}</span>`;
  let texte;
  if (x.kind === 'accord') texte = `<span class="fil-accord${x.perime ? ' fil-perime' : ''}">${svgIco('check')}${esc(tr(x.perime ? 'task.fil.m.accord-perime' : 'task.fil.m.accord'))}</span>${x.body ? ` — ${esc(x.body)}` : ''}`;
  // Une ligne d'événement se conjugue : « a modifié le prompt » chez les autres, « j'ai modifié le prompt » chez soi.
  // Une demande sans destinataire est adressée à toute l'équipe (« Demander l'avis de l'équipe »).
  else if (x.kind === 'demande') texte = `<span class="fil-systeme">${esc(tr(`task.fil.m.${x.cible ? 'demande' : 'avis'}${x.mine ? '-moi' : ''}`, { who: x.cible || '' }))}</span>${x.body ? ` — ${esc(x.body)}` : ''}`;
  else if (x.kind === 'prompt') texte = `<span class="fil-systeme">${esc(tr(`task.fil.m.${x.body === 'depots' ? 'depots' : 'prompt'}${x.mine ? '-moi' : ''}`))}</span>`;
  else if (x.kind === 'reprise') texte = `<span class="fil-systeme">${esc(tr(`task.fil.m.reprise${x.mine ? '-moi' : ''}`))}</span>`;
  else if (x.ia) texte = `${x.question ? `<p class="fil-ia-question muted">« ${esc(x.question)} »</p>` : ''}<div class="fil-texte fil-ia-texte md-rendu" title="${esc(tr('task.fil.ia.non-fiable'))}">${mdToHtml(x.body, IA)}</div>`;
  else texte = `<span class="fil-texte">${esc(x.body)}</span>`;
  // L'avis de l'IA se reprend aussi quand c'est moi qui l'ai demandé : ce n'est pas mon texte.
  const reprendre = vers && x.kind === 'message' && (!x.mine || x.ia)
    ? `<button type="button" class="btn btn-sm btn-ghost fil-reprendre" data-fil-reprendre="${esc(x.uid)}" data-task="${taskId}" data-vers="${vers}" title="${esc(tr('task.fil.reprendre-titre'))}">${svgIco('edit')}${esc(tr(`task.fil.reprendre.${vers}`))}</button>`
    : '';
  return `<li class="fil-message fil-${esc(x.kind)}${x.mine ? ' fil-mien' : ''}${x.ia ? ' fil-ia' : ''}" data-fil-message="${esc(x.uid)}"${x.ia ? ' data-fil-ia-message' : ''} data-fil-auteur="${esc(x.ia ? tr('task.fil.ia.cite') : (x.mine ? '' : (x.author || '')))}"><span class="fil-qui">${x.ia ? svgIco('bot') : ''}${esc(qui)}</span>${quand}${reprendre}<div class="fil-corps">${texte}</div></li>`;
}
/* LES MESSAGES, ÉTAPE PAR ÉTAPE : un intertitre chaque fois que la session a changé d'étape entre deux messages. */
function filMessagesHtml(t, f) {
  const vers = f.a_moi ? filReprendreVers(t) : null;
  let etape = null;
  return f.messages.map((x) => {
    const titre = x.etape && x.etape !== etape ? `<li class="fil-etape" data-fil-etape="${esc(x.etape)}">${esc(tr(`task.fil.etape.${x.etape}`))}</li>` : '';
    if (x.etape) etape = x.etape;
    return titre + filMessageHtml(x, vers, t.id);
  }).join('');
}

/* « L'AVIS DE L'ÉQUIPE EST DEMANDÉ » : chez un participant qui n'a pas répondu, c'est à lui qu'on parle ; chez
   l'auteur, qui a répondu, qui manque, et « Clore » quand il a ce qu'il lui faut. */
function filAvisHtml(t, f) {
  const a = f.avis;
  if (!a) return '';
  const sur = a.etape ? tr(`task.fil.etape.${a.etape}`) : '';
  const mot = a.note ? ` — <em>${esc(a.note)}</em>` : '';
  if (a.a_repondre) {
    return `<p class="fil-avis fil-avis-moi" data-fil-avis="a-repondre">${svgIco('users')}<span><strong>${esc(tr('task.fil.avis.pour-moi', { who: f.proprietaire || '?', step: sur }))}</strong>${mot} <span class="muted">${esc(tr('task.fil.avis.reponds'))}</span></span></p>`;
  }
  const total = f.participants.length;
  const bouts = [`<strong>${esc(tr('task.fil.avis.titre', { step: sur }))}</strong>${mot}`, esc(tr('task.fil.avis.reponses', { n: a.repondu.length, total }))];
  if (a.attendus.length) bouts.push(`<span class="muted">${esc(tr('task.fil.attendus', { who: a.attendus.join(', ') }))}</span>`);
  return `<p class="fil-avis" data-fil-avis="${a.repondu.length}/${total}">${svgIco('users')}<span>${bouts.join(' · ')}</span>
    ${f.a_moi ? `<button type="button" class="btn btn-sm btn-ghost" data-fil-avis-clore="${t.id}">${esc(tr('task.fil.avis.clore'))}</button>` : ''}</p>`;
}

/* Où en sont les accords : qui a dit oui au prompt tel qu'il est, qui doit le redire, qui n'a rien dit. */
function filAccordsHtml(f) {
  if (!f.ouvert || !f.participants.length) return '';
  const a = f.accords;
  const bouts = [`<strong>${esc(tr('task.fil.accords', { n: a.ok.length, total: f.participants.length }))}</strong>`];
  if (a.ok.length) bouts.push(esc(a.ok.join(', ')));
  const manquent = a.attendus.filter((p) => !a.perimes.includes(p));
  if (a.perimes.length) bouts.push(`<span class="fil-perime">${esc(tr('task.fil.a-redire', { who: a.perimes.join(', ') }))}</span>`);
  if (manquent.length) bouts.push(`<span class="muted">${esc(tr('task.fil.attendus', { who: manquent.join(', ') }))}</span>`);
  return `<p class="fil-accords" data-fil-accords="${a.ok.length}/${f.participants.length}">${bouts.join(' · ')}</p>`;
}

/* APRÈS UNE REPRISE : l'auteur d'une session qui attend voit qui l'a reprise, et peut lui laisser la main — sa
   session ne compte alors plus dans « À faire ». Rien n'est fermé d'office. */
function filMainHtml(t, f) {
  const attend = (x) => ['needs_input', 'planned'].includes(x.status);
  if (!f.a_moi || !(attend(t) || (t.targets || []).some(attend))) return '';
  if (f.main_a) {
    return `<p class="fil-main" data-fil-main-etat="laissee">${svgIco('users')}<span>${esc(tr('task.fil.main-laissee', { who: f.main_a }))}</span>
      <button type="button" class="btn btn-sm btn-ghost" data-fil-main="" data-task="${t.id}">${esc(tr('task.fil.main-reprendre'))}</button></p>`;
  }
  if (!f.repris_par.length) return '';
  return `<p class="fil-main" data-fil-main-etat="reprise">${svgIco('alert')}<span>${esc(tr('task.fil.aussi-reprise', { who: f.repris_par.join(', ') }))}</span>
    ${f.repris_par.map((n) => `<button type="button" class="btn btn-sm" data-fil-main="${esc(n)}" data-task="${t.id}">${esc(tr('task.fil.main-laisser', { who: n }))}</button>`).join('')}</p>`;
}

/* « L'IA LIT LA SESSION » : l'attente n'existe que sur le poste qui a demandé. Tant qu'elle dure, la liste se relit
   toute seule — un appel local, pas une synchro — pour que la réponse arrive sans qu'on touche à rien. */
let filIaMinuteur = null;
function filSurveillerIa() {
  if (filIaMinuteur) return;
  filIaMinuteur = setTimeout(() => {
    filIaMinuteur = null;
    if ($('#tab-task') && $('#tab-task').classList.contains('active') && !document.hidden) loadTasks(); else filSurveillerIa();
  }, 3000);
}
function filIaHtml(f) {
  const ia = f.ia || {};
  if (ia.en_cours) { filSurveillerIa(); return `<p class="fil-ia-attente" data-fil-ia-encours><span class="spinner"></span> ${esc(tr('task.fil.ia.en-cours'))}</p>`; }
  if (ia.erreur != null) return `<p class="err fil-ia-erreur" data-fil-ia-erreur>${esc(tr('task.fil.ia.echec', { message: ia.erreur }))}</p>`;
  return '';
}

function filCarte(t) {
  const f = t && t.fil;
  if (!f || (!f.ouvert && !f.total)) return '';
  const plie = filsReplies.has(String(t.id));
  const resume = [tr('task.fil.titre'), tr('task.fil.n', { n: f.total, count: f.total })];
  if (f.ouvert && f.participants.length) resume.push(tr('task.fil.accords', { n: f.accords.ok.length, total: f.participants.length }));
  const tete = `<button type="button" class="targets-toggle fil-pli" data-fil-pli="${t.id}" aria-expanded="${!plie}">
      <svg class="ico ico-sm"><use href="#i-right"/></svg>${esc(resume.join(' · '))}</button>`;
  // Replié, le fil garde ce qui demande un geste : la main à laisser, l'avis qu'on attend de moi.
  if (plie) return `<div class="task-fil" data-fil="${t.id}">${tete}${filMainHtml(t, f)}${f.avis && f.avis.a_repondre ? filAvisHtml(t, f) : ''}${filIaHtml(f)}</div>`;
  const accord = f.ouvert && f.participe && !f.a_moi
    ? (f.d_accord ? `<span class="fil-accord">${svgIco('check')}${esc(tr('task.fil.deja-daccord'))}</span>`
      : `<button type="button" class="btn btn-sm" data-fil-accord="${t.id}" title="${esc(tr('task.fil.accord-titre'))}">${svgIco('check')}${esc(tr('task.fil.accord-btn'))}</button>`)
    : '';
  return `<div class="task-fil" data-fil="${t.id}">
    ${tete}
    ${f.ouvert ? `<p class="fil-qui-participe muted">${esc(tr('task.fil.participants', { who: f.participants.join(', '), owner: f.a_moi ? tr('task.fil.moi') : (f.proprietaire || '') }))}</p>` : ''}
    ${filMainHtml(t, f)}
    ${f.messages.length ? `<ol class="fil-messages" data-fil-messages="${t.id}">${filMessagesHtml(t, f)}</ol>` : `<p class="muted fil-vide">${esc(tr('task.fil.vide'))}</p>`}
    ${filAccordsHtml(f)}
    ${filAvisHtml(t, f)}
    ${filIaHtml(f)}
    <div class="fil-saisie">
      <textarea rows="2" maxlength="4000" data-garde-texte="fil:${t.id}" data-fil-texte="${t.id}" placeholder="${esc(tr(f.a_moi ? 'task.fil.ph-auteur' : 'task.fil.ph'))}" aria-label="${esc(tr('task.fil.titre'))}"></textarea>
      <div class="fil-gestes">
        <button type="button" class="btn btn-sm btn-primary" data-fil-envoyer="${t.id}">${esc(tr('task.fil.envoyer'))}</button>
        ${accord}
        ${f.ouvert && f.a_moi ? `<button type="button" class="btn btn-sm" data-fil-avis-demander="${t.id}" title="${esc(tr('task.fil.avis.btn-titre'))}">${svgIco('users')}${esc(tr('task.fil.avis.btn'))}</button>` : ''}
        <button type="button" class="btn btn-sm" data-fil-ia-demander="${t.id}" title="${esc(tr('task.fil.ia.btn-titre'))}"${f.ia && f.ia.en_cours ? ' disabled' : ''}>${svgIco('bot')}${esc(tr('task.fil.ia.btn'))}</button>
        <span class="spacer"></span>
        <button type="button" class="btn btn-sm btn-icon btn-ghost" data-fil-rafraichir="${t.id}" title="${esc(tr('task.fil.rafraichir'))}" aria-label="${esc(tr('task.fil.rafraichir'))}">${svgIco('refresh')}</button>
      </div>
    </div>
  </div>`;
}

/* « OUVRIR LA DISCUSSION » sur une session à moi : qui y participe, toute l'équipe cochée par défaut. */
async function ouvrirDiscussion(id) {
  let noms = [];
  try { noms = (await api('/equipe/collegues')).collegues || []; } catch (err) { toast(explainError(err.message), true); return; }
  if (!noms.length) { toast(tr('task.ask.nobody'), true); return; }
  const ok = await confirmDialog({
    title: tr('task.fil.ouvrir'),
    html: `<p class="muted">${esc(tr('task.fil.ouvrir-texte'))}</p>
      <div class="fil-participants" id="filParticipants">${noms.map((n) => `<label class="inline-check"><input type="checkbox" value="${esc(n)}" checked /> <span>${esc(n)}</span></label>`).join('')}</div>`,
    confirmLabel: tr('task.fil.ouvrir'),
    danger: false,
  });
  if (!ok) return;
  const participants = $$('#filParticipants input:checked').map((c) => c.value);
  if (!participants.length) { toast(tr('err.fil.personne'), true); return; }
  try {
    await api(`/tasks/${id}/discussion`, { method: 'POST', body: { participants } });
    filsReplies.delete(String(id));
    toast(tr('task.fil.ouverte'));
    loadTasks();
  } catch (err) { toast(explainError(err.message), true); }
}

/* « DEMANDER L'AVIS DE L'ÉQUIPE » sur l'étape où en est la session, avec un mot. */
async function demanderAvisEquipe(id) {
  const t = (typeof allTasks !== 'undefined' ? allTasks : []).find((x) => String(x.id) === String(id));
  const f = t && t.fil;
  const sur = f && f.etape ? tr(`task.fil.etape.${f.etape}`) : '';
  const ok = await confirmDialog({
    title: tr('task.fil.avis.btn'),
    html: `<p class="muted">${esc(tr('task.fil.avis.texte', { step: sur, who: f ? f.participants.join(', ') : '' }))}</p>
      <label class="field"><span>${esc(tr('task.ask.note'))}</span>
        <textarea id="filAvisNote" rows="2" maxlength="500" placeholder="${esc(tr('task.fil.avis.note-ph'))}"></textarea></label>`,
    confirmLabel: tr('task.fil.avis.envoyer'),
    danger: false,
  });
  if (!ok) return;
  const note = ($('#filAvisNote') || {}).value || '';
  try {
    await api(`/tasks/${id}/avis`, { method: 'POST', body: { note } });
    filsReplies.delete(String(id));
    toast(tr('task.fil.avis.envoye'));
    loadTasks();
  } catch (err) { toast(explainError(err.message), true); }
}

/* « DEMANDER L'AVIS DE L'IA » : chacun sur son poste, avec une question s'il en a une. La réponse arrive dans le fil. */
async function demanderAvisIa(id) {
  const t = (typeof allTasks !== 'undefined' ? allTasks : []).find((x) => String(x.id) === String(id));
  const f = t && t.fil;
  const sur = f && f.etape ? tr(`task.fil.etape.${f.etape}`) : '';
  const ok = await confirmDialog({
    title: tr('task.fil.ia.btn'),
    html: `<p class="muted">${esc(tr('task.fil.ia.texte', { step: sur }))}</p>
      <label class="field"><span>${esc(tr('task.fil.ia.question'))}</span>
        <textarea id="filIaQuestion" rows="3" maxlength="1000" placeholder="${esc(tr('task.fil.ia.question-ph'))}"></textarea></label>`,
    confirmLabel: tr('task.fil.ia.envoyer'),
    danger: false,
  });
  if (!ok) return;
  const question = ($('#filIaQuestion') || {}).value || '';
  try {
    await api(`/tasks/${id}/fil/ia`, { method: 'POST', body: { question } });
    filsReplies.delete(String(id));
    toast(tr('task.fil.ia.lance'));
    loadTasks(); refreshStatus();
  } catch (err) { toast(explainError(err.message), true); }
}

/* Verse un message dans le champ où l'auteur écrit à l'agent : cité, à la suite de ce qui y est déjà. */
async function reprendreMessage(b) {
  const li = b.closest('[data-fil-message]');
  const corps = li && li.querySelector('.fil-texte');
  if (!corps) return;
  const id = b.dataset.task;
  // Le texte TEL QU'IL A ÉTÉ ÉCRIT : l'avis d'une IA est rendu en Markdown à l'écran, c'est sa source qu'on cite.
  const tache = (typeof allTasks !== 'undefined' ? allTasks : []).find((x) => String(x.id) === String(id));
  const source = tache && tache.fil && tache.fil.messages.find((x) => x.uid === li.dataset.filMessage);
  const cite = `${li.dataset.filAuteur ? `${li.dataset.filAuteur} : ` : ''}${(source ? source.body : corps.textContent).trim()}`;
  const verser = (champ) => {
    champ.value = champ.value.trim() ? `${champ.value.replace(/\s+$/, '')}\n${cite}` : cite;
    champ.dispatchEvent(new Event('input', { bubbles: true }));
    champ.focus();
    try { champ.setSelectionRange(champ.value.length, champ.value.length); } catch { /* champ sans sélection */ }
  };
  if (b.dataset.vers === 'prompt') {
    try { await openTaskEdit(Number(id)); } catch (err) { toast(tr('toast.ouverture-impossible', { message: err.message }), true); return; }
    const p = $('#taskForm [name="prompt"]');
    if (p) verser(p);
    return;
  }
  const carte = b.closest('.card');
  let champ = null;
  if (b.dataset.vers === 'plan') champ = carte && carte.querySelector('[data-planform] .plan-remark');
  else {
    const form = carte && carte.querySelector(`.followup[data-followform="${id}"]`);
    if (form) { form.hidden = false; champ = form.querySelector('.followup-text'); }
  }
  if (!champ) { toast(tr('task.fil.reprendre-impossible'), true); return; }
  verser(champ);
}

document.addEventListener('click', async (e) => {
  const reprendre = e.target.closest('[data-fil-reprendre]');
  if (reprendre) { reprendreMessage(reprendre); return; }
  const iaDemander = e.target.closest('[data-fil-ia-demander]');
  if (iaDemander) { demanderAvisIa(iaDemander.dataset.filIaDemander); return; }
  const avisDemander = e.target.closest('[data-fil-avis-demander]');
  if (avisDemander) { demanderAvisEquipe(avisDemander.dataset.filAvisDemander); return; }
  const avisClore = e.target.closest('[data-fil-avis-clore]');
  if (avisClore) {
    try { await busy(avisClore, () => api(`/tasks/${avisClore.dataset.filAvisClore}/avis`, { method: 'DELETE' })); loadTasks(); refreshStatus(); } catch (err) { toast(explainError(err.message), true); }
    return;
  }
  const pli = e.target.closest('[data-fil-pli]');
  if (pli) { basculerFil(pli.dataset.filPli); return; }
  const ouvrir = e.target.closest('[data-fil-ouvrir]');
  if (ouvrir) { ouvrirDiscussion(ouvrir.dataset.filOuvrir); return; }
  const envoyer = e.target.closest('[data-fil-envoyer]');
  const accord = e.target.closest('[data-fil-accord]');
  if (envoyer || accord) {
    const id = (envoyer || accord).dataset.filEnvoyer || accord.dataset.filAccord;
    const champ = $(`[data-fil-texte="${id}"]`);
    const body = champ ? champ.value.trim() : '';
    if (envoyer && !body) { if (champ) champ.focus(); return; }
    try {
      await busy(envoyer || accord, () => api(`/tasks/${id}/fil`, { method: 'POST', body: { kind: accord ? 'accord' : 'message', body } }));
      if (champ) champ.value = '';   // avant le rendu : sinon la saisie gardée reviendrait dans le champ
      loadTasks(); refreshStatus();   // répondre peut solder une demande d'avis : la pastille « À faire » suit
    } catch (err) { toast(explainError(err.message), true); }
    return;
  }
  const raf = e.target.closest('[data-fil-rafraichir]');
  if (raf) {
    try { await busy(raf, () => api('/data-sync/now', { method: 'POST' })); } catch { /* sans dépôt de données : on relit quand même */ }
    loadTasks();
    return;
  }
  const main = e.target.closest('[data-fil-main]');
  if (main) {
    try {
      await busy(main, () => api(`/tasks/${main.dataset.task}/main`, { method: 'POST', body: { a: main.dataset.filMain } }));
      loadTasks(); refreshStatus();
    } catch (err) { toast(explainError(err.message), true); }
  }
});
/* Ctrl/⌘ + Entrée envoie depuis le champ du fil. */
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || !e.target.matches || !e.target.matches('[data-fil-texte]')) return;
  e.preventDefault();
  const b = $(`[data-fil-envoyer="${e.target.dataset.filTexte}"]`);
  if (b) b.click();
});
