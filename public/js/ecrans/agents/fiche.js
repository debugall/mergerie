'use strict';
/* LIRE UN AGENT SANS LE MODIFIER. Le relevé des gestes l'a montré : « Modifier » puis « Annuler », treize fois par jour,
   pour relire un rôle ou un périmètre. Un clic sur la carte (ou Entrée sur le nom) ouvre sa fiche ; « Modifier » y est. */
let ficheAgentId = null;

function ficheAgentHtml(a) {
  const liste = (json) => (jsonListe(json) || []).map((x) => (typeof x === 'string' ? x : x.name)).filter(Boolean);
  const texte = (t) => (t ? `<pre class="agent-fiche-texte">${esc(t)}</pre>` : '');
  const codes = (l) => l.map((x) => `<code>${esc(x)}</code>`).join(' ');
  const depots = a.scope_kind === 'all_repos' ? esc(tr('agents.f.scope-all'))
    : `<ul class="agent-fiche-depots">${a.repos.map((r) => `<li><code>${esc(r.project)}</code>${r.branch ? ` <span class="muted">${esc(r.branch)}</span>` : ''}</li>`).join('')}</ul>`;
  const sousAgents = a.subagents_json && a.subagents_json !== '{}' ? codes(Object.keys(jsonListe(a.subagents_json) || {})) : '';
  const lignes = [
    ['agents.f.description', esc(a.description || '')],
    ['agents.f.subject', a.is_domain ? texte(a.knowledge_prompt) : ''],
    ['agents.f.kind', esc(tr(a.kind === 'code' ? 'agents.f.kind-code' : 'agents.f.kind-explore'))],
    ['agents.f.scope', depots],
    ['agents.f.system', texte(a.system_prompt)],
    ['agents.f.template', a.prompt_template && a.prompt_template !== '{question}' ? texte(a.prompt_template) : ''],
    ['agents.f.model', esc(a.model || '')],
    ['agents.f.permission', esc(tr(`agents.permission.${a.permission_mode || 'acceptEdits'}`))],
    ['agents.fiche.allowed', codes(liste(a.allowed_tools_json))],
    ['agents.f.disallowed', codes(liste(a.disallowed_tools_json))],
    ['agents.f.max-turns', a.max_turns ? esc(String(a.max_turns)) : ''],
    ['agents.f.skills', codes(liste(a.skills_json))],
    ['agents.fiche.subagents', sousAgents],
    ['agents.f.output-kind', esc(tr(`agents.output.${a.output_kind || 'report'}`))],
    ['agents.f.schedule', esc(a.schedule_said || a.schedule || '')],
  ];
  return `<dl class="agent-fiche">${lignes.filter(([, v]) => v).map(([cle, v]) => `<dt>${esc(tr(cle))}</dt><dd>${v}</dd>`).join('')}</dl>`;
}
function ouvrirFicheAgent(a) {
  ficheAgentId = a.id;
  $('#agentFicheTitle').textContent = a.name;
  $('#agentFicheBody').innerHTML = ficheAgentHtml(a);
  $('#agentFicheModal').hidden = false;
}

onEl($('#agentList'), 'click', (e) => {
  const nom = e.target.closest('.agent-nom');
  const carte = e.target.closest('.agent-card[data-id]');
  // Tout ce qui a déjà son propre geste le garde ; sélectionner du texte n'ouvre rien.
  if (!carte || (!nom && e.target.closest('button, a, input, select, textarea, label, summary, details, pre'))) return;
  if (!nom && String(window.getSelection() || '')) return;
  const a = agentDe(carte.dataset.id);
  if (a) ouvrirFicheAgent(a);
});
onEl($('#agentFicheClose'), 'click', () => { $('#agentFicheModal').hidden = true; });
onEl($('#agentFicheEdit'), 'click', async () => {
  const a = agentDe(ficheAgentId);
  $('#agentFicheModal').hidden = true;
  if (a) await ouvrirAgentModal(a);
});
