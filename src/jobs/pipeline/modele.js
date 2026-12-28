'use strict';
/* LE MODÈLE D'UN PIPELINE : son document (`definition_json`), le graphe qu'il décrit, et ce que la
   validation refuse. Le même code sert à l'éditeur (par l'API), à l'import et au lancement.

   Document : { format, formulaire: [{ cle, type, libelle, obligatoire }],
                noeuds: [{ cle, type, nom, col, lig, params, entrees, inactif?, delai_min?, note? }],
                fleches: [{ id, de, issue, vers, max?, epuisee?, libelle?, pause?, inactive? }] }
   — `max` sur une flèche = flèche de BOUCLE ; le graphe « sans boucles » (les flèches sans `max`) n'a
     pas de cycle, et c'est sur lui que se calcule l'AMONT d'un nœud.
   — Une erreur laisse le pipeline en brouillon (non lançable) ; un avertissement ne bloque pas. Chaque
     message porte la `cle` d'un nœud ou l'`id` d'une flèche : l'éditeur pose la pastille dessus. */
const { t } = require('../../core/i18n');
const catalogue = require('./catalogue');
const valeurs = require('./valeurs');

const FORMAT = 1;
const MAX_NOEUDS = 200;
const MAX_FLECHES = 500;
const AVERTIR_NOEUDS = 20;
const MAX_BOUCLE = 20;
const CONTEXTE = { pipeline: ['nom'], lancement: ['id', 'date'] };

/* Monter un vieux document au format courant : une fonction PURE (le document d'entrée reste intact),
   jamais une réécriture en base. Format 0 = les brouillons d'avant le champ `format` (positions `x`/`y`
   en cases, `suivant` au lieu de `fleches`). */
function migrer(definition) {
  const d = JSON.parse(JSON.stringify(definition || {}));
  if (d.format === undefined || d.format === 0) {
    d.format = 1;
    d.formulaire = d.formulaire || [];
    d.noeuds = (d.noeuds || []).map((n) => {
      const { x, y, ...reste } = n;
      return { ...reste, col: reste.col != null ? reste.col : (x || 0), lig: reste.lig != null ? reste.lig : (y || 0), params: reste.params || {} };
    });
    d.fleches = d.fleches || [];
  }
  return d;
}

/* ---------- Le graphe ---------- */

function graphe(definition) {
  const noeuds = Array.isArray(definition.noeuds) ? definition.noeuds : [];
  const fleches = Array.isArray(definition.fleches) ? definition.fleches : [];
  const parCle = new Map();
  for (const n of noeuds) if (n && n.cle != null && !parCle.has(n.cle)) parCle.set(n.cle, n);
  const valides = fleches.filter((f) => f && parCle.has(f.de) && parCle.has(f.vers));
  // Les arêtes sans boucle : les flèches ordinaires, et le renvoi `epuisee` d'une boucle (il part de `de`).
  const droites = [];
  for (const f of valides) {
    if (f.max == null) droites.push({ de: f.de, vers: f.vers, f });
    else if (f.epuisee && parCle.has(f.epuisee)) droites.push({ de: f.de, vers: f.epuisee, f, epuisee: true });
  }
  const toutes = [...droites, ...valides.filter((f) => f.max != null).map((f) => ({ de: f.de, vers: f.vers, f, boucle: true }))];
  const suivants = (aretes) => {
    const m = new Map();
    for (const a of aretes) { if (!m.has(a.de)) m.set(a.de, []); m.get(a.de).push(a.vers); }
    return m;
  };
  const precedents = (aretes) => {
    const m = new Map();
    for (const a of aretes) { if (!m.has(a.vers)) m.set(a.vers, []); m.get(a.vers).push(a.de); }
    return m;
  };
  const atteints = (depart, carte) => {
    const vus = new Set();
    const pile = [...(carte.get(depart) || [])];
    while (pile.length) {
      const c = pile.pop();
      if (vus.has(c)) continue;
      vus.add(c);
      for (const x of carte.get(c) || []) pile.push(x);
    }
    return vus;
  };
  const precDroits = precedents(droites);
  const suivDroits = suivants(droites);
  const suivTous = suivants(toutes);
  const memoAmont = new Map();
  return {
    noeuds, fleches, parCle, valides, droites,
    // L'amont d'un nœud : tout ce dont il descend, sans emprunter de flèche de boucle.
    amont(cle) { if (!memoAmont.has(cle)) memoAmont.set(cle, atteints(cle, precDroits)); return memoAmont.get(cle); },
    aval(cle) { return atteints(cle, suivDroits); },
    avalToutes(cle) { return atteints(cle, suivTous); },
    declencheurs() { return noeuds.filter((n) => { const d = catalogue.declaration(n.type); return d && d.famille === 'declencheur'; }); },
    /* Une flèche de→vers fermerait-elle un cycle dans le graphe sans boucles ? */
    fermeUnCycle(de, vers) { return de === vers || atteints(vers, suivDroits).has(de); },
    /* Un cycle du graphe sans boucles : la première flèche trouvée qui en fait partie, ou null. */
    cycle() {
      const etat = new Map();
      let trouve = null;
      const visiter = (c) => {
        etat.set(c, 1);
        for (const a of droites.filter((x) => x.de === c)) {
          if (trouve) return;
          if (etat.get(a.vers) === 1) { trouve = a.f; return; }
          if (!etat.has(a.vers)) visiter(a.vers);
        }
        etat.set(c, 2);
      };
      for (const n of noeuds) { if (!etat.has(n.cle)) visiter(n.cle); if (trouve) break; }
      return trouve;
    },
  };
}

