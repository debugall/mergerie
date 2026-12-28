'use strict';
/* LES CHAMPS DU PANNEAU D'UN NŒUD (pipeline.md, « Le panneau d'un nœud ») : UN rendu par TYPE de champ du
   catalogue — jamais un formulaire écrit à la main par type de nœud. `PLED_CHAMPS[type]` donne le HTML d'un
   champ et son câblage ; `plEdChampHtml` / `plEdChampsCabler` les appliquent aux champs visibles
   (`visibleSi`) du nœud sélectionné. Les types à liste (dépôts, vérificateurs, conditions, formulaire)
   sont dans champs-listes.js.

   Une valeur vide retire la clé du document ; changer un champ dont dépend la visibilité d'un autre
   re-rend le panneau. Les variables `{{noeud.sortie}}` sont proposées par NOM de nœud et écrites par `cle`. */

const PLED_CHAMPS = {};

function plEdChampVisible(ed, n, c) {
  // Un seul binaire sur ce poste et rien de choisi : rien à choisir, le champ ne s'affiche pas.
  if (c.type === 'cli' && !(PL.clis || []).length && !(n.params || {})[c.cle]) return false;
  if (!c.visibleSi) return true;
  const d = plEdDecl(ed, n.type), params = n.params || {};
  const v = params[c.visibleSi.cle] !== undefined ? params[c.visibleSi.cle] : ((d.champs.find((x) => x.cle === c.visibleSi.cle) || {}).defaut);
  return c.visibleSi.parmi ? c.visibleSi.parmi.includes(v) : v === c.visibleSi.vaut;
}
function plEdChampLib(n, c) { return plEdLib(`pl.champ.${n.type}.${c.cle}`, String(c.cle).replace(/_/g, ' ')); }
function plEdChampValeur(n, c) { const v = (n.params || {})[c.cle]; return v !== undefined ? v : c.defaut; }

/* Écrire la valeur d'un champ dans le document. `rerendre` : le panneau est reconstruit (un autre champ en
   dépend), et le focus revient sur ce champ. */
function plEdChampPoser(ed, cle, c, v, rerendre) {
  const vide = v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);
  ed.changer(() => {
    const n = plEdNoeud(ed, cle);
    if (!n) return;
    n.params = n.params || {};
    if (vide && c.type !== 'case') delete n.params[c.cle]; else n.params[c.cle] = v;
  }, { panneau: !!rerendre, fusion: `champ:${cle}:${c.cle}` });
  if (rerendre && ed.els.panneau) {
    const champ = ed.els.panneau.querySelector(`[data-champ="${CSS.escape(c.cle)}"] [data-v]`);
    if (champ) champ.focus({ preventScroll: true });
  }
}

/* Les variables citées dans un texte, montrées par le NOM du nœud ; une variable introuvable se voit. */
function plEdVarsHtml(ed, texte) {
  const cites = plEdVariablesCitees(ed, texte);
  if (!cites.length) return '';
  return `<span class="pl-vars-titre">${esc(tr('pled.vars.citees'))}</span>${cites.map((v) => `<span class="pl-var" data-connue="${v.connue ? 1 : 0}" title="${esc(v.brut)}">${esc(v.affiche)}</span>`).join('')}`;
}

