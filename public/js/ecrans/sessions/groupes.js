'use strict';
/* Les groupes repliables de la fenêtre de session : ce qu'ils disent une fois repliés, quand ils s'effacent. */
/* ============ Les groupes de la fenêtre de session ============
   « Comment l'IA travaille », « Une fois le code écrit », « Quand et avec quoi » : trois `<details>` de
   `html/modales/sessions.html`. Les lignes qu'ils contiennent sont montrées ou masquées ailleurs, saveur par
   saveur (`hidden`) ; ce fichier ne fait que LIRE le résultat :
   — un groupe sans ligne visible disparaît (une exploration n'a rien « une fois le code écrit ») ;
   — un groupe d'une seule ligne la montre nue, sans titre à replier (la question libre) ;
   — replié, il résume ce qu'il porte — « Planifier d'abord · Auto-push » — : rien de coché n'est hors de vue ;
   — le choix de replier est retenu sur ce navigateur. Ouvert par défaut : un champ qu'on ne voit pas s'oublie. */
const GROUPES_CLE = 'mergerie_session_groupes';
/* Les groupes repliés, par leur id. Un tableau et non un ensemble : trois entrées au plus. */
let groupesReplies = (() => {
  try { return JSON.parse(localStorage.getItem(GROUPES_CLE) || '[]').map(String); } catch { return []; }
})();
const groupesSession = () => $$('#taskForm details.task-groupe');

// Les lignes d'un groupe : ses enfants, en traversant les deux enveloppes qui se masquent d'un bloc.
function lignesDeGroupe(g) {
  const out = [];
  const marche = (parent) => {
    for (const el of parent.children) {
      if (el.tagName === 'SUMMARY' || el.hidden) continue;
      if (el.id === 'codeOnlyFields' || el.id === 'taskCodeChecks') { marche(el); continue; }
      out.push(el);
    }
  };
  marche(g);
  return out;
}

const groupeCourt = (texte) => {
  const t = String(texte || '').replace(/\s+/g, ' ').trim().split(/ : | \(| — /)[0].replace(/^…\s*/, '').trim();
  return t.length > 42 ? `${t.slice(0, 40).trimEnd()}…` : t;
};

// Ce que le groupe porte : les cases cochées, les listes choisies, une date posée — dans l'ordre de l'écran.
function resumeDeGroupe(lignes) {
  const dits = [];
  for (const ligne of lignes) {
    for (const champ of [ligne, ...ligne.querySelectorAll('input, select')]) {
      if (!champ.matches('input, select') || champ.closest('[hidden]')) continue;
      const etiquette = champ.closest('label');
      const nom = etiquette ? groupeCourt((etiquette.querySelector('span') || etiquette).textContent) : '';
      if (champ.type === 'checkbox' || champ.type === 'radio') { if (champ.checked && nom) dits.push(nom); }
      else if (champ.tagName === 'SELECT') { if (champ.value && champ.selectedOptions[0]) dits.push(groupeCourt(champ.selectedOptions[0].textContent)); }
      else if (champ.type === 'date' && champ.value) dits.push(`${nom} ${fmtDate(champ.value)}`.trim());
    }
  }
  const uniques = [...new Set(dits)];
  return uniques.length > 4 ? `${uniques.slice(0, 4).join(' · ')} · +${uniques.length - 4}` : uniques.join(' · ');
}

let groupesPrevu = false;
function majGroupesSession() {
  groupesPrevu = false;
  if ($('#taskModal').hidden) return;
  for (const g of groupesSession()) {
    const lignes = lignesDeGroupe(g);
    if (g.hidden !== !lignes.length) g.hidden = !lignes.length;
    const nu = lignes.length === 1;
    if (g.classList.contains('task-groupe-nu') !== nu) g.classList.toggle('task-groupe-nu', nu);
    const ouvert = nu || !groupesReplies.includes(g.id);
    if (g.open !== ouvert) g.open = ouvert;
    const resume = g.querySelector('.task-groupe-resume');
    const texte = ouvert ? '' : (resumeDeGroupe(lignes) || tr('task.group.rien'));
    if (resume.textContent !== texte) resume.textContent = texte;
  }
}
function prevoirGroupesSession() {
  if (groupesPrevu) return;
  groupesPrevu = true;
  requestAnimationFrame(majGroupesSession);
}

// Replier ou rouvrir à la main : retenu sur ce navigateur.
for (const g of groupesSession()) {
  g.querySelector('summary').addEventListener('click', () => {
    // Le clic bascule APRÈS cet écouteur : l'état à venir est l'inverse de l'actuel.
    groupesReplies = groupesReplies.filter((id) => id !== g.id);
    if (g.open) groupesReplies.push(g.id);
    try { localStorage.setItem(GROUPES_CLE, JSON.stringify(groupesReplies)); } catch { /* stockage indisponible */ }
    prevoirGroupesSession();
  });
}
/* Tout ce qui change la réponse : une ligne montrée ou masquée (la saveur, la source, un réglage), une liste
   remplie après coup, une case cochée, l'ouverture de la fenêtre. */
new MutationObserver(prevoirGroupesSession).observe($('#taskModal'), { attributes: true, attributeFilter: ['hidden'], subtree: true, childList: true });
$('#taskForm').addEventListener('change', prevoirGroupesSession);
$('#taskForm').addEventListener('input', prevoirGroupesSession);
