'use strict';
/* LES VALEURS QUI CIRCULENT DANS UN PIPELINE, leurs VARIABLES et les CONDITIONS — sans base ni réseau.

   — Cinq types : `perimetre` (liste de { repo_id, base, head, head_sha, mr_iid?, mr_url? }), `texte`,
     `ticket` ({ key, summary, context }), `verdict` ({ ok, verdict, casses, extrait_log }), `nombre` ;
     plus `liste` (de textes ou d'objets) et `session` (l'id d'une session de codage).
   — Une variable s'écrit `{{noeud.sortie}}` ou `{{noeud.sortie.champ}}`. Pas de fonction, pas de filtre.
     Une valeur injectée n'est JAMAIS relue : un rapport qui contient `{{autre.sortie}}` reste tel quel.
   — Une condition est une ligne `gauche · opérateur · droite`, réunies en `tous` (ET) ou `un` (OU). */
const { nonFiable } = require('../../core/nonfiable');
const { t } = require('../../core/i18n');

const TYPES = ['perimetre', 'texte', 'ticket', 'verdict', 'nombre', 'liste', 'session', 'statut'];
const TAILLE_MAX = 20000;
const STATUTS = ['fait', 'echec', 'a_toi', 'saute', 'arrete'];
// Une ref telle que git l'admet — la même règle que `jobs/verifications.js` (REF_SURE).
const REF_SURE = /^(?!-)(?!.*\.\.)(?!.*[\s~^:?*[\\])[^\0]{1,200}$/;

const VARIABLE = /\{\{\s*([A-Za-z0-9_-]+)((?:\.[A-Za-z0-9_-]+)+)\s*\}\}/g;

/* Les variables citées par un texte : [{ brut, noeud, chemin: ['sortie', 'champ'] }]. */
function variablesDe(texte) {
  const out = [];
  for (const m of String(texte == null ? '' : texte).matchAll(VARIABLE)) {
    out.push({ brut: m[0], noeud: m[1], chemin: m[2].slice(1).split('.') });
  }
  return out;
}

const dateLocale = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/* Le type d'une valeur, deviné sur sa forme quand la déclaration ne le dit pas. */
function typeDe(v) {
  if (typeof v === 'number') return 'nombre';
  if (typeof v === 'string') return 'texte';
  if (Array.isArray(v)) return v.length && v.every((x) => x && typeof x === 'object' && 'repo_id' in x) ? 'perimetre' : 'liste';
  if (v && typeof v === 'object') {
    if ('verdict' in v && 'ok' in v) return 'verdict';
    if ('key' in v) return 'ticket';
  }
  return 'texte';
}

/* Le rendu d'une valeur dans un texte. `projetDe(repo_id)` nomme un dépôt (injecté : ce module ne lit pas la base). */
function rendre(v, type, { projetDe = (id) => `#${id}` } = {}) {
  const tp = type || typeDe(v);
  if (v == null) return '';
  if (tp === 'nombre') return String(v);
  if (tp === 'perimetre') {
    return (Array.isArray(v) ? v : []).map((p) => `- ${projetDe(p.repo_id)} : ${p.base || '?'} → ${p.head || '?'}`).join('\n');
  }
  if (tp === 'verdict') {
    const casses = (v.casses || []).map((c) => `- ${typeof c === 'string' ? c : c.test}`).join('\n');
    const phrase = v.ok ? t('pl.rendu.vert') : t('pl.rendu.rouge', { verdict: v.verdict ? t(`pl.issue.${v.verdict}`) : '' });
    return casses ? `${phrase}\n${casses}` : phrase;
  }
  if (tp === 'ticket') return [v.key, v.summary].filter(Boolean).join(' — ');
  if (tp === 'liste' || Array.isArray(v)) {
    return (Array.isArray(v) ? v : []).map((x) => `- ${typeof x === 'string' ? x : (x && (x.test || x.key || x.nom)) || JSON.stringify(x)}`).join('\n');
  }
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

/* Une sortie `texte` injectée est plafonnée : coupée par la fin, la coupe est dite. */
function plafonner(texte, max = TAILLE_MAX) {
  const s = String(texte);
  if (s.length <= max) return s;
  return `${s.slice(0, max)}\n${t('pl.rendu.coupe', { n: s.length - max })}`;
}

/* Lire un chemin pointé dans le contexte : `ctx[noeud][sortie][champ…]`. Rend `{ trouve, valeur }`. */
function lire(ctx, noeud, chemin) {
  let v = ctx ? ctx[noeud] : undefined;
  if (v == null) return { trouve: false };
  for (const c of chemin) {
    if (v == null || typeof v !== 'object' || !(c in v)) return { trouve: false };
    v = v[c];
  }
  if (v === undefined || v === null) return { trouve: false };
  return { trouve: true, valeur: v };
}

/* REMPLIR un texte. `ctx` : { <cle de nœud>: { <sortie>: valeur, tour, statut, lien }, pipeline, lancement }.
   `mode` : 'prompt' (les textes venus d'ailleurs sont balisés « contenu non fiable »), 'texte' (tels quels),
   'branche' (le résultat doit être une ref sûre, sinon erreur).
   Une variable sans valeur est une ERREUR (jamais une chaîne vide envoyée à une IA) : `manquantes` les liste.
   `saisies` : les sorties du départ que l'utilisateur a tapées lui-même (les champs du formulaire d'un lancement
   manuel). Donné, tout le reste du départ est tenu pour écrit par d'autres — le titre d'une MR qu'un déclencheur
   Événement transmet est celui de son auteur. Absent : tout le départ est le sien. */
function remplir(texte, ctx, { mode = 'texte', types = {}, projetDe, fiables = ['depart', 'pipeline', 'lancement'], saisies = null } = {}) {
  const manquantes = [];
  const source = String(texte == null ? '' : texte);
  let rendu = source.replace(VARIABLE, (brut, noeud, reste) => {
    const chemin = reste.slice(1).split('.');
    const r = lire(ctx, noeud, chemin);
    if (!r.trouve) { manquantes.push(brut); return brut; }
    const type = (types[noeud] && types[noeud][chemin[0]] && chemin.length === 1) ? types[noeud][chemin[0]] : typeDe(r.valeur);
    let s = rendre(r.valeur, type, { projetDe });
    if (type === 'texte' || typeof r.valeur === 'string') s = plafonner(s);
    /* Un rapport, un log, un ticket : du texte écrit par d'autres. Dans un prompt, il est balisé. Ce que
       l'utilisateur a saisi lui-même au lancement (un champ texte du formulaire) est le sien — sauf le
       contenu d'un ticket, qui vient de Jira. */
    const saisi = fiables.includes(noeud) && (noeud !== 'depart' || !saisies || saisies.has(chemin[0])) && !(chemin[0] === 'ticket' || /context|summary|description/.test(chemin[chemin.length - 1]));
    // Un identifiant court sans espace (une clé de ticket, un nom de branche) ne peut pas porter de consigne : tel quel.
    const jeton = /^[\w.\-/#:@]{1,80}$/.test(s);
    if (mode === 'prompt' && typeof r.valeur !== 'number' && !saisi && !jeton && s) return nonFiable(`${noeud}.${chemin.join('.')}`, s);
    return s;
  });
  if (mode === 'branche') {
    // `{date}` : le jour (2026-12-27), une branche par jour. `{timestamp}` : la seconde Unix, une branche par lancement.
    rendu = rendu.replace(/\{date\}/g, dateLocale()).replace(/\{timestamp\}/g, String(Math.floor(Date.now() / 1000)));
    if (!manquantes.length && !REF_SURE.test(rendu)) {
      const e = new Error(t('pl.err.ref-refusee', { ref: rendu }));
      e.code = 'REF';
      throw e;
    }
  }
  return { texte: rendu, manquantes };
}

/* LES VARIABLES SONT ENREGISTRÉES PAR `cle`, AFFICHÉES PAR `nom` : renommer un nœud ne casse rien.
   `afficher` remplace la clé par le nom, `stocker` fait l'inverse — l'aller-retour est exact. */
const nomVariable = (nom) => String(nom || '').trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
function afficher(texte, noeuds) {
  const parCle = new Map(noeuds.map((n) => [n.cle, n]));
  return String(texte == null ? '' : texte).replace(VARIABLE, (brut, cle, reste) => {
    const n = parCle.get(cle);
    const nom = n ? nomVariable(n.nom) : '';
    return n && nom && nom !== cle ? `{{${nom}${reste}}}` : brut;
  });
}
function stocker(texte, noeuds) {
  const parNom = new Map();
  for (const n of noeuds) { const nom = nomVariable(n.nom); if (nom && !parNom.has(nom)) parNom.set(nom, n.cle); }
  const cles = new Set(noeuds.map((n) => n.cle));
  return String(texte == null ? '' : texte).replace(VARIABLE, (brut, nom, reste) => {
    if (cles.has(nom)) return brut;                     // déjà une clé : elle gagne sur un nom homonyme
    return parNom.has(nom) ? `{{${parNom.get(nom)}${reste}}}` : brut;
  });
}

/* ---------- Conditions ---------- */

const OPERATEURS = {
  nombre: ['=', '!=', '<', '<=', '>', '>='],
  texte: ['contient', 'ne_contient_pas', 'est_vide', 'pas_vide'],
  verdict: ['est_vert', 'est_rouge'],
  statut: ['est', 'n_est_pas'],
  liste: ['est_vide', 'pas_vide', 'compte>='],
};
OPERATEURS.perimetre = OPERATEURS.liste;
const SANS_DROITE = new Set(['est_vide', 'pas_vide', 'est_vert', 'est_rouge']);
const nombre = (v) => (typeof v === 'number' ? v : Number(String(v).replace(',', '.')));

/* Une ligne : `{ gauche: 'review.note', op: '>=', droite: 8 }`. Une sortie absente rend la ligne FAUSSE
   (`absente: true`), et l'appelant le journalise. */
function evaluerLigne(ligne, ctx) {
  const [noeud, ...chemin] = String(ligne.gauche || '').split('.');
  const r = lire(ctx, noeud, chemin);
  if (!r.trouve) return { vrai: false, absente: true };
  const v = r.valeur;
  const d = ligne.droite;
  switch (ligne.op) {
    case '=': return { vrai: nombre(v) === nombre(d) };
    case '!=': return { vrai: nombre(v) !== nombre(d) };
    case '<': return { vrai: nombre(v) < nombre(d) };
    case '<=': return { vrai: nombre(v) <= nombre(d) };
    case '>': return { vrai: nombre(v) > nombre(d) };
    case '>=': return { vrai: nombre(v) >= nombre(d) };
    case 'contient': return { vrai: String(v).toLowerCase().includes(String(d == null ? '' : d).toLowerCase()) };
    case 'ne_contient_pas': return { vrai: !String(v).toLowerCase().includes(String(d == null ? '' : d).toLowerCase()) };
    case 'est_vide': return { vrai: Array.isArray(v) ? v.length === 0 : !String(v).trim() };
    case 'pas_vide': return { vrai: Array.isArray(v) ? v.length > 0 : !!String(v).trim() };
    case 'est_vert': return { vrai: !!(v && v.ok) };
    case 'est_rouge': return { vrai: !(v && v.ok) };
    case 'est': return { vrai: String(v) === String(d) };
    case 'n_est_pas': return { vrai: String(v) !== String(d) };
    case 'compte>=': return { vrai: (Array.isArray(v) ? v.length : 0) >= nombre(d) };
    default: return { vrai: false, absente: true };
  }
}
/* `params` : { tous: [lignes] } (ET) ou { un: [lignes] } (OU). Rend { vrai, absentes: [gauche…] }. */
function evaluer(params, ctx) {
  const ou = Array.isArray(params && params.un) && params.un.length;
  const lignes = (ou ? params.un : (params && params.tous)) || [];
  const res = lignes.map((l) => ({ l, r: evaluerLigne(l, ctx) }));
  const absentes = res.filter((x) => x.r.absente).map((x) => x.l.gauche);
  const vrai = lignes.length > 0 && (ou ? res.some((x) => x.r.vrai) : res.every((x) => x.r.vrai));
  return { vrai, absentes };
}
/* La règle en clair, pour la boîte : « review.note ≥ 8 ». `nomDe(cle)` rend le nom affiché d'un nœud. */
const CLE_OP = { '=': 'eq', '!=': 'ne', '<': 'lt', '<=': 'le', '>': 'gt', '>=': 'ge', 'compte>=': 'compte' };
const cleOperateur = (op) => `pl.op.${CLE_OP[op] || op}`;
function libelleCondition(params, { nomDe = (c) => c, lang } = {}) {
  const ou = Array.isArray(params && params.un) && params.un.length;
  const lignes = (ou ? params.un : (params && params.tous)) || [];
  const tr = (cle, vars) => (lang ? i18nLang(lang, cle, vars) : t(cle, vars));
  const une = (l) => {
    const [noeud, ...chemin] = String(l.gauche || '').split('.');
    const g = [nomDe(noeud), ...chemin].join('.');
    const virgule = tr('pl.op.virgule');
    const d = SANS_DROITE.has(l.op) ? '' : ` ${String(l.droite == null ? '' : l.droite).replace('.', virgule)}`;
    return `${g} ${tr(cleOperateur(l.op))}${d}`;
  };
  return lignes.map(une).join(` ${tr(ou ? 'pl.op.ou' : 'pl.op.et')} `);
}
/* Traduire dans une langue donnée sans changer celle du serveur (le libellé d'une règle, fr et en). */
function i18nLang(lang, cle, vars) {
  const i18n = require('../../core/i18n');
  const avant = i18n.getLang ? i18n.getLang() : 'fr';
  try { i18n.setLang(lang); return i18n.t(cle, vars); } finally { i18n.setLang(avant); }
}

/* ---------- Périmètres ---------- */

/* Réunir des périmètres par dépôt. Le même dépôt avec deux `head` différents : `conflits` le dit — on ne
   choisit pas à la place de l'utilisateur. */
function reunir(perimetres) {
  const par = new Map();
  const conflits = [];
  for (const p of perimetres) {
    for (const x of p || []) {
      const deja = par.get(x.repo_id);
      if (!deja) { par.set(x.repo_id, { ...x }); continue; }
      if ((deja.head || '') !== (x.head || '')) { if (!conflits.includes(x.repo_id)) conflits.push(x.repo_id); continue; }
      par.set(x.repo_id, { ...deja, ...Object.fromEntries(Object.entries(x).filter(([, v]) => v != null)) });
    }
  }
  return { perimetre: [...par.values()], conflits };
}

module.exports = {
  TYPES, STATUTS, TAILLE_MAX, REF_SURE, OPERATEURS, SANS_DROITE,
  variablesDe, remplir, rendre, plafonner, typeDe, lire, dateLocale, afficher, stocker, nomVariable,
  evaluer, evaluerLigne, libelleCondition, cleOperateur, reunir,
};
