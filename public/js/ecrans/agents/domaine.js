'use strict';
/* Agents de domaine : créer, relire, mettre à jour, le diff de lignes. */
// @expose agentFiltreSessions, ouvrirConnaissance
/* ==================== AGENTS DE DOMAINE : créer, relire, mettre à jour ====================
   Le cartographe est l'agent dont la SORTIE crée un autre agent. On lui donne un sujet ; il
   rend un document à structure imposée précédé d'un en-tête que Mergerie parse. La création
   est directe (l'agent créé n'a aucun effet tant qu'on ne le lance pas) ; la mise à jour, elle,
   attend une validation — c'est la seule sortie d'agent qui le fasse. */

let agentFiltreSessions = 0;
let knowledgeAgent = null;
let knowledgeVersion = null;
// Quelle lecture de la version est ouverte : le document, ou ses workflows. Gardée d'une version à l'autre.
let knowledgeVue = 'doc';
let knowledgeCarte = null; // la carte de la version affichée, pour l'export

async function ouvrirDomainModal() {
  await Promise.all([loadRepoOptions(), loadGroupeOptions()]);
  $('#domainSubject').value = '';
  $('#domainName').value = '';
  $('#domainWorkflows').checked = true;
  /* Une branche par dépôt, en combo à recherche ; vide = branche par défaut. Hors du `<label>` :
     un clic dans le combo ne doit pas cocher le dépôt. */
  $('#domainRepos').innerHTML = repoOptions.map((r) => `<div class="agent-repo-row" data-row data-repo="${r.id}" data-cherche="${esc(r.project.toLowerCase())}">
      <label class="inline-check"><input type="checkbox" class="dom-repo" value="${r.id}" /><span>${esc(r.project)}</span></label>
      ${comboHtml('dom-branch', { ph: tr('agents.f.branch-ph'), wrapClass: 'ag-branch-combo' })}</div>`).join('')
    + `<div class="muted" data-no-match hidden>${esc(tr('agents.skills.no-match'))}</div>`;
  wireCombo($('#domainRepos'), 'dom-branch', chargerBranchesAgent);
  viderBrancheCommune('domainRepos');
  $('#domainGroupChips').innerHTML = groupeChipsHtml('domaine');
  $('#domainModal').hidden = false;
  $('#domainName').focus();
}

onEl($('#btnNewDomainAgent'), 'click', ouvrirDomainModal);
/* LES PASTILLES DE GROUPE : un clic coche les dépôts du groupe qui ne le sont pas encore. Les cases restent libres
   ensuite (décocher un dépôt, choisir sa branche) : l'agent retient les DÉPÔTS cochés, pas le groupe. */
onEl($('#domainGroupChips'), 'click', (e) => {
  const b = e.target.closest('[data-groupe-chip]');
  if (!b) return;
  const membres = new Set(membresDuGroupe(b.dataset.groupeChip).map(Number));
  const aCocher = $$('#domainRepos .dom-repo').filter((c) => membres.has(Number(c.value)) && !c.checked);
  if (!aCocher.length) { toast(tr('ui.groupes.deja-la')); return; }
  // `change` : c'est lui que le résumé de la sélection écoute (core/selection.js).
  for (const c of aCocher) { c.checked = true; c.dispatchEvent(new Event('change', { bubbles: true })); }
});
/* CE QUI EST COCHÉ, AU-DESSUS DE LA LISTE. Cocher remontait le dépôt en tête : la ligne sautait sous le curseur et
   l'on perdait sa place à chaque case. La liste ne bouge plus ; le résumé montre la sélection (core/selection.js). */
selectionCochee($('#domainReposBox'), { ligne: '.agent-repo-row', coche: '.dom-repo' });
onEl($('#domainCancel'), 'click', () => { $('#domainModal').hidden = true; });
/* DEUX SORTIES : cartographier maintenant, ou créer l'agent et le cartographier plus tard depuis sa carte. Dans les
   deux cas on reste sur la liste, où l'agent — ou sa préparation — apparaît aussitôt. */
async function creerAgentDomaine(bouton, plusTard) {
  const subject = $('#domainSubject').value.trim();
  if (!subject) return;
  const repos = $$('#domainRepos .dom-repo:checked').map((c) => ({
    repo_id: Number(c.value), branch: c.closest('.agent-repo-row').querySelector('.dom-branch').value,
  }));
  try {
    await busy(bouton, () => api('/agents/domain', {
      method: 'POST',
      body: { subject, name: $('#domainName').value.trim(), repos, workflows: $('#domainWorkflows').checked, later: plusTard },
    }));
    $('#domainModal').hidden = true;
    toast(tr(plusTard ? 'agents.domain.created-later' : 'agents.domain.started'));
    await loadAgentList();
    refreshStatus();
  } catch (err) { toast(explainError(err.message), true); }
}
onEl($('#domainForm'), 'submit', (e) => { e.preventDefault(); creerAgentDomaine($('#domainStart'), false); });
onEl($('#domainLater'), 'click', (e) => { if ($('#domainForm').reportValidity()) creerAgentDomaine(e.currentTarget, true); });

