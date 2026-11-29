'use strict';
/* LA FICHE D'AIDE D'UN TYPE DE NŒUD (pipeline.md, « L'aide de la palette ») : à quoi il sert, quand
   l'utiliser, quand ne pas l'utiliser, ce qu'il lui faut, ce qu'il rend, ses issues, ce qu'il écrit
   ailleurs, son montage type — toujours dans cet ordre. Elle est GÉNÉRÉE : les entrées, les sorties et les
   issues viennent de la déclaration du type (le catalogue), les phrases des clés `pl.aide.<type>.*`.

   La même fiche s'ouvre du `?` de la palette et du `?` de l'en-tête du panneau d'un nœud ; le survol long
   d'un point de sortie n'en montre que la rubrique de cette issue. Échap, la croix ou un clic ailleurs la
   ferment ; en ouvrir une autre la remplace ; le focus va à la fiche et revient au bouton. Ouvrir une fiche
   ne change ni la sélection ni le canevas. */

function plEdAideTeinteIssue(i) { return i.sansFleche === 'a_toi' ? 'ambre' : 'vert'; }
function plEdAidePuce(issue, teinte) { return `<span class="pl-puce" data-teinte="${teinte}">${esc(plEdNomIssue(issue))}</span>`; }

/* Le montage type, dessiné en une ligne : ses flèches déclarées, sinon la chaîne des types. */
function plEdAideMontageHtml(ed, d) {
  const aide = d.aide || {};
  const boite = (type) => `<b>${esc(plEdNomType(type))}</b>`;
  const fleche = '<span class="pl-aide-fleche" aria-hidden="true">→</span>';
  if (Array.isArray(aide.fleches) && aide.fleches.length) {
    return aide.fleches.map((f, k) => {
      const suite = k > 0 && aide.fleches[k - 1].vers === f.de;
      return `${suite ? '' : boite(f.de)}${plEdAidePuce(f.issue, 'neutre')}${f.max != null ? `<span class="pl-puce" data-teinte="violet">↺ ×${esc(f.max)}</span>` : ''}${fleche}${boite(f.vers)}`;
    }).join('');
  }
  return (aide.montage || []).map(boite).join(fleche);
}

function plEdAideHtml(ed, type) {
  const d = plEdDecl(ed, type);
  const nom = plEdNomType(type);
  const texte = (rubrique) => plEdLib(`pl.aide.${type}.${rubrique}`, '');
  const section = (titre, corps) => (corps ? `<section class="pl-aide-rubrique"><h6>${esc(titre)}</h6>${corps}</section>` : '');
  const para = (s) => (s ? `<p>${esc(s)}</p>` : '');
  const facultatif = `<span class="pl-aide-facultatif">${esc(tr('pled.aide.facultatif'))}</span>`;
  const entrees = (d.entrees || []).map((e) => `<li>${esc(plEdLib(`pl.entree.${e.cle}`, e.cle))} <span class="pl-aide-type">${esc(plEdLib(`pled.valtype.${e.type}`, e.type))}</span>${e.obligatoire || e.defaut === 'amont' ? '' : ` ${facultatif}`}</li>`).join('');
  const sorties = d.sortiesDynamiques
    ? `<li>${esc(tr('pled.aide.sorties-dynamiques'))}</li>`
    : (d.sorties || []).map((s) => `<li>${esc(plEdNomSortie(s.cle))} <code>{{${esc(tr('pled.aide.noeud-var'))}.${esc(s.cle)}}}</code></li>`).join('');
  const issues = (d.issues || []).map((i) => `<li data-issue="${esc(i.cle)}">${plEdAidePuce(i.cle, plEdAideTeinteIssue(i))} ${esc(plEdLib(`pl.aide.${type}.issue.${i.cle}`, tr(i.sansFleche === 'a_toi' ? 'pled.aide.sans.a_toi' : 'pled.aide.sans.fin')))}</li>`).join('');
  const ecrit = d.ecritDehors === true || (Array.isArray(d.ecritDehors) && d.ecritDehors.length) || texte('ecrit');
  const variantes = Array.isArray(d.ecritDehors) ? d.ecritDehors.map((v) => (v && typeof v === 'object' ? plEdLib(`pl.choix.${v.champ}.${v.valeur}`, String(v.valeur)) : plEdLib(`pl.choix.variante.${v}`, String(v)))) : [];
  const corpsEcrit = ecrit ? `${para(texte('ecrit') || tr('pled.aide.ecrit-defaut'))}${variantes.length ? `<p class="pl-aide-variantes">${esc(tr('pled.aide.ecrit-variantes', { liste: variantes.join(', ') }))}</p>` : ''}` : '';
  const montage = (d.aide && ((d.aide.montage || []).length || (d.aide.fleches || []).length)) ? `<div class="pl-aide-montage">${plEdAideMontageHtml(ed, d)}</div>` : '';
  return `<header class="pl-aide-tete" data-teinte="${plEdTeinte(ed, type)}"><h3 id="${ed.uid}-aide-titre">${esc(nom)}</h3>
      <span class="pl-puce" data-teinte="bleu">${esc(plEdLib(`pled.famille-un.${d.famille}`, d.famille))}</span>
      <button type="button" class="pl-aide-fermer" data-aide-fermer aria-label="${esc(tr('pled.aide.fermer'))}" title="${esc(tr('pled.aide.fermer'))}">×</button></header>
    <div class="pl-aide-corps">
      <section class="pl-aide-rubrique" data-rubrique="phrase"><h6 class="pl-aide-masque">${esc(tr('pled.aide.phrase'))}</h6>${para(texte('phrase'))}</section>
      ${section(tr('pled.aide.quand'), para(texte('quand')))}
      ${section(tr('pled.aide.quand-pas'), para(texte('quand_pas')))}
      <div class="pl-aide-deux">
        ${section(tr('pled.aide.il-faut'), `${para(texte('il_faut'))}${entrees ? `<ul data-liste="entrees">${entrees}</ul>` : ''}`)}
        ${section(tr('pled.aide.il-rend'), sorties ? `<ul data-liste="sorties">${sorties}</ul>` : '')}
      </div>
      ${section(tr('pled.aide.issues'), issues ? `<ul class="pl-aide-issues" data-liste="issues">${issues}</ul>` : '')}
      ${ecrit ? `<section class="pl-aide-rubrique" data-rubrique="ecrit"><h6>${esc(tr('pled.aide.ecrit'))}</h6>${corpsEcrit}</section>` : ''}
      ${section(tr('pled.aide.montage'), montage)}
      <p class="pl-aide-message" role="status" aria-live="polite" hidden></p>
    </div>
    <footer class="pl-aide-pied">
      ${ed.editable ? `<button type="button" class="btn btn-primary btn-sm" data-aide-ajouter>${esc(tr('pled.aide.ajouter'))}</button>
      ${montage ? `<button type="button" class="btn btn-sm" data-aide-montage>${esc(tr('pled.aide.inserer-montage'))}</button>` : ''}` : ''}
      <span class="pl-aide-espace"></span>
      <button type="button" class="btn btn-sm btn-ghost" data-aide-guide>${esc(tr('pled.aide.guide'))}</button>
    </footer>`;
}

