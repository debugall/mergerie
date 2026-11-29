'use strict';
/* LE CATALOGUE DES NŒUDS. Un adaptateur (`noeuds/<type>.js`) DÉCLARE ce qu'est son nœud — champs,
   entrées, sorties, issues, aide — et sait le démarrer et lire son état. Le panneau de l'éditeur, la
   fiche d'aide et la validation sont générés depuis cette déclaration : ajouter un type de nœud ne
   demande aucun code d'écran.

   Le catalogue est FERMÉ, tenu par le cœur (les nœuds déclarés par un plugin sont reportés). `enregistrer`
   reste ouvert aux tests, qui y posent des adaptateurs dont ils décident l'état à la main. */

/* Le libellé d'un type, pour un message : le nom du dictionnaire, sinon le type lui-même. */
function nomType(type) {
  // eslint-disable-next-line global-require
  const { t } = require('../../core/i18n');
  const cle = `pl.noeud.${type}.nom`;
  const nom = t(cle);
  return nom && nom !== cle ? nom : String(type);
}

const TYPES_CHAMP = ['texte', 'texte_long', 'prompt', 'nombre', 'case', 'choix', 'depots', 'branche', 'verificateurs',
  'profil', 'noeud', 'conditions', 'formulaire', 'horaire', 'evenement', 'skill', 'liste'];
const TYPES_FORMULAIRE = ['ticket', 'perimetre', 'texte', 'mr', 'tickets'];
const FAMILLES = ['declencheur', 'operation', 'controle'];
// Les sorties que tout nœud expose en plus des siennes.
const SORTIES_COMMUNES = [{ cle: 'statut', type: 'statut' }, { cle: 'lien', type: 'texte' }, { cle: 'duree', type: 'nombre' }, { cle: 'tour', type: 'nombre' }];
// Les sous-champs lisibles d'une sortie, par type : `{{depart.ticket.key}}`.
const SOUS_CHAMPS = { ticket: ['key', 'summary', 'context'], verdict: ['ok', 'verdict', 'casses', 'extrait_log', 'verificateur'] };

const types = new Map();
let charge = false;

function normaliser(a) {
  if (!a || !a.type) throw new Error('adaptateur sans type');
  const issues = (a.issues || []).map((i) => (typeof i === 'string' ? { cle: i, sansFleche: i === 'echec' ? 'a_toi' : 'fin' } : i));
  return {
    champs: [], entrees: [], sorties: [], aide: {}, ecritDehors: () => false,
    ...a,
    issues,
  };
}
function enregistrer(adaptateur) {
  const a = normaliser(adaptateur);
  types.set(a.type, a);
  return a;
}
function retirer(type) { types.delete(type); }
function charger() {
  if (charge) return;
  charge = true;
  // eslint-disable-next-line global-require
  for (const a of require('./noeuds')) if (!types.has(a.type)) enregistrer(a);
}
function declaration(type) { charger(); return types.get(type) || null; }
function tous() { charger(); return [...types.values()]; }

/* Les sorties d'un nœud POSÉ : celles du type, ou — pour un déclencheur — celles que son formulaire ou
   son événement produit. */
function sortiesDe(noeud, definition) {
  const d = declaration(noeud && noeud.type);
  if (!d) return [];
  const propres = typeof d.sorties === 'function' ? d.sorties(noeud, definition || {}) : d.sorties;
  return [...propres, ...SORTIES_COMMUNES.filter((c) => !propres.some((p) => p.cle === c.cle))];
}
const issuesDe = (type) => { const d = declaration(type); return d ? d.issues : []; };
const premiereIssue = (type) => { const i = issuesDe(type)[0]; return i ? i.cle : null; };

/* Ce que l'API publie : la déclaration sans ses fonctions. `ecritDehors` devient la liste des variantes
   qui écrivent (quand le type a un champ `variante`), sinon un booléen. */
function publier() {
  return tous().filter((d) => !d.test).map((d) => {
    /* « Peut écrire ailleurs » : avec les valeurs par défaut, ou pour l'une des valeurs d'un champ à choix
       (la variante d'une Merge request, le « publier » d'une Review). Rend ces valeurs, ou un booléen. */
    const ecrivent = [];
    let choix = 0;
    for (const c of d.champs.filter((x) => x.type === 'choix')) {
      for (const v of c.choix || []) { choix += 1; if (d.ecritDehors({ [c.cle]: v })) ecrivent.push({ champ: c.cle, valeur: v }); }
    }
    // Un type qui écrit quelle que soit la valeur choisie (un Codage qui pousse) écrit, tout court.
    const ecrit = ecrivent.length && ecrivent.length < choix ? ecrivent : (ecrivent.length > 0 || !!d.ecritDehors({}));
    return {
      type: d.type, famille: d.famille, champs: d.champs, entrees: d.entrees,
      // Un déclencheur calcule ses sorties : celles d'un formulaire vide sont publiées (le Manuel y ajoute ses champs).
      sorties: typeof d.sorties === 'function' ? d.sorties({ params: {} }, { formulaire: [] }) : d.sorties, sortiesDynamiques: d.type === 'declencheur.manuel',
      issues: d.issues, aide: d.aide, ecritDehors: ecrit,
      exigeMr: !!d.exigeMr, exigeSession: !!d.exigeSession, donneSession: !!d.donneSession,
    };
  });
}

module.exports = {
  TYPES_CHAMP, TYPES_FORMULAIRE, FAMILLES, SORTIES_COMMUNES, SOUS_CHAMPS,
  enregistrer, retirer, declaration, tous, sortiesDe, issuesDe, premiereIssue, publier, nomType,
};
