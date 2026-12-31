'use strict';
/* Autocomplétion « / », « @ » et « && » dans une demande. */
/* ---------- Autocomplétion « / », « @ » et « && » dans une demande ----------
   Retrouver le nom exact d'un skill se faisait au `ls` dans le dossier de chaque outil. Le menu
   réutilise `.combo-options` et `placerMenu` : même apparence, même comportement au clavier
   que les combos du reste de l'outil. Rien ne s'insère sans une sélection EXPLICITE — un
   menu qui complète tout seul écrirait dans la demande de qui tapait juste un slash. */
let acMenu = null;
let acCible = null;
let acDebut = -1;
let acIndex = 0;
let acOptions = [];

function acFermer() {
  if (acMenu) acMenu.hidden = true;
  acCible = null; acDebut = -1; acOptions = []; acIndex = 0;
}

function acBoite() {
  if (!acMenu) {
    acMenu = document.createElement('div');
    acMenu.className = 'combo-options ac-menu';
    acMenu.hidden = true;
    document.body.appendChild(acMenu);
    acMenu.addEventListener('mousedown', (e) => {
      const o = e.target.closest('.combo-opt[data-v]');
      if (!o) return;
      e.preventDefault();
      acInserer(o.dataset.v);
    });
  }
  return acMenu;
}

function acRendre() {
  const box = acBoite();
  box.innerHTML = acOptions.map((o, i) => `<div class="combo-opt${i === acIndex ? ' is-sel' : ''}" data-v="${esc(o.insert)}">${esc(o.label)}${o.hint ? ` <span class="muted">${esc(o.hint)}</span>` : ''}</div>`).join('');
  box.hidden = !acOptions.length;
  if (acOptions.length && acCible) placerMenu(acCible, box);
}

function acInserer(texte) {
  if (!acCible || acDebut < 0) return acFermer();
  const el = acCible;
  const avant = el.value.slice(0, acDebut);
  const apres = el.value.slice(el.selectionStart);
  el.value = avant + texte + apres;
  const pos = (avant + texte).length;
  el.setSelectionRange(pos, pos);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  acFermer();
  el.focus();
}

/* Le jeton en cours de frappe : « / » ou « @ » en début de ligne ou après une espace, suivi
   de ce qui a été tapé depuis. Ailleurs (au milieu d'un chemin, d'une adresse), il n'y a rien
   à compléter — et un menu qui s'ouvrirait sur `src/app.js` serait insupportable. */
