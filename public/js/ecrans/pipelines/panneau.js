'use strict';
/* LE PANNEAU DE DROITE DE L'ÉDITEUR (pipeline.md, « Éditer un nœud, éditer une flèche »), GÉNÉRÉ depuis le
   catalogue. Pour un nœud, trois blocs toujours dans cet ordre : ce qui est commun à tous les types (nom,
   note, désactivé, délai maximal), les champs propres au type (champs.js), ses entrées typées (« par
   défaut » ou « sortie de <nœud en amont> », filtrées par type) ; puis « Ensuite → » : pour chaque issue, où
   elle mène et de quoi la relier sans souris. Pour une flèche : issue de départ, arrivée, libellé, boucle
   (nombre, « une fois épuisée »), pause, désactivée, Inverser, Insérer un nœud, Supprimer.
   Sans sélection : le résumé du pipeline, ses messages de validation et, en ajustement, ce qui diffère de
   la référence avec `Rétablir`. */

function plEdPanMessagesHtml(msgs, avecCible, ed) {
  const ligne = (m, gravite) => {
    const cible = avecCible && (m.cle != null ? `data-aller-noeud="${esc(m.cle)}"` : m.fleche != null ? `data-aller-fleche="${esc(m.fleche)}"` : '');
    const ou = avecCible && m.cle != null ? `${plEdNom(ed, m.cle)} : ` : '';
    return cible
      ? `<li data-gravite="${gravite}"><button type="button" class="pl-pan-lien" ${cible}>${esc(ou)}${esc(m.message)}</button></li>`
      : `<li data-gravite="${gravite}">${esc(m.message)}</li>`;
  };
  const lignes = [...msgs.erreurs.map((m) => ligne(m, 'erreur')), ...msgs.avertissements.map((m) => ligne(m, 'avertissement'))];
  return lignes.length ? `<ul class="pl-pan-msgs">${lignes.join('')}</ul>` : '';
}
/* Après chaque validation : les messages du nœud ou de la flèche affiché, et l'erreur sous chaque champ. */
function plEdPanneauMessages(ed) {
  const pan = ed.els.panneau;
  if (!pan) return;
  const zone = pan.querySelector('[data-messages]');
  const msgs = ed.sel ? ed.messagesDe(ed.sel) : ed.val;
  if (zone) zone.innerHTML = plEdPanMessagesHtml(msgs, !ed.sel, ed);
  for (const el of $$('[data-erreur-champ]', pan)) { el.hidden = true; el.textContent = ''; }
  if (!ed.sel || ed.sel.genre !== 'noeud') return;
  for (const m of [...msgs.erreurs, ...msgs.avertissements]) {
    if (!m.champ) continue;
    const el = pan.querySelector(`[data-champ="${CSS.escape(m.champ)}"] [data-erreur-champ], [data-entree-bloc="${CSS.escape(m.champ)}"] [data-erreur-champ]`);
    if (el) { el.hidden = false; el.textContent = el.textContent ? `${el.textContent} — ${m.message}` : m.message; }
  }
}

function plEdPanVideHtml(ed) {
  const boucles = ed.doc.fleches.filter((f) => f.max != null).length;
  const ajust = ed.mode === 'ajustement' ? plEdAjustements(ed) : [];
  return `<header class="pl-pan-tete" data-teinte="neutre"><h3>${esc(tr('pled.pan.rien'))}</h3></header>
    <p class="pl-pan-note">${esc(tr(ed.editable ? 'pled.pan.rien-aide' : 'pled.pan.rien-lecture'))}</p>
    <h5>${esc(tr('pled.pan.ce-pipeline'))}</h5>
    <p class="pl-pan-compte">${esc(tr('pled.pan.compte', { noeuds: ed.doc.noeuds.length, fleches: ed.doc.fleches.length, boucles, croisements: ed.route ? ed.route.croisements : 0 }))}</p>
    <div data-messages></div>
    ${ed.mode === 'ajustement' ? `<h5>${esc(tr('pled.ajust.titre'))}</h5>${ajust.length
    ? `<ul class="pl-pan-ajusts">${ajust.map((a, k) => `<li><span>${esc(a.libelle)}</span><button type="button" class="btn btn-sm btn-ghost" data-retablir-rang="${k}">${esc(tr('pled.ajust.retablir'))}</button></li>`).join('')}</ul>
       <button type="button" class="btn btn-sm" data-retablir-tout>${esc(tr('pled.ajust.tout-retablir'))}</button>`
    : `<p class="pl-pan-note">${esc(tr('pled.ajust.aucun'))}</p>`}` : ''}`;
}

