'use strict';
/* LES CHAMPS À LISTE DU PANNEAU D'UN NŒUD (suite de champs.js) : `depots` (un dépôt, sa base, sa branche par
   ligne), `verificateurs` (cochés et ORDONNÉS), `conditions` (les lignes gauche · opérateur · droite d'une
   Condition, en ET ou en OU) et `formulaire` (les champs demandés au lancement d'un déclencheur manuel —
   il édite `definition.formulaire`, pas un paramètre du nœud).

   Règle du projet : un champ de recherche partout où l'on choisit un dépôt, une branche ou un vérificateur.
   Choix unique → `comboHtml` / `wireCombo` ; liste à cocher → un filtre qui MASQUE les lignes sans rien
   décocher (`filtrerLignes`). */

const PLED_CLES_FORM = { ticket: 'ticket', perimetre: 'depots', texte: 'texte', mr: 'mr', tickets: 'tickets' };

/* ---------- dépôts ---------- */

/* LA BASE N'EST DEMANDÉE QUE SI UN NŒUD LA LIT. Un dessin fait seulement de nœuds qui ne regardent qu'UNE branche par
   dépôt (« CI ? », une Sortie, un Pour chaque) n'a que faire d'une paire : deux champs y posaient la question « la CI
   est vérifiée sur laquelle ? ». Une base déjà saisie reste visible — on ne cache pas une valeur enregistrée. */
function plEdSansBase(ed, lignes) {
  const corps = ed.doc.noeuds.filter((n) => plEdFamille(ed, n.type) !== 'declencheur' && !n.inactif);
  return corps.length > 0 && corps.every((n) => { const d = plEdDecl(ed, n.type); return !!(d && d.sansBase); }) && !lignes.some((l) => l.base);
}
function plEdDepotsRendre(x, boite, lignes) {
  const off = !!x.off;
  const sansBase = plEdSansBase(x.ed, lignes);
  const nomDe = (cle) => String(cle || '').replace(/^[a-z]+:/, '');
  boite.innerHTML = `${lignes.map((l, k) => `<div class="pl-depot" data-row data-rang="${k}">
      <div class="pl-depot-tete">${comboHtml('pl-depot-id', { value: l.depot || '', label: nomDe(l.depot), ph: tr('pled.depots.chercher'), disabled: off, wrapClass: 'pl-combo' })}
        <button type="button" class="pl-retirer" data-retirer="${k}" aria-label="${esc(tr('pled.depots.retirer', { nom: nomDe(l.depot) || String(k + 1) }))}" title="${esc(tr('pled.depots.retirer', { nom: nomDe(l.depot) || String(k + 1) }))}" ${x.off}>×</button></div>
      <div class="pl-depot-refs">${sansBase ? '' : `<span>${esc(tr('pled.depots.base'))}</span>${comboHtml('pl-depot-base', { value: l.base || '', label: l.base || '', ph: tr('pled.depots.base-ph'), disabled: off, wrapClass: 'pl-combo' })}`}
        <span>${esc(tr('pled.depots.head'))}</span>${comboHtml('pl-depot-head', { value: l.head || '', label: l.head || '', ph: tr('pled.depots.head-ph'), disabled: off, wrapClass: 'pl-combo' })}</div>
    </div>`).join('')}
    <button type="button" class="btn btn-sm btn-ghost" data-ajouter-depot ${x.off}>${esc(tr('pled.depots.ajouter'))}</button>`;
  const ecrire = () => plEdChampPoser(x.ed, x.cle, x.c, lignes.filter((l) => l.depot).map((l) => ({ depot: l.depot, ...(l.base ? { base: l.base } : {}), ...(l.head ? { head: l.head } : {}) })), false);
  wireCombo(boite, 'pl-depot-id', async () => {
    const pris = new Set(lignes.map((l) => l.depot));
    return (await plEdDepots(x.ed)).map((r) => ({ value: plEdCleDepot(r), label: r.project, hint: pris.has(plEdCleDepot(r)) ? tr('pled.depots.deja') : (r.forge === 'github' ? 'GitHub' : '') }));
  });
  for (const cote of sansBase ? ['head'] : ['base', 'head']) {
    wireCombo(boite, `pl-depot-${cote}`, async (row) => {
      const l = lignes[Number(row.dataset.rang)] || {};
      const saisie = row.querySelector(`[data-combo="pl-depot-${cote}"]`).value;
      return [{ value: '', label: tr('pled.depots.ref-defaut') }, ...(await plEdBranchesDe(x.ed, l.depot ? [l.depot] : [], saisie))];
    });
  }
  boite.addEventListener('change', (e) => {
    const row = e.target.closest('[data-row]');
    if (!row || !e.target.matches('input[type="hidden"]')) return;
    const l = lignes[Number(row.dataset.rang)];
    if (e.target.classList.contains('pl-depot-id')) l.depot = e.target.value;
    else {
      const cote = e.target.classList.contains('pl-depot-base') ? 'base' : 'head';
      l[cote] = e.target.value;
      if (!e.target.value) { e.target.dataset.label = ''; row.querySelector(`[data-combo="pl-depot-${cote}"]`).value = ''; }
    }
    ecrire();
  });
  boite.querySelector('[data-ajouter-depot]').addEventListener('click', () => {
    lignes.push({ depot: '', base: '', head: '' });
    plEdDepotsReposer(x, boite, lignes);
    const champ = boite.querySelector(`[data-rang="${lignes.length - 1}"] [data-combo="pl-depot-id"]`);
    if (champ) champ.focus();
  });
  for (const b of $$('[data-retirer]', boite)) {
    b.addEventListener('click', () => { lignes.splice(Number(b.dataset.retirer), 1); plEdDepotsReposer(x, boite, lignes); ecrire(); });
  }
}
/* Re-rendre la liste dans un conteneur neuf : les écoutes de l'ancien partent avec lui. */
function plEdDepotsReposer(x, boite, lignes) {
  const neuf = boite.cloneNode(false);
  boite.replaceWith(neuf);
  plEdDepotsRendre(x, neuf, lignes);
}
PLED_CHAMPS.depots = {
  html: () => '<div class="pl-depots" data-depots></div>',
  cabler: (x, el) => plEdDepotsRendre(x, el.querySelector('[data-depots]'), plEdClone(Array.isArray(x.v) ? x.v : []).map((l) => ({ depot: l.depot || '', base: l.base || '', head: l.head || '' }))),
};

