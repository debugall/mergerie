'use strict';
/* LE DOCUMENT D'UN PIPELINE, VU DE L'ÉDITEUR (pipeline.md, « Éditeur », « Le format d'un pipeline »).
   Des fonctions sans DOM qui lisent et modifient `ed.doc` — la copie de travail de la définition — d'après
   le catalogue (`ed.types`) : libellés, sorties d'un nœud posé, amont / aval, clés et noms neufs, poser,
   relier, supprimer (en recollant la chaîne), copier / coller, et l'écart à une définition de référence
   (« modifié pour ce lancement »). Le canevas, le panneau et la fiche d'aide passent tous par ici : une
   règle du document n'est écrite qu'une fois.

   `ed` est l'objet d'un éditeur monté (`plEditeurMonter`, canevas.js). */

const PLED_OPS = { '=': 'eq', '!=': 'ne', '<': 'lt', '<=': 'le', '>': 'gt', '>=': 'ge', 'compte>=': 'compte' };
const PLED_TYPES_FORM = { ticket: 'ticket', perimetre: 'perimetre', mr: 'perimetre', texte: 'texte', tickets: 'liste' };
const PLED_CONTEXTE = ['pipeline.nom', 'lancement.id', 'lancement.date'];

/* Un libellé du dictionnaire, ou son repli quand la clé n'existe pas (un type ajouté sans son texte) :
   jamais une clé brute à l'écran, jamais un avertissement de console par rendu. */
