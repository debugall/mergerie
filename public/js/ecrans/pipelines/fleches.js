'use strict';
/* LES FLÈCHES DU CANEVAS (pipeline.md, « Routage des flèches », « Flèches et boucles ») : le contenu du
   `<svg>` — un tracé par flèche d'après `plRouter`, un liseré de la couleur du fond qui interrompt la flèche
   du dessous à un croisement, les pointes en `marker`, les étiquettes —, le survol qui allume une flèche et
   ses deux nœuds, et les gestes : tirer une flèche d'un point de sortie, glisser la pointe d'une flèche
   sélectionnée vers un autre nœud, la question du nombre de passages quand une flèche ferme un cycle.

   Le tracé n'est jamais enregistré : chaque flèche expose le sien dans `data-points`. */

const PLED_GENRES_POINTE = ['ordinaire', 'boucle', 'empruntee', 'sel', 'inactive', 'erreur'];

/* Ce que porte une flèche sur son tronçon le plus long : `↺ ×n` (ou `↺ emprunts/max` en lecture), sa pause,
   son libellé. */
function plEdEtiquette(ed, f) {
  const morceaux = [];
  if (f.pseudo) return plEdNomIssue('epuisee');
  if (f.max != null) {
    const vu = ed.lancement && ed.lancement.fleches && ed.lancement.fleches[f.id];
    morceaux.push(vu ? `↺ ${vu.emprunts != null ? vu.emprunts : vu.parcours || 0}/${vu.max != null ? vu.max : f.max}` : `↺ ×${f.max}`);
  }
  if (f.pause && f.pause.confirmer) morceaux.push('⏸');
  else if (f.pause && f.pause.minutes) morceaux.push(`⏱ ${f.pause.minutes} min`);
  if (f.libelle) morceaux.push(f.libelle);
  return morceaux.join(' ');
}
/* Les flèches données au routage : celles du document, plus — dessinée, jamais enregistrée comme flèche —
   la suite « une fois épuisée » d'une boucle, qui part de la même issue. */
function plEdFlechesARouter(ed) {
  const out = [];
  for (const f of ed.doc.fleches) {
    out.push(f);
    if (f.max != null && f.epuisee != null && plEdNoeud(ed, f.epuisee)) out.push({ id: `${f.id}~epuisee`, de: f.de, issue: f.issue, vers: f.epuisee, pseudo: true, source: f.id });
  }
  return out;
}
function plEdEmpruntee(ed, id) {
  const vu = ed.lancement && ed.lancement.fleches && ed.lancement.fleches[id];
  return !!vu && Number(vu.parcours) > 0;
}