async function ouvrirConnaissance(a, { pending = false } = {}) {
  knowledgeAgent = a;
  $('#knowledgeTitle').textContent = `${a.name} — ${tr('agents.knowledge.title')}`;
  const vs = await api(`/agents/${a.id}/knowledge`).catch(() => []);
  /* CHAQUE VERSION DIT CE QU'ELLE COÛTE À LIRE. Une carte part dans le prompt de chaque run :
     voir une v4 passer de huit à trente mille tokens est la seule façon de s'apercevoir
     qu'elle a enflé, et de décider de l'élaguer avant que chaque run le paie. */
  $('#knowledgeVersions').innerHTML = vs.map((v) => `<button type="button" class="knowledge-version" data-id="${v.version}">
      <strong>v${v.version}</strong> <span class="badge k-${esc(v.status)}">${esc(tr(`agents.knowledge.status.${v.status}`))}</span>
      <span class="muted">${esc(fmtDate(v.created_at))}</span>
      ${v.tokens ? `<span class="muted knowledge-tok">${esc(tr('agents.card.tokens', { n: fmtMilliers(v.tokens) }))}</span>` : ''}
      ${v.unverified ? `<span class="badge k-warn">${esc(tr('agents.card.unverified', { n: v.unverified, count: v.unverified }))}</span>` : ''}
      ${v.workflows ? `<span class="badge">${esc(tr('agents.wf.badge', { n: v.workflows.workflows, count: v.workflows.workflows }))}</span>` : ''}
    </button>`).join('') || `<div class="muted">${esc(tr('agents.knowledge.none'))}</div>`;
  const choisie = pending ? (vs.find((v) => v.status === 'pending') || vs[0]) : (vs.find((v) => v.status === 'active') || vs[0]);
  connaissancePleinEcran(false);   // chaque ouverture repart à la taille normale
  $('#knowledgeModal').hidden = false;
  if (choisie) await montrerVersion(choisie.version);
}

async function montrerVersion(n) {
  knowledgeVersion = n;
  $$('#knowledgeVersions .knowledge-version').forEach((b) => b.classList.toggle('active', Number(b.dataset.id) === Number(n)));
  const v = await api(`/agents/${knowledgeAgent.id}/knowledge/${n}`);
  const html = mdToHtml(v.content || '', IA);
  $('#knowledgeBody').innerHTML = html;
  // Un cartographe dessine ses flux en ```mermaid : sans ce rendu, on lisait la source du diagramme.
  if (html.includes('data-mermaid')) planifierMermaid(0);
  knowledgeCarte = v.carte && (v.carte.workflows || []).length ? v.carte : null;
  afficherCarteWorkflows(v.carte);
  const nWf = v.carte ? (v.carte.workflows || []).length : 0;
  $('#knowledgeWfN').textContent = String(nWf);
  $('#knowledgeWfN').hidden = !nWf;
  $('#knowledgeDrawWf').hidden = !!nWf;
  choisirVueConnaissance(knowledgeVue);
  $('#knowledgeEdit').hidden = true;
  $('#knowledgeEdit').value = v.content || '';
  $('#knowledgeSave').hidden = true;
  $('#knowledgeValidate').hidden = v.status !== 'pending';
  $('#knowledgeExportSkill').hidden = v.status === 'pending';   // rien ne sort avant d'avoir été relu
  const box = $('#knowledgeDiff');
  box.hidden = v.status !== 'pending';
  if (v.status === 'pending') {
    const active = await api(`/agents/${knowledgeAgent.id}/knowledge`).then((l) => l.find((x) => x.status === 'active'));
    const avant = active ? (await api(`/agents/${knowledgeAgent.id}/knowledge/${active.version}`)).content : '';
    box.innerHTML = `<p class="muted">${esc(v.diff_summary || '')}</p>${diffLignesHtml(avant, v.content || '')}`;
  }
}