/* Les sorties qu'une entrée peut prendre : celles des nœuds en amont, du même type de valeur — et, pour une
   entrée facultative, celles d'un nœud qu'une boucle ramène ici (absente au premier tour). */
function plEdPanEntreeHtml(ed, n, e, off) {
  const lien = (n.entrees || {})[e.cle] || null;
  const amont = plEdNoeudsAmont(ed, n.cle);
  const parBoucle = e.obligatoire ? [] : ed.doc.noeuds.filter((a) => a.cle !== n.cle && !amont.includes(a) && plEdAtteints(ed, n.cle, 1, true).has(a.cle) && plEdAtteints(ed, a.cle, 1, true).has(n.cle));
  const options = [];
  for (const a of [...amont, ...parBoucle]) for (const s of plEdSorties(ed, a)) if (s.type === e.type) options.push({ v: `${a.cle}|${s.cle}`, lib: tr('pled.entree.sortie-de', { nom: a.nom || plEdNomType(a.type), sortie: plEdNomSortie(s.cle) }) });
  const courant = lien && lien.de != null ? `${lien.de}|${lien.sortie}` : '';
  const perdu = courant && !options.some((o) => o.v === courant);
  const id = `${ed.uid}-e-${e.cle}`;
  return `<div class="pl-champ" data-entree-bloc="${esc(e.cle)}"><label class="pl-champ-lib" for="${id}">${esc(plEdLib(`pl.entree.${e.cle}`, e.cle))}${e.obligatoire ? '<span class="pl-requis">*</span>' : ''}</label>
    <select class="pl-saisie" id="${id}" data-entree="${esc(e.cle)}" ${off}>
      <option value="">${esc(tr(e.defaut === 'amont' ? 'pled.entree.defaut-amont' : 'pled.entree.aucune'))}</option>
      ${options.map((o) => `<option value="${esc(o.v)}" ${o.v === courant ? 'selected' : ''}>${esc(o.lib)}</option>`).join('')}
      ${perdu ? `<option value="${esc(courant)}" selected>${esc(tr('pled.entree.perdue', { nom: plEdNom(ed, lien.de), sortie: String(lien.sortie) }))}</option>` : ''}
    </select><p class="pl-champ-err" data-erreur-champ role="alert" hidden></p></div>`;
}
/* « Ensuite → » : pour chaque issue, ses flèches (on y va, on les retire) et de quoi en tirer une autre. */
function plEdPanEnsuiteHtml(ed, n, d, off) {
  return d.issues.map((i) => {
    const fleches = ed.doc.fleches.filter((f) => f.de === n.cle && f.issue === i.cle);
    const lib = plEdNomIssue(i.cle);
    const cibles = fleches.map((f) => `<span class="pl-ensuite-cible"><button type="button" class="pl-pan-lien" data-aller-fleche="${esc(f.id)}" title="${esc(tr('pled.ensuite.voir-fleche'))}">${esc(plEdNom(ed, f.vers))}${f.max != null ? ` ↺ ×${esc(f.max)}` : ''}</button>`
      + `<button type="button" class="pl-retirer" data-delier="${esc(f.id)}" aria-label="${esc(tr('pled.ensuite.delier', { issue: lib, nom: plEdNom(ed, f.vers) }))}" title="${esc(tr('pled.ensuite.delier', { issue: lib, nom: plEdNom(ed, f.vers) }))}" ${off}>×</button></span>`).join('');
    return `<div class="pl-ensuite" data-ensuite="${esc(i.cle)}"><span class="pl-puce" data-teinte="${fleches.length ? plEdAideTeinteIssue(i) : 'neutre'}">${esc(lib)}</span><span class="pl-ensuite-fleche" aria-hidden="true">→</span>
      <span class="pl-ensuite-cibles">${cibles || `<span class="pl-ensuite-sans">${esc(tr(i.sansFleche === 'a_toi' ? 'pled.ensuite.a-toi' : 'pled.ensuite.fin'))}</span>`}</span>
      <select class="pl-saisie pl-ensuite-relier" data-relier="${esc(i.cle)}" aria-label="${esc(tr('pled.ensuite.relier-issue', { issue: lib }))}" ${off}>
        <option value="">${esc(tr('pled.ensuite.relier'))}</option>
        ${ed.doc.noeuds.filter((a) => plEdFamille(ed, a.type) !== 'declencheur' && !fleches.some((f) => f.vers === a.cle)).map((a) => `<option value="${esc(a.cle)}">${esc(a.nom || plEdNomType(a.type))}${a.cle === n.cle ? ` ${esc(tr('pled.ensuite.lui-meme'))}` : ''}</option>`).join('')}
        <option value="__nouveau">${esc(tr('pled.ensuite.nouveau'))}</option></select></div>`;
  }).join('');
}

