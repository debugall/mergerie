'use strict';
/* REPRENDRE APRÈS MERGE.
   La merge request est mergée, et il faut repasser dessus. Le geste reprend la MÊME session
   d'agent — il se souvient de ce qu'il a écrit — sur une nouvelle branche de travail, créée depuis
   la branche où l'on a mergé (à jour : elle contient le merge). Ensuite, le cycle habituel :
   pousser, ouvrir la nouvelle MR. La MR mergée reste sur la ligne, en « MR précédente ».
   Le formulaire est un suivi comme les autres (captures, commentaires du ticket), plus le nom de
   la nouvelle branche et, sur plusieurs projets mergés, ceux qu'on reprend. */

const projetsMerges = (t) => (t.targets || []).filter((tg) => tg.mr_merged);
// `ai/x` → `ai/x-2`, `ai/x-2` → `ai/x-3` : une proposition, toujours modifiable.
const brancheSuivante = (b) => {
  const m = String(b || '').match(/^(.*)-(\d+)$/);
  return m ? `${m[1]}-${Number(m[2]) + 1}` : `${b || 'ai/suite'}-2`;
};
const peutReprendreApresMerge = (t) => t.kind === 'code' && t.status !== 'running' && projetsMerges(t).length > 0;

function apresMergeBouton(t) {
  if (!peutReprendreApresMerge(t)) return '';
  return `<button class="btn" data-tapresmerge="${t.id}" title="${esc(tr('task.title.after-merge'))}"><svg class="ico"><use href="#i-branch"/></svg>${esc(tr('task.btn.after-merge'))}</button>`;
}

function apresMergeForm(t) {
  if (!peutReprendreApresMerge(t)) return '';
  const m = projetsMerges(t);
  const depuis = (tg) => tr('task.after-merge.from', { base: tg.mr_target || tg.base_branch || 'main', iid: tg.mr_iid || tg.existing_mr_iid || '?' });
  // Sans handle sur ce poste, l'agent repartira d'une session neuve qui reçoit la transcription : on le dit avant.
  const sansSession = t.commune ? [] : m.filter((tg) => !tg.resume_cmd);
  return `<div class="mr-create followup apres-merge" data-mergeform="${t.id}" hidden>
    <textarea class="followup-text" placeholder="${esc(tr('task.after-merge.ph'))}"></textarea>
    <label class="apres-merge-branche"><span>${esc(tr('task.after-merge.branch'))}</span>
      <input type="text" class="apres-merge-nom" data-garde="branche" value="${esc(brancheSuivante(m[0].branch))}" spellcheck="false" autocomplete="off" /></label>
    ${m.length > 1
    ? `<div class="apres-merge-cibles">${m.map((tg) => `<label class="inline-check"><input type="checkbox" data-garde="c${tg.id}" data-mergecible="${tg.id}" checked />
        <span>${esc(tg.project)}</span> <span class="muted">${esc(depuis(tg))}</span></label>`).join('')}</div>`
    : `<p class="muted apres-merge-base">${esc(m[0].project)} · ${esc(depuis(m[0]))}</p>`}
    ${sansSession.length ? `<p class="t-note apres-merge-neuve">${svgIco('alert')} ${esc(tr('task.after-merge.no-session', { n: sansSession.length, count: sansSession.length }))}</p>` : ''}
    ${suiviJiraHtml(t)}
    ${suiviCapturesHtml()}
    <button class="btn" data-mergecancel="${t.id}">${tr('ui.cancel')}</button>
    <button class="btn btn-primary" data-mergesubmit="${t.id}">${esc(tr('task.btn.after-merge-run'))}</button>
  </div>`;
}

// Les MR mergées avant une reprise, sur la ligne du projet : la trace ne disparaît pas avec la nouvelle branche.
function historiqueMrHtml(tg) {
  return (tg.mr_history || []).map((h) => {
    const titre = esc(tr('task.after-merge.previous-title', { branch: h.branch || '?', base: h.target || '?' }));
    const texte = `${svgIco('merge')} ${esc(tr('task.after-merge.previous', { iid: h.iid || '?' }))}`;
    return h.url
      ? `<a class="tag merged mr-precedente" href="${esc(safeUrl(h.url))}" target="_blank" rel="noopener" title="${titre}">${texte}</a>`
      : `<span class="tag merged mr-precedente" title="${titre}">${texte}</span>`;
  }).join('');
}

document.addEventListener('click', async (ev) => {
  const ouvrir = ev.target.closest && ev.target.closest('[data-tapresmerge]');
  if (ouvrir) {
    const form = $(`#taskList .followup[data-mergeform="${ouvrir.dataset.tapresmerge}"]`);
    if (form) { form.hidden = false; form.querySelector('.followup-text').focus(); }
    return;
  }
  const annuler = ev.target.closest && ev.target.closest('[data-mergecancel]');
  if (annuler) { annuler.closest('.followup').hidden = true; return; }
  const b = ev.target.closest && ev.target.closest('[data-mergesubmit]');
  if (!b) return;
  const form = b.closest('.followup');
  const field = form.querySelector('.followup-text');
  const instruction = field.value.trim();
  if (!instruction) { field.focus(); return; }
  const branche = form.querySelector('.apres-merge-nom');
  if (!branche.value.trim()) { branche.focus(); return; }
  const coches = $$('[data-mergecible]', form);
  const targets = coches.filter((c) => c.checked).map((c) => Number(c.dataset.mergecible));
  if (coches.length && !targets.length) { toast(tr('err.apres-merge.rien'), true); return; }
  const cle = cleFormSuivi(form);
  const images = suiviImages.get(cle) || [];
  try {
    await busy(b, () => api(`/tasks/${b.dataset.mergesubmit}/apres-merge`, {
      method: 'POST',
      body: { instruction, branch: branche.value.trim(), ...(targets.length ? { targets } : {}), ...(images.length ? { files: images } : {}) },
    }));
    suiviImages.delete(cle);
    suiviJiraEtat.delete(cle);
    field.value = '';
    form.hidden = true;   // refermé AVANT le rendu suivant, sinon `captureTaskForms` le rouvrirait
    toast(tr('toast.lance')); refreshStatus(); loadTasks();
  } catch (e) { toast(explainError(e.message), true); }
});
