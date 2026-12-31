'use strict';
/* JIRA → PLANS : le RÉSULTAT d'un plan — l'état de l'analyse et ses questions, l'ordre de réalisation
 * (numéro, libellé et état VENUS DE JIRA, la raison venue de l'IA), la spécification fonctionnelle, les compléments par ticket avec
 * leur publication en commentaire, les tickets à créer (à copier), la synthèse, les versions, le
 * suivi, la relecture de Jira et Confluence (les sources à jour, sans tout recommencer) et l'export (md, Word, PDF).
 *
 * PUBLIER, C'EST VOIR AVANT. Le bouton ouvre le texte EXACT qui partira — ligne repère comprise — et
 * la validation le publie tel quel ; republier met à jour le même commentaire. Une version passée se
 * relit, elle ne se publie pas : ce qui part est toujours la version courante. */

let planVersionVue = null;   // { version, result, markdown } quand on relit une version passée
let planPostEnCours = null;  // { id, key, version } : l'aperçu ouvert dans la modale

const etatJira = (x) => (x && x.status
  ? `<span class="jira-plan-state is-${esc(x.statusCategory || 'new')}">${esc(x.status)}</span>` : '');

/* L'ORDRE EN TABLEAU : pour une version PASSÉE seulement. La version courante se lit sur le graphe des points, et le
   détail d'un point dit tout ce que disait sa ligne — on n'affiche pas deux fois la même chose. */
function ordreHtml(r, tickets) {
  const parCle = new Map((tickets || []).map((x) => [x.key, x]));
  const nouveau = (ref) => (r.nouveaux || []).find((n) => n.ref === ref);
  const lignes = (r.ordre || []).map((o, i) => {
    const tk = parCle.get(o.key);
    const nv = o.nouveau ? nouveau(o.key) : null;
    const cle = o.nouveau
      ? `<span class="jira-chip jira-plan-new">${esc(tr('jira.plan.new-badge'))}</span> ${esc(o.key)}`
      : `<button type="button" class="lien-reglage" data-spec-open="${esc(o.key)}">${esc(o.key)}</button>${tk && tk.url ? ` <a href="${esc(safeUrl(tk.url))}" target="_blank" rel="noopener noreferrer" title="${esc(tr('jira.plan.open-jira'))}">↗</a>` : ''}`;
    return `<tr data-plan-order="${esc(o.key)}">
        <td class="jira-plan-rank">${i + 1}</td>
        <td class="jira-plan-key">${cle}</td>
        <td>${esc(tk ? tk.summary : (nv ? nv.titre : ''))}</td>
        <td>${o.nouveau ? `<span class="jira-plan-state is-new">${esc(tr('jira.plan.new-status'))}</span>` : etatJira(tk)}</td>
        <td class="jira-plan-after">${esc((o.apres || []).join(', ') || '—')}</td>
        <td class="jira-plan-why">${esc(o.raison)}</td>
      </tr>`;
  }).join('');
  return `<h5>${esc(tr('jira.plan.doc.order'))}</h5>
    <div class="md-tablewrap"><table class="md-table jira-plan-order"><thead><tr>
      <th>#</th><th>${esc(tr('jira.plan.col.ticket'))}</th><th>${esc(tr('jira.plan.col.summary'))}</th><th>${esc(tr('jira.plan.col.status'))}</th><th>${esc(tr('jira.plan.col.after'))}</th><th>${esc(tr('jira.plan.col.why'))}</th>
    </tr></thead><tbody>${lignes}</tbody></table></div>${horsOrdreHtml(r, tickets)}`;
}
/* Une durée lisible : « 45 s », « 3 min 12 s », « 1 h 04 min ». */
function planDureeTexte(ms) {
  const s = Math.max(1, Math.round(Number(ms) / 1000));
  if (s < 60) return tr('jira.plan.duree.s', { s });
  if (s < 3600) return tr('jira.plan.duree.min', { m: Math.floor(s / 60), s: String(s % 60).padStart(2, '0') });
  return tr('jira.plan.duree.h', { h: Math.floor(s / 3600), m: String(Math.floor((s % 3600) / 60)).padStart(2, '0') });
}
/* Ce que l'ordre ne place pas : les tickets déjà terminés à la préparation, et ceux que l'IA a oubliés. */
function horsOrdreHtml(r, tickets, sansFinis = false) {
  const places = new Set((r.ordre || []).map((o) => o.key));
  const oublies = (tickets || []).filter((x) => !places.has(x.key) && x.statusCategory !== 'done');
  const finis = (tickets || []).filter((x) => !places.has(x.key) && x.statusCategory === 'done');
  return `${finis.length && !sansFinis ? `<p class="jira-spec-hint jira-plan-done">${esc(tr('jira.plan.doc.done', { keys: finis.map((x) => `${x.key} (${x.status})`).join(', ') }))}</p>` : ''}
    ${oublies.length ? `<p class="jira-spec-hint is-warn">${esc(tr('jira.plan.doc.unplaced', { keys: oublies.map((x) => x.key).join(', ') }))}</p>` : ''}`;
}