function plEdLib(cle, repli, params) {
  const l = I18Nrt.getLang();
  const connue = (I18N[l] && I18N[l][cle] != null) || (I18N.fr && I18N.fr[cle] != null);
  if (connue) return tr(cle, params);
  return repli != null ? repli : cle;
}
const plEdClone = (o) => JSON.parse(JSON.stringify(o));
/* Une forme stable d'un objet (clés triées, vides retirés) : deux documents égaux se comparent égaux. */
function plEdStable(o) {
  if (Array.isArray(o)) return `[${o.map(plEdStable).join(',')}]`;
  if (o && typeof o === 'object') {
    const ks = Object.keys(o).filter((k) => o[k] !== undefined && o[k] !== null && o[k] !== false && o[k] !== ''
      && !(typeof o[k] === 'object' && !Array.isArray(o[k]) && !Object.keys(o[k]).length)).sort();
    return `{${ks.map((k) => `${JSON.stringify(k)}:${plEdStable(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(o);
}

function plEdDecl(ed, type) { return ed.types.get(type) || null; }
function plEdNomType(type) { return plEdLib(`pl.noeud.${type}.nom`, String(type)); }
function plEdNomIssue(issue) { return plEdLib(`pl.issue.${issue}`, String(issue).replace(/_/g, ' ')); }
function plEdNomSortie(cle) { return plEdLib(`pl.sortie.${cle}`, String(cle).replace(/_/g, ' ')); }
function plEdIssues(ed, type) { const d = plEdDecl(ed, type); return d ? d.issues.map((i) => i.cle) : []; }
/* Les issues d'un nœud POSÉ. Son type est inconnu du catalogue publié (un type retiré, un nœud de test) : celles
   que ses flèches empruntent, dans l'ordre du document — la boîte et ses flèches se dessinent quand même. */
function plEdIssuesNoeud(ed, n) {
  const d = plEdDecl(ed, n.type);
  if (d) return d.issues;
  return [...new Set(ed.doc.fleches.filter((f) => f.de === n.cle).map((f) => f.issue))].map((cle) => ({ cle, sansFleche: 'fin' }));
}
function plEdNoeud(ed, cle) { return ed.doc.noeuds.find((n) => n.cle === cle) || null; }
function plEdFleche(ed, id) { return ed.doc.fleches.find((f) => String(f.id) === String(id)) || null; }
function plEdNom(ed, cle) { const n = plEdNoeud(ed, cle); return n ? (n.nom || plEdNomType(n.type)) : String(cle); }
function plEdFamille(ed, type) { const d = plEdDecl(ed, type); return d ? d.famille : 'operation'; }
/* La teinte d'un type : sa famille, et parmi les opérations celles qui écrivent ailleurs. */
function plEdTeinte(ed, type) {
  const d = plEdDecl(ed, type);
  if (!d) return 'operation';
  if (d.famille !== 'operation') return d.famille;
  return d.ecritDehors === true || (Array.isArray(d.ecritDehors) && d.ecritDehors.length) ? 'dehors' : 'operation';
}

/* Les sorties d'un nœud POSÉ : celles du type — pour un déclencheur manuel, celles de son formulaire —,
   puis les sorties communes à tous. */
function plEdSorties(ed, n) {
  const d = plEdDecl(ed, n.type);
  if (!d) return [];
  let propres = d.sorties || [];
  // Dynamiques : celles du formulaire de lancement (déclencheur manuel), en plus de ce que le type déclare.
  if (d.sortiesDynamiques) {
    const duFormulaire = (ed.doc.formulaire || []).filter((c) => c && c.cle).map((c) => ({ cle: c.cle, type: PLED_TYPES_FORM[c.type] || 'texte' }));
    propres = [...duFormulaire, ...propres.filter((s) => !duFormulaire.some((f) => f.cle === s.cle))];
    if (!propres.some((s) => s.cle === 'perimetre')) propres.push({ cle: 'perimetre', type: 'perimetre' });
  }
  const communes = ed.cat.sorties_communes || [];
  return [...propres, ...communes.filter((c) => !propres.some((p) => p.cle === c.cle) && !(c.cle === 'lien' && d.sansLien))];
}

/* Les nœuds atteints depuis `cle` en remontant (`sens` < 0) ou en descendant les flèches. Sans `toutes`,
   les flèches de boucle ne comptent pas : « en amont » veut dire « a pu produire sa sortie avant moi ». */
function plEdAtteints(ed, cle, sens, toutes) {
  const vus = new Set(), pile = [cle];
  while (pile.length) {
    const c = pile.pop();
    for (const f of ed.doc.fleches) {
      if (!toutes && f.max != null) continue;
      const suivant = sens < 0 ? (f.vers === c ? f.de : null) : (f.de === c ? f.vers : null);
      if (suivant != null && suivant !== cle && !vus.has(suivant)) { vus.add(suivant); pile.push(suivant); }
    }
  }
  return vus;
}
function plEdAmont(ed, cle) { return plEdAtteints(ed, cle, -1, false); }
/* Les nœuds en amont, du plus proche au plus lointain (l'ordre du document départage). */
function plEdNoeudsAmont(ed, cle) {
  const amont = plEdAmont(ed, cle);
  return ed.doc.noeuds.filter((n) => amont.has(n.cle)).sort((a, b) => plEdAmont(ed, b.cle).size - plEdAmont(ed, a.cle).size);
}
function plEdFermeCycle(ed, de, vers, saufId) {
  return plFermeUnCycle(ed.doc.fleches.filter((f) => String(f.id) !== String(saufId)), de, vers);
}

/* Les variables qu'un champ de ce nœud peut citer : les sorties des nœuds en amont (avec leurs
   sous-champs), puis le contexte. Affichées par NOM de nœud, écrites par `cle`. */
function plEdVariables(ed, n) {
  const out = [];
  const sous = ed.cat.sous_champs || {};
  for (const a of plEdNoeudsAmont(ed, n.cle)) {
    for (const s of plEdSorties(ed, a)) {
      out.push({ code: `${a.cle}.${s.cle}`, noeud: a.nom || plEdNomType(a.type), sortie: plEdNomSortie(s.cle), type: s.type });
      for (const k of sous[s.type] || []) out.push({ code: `${a.cle}.${s.cle}.${k}`, noeud: a.nom || plEdNomType(a.type), sortie: `${plEdNomSortie(s.cle)} · ${k}`, type: 'texte' });
    }
  }
  for (const c of PLED_CONTEXTE) out.push({ code: c, noeud: c.split('.')[0], sortie: c.split('.')[1], type: 'texte' });
  return out;
}
/* Les variables citées dans un texte, chacune avec le nom du nœud qu'elle désigne (null : introuvable). */
function plEdVariablesCitees(ed, texte) {
  const out = [];
  for (const m of String(texte || '').matchAll(/\{\{\s*([\w-]+)((?:\.[\w-]+)*)\s*\}\}/g)) {
    const cle = m[1], reste = m[2];
    const declencheur = cle === 'depart' && !plEdNoeud(ed, 'depart') ? ed.doc.noeuds.find((n) => plEdFamille(ed, n.type) === 'declencheur') : null;
    const n = plEdNoeud(ed, cle) || declencheur;
    const contexte = PLED_CONTEXTE.includes(`${cle}${reste}`);
    out.push({ brut: m[0], connue: !!n || contexte, affiche: `${n ? (n.nom || plEdNomType(n.type)) : cle}${reste}` });
  }
  return out;
}

/* ---------- clés, noms, nœuds neufs ---------- */

/* Une clé jamais portée dans ce pipeline le temps de l'édition : elle indexe les passages d'un lancement. */
function plEdCleNeuve(ed, type) {
  const base = String(type).startsWith('declencheur.') ? 'depart' : String(type).replace(/[^a-z0-9_]/gi, '_').toLowerCase();
  for (const n of ed.doc.noeuds) ed.clesVues.add(n.cle);
  let cle = base;
  for (let i = 2; ed.clesVues.has(cle); i += 1) cle = `${base}_${i}`;
  ed.clesVues.add(cle);
  return cle;
}
function plEdNomNeuf(ed, base) {
  const pris = new Set(ed.doc.noeuds.map((n) => n.nom));
  let nom = base;
  for (let i = 2; pris.has(nom); i += 1) nom = `${base} ${i}`;
  return nom;
}
function plEdParamsDefaut(ed, type) {
  const params = {};
  for (const c of (plEdDecl(ed, type) || { champs: [] }).champs) if (c.defaut !== undefined && c.type !== 'formulaire') params[c.cle] = plEdClone(c.defaut);
  return params;
}
function plEdNoeudNeuf(ed, type) {
  return { cle: plEdCleNeuve(ed, type), type, nom: plEdNomNeuf(ed, plEdNomType(type)), col: 0, lig: 0, params: plEdParamsDefaut(ed, type) };
}
function plEdIdFleche(ed) {
  for (const f of ed.doc.fleches) { const m = /^f(\d+)$/.exec(String(f.id)); if (m && Number(m[1]) > ed.rangFleche) ed.rangFleche = Number(m[1]); }
  ed.rangFleche += 1;
  return `f${ed.rangFleche}`;
}

/* ---------- la grille ---------- */

function plEdPourRoutage(ed) {
  return ed.doc.noeuds.map((n) => ({ cle: n.cle, col: n.col, lig: n.lig, issues: plEdIssuesNoeud(ed, n).map((i) => i.cle) }));
}
function plEdAppliquerCases(ed, pos) {
  for (const n of ed.doc.noeuds) if (pos[n.cle]) { n.col = pos[n.cle].col; n.lig = pos[n.cle].lig; }
}
function plEdPoser(ed, cle, cible) { plEdAppliquerCases(ed, plGrillePoser(ed.doc.noeuds, cle, cible)); }
function plEdRanger(ed) { plEdAppliquerCases(ed, plRanger(plEdPourRoutage(ed), ed.doc.fleches)); }
/* La première case libre à droite d'un nœud (en descendant) ; sans nœud de repère, une colonne de plus. */
function plEdCaseLibre(ed, repere) {
  const prise = (c, l) => ed.doc.noeuds.some((n) => n.col === c && n.lig === l);
  if (!repere) return ed.doc.noeuds.length ? { col: Math.max(...ed.doc.noeuds.map((n) => n.col)) + 1, lig: 0 } : { col: 0, lig: 0 };
  let lig = repere.lig;
  while (prise(repere.col + 1, lig)) lig += 1;
  return { col: repere.col + 1, lig };
}

/* ---------- poser, relier, supprimer ---------- */

function plEdAjouter(ed, type, cible, repere) {
  const n = plEdNoeudNeuf(ed, type);
  const ou = cible || plEdCaseLibre(ed, repere || null);
  ed.doc.noeuds.push(n);
  plEdPoser(ed, n.cle, ou);
  return n;
}
/* Une flèche de → vers par cette issue ; la même existe déjà : c'est elle qui est rendue. */
function plEdRelier(ed, de, issue, vers, max) {
  const deja = ed.doc.fleches.find((f) => f.de === de && f.issue === issue && f.vers === vers);
  if (deja) return deja;
  const f = { id: plEdIdFleche(ed), de, issue, vers };
  if (max != null) { f.max = max; f.epuisee = null; }
  ed.doc.fleches.push(f);
  return f;
}
/* Une flèche bornée qui ne ferme plus de cycle redevient une flèche ordinaire. */
function plEdNettoyerBoucles(ed) {
  for (const f of ed.doc.fleches) {
    if (f.max != null && !plEdFermeCycle(ed, f.de, f.vers, f.id)) { delete f.max; delete f.epuisee; }
    if (f.epuisee != null && !plEdNoeud(ed, f.epuisee)) f.epuisee = null;
  }
}
/* Supprimer des nœuds. Un seul nœud au milieu d'une chaîne — une flèche entrante, une flèche sortante par
   sa première issue — : les deux sont raccordées. Sinon ses flèches partent avec lui. */
function plEdSupprimerNoeuds(ed, cles) {
  const S = new Set(cles);
  if (S.size === 1) {
    const cle = [...S][0], n = plEdNoeud(ed, cle);
    const entrantes = ed.doc.fleches.filter((f) => f.vers === cle && f.de !== cle);
    const premiere = n ? plEdIssues(ed, n.type)[0] : null;
    const suite = ed.doc.fleches.filter((f) => f.de === cle && f.vers !== cle && f.issue === premiere);
    if (entrantes.length === 1 && suite.length === 1 && entrantes[0].de !== suite[0].vers
      && !ed.doc.fleches.some((f) => f.de === entrantes[0].de && f.issue === entrantes[0].issue && f.vers === suite[0].vers)) {
      entrantes[0].vers = suite[0].vers;
    }
  }
  ed.doc.fleches = ed.doc.fleches.filter((f) => !S.has(f.de) && !S.has(f.vers));
  ed.doc.noeuds = ed.doc.noeuds.filter((n) => !S.has(n.cle));
  plEdNettoyerBoucles(ed);
  plEdAppliquerCases(ed, plGrilleCompacter(ed.doc.noeuds));
}
function plEdSupprimerFleche(ed, id) {
  ed.doc.fleches = ed.doc.fleches.filter((f) => String(f.id) !== String(id));
  plEdNettoyerBoucles(ed);
}
/* Insérer un nœud au milieu d'une flèche : elle s'arrête au nouveau nœud, dont la première issue repart
   vers l'ancienne arrivée. Une colonne s'ouvre pour lui. */
function plEdInsererSurFleche(ed, id, type) {
  const f = plEdFleche(ed, id);
  const de = f && plEdNoeud(ed, f.de), vers = f && plEdNoeud(ed, f.vers);
  if (!de || !vers) return null;
  const n = plEdNoeudNeuf(ed, type);
  ed.doc.noeuds.push(n);
  plEdPoser(ed, n.cle, { couloir: 'col', index: vers.col > de.col ? vers.col : de.col + 1, lig: de.lig });
  const arrivee = f.vers;
  f.vers = n.cle;
  const issue = plEdIssues(ed, type)[0];
  if (issue) plEdRelier(ed, n.cle, issue, arrivee);
  return n;
}

/* ---------- copier, coller ---------- */

function plEdCopier(ed, cles) {
  const S = new Set(cles);
  return {
    noeuds: plEdClone(ed.doc.noeuds.filter((n) => S.has(n.cle))),
    fleches: plEdClone(ed.doc.fleches.filter((f) => S.has(f.de) && S.has(f.vers))),
  };
}
/* Coller : des clés et des noms neufs, les flèches internes re-tirées, les références internes (entrées,
   champs « nœud », variables) suivies ; le tout posé sous le dessin, la forme de la sélection gardée. */
function plEdColler(ed, presse) {
  if (!presse || !presse.noeuds.length) return [];
  const connus = presse.noeuds.filter((n) => plEdDecl(ed, n.type));
  const nouvelle = new Map();
  const bas = ed.doc.noeuds.length ? Math.max(...ed.doc.noeuds.map((n) => n.lig)) + 1 : 0;
  const c0 = Math.min(...connus.map((n) => n.col)), l0 = Math.min(...connus.map((n) => n.lig));
  for (const n of connus) nouvelle.set(n.cle, plEdCleNeuve(ed, n.type));
  const suivre = (v) => {
    if (typeof v === 'string') {
      let s = v;
      for (const [a, b] of nouvelle) s = s.replace(new RegExp(`\\{\\{\\s*${a}\\.`, 'g'), `{{${b}.`);
      return s;
    }
    if (Array.isArray(v)) return v.map(suivre);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, suivre(x)]));
    return v;
  };
  for (const n of connus) {
    const copie = plEdClone(n);
    copie.cle = nouvelle.get(n.cle);
    copie.nom = plEdNomNeuf(ed, n.nom || plEdNomType(n.type));
    copie.col = n.col - c0; copie.lig = bas + n.lig - l0;
    const d = plEdDecl(ed, n.type);
    for (const c of d.champs) {
      const v = (copie.params || {})[c.cle];
      if (v == null) continue;
      if (c.type === 'noeud') { if (nouvelle.has(v)) copie.params[c.cle] = nouvelle.get(v); }
      else if (['texte', 'texte_long', 'prompt', 'branche', 'conditions', 'depots'].includes(c.type)) {
        copie.params[c.cle] = c.type === 'conditions'
          ? JSON.parse(JSON.stringify(v), (k, x) => (k === 'gauche' && typeof x === 'string' && nouvelle.has(x.split('.')[0]) ? [nouvelle.get(x.split('.')[0]), ...x.split('.').slice(1)].join('.') : x))
          : suivre(v);
      }
    }
    for (const lien of Object.values(copie.entrees || {})) if (lien && nouvelle.has(lien.de)) lien.de = nouvelle.get(lien.de);
    ed.doc.noeuds.push(copie);
  }
  for (const f of presse.fleches) {
    if (!nouvelle.has(f.de) || !nouvelle.has(f.vers)) continue;
    const copie = { ...plEdClone(f), id: plEdIdFleche(ed), de: nouvelle.get(f.de), vers: nouvelle.get(f.vers) };
    if (copie.epuisee != null) copie.epuisee = nouvelle.get(copie.epuisee) || null;
    ed.doc.fleches.push(copie);
  }
  plEdNettoyerBoucles(ed);
  plEdAppliquerCases(ed, plGrilleCompacter(ed.doc.noeuds));
  return [...nouvelle.values()];
}

