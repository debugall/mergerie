'use strict';
/* Réglages → Règles de review : l'essai à blanc d'une règle sur une merge request. */
/* La règle est prise À L'ÉCRAN, enregistrée ou non : on l'ajuste, on l'essaie, on l'enregistre quand elle dit ce qu'on veut. */
const essaiRegle = { ruleId: null, corps: null, tour: 0 };

function essaiRegleResultat(d) {
  if (d.running) return `<p class="muted regles-essai-cours"><span class="spinner"></span> ${esc(tr('settings.trial.running'))}</p>`;
  if (d.job && d.job.status === 'error') return `<p class="err">${esc(tr('settings.trial.failed', { message: d.job.message || '' }))}</p>`;
  const x = d.trial;
  if (!x || !x.result) return '';
  const r = x.result;
  const bons = r.findings.filter((f) => !f.wrong);
  const ligne = (f) => `<li class="regles-essai-constat${f.wrong ? ' f-muted' : ''}"><span class="f-sev sev-${(SEV[f.severity] || SEV.minor).cls}">${esc(tr((SEV[f.severity] || SEV.minor).key))}</span>
      ${f.file ? `<code>${esc(f.file)}${f.line ? `:${esc(f.line)}` : ''}</code>` : ''} <span>${esc(f.title)}${f.wrong ? ` — <em>${esc(tr('settings.trial.wrong', { why: f.wrong }))}</em>` : ''}</span></li>`;
  const declenche = r.fires
    ? tr(r.fires.path ? (r.fires.branch ? 'settings.trial.fires-both' : 'settings.trial.fires-path') : 'settings.trial.fires-branch')
    : tr('settings.trial.fires-no');
  const perime = essaiRegle.corps && x.content !== essaiRegle.corps.content.trim();
  return `<h4>${esc(tr('settings.trial.on', { mr: `${x.mr.project} !${x.mr.iid}`, when: fmtDate(x.done_at) }))}</h4>
    ${perime ? `<p class="field-note rule-vide">${esc(tr('settings.trial.stale'))}</p>` : ''}
    <p><strong>${esc(bons.length ? tr('settings.trial.found', { n: bons.length, count: bons.length }) : tr('settings.trial.none'))}</strong></p>
    ${r.findings.length ? `<ul class="regles-essai-liste">${r.findings.map(ligne).join('')}</ul>` : ''}
    <p class="field-note${r.fires ? '' : ' rule-vide'}">${esc(declenche)}</p>
    <p class="field-note">${esc(tr('settings.trial.note'))}</p>`;
}

async function suivreEssaiRegle() {
  const tour = ++essaiRegle.tour;   // une fenêtre rouverte sur une autre règle : l'ancienne lecture s'arrête
  for (;;) {
    let d;
    try { d = await api(`/rules/trial${essaiRegle.ruleId ? `?rule=${essaiRegle.ruleId}` : ''}`); } catch (e) { d = { job: { status: 'error', message: e.message } }; }
    if (tour !== essaiRegle.tour || $('#ruleTrialModal').hidden) return;
    $('#ruleTrialResult').innerHTML = essaiRegleResultat(d);
    $('#ruleTrialGo').disabled = !!d.running;
    if (!d.running) return;
    await new Promise((r) => { setTimeout(r, 2000); });
  }
}

/* `corps` : les champs de la règle ; `ruleId` : nul pour le formulaire d'ajout. */
function ouvrirEssaiRegle(ruleId, corps) {
  if (!String(corps.content || '').trim()) { toast(tr('settings.trial.need-text'), true); return; }
  Object.assign(essaiRegle, { ruleId, corps });
  const box = $('#ruleTrialMrBox');
  box.innerHTML = comboHtml('rule-trial-mr', { ph: tr('settings.trial.mr-ph') });
  let liste = null;
  wireCombo(box, 'rule-trial-mr', async () => {
    liste = liste || (await api('/rules/trial/mrs')).map((m) => ({
      value: String(m.id), label: `${m.project} !${m.iid} — ${m.title}`, hint: tr(m.merged ? 'settings.trial.merged' : 'settings.trial.open'),
    }));
    return liste;
  });
  $('#ruleTrialRule').textContent = corps.content.trim();
  $('#ruleTrialResult').innerHTML = '';
  $('#ruleTrialGo').disabled = false;
  $('#ruleTrialModal').hidden = false;
  suivreEssaiRegle();
}

const fermerEssaiRegle = () => { $('#ruleTrialModal').hidden = true; };
$('#ruleTrialClose').addEventListener('click', fermerEssaiRegle);
fermerAuFond('#ruleTrialModal', fermerEssaiRegle);
$('#ruleTrialGo').addEventListener('click', async (e) => {
  const mr = Number(($('#ruleTrialMrBox .rule-trial-mr') || {}).value) || null;
  if (!mr) { toast(tr('settings.trial.need-mr'), true); return; }
  try {
    await busy(e.currentTarget, () => api('/rules/trial', { method: 'POST', body: { ...essaiRegle.corps, rule_id: essaiRegle.ruleId, mr_id: mr } }));
  } catch (err) { toast(explainError(err.message), true); return; }
  refreshStatus();
  await suivreEssaiRegle();
});
