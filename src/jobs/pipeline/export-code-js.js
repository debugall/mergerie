'use strict';
/* LE `pipeline.js` D'UN EXPORT EN CODE AUTONOME (export-pipeline.md § 6.2 à 6.4). Pas d'interpréteur de graphe : du
   code direct, un `main` qui suit les flèches. Une flèche bornée (`max`) devient une boucle `for (;;)` et son
   compteur ; une Condition devient un `if` ; un nœud où se rejoignent plusieurs branches devient une fonction.
   Les nombres des conditions et les `max` des flèches deviennent des constantes en tête du fichier, réglables
   dans le `.env`. La sortie est STABLE : même graphe, même fichier, octet pour octet.
   `verifier` dit, avant toute génération, ce que ce fichier ne saurait pas écrire (variables, opérateurs,
   branches parallèles, boucles emmêlées) : ce sont des refus de l'export. */
const { t } = require('../../core/i18n');
const valeurs = require('./valeurs');
const catalogue = require('./catalogue');

// Ce que chaque étape du kit rend, par type de nœud (les sorties communes en plus), et leur genre.
const SORTIES_KIT = {
  codage: { resume: 'texte' },
  review: { rapport: 'texte', note: 'nombre', bloquants: 'nombre', majeurs: 'nombre', mineurs: 'nombre' },
  merge_request: {}, jira: {}, sortie: {}, condition: {},
  verification: { extrait_log: 'texte' },
  diagnostic: { cause: 'texte', preuve: 'texte' },
  tests: { couvert_par: 'texte' },
  approbation: { commentaire: 'texte' },
};
// Les types dont l'étape rend un périmètre (le sien, ou celui qu'elle a reçu).
const AVEC_PERIMETRE = ['codage', 'review', 'merge_request', 'verification', 'diagnostic', 'tests', 'approbation'];
const COMMUNES = { statut: 'texte', lien: 'texte', duree: 'nombre', tour: 'nombre' };
// Une valeur écrite par d'autres (Jira, la forge, l'agent) : encadrée comme donnée dans un prompt.
const NON_FIABLES = new Set(['rapport', 'resume', 'summary', 'context', 'extrait_log', 'cause', 'preuve', 'couvert_par', 'commentaire']);
const ETIQUETTES = { rapport: 'report', resume: 'summary', extrait_log: 'verifier output', couvert_par: 'covering tests' };
const CAS_SORTIES = Object.keys(SORTIES_KIT.review).filter((k) => SORTIES_KIT.review[k] === 'nombre');
const OPS_NOMBRE = ['=', '!=', '<', '<=', '>', '>='];
const OPS_TEXTE = ['contient', 'ne_contient_pas', 'est_vide', 'pas_vide'];
const VARIABLE = /\{\{\s*([A-Za-z0-9_-]+)((?:\.[A-Za-z0-9_-]+)+)\s*\}\}/g;

/* Un texte de l'utilisateur posé sur UNE ligne d'un fichier généré (commentaire, `.env`, titre) : les caractères de
   contrôle et les fins de ligne JavaScript (U+2028, U+2029) deviennent des espaces — un nom de pipeline ne
   sort jamais d'un commentaire `//` ni n'ajoute une variable au `.env`. */
const uneLigne = (s) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ');
/* Un nombre écrit dans le code généré : vérifié ici, jamais recopié tel quel (une valeur du document n'est pas
   forcément un nombre). `entier` : une borne de boucle. */
