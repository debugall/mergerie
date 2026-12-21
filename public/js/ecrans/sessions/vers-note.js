'use strict';
/* RANGER UN RETOUR DE L'IA DANS LES NOTES. Ce qu'on lit dans la vue d'un retour (la demande et la réponse, le même
   Markdown que « Copier ») part dans une nouvelle page, ou à la fin d'une page existante — l'ajout se fait côté
   serveur, d'un seul geste, pour ne rien écraser de ce qui s'y est écrit entre-temps. La page se choisit avec une
   recherche : il peut y en avoir des centaines. */

let notePageCree = null;   // la page qu'on vient de remplir, que « Ouvrir la page » ouvre

function noteMode() {
  const coche = document.querySelector('input[name="taskMdNoteMode"]:checked');
  return coche ? coche.value : 'new';
}

function ouvrirPanneauNote() {
  const box = $('#taskMdNote');
  box.hidden = false;
  $('#taskMdNoteDone').hidden = true;
  notePageCree = null;
  // La vue peut porter un suivi ou un plan à approuver ouvert : un seul formulaire à la fois.
  $('#taskMdFollow').hidden = true;
  $('#taskMdNoteTitle').value = ($('#taskMdTitle').textContent || '').trim().slice(0, 200);
  const zone = $('#taskMdNotePage');
  if (!zone.querySelector('.combo')) {
    zone.innerHTML = comboHtml('pass-note-page', { ph: tr('task.note.page-ph') });
    wireCombo(zone, 'pass-note-page', async () => ((await api('/notes')).pages || [])
      .map((p) => ({ value: p.id, label: p.title, hint: p.parent_id ? '↳' : '' })));
    // Chercher une page, c'est vouloir y ajouter : le choix suit.
    zone.querySelector('.cb-search').addEventListener('focus', () => {
      document.querySelector('input[name="taskMdNoteMode"][value="append"]').checked = true;
    });
  }
  (noteMode() === 'new' ? $('#taskMdNoteTitle') : zone.querySelector('.cb-search')).focus();
}

async function enregistrerDansNote(bouton) {
  if (!currentMd.trim()) { toast(tr('task.no-output'), true); return; }
  const ajout = noteMode() === 'append';
  const cible = Number(($('#taskMdNotePage .pass-note-page') || {}).value) || 0;
  if (ajout && !cible) { toast(tr('task.note.page-required'), true); $('#taskMdNotePage .cb-search').focus(); return; }
  try {
    const page = await busy(bouton, () => (ajout
      ? api(`/notes/${cible}/append`, { method: 'POST', body: { content: currentMd } })
      : api('/notes', { method: 'POST', body: { title: $('#taskMdNoteTitle').value, content: currentMd } })));
    notePageCree = page.id;
    const fait = $('#taskMdNoteDone');
    fait.innerHTML = `${svgIco('check')} <span>${esc(tr('task.note.saved', { title: page.title }))}</span>
      <button type="button" class="btn btn-sm" data-note-ouvrir>${svgIco('external')}${esc(tr('task.note.open'))}</button>`;
    fait.hidden = false;
    toast(tr('task.note.saved', { title: page.title }));
  } catch (e) { toast(explainError(e.message), true); }
}

$('#taskMdNoteToggle').addEventListener('click', () => {
  if ($('#taskMdNote').hidden) ouvrirPanneauNote();
  else $('#taskMdNote').hidden = true;
});
$('#taskMdNoteCancel').addEventListener('click', () => { $('#taskMdNote').hidden = true; });
$('#taskMdNoteSave').addEventListener('click', (e) => enregistrerDansNote(e.currentTarget));
$('#taskMdNoteTitle').addEventListener('focus', () => {
  document.querySelector('input[name="taskMdNoteMode"][value="new"]').checked = true;
});
$('#taskMdNoteDone').addEventListener('click', (e) => {
  if (!e.target.closest('[data-note-ouvrir]') || !notePageCree) return;
  $('#taskMdView').hidden = true;
  navTab('notes');
  showNotesSub('pages');
  openNotePage(notePageCree);
});