/* La Codage dont un nœud tire sa session : celle qu'il cite (`params.session` / `suite_de`), sinon la plus
   proche en amont (le plus long chemin depuis le déclencheur). */
function sessionDe(noeud, g) {
  const cite = noeud.params && (noeud.params.session || noeud.params.suite_de);
  if (cite) return g.parCle.get(cite) || null;
  const amont = g.amont(noeud.cle);
  const candidats = g.noeuds.filter((n) => amont.has(n.cle) && (catalogue.declaration(n.type) || {}).donneSession
    && !(n.type === 'codage' && n.params && n.params.mode === 'suite'));
  if (!candidats.length) return null;
  // Le plus proche : celui dont l'amont est le plus grand (il est en aval des autres).
  return candidats.sort((a, b) => g.amont(b.cle).size - g.amont(a.cle).size)[0];
}
/* La Vérification dont un nœud lit le verdict : celle qu'il cite, sinon la plus proche en amont — ou, pour
   une entrée facultative, celle qu'une boucle ramène vers lui. */
function verificationDe(noeud, g, { parBoucle = false } = {}) {
  const cite = noeud.params && noeud.params.verification;
  if (cite) return g.parCle.get(cite) || null;
  const amont = g.amont(noeud.cle);
  const estVerif = (n) => n.type === 'verification';
  const enAmont = g.noeuds.filter((n) => amont.has(n.cle) && estVerif(n)).sort((a, b) => g.amont(b.cle).size - g.amont(a.cle).size);
  if (enAmont.length && !parBoucle) return enAmont[0];
  if (parBoucle) {
    const sources = g.valides.filter((f) => f.max != null && f.vers === noeud.cle).map((f) => g.parCle.get(f.de)).filter(estVerif);
    if (sources.length) return sources[0];
  }
  return enAmont[0] || null;
}

/* ---------- Validation ---------- */

