'use strict';
/* LES CATÉGORIES DU DÉPÔT PARTAGÉ (secu_action_plan.md, P5).
 *
 * Le catalogue range chaque table qui a son propre fichier dans le dépôt de données sous une catégorie, que la
 * politique peut ouvrir ou fermer (`partage.categories`). Il est la source de `docs/admin/DONNEES-PARTAGEES.md`,
 * et un test vérifie qu'aucune table partagée n'y manque.
 *
 * TROIS RÈGLES :
 * - SANS la clé, tout se partage comme avant : `actives()` rend `null`, et rien ne filtre.
 * - FILTRER N'EST JAMAIS SUPPRIMER : une table fermée n'est ni écrite ni lue, et son absence ne retire aucun
 *   fichier du dépôt ni aucune ligne locale (le dépôt est commun à l'équipe).
 * - UNE CATÉGORIE EST FERMÉE PAR SES LIENS : elle entraîne celles qu'elle `requiert`, sans quoi l'import laisserait
 *   des orphelins réessayés à chaque synchronisation. Une catégorie `sensible` n'est jamais entraînée : il faut la
 *   nommer, et ce qui la requiert reste fermé, avec un écart dit.
 */
const politique = require('../core/politique');

/** @type {{ cle: string, tables: string[], requiert: string[], sensibilite: 'autorisee'|'sensible', contenu: string, retention: string }[]} */
const CATALOGUE = [
  { cle: 'reglages', tables: ['config'], requiert: [], sensibilite: 'autorisee',
    contenu: 'réglages d’équipe (forges, modèles, cadences ; jamais un jeton)', retention: 'tant que l’équipe existe' },
  { cle: 'groupes', tables: ['repo_group'], requiert: [], sensibilite: 'autorisee',
    contenu: 'groupes de dépôts', retention: 'tant que le groupe sert' },
  { cle: 'mrs', tables: ['mr'], requiert: [], sensibilite: 'autorisee',
    contenu: 'état de traitement des merge requests (statut, contexte saisi)', retention: 'durée de vie de la MR' },
  { cle: 'reviews', tables: ['review', 'review_version', 'convergence_run'], requiert: ['mrs'], sensibilite: 'autorisee',
    contenu: 'rapports de review et leurs versions (extraits de code cités)', retention: '`retention.categories.reviews`' },
  { cle: 'regles', tables: ['review_rule'], requiert: ['groupes'], sensibilite: 'autorisee',
    contenu: 'instructions de review par dépôt ou groupe', retention: 'tant que la règle sert' },
  { cle: 'verificateurs', tables: ['verifier', 'verification'], requiert: ['groupes'], sensibilite: 'autorisee',
    contenu: 'vérificateurs (commandes) et verdicts avec extrait de journal', retention: '`retention.categories.verificateurs`' },
  { cle: 'lots', tables: ['lot'], requiert: ['mrs'], sensibilite: 'autorisee',
    contenu: 'lots de livraison', retention: 'tant que le lot sert' },
  { cle: 'agents', tables: ['agent', 'agent_knowledge'], requiert: [], sensibilite: 'autorisee',
    contenu: 'profils d’agents et connaissances (cartes de domaine)', retention: 'versions conservées' },
  { cle: 'sessions', tables: ['task', 'question', 'local_task', 'agent_pass', 'piece_jointe', 'session_message'], requiert: [], sensibilite: 'sensible',
    contenu: 'sessions cochées « partager » : prompts, sorties d’agents, pièces jointes', retention: '`retention.categories.sessions`' },
  { cle: 'specs', tables: ['ticket_spec', 'ticket_spec_version'], requiert: ['sessions'], sensibilite: 'autorisee',
    contenu: 'spécifications de tickets', retention: 'versions conservées' },
  { cle: 'notes', tables: ['note_page'], requiert: [], sensibilite: 'autorisee',
    contenu: 'pages de notes cochées « partager »', retention: 'tant que la page existe' },
  { cle: 'todos', tables: ['todo'], requiert: [], sensibilite: 'autorisee',
    contenu: 'todos partagées', retention: 'tant que la todo existe' },
  { cle: 'pipelines', tables: ['pipeline'], requiert: [], sensibilite: 'autorisee',
    contenu: 'définitions de pipelines partagées', retention: 'tant que le pipeline existe' },
  { cle: 'chantiers', tables: ['workspace', 'workspace_decision'], requiert: [], sensibilite: 'autorisee',
    contenu: 'chantiers partagés et leurs décisions', retention: 'tant que le chantier existe' },
  /* À PART, ET SENSIBLE : un fichier déposé est un document quelconque (maquette, export, PDF). Une politique qui
     ouvrait `chantiers` avant eux ne les ouvre pas : il faut nommer la catégorie. */
  { cle: 'chantier-fichiers', tables: ['workspace_file'], requiert: ['chantiers'], sensibilite: 'sensible',
    contenu: 'fichiers de chantier cochés « partager » : documents déposés, binaire compris', retention: 'tant que le fichier existe' },
];
/* Le nom d'avant le catalogue, cité par l'exemple du guide d'administration : il reste valide. */
const ALIAS = { review: 'reviews', verifiers: 'verificateurs', settings: 'reglages', rules: 'regles', groups: 'groupes' };