function choisirVueConnaissance(vue) {
  knowledgeVue = vue === 'wf' ? 'wf' : 'doc';
  $$('#knowledgeVue button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.vue === knowledgeVue)));
  $('#knowledgeBody').hidden = knowledgeVue !== 'doc';
  $('#knowledgeWf').hidden = knowledgeVue !== 'wf';
  // L'export est celui de l'onglet Workflows : visible là, et seulement s'il y a une carte.
  $('#knowledgeExportWf').hidden = knowledgeVue !== 'wf' || !knowledgeCarte;
}
onEl($('#knowledgeExportWf'), 'click', (e) => busy(e.currentTarget, async () => {
  if (!knowledgeCarte) return;
  try {
    const nom = await exporterCarteWorkflows(knowledgeCarte, { agent: knowledgeAgent.name, version: knowledgeVersion });
    toast(tr('agents.wf.exported', { file: nom }));
  } catch (err) { toast(explainError(err.message), true); }
}));
onEl($('#knowledgeVue'), 'click', (e) => {
  const b = e.target.closest('button[data-vue]');
  if (b) choisirVueConnaissance(b.dataset.vue);
});
/* « Dessiner les workflows » : une mise à jour de la connaissance qui DEMANDE la carte. Elle
   arrive comme toute mise à jour, en version « à valider » — la version en service ne bouge pas. */
onEl($('#knowledgeDrawWf'), 'click', (e) => busy(e.currentTarget, async () => {
  try {
    await api(`/agents/${knowledgeAgent.id}/knowledge/refresh`, { method: 'POST', body: { workflows: true } });
    toast(tr('agents.wf.started'));
    $('#knowledgeModal').hidden = true;
    await loadAgentList();
  } catch (err) { toast(explainError(err.message), true); }
}));

/* Un diff de LIGNES, calculé ici : la plus longue sous-séquence commune, puis ce qui reste de
   part et d'autre. Une carte fait deux pages — pas la peine de charger une bibliothèque. */
function diffLignesHtml(avant, apres) {
  const a = String(avant || '').split('\n');
  const b = String(apres || '').split('\n');
  const n = a.length; const m = b.length;
  const L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    }
  }
  const out = [];
  let i = 0; let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.push(['=', a[i]]); i += 1; j += 1; }
    else if (L[i + 1][j] >= L[i][j + 1]) { out.push(['-', a[i]]); i += 1; }
    else { out.push(['+', b[j]]); j += 1; }
  }
  while (i < n) { out.push(['-', a[i]]); i += 1; }
  while (j < m) { out.push(['+', b[j]]); j += 1; }
  return out.map(([signe, texte]) => {
    const cls = signe === '+' ? 'diff-add' : (signe === '-' ? 'diff-del' : '');
    return `<div class="diff-line ${cls}">${esc(signe === '=' ? '  ' : `${signe} `)}${esc(texte)}</div>`;
  }).join('');
}

onEl($('#knowledgeClose'), 'click', () => { $('#knowledgeModal').hidden = true; });

/* PLEIN ÉCRAN de la connaissance : la fenêtre perd sa marge et ses plafonds de hauteur, le document (ou les
   workflows, ou le diff) prend toute la place. Échap en sort AVANT de fermer la fenêtre. */
const connaissanceEnPlein = () => !!$('#knowledgeModal > .modal-box.knowledge-plein');
function connaissancePleinEcran(plein) {
  const boite = $('#knowledgeModal > .modal-box');
  const b = $('#knowledgeFullscreen');
  if (!boite || !b) return;
  boite.classList.toggle('knowledge-plein', plein);
  const lib = tr(plein ? 'agents.knowledge.fullscreen-exit' : 'agents.knowledge.fullscreen');
  b.title = lib;
  b.setAttribute('aria-label', lib);
  b.setAttribute('aria-pressed', plein ? 'true' : 'false');
  b.innerHTML = `<svg class="ico ico-sm"><use href="#i-${plein ? 'shrink' : 'expand'}"/></svg>`;
  window.dispatchEvent(new Event('resize'));   // les diagrammes de workflows se recadrent
}
onEl($('#knowledgeFullscreen'), 'click', () => connaissancePleinEcran(!connaissanceEnPlein()));
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || $('#knowledgeModal').hidden || !connaissanceEnPlein()) return;
  if ($$('.modal').filter((m) => !m.hidden).pop() !== $('#knowledgeModal')) return;   // une fenêtre par-dessus : c'est elle qu'Échap ferme
  e.preventDefault();
  e.stopImmediatePropagation();
  connaissancePleinEcran(false);
});
onEl($('#knowledgeVersions'), 'click', (e) => {
  const b = e.target.closest('.knowledge-version');
  if (b) montrerVersion(Number(b.dataset.id));
});
onEl($('#knowledgeEditBtn'), 'click', () => {
  choisirVueConnaissance('doc');
  $('#knowledgeBody').hidden = true;
  $('#knowledgeEdit').hidden = false;
  $('#knowledgeSave').hidden = false;
  $('#knowledgeEdit').focus();
});
onEl($('#knowledgeSave'), 'click', (e) => busy(e.currentTarget, async () => {
  try {
    await api(`/agents/${knowledgeAgent.id}/knowledge`, { method: 'PUT', body: { content: $('#knowledgeEdit').value } });
    toast(tr('agents.knowledge.saved'));
    await ouvrirConnaissance(knowledgeAgent);
    await loadAgentList();
  } catch (err) { toast(explainError(err.message), true); }
}));
onEl($('#knowledgeValidate'), 'click', (e) => busy(e.currentTarget, async () => {
  try {
    await api(`/agents/${knowledgeAgent.id}/knowledge/${knowledgeVersion}/activate`, { method: 'POST' });
    toast(tr('agents.knowledge.activated'));
    await ouvrirConnaissance(knowledgeAgent);
    await loadAgentList();
  } catch (err) { toast(explainError(err.message), true); }
}));
onEl($('#knowledgePublish'), 'click', (e) => busy(e.currentTarget, async () => {
  try { await api(`/agents/${knowledgeAgent.id}/knowledge/publish`, { method: 'POST' }); toast(tr('agents.knowledge.published')); }
  catch (err) { toast(explainError(err.message), true); }
}));

