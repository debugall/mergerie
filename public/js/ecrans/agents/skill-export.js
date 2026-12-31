'use strict';
/* « Exporter en skill » : la connaissance d'un agent de domaine pour qui n'a pas Mergerie. On VOIT ce qui part — chaque
   fichier, et les secrets repérés — avant de télécharger. */
let skillSource = null;    // { agentId, version }
let skillFichier = 0;      // le fichier montré dans l'aperçu
let skillApercu = null;
let skillSeq = 0;

const skillCorps = () => ({
  name: $('#skillName').value, description: $('#skillDescription').value,
  notes: $('#skillNotes').checked, workflows: $('#skillWorkflows').checked,
});
const skillRoute = () => `/agents/${skillSource.agentId}/knowledge/${skillSource.version}/skill`;

async function ouvrirSkillExport(agentId, version) {
  skillSource = { agentId, version };
  skillFichier = 0;
  $('#skillNotes').checked = false;       // jamais par défaut : elles sont écrites pour l'équipe
  $('#skillWorkflows').checked = true;
  skillSeq += 1;
  const d = await api(`${skillRoute()}/preview`, { method: 'POST', body: {} });
  $('#skillName').value = d.nom;
  $('#skillDescription').value = d.description;
  $('#skillNotesRow').hidden = !d.notes;
  $('#skillWorkflowsRow').hidden = !d.workflows;
  montrerSkill(d);
  $('#skillModal').hidden = false;
}

function montrerSkill(d) {
  skillApercu = d;
  $('#skillErr').hidden = true;
  $('#skillDownload').disabled = false;
  if (skillFichier >= d.fichiers.length) skillFichier = 0;
  $('#skillFiles').innerHTML = d.fichiers.map((f, i) => `<button type="button" class="btn btn-sm" data-skill-file="${i}" aria-pressed="${i === skillFichier}">${esc(f.nom.split('/').slice(1).join('/'))}</button>`).join('');
  $('#skillPreview').textContent = d.fichiers[skillFichier].texte;
  $('#skillCoupe').hidden = !d.coupe;
  const reste = d.mentions || [];
  $('#skillMentions').hidden = !reste.length;
  $('#skillMentions').textContent = reste.length ? tr('agents.skill.mentions', {
    n: reste.length, count: reste.length,
    where: reste.slice(0, 5).map((m) => `${m.fichier.split('/').slice(1).join('/')}:${m.ligne}`).join(', ') + (reste.length > 5 ? '…' : ''),
  }) : '';
  const box = $('#skillAlerts');
  box.hidden = !d.alertes.length;
  box.innerHTML = d.alertes.length ? `<strong>${esc(tr('agents.skill.secrets', { n: d.alertes.length, count: d.alertes.length }))}</strong>
    <ul>${d.alertes.map((a) => `<li><code>${esc(a.fichier.split('/').slice(1).join('/'))}:${a.ligne}</code> — ${esc(a.type)} <code>${esc(a.extrait)}</code></li>`).join('')}</ul>` : '';
}

/* L'aperçu suit la saisie ; la dernière demande gagne. Un nom vide se dit ici, et bloque le téléchargement. */
async function rafraichirSkill() {
  const mon = ++skillSeq;
  try {
    const d = await api(`${skillRoute()}/preview`, { method: 'POST', body: skillCorps() });
    if (mon === skillSeq) montrerSkill(d);
  } catch (err) {
    if (mon !== skillSeq) return;
    $('#skillErr').textContent = explainError(err.message);
    $('#skillErr').hidden = false;
    $('#skillDownload').disabled = true;
  }
}
const rafraichirSkillBientot = debounce(rafraichirSkill, 300);
onEl($('#skillForm'), 'input', () => { $('#skillDownload').disabled = true; rafraichirSkillBientot(); });
onEl($('#skillFiles'), 'click', (e) => {
  const b = e.target.closest('[data-skill-file]');
  if (!b) return;
  skillFichier = Number(b.dataset.skillFile);
  montrerSkill(skillApercu);
  $('#skillPreview').scrollTop = 0;
});
onEl($('#skillCancel'), 'click', () => { $('#skillModal').hidden = true; });
onEl($('#skillForm'), 'submit', async (e) => {
  e.preventDefault();
  if (!skillApercu || $('#skillDownload').disabled) return;
  if (skillApercu.alertes.length && !await confirmDialog({
    title: tr('agents.skill.secrets-confirm-title'), text: tr('agents.skill.secrets-confirm'), confirmLabel: tr('agents.skill.download-anyway'),
  })) return;
  await busy($('#skillDownload'), async () => {
    try {
      const res = await fetch(`/api${skillRoute()}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(skillCorps()) });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))).error) || res.statusText);
      const nom = `${skillApercu.nom}.zip`;
      telecharger(await res.blob(), nom);
      $('#skillModal').hidden = true;
      toast(tr('agents.skill.done', { file: nom }));
    } catch (err) { toast(explainError(err.message), true); }
  });
});
onEl($('#knowledgeExportSkill'), 'click', (e) => busy(e.currentTarget, async () => {
  try { await ouvrirSkillExport(knowledgeAgent.id, knowledgeVersion); } catch (err) { toast(explainError(err.message), true); }
}));