function plEdPanNoeudHtml(ed, n) {
  const d = plEdDecl(ed, n.type);
  const off = ed.estVerrouille(n.cle) ? 'disabled' : '';
  const nom = n.nom || plEdNomType(n.type);
  const ajuste = ed.ajustes.noeuds.has(n.cle);
  const champs = d ? d.champs.filter((c) => plEdChampVisible(ed, n, c)) : [];
  return `<header class="pl-pan-tete" data-teinte="${plEdTeinte(ed, n.type)}"><h3 data-titre>${esc(nom)}</h3>
      ${d ? `<button type="button" class="pl-aide-bouton" data-aide="${esc(n.type)}" aria-expanded="false" title="${esc(tr('pled.aide.a-quoi', { nom: plEdNomType(n.type) }))}" aria-label="${esc(tr('pled.aide.a-quoi', { nom: plEdNomType(n.type) }))}">?</button>` : ''}
      <span class="pl-puce" data-teinte="neutre">${esc(tr('pled.pan.noeud'))}</span></header>
    ${ajuste ? `<p class="pl-pan-ajuste"><span>${esc(tr('pled.ajust.marque'))}</span><button type="button" class="btn btn-sm btn-ghost" data-retablir-noeud="${esc(n.cle)}">${esc(tr('pled.ajust.retablir'))}</button></p>` : ''}
    ${ed.verrouilles.has(n.cle) ? `<p class="pl-pan-note">${esc(tr('pled.noeud.verrouille'))}</p>` : ''}
    ${d ? '' : `<p class="pl-pan-note" data-gravite="erreur">${esc(tr('pled.noeud.type-inconnu', { type: n.type }))}</p>`}
    <div data-messages></div>
    <section class="pl-pan-bloc" data-bloc="commun">
      <div class="pl-champ"><label class="pl-champ-lib" for="${ed.uid}-nom">${esc(tr('pled.commun.nom'))}</label><input type="text" class="pl-saisie" id="${ed.uid}-nom" data-commun="nom" autocomplete="off" value="${esc(n.nom || '')}" ${off} /></div>
      <div class="pl-champ"><label class="pl-champ-lib" for="${ed.uid}-note">${esc(tr('pled.commun.note'))}</label><textarea class="pl-saisie" id="${ed.uid}-note" data-commun="note" rows="2" ${off}>${esc(n.note || '')}</textarea></div>
      <div class="pl-pan-ligne"><label class="pl-case" title="${esc(tr('pled.commun.inactif-titre'))}"><input type="checkbox" data-commun="inactif" ${n.inactif ? 'checked' : ''} ${off} /><span>${esc(tr('pled.commun.inactif'))}</span></label>
        <label class="pl-pan-delai"><span>${esc(tr('pled.commun.delai'))}</span><input type="number" class="pl-saisie" data-commun="delai_min" min="1" placeholder="—" value="${esc(n.delai_min != null ? n.delai_min : '')}" ${off} /><span>${esc(tr('pled.commun.min'))}</span></label></div>
    </section>
    ${d && champs.length ? `<section class="pl-pan-bloc" data-bloc="type"><h5>${esc(plEdNomType(n.type))}</h5>${champs.map((c) => plEdChampHtml(ed, n, c)).join('')}</section>` : ''}
    ${d && d.entrees.length ? `<section class="pl-pan-bloc" data-bloc="entrees"><h5>${esc(tr('pled.pan.entrees'))}</h5>${d.entrees.map((e) => plEdPanEntreeHtml(ed, n, e, off)).join('')}</section>` : ''}
    ${d && d.issues.length ? `<section class="pl-pan-bloc" data-bloc="ensuite"><h5>${esc(tr('pled.pan.ensuite'))}</h5>${plEdPanEnsuiteHtml(ed, n, d, off)}</section>` : ''}
    ${ed.editable ? `<footer class="pl-pan-pied"><button type="button" class="btn btn-sm" data-pan="dupliquer">${esc(tr('pled.pan.dupliquer'))}</button>
      <button type="button" class="btn btn-sm" data-pan="type" ${off}>${esc(tr('pled.pan.changer-type'))}</button><span class="pl-aide-espace"></span>
      <button type="button" class="btn btn-sm btn-danger" data-pan="supprimer" ${off}>${esc(tr('pled.pan.supprimer'))}</button></footer>` : ''}`;
}
function plEdPanMultiHtml(ed) {
  return `<header class="pl-pan-tete" data-teinte="neutre"><h3>${esc(tr('pled.pan.plusieurs', { n: ed.multi.size }))}</h3></header>
    <p class="pl-pan-note">${esc(tr('pled.pan.plusieurs-aide'))}</p>
    ${ed.editable ? `<footer class="pl-pan-pied"><button type="button" class="btn btn-sm" data-pan="dupliquer">${esc(tr('pled.pan.dupliquer'))}</button>
      <button type="button" class="btn btn-sm" data-pan="copier">${esc(tr('pled.pan.copier'))}</button><span class="pl-aide-espace"></span>
      <button type="button" class="btn btn-sm btn-danger" data-pan="supprimer">${esc(tr('pled.pan.supprimer'))}</button></footer>` : ''}`;
}