/* ---------- dossiers : ceux des répertoires locaux de CE poste (Codage hors dépôt) ---------- */

/* Tous les projets des répertoires locaux, `{ value: chemin absolu, label: « répertoire/projet » }`. La valeur est un
   CHEMIN : le même que celui que reçoit une session hors dépôt. */
const plEdNomDossier = (chemin) => String(chemin || '').split(/[\\/]/).filter(Boolean).slice(-2).join('/');
async function plEdDossiersDuPoste() {
  const out = [];
  for (const r of await loadLocalRoots()) {
    let projets = [];
    try { projets = await localProjectsOf(r.id); } catch { /* répertoire illisible : aucun projet */ }
    for (const p of projets) out.push({ value: p.path, label: `${r.label || plEdNomDossier(r.path).split('/').pop()}/${p.name}`, hint: p.git ? (p.branch || 'git') : '' });
  }
  return out;
}
function plEdDossiersRendre(x, boite, lignes) {
  const off = !!x.off;
  boite.innerHTML = `${lignes.map((l, k) => `<div class="pl-depot" data-row data-rang="${k}">
      <div class="pl-depot-tete">${comboHtml('pl-dossier', { value: l, label: plEdNomDossier(l), ph: tr('pled.dossiers.chercher'), disabled: off, wrapClass: 'pl-combo' })}
        <button type="button" class="pl-retirer" data-retirer="${k}" aria-label="${esc(tr('pled.dossiers.retirer', { nom: plEdNomDossier(l) || String(k + 1) }))}" title="${esc(tr('pled.dossiers.retirer', { nom: plEdNomDossier(l) || String(k + 1) }))}" ${x.off}>×</button></div>
    </div>`).join('')}
    <button type="button" class="btn btn-sm btn-ghost" data-ajouter-dossier ${x.off}>${esc(tr('pled.dossiers.ajouter'))}</button>
    <p class="pl-champ-note">${esc(tr('pled.dossiers.note'))}</p>`;
  const ecrire = () => plEdChampPoser(x.ed, x.cle, x.c, lignes.filter(Boolean), false);
  wireCombo(boite, 'pl-dossier', async () => {
    const pris = new Set(lignes);
    const connus = await plEdDossiersDuPoste();
    if (!connus.length) return [{ value: '', label: tr('pled.dossiers.aucun-repertoire') }];
    return connus.map((d) => ({ ...d, hint: pris.has(d.value) ? tr('pled.dossiers.deja') : d.hint }));
  });
  boite.addEventListener('change', (e) => {
    const row = e.target.closest('[data-row]');
    if (!row || !e.target.matches('input[type="hidden"]')) return;
    lignes[Number(row.dataset.rang)] = e.target.value;
    ecrire();
  });
  boite.querySelector('[data-ajouter-dossier]').addEventListener('click', () => {
    lignes.push('');
    plEdDossiersReposer(x, boite, lignes);
    const champ = boite.querySelector(`[data-rang="${lignes.length - 1}"] [data-combo="pl-dossier"]`);
    if (champ) champ.focus();
  });
  for (const b of $$('[data-retirer]', boite)) {
    b.addEventListener('click', () => { lignes.splice(Number(b.dataset.retirer), 1); plEdDossiersReposer(x, boite, lignes); ecrire(); });
  }
}
function plEdDossiersReposer(x, boite, lignes) {
  const neuf = boite.cloneNode(false);
  boite.replaceWith(neuf);
  plEdDossiersRendre(x, neuf, lignes);
}
PLED_CHAMPS.dossiers = {
  html: () => '<div class="pl-depots" data-dossiers></div>',
  cabler: (x, el) => plEdDossiersRendre(x, el.querySelector('[data-dossiers]'), (Array.isArray(x.v) ? x.v : []).map((p) => String(p || ''))),
};