function plEdAideFermer(ed, rendreFocus = true) {
  const a = ed.aide;
  if (!a) return;
  ed.aide = null;
  document.removeEventListener('pointerdown', a.dehors, true);
  a.el.remove();
  if (a.bouton && a.bouton.isConnected) { a.bouton.setAttribute('aria-expanded', 'false'); if (rendreFocus) a.bouton.focus({ preventScroll: true }); }
}
function plEdAideOuvrir(ed, type, bouton) {
  if (!plEdDecl(ed, type)) return;
  plEdAideFermer(ed, false);
  const el = document.createElement('div');
  el.className = 'pl-fiche';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-labelledby', `${ed.uid}-aide-titre`);
  el.setAttribute('tabindex', '-1');
  el.dataset.type = type;
  el.innerHTML = plEdAideHtml(ed, type);
  ed.els.zone.appendChild(el);
  const dehors = (e) => { if (!el.contains(e.target) && !(e.target.closest && e.target.closest('[data-aide]'))) plEdAideFermer(ed, false); };
  ed.aide = { el, type, bouton, dehors };
  if (bouton) bouton.setAttribute('aria-expanded', 'true');
  // Posée tout de suite, pas au prochain tour : la fiche s'ouvre sur un `click`, dont l'appui est déjà passé — et
  // un clic ailleurs qui suivrait aussitôt l'ouverture doit la fermer.
  document.addEventListener('pointerdown', dehors, true);
  const dire = (texte) => { const m = el.querySelector('.pl-aide-message'); m.textContent = texte; m.hidden = !texte; };
  el.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); plEdAideFermer(ed); } });
  el.addEventListener('click', (e) => {
    if (e.target.closest('[data-aide-fermer]')) plEdAideFermer(ed);
    else if (e.target.closest('[data-aide-ajouter]')) { plEdAideFermer(ed, false); ed.ajouter(type, null); }
    else if (e.target.closest('[data-aide-montage]')) {
      const r = plEdMontageInserer(ed, type);
      if (r.manque) dire(tr('pled.aide.manque', { noms: r.manque.map(plEdNomType).join(', ') }));
      else plEdAideFermer(ed, false);
    } else if (e.target.closest('[data-aide-guide]')) {
      const guide = (plEdDecl(ed, type).aide || {}).guide || type;
      if (typeof ed.o.surGuide === 'function') ed.o.surGuide(guide, type);
      ed.racine.dispatchEvent(new CustomEvent('pl-guide', { bubbles: true, detail: { guide, type } }));
    }
  });
  el.focus({ preventScroll: true });
}
function plEdAideBasculer(ed, type, bouton) {
  if (ed.aide && ed.aide.type === type && ed.aide.bouton === bouton) plEdAideFermer(ed);
  else plEdAideOuvrir(ed, type, bouton);
}