function nombreSur(v, { entier = false } = {}) {
  const n = typeof v === 'number' ? v : Number(String(v == null ? '' : v).replace(',', '.'));
  if (entier ? !Number.isInteger(n) : !Number.isFinite(n)) throw new Error(`export: not a ${entier ? 'whole ' : ''}number: ${uneLigne(v).slice(0, 40)}`);
  return String(n);
}
const ident = (k) => /^[A-Za-z_$][\w$]*$/.test(k);
const acces = (obj, k, opt = false) => (ident(k) ? `${obj}${opt ? '?.' : '.'}${k}` : `${obj}${opt ? '?.' : ''}[${JSON.stringify(k)}]`);
const chaine = (s) => `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r')}'`;
const litteral = (s) => String(s).replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${').replace(/\n/g, '\\n').replace(/\r/g, '\\r');
const nomCle = (cle) => String(cle).toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'NOEUD';
const camel = (cle) => String(cle).split(/[^A-Za-z0-9]+/).filter(Boolean).map((x) => x[0].toUpperCase() + x.slice(1)).join('');

const typeSortie = (n, out) => (n ? ((SORTIES_KIT[n.type] || {})[out] || COMMUNES[out] || null) : null);
const declencheur = (g) => g.noeuds.find((n) => /^declencheur\./.test(n.type));
const estDepart = (g, cle) => cle === 'depart' || cle === (declencheur(g) || {}).cle;

/* ---------- Les constantes (§ 6.4) ---------- */

function constantesDe(graphe) {
  const out = [];
  const pris = new Map();
  const nom = (base) => { const n = (pris.get(base) || 0) + 1; pris.set(base, n); return n === 1 ? base : `${base}_${n}`; };
  for (const n of graphe.noeuds.filter((x) => x.type === 'condition')) {
    const r = (n.params || {}).regle || {};
    const lignes = (Array.isArray(r.un) && r.un.length ? r.un : r.tous) || [];
    lignes.forEach((l, i) => { if (OPS_NOMBRE.includes(l.op)) out.push({ nom: nom(`${nomCle(n.cle)}_SEUIL`), valeur: Number(String(l.droite).replace(',', '.')), entier: false, cle: n.cle, ligne: i }); });
  }
  for (const f of graphe.fleches.filter((x) => x.max != null)) out.push({ nom: nom(`${nomCle(f.de)}_TOURS_MAX`), valeur: f.max, entier: true, fleche: f.id, cle: f.de });
  return out;
}
constantesDe.nomCle = nomCle;

/* ---------- Les variables de gabarit (§ 6.2) ---------- */

/* Une variable → { expr, label? } (label : la valeur est non fiable), ou { raison } quand elle ne s'exporte pas. */
function expressionDe(graphe, v) {
  const brut = v.brut;
  const refus = { get raison() { return t('pl.code.refus.variable', { variable: brut }); } };
  if (estDepart(graphe, v.noeud)) {
    const champ = (graphe.formulaire || []).find((c) => c.cle === v.chemin[0]);
    if (!champ) return refus;
    if (champ.type === 'ticket' && v.chemin.length === 2 && ['key', 'summary', 'context'].includes(v.chemin[1])) {
      const base = acces('inputs', champ.cle);
      return { expr: acces(base, v.chemin[1]), label: v.chemin[1] === 'key' ? null : `\`ticket \${${acces(base, 'key')}}\`` };
    }
    if (champ.type === 'texte' && v.chemin.length === 1) return { expr: acces('inputs', champ.cle) };
    return refus;
  }
  const n = graphe.noeuds.find((x) => x.cle === v.noeud);
  if (!n || v.chemin.length !== 1 || !typeSortie(n, v.chemin[0])) return refus;
  const expr = acces(acces('outputs', n.cle), v.chemin[0]);
  return { expr, label: NON_FIABLES.has(v.chemin[0]) ? chaine(`${n.cle} ${ETIQUETTES[v.chemin[0]] || v.chemin[0]}`) : null };
}

/* Un texte de nœud → une expression JavaScript. `prompt` : les valeurs non fiables passent par `untrusted()`. */
function texteJs(graphe, texte, { prompt = false, usages } = {}) {
  const s = String(texte == null ? '' : texte);
  if (!s) return "''";
  const vars = valeurs.variablesDe(s);
  const rendu = (v) => {
    const e = expressionDe(graphe, v);
    if (prompt && e.label) { usages.add('untrusted'); return `untrusted(${e.label}, ${e.expr})`; }
    return e.expr;
  };
  if (vars.length === 1 && vars[0].brut === s.trim() && prompt && expressionDe(graphe, vars[0]).label) return rendu(vars[0]);
  let out = '';
  let i = 0;
  for (const m of s.matchAll(VARIABLE)) {
    out += litteral(s.slice(i, m.index));
    out += `\${${rendu({ brut: m[0], noeud: m[1], chemin: m[2].slice(1).split('.') })}}`;
    i = m.index + m[0].length;
  }
  out += litteral(s.slice(i));
  return `\`${out}\``;
}

/* ---------- Les conditions (§ 6.3) ---------- */

function ligneJs(graphe, l, constante, usages) {
  const [src, ...chemin] = String(l.gauche || '').split('.');
  let v;
  let genre;
  if (estDepart(graphe, src)) {
    const champ = (graphe.formulaire || []).find((c) => c.cle === chemin[0]);
    if (!champ || champ.type !== 'texte' || chemin.length !== 1) return null;
    v = acces('inputs', champ.cle, true);
    genre = 'texte';
  } else {
    const n = graphe.noeuds.find((x) => x.cle === src);
    genre = chemin.length === 1 ? typeSortie(n, chemin[0]) : null;
    if (!genre) return null;
    v = acces(acces('outputs', n.cle, true), chemin[0], true);
  }
  if (genre === 'nombre' && OPS_NOMBRE.includes(l.op)) {
    if (['>=', '>', '<', '<='].includes(l.op)) return `${v} ${l.op} ${constante}`;
    usages.add('cond');
    return `cond.${l.op === '=' ? 'eq' : 'ne'}(${v}, ${constante})`;
  }
  if (genre === 'texte' && OPS_TEXTE.includes(l.op)) {
    usages.add('cond');
    const f = { contient: 'contains', ne_contient_pas: 'notContains', est_vide: 'isEmpty', pas_vide: 'notEmpty' }[l.op];
    return ['est_vide', 'pas_vide'].includes(l.op) ? `cond.${f}(${v})` : `cond.${f}(${v}, ${chaine(l.droite == null ? '' : l.droite)})`;
  }
  return null;
}
function conditionJs(graphe, n, constantes, usages) {
  const r = (n.params || {}).regle || {};
  const ou = Array.isArray(r.un) && r.un.length;
  const lignes = (ou ? r.un : r.tous) || [];
  if (!lignes.length) return 'false';
  const parts = lignes.map((l, i) => ligneJs(graphe, l, (constantes.find((c) => c.cle === n.cle && c.ligne === i) || {}).nom, usages));
  if (parts.some((p) => p == null)) return null;
  return parts.length === 1 ? parts[0] : parts.map((p) => `(${p})`).join(ou ? ' || ' : ' && ');
}

/* ---------- Les issues d'un nœud ---------- */

/* L'issue par défaut d'un type (la première du catalogue : fait, vert, corrige, ecrits, continuer), et celles que le
   code généré traite en plus : une issue qui a une flèche, ou qui finit bien le lancement sans flèche (`sansFleche:
   'fin'` : refuser une approbation, « couvert » sans suite). Toute autre issue arrête le lancement en erreur. */
const defautDe = (n) => catalogue.premiereIssue(n.type) || 'fait';
const finitBien = (n, issue) => ((catalogue.issuesDe(n.type) || []).find((i) => i.cle === issue) || {}).sansFleche === 'fin';
function issuesGerees(graphe, n) {
  const d = defautDe(n);
  const autres = (catalogue.issuesDe(n.type) || []).map((i) => i.cle)
    .filter((i) => i !== d && (graphe.fleches.some((f) => f.de === n.cle && f.issue === i) || finitBien(n, i)));
  return [d, ...autres];
}

/* ---------- La forme du graphe : boucles, jonctions ---------- */

function analyser(graphe) {
  const erreurs = [];
  const avant = graphe.fleches.filter((f) => f.max == null);
  const retour = graphe.fleches.filter((f) => f.max != null);
  const atteint = (de, aretes, sens = 'vers') => {
    const vus = new Set([de]);
    const pile = [de];
    while (pile.length) { const c = pile.pop(); for (const f of aretes) { const [a, b] = sens === 'vers' ? [f.de, f.vers] : [f.vers, f.de]; if (a === c && !vus.has(b)) { vus.add(b); pile.push(b); } } }
    return vus;
  };
  const boucles = [];
  for (const f of retour) {
    const depuis = atteint(f.vers, avant);
    const jusqua = atteint(f.de, avant, 'de');
    const membres = new Set([...depuis].filter((c) => jusqua.has(c)));
    membres.add(f.vers); membres.add(f.de);
    if (boucles.some((b) => b.tete === f.vers)) { erreurs.push({ cle: f.vers, raison: t('pl.code.refus.boucle') }); continue; }
    boucles.push({ tete: f.vers, source: f.de, fleche: f, membres });
  }
  for (const a of boucles) {
    for (const b of boucles) {
      if (a === b) continue;
      const commun = [...a.membres].filter((c) => b.membres.has(c));
      if (commun.length && commun.length !== a.membres.size && commun.length !== b.membres.size) erreurs.push({ cle: a.tete, raison: t('pl.code.refus.boucle') });
    }
  }
  for (const b of boucles) {
    const sorties = new Set(graphe.fleches.filter((f) => f.max == null && b.membres.has(f.de) && !b.membres.has(f.vers)).map((f) => f.vers));
    b.sortie = sorties.size === 1 ? [...sorties][0] : null;
    b.profondeur = boucles.filter((x) => x !== b && [...b.membres].every((c) => x.membres.has(c))).length;
  }
  for (const b of boucles) b.etiquette = boucles.some((x) => x !== b && (x.profondeur !== b.profondeur)) ? `boucle${camel(b.tete)}` : null;
  const dansBoucle = (cle) => boucles.some((b) => b.membres.has(cle));
  const jonctions = new Set(graphe.noeuds.filter((n) => avant.filter((f) => f.vers === n.cle).length > 1 && !dansBoucle(n.cle)).map((n) => n.cle));
  const vues = new Set();
  for (const f of graphe.fleches) {
    const k = `${f.de}|${f.issue}`;
    if (vues.has(k)) erreurs.push({ cle: f.de, raison: t('pl.code.refus.parallele', { issue: f.issue }) });
    vues.add(k);
  }
  return { boucles, jonctions, erreurs };
}

/* ---------- Ce que `verifier` refuse ---------- */

function verifier(g, definition) {
  const graphe = { nom: '', formulaire: definition.formulaire || [], noeuds: g.noeuds, fleches: g.fleches };
  const erreurs = [];
  const champsTexte = { codage: ['prompt', 'message_commit'], merge_request: ['titre', 'texte'], jira: ['cle_ticket', 'texte'], sortie: ['texte'], tests: ['attendu'], approbation: ['texte', 'a_relire'] };
  for (const n of g.noeuds) {
    for (const champ of champsTexte[n.type] || []) {
      for (const v of valeurs.variablesDe((n.params || {})[champ])) {
        const e = expressionDe(graphe, v);
        if (e.raison) erreurs.push({ cle: n.cle, raison: e.raison });
      }
    }
    if (n.type === 'condition') {
      const r = (n.params || {}).regle || {};
      for (const l of (Array.isArray(r.un) && r.un.length ? r.un : r.tous) || []) {
        if (!OPS_NOMBRE.includes(l.op) && !OPS_TEXTE.includes(l.op)) { erreurs.push({ cle: n.cle, raison: t('pl.code.refus.operateur', { op: String(l.op) }) }); continue; }
        if (ligneJs(graphe, l, 'X', new Set()) == null) erreurs.push({ cle: n.cle, raison: t('pl.code.refus.condition-sortie', { gauche: String(l.gauche) }) });
      }
    }
  }
  erreurs.push(...analyser(graphe).erreurs);
  for (const c of constantesDe(graphe)) {
    try { nombreSur(c.valeur, { entier: c.entier }); } catch { erreurs.push({ cle: c.cle, raison: t('pl.code.refus.nombre', { valeur: uneLigne(c.valeur).slice(0, 40) }) }); }
  }
  return erreurs;
}

/* ---------- La génération ---------- */

// Un `require` du fichier généré, écrit sans en avoir la forme ici : scripts/check-deps.js ne le prend pas pour un des nôtres.
const requis = (m) => `require(${chaine(`./${m}`)})`;
const MODULES = {
  coder: requis('etapes/coder'), relire: requis('etapes/relire'), verifier: requis('etapes/verifier'), diagnostic: requis('etapes/diagnostic'),
  tests: requis('etapes/tests'), approbation: requis('etapes/approbation'), mergeRequest: requis('etapes/merge-request'), jira: requis('etapes/jira'), notifier: requis('etapes/notifier'),
};
const MODULE_DE = { codage: 'coder', review: 'relire', verification: 'verifier', diagnostic: 'diagnostic', tests: 'tests', approbation: 'approbation', merge_request: 'mergeRequest', jira: 'jira', sortie: 'notifier' };

function genererPipelineJs(graphe) {
  const usages = new Set();
  const modules = new Set();
  const constantes = constantesDe(graphe);
  const { boucles, jonctions } = analyser(graphe);
  const depart = declencheur(graphe);
  const parCle = new Map(graphe.noeuds.map((n) => [n.cle, n]));
  const sortantes = (cle, issue) => graphe.fleches.filter((f) => f.de === cle && f.issue === issue);
  const amont = (cle) => {
    const vus = new Set();
    const pile = [cle];
    while (pile.length) { const c = pile.pop(); for (const f of graphe.fleches) if (f.max == null && f.vers === c && !vus.has(f.de)) { vus.add(f.de); pile.push(f.de); } }
    return vus;
  };
  const constante = (pred) => (constantes.find(pred) || {}).nom;
  const boucleDeTete = new Map(boucles.map((b) => [b.tete, b]));
  const compteur = (b) => `${camel(b.source).replace(/^./, (c) => c.toLowerCase())}Rounds`;
  const maxDe = (b) => constante((c) => c.fleche === b.fleche.id);

  /* Une entrée câblée sur la sortie d'un nœud : `outputs.<de>?.<sortie>` (un nœud en amont qui n'a pas tourné sur ce
     chemin donne undefined, que l'étape lit comme vide). */
  const lienJs = (lien) => acces(acces('outputs', lien.de, true), String(lien.sortie || 'perimetre').replace(/[^A-Za-z0-9_]/g, '') || 'perimetre', true);
  /* Le périmètre d'un nœud : son entrée câblée, sinon le nœud le plus proche en amont qui en rend un. */
  function perimetreDe(n) {
    const prm = n.params || {};
    if (n.type === 'codage' && prm.mode === 'suite') return acces(acces('outputs', prm.suite_de), 'perimetre');
    const lien = (n.entrees || {}).perimetre;
    if (lien && lien.de != null && !estDepart(graphe, lien.de) && parCle.has(lien.de)) return lienJs(lien);
    const a = amont(n.cle);
    const c = graphe.noeuds.filter((x) => a.has(x.cle) && AVEC_PERIMETRE.includes(x.type))
      .sort((x, y) => amont(y.cle).size - amont(x.cle).size)[0];
    return c ? acces(acces('outputs', c.cle), 'perimetre') : 'null';
  }
  /* Les vérifications dont la sortie rouge est lue ici : celle que le nœud cite (`params.verification`), sinon celles
     dont une flèche autre que « vert » mène à ce nœud. */
  function echecsDe(n) {
    const prm = n.params || {};
    const cles = prm.verification && parCle.has(prm.verification)
      ? [prm.verification]
      : [...new Set(graphe.fleches.filter((f) => f.vers === n.cle && f.issue !== 'vert' && (parCle.get(f.de) || {}).type === 'verification').map((f) => f.de))].sort();
    return `[${cles.map((c) => acces('outputs', c)).join(', ')}]`;
  }
  function ticketDe(n) {
    const lien = (n.entrees || {}).ticket;
    if (lien && estDepart(graphe, lien.de)) return acces('inputs', lien.sortie);
    return null;
  }
  const args = (o) => `{ ${Object.entries(o).filter(([, v]) => v != null).map(([k, v]) => `${k}: ${v}`).join(', ')} }`;
  function appel(n) {
    const prm = n.params || {};
    modules.add(MODULE_DE[n.type]);
    if (n.type === 'codage' && prm.mode === 'suite') return `coder.followUp(${args({ perimeter: perimetreDe(n), prompt: texteJs(graphe, prm.prompt, { prompt: true, usages }) })})`;
    if (n.type === 'codage') {
      const nouvelles = graphe.noeuds.filter((x) => x.type === 'codage' && (x.params || {}).mode !== 'suite');
      return `coder.fresh(${args({
        prompt: texteJs(graphe, prm.prompt, { prompt: true, usages }), ticket: ticketDe(n), push: prm.push === false ? 'false' : 'true',
        mr: chaine(prm.mr || 'non'), questions: prm.questions ? 'true' : 'false',
        commitMessage: prm.message_commit ? texteJs(graphe, prm.message_commit, { usages }) : null,
        branchSuffix: nouvelles.indexOf(n) > 0 ? chaine(`-${String(n.cle).toLowerCase().replace(/[^a-z0-9._-]+/g, '-')}`) : null,
      })})`;
    }
    if (n.type === 'review') return `relire(${args({ perimeter: perimetreDe(n) })})`;
    if (n.type === 'verification') {
      const lienTests = (n.entrees || {}).perimetre_tests;
      const noms = (prm.verificateurs || []).map((x) => uneLigne(x).trim()).filter(Boolean);
      return `verifier(${args({
        perimeter: perimetreDe(n), testsPerimeter: lienTests && lienTests.de != null && parCle.has(lienTests.de) ? lienJs(lienTests) : null,
        verifiers: `[${noms.map(chaine).join(', ')}]`, sides: chaine(prm.cotes === 'branche' ? 'branche' : 'base_puis_branche'), allSteps: prm.tout_derouler ? 'true' : null,
        isolatedHome: prm.home_jetable ? 'true' : null,
      })})`;
    }
    if (n.type === 'diagnostic') return `diagnostic(${args({ perimeter: perimetreDe(n), failures: echecsDe(n) })})`;
    if (n.type === 'tests') return `tests(${args({ perimeter: perimetreDe(n), expected: prm.attendu ? texteJs(graphe, prm.attendu, { prompt: true, usages }) : null, failures: echecsDe(n) })})`;
    if (n.type === 'approbation') return `approbation(${args({ text: texteJs(graphe, prm.texte, { usages }), review: prm.a_relire ? texteJs(graphe, prm.a_relire, { usages }) : null, perimeter: perimetreDe(n) })})`;
    if (n.type === 'merge_request') {
      if (prm.variante === 'ouvrir') return `mergeRequest.open(${args({ perimeter: perimetreDe(n), title: prm.titre ? texteJs(graphe, prm.titre, { usages }) : null, draft: prm.brouillon ? 'true' : 'false', ticket: ticketDe(n) })})`;
      if (prm.variante === 'commenter') return `mergeRequest.comment(${args({ perimeter: perimetreDe(n), text: texteJs(graphe, prm.texte, { usages }) })})`;
      return `mergeRequest.ready(${args({ perimeter: perimetreDe(n) })})`;
    }
    if (n.type === 'jira') {
      const premier = (graphe.formulaire || []).find((c) => c.type === 'ticket');
      const cle = prm.cle_ticket ? texteJs(graphe, prm.cle_ticket, { usages })
        : (ticketDe(n) ? acces(ticketDe(n), 'key') : (premier ? acces(acces('inputs', premier.cle), 'key') : "''"));
      if (prm.variante === 'lire') return `jira.read(${args({ key: cle })})`;
      if (prm.variante === 'commenter') return `jira.comment(${args({ key: cle, text: texteJs(graphe, prm.texte, { usages }) })})`;
      usages.add('config');
      return `jira.status(${args({ key: cle, status: 'config.jiraStatutFin' })})`;
    }
    return `notifier(${args({ text: texteJs(graphe, prm.texte, { usages }) })})`;
  }

  const ind = (lignes, n = 1) => lignes.map((l) => (l ? `${'  '.repeat(n)}${l}` : l));
  const tourDe = (c) => {
    if (!c.boucles.length) return null;
    return c.boucles.length === 1 ? compteur(c.boucles[0]) : `\`${c.boucles.map(compteur).map((x) => `\${${x}}`).join('.')}\``;
  };

  function borne(b, c) {
    const test = `if (${compteur(b)} >= ${maxDe(b)})`;
    if (b.fleche.epuisee && parCle.has(b.fleche.epuisee)) return [`${test} {`, ...ind(chaine_(b.fleche.epuisee, { ...c, boucles: c.boucles.filter((x) => x !== b) })), '}'];
    return [`${test} return finish('seuil');`];
  }
  /* Un chemin tout droit jusqu'à la flèche de retour de `b` : la borne se teste avant, pas après. */
  function toutDroit(cle, b) {
    for (let k = cle, i = 0; i < 50; i += 1) {
      const n = parCle.get(k);
      if (!n || n.type === 'condition' || issuesGerees(graphe, n).length > 1 || boucleDeTete.has(k)) return false;
      const f = sortantes(k, defautDe(n));
      if (f.length !== 1) return false;
      if (f[0] === b.fleche) return true;
      if (f[0].max != null || !b.membres.has(f[0].vers)) return false;
      k = f[0].vers;
    }
    return false;
  }
  function saut(cle, issue, c) {
    const f = sortantes(cle, issue)[0];
    if (!f) return ["return finish('fini');"];
    if (f.max != null) {
      const b = boucles.find((x) => x.fleche === f);
      const l = c.verifiees.has(b) ? [] : [...borne(b, c), `${compteur(b)} += 1;`];
      return [...l, `continue${b.etiquette ? ` ${b.etiquette}` : ''};`];
    }
    const quittees = c.boucles.filter((b) => !b.membres.has(f.vers));
    if (quittees.length) {
      const externe = quittees[0];
      if (f.vers === externe.sortie) return [`break${externe.etiquette ? ` ${externe.etiquette}` : ''};`];
      if (jonctions.has(f.vers)) return [`return at${camel(f.vers)}();`];
      return chaine_(f.vers, { ...c, boucles: c.boucles.filter((b) => !quittees.includes(b)) });
    }
    if (jonctions.has(f.vers)) return [`return at${camel(f.vers)}();`];
    const b = c.boucles[c.boucles.length - 1];
    if (b && !c.verifiees.has(b) && toutDroit(f.vers, b)) {
      return [...borne(b, c), `${compteur(b)} += 1;`, ...chaine_(f.vers, { ...c, verifiees: new Set([...c.verifiees, b]) })];
    }
    return chaine_(f.vers, c);
  }
  function boucle(b, c) {
    const dedans = { ...c, boucles: [...c.boucles, b], verifiees: new Set([...c.verifiees].filter((x) => x !== b)) };
    const corps = chaine_(b.tete, dedans, { tete: true });
    const fin = `continue${b.etiquette ? ` ${b.etiquette}` : ''};`;
    if (corps[corps.length - 1] === fin) corps.pop();
    const out = ['', `let ${compteur(b)} = 0;`, `${b.etiquette ? `${b.etiquette}: ` : ''}for (;;) {`, ...ind(corps), '}'];
    if (b.sortie) out.push(...(jonctions.has(b.sortie) ? [`return at${camel(b.sortie)}();`] : chaine_(b.sortie, c)));
    else out.push("return finish('fini');");
    return out;
  }
  function chaine_(cle, c, { tete = false } = {}) {
    const b = boucleDeTete.get(cle);
    if (b && !tete && !c.boucles.includes(b)) return boucle(b, c);
    const n = parCle.get(cle);
    const tour = tourDe(c);
    if (n.type === 'condition') {
      const expr = conditionJs(graphe, n, constantes, usages);
      const oui = saut(cle, 'oui', c);
      const non = saut(cle, 'non', c);
      const decide = `decide(${chaine(cle)}, ${expr}${tour ? `, { round: ${tour} }` : ''})`;
      usages.add('decide');
      const si = oui.length === 1 ? [`if (${decide}) ${oui[0]}`] : [`if (${decide}) {`, ...ind(oui), '}'];
      return [...si, ...non];
    }
    const issues = issuesGerees(graphe, n);
    const opts = [tour ? `round: ${tour}` : null, issues.length > 1 || issues[0] !== 'fait' ? `outcomes: [${issues.map(chaine).join(', ')}]` : null].filter(Boolean);
    const lignes = [`${acces('outputs', cle)} = await step(${chaine(cle)}, () => ${appel(n)}${opts.length ? `, { ${opts.join(', ')} }` : ''});`];
    for (const issue of issues.slice(1)) {
      const s = sortantes(cle, issue).length ? saut(cle, issue, c) : ["return finish('fini');"];
      lignes.push(`if (${acces(acces('outputs', cle), 'statut')} === ${chaine(issue)}) {`, ...ind(s), '}');
    }
    return [...lignes, ...saut(cle, issues[0], c)];
  }

  const ctx0 = { boucles: [], verifiees: new Set() };
  const corps = depart ? saut(depart.cle, 'fait', ctx0) : ["return finish('fini');"];
  const fonctions = [...jonctions].sort().flatMap((cle) => ['', `async function at${camel(cle)}() {`, ...ind(chaine_(cle, ctx0)), '}']);
  const formulaire = (graphe.formulaire || []).filter((c) => c.type !== 'perimetre');
  const jiraNoeud = graphe.noeuds.some((n) => n.type === 'jira');

  const tete = [
    "'use strict';",
    `// Generated from the pipeline ${JSON.stringify(uneLigne(graphe.nom))}. Edit freely: this file is yours.`,
    `const { ${['start', 'step', usages.has('decide') ? 'decide' : null, 'finish', 'fail'].filter(Boolean).join(', ')} } = ${requis('lib/deroule')};`,
    ...(usages.has('untrusted') ? [`const { untrusted } = ${requis('lib/donnees')};`] : []),
    ...((usages.has('config') || constantes.length) ? [`const { ${[usages.has('config') ? 'config' : null, constantes.length ? 'number' : null].filter(Boolean).join(', ')} } = ${requis('lib/config')};`] : []),
    ...(usages.has('cond') ? [`const cond = ${requis('lib/conditions')};`] : []),
    ...Object.keys(MODULES).filter((m) => modules.has(m)).map((m) => `const ${m} = ${MODULES[m]};`),
  ];
  const cst = constantes.length ? ['', '// Tunable values, taken from the graph. Override them in .env.', ...constantes.map((c) => `const ${c.nom} = number(${chaine(c.nom)}, ${nombreSur(c.valeur, { entier: c.entier })});`)] : [];
  const lignes = [
    ...tete,
    ...cst,
    '',
    'async function main() {',
    `  const { inputs, outputs } = await start({ trigger: ${chaine(depart ? depart.cle : 'depart')}, jira: ${jiraNoeud ? 'true' : 'false'}, ${graphe.noeuds.some((n) => n.type === 'verification') ? 'verifiers: true, ' : ''}form: [`,
    ...formulaire.map((c) => `    { key: ${chaine(c.cle)}, type: ${chaine(c.type)}, required: ${c.obligatoire ? 'true' : 'false'} },`),
    '  ] });',
    '',
    ...ind(corps),
    ...ind(fonctions),
    '}',
    '',
    'main().catch(fail);',
    '',
  ];
  // Pas deux lignes vides de suite, pas de ligne vide juste après une accolade ouvrante.
  return lignes.filter((l, i, a) => !(l === '' && (a[i - 1] === '' || /\{$/.test(a[i - 1] || '')))).map((l) => l.replace(/\s+$/, '')).join('\n');
}

const traduireGabarit = { expressionDe, texteJs, verifier };

module.exports = { genererPipelineJs, traduireGabarit, constantesDe, analyser, issuesGerees, defautDe, finitBien, SORTIES_KIT, CAS_SORTIES, COMMUNES, AVEC_PERIMETRE, nomCle, camel, uneLigne, nombreSur };
