'use strict';
/* Le champ « Chantier » de la modale de session (`workspace.md` § 9) : facultatif, un combo avec recherche
   — il peut y avoir beaucoup de chantiers. Il pose un RATTACHEMENT MANUEL à l'enregistrement, ce qui
   couvre les sessions hors dépôt et sans ticket. Câblé dans les trois envois (codage, exploration, hors
   dépôt) : c'est `chantierChoisi()` que chacun lit. */
// @expose nouvelleSessionDansChantier
let chantierPreselection = null;   // { uid, name } posé par l'appelant avant `showTaskModal`
let chantiersActifsCache = null;

async function chantiersActifs() {
  try { chantiersActifsCache = await api('/workspaces/actifs'); } catch { chantiersActifsCache = chantiersActifsCache || []; }
  return chantiersActifsCache;
}

/* Rendu à chaque ouverture : la liste des chantiers actifs change, et la ligne reste cachée tant qu'il n'y en
   a aucun ou pour une question libre (rien à rattacher qui serve un objectif). */
async function majChampChantier() {
  const row = $('#taskChantierRow');
  if (!row) return;
  const pre = chantierPreselection;
  chantierPreselection = null;
  const liste = await chantiersActifs();
  row.hidden = taskKind === 'ask' || !liste.length;
  $('#taskChantierCombo').innerHTML = comboHtml('task-chantier-uid', {
    value: pre ? pre.uid : '', label: pre ? pre.name : '', ph: tr('chantier.champ.ph'),
  });
  wireCombo($('#taskChantierCombo'), 'task-chantier-uid', async () => [
    { value: '', label: tr('chantier.champ.aucun') },
    ...(await chantiersActifs()).map((w) => ({ value: w.uid, label: w.name })),
  ]);
}

const chantierChoisi = () => {
  const h = $('#taskChantierCombo .task-chantier-uid');
  return h && !$('#taskChantierRow').hidden ? h.value : '';
};

// L'édition reprend le premier chantier de la session, tel que la liste l'a calculé.
function preselectionnerChantierDe(t) {
  const w = t && (t.chantiers || [])[0];
  chantierPreselection = w ? { uid: w.uid, name: w.name } : null;
}

/* « Nouvelle session dans ce chantier », depuis sa page : la modale habituelle, le champ posé. */
async function nouvelleSessionDansChantier(uid, name, kind = 'code') {
  navTab('task');
  chantierPreselection = { uid, name };
  await openTaskModal(kind);
}
