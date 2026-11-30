'use strict';
/* LES GESTES SUR LE CANEVAS (pipeline.md, « Éditeur », « Déplacer un nœud, ranger ») : glisser un nœud d'une
   case à l'autre (la case visée s'allume ; sur une case occupée ou sur un couloir, une ligne ou une colonne
   s'insère — `plGrillePoser`), tirer une flèche d'un point de sortie, déplacer et zoomer la vue, la barre
   d'outils, et le clavier : Suppr, Ctrl+Z / Ctrl+Maj+Z, Ctrl+D, Ctrl+C / Ctrl+V, les flèches qui déplacent
   le nœud sélectionné. Tout ce que fait la souris reste faisable depuis le panneau (« Ensuite → »). */

const PLED_SEUIL_GLISSE = 5;      // en pixels d'écran : en dessous, c'est un clic

/* La case ou le couloir sous un point du plan : la cible à donner à `plGrillePoser`, et son rectangle. */
function plEdCibleA(ed, x, y) {
  const r = ed.route;
  if (!r.colonnes.length) return { cible: { col: 0, lig: 0 }, rect: { x: 0, y: 0, w: PLED_LARGEUR_BOITE, h: 58 } };
  const dans = (bandes, v, taille) => bandes.findIndex((b) => v >= b[taille === 'w' ? 'x' : 'y'] && v <= b[taille === 'w' ? 'x' : 'y'] + b[taille]);
  const avant = (bandes, v, taille) => bandes.filter((b) => b[taille === 'w' ? 'x' : 'y'] + b[taille] < v).length;
  const col = dans(r.colonnes, x, 'w'), lig = dans(r.lignes, y, 'h');
  if (col >= 0 && lig >= 0) return { cible: { col, lig }, rect: { x: r.colonnes[col].x, y: r.lignes[lig].y, w: r.colonnes[col].w, h: r.lignes[lig].h } };
  if (col < 0) {
    const k = avant(r.colonnes, x, 'w'), c = r.couloirsV[k];
    const l = lig >= 0 ? lig : Math.min(avant(r.lignes, y, 'h'), r.lignes.length - 1);
    return { cible: { couloir: 'col', index: k, lig: l }, rect: { x: c.x + c.w / 2 - 3, y: 0, w: 6, h: r.hauteur } };
  }
  const k = avant(r.lignes, y, 'h'), c = r.couloirsH[k];
  return { cible: { couloir: 'lig', index: k, col }, rect: { x: 0, y: c.y + c.h / 2 - 3, w: r.largeur, h: 6 } };
}
function plEdMontrerCible(ed, rect) {
  const el = ed.els.cible;
  el.hidden = !rect;
  if (rect) Object.assign(el.style, { left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.w}px`, height: `${rect.h}px` });
}

/* Glisser un nœud. Sans mouvement, c'est un clic : la sélection (Maj ou Ctrl : en plus). */
function plEdGlisserNoeud(ed, ev, cle) {
  const depart = { x: ev.clientX, y: ev.clientY };
  const boite = ed.boite(cle);
  const mobile = ed.editable && !ed.verrouilles.has(cle);
  let glisse = false, visee = null, simples = null;
  const traces = ed.route.traces.filter((t) => t.de === cle || t.vers === cle);
  const bouger = (e) => {
    const dx = e.clientX - depart.x, dy = e.clientY - depart.y;
    if (!glisse) {
      if (!mobile || Math.hypot(dx, dy) < PLED_SEUIL_GLISSE) return;
      glisse = true; ed.geste = 'noeud';
      ed.els.zone.classList.add('pl-glissement');
      boite.setAttribute('data-glisse', '1');
      for (const t of traces) for (const g of $$('.pl-fl, .pl-etiq', ed.els.svg)) if (g.dataset.id === String(t.id) || g.dataset.etiq === String(t.id)) g.setAttribute('data-flottante', '1');
      simples = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      simples.setAttribute('class', 'pl-fl-simples');
      ed.els.svg.appendChild(simples);
    }
    const px = dx / ed.vue.z, py = dy / ed.vue.z;
    boite.style.transform = `translate(${px}px, ${py}px)`;
    // Pendant le glissement, les flèches du nœud suivent en trait simple : pas de routage, pour rester fluide.
    simples.setAttribute('d', traces.map((t) => {
      const a = t.points[0], b = t.points[t.points.length - 1];
      const ax = a[0] + (t.de === cle ? px : 0), ay = a[1] + (t.de === cle ? py : 0);
      const bx = b[0] + (t.vers === cle ? px : 0), by = b[1] + (t.vers === cle ? py : 0);
      return `M${ax} ${ay} L${bx} ${by}`;
    }).join(' '));
    const p = ed.versPlan(e.clientX, e.clientY);
    visee = plEdCibleA(ed, p.x, p.y);
    plEdMontrerCible(ed, visee.rect);
  };
  const finir = (e) => {
    window.removeEventListener('pointermove', bouger);
    window.removeEventListener('pointerup', finir);
    window.removeEventListener('pointercancel', finir);
    if (!glisse) {
      ed.selectionner({ genre: 'noeud', cle }, { ajouter: ev.shiftKey || ev.ctrlKey || ev.metaKey });
      const b = ed.boite(cle);
      if (b) b.focus({ preventScroll: true });
      return;
    }
    ed.geste = null;
    ed.els.zone.classList.remove('pl-glissement');
    plEdMontrerCible(ed, null);
    const n = plEdNoeud(ed, cle);
    const meme = visee && !visee.cible.couloir && n && visee.cible.col === n.col && visee.cible.lig === n.lig;
    if (e.type !== 'pointerup' || !visee || meme) { ed.rendre(); return; }
    ed.auto = false;
    ed.changer(() => plEdPoser(ed, cle, visee.cible), { panneau: false });
    ed.selectionner({ genre: 'noeud', cle });
  };
  window.addEventListener('pointermove', bouger);
  window.addEventListener('pointerup', finir);
  window.addEventListener('pointercancel', finir);
}

/* Déplacer la vue en glissant le fond ; un simple clic sur le fond vide la sélection. */
function plEdGlisserVue(ed, ev) {
  const depart = { x: ev.clientX, y: ev.clientY, vx: ed.vue.x, vy: ed.vue.y };
  let bouge = false;
  const bouger = (e) => {
    const dx = e.clientX - depart.x, dy = e.clientY - depart.y;
    if (!bouge && Math.hypot(dx, dy) < PLED_SEUIL_GLISSE) return;
    bouge = true; ed.geste = 'vue';
    ed.els.zone.classList.add('pl-deplace');
    ed.vue.x = depart.vx + dx; ed.vue.y = depart.vy + dy;
    ed.vueManuelle = true;
    ed.appliquerVue();
  };
  const finir = () => {
    window.removeEventListener('pointermove', bouger);
    window.removeEventListener('pointerup', finir);
    window.removeEventListener('pointercancel', finir);
    ed.geste = null;
    ed.els.zone.classList.remove('pl-deplace');
    if (!bouge && ed.sel) ed.selectionner(null);
  };
  window.addEventListener('pointermove', bouger);
  window.addEventListener('pointerup', finir);
  window.addEventListener('pointercancel', finir);
}

/* Tirer une flèche d'un point de sortie. Sans mouvement : un clic, qui mène au « Ensuite → » du panneau. */
function plEdTirerDeSortie(ed, ev, bouton) {
  const cle = bouton.dataset.noeud, issue = bouton.dataset.issue;
  const b = ed.route.boites[cle];
  if (!b || !b.sorties[issue]) return;
  const depart = { x: ev.clientX, y: ev.clientY };
  ed.geste = 'fleche';
  plEdAideIssueFermer(ed);
  plEdTirerLigne(ed, ev, b.sorties[issue], (vers) => {
    ed.geste = null;
    const fin = ed.dernierPointeur || depart;
    const loin = Math.hypot(fin.x - depart.x, fin.y - depart.y) >= PLED_SEUIL_GLISSE;
    if (vers && loin) plEdRelierDemande(ed, cle, issue, vers);
    else if (!loin) plEdOuvrirEnsuite(ed, cle, issue);
  });
}
/* Sélectionner le nœud et porter le focus sur la ligne « Ensuite → » de cette issue : relier sans souris. */
function plEdOuvrirEnsuite(ed, cle, issue) {
  ed.selectionner({ genre: 'noeud', cle });
  const champ = ed.els.panneau && ed.els.panneau.querySelector(`[data-ensuite="${CSS.escape(issue)}"] select`);
  if (champ) { champ.scrollIntoView({ block: 'nearest' }); champ.focus(); }
}

function plEdDeplacerAuClavier(ed, dc, dl) {
  const n = ed.sel && ed.sel.genre === 'noeud' ? plEdNoeud(ed, ed.sel.cle) : null;
  if (!n || ed.estVerrouille(n.cle)) return false;
  const col = n.col + dc, lig = n.lig + dl;
  if (col < 0 || lig < 0) return true;
  ed.auto = false;
  ed.changer(() => plEdPoser(ed, n.cle, { col, lig }), { panneau: false, fusion: `case:${n.cle}` });
  const b = ed.boite(n.cle);
  if (b) b.focus({ preventScroll: true });
  return true;
}

function plEdGestesCabler(ed) {
  const zone = ed.els.zone;
  const horsCanevas = (cible) => !!(cible.closest && cible.closest('.pl-outils, .pl-fiche, .pl-question, .pl-menu, .pl-avis, .pl-bulle, .pl-plein'));

  zone.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || horsCanevas(e.target) || ed.question) return;
    const sortie = e.target.closest('.pl-sortie');
    if (sortie) {
      if (ed.editable && !ed.verrouilles.has(sortie.dataset.noeud)) plEdTirerDeSortie(ed, e, sortie);
      else { e.preventDefault(); ed.selectionner({ genre: 'noeud', cle: sortie.dataset.noeud }); }
      return;
    }
    const boite = e.target.closest('.pl-noeud');
    if (boite) { plEdGlisserNoeud(ed, e, boite.dataset.cle); return; }
    if (e.target.closest('.pl-fl, .pl-etiq, [data-poignee]')) return;
    zone.focus({ preventScroll: true });
    plEdGlisserVue(ed, e);
  });
  const suivre = (e) => { ed.dernierPointeur = { x: e.clientX, y: e.clientY }; };
  window.addEventListener('pointermove', suivre, true);
  window.addEventListener('pointerup', suivre, true);
  (ed.nettoyages = ed.nettoyages || []).push(() => { window.removeEventListener('pointermove', suivre, true); window.removeEventListener('pointerup', suivre, true); });

  // Le clavier sur un point de sortie : Entrée ou Espace mènent au « Ensuite → » du panneau.
  zone.addEventListener('click', (e) => {
    const sortie = e.target.closest('.pl-sortie');
    if (sortie && e.detail === 0) plEdOuvrirEnsuite(ed, sortie.dataset.noeud, sortie.dataset.issue);
  });

  // Survol d'un point de sortie : ses flèches s'allument ; survol long : l'explication de cette issue.
  ed.els.boites.addEventListener('mouseover', (e) => {
    const sortie = e.target.closest('.pl-sortie');
    if (!sortie || ed.geste) return;
    const ids = ed.doc.fleches.filter((f) => f.de === sortie.dataset.noeud && f.issue === sortie.dataset.issue).map((f) => f.id);
    plEdSurvoler(ed, ids);
    clearTimeout(ed.minuterieIssue);
    ed.minuterieIssue = setTimeout(() => { if (sortie.isConnected && !ed.geste) plEdAideIssue(ed, sortie); }, 700);
  });
  ed.els.boites.addEventListener('mouseout', (e) => {
    if (!e.target.closest('.pl-sortie')) return;
    clearTimeout(ed.minuterieIssue);
    plEdSurvoler(ed, null);
    plEdAideIssueFermer(ed);
  });

  zone.addEventListener('wheel', (e) => {
    if (horsCanevas(e.target)) return;
    e.preventDefault();
    ed.vueManuelle = true;
    if (e.ctrlKey || e.metaKey) ed.zoomer(ed.vue.z * (e.deltaY < 0 ? 1.1 : 1 / 1.1), e.clientX, e.clientY);
    else { ed.vue.x -= e.deltaX; ed.vue.y -= e.deltaY; ed.appliquerVue(); }
  }, { passive: false });

  ed.els.outils.addEventListener('click', (e) => {
    const b = e.target.closest('[data-outil]');
    if (!b) return;
    const outil = b.dataset.outil;
    if (['moins', 'plus', 'tout'].includes(outil)) ed.vueManuelle = true;
    if (outil === 'moins') ed.zoomer(ed.vue.z - 0.1);
    else if (outil === 'plus') ed.zoomer(ed.vue.z + 0.1);
    else if (outil === 'tout') ed.toutVoir();
    else if (outil === 'ranger') ed.ranger();
    else if (outil === 'annuler') ed.defaire(false);
    else if (outil === 'refaire') ed.defaire(true);
  });

  /* Le clavier, partout dans l'éditeur sauf dans un champ de saisie (Ctrl+Z y reste celui du champ). */
  const clavier = (e) => {
    const c = e.target;
    if (ed.question || c.closest('input, textarea, select, [contenteditable], .pl-fiche, .pl-menu, .pl-plein, .combo')) return;
    const cmd = e.ctrlKey || e.metaKey, touche = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    const boite = c.closest('.pl-noeud');
    const surCanevas = zone.contains(c);
    let fait = true;
    if ((touche === 'Enter' || touche === ' ') && boite && !c.closest('.pl-sortie')) ed.selectionner({ genre: 'noeud', cle: boite.dataset.cle }, { ajouter: e.shiftKey });
    else if (touche === 'Escape' && ed.sel && !ed.racine.querySelector('.pl-fiche')) ed.selectionner(null);
    else if (!ed.editable) fait = false;
    else if ((touche === 'Delete' || touche === 'Backspace') && surCanevas) ed.supprimerSelection();
    else if (cmd && touche === 'z') ed.defaire(e.shiftKey);
    else if (cmd && touche === 'y') ed.defaire(true);
    else if (cmd && touche === 'd') ed.dupliquer();
    else if (cmd && touche === 'c') fait = !String(window.getSelection() || '') && ed.copier();
    else if (cmd && touche === 'v') ed.coller();
    else if (cmd && touche === 'a' && surCanevas) {
      ed.multi = new Set(ed.doc.noeuds.map((n) => n.cle));
      if (ed.doc.noeuds.length) { ed.sel = { genre: 'noeud', cle: ed.doc.noeuds[0].cle }; ed.rendre(); ed.panneau(); }
    } else if (touche === 'ArrowLeft' && surCanevas) fait = plEdDeplacerAuClavier(ed, -1, 0);
    else if (touche === 'ArrowRight' && surCanevas) fait = plEdDeplacerAuClavier(ed, 1, 0);
    else if (touche === 'ArrowUp' && surCanevas) fait = plEdDeplacerAuClavier(ed, 0, -1);
    else if (touche === 'ArrowDown' && surCanevas) fait = plEdDeplacerAuClavier(ed, 0, 1);
    else fait = false;
    if (fait) { e.preventDefault(); e.stopPropagation(); }
  };
  // La racine survit à l'éditeur (la fenêtre hôte la réemploie) : son écoute part avec lui.
  ed.racine.addEventListener('keydown', clavier);
  ed.nettoyages.push(() => ed.racine.removeEventListener('keydown', clavier));
}