/* Un menu à recherche, ancré à un bouton : rend la valeur choisie, ou null. */
function plEdMenuListe(ed, { titre, ancre, items, vide }) {
  const precedent = ed.racine.querySelector('.pl-menu');
  if (precedent) precedent.dispatchEvent(new CustomEvent('pl-fermer'));
  const menu = document.createElement('div');
  menu.className = 'pl-menu';
  menu.setAttribute('role', 'dialog');
  menu.setAttribute('aria-label', titre);
  menu.innerHTML = `<p class="pl-menu-titre">${esc(titre)}</p>
    <input type="search" class="search pl-menu-cherche" autocomplete="off" placeholder="${esc(tr('pled.menu.chercher'))}" aria-label="${esc(tr('pled.menu.chercher'))}" />
    <div class="pl-menu-liste">${items.map((it, k) => `<button type="button" class="pl-menu-el" data-rang="${k}" data-cherche="${esc(plEdSansAccent(`${it.libelle} ${it.indice || ''} ${it.valeur}`))}"><span>${esc(it.libelle)}</span>${it.indice ? `<span class="pl-menu-indice">${esc(it.indice)}</span>` : ''}</button>`).join('')}
      <p class="pl-palette-vide" data-no-match ${items.length ? 'hidden' : ''}>${esc(vide || tr('pled.menu.aucun'))}</p></div>`;
  (ancre.closest('.pl-plein') || ed.racine).appendChild(menu);
  const r = ancre.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(r.bottom + 4, window.innerHeight - menu.offsetHeight - 8))}px`;
  const champ = menu.querySelector('.pl-menu-cherche'), liste = menu.querySelector('.pl-menu-liste');
  return new Promise((resoudre) => {
    const fermer = (it) => {
      document.removeEventListener('pointerdown', dehors, true);
      menu.remove();
      resoudre(it || null);
    };
    function dehors(e) { if (!menu.contains(e.target)) fermer(null); }
    const restants = () => $$('[data-rang]', liste).filter((b) => !b.hidden);
    menu.addEventListener('pl-fermer', () => fermer(null));
    champ.addEventListener('input', () => plEdFiltrerTypes(liste, champ.value));
    liste.addEventListener('click', (e) => { const b = e.target.closest('[data-rang]'); if (b) fermer(items[Number(b.dataset.rang)]); });
    menu.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); fermer(null); if (ancre.isConnected) ancre.focus(); }
      else if (e.key === 'Enter' && e.target === champ && restants().length === 1) { e.preventDefault(); fermer(items[Number(restants()[0].dataset.rang)]); }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const rs = restants(), i = rs.indexOf(document.activeElement);
        const suivant = rs[(i + (e.key === 'ArrowDown' ? 1 : -1) + rs.length) % rs.length] || rs[0];
        if (suivant) { e.preventDefault(); suivant.focus(); }
      }
    });
    document.addEventListener('pointerdown', dehors, true);
    champ.focus();
  });
}
/* Insérer une variable à l'endroit du curseur d'une zone de texte. */
async function plEdInsererVariable(ed, cle, zone, ancre) {
  const n = plEdNoeud(ed, cle);
  if (!n) return;
  const items = plEdVariables(ed, n).map((v) => ({ valeur: v.code, libelle: `${v.noeud} · ${v.sortie}`, indice: plEdLib(`pled.valtype.${v.type}`, v.type) }));
  const choix = await plEdMenuListe(ed, { titre: tr('pled.vars.inserer'), ancre, items, vide: tr('pled.vars.aucune') });
  if (!zone.isConnected) return;
  zone.focus();
  if (!choix) return;
  const a = zone.selectionStart != null ? zone.selectionStart : zone.value.length, b = zone.selectionEnd != null ? zone.selectionEnd : a;
  const texte = `{{${choix.valeur}}}`;
  zone.value = `${zone.value.slice(0, a)}${texte}${zone.value.slice(b)}`;
  zone.setSelectionRange(a + texte.length, a + texte.length);
  zone.dispatchEvent(new Event('input', { bubbles: true }));
}
/* L'éditeur plein écran d'un prompt : la même valeur, de la place pour l'écrire. */
function plEdPleinEcran(ed, cle, c, source) {
  const n = plEdNoeud(ed, cle);
  const voile = document.createElement('div');
  voile.className = 'pl-plein';
  voile.setAttribute('role', 'dialog');
  voile.setAttribute('aria-modal', 'true');
  voile.setAttribute('aria-label', tr('pled.prompt.plein-titre', { champ: plEdChampLib(n, c), nom: n.nom || plEdNomType(n.type) }));
  voile.innerHTML = `<div class="pl-plein-boite"><header><b>${esc(plEdChampLib(n, c))}</b><span class="muted">${esc(n.nom || plEdNomType(n.type))}</span></header>
    <textarea class="pl-saisie pl-plein-zone" spellcheck="false" ${source.disabled ? 'disabled' : ''}></textarea>
    <div class="pl-vars" data-vars></div>
    <footer><button type="button" class="btn btn-sm" data-plein-var ${source.disabled ? 'disabled' : ''}>${esc(tr('pled.vars.inserer'))}</button><span class="pl-aide-espace"></span>
      <button type="button" class="btn btn-sm btn-primary" data-plein-fermer>${esc(tr('pled.prompt.termine'))}</button></footer></div>`;
  ed.racine.appendChild(voile);
  const zone = voile.querySelector('textarea'), vars = voile.querySelector('[data-vars]');
  zone.value = source.value;
  vars.innerHTML = plEdVarsHtml(ed, zone.value);
  const fermer = () => { voile.remove(); if (source.isConnected) source.focus(); };
  zone.addEventListener('input', () => {
    source.value = zone.value;
    source.dispatchEvent(new Event('input', { bubbles: true }));
    vars.innerHTML = plEdVarsHtml(ed, zone.value);
  });
  voile.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); fermer(); } });
  voile.addEventListener('pointerdown', (e) => { if (e.target === voile) fermer(); });
  voile.querySelector('[data-plein-fermer]').addEventListener('click', fermer);
  voile.querySelector('[data-plein-var]').addEventListener('click', (e) => plEdInsererVariable(ed, cle, zone, e.currentTarget));
  zone.focus();
}

/* ---------- les types simples ---------- */

function plEdChampTexteCabler(x, el) {
  const champ = el.querySelector('[data-v]');
  champ.addEventListener('input', () => plEdChampPoser(x.ed, x.cle, x.c, champ.value, false));
}
PLED_CHAMPS.texte = {
  html: (x) => `<input type="text" class="pl-saisie" id="${x.id}" data-v autocomplete="off" value="${esc(x.v != null ? x.v : '')}" ${x.off} />`,
  cabler: plEdChampTexteCabler,
};
PLED_CHAMPS.horaire = {
  html: (x) => `<input type="text" class="pl-saisie pl-mono" id="${x.id}" data-v autocomplete="off" placeholder="weekly mon,thu 07:00" value="${esc(x.v != null ? x.v : '')}" ${x.off} /><p class="pl-champ-note">${esc(tr('pled.horaire.note'))}</p>`,
  cabler: plEdChampTexteCabler,
};
/* LE LIBELLÉ D'UN ÉVÉNEMENT DU CŒUR (« MR ouverte », « MR mergée »…) ; un événement de plugin garde son nom. */
function plEdLibelleEvenement(e) {
  const cle = `pled.evt.${String(e || '').replace(/\./g, '-')}`;
  const l = tr(cle);
  return l && l !== cle ? l : String(e || '');
}
PLED_CHAMPS.evenement = {
  html: (x) => `<input type="text" class="pl-saisie pl-mono" id="${x.id}" data-v autocomplete="off" list="${x.id}-liste" value="${esc(x.v != null ? x.v : '')}" ${x.off} />
    <datalist id="${x.id}-liste">${(x.ed.cat.evenements || []).map((e) => `<option value="${esc(e)}" label="${esc(plEdLibelleEvenement(e))}"></option>`).join('')}</datalist>${plEdLibelleEvenement(x.v) !== String(x.v || '') ? `<p class="pl-champ-note" data-evt-libelle>${esc(plEdLibelleEvenement(x.v))}</p>` : ''}<p class="pl-champ-note">${esc(tr('pled.evenement.note'))}</p>`,
  cabler: plEdChampTexteCabler,
};
/* UNE ZONE DE TEXTE QUI DONNE DE LA PLACE. Elle GRANDIT avec ce qu'on y écrit (`field-sizing: content`, bornée en CSS ;
   `rows` reste le plancher, et la taille des navigateurs qui ne le connaissent pas) ; tirée à la main par son coin,
   elle GARDE cette hauteur pour le nœud tant que l'éditeur est ouvert — le panneau est réécrit à chaque sélection, et
   la hauteur choisie repartait avec lui. */
function plEdChampLongHtml(x, lignes, plein) {
  const haut = (x.ed.hauteurs || {})[`${x.cle}.${x.c.cle}`];
  return `<textarea class="pl-saisie pl-saisie-longue" id="${x.id}" data-v rows="${lignes}" style="min-height:calc(${lignes} * 1.4em + 14px)${haut ? `;height:${esc(haut)}` : ''}"${haut ? ' data-tire' : ''} spellcheck="false" ${x.off}>${esc(x.v != null ? x.v : '')}</textarea>
    <div class="pl-champ-outils"><button type="button" class="btn btn-sm btn-ghost" data-var ${x.off}>${esc(tr('pled.vars.inserer'))}</button>
      ${plein ? `<button type="button" class="btn btn-sm btn-ghost" data-plein>${esc(tr('pled.prompt.plein'))}</button>` : ''}</div>
    <div class="pl-vars" data-vars>${plEdVarsHtml(x.ed, x.v)}</div>`;
}
function plEdChampLongCabler(x, el) {
  const champ = el.querySelector('[data-v]'), vars = el.querySelector('[data-vars]');
  // Le coin tiré pose `style.height` : on le retient, pour le reposer au prochain rendu du panneau.
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(() => { if (champ.isConnected && champ.style.height) { champ.dataset.tire = ''; (x.ed.hauteurs = x.ed.hauteurs || {})[`${x.cle}.${x.c.cle}`] = champ.style.height; } }).observe(champ);
  }
  champ.addEventListener('input', () => { plEdChampPoser(x.ed, x.cle, x.c, champ.value, false); vars.innerHTML = plEdVarsHtml(x.ed, champ.value); });
  el.querySelector('[data-var]').addEventListener('click', (e) => plEdInsererVariable(x.ed, x.cle, champ, e.currentTarget));
  const plein = el.querySelector('[data-plein]');
  if (plein) plein.addEventListener('click', () => plEdPleinEcran(x.ed, x.cle, x.c, champ));
}
PLED_CHAMPS.texte_long = { html: (x) => plEdChampLongHtml(x, 4, true), cabler: plEdChampLongCabler };
PLED_CHAMPS.prompt = { html: (x) => plEdChampLongHtml(x, 10, true), cabler: plEdChampLongCabler };

PLED_CHAMPS.nombre = {
  enLigne: true,
  html: (x) => `<span class="pl-nb"><button type="button" data-pas="-1" aria-label="${esc(tr('pled.nombre.moins'))}" ${x.off}>−</button>
    <input type="number" id="${x.id}" data-v ${x.c.min != null ? `min="${esc(x.c.min)}"` : ''} ${x.c.max != null ? `max="${esc(x.c.max)}"` : ''} value="${esc(x.v != null ? x.v : '')}" ${x.off} />
    <button type="button" data-pas="1" aria-label="${esc(tr('pled.nombre.plus'))}" ${x.off}>+</button></span>`,
  cabler: (x, el) => {
    const champ = el.querySelector('[data-v]');
    const poser = () => plEdChampPoser(x.ed, x.cle, x.c, champ.value === '' ? '' : Number(champ.value), false);
    champ.addEventListener('input', poser);
    for (const b of $$('[data-pas]', el)) {
      b.addEventListener('click', () => {
        let v = (champ.value === '' ? Number(x.c.defaut) || 0 : Number(champ.value)) + Number(b.dataset.pas);
        if (x.c.min != null) v = Math.max(x.c.min, v);
        if (x.c.max != null) v = Math.min(x.c.max, v);
        champ.value = String(v); poser();
      });
    }
  },
};
PLED_CHAMPS.case = {
  sansLibelle: true,
  html: (x) => `<label class="pl-case"><input type="checkbox" id="${x.id}" data-v ${x.v ? 'checked' : ''} ${x.off} /><span>${esc(x.lib)}</span></label>`,
  cabler: (x, el) => {
    const champ = el.querySelector('[data-v]');
    champ.addEventListener('change', () => plEdChampPoser(x.ed, x.cle, x.c, champ.checked, x.pilote));
  },
};
PLED_CHAMPS.choix = {
  html: (x) => `<select class="pl-saisie" id="${x.id}" data-v ${x.off}>${x.c.obligatoire || x.c.defaut !== undefined ? '' : `<option value="">${esc(tr('pled.choix.aucun'))}</option>`}
    ${(x.c.choix || []).map((v) => `<option value="${esc(v)}" ${String(x.v) === String(v) ? 'selected' : ''}>${esc(plEdLib(`pl.choix.${x.c.cle}.${v}`, String(v)))}</option>`).join('')}</select>`,
  cabler: (x, el) => {
    const champ = el.querySelector('[data-v]');
    champ.addEventListener('change', () => plEdChampPoser(x.ed, x.cle, x.c, champ.value, x.pilote));
  },
};
/* Un autre nœud du pipeline, d'un type donné, placé en amont (ou atteint par une boucle quand le champ l'admet). */
PLED_CHAMPS.noeud = {
  html: (x) => {
    const n = plEdNoeud(x.ed, x.cle);
    const amont = plEdAmont(x.ed, x.cle), aval = x.c.parBoucle ? plEdAtteints(x.ed, x.cle, 1, true) : new Set();
    const candidats = x.ed.doc.noeuds.filter((a) => a.cle !== n.cle && (!x.c.types || x.c.types.includes(a.type)) && (amont.has(a.cle) || aval.has(a.cle)));
    const perdu = x.v != null && x.v !== '' && !candidats.some((a) => a.cle === x.v);
    return `<select class="pl-saisie" id="${x.id}" data-v ${x.off}><option value="">${esc(tr(x.c.obligatoire ? 'pled.noeud.choisir' : 'pled.noeud.plus-proche'))}</option>
      ${candidats.map((a) => `<option value="${esc(a.cle)}" ${a.cle === x.v ? 'selected' : ''}>${esc(a.nom || plEdNomType(a.type))}</option>`).join('')}
      ${perdu ? `<option value="${esc(x.v)}" selected>${esc(tr('pled.noeud.hors-amont', { nom: plEdNom(x.ed, x.v) }))}</option>` : ''}</select>
      ${candidats.length ? '' : `<p class="pl-champ-note">${esc(tr('pled.noeud.aucun', { types: (x.c.types || []).map(plEdNomType).join(', ') }))}</p>`}`;
  },
  cabler: (x, el) => {
    const champ = el.querySelector('[data-v]');
    champ.addEventListener('change', () => plEdChampPoser(x.ed, x.cle, x.c, champ.value, false));
  },
};

/* ---------- les références du poste : dépôts, vérificateurs, profils, skills (chargées une fois par éditeur) ---------- */

function plEdRef(ed, nom, charger) {
  if (!ed.refs[nom]) ed.refs[nom] = Promise.resolve().then(charger).catch(() => []);
  return ed.refs[nom];
}
const plEdCleDepot = (r) => `${r.forge || 'gitlab'}:${r.project}`;
function plEdDepots(ed) { return plEdRef(ed, 'depots', async () => (repoOptions.length ? repoOptions : loadRepoOptions())); }
async function plEdDepotParCle(ed, cle) {
  const depots = await plEdDepots(ed);
  return depots.find((r) => plEdCleDepot(r) === cle) || depots.find((r) => r.project === cle) || depots.find((r) => String(r.id) === String(cle)) || null;
}
/* Les branches proposées à un champ : celles du dépôt de la ligne, et toujours ce qui est tapé — un nom de
   branche admet des variables et `{date}`, il ne se choisit pas forcément dans une liste. */
async function plEdBranchesDe(ed, cles, saisie) {
  const noms = new Set();
  for (const cle of cles.slice(0, 4)) {
    const depot = await plEdDepotParCle(ed, cle);
    if (!depot) continue;
    try { for (const b of (await branchesFor(depot.id)).branches || []) noms.add(b); } catch { /* forge injoignable : la saisie libre reste */ }
  }
  const options = [...noms].sort().map((b) => ({ value: b, label: b }));
  const q = String(saisie || '').trim();
  if (q && !noms.has(q)) options.unshift({ value: q, label: q, hint: tr('pled.branche.libre') });
  return options;
}
/* Les dépôts que ce nœud connaît sans attendre le lancement : les siens, puis ceux des nœuds en amont. */
function plEdDepotsConnus(ed, cle) {
  const out = [];
  const n = plEdNoeud(ed, cle);
  for (const a of [n, ...plEdNoeudsAmont(ed, cle)].filter(Boolean)) {
    const d = plEdDecl(ed, a.type);
    for (const c of (d ? d.champs : [])) if (c.type === 'depots') for (const x of (a.params || {})[c.cle] || []) if (x && x.depot && !out.includes(x.depot)) out.push(x.depot);
  }
  return out;
}
PLED_CHAMPS.branche = {
  html: (x) => `<div data-row>${comboHtml('pl-branche', { value: x.v != null ? x.v : '', label: x.v != null ? String(x.v) : '', ph: tr('pled.branche.chercher'), disabled: !!x.off, wrapClass: 'pl-combo' })}</div>
    <p class="pl-champ-note">${esc(tr('pled.branche.note'))}</p>`,
  cabler: (x, el) => {
    const saisie = el.querySelector('[data-combo="pl-branche"]'), valeur = el.querySelector('input.pl-branche');
    wireCombo(el, 'pl-branche', () => plEdBranchesDe(x.ed, plEdDepotsConnus(x.ed, x.cle), saisie.value));
    valeur.addEventListener('change', () => plEdChampPoser(x.ed, x.cle, x.c, valeur.value, false));
  },
};
PLED_CHAMPS.profil = {
  html: (x) => comboHtml('pl-profil', { value: x.v != null ? x.v : '', label: x.v != null ? String(x.v) : '', ph: tr('pled.profil.chercher'), disabled: !!x.off, wrapClass: 'pl-combo' }),
  cabler: (x, el) => {
    wireCombo(el, 'pl-profil', async () => {
      const agents = await plEdRef(x.ed, 'agents', () => api('/agents'));
      return [...(x.c.obligatoire ? [] : [{ value: '', label: tr('pled.profil.aucun') }]), ...(Array.isArray(agents) ? agents : []).map((a) => ({ value: a.name, label: a.name, hint: a.kind || '' }))];
    });
    const valeur = el.querySelector('input.pl-profil');
    valeur.addEventListener('change', () => { if (!valeur.value) { valeur.dataset.label = ''; el.querySelector('[data-combo]').value = ''; } plEdChampPoser(x.ed, x.cle, x.c, valeur.value, false); });
  },
};
/* LE CLI D'UN NŒUD D'IA : le NOM d'un autre binaire de ce poste. Vide : celui du pipeline (le champ du déclencheur),
   sinon le binaire par défaut. Un nom venu d'un collègue et absent d'ici reste affiché, et dit qu'il sera remplacé. */
PLED_CHAMPS.cli = {
  html: (x) => {
    const n = plEdNoeud(x.ed, x.cle);
    const duPipeline = !!n && String(n.type).startsWith('declencheur.');
    const absent = x.v && !(PL.clis || []).includes(x.v);
    return `${comboHtml('pl-cli', { value: x.v != null ? x.v : '', label: x.v != null ? String(x.v) : '', ph: tr(duPipeline ? 'pled.cli.defaut-poste' : 'pled.cli.defaut-pipeline'), disabled: !!x.off, wrapClass: 'pl-combo' })}
      <p class="pl-champ-note">${absent ? `<strong data-cli-absent>${esc(x.v)} : ${esc(tr('pled.cli.absent'))}.</strong> ` : ''}${esc(tr(duPipeline ? 'pled.cli.note-pipeline' : 'pled.cli.note'))}</p>`;
  },
  cabler: (x, el) => {
    const n = plEdNoeud(x.ed, x.cle);
    const duPipeline = !!n && String(n.type).startsWith('declencheur.');
    wireCombo(el, 'pl-cli', async () => [{ value: '', label: tr(duPipeline ? 'pled.cli.defaut-poste' : 'pled.cli.defaut-pipeline') },
      ...(PL.clis || []).map((nom) => ({ value: nom, label: nom }))]);
    const valeur = el.querySelector('input.pl-cli');
    valeur.addEventListener('change', () => { if (!valeur.value) { valeur.dataset.label = ''; el.querySelector('[data-combo]').value = ''; } plEdChampPoser(x.ed, x.cle, x.c, valeur.value, true); });
  },
};
PLED_CHAMPS.skill = {
  html: (x) => {
    const v = x.v && x.v.name ? x.v : null;
    return comboHtml('pl-skill', { value: v ? JSON.stringify({ name: v.name, depot: v.depot }) : '', label: v ? `${v.name} — ${String(v.depot || '').replace(/^[a-z]+:/, '')}` : '', ph: tr('pled.skill.chercher'), disabled: !!x.off, wrapClass: 'pl-combo' });
  },
  cabler: (x, el) => {
    wireCombo(el, 'pl-skill', async () => {
      const depots = await plEdDepots(x.ed);
      const skills = await plEdRef(x.ed, 'skills', async () => ((await api(`/skills?repos=${depots.map((r) => r.id).join(',')}`)).items || []).filter((s) => s.kind === 'skill' && s.source === 'repo'));
      return skills.map((s) => {
        const depot = depots.find((r) => r.id === s.repo_id);
        return { value: JSON.stringify({ name: s.name, depot: depot ? plEdCleDepot(depot) : s.project }), label: `${s.name} — ${s.project || ''}` };
      });
    });
    const valeur = el.querySelector('input.pl-skill');
    valeur.addEventListener('change', () => { let v = null; try { v = JSON.parse(valeur.value); } catch { v = null; } plEdChampPoser(x.ed, x.cle, x.c, v, false); });
  },
};

/* ---------- le rendu d'un champ, le câblage de tous ---------- */

function plEdChampContexte(ed, n, c) {
  const d = plEdDecl(ed, n.type);
  return {
    ed, cle: n.cle, c, id: `${ed.uid}-c-${c.cle}`, lib: plEdChampLib(n, c), v: plEdChampValeur(n, c),
    off: ed.estVerrouille(n.cle) ? 'disabled' : '',
    pilote: d.champs.some((autre) => autre.visibleSi && autre.visibleSi.cle === c.cle),
  };
}
function plEdChampHtml(ed, n, c) {
  const rendu = PLED_CHAMPS[c.type] || PLED_CHAMPS.texte;
  const x = plEdChampContexte(ed, n, c);
  const lib = rendu.sansLibelle ? '' : `<label class="pl-champ-lib" for="${x.id}">${esc(x.lib)}${c.obligatoire ? `<span class="pl-requis" title="${esc(tr('pled.champ.obligatoire'))}">*</span>` : ''}</label>`;
  return `<div class="pl-champ${rendu.enLigne ? ' pl-champ-ligne' : ''}" data-champ="${esc(c.cle)}" data-type-champ="${esc(c.type)}">${lib}${rendu.html(x)}<p class="pl-champ-err" data-erreur-champ role="alert" hidden></p></div>`;
}
function plEdChampsCabler(ed, racine, n) {
  const d = plEdDecl(ed, n.type);
  if (!d) return;
  for (const el of $$('[data-champ]', racine)) {
    const c = d.champs.find((x) => x.cle === el.dataset.champ);
    const rendu = c && (PLED_CHAMPS[c.type] || PLED_CHAMPS.texte);
    if (rendu && rendu.cabler) rendu.cabler(plEdChampContexte(ed, n, c), el);
  }
}