function plEdPanFlecheHtml(ed, f) {
  const off = ed.editable && !ed.verrouilles.has(f.de) ? '' : 'disabled';
  const source = plEdNoeud(ed, f.de);
  const issues = source ? plEdIssuesNoeud(ed, source) : [];
  const boucle = f.max != null;
  const pause = f.pause && f.pause.confirmer ? 'confirmer' : f.pause && f.pause.minutes ? 'attendre' : 'aucune';
  const ajuste = ed.ajustes.fleches.has(String(f.id));
  const autres = ed.doc.noeuds.filter((a) => plEdFamille(ed, a.type) !== 'declencheur');
  const nomBoucle = `${ed.uid}-epuisee`;
  return `<header class="pl-pan-tete" data-teinte="${boucle ? 'controle' : 'neutre'}"><h3>${esc(plEdNom(ed, f.de))} → ${esc(plEdNom(ed, f.vers))}</h3>
      <span class="pl-puce" data-teinte="${boucle ? 'violet' : 'neutre'}">${esc(tr(boucle ? 'pled.fleche.de-boucle' : 'pled.fleche.fleche'))}</span></header>
    ${ajuste ? `<p class="pl-pan-ajuste"><span>${esc(tr('pled.ajust.marque'))}</span><button type="button" class="btn btn-sm btn-ghost" data-retablir-fleche="${esc(f.id)}">${esc(tr('pled.ajust.retablir'))}</button></p>` : ''}
    ${boucle ? `<p class="pl-pan-note">${esc(tr('pled.fleche.boucle-note'))}</p>` : ''}
    <div data-messages></div>
    <section class="pl-pan-bloc">
      <div class="pl-champ"><label class="pl-champ-lib" for="${ed.uid}-f-issue">${esc(tr('pled.fleche.issue'))}</label>
        <select class="pl-saisie" id="${ed.uid}-f-issue" data-fl="issue" ${off}>${issues.map((i) => `<option value="${esc(i.cle)}" ${i.cle === f.issue ? 'selected' : ''}>${esc(plEdNomIssue(i.cle))}</option>`).join('')}
          ${issues.some((i) => i.cle === f.issue) ? '' : `<option value="${esc(f.issue)}" selected>${esc(f.issue)}</option>`}</select></div>
      <div class="pl-champ"><label class="pl-champ-lib" for="${ed.uid}-f-vers">${esc(tr('pled.fleche.arrivee'))}</label>
        <select class="pl-saisie" id="${ed.uid}-f-vers" data-fl="vers" ${off}>${autres.map((a) => `<option value="${esc(a.cle)}" ${a.cle === f.vers ? 'selected' : ''}>${esc(a.nom || plEdNomType(a.type))}</option>`).join('')}
          ${autres.some((a) => a.cle === f.vers) ? '' : `<option value="${esc(f.vers)}" selected>${esc(plEdNom(ed, f.vers))}</option>`}</select></div>
      <div class="pl-champ"><label class="pl-champ-lib" for="${ed.uid}-f-lib">${esc(tr('pled.fleche.libelle'))}</label>
        <input type="text" class="pl-saisie" id="${ed.uid}-f-lib" data-fl="libelle" autocomplete="off" placeholder="${esc(plEdNomIssue(f.issue))}" value="${esc(f.libelle || '')}" ${off} /></div>
    </section>
    ${boucle ? `<section class="pl-pan-bloc" data-bloc="boucle"><h5>${esc(tr('pled.fleche.boucle'))}</h5>
      <div class="pl-champ pl-champ-ligne"><label class="pl-champ-lib" for="${ed.uid}-f-max">${esc(tr('pled.boucle.passages'))}</label>
        <span class="pl-nb"><button type="button" data-fl-pas="-1" aria-label="${esc(tr('pled.nombre.moins'))}" ${off}>−</button><input type="number" id="${ed.uid}-f-max" data-fl="max" min="1" max="20" value="${esc(f.max)}" ${off} /><button type="button" data-fl-pas="1" aria-label="${esc(tr('pled.nombre.plus'))}" ${off}>+</button></span></div>
      <fieldset class="pl-pan-radio"><legend>${esc(tr('pled.fleche.epuisee'))}</legend>
        <label class="pl-case"><input type="radio" name="${nomBoucle}" data-fl="epuisee-mode" value="a_toi" ${f.epuisee == null ? 'checked' : ''} ${off} /><span>${esc(tr('pled.fleche.epuisee-a-toi'))}</span></label>
        <label class="pl-case"><input type="radio" name="${nomBoucle}" data-fl="epuisee-mode" value="noeud" ${f.epuisee != null ? 'checked' : ''} ${off} /><span>${esc(tr('pled.fleche.epuisee-noeud'))}</span></label>
        <select class="pl-saisie" data-fl="epuisee" aria-label="${esc(tr('pled.fleche.epuisee-noeud'))}" ${off} ${f.epuisee == null ? 'hidden' : ''}>${autres.filter((a) => a.cle !== f.vers).map((a) => `<option value="${esc(a.cle)}" ${a.cle === f.epuisee ? 'selected' : ''}>${esc(a.nom || plEdNomType(a.type))}</option>`).join('')}</select>
      </fieldset>
      <details class="pl-pan-details"><summary>${esc(tr('pled.fleche.boucle-aide'))}</summary>${['phrase', 'nombre', 'epuisee'].map((k) => `<p>${esc(plEdLib(`pl.aide.boucle.${k}`, ''))}</p>`).join('')}</details>
    </section>` : ''}
    <section class="pl-pan-bloc" data-bloc="pause"><h5>${esc(tr('pled.fleche.pause'))}</h5>
      <div class="pl-pan-ligne"><select class="pl-saisie" data-fl="pause" aria-label="${esc(tr('pled.fleche.pause'))}" ${off}>
        ${['aucune', 'attendre', 'confirmer'].map((p) => `<option value="${p}" ${p === pause ? 'selected' : ''}>${esc(plEdLib(`pled.fleche.pause.${p}`, p))}</option>`).join('')}</select>
        <label class="pl-pan-delai" ${pause === 'attendre' ? '' : 'hidden'}><input type="number" class="pl-saisie" data-fl="minutes" min="1" value="${esc(f.pause && f.pause.minutes ? f.pause.minutes : 10)}" aria-label="${esc(tr('pled.fleche.minutes'))}" ${off} /><span>${esc(tr('pled.commun.min'))}</span></label></div>
    </section>
    <section class="pl-pan-bloc" data-bloc="etat"><h5>${esc(tr('pled.fleche.etat'))}</h5>
      <label title="${esc(tr('pled.fleche.inactive-title'))}" class="pl-case"><input type="checkbox" data-fl="inactive" ${f.inactive ? 'checked' : ''} ${off} /><span>${esc(tr('pled.fleche.inactive'))}</span></label></section>
    ${ed.editable ? `<footer class="pl-pan-pied"><button type="button" class="btn btn-sm" data-pan="inverser" ${off}>${esc(tr('pled.fleche.inverser'))}</button>
      <button type="button" class="btn btn-sm" data-pan="inserer" ${off}>${esc(tr('pled.fleche.inserer'))}</button><span class="pl-aide-espace"></span>
      <button type="button" class="btn btn-sm btn-danger" data-pan="supprimer" ${off}>${esc(tr('pled.pan.supprimer'))}</button></footer>` : ''}`;
}