/* ---------- vérificateurs : cochés, ordonnés, filtrés sans décocher ---------- */

function plEdVerifsRendre(x, boite, connus, choisis) {
  const noms = connus.map((v) => v.name);
  const restants = connus.filter((v) => !choisis.includes(v.name)).sort((a, b) => a.name.localeCompare(b.name));
  const ligne = (nom, v, rang) => {
    const coche = rang >= 0;
    const indice = v ? (v.kind || '') : tr('pled.verifs.introuvable');
    return `<div class="pl-verif" data-nom="${esc(nom)}" data-cherche="${esc(`${nom} ${indice}`.toLowerCase())}"${coche ? ' data-coche="1"' : ''}${v ? '' : ' data-introuvable="1"'}>
      <label class="pl-case"><input type="checkbox" data-verif="${esc(nom)}" ${coche ? 'checked' : ''} ${x.off} /><span class="pl-verif-nom">${esc(nom)}</span></label>
      <span class="pl-verif-indice">${esc(indice)}</span>
      ${coche ? `<span class="pl-verif-rang" aria-hidden="true">${rang + 1}</span>
      <button type="button" class="pl-monter" data-monter="${esc(nom)}" aria-label="${esc(tr('pled.verifs.monter', { nom }))}" title="${esc(tr('pled.verifs.monter', { nom }))}" ${rang === 0 ? 'disabled' : x.off}>↑</button>
      <button type="button" class="pl-monter" data-descendre="${esc(nom)}" aria-label="${esc(tr('pled.verifs.descendre', { nom }))}" title="${esc(tr('pled.verifs.descendre', { nom }))}" ${rang === choisis.length - 1 ? 'disabled' : x.off}>↓</button>` : ''}
    </div>`;
  };
  const filtre = boite.querySelector('.pl-verifs-filtre');
  const saisie = filtre ? filtre.value : '';
  boite.innerHTML = `<input type="search" class="search pl-verifs-filtre" autocomplete="off" placeholder="${esc(tr('pled.verifs.filtrer', { n: noms.length }))}" aria-label="${esc(tr('pled.verifs.filtrer', { n: noms.length }))}" />
    <div class="pl-verifs-liste">${choisis.map((nom, k) => ligne(nom, connus.find((v) => v.name === nom), k)).join('')}${restants.map((v) => ligne(v.name, v, -1)).join('')}
      <p class="pl-palette-vide" data-no-match hidden>${esc(tr('pled.verifs.aucun'))}</p>
      ${connus.length || choisis.length ? '' : `<p class="pl-champ-note">${esc(tr('pled.verifs.vide'))}</p>`}</div>`;
  const champ = boite.querySelector('.pl-verifs-filtre'), liste = boite.querySelector('.pl-verifs-liste');
  champ.value = saisie;
  filtrerLignes(champ, liste);
  champ.addEventListener('input', () => filtrerLignes(champ, liste));
  const poser = (focus) => {
    plEdChampPoser(x.ed, x.cle, x.c, [...choisis], false);
    plEdVerifsRendre(x, boite, connus, choisis);
    const cible = focus && boite.querySelector(focus);
    if (cible) cible.focus();
  };
  liste.addEventListener('change', (e) => {
    const nom = e.target.dataset.verif;
    if (nom == null) return;
    const i = choisis.indexOf(nom);
    if (e.target.checked && i < 0) choisis.push(nom); else if (!e.target.checked && i >= 0) choisis.splice(i, 1);
    poser(`[data-verif="${CSS.escape(nom)}"]`);
  });
  liste.addEventListener('click', (e) => {
    const haut = e.target.closest('[data-monter]'), bas = e.target.closest('[data-descendre]');
    if (!haut && !bas) return;
    const nom = (haut || bas).dataset[haut ? 'monter' : 'descendre'], i = choisis.indexOf(nom), j = i + (haut ? -1 : 1);
    if (i < 0 || j < 0 || j >= choisis.length) return;
    [choisis[i], choisis[j]] = [choisis[j], choisis[i]];
    poser(`[data-${haut ? 'monter' : 'descendre'}="${CSS.escape(nom)}"]:not(:disabled), [data-verif="${CSS.escape(nom)}"]`);
  });
}
PLED_CHAMPS.verificateurs = {
  html: () => `<div class="pl-verifs" data-verifs><p class="pl-champ-note">${esc(tr('pled.chargement'))}</p></div>`,
  cabler: async (x, el) => {
    const connus = await plEdRef(x.ed, 'verificateurs', () => api('/verifiers'));
    const boite = el.querySelector('[data-verifs]');
    if (boite && boite.isConnected) plEdVerifsRendre(x, boite, Array.isArray(connus) ? connus : [], Array.isArray(x.v) ? [...x.v] : []);
  },
};