function acJeton(el) {
  const pos = el.selectionStart;
  const avant = el.value.slice(0, pos);
  const m = avant.match(/(^|[\s(])(&&|[/@])([\w./-]*)$/);
  if (!m) return null;
  return { signe: m[2], debut: pos - m[3].length - m[2].length, q: m[3].toLowerCase() };
}

/* CE QUE LA SESSION DE CE CHAMP CONNAÎT : ses dépôts et son outil. Une carte dit quelle session (`pour`), la modale dit ce
   qui y est choisi. Gardé dix secondes ; au-delà, on montre ce qu'on a et on relit derrière. */
let acListe = { cle: null, a: 0, items: null };
function acQuestion(el) {
  const form = el.closest('.followup');
  if (el.id === 'taskPrompt') {
    const repos = taskKind === 'code' || taskKind === 'explore' ? readTargetRows().map((x) => x.repo_id).filter(Boolean) : [];
    const cli = taskKind === 'ask' ? '' : (($('#taskCli') || {}).value || '');
    return `repos=${repos.join(',')}&cli=${encodeURIComponent(cli)}`;
  }
  if (!form) return '';
  if (form.dataset.qfollowform) return 'pour=ask';
  const local = form.dataset.lfollowform;
  if (local) {
    const s = local[0] === 'd' ? localTasks.find((x) => (x.dirs || []).some((d) => `d${d.id}` === local)) : { id: local };
    return s ? `pour=local-${s.id}` : '';
  }
  const carte = form.closest('[data-task]');
  return carte ? `pour=task-${carte.dataset.task}` : '';
}
function acSkills(el) {
  const cle = acQuestion(el);
  const memes = acListe.cle === cle;
  if (!memes || Date.now() - acListe.a > 10000) {
    acListe = { cle, a: Date.now(), items: memes ? acListe.items : null };
    api(`/skills?${cle}`).then((d) => d.items || [], () => []).then((items) => {
      if (acListe.cle !== cle) return;
      const premiere = !acListe.items;
      acListe.items = items;
      if (premiere && document.activeElement === el) acMaj(el);
    });
  }
  return acListe.items;
}

function acMaj(el) {
  const j = acJeton(el);
  if (!j) return acFermer();
  /* « &&dépôt » (sessions/jetons-depots.js) : le menu ne s'ouvre que si le nom hésite entre
     PLUSIEURS dépôts — un seul, la ligne se pose toute seule ; moins de quatre lettres, rien. */
  if (j.signe === '&&') {
    // Hors dépôt, les noms sont ceux des projets du répertoire local choisi.
    const depots = el.id !== 'taskPrompt' ? [] : (taskKind === 'local' ? projetsLocauxPourJeton(j.q) : depotsPourJeton(j.q));
    if (depots.length < 2) return acFermer();
    acOptions = depots.slice(0, 20).map((r) => ({ label: `&&${r.project}`, hint: '', insert: `&&${r.project} ` }));
    acCible = el; acDebut = j.debut; acIndex = 0;
    acRendre();
    return;
  }
  const items = acSkills(el);
  if (!items) return acFermer();     // en lecture : `acSkills` rappellera
  const source = j.signe === '/'
    // Tous les outils : celui que la session ne charge pas elle-même, le serveur en recopie le texte.
    // `user-invocable: false` interdit le `/nom` : le proposer serait proposer une commande que le CLI refusera.
    ? items.filter((x) => x.kind === 'skill' && x.userInvocable)
    : items.filter((x) => x.kind === 'agent' && x.mention);
  acOptions = source
    .filter((x) => x.name.toLowerCase().includes(j.q))
    .slice(0, 20)
    .map((x) => ({
      label: (j.signe === '/' ? '/' : '@') + x.name,
      hint: x.source === 'user' ? tr('agents.skills.source-user') : (x.project || ''),
      insert: `${j.signe === '/' ? `/${x.name}` : x.mention} `,
    }));
  if (!acOptions.length) return acFermer();
  acCible = el; acDebut = j.debut; acIndex = 0;
  acRendre();
}

/* CE QUI DÉCIDE EST LE MENU À L'ÉCRAN, PAS LE FOCUS.
   Échap était intercepté à la condition que la frappe vienne du champ qui avait ouvert le
   menu. Il suffisait alors que le focus glisse un instant — un rendu de liste, un
   repositionnement — pour que le menu reste affiché et qu'Échap tombe sur le gestionnaire
   global : la fenêtre se fermait, et la demande à moitié écrite partait avec elle. Tant qu'un
   menu est SOUS LES YEUX, Échap le ferme, lui et rien d'autre. Les flèches et Entrée, qui
   écrivent dans le champ, exigent en revanche que la frappe en vienne bien. */
function acTouche(e) {
  if (!acMenu || acMenu.hidden || !acOptions.length) return;
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); acFermer(); return; }
  if (e.target !== acCible) return;
  if (e.key === 'ArrowDown') { e.preventDefault(); acIndex = (acIndex + 1) % acOptions.length; acRendre(); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); acIndex = (acIndex - 1 + acOptions.length) % acOptions.length; acRendre(); }
  else if (e.key === 'Enter') { e.preventDefault(); acInserer(acOptions[acIndex].insert); }
}

document.addEventListener('input', (e) => {
  if (e.target.matches && e.target.matches('#taskPrompt, .followup-text')) acMaj(e.target);
});
document.addEventListener('keydown', acTouche, true);
/* Le délai laisse au clic sur une option le temps d'arriver — et s'il a RENDU le focus au
   champ entre-temps, on ne ferme pas : le menu qu'on vient de rouvrir disparaîtrait tout seul.
   Même règle que les combos de l'outil, pour la même raison. */
document.addEventListener('focusout', (e) => {
  const el = e.target;
  if (!el.matches || !el.matches('#taskPrompt, .followup-text')) return;
  setTimeout(() => { if (document.activeElement !== el) acFermer(); }, 150);
});