/* RELIRE LES SOURCES : Jira toujours, Confluence quand le plan a des pages — le libellé et le budget le disent. */
function boutonRelireHtml(v, enCours) {
  const b = v.budget || {};
  const n = b.jira || 1;
  const titre = b.confluence ? tr('jira.plan.refresh-title-pages', { n, p: b.confluence }) : tr('jira.plan.refresh-title', { n, count: n });
  return `<button type="button" class="btn btn-sm" data-plan-refresh title="${esc(titre)}"${enCours ? ' disabled' : ''}><svg class="ico ico-sm"><use href="#i-refresh"/></svg>${esc(tr(b.confluence ? 'jira.plan.btn.refresh-both' : 'jira.plan.btn.refresh'))}</button>`;
}

/* Une version née d'une relecture de Jira dit ce qui y a changé : c'est sa « demande ». */
function changementsHtml(v, n) {
  const info = (v.versions || []).find((x) => x.version === n);
  if (!info || info.origin !== 'jira' || !info.instruction) return '';
  return `<div class="jira-spec-hint jira-plan-changes"><strong>${esc(tr('jira.plan.changes-title'))}</strong>
      <ul>${info.instruction.split('\n').map((l) => `<li>${esc(l)}</li>`).join('')}</ul></div>`;
}

/* LE COMPLÉMENT D'UN TICKET, et sa publication en commentaire Jira. Sur la version courante il se lit dans le détail
   du point (un clic sur le nœud du graphe) : la section « Compléments par ticket » ne reste que pour une version
   passée, qui n'a pas de graphe, et pour un complément dont le ticket n'est pas dans l'ordre. */
function planComplementHtml(v, k, markdown, ancienne) {
  const post = (v.posts || {})[k];
  let badge = `<span class="jira-chip">${esc(tr('jira.plan.post.none'))}</span>`;
  if (post && post.changed) badge = `<span class="jira-chip jira-spec-unposted">${esc(tr('jira.plan.post.changed', { n: post.posted_version }))}</span>`;
  else if (post) badge = `<span class="jira-chip jira-plan-posted">${esc(tr('jira.plan.post.done', { n: post.posted_version }))}</span>`;
  const tk = (v.tickets || []).find((x) => x.key === k);
  return `<div class="jira-card jira-plan-compl" data-plan-compl="${esc(k)}">
      <div class="jira-plan-compl-head">
        <strong>${esc(k)}</strong> <span>${esc(tk ? tk.summary : '')}</span>${etatJira(tk)}
        <span class="spacer"></span>
        ${ancienne ? '' : `${badge}
        <button type="button" class="btn btn-sm${post ? '' : ' btn-primary'}" data-plan-post="${esc(k)}"><svg class="ico ico-sm"><use href="#i-upload"/></svg>${esc(tr(post ? 'jira.plan.btn.post-update' : 'jira.plan.btn.post'))}</button>`}
      </div>
      <div class="md-body">${mdToHtml(markdown)}</div>
    </div>`;
}
function complementsHtml(v, r, ancienne) {
  const places = new Set((r.ordre || []).map((o) => o.key));
  const tous = Object.keys(r.complements || {});
  const cles = ancienne ? [...(r.ordre || []).map((o) => o.key).filter((k) => tous.includes(k)), ...tous.filter((k) => !places.has(k))] : tous.filter((k) => !places.has(k));
  if (!cles.length) return '';
  return `<h5>${esc(tr('jira.plan.doc.complements'))}</h5>` + cles.map((k) => planComplementHtml(v, k, r.complements[k], ancienne)).join('');
}