/* Le survol long d'un point de sortie : l'explication de cette issue, et ce qui se passe sans flèche. */
function plEdAideIssue(ed, sortie) {
  plEdAideIssueFermer(ed);
  const n = plEdNoeud(ed, sortie.dataset.noeud), d = n && plEdDecl(ed, n.type);
  const i = d && d.issues.find((x) => x.cle === sortie.dataset.issue);
  if (!i) return;
  const el = document.createElement('div');
  el.className = 'pl-bulle';
  el.setAttribute('role', 'tooltip');
  el.dataset.issue = i.cle;
  el.innerHTML = `${plEdAidePuce(i.cle, plEdAideTeinteIssue(i))}<p>${esc(plEdLib(`pl.aide.${n.type}.issue.${i.cle}`, tr(i.sansFleche === 'a_toi' ? 'pled.aide.sans.a_toi' : 'pled.aide.sans.fin')))}</p>`;
  ed.els.zone.appendChild(el);
  const z = ed.els.zone.getBoundingClientRect(), r = sortie.getBoundingClientRect();
  el.style.left = `${Math.max(8, Math.min(r.right - z.left + 10, z.width - el.offsetWidth - 8))}px`;
  el.style.top = `${Math.max(8, Math.min(r.top - z.top - 8, z.height - el.offsetHeight - 8))}px`;
  ed.bulle = el;
}
function plEdAideIssueFermer(ed) { if (ed.bulle) { ed.bulle.remove(); ed.bulle = null; } }

/* « Insérer le montage type » : le nœud AVEC ses voisins habituels et leurs flèches déjà tirées. Un voisin
   déjà là, placé avant lui dans le montage, est repris (le nœud sélectionné d'abord, sinon le plus récent de ce
   type ; un déclencheur n'est jamais posé deux fois) ; ceux qui le suivent sont neufs ; le nœud de la fiche, lui, est toujours neuf. Un montage qui commence par un nœud neuf
   se branche derrière le nœud sélectionné. S'il manque le nœud requis en amont (`aide.avant`), rien n'est inséré
   et la fiche le dit. */
function plEdMontageInserer(ed, type) {
  const d = plEdDecl(ed, type), aide = d.aide || {};
  const selection = ed.sel && ed.sel.genre === 'noeud' ? plEdNoeud(ed, ed.sel.cle) : null;
  const existant = (t) => (selection && selection.type === t ? selection : [...ed.doc.noeuds].reverse().find((n) => n.type === t) || null);
  const requis = (aide.avant || []).filter((t) => t !== type);
  if (requis.length && !requis.some((t) => existant(t))) return { manque: requis };
  const fleches = Array.isArray(aide.fleches) && aide.fleches.length ? aide.fleches : null;
  const chaine = fleches ? [...new Set(fleches.flatMap((f) => [f.de, f.vers]))] : [...new Set(aide.montage || [type])];
  if (!chaine.includes(type)) chaine.push(type);
  let neuf = null;
  ed.changer(() => {
    const par = new Map(), poses = new Set();
    let repere = selection;
    for (const t of chaine) {
      // Sans flèches déclarées, le montage est une chaîne : ce qui PRÉCÈDE le nœud se reprend, ce qui le SUIT est neuf
      // (brancher sa sortie sur un nœud déjà alimenté d'ailleurs ferait un montage bancal).
      const avantLui = !!fleches || chaine.indexOf(t) < chaine.indexOf(type);
      const declencheur = plEdFamille(ed, t) === 'declencheur' ? ed.doc.noeuds.find((n) => plEdFamille(ed, n.type) === 'declencheur') : null;
      const repris = t === type ? null : (declencheur || (avantLui ? existant(t) : null));
      const n = repris || plEdAjouter(ed, t, null, repere);
      if (!repris) poses.add(n.cle);
      if (t === type) neuf = n;
      par.set(t, n);
      repere = n;
    }
    // Un montage dont le premier nœud est neuf ne reste pas en l'air : il se branche derrière le nœud sélectionné.
    const tete = par.get(chaine[0]);
    const issueSel = selection && plEdIssues(ed, selection.type)[0];
    if (selection && issueSel && poses.has(tete.cle) && !poses.has(selection.cle) && plEdFamille(ed, tete.type) !== 'declencheur') plEdRelier(ed, selection.cle, issueSel, tete.cle, null);
    const tirer = (de, issue, vers, max) => {
      const a = par.get(de), b = par.get(vers);
      if (!a || !b || !plEdIssues(ed, a.type).includes(issue)) return;
      const boucle = plEdFermeCycle(ed, a.cle, b.cle, null);
      plEdRelier(ed, a.cle, issue, b.cle, boucle ? (max != null ? max : 2) : null);
    };
    if (fleches) for (const f of fleches) tirer(f.de, f.issue, f.vers, f.max);
    else for (let k = 0; k + 1 < chaine.length; k += 1) tirer(chaine[k], plEdIssues(ed, chaine[k])[0], chaine[k + 1], null);
  }, { structure: true, panneau: false });
  if (neuf) { ed.selectionner({ genre: 'noeud', cle: neuf.cle }); ed.cadrer(null); }
  return { ok: true };
}