/* ---------- l'écart à la référence (« modifié pour ce lancement ») ---------- */

function plEdSansCase(n) { const { col, lig, ...reste } = n; return plEdStable(reste); }
function plEdAjustements(ed) {
  const ref = ed.reference;
  if (!ref) return [];
  const out = [];
  const nomRef = (cle) => { const n = (ref.noeuds || []).find((x) => x.cle === cle); return n ? n.nom || plEdNomType(n.type) : String(cle); };
  const libFleche = (f, nom) => `${nom(f.de)} → ${nom(f.vers)}`;
  const avant = new Map((ref.noeuds || []).map((n) => [n.cle, n]));
  for (const n of ed.doc.noeuds) {
    const a = avant.get(n.cle);
    if (!a) out.push({ genre: 'ajout', cle: n.cle, libelle: tr('pled.ajust.noeud-ajoute', { nom: n.nom || plEdNomType(n.type) }) });
    else if (plEdSansCase(a) !== plEdSansCase(n)) out.push({ genre: 'noeud', cle: n.cle, libelle: tr('pled.ajust.noeud-modifie', { nom: n.nom || plEdNomType(n.type) }) });
  }
  for (const a of ref.noeuds || []) if (!plEdNoeud(ed, a.cle)) out.push({ genre: 'retrait', cle: a.cle, libelle: tr('pled.ajust.noeud-retire', { nom: nomRef(a.cle) }) });
  const fAvant = new Map((ref.fleches || []).map((f) => [String(f.id), f]));
  const nomIci = (cle) => plEdNom(ed, cle);
  for (const f of ed.doc.fleches) {
    const a = fAvant.get(String(f.id));
    if (!a) out.push({ genre: 'ajout', id: f.id, libelle: tr('pled.ajust.fleche-ajoutee', { fleche: libFleche(f, nomIci) }) });
    else if (plEdStable(a) !== plEdStable(f)) out.push({ genre: 'fleche', id: f.id, libelle: tr('pled.ajust.fleche-modifiee', { fleche: libFleche(f, nomIci) }) });
  }
  for (const a of ref.fleches || []) {
    if (!plEdFleche(ed, a.id)) out.push({ genre: 'retrait', id: a.id, libelle: tr('pled.ajust.fleche-retiree', { fleche: libFleche(a, nomRef) }) });
  }
  if (plEdStable(ref.formulaire || []) !== plEdStable(ed.doc.formulaire || [])) out.push({ genre: 'noeud', cle: null, formulaire: true, libelle: tr('pled.ajust.formulaire') });
  return out;
}
/* Défaire UN ajustement : le nœud ou la flèche reprend sa forme de référence, l'ajout disparaît, le
   retrait revient (un nœud revient avec celles de ses flèches dont l'autre bout existe encore). */