/* Changer le type d'un nœud : le nom, la case et les flèches dont l'issue existe encore sont gardés ; les
   autres flèches sont retirées, après confirmation. Les réglages de même clé et de même type de champ suivent. */
async function plEdChangerType(ed, cle, ancre) {
  const n = plEdNoeud(ed, cle);
  if (!n || ed.estVerrouille(cle)) return;
  const type = await plEdChoisirType(ed, { ancre, sauf: n.type, titre: tr('pled.pan.changer-type') });
  if (!type || !plEdNoeud(ed, cle)) return;
  const issues = plEdIssues(ed, type);
  const perdues = ed.doc.fleches.filter((f) => f.de === cle && !issues.includes(f.issue));
  if (perdues.length && !(await confirmDialog({
    title: tr('pled.type.confirmer-titre'), confirmLabel: tr('pled.type.confirmer-ok'),
    text: tr('pled.type.confirmer-texte', { n: perdues.length, type: plEdNomType(type), issues: [...new Set(perdues.map((f) => plEdNomIssue(f.issue)))].join(', ') }),
  }))) return;
  ed.changer(() => {
    const cible = plEdNoeud(ed, cle), avant = plEdDecl(ed, cible.type), apres = plEdDecl(ed, type);
    const params = plEdParamsDefaut(ed, type);
    for (const c of apres.champs) {
      const meme = avant && avant.champs.find((a) => a.cle === c.cle && a.type === c.type);
      if (meme && cible.params && cible.params[c.cle] !== undefined && (c.type !== 'choix' || (c.choix || []).includes(cible.params[c.cle]))) params[c.cle] = cible.params[c.cle];
    }
    cible.type = type; cible.params = params;
    if (cible.entrees) { for (const k of Object.keys(cible.entrees)) if (!apres.entrees.some((e) => e.cle === k)) delete cible.entrees[k]; }
    ed.doc.fleches = ed.doc.fleches.filter((f) => !(f.de === cle && !issues.includes(f.issue)));
    plEdNettoyerBoucles(ed);
  }, { structure: true });
}