const parCle = new Map(CATALOGUE.map((c) => [c.cle, c]));
const parTable = new Map(CATALOGUE.flatMap((c) => c.tables.map((t) => [t, c.cle])));

/** La catégorie d'une table, ou `null` si elle n'est pas au catalogue. */
const categorieDe = (table) => parTable.get(table) || null;

/**
 * Ce que la politique ouvre : `null` sans la clé (tout se partage), sinon
 * `{ tables: Set, categories: string[], inconnues: string[], fermees: { cle, faute }[] }`.
 * `fermees` : ce qui était demandé mais reste fermé, parce que ce qu'il requiert est sensible et non nommé.
 */
function calculer(liste) {
  if (!Array.isArray(liste)) return null;
  const nommees = new Set();
  const inconnues = [];
  for (const brut of liste) {
    const n = ALIAS[String(brut).trim()] || String(brut).trim();
    if (parCle.has(n)) nommees.add(n); else inconnues.push(String(brut));
  }
  const fermees = [];
  const ouvertes = new Set();
  /* Fermeture par les liens. Une sensible n'est entraînée que si elle est nommée : sinon ce qui la requiert
     reste fermé, et c'est dit. */
  const ouvrir = (cle, chemin = []) => {
    if (ouvertes.has(cle)) return true;
    if (chemin.includes(cle)) return true;
    const c = parCle.get(cle);
    if (c.sensibilite === 'sensible' && !nommees.has(cle)) return false;
    for (const r of c.requiert) {
      if (!ouvrir(r, [...chemin, cle])) { fermees.push({ cle, faute: r }); return false; }
    }
    ouvertes.add(cle);
    return true;
  };
  for (const n of nommees) ouvrir(n);
  const categories = CATALOGUE.map((c) => c.cle).filter((c) => ouvertes.has(c));
  return {
    tables: new Set(categories.flatMap((c) => parCle.get(c).tables)),
    categories, inconnues, fermees,
  };
}

let memo = { cle: undefined, val: null };
/** Le calcul pour la politique en vigueur, mémorisé tant qu'elle ne change pas. */
function actives() {
  const liste = politique.parametre('partage', 'categories');
  const cle = liste ? JSON.stringify(liste) : null;
  if (memo.cle !== cle) memo = { cle, val: calculer(liste || null) };
  return memo.val;
}

/* Ce que la rétention locale (`retention-partage.js`) peut retirer, par catégorie — les ENFANTS D'ABORD. Les
   définitions (vérificateurs, agents, règles) et les caches de la forge (`mr`) n'échoient pas : seuls les produits
   (prompts, sorties, rapports, verdicts, versions) le font. */
const PURGEABLES = {
  sessions: ['agent_pass', 'piece_jointe', 'question', 'local_task', 'task'],
  reviews: ['convergence_run', 'review_version', 'review'],
  verificateurs: ['verification', 'verifier_probe'],
  specs: ['ticket_spec_version'],
};
/** Les catégories de `retention.categories` que la rétention ne sait pas traiter : des écarts. */
const nonPurgeables = () => Object.keys(politique.parametre('retention', 'categories') || {}).filter((c) => !PURGEABLES[c]);

/** Cette table est-elle fermée par la politique ? Une table hors catalogue ne l'est jamais. */
function exclue(table) {
  const a = actives();
  return !!(a && categorieDe(table) && !a.tables.has(table));
}

module.exports = { CATALOGUE, ALIAS, PURGEABLES, categorieDe, calculer, actives, exclue, nonPurgeables };
