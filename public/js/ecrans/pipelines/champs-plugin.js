'use strict';
/* LES CHAMPS DYNAMIQUES D'UN NŒUD DE PLUGIN : ce que le plugin ne connaît qu'une fois un autre champ rempli — les
   paramètres du job Jenkins choisi, et lequel d'entre eux reçoit la branche.
   — `valeurs` : un formulaire dont le plugin donne les sous-champs ; la valeur enregistrée est { nom: valeur } ; un
     sous-champ laissé vide n'est pas envoyé (le job prend sa valeur par défaut). Une valeur enregistrée que le plugin
     ne décrit plus reste visible (« absent »), avec de quoi la retirer ; « Ajouter » en pose une à la main — l'éditeur
     reste utilisable quand le plugin ne sait pas répondre (Jenkins injoignable).
   — `choix_dynamique` : une saisie avec ses propositions (datalist), libre pour la même raison.
   La description est demandée au serveur (`describe`) pour les valeurs des champs dont ils dépendent (`dependDe`), une
   fois par jeu de valeurs, puis à chaque changement de ces champs. */

/* Les valeurs dont dépendent les champs dynamiques du nœud, en une clé : même clé, même description. */
function plEdDescriptionCle(ed, n) {
  const deps = [...new Set(plEdDecl(ed, n.type).champs.flatMap((c) => c.dependDe || []))].sort();
  const params = n.params || {};
  return { deps, cle: `${n.type}|${JSON.stringify(deps.map((k) => params[k] === undefined ? null : params[k]))}` };
}
/* La description du nœud pour ses valeurs actuelles : une promesse, partagée par ses champs dynamiques. */
function plEdDescription(ed, n) {
  const { deps, cle } = plEdDescriptionCle(ed, n);
  const params = n.params || {};
  ed.descriptions = ed.descriptions || new Map();
  if (!ed.descriptions.has(cle)) {
    const corps = Object.fromEntries(deps.filter((k) => params[k] !== undefined).map((k) => [k, params[k]]));
    ed.descriptions.set(cle, api(`/pipeline-node-types/${encodeURIComponent(n.type)}/describe`, { method: 'POST', body: { params: corps } })
      .catch((e) => ({ formulaires: {}, choix: {}, erreur: (e && e.message) || String(e) })));
    if (ed.descriptions.size > 50) ed.descriptions.delete(ed.descriptions.keys().next().value);
  }
  return ed.descriptions.get(cle);
}

/* Rejouer `rafraichir` quand un champ dont celui-ci dépend change (sortie du champ, pas chaque frappe) — et seulement si sa
   valeur a vraiment changé : un `change` sans changement (un second blur) redessinerait le formulaire sous la saisie. */
function plEdDynSuivre(x, rafraichir) {
  if (!x.ed.els.panneau) return;
  const n0 = plEdNoeud(x.ed, x.cle);
  let vue = n0 ? plEdDescriptionCle(x.ed, n0).cle : null;
  const peutEtre = () => {
    const n = plEdNoeud(x.ed, x.cle);
    const cle = n ? plEdDescriptionCle(x.ed, n).cle : null;
    if (cle === vue) return;
    vue = cle;
    rafraichir();
  };
  for (const k of x.c.dependDe || []) {
    const el = x.ed.els.panneau.querySelector(`[data-champ="${CSS.escape(k)}"] [data-v]`);
    if (el) el.addEventListener('change', peutEtre);
  }
}

/* ---------- le formulaire (`valeurs`) ---------- */