function plEdFlechesSvg(ed) {
  const route = ed.route;
  const parId = new Map(ed.aRouter.map((f) => [String(f.id), f]));
  const selId = ed.sel && ed.sel.genre === 'fleche' ? String(ed.sel.id) : null;
  const selCle = ed.sel && ed.sel.genre === 'noeud' ? ed.multi : null;
  const pointe = (g) => `${ed.uid}-m-${g}`;
  const defs = PLED_GENRES_POINTE.map((g) => `<marker id="${pointe(g)}" viewBox="0 0 10 10" refX="8.5" refY="5" markerUnits="userSpaceOnUse" markerWidth="9" markerHeight="9" orient="auto"><path class="pl-fl-pointe-forme" data-genre="${g}" d="M0 0 L10 5 L0 10 z"/></marker>`).join('');
  const vues = route.traces.map((t) => {
    const f = parId.get(String(t.id)) || {};
    const source = f.pseudo ? String(f.source) : String(t.id);
    const msgs = ed.messagesDe({ genre: 'fleche', id: source });
    return {
      t, f, source,
      sel: selId === source,
      empruntee: !f.pseudo && plEdEmpruntee(ed, t.id),
      erreur: !f.pseudo && msgs.erreurs.length ? 'erreur' : (!f.pseudo && msgs.avertissements.length ? 'avertissement' : ''),
      voisine: !!selCle && (selCle.has(t.de) || selCle.has(t.vers)),
      ajuste: ed.ajustes.fleches.has(source),
    };
  });
  // Empilement : ordinaires, boucles, chemin emprunté, flèche sélectionnée.
  const poids = (v) => (v.t.boucle || v.f.pseudo ? 1 : 0) + (v.empruntee ? 2 : 0) + (v.sel ? 4 : 0);
  vues.sort((a, b) => poids(a) - poids(b));
  let traits = '', etiqs = '', poignee = '';
  for (const v of vues) {
    const { t, f } = v;
    const genre = t.inactive ? 'inactive' : (t.boucle || f.pseudo ? 'boucle' : 'ordinaire');
    const m = v.sel ? 'sel' : v.empruntee ? 'empruntee' : v.erreur === 'erreur' ? 'erreur' : genre;
    const d = plCheminSvg(t.points);
    const complet = [`${plEdNom(ed, t.de)} · ${plEdNomIssue(t.issue)} → ${plEdNom(ed, t.vers)}`, t.etiquette ? t.etiquette.complet : plEdEtiquette(ed, f)].filter(Boolean).join(' — ');
    const attrs = f.pseudo
      ? `class="pl-fl pl-fl-epuisee" data-source="${esc(v.source)}"`
      : `class="pl-fl pl-fleche" data-id="${esc(t.id)}" data-de="${esc(t.de)}" data-issue="${esc(t.issue)}" data-vers="${esc(t.vers)}" data-max="${f.max != null ? esc(f.max) : ''}" data-points="${esc(JSON.stringify(t.points))}"`;
    traits += `<g ${attrs} data-genre="${genre}"${v.sel ? ' data-sel="1"' : ''}${v.empruntee ? ' data-empruntee="1"' : ''}${v.erreur ? ` data-erreur="${v.erreur}"` : ''}${v.voisine ? ' data-voisine="1"' : ''}${v.ajuste ? ' data-ajuste="1"' : ''}${f.pause ? ' data-pause="1"' : ''}>`
      + `<title>${esc(complet)}</title><path class="pl-fl-lisere" d="${d}"/><path class="pl-fl-trait" d="${d}" marker-end="url(#${pointe(m)})"/><path class="pl-fl-prise" d="${d}"/>`
      + `${t.derivation ? `<circle class="pl-fl-derivation" cx="${t.derivation.x}" cy="${t.derivation.y}" r="3"/>` : ''}</g>`;
    if (t.etiquette) {
      const e = t.etiquette;
      etiqs += `<g class="pl-etiq" data-etiq="${esc(v.source)}" data-genre="${genre}"${v.sel ? ' data-sel="1"' : ''}${v.empruntee ? ' data-empruntee="1"' : ''}${v.voisine ? ' data-voisine="1"' : ''}${v.ajuste ? ' data-ajuste="1"' : ''}>`
        + `<title>${esc(e.complet)}</title><rect x="${e.x}" y="${e.y}" width="${e.w}" height="${e.h}" rx="${e.h / 2}"/>`
        + `<text x="${e.x + e.w / 2}" y="${e.y + e.h / 2}" text-anchor="middle" dominant-baseline="central">${esc(e.texte)}</text></g>`;
    }
    if (v.sel && !f.pseudo && ed.editable) {
      const p = t.points[t.points.length - 1];
      poignee = `<circle class="pl-fl-poignee" data-poignee="${esc(t.id)}" cx="${p[0] - 4}" cy="${p[1]}" r="6"><title>${esc(tr('pled.fleche.glisser-pointe'))}</title></circle>`;
    }
  }
  return `<defs>${defs}</defs>${traits}${etiqs}${poignee}`;
}

/* Allumer des flèches (et leurs deux nœuds) : les autres s'estompent. `null` éteint. Retenu dans `ed.survol` :
   un rendu réécrit flèches et nœuds — leurs `data-survol` partent, la classe de la zone reste — et le réapplique,
   sans quoi tout restait estompé, rien d'allumé, jusqu'au prochain mouvement de souris. */
function plEdSurvoler(ed, ids) {
  const zone = ed.els.zone;
  ed.survol = ids && ids.length ? [...ids] : null;
  $$('[data-survol]', zone).forEach((el) => el.removeAttribute('data-survol'));
  zone.classList.toggle('pl-survol', !!(ids && ids.length));
  if (!ids || !ids.length) return;
  for (const id of ids) {
    const f = plEdFleche(ed, id);
    for (const el of $$('.pl-fl, .pl-etiq', zone)) {
      if (el.dataset.id === String(id) || el.dataset.source === String(id) || el.dataset.etiq === String(id)) el.setAttribute('data-survol', '1');
    }
    if (!f) continue;
    for (const cle of [f.de, f.vers]) { const b = ed.boite(cle); if (b) b.setAttribute('data-survol', '1'); }
  }
}

/* ---------- la question du nombre de passages ---------- */

/* Une flèche qui ferme un cycle : combien de passages ? (1 à 20, 3 proposé). Rend le nombre, ou null si
   l'on renonce — et alors la flèche n'est pas créée. */
