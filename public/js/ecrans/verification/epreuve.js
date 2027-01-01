'use strict';
/* L'ÉPREUVE DU VÉRIFICATEUR, côté écran : lancer (choix du vérificateur, durée estimée, ce qui va se passer), puis lire
   le détail — chaque cassure, son résultat, les tests qui l'ont vue, et « Écarter » pour une ligne non détectée.
   Rien ici ne colore la décision : le chiffre est une information (verify/epreuve.js). */
// @expose epreuveBoutonHtml, ouvrirEpreuve, ouvrirDetailEpreuve

let epreuveSuivi = null;   // le minuteur de relecture d'une épreuve en cours, un seul à la fois
let epreuveAffichee = null;

/** Le bouton de la barre du rapport : seulement quand le serveur dit que l'épreuve est possible. */
function epreuveBoutonHtml(d) {
  if (!d || !d.probe || !d.probe.ok) return '';
  return `<button id="aProbe" role="menuitem" title="${esc(tr('probe.btn.title'))}">${svgIco('flask')}${esc(tr('probe.btn'))}</button>`;
}

const epreuveModal = () => $('#probeModal');
const epreuveMinutes = (ms) => Math.max(1, Math.round((Number(ms) || 0) / 60000));
function fermerEpreuve() {
  if (epreuveSuivi) { clearTimeout(epreuveSuivi); epreuveSuivi = null; }
  epreuveModal().hidden = true;
}

/** Lancer : la modale explique, estime, et laisse choisir parmi les vérificateurs éligibles. */
async function ouvrirEpreuve(mrId) {
  const modal = epreuveModal();
  $('#probeTitle').textContent = tr('probe.launch.title');
  $('#probeBody').innerHTML = skeleton(3);
  $('#probeGo').hidden = false;
  $('#probeGo').disabled = true;
  modal.hidden = false;
  let d;
  try { d = await api(`/mrs/${mrId}/probe`); } catch (e) { fermerEpreuve(); setTimeout(() => toast(explainError(e.message), true), 0); return; }
  const bons = (d.verifiers || []).filter((v) => !v.raison);
  if (!d.ok || !bons.length) { fermerEpreuve(); setTimeout(() => toast(tr(`err.probe.${d.raison || 'pas-verte'}`), true), 0); return; }
  const choix = bons.length > 1
    ? `<label><span>${esc(tr('probe.launch.verifier'))}</span><select id="probeVerifier">${bons.map((v) => `<option value="${v.id}">${esc(v.name)}</option>`).join('')}</select></label>`
    : `<input type="hidden" id="probeVerifier" value="${bons[0].id}" /><p><strong>${esc(bons[0].name)}</strong></p>`;
  const estimation = (v) => `<p class="verify-probe-estimate" id="probeEstimate">${esc(tr('probe.launch.estimate', { n: d.probe_max, min: epreuveMinutes(v.estimation_ms), max: epreuveMinutes(v.plafond_ms) }))}</p>
    ${v.mode === 'in_place' ? `<p class="field-note verify-probe-inplace">${esc(tr('probe.launch.in-place', { workdir: v.workdir || '' }))}</p>` : ''}`;
  $('#probeBody').innerHTML = `<p class="muted">${esc(tr('probe.launch.help'))}</p>${choix}<div id="probeEstimateBox">${estimation(bons[0])}</div>
    ${d.last ? `<p class="field-note">${esc(tr('probe.launch.last', { detected: d.last.detected, total: d.last.total }))} <button type="button" class="btn btn-sm" data-probe-detail="${d.last.id}">${esc(tr('probe.see'))}</button></p>` : ''}`;
  const sel = $('#probeVerifier');
  if (sel && sel.tagName === 'SELECT') sel.addEventListener('change', () => {
    const v = bons.find((x) => String(x.id) === sel.value);
    if (v) $('#probeEstimateBox').innerHTML = estimation(v);
  });
  const go = $('#probeGo');
  go.disabled = false;
  go.onclick = () => busy(go, async () => {
    try {
      const r = await api(`/mrs/${mrId}/probe`, { method: 'POST', body: { verifier_id: Number($('#probeVerifier').value) } });
      toast(tr('probe.launched'));
      if (typeof refreshStatus === 'function') refreshStatus();
      ouvrirDetailEpreuve(r.probe.id);
    } catch (e) { toast(explainError(e.message), true); }
  });
}