function plEdDynSaisieHtml(s, v, off) {
  const val = v === undefined ? '' : v;
  const defaut = s.defaut !== undefined && s.defaut !== '' ? tr('pled.dyn.defaut', { valeur: String(s.defaut) }) : '';
  if (s.type === 'case') {
    const coche = v !== undefined ? !!v : !!s.defaut;
    return `<label class="pl-case"><input type="checkbox" data-dyn-v data-dyn-case ${coche ? 'checked' : ''} ${off} /><span>${esc(tr('pled.dyn.oui'))}</span></label>`;
  }
  if (s.type === 'choix') {
    return `<select class="pl-saisie" data-dyn-v ${off}><option value="">${esc(defaut || tr('pled.dyn.vide'))}</option>
      ${(s.choix || []).map((c) => `<option value="${esc(c)}" ${String(val) === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}
      ${val !== '' && !(s.choix || []).includes(String(val)) ? `<option value="${esc(val)}" selected>${esc(String(val))}</option>` : ''}</select>`;
  }
  if (s.type === 'texte_long') return `<textarea class="pl-saisie" rows="3" spellcheck="false" data-dyn-v data-dyn-texte placeholder="${esc(defaut)}" ${off}>${esc(String(val))}</textarea>`;
  return `<input type="text" class="pl-saisie" autocomplete="off" data-dyn-v data-dyn-texte placeholder="${esc(defaut)}" value="${esc(String(val))}" ${off} />`;
}
function plEdDynLigneHtml(s, v, { absent = false, off = '' } = {}) {
  return `<div class="pl-dyn-ligne" data-dyn-nom="${esc(s.nom)}" data-filtre-texte="${esc(`${s.nom} ${s.aide || ''}`.toLowerCase())}">
    <span class="pl-dyn-lib">${esc(s.nom)}${s.obligatoire ? `<span class="pl-requis" title="${esc(tr('pled.champ.obligatoire'))}">*</span>` : ''}</span>
    <div class="pl-dyn-saisie">${plEdDynSaisieHtml(s, v, off)}
      ${absent ? `<button type="button" class="btn btn-sm btn-ghost" data-dyn-retirer title="${esc(tr('pled.dyn.retirer'))}" aria-label="${esc(tr('pled.dyn.retirer'))}" ${off}>✕</button>` : ''}</div>
    ${absent ? `<p class="pl-champ-note pl-dyn-absent">${esc(tr('pled.dyn.absent'))}</p>` : (s.aide ? `<p class="pl-champ-note">${esc(s.aide)}</p>` : '')}
  </div>`;
}
PLED_CHAMPS.valeurs = {
  html: (x) => `<div class="pl-dyn" id="${x.id}" data-v-dyn>
      <p class="pl-champ-note" data-dyn-etat>${esc(tr('pled.dyn.lecture'))}</p>
      <input type="search" class="pl-saisie pl-dyn-filtre" data-dyn-filtre placeholder="${esc(tr('pled.dyn.filtrer'))}" aria-label="${esc(tr('pled.dyn.filtrer'))}" hidden />
      <div class="pl-dyn-lignes" data-dyn-lignes></div>
      <div class="pl-dyn-ajout"><input type="text" class="pl-saisie pl-mono" data-dyn-ajout placeholder="${esc(tr('pled.dyn.ajout-nom'))}" aria-label="${esc(tr('pled.dyn.ajout-nom'))}" autocomplete="off" ${x.off} />
        <button type="button" class="btn btn-sm btn-ghost" data-dyn-ajouter ${x.off}>${esc(tr('pled.dyn.ajouter'))}</button>
        <button type="button" class="btn btn-sm btn-ghost" data-var ${x.off}>${esc(tr('pled.vars.inserer'))}</button></div>
    </div>`,
  cabler: (x, el) => {
    const etat = el.querySelector('[data-dyn-etat]'), lignes = el.querySelector('[data-dyn-lignes]'), filtre = el.querySelector('[data-dyn-filtre]');
    const valeur = () => { const v = plEdChampValeur(plEdNoeud(x.ed, x.cle) || {}, x.c); return v && typeof v === 'object' && !Array.isArray(v) ? { ...v } : {}; };
    let decrits = [];
    let derniere = null;   // la dernière saisie texte touchée : « Insérer une variable » y écrit
    const poser = (nom, v) => {
      const o = valeur();
      if (v === undefined || v === '') delete o[nom]; else o[nom] = v;
      plEdChampPoser(x.ed, x.cle, x.c, Object.keys(o).length ? o : '', false);
    };
    const dessiner = () => {
      const o = valeur();
      const connus = new Set(decrits.map((s) => s.nom));
      const absents = Object.keys(o).filter((k) => !connus.has(k)).map((k) => ({ nom: k, type: typeof o[k] === 'boolean' ? 'case' : 'texte' }));
      lignes.innerHTML = [...decrits.map((s) => plEdDynLigneHtml(s, o[s.nom], { off: x.off })), ...absents.map((s) => plEdDynLigneHtml(s, o[s.nom], { absent: true, off: x.off }))].join('');
      filtre.hidden = decrits.length + absents.length <= 8;
      if (!filtre.hidden && filtre.value) filtre.dispatchEvent(new Event('input'));
      for (const l of $$('[data-dyn-nom]', lignes)) {
        const nom = l.dataset.dynNom, champ = l.querySelector('[data-dyn-v]');
        if (champ.dataset.dynCase !== undefined) champ.addEventListener('change', () => poser(nom, champ.checked));
        else champ.addEventListener(champ.tagName === 'SELECT' ? 'change' : 'input', () => poser(nom, champ.value));
        if (champ.dataset.dynTexte !== undefined) champ.addEventListener('focus', () => { derniere = champ; });
        const retirer = l.querySelector('[data-dyn-retirer]');
        if (retirer) retirer.addEventListener('click', () => { poser(nom, undefined); dessiner(); });
      }
    };
    const charger = async () => {
      const n = plEdNoeud(x.ed, x.cle);
      if (!n) return;
      etat.hidden = false; etat.textContent = tr('pled.dyn.lecture');
      const d = await plEdDescription(x.ed, n);
      if (!el.isConnected) return;
      decrits = (d.formulaires && d.formulaires[x.c.cle]) || [];
      if (d.erreur) etat.textContent = tr('pled.dyn.erreur', { raison: d.erreur });
      else if (!decrits.length) etat.textContent = tr('pled.dyn.aucun');
      else etat.hidden = true;
      dessiner();
    };
    filtre.addEventListener('input', () => {
      const q = filtre.value.trim().toLowerCase();
      for (const l of $$('[data-dyn-nom]', lignes)) l.hidden = !!q && !l.dataset.filtreTexte.includes(q);
    });
    const ajout = el.querySelector('[data-dyn-ajout]');
    const ajouter = () => {
      const nom = ajout.value.trim();
      if (!nom) return;
      if (valeur()[nom] === undefined) poser(nom, '');
      ajout.value = '';
      if (!decrits.some((s) => s.nom === nom)) decrits = [...decrits, { nom, type: 'texte' }];
      dessiner();
      const champ = lignes.querySelector(`[data-dyn-nom="${CSS.escape(nom)}"] [data-dyn-v]`);
      if (champ) champ.focus();
    };
    el.querySelector('[data-dyn-ajouter]').addEventListener('click', ajouter);
    ajout.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); ajouter(); } });
    el.querySelector('[data-var]').addEventListener('click', (e) => {
      const zone = derniere && derniere.isConnected ? derniere : lignes.querySelector('[data-dyn-texte]');
      if (zone) plEdInsererVariable(x.ed, x.cle, zone, e.currentTarget);
    });
    plEdDynSuivre(x, charger);
    charger();
  },
};

/* ---------- la liste (`choix_dynamique`) ---------- */

PLED_CHAMPS.choix_dynamique = {
  html: (x) => `<input type="text" class="pl-saisie pl-mono" id="${x.id}" data-v autocomplete="off" list="${x.id}-liste" value="${esc(x.v != null ? x.v : '')}" ${x.off} />
    <datalist id="${x.id}-liste"></datalist><p class="pl-champ-note" data-dyn-etat hidden></p>`,
  cabler: (x, el) => {
    const champ = el.querySelector('[data-v]'), liste = el.querySelector('datalist'), etat = el.querySelector('[data-dyn-etat]');
    let choix = [];
    const noter = () => {
      const v = champ.value.trim();
      const absent = v && choix.length && !choix.includes(v);
      etat.hidden = !absent; etat.textContent = absent ? tr('pled.dyn.absent') : '';
    };
    champ.addEventListener('input', () => { plEdChampPoser(x.ed, x.cle, x.c, champ.value, false); noter(); });
    const charger = async () => {
      const n = plEdNoeud(x.ed, x.cle);
      if (!n) return;
      const d = await plEdDescription(x.ed, n);
      if (!el.isConnected) return;
      choix = (d.choix && d.choix[x.c.cle]) || [];
      liste.innerHTML = choix.map((c) => `<option value="${esc(c)}"></option>`).join('');
      noter();
    };
    plEdDynSuivre(x, charger);
    charger();
  },
};