function nouveauxHtml(r) {
  if (!(r.nouveaux || []).length) return '';
  return `<h5>${esc(tr('jira.plan.doc.new'))}</h5>` + r.nouveaux.map((n) => `<div class="jira-card jira-plan-nouveau" data-plan-new="${esc(n.ref)}">
      <div class="jira-plan-compl-head">
        <span class="jira-chip jira-plan-new">${esc(n.ref)}</span> <strong>${esc(n.titre)}</strong>
        <span class="spacer"></span>
        <button type="button" class="btn btn-sm" data-plan-copy="${esc(n.ref)}"><svg class="ico ico-sm"><use href="#i-copy"/></svg>${esc(tr('jira.plan.btn.copy'))}</button>
      </div>
      <div class="md-body">${mdToHtml(n.markdown || '')}</div>
    </div>`).join('');
}

function etatAnalyseHtml(v) {
  if (v.status === 'running') {
    return `<p class="muted jira-spec-hint"><span class="spin"></span> ${esc(tr('jira.plan.running'))}
      ${v.task_id ? `<button type="button" class="btn btn-sm" data-spec-task="${v.task_id}">${esc(tr('jira.spec.btn.open-session'))}</button>` : ''}
      ${v.question_id ? `<a class="btn btn-sm" href="#/sessions/ask/${v.question_id}">${esc(tr('jira.spec.btn.open-session'))}</a>` : ''}</p>`;
  }
  if (v.status === 'needs_input') {
    const q = v.questions;
    return `<p class="jira-spec-hint is-warn">${esc(tr('jira.plan.needs-input'))}</p>`
      // Un plan sur dépôts locaux seuls : sa session est une question libre, qui a sa propre route de réponse.
      + (q && q.question_id ? questionsForm({ id: q.question_id }, { id: q.question_id, questions: q.questions }, `/questions/${q.question_id}/answer`)
        : q ? questionsForm({ id: q.task_id }, { id: q.target_id, questions: q.questions }, `/tasks/${q.task_id}/targets/${q.target_id}/answer`) : '');
  }
  if (v.status === 'error') return `<p class="jira-spec-hint is-err">${esc(tr('jira.plan.error'))} ${esc(v.last_error || '')}</p>`;
  return '';
}