function valider(definition, { nom } = {}) {
  const erreurs = [];
  const avertissements = [];
  const err = (code, ou, vars = {}) => erreurs.push({ ...ou, code, message: t(`pl.val.${code}`, vars) });
  const avert = (code, ou, vars = {}) => avertissements.push({ ...ou, code, message: t(`pl.val.${code}`, vars) });
  const global = { cle: null };

  if (nom !== undefined && !String(nom || '').trim()) err('nom-vide', global);
  if (!definition || typeof definition !== 'object' || Array.isArray(definition)) { err('document', global); return { erreurs, avertissements }; }
  if (definition.format === undefined) { err('format-absent', global); return { erreurs, avertissements }; }
  if (!Number.isInteger(definition.format) || definition.format < 1) { err('format-inconnu', global, { format: String(definition.format) }); return { erreurs, avertissements }; }
  if (definition.format > FORMAT) { err('format-trop-recent', global, { format: definition.format, courant: FORMAT }); return { erreurs, avertissements }; }
  if (!Array.isArray(definition.noeuds) || !Array.isArray(definition.fleches)) { err('document', global); return { erreurs, avertissements }; }

  const g = graphe(definition);
  const { noeuds, fleches } = g;
  if (noeuds.length > MAX_NOEUDS) err('trop-de-noeuds', global, { max: MAX_NOEUDS });
  if (fleches.length > MAX_FLECHES) err('trop-de-fleches', global, { max: MAX_FLECHES });
  if (noeuds.length > AVERTIR_NOEUDS) avert('beaucoup-de-noeuds', { cle: noeuds[0] ? noeuds[0].cle : null }, { n: noeuds.length });

  // Le formulaire du déclencheur.
  const formulaire = Array.isArray(definition.formulaire) ? definition.formulaire : [];
  const vusForm = new Set();
  for (const c of formulaire) {
    if (!c || !c.cle) { err('form-champ', global); continue; }
    if (vusForm.has(c.cle)) err('form-doublon', global, { champ: c.cle });
    vusForm.add(c.cle);
    if (!catalogue.TYPES_FORMULAIRE.includes(c.type)) err('form-type', global, { champ: c.cle, type: String(c.type) });
  }

  // Les nœuds : clés, types, cases.
  const vus = new Set();
  const cases = new Set();
  for (const n of noeuds) {
    const ou = { cle: n && n.cle };
    if (!n || n.cle == null || n.cle === '') { err('noeud-sans-cle', global); continue; }
    if (vus.has(n.cle)) err('cle-doublon', ou, { cle: n.cle });
    vus.add(n.cle);
    if (!catalogue.declaration(n.type)) { err('type-inconnu', ou, { type: String(n.type) }); continue; }
    if (!Number.isInteger(n.col) || !Number.isInteger(n.lig) || n.col < 0 || n.lig < 0) err('case-invalide', ou);
    else {
      const c = `${n.col}:${n.lig}`;
      if (cases.has(c)) err('case-occupee', ou);
      cases.add(c);
    }
  }
  const connus = noeuds.filter((n) => n && n.cle != null && catalogue.declaration(n.type));
  const decl = (n) => catalogue.declaration(n.type);

  // Exactement un déclencheur.
  const declencheurs = g.declencheurs();
  if (declencheurs.length === 0) err('aucun-declencheur', global);
  for (const d of declencheurs.slice(1)) err('deux-declencheurs', { cle: d.cle });
  const depart = declencheurs[0] || null;

  // Les flèches.
  const vuesFleches = new Set();
  const idsFleches = new Set();
  for (const f of fleches) {
    const ou = { fleche: f && f.id };
    if (!f || f.id == null || f.id === '') { err('fleche-sans-id', global); continue; }
    if (idsFleches.has(f.id)) err('fleche-doublon-id', ou);
    idsFleches.add(f.id);
    const de = g.parCle.get(f.de);
    const vers = g.parCle.get(f.vers);
    if (!de) { err('fleche-depart-absent', ou); continue; }
    if (!vers) { err('fleche-arrivee-absente', ou); continue; }
    const dd = decl(de);
    if (dd && !dd.issues.some((i) => i.cle === f.issue)) err('issue-inconnue', ou, { issue: String(f.issue), type: catalogue.nomType(de.type) });
    const sig = `${f.de}|${f.issue}|${f.vers}`;
    if (vuesFleches.has(sig)) err('fleche-identique', ou);
    vuesFleches.add(sig);
    const dv = decl(vers);
    if (dv && dv.famille === 'declencheur') err('fleche-vers-declencheur', ou);
    if (f.max != null) {
      if (!Number.isInteger(f.max) || f.max < 1 || f.max > MAX_BOUCLE) err('max-invalide', ou, { max: MAX_BOUCLE });
      // Une flèche bornée doit fermer un cycle : sa cible doit mener à son départ.
      else if (!(f.de === f.vers || g.aval(f.vers).has(f.de))) err('max-sans-cycle', ou);
      if (f.epuisee != null && f.epuisee !== '' && !g.parCle.has(f.epuisee)) err('epuisee-absente', ou);
    } else if (f.de === f.vers) err('cycle-sans-borne', ou);
    if (f.pause != null) {
      const p = f.pause;
      if (typeof p !== 'object' || (p.minutes != null && p.confirmer)) err('pause-invalide', ou);
      else if (p.minutes != null && !(Number(p.minutes) > 0)) err('pause-invalide', ou);
      else if (p.minutes == null && !p.confirmer) err('pause-invalide', ou);
    }
  }
  // Tout cycle contient une flèche bornée : le graphe sans boucles est sans cycle.
  const fautive = g.cycle();
  if (fautive && fautive.de !== fautive.vers) err('cycle-sans-borne', { fleche: fautive.id });
  const acyclique = !fautive;

  // Ce qui est atteignable depuis le déclencheur, toutes flèches confondues.
  if (depart) {
    const atteints = g.avalToutes(depart.cle);
    for (const n of connus) if (n.cle !== depart.cle && !atteints.has(n.cle)) avert('inatteignable', { cle: n.cle });
  }

  const sorties = (n) => catalogue.sortiesDe(n, definition);
  const aliasDepart = (cle) => (cle === 'depart' && depart && !g.parCle.has('depart') ? depart.cle : cle);
  const enAmont = (n, cle) => acyclique && g.amont(n.cle).has(cle);
  /* `cle` est en aval de `n` ET une flèche de boucle le ramène vers `n` : sa sortie existe à partir du deuxième tour. */
  const parUneBoucle = (n, cle) => acyclique && g.aval(n.cle).has(cle) && g.avalToutes(cle).has(n.cle);

  /* Une variable `{{noeud.sortie.champ}}` : le nœud existe, il est en amont, la sortie existe, le champ aussi. */
  const verifierVariable = (n, v, champ) => {
    const ou = { cle: n.cle, champ };
    if (CONTEXTE[v.noeud] && !g.parCle.has(v.noeud)) {
      if (!CONTEXTE[v.noeud].includes(v.chemin[0]) || v.chemin.length > 1) err('variable-sortie', ou, { variable: v.brut });
      return;
    }
    const cle = aliasDepart(v.noeud);
    const source = g.parCle.get(cle);
    if (!source || !decl(source)) { err('variable-noeud', ou, { variable: v.brut }); return; }
    if (source.cle !== n.cle && !enAmont(n, source.cle)) { err('variable-pas-en-amont', ou, { variable: v.brut }); return; }
    if (source.cle === n.cle) { err('variable-pas-en-amont', ou, { variable: v.brut }); return; }
    const s = sorties(source).find((x) => x.cle === v.chemin[0]);
    if (!s) { err('variable-sortie', ou, { variable: v.brut }); return; }
    if (v.chemin.length > 1) {
      const sous = catalogue.SOUS_CHAMPS[s.type];
      if (!sous || !sous.includes(v.chemin[1]) || v.chemin.length > 2) err('variable-champ', ou, { variable: v.brut });
    }
    if (source.inactif && s.cle !== 'perimetre' && !catalogue.SORTIES_COMMUNES.some((c) => c.cle === s.cle)) err('lit-un-noeud-desactive', ou, { noeud: source.nom || source.cle });
  };

  for (const n of connus) {
    const d = decl(n);
    const params = n.params || {};
    const visible = (c) => {
      if (!c.visibleSi) return true;
      const v = params[c.visibleSi.cle] !== undefined ? params[c.visibleSi.cle] : (d.champs.find((x) => x.cle === c.visibleSi.cle) || {}).defaut;
      if (c.visibleSi.parmi) return c.visibleSi.parmi.includes(v);
      return v === c.visibleSi.vaut;
    };
    // Les champs, selon la déclaration du type.
    for (const c of d.champs) {
      if (!visible(c)) continue;
      const ou = { cle: n.cle, champ: c.cle };
      const v = params[c.cle];
      const vide = v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);
      if (vide) { if (c.obligatoire) err('champ-obligatoire', ou, { champ: c.cle }); continue; }
      if (c.type === 'nombre') {
        const x = Number(v);
        if (!Number.isFinite(x) || (c.min != null && x < c.min) || (c.max != null && x > c.max)) err('champ-nombre', ou, { champ: c.cle, min: c.min != null ? c.min : '', max: c.max != null ? c.max : '' });
      } else if (c.type === 'choix') {
        if (!(c.choix || []).includes(v)) err('champ-choix', ou, { champ: c.cle, valeur: String(v) });
      } else if (c.type === 'case') {
        if (typeof v !== 'boolean' && v !== 0 && v !== 1) err('champ-case', ou, { champ: c.cle });
      } else if (c.type === 'noeud') {
        const cible = g.parCle.get(v);
        if (!cible) err('champ-noeud', ou, { champ: c.cle });
        else if (c.types && !c.types.includes(cible.type)) err('champ-noeud-type', ou, { champ: c.cle });
        else if (!enAmont(n, cible.cle) && !(c.parBoucle && parUneBoucle(n, cible.cle))) err('champ-noeud-amont', ou, { champ: c.cle });
      } else if (c.type === 'depots') {
        if (!Array.isArray(v) || v.some((x) => !x || !(x.depot || x.repo_id))) err('champ-depots', ou, { champ: c.cle });
        else for (const x of v) for (const k of ['base', 'head']) for (const vv of valeurs.variablesDe(x[k])) verifierVariable(n, vv, c.cle);
      } else if (c.type === 'dossiers') {
        if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !x.trim())) err('champ-dossiers', ou, { champ: c.cle });
      } else if (c.type === 'verificateurs') {
        if (!Array.isArray(v)) err('champ-liste', ou, { champ: c.cle });
      } else if (c.type === 'valeurs') {
        // Le formulaire d'un nœud de plugin : sa forme seulement — ses sous-champs vivent chez le plugin, qui relit.
        if (!v || typeof v !== 'object' || Array.isArray(v) || Object.entries(v).some(([k, x]) => !k || !['string', 'number', 'boolean'].includes(typeof x))) err('champ-valeurs', ou, { champ: c.cle });
        else for (const x of Object.values(v)) if (typeof x === 'string') for (const vv of valeurs.variablesDe(x)) verifierVariable(n, vv, c.cle);
      } else if (c.type === 'horaire') {
        // eslint-disable-next-line global-require
        if (!require('../../agent/horaire').parse(v)) err('champ-horaire', ou, { champ: c.cle });
      } else if (c.type === 'conditions') {
        const lignes = (v && (v.tous || v.un)) || [];
        if (!Array.isArray(lignes) || !lignes.length) { if (c.obligatoire) err('champ-obligatoire', ou, { champ: c.cle }); continue; }
        for (const l of lignes) {
          const [nc, ...chemin] = String((l && l.gauche) || '').split('.');
          const source = g.parCle.get(aliasDepart(nc));
          const s = source && decl(source) ? sorties(source).find((x) => x.cle === chemin[0]) : null;
          if (!source || !s) { err('condition-sortie', ou, { gauche: String(l && l.gauche) }); continue; }
          if (!enAmont(n, source.cle)) { err('condition-pas-en-amont', ou, { gauche: l.gauche }); continue; }
          let type = s.type;
          if (chemin.length > 1) type = (s.type === 'verdict' && chemin[1] === 'casses') ? 'liste' : (s.type === 'verdict' && chemin[1] === 'ok' ? 'nombre' : 'texte');
          const ops = valeurs.OPERATEURS[type] || valeurs.OPERATEURS.texte;
          if (!ops.includes(l.op)) err('condition-operateur', ou, { op: String(l.op), type });
          else if (!valeurs.SANS_DROITE.has(l.op) && (l.droite === undefined || l.droite === null || l.droite === '')) err('condition-droite', ou, { gauche: l.gauche });
          if (source.inactif && s.cle !== 'perimetre') err('lit-un-noeud-desactive', ou, { noeud: source.nom || source.cle });
        }
      }
      if (['texte', 'texte_long', 'prompt', 'branche', 'choix_dynamique'].includes(c.type) && typeof v === 'string') {
        for (const vv of valeurs.variablesDe(v)) verifierVariable(n, vv, c.cle);
      }
    }
    // Les entrées typées : d'où elles viennent.
    const entrees = n.entrees || {};
    for (const e of d.entrees) {
      const ou = { cle: n.cle, champ: e.cle };
      const lien = entrees[e.cle];
      if (lien && lien.de != null) {
        const cle = aliasDepart(lien.de);
        const source = g.parCle.get(cle);
        if (!source || !decl(source)) { err('entree-noeud', ou, { entree: e.cle }); continue; }
        const parBoucle = !e.obligatoire && parUneBoucle(n, source.cle);
        if (!enAmont(n, source.cle) && !parBoucle) { err('entree-pas-en-amont', ou, { entree: e.cle }); continue; }
        const s = sorties(source).find((x) => x.cle === lien.sortie);
        if (!s) { err('entree-sortie', ou, { entree: e.cle, sortie: String(lien.sortie) }); continue; }
        if (s.type !== e.type) { err('entree-type', ou, { entree: e.cle, attendu: e.type, recu: s.type }); continue; }
        if (source.inactif && s.cle !== 'perimetre') err('lit-un-noeud-desactive', ou, { noeud: source.nom || source.cle });
      } else if (e.obligatoire && e.defaut !== 'amont') {
        const saisi = params[e.champ || e.cle];
        if (saisi === undefined || saisi === null || saisi === '' || (Array.isArray(saisi) && !saisi.length)) err('entree-obligatoire', ou, { entree: e.cle });
      }
    }
    // Les règles propres à certains nœuds.
    if (d.famille === 'declencheur') continue;
    const amont = acyclique ? g.amont(n.cle) : new Set();
    const lesAmont = connus.filter((x) => amont.has(x.cle));
    if (n.type === 'codage' && params.mode === 'suite') {
      const cible = g.parCle.get(params.suite_de);
      if (!cible || cible.type !== 'codage' || !amont.has(cible.cle)) err('suite-sans-codage', { cle: n.cle, champ: 'suite_de' });
    }
    if (d.exigeSession) {
      /* Sans Codage en amont, le nœud ouvre lui-même sa session sur le périmètre reçu (`porteuse.js`). Seul un
         Codage CITÉ qui n'en est pas un, ou qui n'est pas en amont, est refusé. */
      const s = sessionDe(n, g);
      if (params.session && (!s || !(decl(s) || {}).donneSession || !amont.has(s.cle))) err('sans-session', { cle: n.cle }, { type: catalogue.nomType(n.type) });
    }
    if (n.type === 'diagnostic') {
      const v = verificationDe(n, g);
      if (!v || !amont.has(v.cle)) err('diagnostic-sans-verification', { cle: n.cle });
    }
    if (d.exigeMr && d.exigeMr(params)) {
      const donne = lesAmont.some((x) => { const dx = decl(x); return dx.donneMr && dx.donneMr(x.params || {}, x, definition); });
      if (!donne) err('sans-mr', { cle: n.cle }, { type: catalogue.nomType(n.type) });
    }
    if (d.ecritDehors(params) && d.issues.some((i) => i.cle === 'echec') && !fleches.some((f) => f.de === n.cle && f.issue === 'echec' && !f.inactive)) {
      avert('echec-sans-fleche', { cle: n.cle });
    }
    if (n.type === 'pour_chaque') {
      /* Le corps : tout ce qu'atteint l'issue `chaque`. Il se joue dans un sous-lancement par élément : aucun de
         ses nœuds ne peut aussi appartenir au reste du pipeline (atteint sans passer par `chaque`). */
      const atteindre = (departs, garder) => {
        const vus = new Set();
        const pile = [...departs];
        while (pile.length) {
          const c = pile.pop();
          if (vus.has(c)) continue;
          vus.add(c);
          for (const f of fleches.filter((x) => x.de === c && garder(x))) pile.push(f.vers);
        }
        return vus;
      };
      const corps = atteindre(fleches.filter((f) => f.de === n.cle && f.issue === 'chaque').map((f) => f.vers), () => true);
      const hors = depart ? atteindre([depart.cle], (f) => !(f.de === n.cle && f.issue === 'chaque')) : new Set();
      for (const f of fleches) {
        if (!corps.has(f.vers) || !hors.has(f.vers)) continue;
        if (corps.has(f.de) && !hors.has(f.de)) err('corps-sortant', { fleche: f.id });
        else if (!corps.has(f.de) && f.de !== n.cle) err('corps-entrant', { fleche: f.id });
      }
    }
  }

  // Deux branches parallèles qui codent dans le même dépôt.
  if (acyclique) {
    const codages = connus.filter((n) => n.type === 'codage' && (n.params || {}).mode !== 'suite');
    const cles = (n) => (((n.params || {}).depots) || []).map((x) => x.depot || x.repo_id).filter(Boolean);
    for (let i = 0; i < codages.length; i += 1) {
      for (let j = i + 1; j < codages.length; j += 1) {
        const a = codages[i]; const b = codages[j];
        if (g.amont(a.cle).has(b.cle) || g.amont(b.cle).has(a.cle)) continue;
        const ca = cles(a); const cb = cles(b);
        const memes = (!ca.length && !cb.length) || ca.some((x) => cb.includes(x));
        if (memes) avert('codages-paralleles', { cle: b.cle }, { autre: a.nom || a.cle });
      }
    }
  }
  /* UN CODAGE RELIÉ AU « ROUGE » D'UN « CI ? » SANS BRANCHE DE CORRECTIF travaillerait SUR la branche rouge — `develop`,
     `main` — et y pousserait : il hérite du périmètre, où la branche vérifiée est la branche de travail. Vu en vrai :
     une session « plan à approuver » sur `develop`, auto-push. On le dit sur « CI ? », là où est le champ. Rien à
     dire si le Codage a ses propres dépôts, ou lit son périmètre ailleurs. */
  for (const f of fleches) {
    const ci = g.parCle.get(f.de), codage = g.parCle.get(f.vers);
    if (!ci || !codage || ci.type !== 'ci' || f.issue !== 'rouge' || codage.type !== 'codage' || ci.inactif || codage.inactif) continue;
    const p = codage.params || {};
    const lien = (codage.entrees || {}).perimetre;
    if (p.mode === 'suite' || (Array.isArray(p.depots) && p.depots.length) || (lien && lien.de != null && aliasDepart(lien.de) !== ci.cle)) continue;
    if (!String((ci.params || {}).branche_correctif || '').trim()) avert('codage-sur-branche-rouge', { cle: ci.cle, champ: 'branche_correctif' }, { codage: codage.nom || codage.cle });
  }
  /* IL PART SEUL, IL ÉCRIT, ET LA CASE N'EST PAS COCHÉE : il ne pourra pas être armé (`declencheurs.controlerActivation`).
     On le dit ICI, sur le déclencheur, pendant qu'on dessine — pas seulement au moment d'armer, où le refus
     renvoie à l'éditeur. Un avertissement, pas une erreur : le dessin est valable, et se lance à la main. */
  if (depart && depart.type !== 'declencheur.manuel' && !(depart.params || {}).ecritures_autorisees) {
    const ecrivent = ecrituresDehors(definition);
    if (ecrivent.length) avert('ecritures-non-cochees', { cle: depart.cle }, { noeuds: ecrivent.map((c) => (noeuds.find((n) => n.cle === c) || {}).nom || c).join(', ') });
  }
  return { erreurs, avertissements };
}

/* Ce qui écrit ailleurs (forge, Jira, dépôt) dans ce dessin : les nœuds concernés. */
function ecrituresDehors(definition) {
  return (definition.noeuds || []).filter((n) => {
    const d = catalogue.declaration(n.type);
    return d && !n.inactif && d.ecritDehors(n.params || {});
  }).map((n) => n.cle);
}

module.exports = {
  FORMAT, MAX_NOEUDS, MAX_FLECHES, MAX_BOUCLE,
  migrer, graphe, valider, sessionDe, verificationDe, ecrituresDehors,
};