function plEdPanneauRendre(ed) {
  const pan = ed.els.panneau;
  if (!ed.panneauCable) { ed.panneauCable = true; plEdPanneauCabler(ed); }
  const haut = pan.scrollTop, memeSel = JSON.stringify(ed.sel) === ed.panneauSel;
  ed.panneauSel = JSON.stringify(ed.sel);
  if (ed.aide && ed.aide.bouton && pan.contains(ed.aide.bouton)) plEdAideFermer(ed, false);
  const n = ed.sel && ed.sel.genre === 'noeud' ? plEdNoeud(ed, ed.sel.cle) : null;
  const f = ed.sel && ed.sel.genre === 'fleche' ? plEdFleche(ed, ed.sel.id) : null;
  pan.dataset.sel = n ? 'noeud' : f ? 'fleche' : '';
  if (n && ed.multi.size > 1) pan.innerHTML = plEdPanMultiHtml(ed);
  else if (n) { pan.innerHTML = plEdPanNoeudHtml(ed, n); plEdChampsCabler(ed, pan, n); }
  else if (f) pan.innerHTML = plEdPanFlecheHtml(ed, f);
  else pan.innerHTML = plEdPanVideHtml(ed);
  pan.scrollTop = memeSel ? haut : 0;
  plEdPanneauMessages(ed);
}