function rendreResultatPlan() {
  const box = $('#jiraPlanResult');
  if (!box) return;
  const v = PLAN.courant;
  if (!v) { box.innerHTML = ''; return; }
  const etat = etatAnalyseHtml(v);
  if (!v.version) {
    box.innerHTML = etat ? `<section class="jira-plan-section">${etat}</section>` : '';
    return;
  }
  const vue = planVersionVue && planVersionVue.version !== v.version ? planVersionVue : { version: v.version, result: v.result, markdown: v.markdown };
  const ancienne = vue.version !== v.version;
  const r = vue.result || { ordre: [], complements: {}, nouveaux: [], synthese: '' };
  const enCours = v.status === 'running' || v.status === 'needs_input';
  // Combien de temps l'IA a mis pour la version affichée.
  const info = (v.versions || []).find((x) => x.version === vue.version);
  const duree = info && info.duration_ms != null ? `<span class="muted jira-plan-duree" title="${esc(tr('jira.plan.duree-titre'))}">${svgIco('clock')} ${esc(tr('jira.plan.duree', { duree: planDureeTexte(info.duration_ms) }))}</span>` : '';
  const choix = (v.versions || []).slice().reverse().map((x) => `<option value="${x.version}"${x.version === vue.version ? ' selected' : ''}>${esc(tr('jira.plan.version-opt', { n: x.version, origin: tr(`jira.plan.origin.${x.origin}`), when: fmtDateTime(x.created_at) }))}</option>`).join('');
  box.innerHTML = `<section class="jira-plan-section jira-plan-resultat">
      <div class="jira-plan-result-head">
        ${(v.versions || []).length > 1 ? `<select id="jiraPlanVersion" aria-label="${esc(tr('jira.plan.versions'))}">${choix}</select>` : `<span class="jira-chip">${esc(tr('jira.spec.version', { n: vue.version }))}</span>`}
        ${duree}
        ${ancienne ? '' : boutonRelireHtml(v, enCours)}
        <span class="spacer"></span>
        <span class="muted">${esc(tr('jira.plan.export'))}</span>
        <button type="button" class="btn btn-sm" data-plan-export="md">Markdown</button>
        <button type="button" class="btn btn-sm" data-plan-export="docx">Word</button>
        <button type="button" class="btn btn-sm" data-plan-export="pdf">PDF</button>
      </div>
      ${etat}
      ${changementsHtml(v, vue.version)}
      ${ancienne ? `<p class="jira-spec-hint is-warn">${esc(tr('jira.plan.old-version', { n: vue.version }))}</p>` : ''}
      ${ancienne ? ordreHtml(r, v.tickets) : `<h5>${esc(tr('jira.plan.doc.order'))}</h5><div id="jiraPlanPoints" class="plan-points"></div>${horsOrdreHtml(r, v.tickets, true)}`}
      ${r.fonctionnel ? `<h5>${esc(tr('jira.plan.doc.functional'))}</h5><div class="jira-card md-body jira-plan-fonctionnel">${mdToHtml(r.fonctionnel)}</div>` : ''}
      ${complementsHtml(v, r, ancienne)}
      ${ancienne ? nouveauxHtml(r) : ''}
      ${r.synthese ? `<h5>${esc(tr('jira.plan.doc.summary'))}</h5><div class="jira-card md-body">${mdToHtml(r.synthese)}</div>` : ''}
      ${ancienne ? '' : `<div class="jira-spec-suivi">
        <textarea id="jiraPlanFollowup" rows="2" placeholder="${esc(tr('jira.plan.followup-ph'))}"${enCours ? ' disabled' : ''}></textarea>
        <button type="button" class="btn btn-sm" data-plan-followup${enCours ? ' disabled' : ''}><svg class="ico ico-sm"><use href="#i-play"/></svg>${esc(tr('jira.spec.btn.followup'))}</button>
      </div>`}
    </section>`;
  if (!ancienne) rendrePointsPlan();
}