function plEdDemanderPassages(ed, de, vers) {
  plEdFermerQuestion(ed, null);
  const el = document.createElement('div');
  el.className = 'pl-question';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-label', tr('pled.boucle.question.titre'));
  el.dataset.plQuestion = '1';
  el.innerHTML = `<p class="pl-question-titre">${esc(tr('pled.boucle.question.titre'))}</p>
    <p class="pl-question-texte">${esc(tr('pled.boucle.question.texte', { de: plEdNom(ed, de), vers: plEdNom(ed, vers) }))}</p>
    <label class="pl-question-champ"><span>${esc(tr('pled.boucle.passages'))}</span>
      <input type="number" min="1" max="20" step="1" value="3" data-pl-passages /></label>
    <p class="pl-question-erreur" role="alert" hidden>${esc(tr('pled.boucle.question.borne'))}</p>
    <div class="pl-question-pied"><button type="button" class="btn btn-sm" data-pl-annuler>${esc(tr('pled.annuler'))}</button>
      <button type="button" class="btn btn-sm btn-primary" data-pl-ok>${esc(tr('pled.boucle.question.ok'))}</button></div>`;
  ed.els.zone.appendChild(el);
  const champ = el.querySelector('[data-pl-passages]');
  return new Promise((resoudre) => {
    ed.question = { el, resoudre };
    const valider = () => {
      const n = Number(champ.value);
      if (!Number.isInteger(n) || n < 1 || n > 20) { el.querySelector('.pl-question-erreur').hidden = false; champ.focus(); return; }
      plEdFermerQuestion(ed, n);
    };
    el.querySelector('[data-pl-ok]').addEventListener('click', valider);
    el.querySelector('[data-pl-annuler]').addEventListener('click', () => plEdFermerQuestion(ed, null));
    el.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); valider(); }
      else if (e.key === 'Escape') { e.preventDefault(); plEdFermerQuestion(ed, null); }
    });
    champ.focus(); champ.select();
  });
}
function plEdFermerQuestion(ed, reponse) {
  const q = ed.question;
  if (!q) return;
  ed.question = null;
  q.el.remove();
  q.resoudre(reponse);
  if (ed.els.zone.isConnected) ed.els.zone.focus({ preventScroll: true });
}

/* Relier de → vers par cette issue. Ferme un cycle : la question ; un refus, pas de flèche. */
async function plEdRelierDemande(ed, de, issue, vers) {
  if (!ed.editable || !plEdNoeud(ed, de) || !plEdNoeud(ed, vers)) return null;
  const deja = ed.doc.fleches.find((f) => f.de === de && f.issue === issue && f.vers === vers);
  if (deja) { ed.selectionner({ genre: 'fleche', id: deja.id }); return deja; }
  let max = null;
  if (plEdFermeCycle(ed, de, vers, null)) {
    max = await plEdDemanderPassages(ed, de, vers);
    if (max == null) return null;
  }
  let f = null;
  ed.changer(() => { f = plEdRelier(ed, de, issue, vers, max); }, { structure: true });
  return f;
}
/* Changer le départ, l'issue ou l'arrivée d'une flèche. Elle se met à fermer un cycle : la question (un
   refus laisse la flèche comme elle était) ; elle n'en ferme plus : elle redevient ordinaire. */
async function plEdChangerFleche(ed, id, patch) {
  const f = plEdFleche(ed, id);
  if (!f || !ed.editable) return false;
  const apres = { ...f, ...patch };
  if (ed.doc.fleches.some((x) => x !== f && x.de === apres.de && x.issue === apres.issue && x.vers === apres.vers)) return false;
  let max = f.max;
  if (plEdFermeCycle(ed, apres.de, apres.vers, id)) {
    if (max == null) { max = await plEdDemanderPassages(ed, apres.de, apres.vers); if (max == null) return false; }
  } else max = null;
  ed.changer(() => {
    const cible = plEdFleche(ed, id);
    Object.assign(cible, patch);
    if (max != null) { cible.max = max; if (cible.epuisee === undefined) cible.epuisee = null; } else { delete cible.max; delete cible.epuisee; }
    plEdNettoyerBoucles(ed);
  }, { structure: true });
  return true;
}
function plEdInverser(ed, id) {
  const f = plEdFleche(ed, id);
  const source = f && plEdNoeud(ed, f.vers);
  if (!source) return Promise.resolve(false);
  const issues = plEdIssues(ed, source.type);
  return plEdChangerFleche(ed, id, { de: f.vers, vers: f.de, issue: issues.includes(f.issue) || !issues.length ? f.issue : issues[0] });
}

