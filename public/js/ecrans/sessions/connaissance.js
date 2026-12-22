'use strict';
/* « Connaissance de domaine à joindre » dans la fenêtre de session : la carte d'un agent de domaine part avec une
   session ORDINAIRE — push, vérificateur et « Planifier d'abord » inchangés —, ce que le champ Agent ne savait pas
   faire (il en faisait un run d'agent). Vide par défaut. Le chantier choisi la SUGGÈRE quand il a un agent : un
   bouton, jamais un ajout d'office. Codage, exploration et hors dépôt ; ni question libre, ni run d'agent (le run
   d'un agent de domaine a déjà sa connaissance). */
// @expose majVisibiliteConnaissance
let connaissancesCache = null;

async function connaissancesDispo() {
  try { connaissancesCache = (await api('/agents')).filter((a) => a.knowledge_prompt).map((a) => ({ uid: a.uid, name: a.name })); }
  catch { connaissancesCache = connaissancesCache || []; }
  return connaissancesCache;
}

function poserConnaissance(uid, name) {
  const box = $('#taskConnaissanceBox');
  if (!box) return;
  box.innerHTML = comboHtml('task-connaissance-uid', { value: uid || '', label: name || '', ph: tr('task.connaissance.ph') });
  wireCombo(box, 'task-connaissance-uid', async () => [
    { value: '', label: tr('task.connaissance.aucune') },
    ...(await connaissancesDispo()).map((a) => ({ value: a.uid, label: a.name })),
  ]);
  majSuggestionConnaissance();
}

/* À chaque ouverture : vide, ou la connaissance relue de la session éditée ou dupliquée (`t.knowledge_agent_uid`).
   Un agent absent de ce poste garde sa valeur, avec un libellé qui le dit. */
async function majChampConnaissance(t = null) {
  const uid = (t && t.knowledge_agent_uid) || '';
  if (!uid) poserConnaissance('', '');
  else {
    const a = (await connaissancesDispo()).find((x) => x.uid === uid);
    poserConnaissance(uid, a ? a.name : tr('task.connaissance.absente'));
  }
  majVisibiliteConnaissance();
}

// Masquée en question libre et pour un run d'agent (il a déjà la sienne).
function majVisibiliteConnaissance() {
  const row = $('#taskConnaissanceRow');
  if (!row) return;
  row.hidden = taskKind === 'ask' || !!agentChoisiDansModale();
  majSuggestionConnaissance();
}

const connaissanceChoisie = () => {
  const row = $('#taskConnaissanceRow');
  const h = $('#taskConnaissanceBox .task-connaissance-uid');
  return h && row && !row.hidden ? h.value : '';
};

/* LA SUGGESTION DU CHANTIER : son agent de domaine, proposé d'un clic tant qu'il n'est pas déjà joint. */
function majSuggestionConnaissance() {
  const el = $('#taskConnaissanceSuggestion');
  if (!el) return;
  const row = $('#taskConnaissanceRow');
  const w = (chantiersActifsCache || []).find((x) => x.uid === chantierChoisi());
  const a = w && w.agent;
  const h = $('#taskConnaissanceBox .task-connaissance-uid');
  if (!a || !row || row.hidden || (h && h.value === a.uid)) { el.hidden = true; el.innerHTML = ''; return; }
  el.innerHTML = `<span>${esc(tr('task.connaissance.suggestion', { chantier: w.name }))}</span>
    <button type="button" class="btn btn-sm" data-connaissance-suggeree="${esc(a.uid)}" data-nom="${esc(a.name)}">${svgIco('plus')}${esc(a.name)}</button>`;
  el.hidden = false;
}

document.addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('[data-connaissance-suggeree]');
  if (!b) return;
  poserConnaissance(b.dataset.connaissanceSuggeree, b.dataset.nom);
});
document.addEventListener('change', (e) => {
  if (e.target.closest && e.target.closest('#taskChantierCombo, #taskConnaissanceBox')) majSuggestionConnaissance();
});