/* ---------- Publier un complément ---------- */
function fermerPublication() { $('#jiraPlanPostModal').hidden = true; planPostEnCours = null; }
async function ouvrirPublication(key) {
  const v = PLAN.courant;
  const d = await api(`/jira/plans/${v.id}/post/${encodeURIComponent(key)}`);
  planPostEnCours = { id: v.id, key, version: d.version };
  $('#jiraPlanPostTitle').textContent = tr('jira.plan.post.title', { key });
  $('#jiraPlanPostNote').textContent = tr(d.update ? 'jira.plan.post.note-update' : 'jira.plan.post.note-new', { n: d.posted_version || 0 });
  $('#jiraPlanPostText').textContent = d.text;
  $('#jiraPlanPostOkLbl').textContent = tr(d.update ? 'jira.plan.btn.post-update' : 'jira.plan.btn.post');
  $('#jiraPlanPostModal').hidden = false;
  $('#jiraPlanPostOk').focus();
}
$('#jiraPlanPostCancel') && $('#jiraPlanPostCancel').addEventListener('click', fermerPublication);
$('#jiraPlanPostOk') && $('#jiraPlanPostOk').addEventListener('click', async () => {
  const p = planPostEnCours;
  if (!p) return;
  try {
    const d = await busy($('#jiraPlanPostOk'), () => api(`/jira/plans/${p.id}/post/${encodeURIComponent(p.key)}`, { method: 'POST', body: { version: p.version } }));
    fermerPublication();
    PLAN.courant = d;
    toast(tr(d.updated ? 'jira.plan.post.updated' : 'jira.plan.post.published', { key: p.key }));
    rendreResultatPlan();
  } catch (e) { toast(explainError(e.message), true); }
});
fermerAuFond('#jiraPlanPostModal', fermerPublication, { salissable: false });

/* ---------- Exporter ---------- */
async function exporterPlan(format) {
  const v = PLAN.courant;
  const d = await api(`/jira/plans/${v.id}/export.md`);
  await exporterMarkdown(format, d.title, format === 'md' ? `# ${d.title}\n\n${d.markdown}` : d.markdown, mdToHtml(d.markdown));
}

document.addEventListener('change', async (e) => {
  if (e.target.id !== 'jiraPlanVersion') return;
  const n = Number(e.target.value);
  try {
    planVersionVue = n === PLAN.courant.version ? null : await api(`/jira/plans/${PLAN.courant.id}/versions/${n}`);
    rendreResultatPlan();
  } catch (err) { toast(explainError(err.message), true); }
});
document.addEventListener('click', async (e) => {
  const b = e.target.closest && e.target.closest('#jiraPlanResult button');
  if (!b) return;
  const d = b.dataset;
  try {
    if (d.planPost) { await busy(b, () => ouvrirPublication(d.planPost)); return; }
    if (d.planCopy) {
      const n = ((planVersionVue || PLAN.courant).result.nouveaux || []).find((x) => x.ref === d.planCopy);
      if (n) await copyText(`${n.titre}\n\n${n.markdown || ''}`.trim(), b);
      return;
    }
    if (d.planExport) { await busy(b, () => exporterPlan(d.planExport)); return; }
    if (d.planRefresh !== undefined) {
      const avant = PLAN.courant.prompt;
      const r = await busy(b, () => api(`/jira/plans/${PLAN.courant.id}/refresh`, { method: 'POST' }));
      PLAN.courant = r; planVersionVue = null;
      if (r.job) refreshStatus();
      toast(r.changes.length ? tr('jira.plan.refresh-started', { n: r.changes.length, count: r.changes.length }) : tr('jira.plan.refresh-none'));
      // Le prompt devient périmé ; on ne le redessine que s'il n'a pas de retouche en cours de frappe.
      const champ = $('#jiraPlanPrompt');
      if (!champ || champ.value === avant) rendrePrompt();
      rendreResultatPlan(); sonderPlan(); apresChangementPlan();
      return;
    }
    if (d.planFollowup !== undefined) {
      const instruction = ($('#jiraPlanFollowup').value || '').trim();
      if (!instruction) { toast(tr('err.spec.instruction-required'), true); return; }
      const r = await busy(b, () => api(`/jira/plans/${PLAN.courant.id}/followup`, { method: 'POST', body: { instruction } }));
      PLAN.courant = r; planVersionVue = null;
      if (r.job) refreshStatus();
      toast(tr('jira.plan.followup-sent'));
      rendreResultatPlan(); sonderPlan(); apresChangementPlan();
    }
  } catch (err) { toast(explainError(err.message), true); }
});