/* ---------- conditions ---------- */

/* Le type d'une sortie citée à gauche : celui de la sortie, ou celui de son sous-champ (comme la validation). */
function plEdTypeGauche(ed, gauche) {
  const [cle, sortie, sous] = String(gauche || '').split('.');
  const n = plEdNoeud(ed, cle);
  const s = n ? plEdSorties(ed, n).find((o) => o.cle === sortie) : null;
  if (!s) return 'texte';
  if (!sous) return s.type;
  if (s.type === 'verdict' && sous === 'casses') return 'liste';
  return s.type === 'verdict' && sous === 'ok' ? 'nombre' : 'texte';
}
function plEdOperateurs(ed, type) { const ops = ed.cat.operateurs || {}; return ops[type] || ops.texte || []; }
function plEdConditionsRendre(x, boite, etat) {
  const ed = x.ed;
  const sans = ed.cat.sans_droite || [];
  const sources = plEdVariables(ed, plEdNoeud(ed, x.cle)).filter((v) => !PLED_CONTEXTE.includes(v.code));
  const ligne = (l, k) => {
    const type = plEdTypeGauche(ed, l.gauche), ops = plEdOperateurs(ed, type);
    const connue = !l.gauche || sources.some((s) => s.code === l.gauche);
    const nombre = type === 'nombre' || l.op === 'compte>=';
    return `<div class="pl-cond-ligne" data-rang="${k}">
      <select class="pl-saisie" data-gauche aria-label="${esc(tr('pled.cond.gauche'))}" ${x.off}><option value="">${esc(tr('pled.cond.choisir'))}</option>
        ${sources.map((s) => `<option value="${esc(s.code)}" ${s.code === l.gauche ? 'selected' : ''}>${esc(`${s.noeud} · ${s.sortie}`)}</option>`).join('')}
        ${connue ? '' : `<option value="${esc(l.gauche)}" selected>${esc(tr('pled.cond.inconnue', { gauche: l.gauche }))}</option>`}</select>
      <select class="pl-saisie" data-op aria-label="${esc(tr('pled.cond.op'))}" ${x.off}>${ops.map((o) => `<option value="${esc(o)}" ${o === l.op ? 'selected' : ''}>${esc(plEdLib(`pl.op.${PLED_OPS[o] || o}`, o))}</option>`).join('')}</select>
      ${sans.includes(l.op) ? '' : `<input class="pl-saisie" data-droite type="${nombre ? 'number' : 'text'}" aria-label="${esc(tr('pled.cond.droite'))}" value="${esc(l.droite != null ? l.droite : '')}" ${x.off} />`}
      <button type="button" class="pl-retirer" data-retirer="${k}" aria-label="${esc(tr('pled.cond.retirer'))}" title="${esc(tr('pled.cond.retirer'))}" ${x.off}>×</button></div>`;
  };
  boite.innerHTML = `${etat.lignes.length > 1 ? `<select class="pl-saisie pl-cond-mode" data-mode aria-label="${esc(tr('pled.cond.mode'))}" ${x.off}>
      <option value="tous" ${etat.mode === 'tous' ? 'selected' : ''}>${esc(tr('pled.cond.tous'))}</option><option value="un" ${etat.mode === 'un' ? 'selected' : ''}>${esc(tr('pled.cond.un'))}</option></select>` : ''}
    ${etat.lignes.map(ligne).join('')}
    <button type="button" class="btn btn-sm btn-ghost" data-ajouter-ligne ${x.off}>${esc(tr('pled.cond.ajouter'))}</button>
    ${sources.length ? '' : `<p class="pl-champ-note">${esc(tr('pled.cond.sans-amont'))}</p>`}`;
  const ecrire = () => {
    const pleines = etat.lignes.filter((l) => l.gauche).map((l) => (sans.includes(l.op) ? { gauche: l.gauche, op: l.op } : { gauche: l.gauche, op: l.op, droite: l.droite }));
    plEdChampPoser(ed, x.cle, x.c, pleines.length ? { [etat.mode]: pleines } : null, false);
  };
  const reposer = (focus) => {
    const neuf = boite.cloneNode(false);
    boite.replaceWith(neuf);
    plEdConditionsRendre(x, neuf, etat);
    const cible = focus && neuf.querySelector(focus);
    if (cible) cible.focus();
  };
  boite.addEventListener('change', (e) => {
    if (e.target.matches('[data-mode]')) { etat.mode = e.target.value; ecrire(); return; }
    const rang = e.target.closest('[data-rang]');
    const l = rang && etat.lignes[Number(rang.dataset.rang)];
    if (!l) return;
    if (e.target.matches('[data-gauche]')) {
      l.gauche = e.target.value;
      const ops = plEdOperateurs(ed, plEdTypeGauche(ed, l.gauche));
      if (!ops.includes(l.op)) { l.op = ops[0]; l.droite = ''; }
      ecrire(); reposer(`[data-rang="${rang.dataset.rang}"] [data-op]`);
    } else if (e.target.matches('[data-op]')) { l.op = e.target.value; ecrire(); reposer(`[data-rang="${rang.dataset.rang}"] [data-op]`); }
  });
  boite.addEventListener('input', (e) => {
    if (!e.target.matches('[data-droite]')) return;
    const l = etat.lignes[Number(e.target.closest('[data-rang]').dataset.rang)];
    l.droite = e.target.type === 'number' && e.target.value !== '' ? Number(e.target.value) : e.target.value;
    ecrire();
  });
  boite.addEventListener('click', (e) => {
    const retirer = e.target.closest('[data-retirer]');
    if (retirer) { etat.lignes.splice(Number(retirer.dataset.retirer), 1); ecrire(); reposer('[data-ajouter-ligne]'); return; }
    if (e.target.closest('[data-ajouter-ligne]')) { etat.lignes.push({ gauche: '', op: '', droite: '' }); reposer(`[data-rang="${etat.lignes.length - 1}"] [data-gauche]`); }
  });
}
PLED_CHAMPS.conditions = {
  html: () => '<div class="pl-cond" data-cond></div>',
  cabler: (x, el) => {
    const v = x.v || {};
    const etat = { mode: v.un ? 'un' : 'tous', lignes: plEdClone(v.un || v.tous || []) };
    if (!etat.lignes.length) etat.lignes.push({ gauche: '', op: '', droite: '' });
    plEdConditionsRendre(x, el.querySelector('[data-cond]'), etat);
  },
};