/* ---------- tirer une ligne à la souris ---------- */

/* Du point `origine` (coordonnées du plan) jusqu'au pointeur ; le nœud survolé s'allume ; au lâcher,
   `fin(cle du nœud visé | null)`. Sert à tirer une flèche d'une issue et à re-brancher une pointe. */
function plEdTirerLigne(ed, ev, origine, fin) {
  ev.preventDefault();
  ev.stopPropagation();
  const svg = ed.els.svg;
  const ligne = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  ligne.setAttribute('class', 'pl-fl-tire');
  svg.appendChild(ligne);
  ed.els.zone.classList.add('pl-tire');
  let visee = null;
  const viser = (e) => {
    const sous = document.elementFromPoint(e.clientX, e.clientY);
    const b = sous && sous.closest ? sous.closest('.pl-noeud') : null;
    const cle = b && ed.els.zone.contains(b) ? b.dataset.cle : null;
    if (cle !== visee) {
      if (visee) { const a = ed.boite(visee); if (a) a.removeAttribute('data-cible'); }
      visee = cle;
      if (visee) ed.boite(visee).setAttribute('data-cible', '1');
    }
  };
  const bouger = (e) => {
    const p = ed.versPlan(e.clientX, e.clientY);
    const mx = origine.x + Math.max(18, Math.abs(p.x - origine.x) / 2);
    ligne.setAttribute('d', `M${origine.x} ${origine.y} C${mx} ${origine.y} ${p.x - 18} ${p.y} ${p.x} ${p.y}`);
    viser(e);
  };
  const finir = (e) => {
    window.removeEventListener('pointermove', bouger);
    window.removeEventListener('pointerup', finir);
    window.removeEventListener('pointercancel', finir);
    viser(e);
    ligne.remove();
    ed.els.zone.classList.remove('pl-tire');
    if (visee) { const a = ed.boite(visee); if (a) a.removeAttribute('data-cible'); }
    fin(e.type === 'pointerup' ? visee : null);
  };
  window.addEventListener('pointermove', bouger);
  window.addEventListener('pointerup', finir);
  window.addEventListener('pointercancel', finir);
  bouger(ev);
}

/* Les gestes sur le `<svg>` : il est réécrit à chaque rendu, les écoutes sont donc posées sur lui. */
function plEdFlechesCabler(ed) {
  const svg = ed.els.svg;
  const idDe = (cible) => {
    const g = cible.closest ? cible.closest('.pl-fl, .pl-etiq') : null;
    return g ? (g.dataset.id || g.dataset.source || g.dataset.etiq || null) : null;
  };
  svg.addEventListener('mouseover', (e) => { const id = idDe(e.target); if (id && !ed.geste) plEdSurvoler(ed, [id]); });
  svg.addEventListener('mouseout', (e) => { if (idDe(e.target) && !ed.geste) plEdSurvoler(ed, null); });
  svg.addEventListener('pointerdown', (e) => {
    const poignee = e.target.closest ? e.target.closest('[data-poignee]') : null;
    if (poignee && ed.editable) {
      const f = plEdFleche(ed, poignee.dataset.poignee);
      const t = f && ed.route.traces.find((x) => String(x.id) === String(f.id));
      if (!t) return;
      const depart = t.points[0];
      plEdTirerLigne(ed, e, { x: depart[0], y: depart[1] }, (vers) => { if (vers && vers !== f.vers) plEdChangerFleche(ed, f.id, { vers }); });
      return;
    }
    if (idDe(e.target)) e.stopPropagation();      // un clic sur une flèche ne déplace pas le canevas
  });
  svg.addEventListener('click', (e) => {
    const id = idDe(e.target);
    if (!id) return;
    e.stopPropagation();
    // Déjà sélectionnée : ne rien redessiner, sinon le second clic d'un double-clic viserait un tracé retiré du DOM.
    if (ed.sel && ed.sel.genre === 'fleche' && String(ed.sel.id) === String(id)) return;
    ed.selectionner({ genre: 'fleche', id });
  });
  svg.addEventListener('dblclick', async (e) => {
    const id = idDe(e.target);
    if (!id || !ed.editable || !plEdFleche(ed, id)) return;
    e.stopPropagation();
    const type = await plEdChoisirType(ed, { x: e.clientX, y: e.clientY, titre: tr('pled.fleche.inserer') });
    if (type) ed.insererSurFleche(id, type);
  });
}