const ISSUE = {
  detected: ['ok', 'check'], undetected: ['ko', 'alert'], invalid: ['warn', 'info'],
  refused: ['muted', 'x'], skipped: ['muted', 'pause'], pending: ['muted', 'clock'],
};

function itemEpreuveHtml(it) {
  const [cls] = ISSUE[it.outcome] || ['muted'];
  const raison = it.reason ? ` — ${tr(`probe.reason.${it.reason}`)}` : '';
  const tests = (it.failed_tests || []).length ? `<div class="verify-probe-tests">${esc(tr('probe.item.tests'))} ${(it.failed_tests || []).map((x) => `<code>${esc(x)}</code>`).join(' · ')}</div>` : '';
  const ecart = it.dismissal
    ? `<div class="verify-probe-dismissed">${esc(tr('probe.item.dismissed', { reason: it.dismissal.reason, author: it.dismissal.author || '—' }))}
        <button type="button" class="btn btn-sm" data-probe-undismiss="${it.dismissal.id}">${esc(tr('probe.item.undismiss'))}</button></div>`
    : (it.outcome === 'undetected' ? `<div class="verify-probe-dismiss"><button type="button" class="btn btn-sm" data-probe-dismiss="${it.id}">${esc(tr('probe.item.dismiss'))}</button></div>` : '');
  return `<li class="verify-probe-item verify-probe-${esc(it.outcome)}${it.dismissal ? ' verify-probe-ecarte' : ''}" data-probe-item="${it.id}">
    <div class="verify-probe-head"><span class="tag verify ${cls}">${esc(tr(`probe.outcome.${it.outcome}`))}</span>
      <code class="verify-probe-where">${esc(it.file)}:${it.line}</code>${it.rule ? `<span class="muted">${esc(it.rule)}</span>` : ''}<span class="muted">${esc(raison)}</span></div>
    <pre class="verify-probe-diff"><span class="verify-probe-avant">- ${esc(it.before)}</span>\n<span class="verify-probe-apres">+ ${esc(it.after)}</span></pre>
    ${tests}${ecart}
  </li>`;
}