/* ---------- le formulaire de lancement (déclencheur manuel) ---------- */

function plEdFormulaireRendre(x, boite) {
  const ed = x.ed;
  const types = ed.cat.types_formulaire || Object.keys(PLED_CLES_FORM);
  const champs = ed.doc.formulaire || [];
  boite.innerHTML = `${champs.map((c, k) => `<div class="pl-form-ligne" data-rang="${k}">
      <input type="text" class="pl-saisie" data-libelle aria-label="${esc(tr('pled.form.libelle'))}" placeholder="${esc(tr('pled.form.libelle'))}" value="${esc(c.libelle || '')}" ${x.off} />
      <button type="button" class="pl-retirer" data-retirer="${k}" aria-label="${esc(tr('pled.form.retirer', { nom: c.libelle || c.cle }))}" title="${esc(tr('pled.form.retirer', { nom: c.libelle || c.cle }))}" ${x.off}>×</button>
      <select class="pl-saisie" data-type aria-label="${esc(tr('pled.form.type'))}" ${x.off}>${types.map((t) => `<option value="${esc(t)}" ${t === c.type ? 'selected' : ''}>${esc(plEdLib(`pl.typeform.${t}`, t))}</option>`).join('')}</select>
      <input type="text" class="pl-saisie pl-mono" data-cle aria-label="${esc(tr('pled.form.cle'))}" placeholder="${esc(tr('pled.form.cle'))}" value="${esc(c.cle || '')}" title="${esc(tr('pled.form.cle-titre', { cle: c.cle || '' }))}" ${x.off} />
      <label title="${esc(tr('pled.form.obligatoire-title'))}" class="pl-case"><input type="checkbox" data-obligatoire ${c.obligatoire ? 'checked' : ''} ${x.off} /><span>${esc(tr('pled.form.obligatoire'))}</span></label>
    </div>`).join('')}
    ${champs.length ? '' : `<p class="pl-champ-note">${esc(tr('pled.form.vide'))}</p>`}
    <button type="button" class="btn btn-sm btn-ghost" data-ajouter-champ ${x.off}>${esc(tr('pled.form.ajouter'))}</button>`;
  const changer = (fn, fusion) => ed.changer(() => { ed.doc.formulaire = ed.doc.formulaire || []; fn(ed.doc.formulaire); }, { panneau: false, fusion: fusion || null });
  const reposer = (focus) => {
    const neuf = boite.cloneNode(false);
    boite.replaceWith(neuf);
    plEdFormulaireRendre(x, neuf);
    const cible = focus && neuf.querySelector(focus);
    if (cible) cible.focus();
  };
  const rangDe = (el) => Number(el.closest('[data-rang]').dataset.rang);
  boite.addEventListener('input', (e) => {
    if (e.target.matches('[data-libelle]')) { const k = rangDe(e.target); changer((f) => { f[k].libelle = e.target.value; }, `form:libelle:${k}`); }
    else if (e.target.matches('[data-cle]')) { const k = rangDe(e.target); const cle = e.target.value.replace(/[^\w]/g, '_'); changer((f) => { f[k].cle = cle; }, `form:cle:${k}`); }
  });
  boite.addEventListener('change', (e) => {
    if (e.target.matches('[data-type]')) { const k = rangDe(e.target); changer((f) => { f[k].type = e.target.value; }); }
    else if (e.target.matches('[data-obligatoire]')) { const k = rangDe(e.target); changer((f) => { f[k].obligatoire = e.target.checked; }); }
  });
  boite.addEventListener('click', (e) => {
    const retirer = e.target.closest('[data-retirer]');
    if (retirer) { const k = Number(retirer.dataset.retirer); changer((f) => { f.splice(k, 1); }); reposer('[data-ajouter-champ]'); return; }
    if (!e.target.closest('[data-ajouter-champ]')) return;
    const type = types.find((t) => !champs.some((c) => c.type === t)) || 'texte';
    const prises = new Set((ed.doc.formulaire || []).map((c) => c.cle));
    let cle = PLED_CLES_FORM[type] || type;
    for (let i = 2; prises.has(cle); i += 1) cle = `${PLED_CLES_FORM[type] || type}_${i}`;
    changer((f) => { f.push({ cle, type, libelle: plEdLib(`pl.typeform.${type}`, type), obligatoire: false }); });
    reposer(`[data-rang="${(ed.doc.formulaire || []).length - 1}"] [data-libelle]`);
  });
}
PLED_CHAMPS.formulaire = {
  html: () => '<div class="pl-form" data-form></div>',
  cabler: (x, el) => plEdFormulaireRendre(x, el.querySelector('[data-form]')),
};