function plEdRetablir(ed, aj) {
  const ref = ed.reference;
  if (!ref || !aj) return;
  if (aj.formulaire) { ed.doc.formulaire = plEdClone(ref.formulaire || []); return; }
  if (aj.cle != null) {
    const a = (ref.noeuds || []).find((n) => n.cle === aj.cle), ici = plEdNoeud(ed, aj.cle);
    if (aj.genre === 'ajout') plEdSupprimerNoeuds(ed, [aj.cle]);
    else if (aj.genre === 'noeud' && a && ici) Object.assign(ed.doc.noeuds[ed.doc.noeuds.indexOf(ici)] = plEdClone(a), { col: ici.col, lig: ici.lig });
    else if (aj.genre === 'retrait' && a && !ici) {
      ed.doc.noeuds.push(plEdClone(a));
      plEdPoser(ed, a.cle, { col: a.col, lig: a.lig });
      for (const f of ref.fleches || []) {
        if ((f.de === a.cle || f.vers === a.cle) && plEdNoeud(ed, f.de) && plEdNoeud(ed, f.vers) && !plEdFleche(ed, f.id)) ed.doc.fleches.push(plEdClone(f));
      }
    }
  } else if (aj.id != null) {
    const a = (ref.fleches || []).find((f) => String(f.id) === String(aj.id)), i = ed.doc.fleches.findIndex((f) => String(f.id) === String(aj.id));
    if (aj.genre === 'ajout' && i >= 0) ed.doc.fleches.splice(i, 1);
    else if (aj.genre === 'fleche' && a && i >= 0) ed.doc.fleches[i] = plEdClone(a);
    else if (aj.genre === 'retrait' && a && i < 0 && plEdNoeud(ed, a.de) && plEdNoeud(ed, a.vers)) ed.doc.fleches.push(plEdClone(a));
  }
  plEdNettoyerBoucles(ed);
}