/** Le détail d'une épreuve ; relu toutes les 2 s tant qu'elle est en file ou en cours. */
async function ouvrirDetailEpreuve(probeId) {
  const modal = epreuveModal();
  if (epreuveSuivi) { clearTimeout(epreuveSuivi); epreuveSuivi = null; }
  epreuveAffichee = probeId;
  $('#probeTitle').textContent = tr('probe.detail.title');
  $('#probeGo').hidden = true;
  if (modal.hidden) $('#probeBody').innerHTML = skeleton(4);
  modal.hidden = false;
  let v;
  try { v = await api(`/probes/${probeId}`); } catch (e) { fermerEpreuve(); setTimeout(() => toast(explainError(e.message), true), 0); return; }
  if (modal.hidden) return;
  const p = v.probe;
  const enCours = p.status === 'queued' || p.status === 'running';
  const chiffre = v.total ? tr('probe.detail.score', { n: v.detected, detected: v.detected, total: v.total }) : tr(`probe.status.${p.status}`);
  const avis = [
    v.stale ? `<p class="field-note verify-probe-stale">${esc(tr('probe.detail.stale'))}</p>` : '',
    p.partial ? `<p class="field-note">${esc(tr('probe.detail.partial'))}</p>` : '',
    p.status === 'inconclusive' ? `<p class="field-note">${esc(tr('probe.detail.inconclusive'))}</p>` : '',
    p.error && p.status !== 'done' ? `<p class="field-note verify-probe-error">${esc(tr(`err.probe.${p.error}`) === `err.probe.${p.error}` ? p.error : tr(`err.probe.${p.error}`))}</p>` : '',
    p.restore_error ? `<p class="field-note verify-probe-error" data-probe-restore>${esc(p.restore_error)}</p>` : '',
  ].join('');
  $('#probeBody').innerHTML = `<div class="verify-probe-summary">
      <span class="verify-probe-score" data-probe-score>${esc(chiffre)}</span>
      <span class="muted">${esc(tr('probe.detail.meta', { verifier: p.verifier_name || '', sha: String(p.head_sha || '').slice(0, 8), mode: tr(`probe.mode.${p.mode}`) }))}</span>
      ${enCours ? `<span class="tag verify none" data-probe-running>${esc(tr(`probe.status.${p.status}`))}</span>` : ''}
    </div>
    <p class="muted verify-probe-info">${esc(tr('probe.detail.info'))}</p>
    ${!enCours && v.items.some((x) => x.outcome === 'undetected' && !x.dismissal) ? `<p class="verify-probe-todo">${esc(tr('probe.detail.todo'))}</p>` : ''}
    ${avis}
    <ul class="verify-probe-list">${v.items.map(itemEpreuveHtml).join('') || `<li class="muted">${esc(tr(enCours ? 'probe.detail.waiting' : 'probe.detail.empty'))}</li>`}</ul>`;
  if (enCours) epreuveSuivi = setTimeout(() => { if (!modal.hidden) ouvrirDetailEpreuve(probeId); }, 2000);
}

document.addEventListener('click', async (e) => {
  const t = e.target && e.target.closest ? e.target : null;
  if (!t || !t.closest('#probeModal')) return;
  if (t.closest('#probeCancel')) { fermerEpreuve(); return; }
  const detail = t.closest('[data-probe-detail]');
  if (detail) { ouvrirDetailEpreuve(detail.dataset.probeDetail); return; }
  const ec = t.closest('[data-probe-dismiss]');
  if (ec) {
    const li = ec.closest('[data-probe-item]');
    const zone = ec.parentElement;
    zone.innerHTML = `<input type="text" class="verify-probe-reason" maxlength="4000" placeholder="${esc(tr('probe.item.reason-ph'))}" aria-label="${esc(tr('probe.item.reason-ph'))}" />
      <button type="button" class="btn btn-sm btn-primary" data-probe-dismiss-go="${ec.dataset.probeDismiss}">${esc(tr('probe.item.dismiss'))}</button>`;
    const champ = li.querySelector('.verify-probe-reason');
    if (champ) champ.focus();
    return;
  }
  const go = t.closest('[data-probe-dismiss-go]');
  if (go) {
    const li = go.closest('[data-probe-item]');
    const raison = (li.querySelector('.verify-probe-reason') || {}).value || '';
    if (!raison.trim()) { toast(tr('err.probe.reason-required'), true); return; }
    await busy(go, async () => {
      try {
        await api(`/probes/items/${go.dataset.probeDismissGo}/dismiss`, { method: 'POST', body: { reason: raison } });
        toast(tr('probe.item.dismissed-toast'));
      } catch (err) { toast(explainError(err.message), true); }
    });
    ouvrirDetailEpreuve(epreuveAffichee);
    return;
  }
  const un = t.closest('[data-probe-undismiss]');
  if (un) {
    try { await api(`/probes/dismissals/${un.dataset.probeUndismiss}`, { method: 'DELETE' }); } catch (err) { toast(explainError(err.message), true); }
    ouvrirDetailEpreuve(epreuveAffichee);
  }
});
fermerAuFond('#probeModal', fermerEpreuve, { salissable: false });