function plEdPanneauCabler(ed) {
  const pan = ed.els.panneau;
  const noeud = () => (ed.sel && ed.sel.genre === 'noeud' ? plEdNoeud(ed, ed.sel.cle) : null);
  const fleche = () => (ed.sel && ed.sel.genre === 'fleche' ? plEdFleche(ed, ed.sel.id) : null);
  const surFleche = (fn, opts) => { const id = ed.sel.id; ed.changer(() => { const f = plEdFleche(ed, id); if (f) fn(f); }, opts || {}); };
  const refocus = (sel) => { const el = pan.querySelector(sel); if (el) el.focus({ preventScroll: true }); };

  pan.addEventListener('input', (e) => {
    const c = e.target;
    const n = noeud(), f = fleche();
    if (n && c.dataset.commun && c.type !== 'checkbox') {
      const champ = c.dataset.commun, cle = n.cle;
      const v = champ === 'delai_min' ? (c.value === '' ? null : Math.max(1, Math.round(Number(c.value)) || 1)) : c.value;
      ed.changer(() => { const x = plEdNoeud(ed, cle); if (v == null || (v === '' && champ !== 'nom')) delete x[champ]; else x[champ] = v; }, { panneau: false, fusion: `commun:${cle}:${champ}` });
      if (champ === 'nom') pan.querySelector('[data-titre]').textContent = c.value || plEdNomType(n.type);
    } else if (f && c.dataset.fl === 'libelle') surFleche((x) => { if (c.value) x.libelle = c.value; else delete x.libelle; }, { panneau: false, fusion: `fl:${f.id}:libelle` });
    else if (f && c.dataset.fl === 'max') {
      const v = Math.round(Number(c.value));
      if (v >= 1 && v <= 20) surFleche((x) => { x.max = v; }, { panneau: false, fusion: `fl:${f.id}:max` });
    } else if (f && c.dataset.fl === 'minutes') {
      const v = Math.max(1, Math.round(Number(c.value)) || 1);
      surFleche((x) => { x.pause = { minutes: v }; }, { panneau: false, fusion: `fl:${f.id}:minutes` });
    }
  });

  pan.addEventListener('change', async (e) => {
    const c = e.target;
    const n = noeud(), f = fleche();
    if (n && c.dataset.commun === 'inactif') {
      const cle = n.cle;
      // Le panneau est redessiné (en ajustement, le bouton « Rétablir » de ce nœud en dépend) ; la case garde le focus.
      ed.changer(() => { const x = plEdNoeud(ed, cle); if (c.checked) x.inactif = true; else delete x.inactif; });
      const caseInactif = pan.querySelector('[data-commun="inactif"]');
      if (caseInactif) caseInactif.focus();
    } else if (n && c.dataset.entree) {
      const cle = n.cle, entree = c.dataset.entree, [de, sortie] = c.value.split('|');
      ed.changer(() => {
        const x = plEdNoeud(ed, cle);
        x.entrees = x.entrees || {};
        if (c.value) x.entrees[entree] = { de, sortie }; else delete x.entrees[entree];
        if (!Object.keys(x.entrees).length) delete x.entrees;
      }, { panneau: false });
    } else if (n && c.dataset.relier) {
      const issue = c.dataset.relier, cle = n.cle;
      let vers = c.value;
      c.value = '';
      if (vers === '__nouveau') {
        const type = await plEdChoisirType(ed, { ancre: c, titre: tr('pled.ensuite.nouveau') });
        if (!type) return;
        ed.changer(() => { const neuf = plEdAjouter(ed, type, null, plEdNoeud(ed, cle)); plEdRelier(ed, cle, issue, neuf.cle, null); }, { structure: true });
      } else if (vers) await plEdRelierDemande(ed, cle, issue, vers);
      vers = null;
      ed.panneau();
      refocus(`[data-ensuite="${CSS.escape(issue)}"] select`);
    } else if (f && c.dataset.fl === 'issue') { await plEdChangerFleche(ed, f.id, { issue: c.value }); ed.panneau(); refocus('[data-fl="issue"]'); }
    else if (f && c.dataset.fl === 'vers') { await plEdChangerFleche(ed, f.id, { vers: c.value }); ed.panneau(); refocus('[data-fl="vers"]'); }
    else if (f && c.dataset.fl === 'epuisee-mode') {
      const choix = pan.querySelector('[data-fl="epuisee"]');
      surFleche((x) => { x.epuisee = c.value === 'noeud' && choix.options.length ? choix.options[0].value : null; });
      refocus(`[data-fl="epuisee-mode"][value="${c.value}"]`);
    } else if (f && c.dataset.fl === 'epuisee') { surFleche((x) => { x.epuisee = c.value || null; }, { panneau: false }); }
    else if (f && c.dataset.fl === 'pause') {
      surFleche((x) => { if (c.value === 'confirmer') x.pause = { confirmer: true }; else if (c.value === 'attendre') x.pause = { minutes: 10 }; else delete x.pause; });
      refocus('[data-fl="pause"]');
    } else if (f && c.dataset.fl === 'inactive') surFleche((x) => { if (c.checked) x.inactive = true; else delete x.inactive; }, { panneau: false });
  });

  pan.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const n = noeud(), f = fleche();
    if (b.dataset.aide) plEdAideBasculer(ed, b.dataset.aide, b);
    else if (b.dataset.allerNoeud != null) ed.selectionner({ genre: 'noeud', cle: b.dataset.allerNoeud });
    else if (b.dataset.allerFleche != null) ed.selectionner({ genre: 'fleche', id: b.dataset.allerFleche });
    else if (b.dataset.delier != null) { const id = b.dataset.delier; ed.changer(() => plEdSupprimerFleche(ed, id), { structure: true }); }
    else if (b.dataset.flPas && f) {
      const v = Math.min(20, Math.max(1, Number(f.max) + Number(b.dataset.flPas)));
      surFleche((x) => { x.max = v; }, { panneau: false, fusion: `fl:${f.id}:max` });
      pan.querySelector('[data-fl="max"]').value = String(v);
    } else if (b.dataset.retablirRang != null) { const a = plEdAjustements(ed)[Number(b.dataset.retablirRang)]; if (a) ed.changer(() => plEdRetablir(ed, a), {}); }
    else if (b.dataset.retablirTout != null) ed.changer(() => { ed.doc = plEdNormaliser(ed.reference); }, {});
    else if (b.dataset.retablirNoeud != null || b.dataset.retablirFleche != null) {
      const a = plEdAjustements(ed).find((x) => (b.dataset.retablirNoeud != null ? x.cle === b.dataset.retablirNoeud : String(x.id) === b.dataset.retablirFleche));
      if (a) ed.changer(() => plEdRetablir(ed, a), {});
    } else if (b.dataset.pan === 'dupliquer') ed.dupliquer();
    else if (b.dataset.pan === 'copier') ed.copier();
    else if (b.dataset.pan === 'supprimer') ed.supprimerSelection();
    else if (b.dataset.pan === 'type' && n) plEdChangerType(ed, n.cle, b);
    else if (b.dataset.pan === 'inverser' && f) { await plEdInverser(ed, f.id); ed.panneau(); }
    else if (b.dataset.pan === 'inserer' && f) {
      const type = await plEdChoisirType(ed, { ancre: b, titre: tr('pled.fleche.inserer') });
      if (type) ed.insererSurFleche(f.id, type);
    }
  });
}
