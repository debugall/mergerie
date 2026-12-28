'use strict';
/* LES DÉCLENCHEURS : le premier nœud d'un pipeline, un seul par pipeline. Un déclencheur ne « tourne »
   pas — le lancement naît avec son passage déjà terminé, dont les sorties sont ce qui a été saisi
   (Manuel), le périmètre fixe (Horaire), le payload traduit (Événement) ou le ticket (Ticket).
   Ce qui décide QUAND un pipeline part tout seul vit dans `../declencheurs.js`. */

const TYPE_SORTIE = { ticket: 'ticket', perimetre: 'perimetre', mr: 'perimetre', texte: 'texte', tickets: 'liste' };
const duFormulaire = (definition) => (definition.formulaire || []).filter((c) => c && c.cle).map((c) => ({ cle: c.cle, type: TYPE_SORTIE[c.type] || 'texte' }));
const avecPerimetre = (liste) => (liste.some((s) => s.cle === 'perimetre') ? liste : [...liste, { cle: 'perimetre', type: 'perimetre' }]);
const formulaireDonneMr = (definition) => (definition.formulaire || []).some((c) => c.type === 'mr');

// Les événements du cœur qui portent une merge request : leur payload se traduit en périmètre avec MR.
const EVENEMENTS_MR = ['mr.created', 'review.completed', 'converge.finished'];
const EVENEMENTS = ['mr.created', 'mr.merged', 'tag.created', 'review.completed', 'verify.finished', 'converge.finished', 'session.finished'];

const commun = {
  famille: 'declencheur',
  entrees: [],
  issues: [{ cle: 'fait', sansFleche: 'fin' }],
  ecritDehors: () => false,
  demarrer: () => ({ issue: 'fait', sorties: {} }),
  etat: () => ({ etat: 'fini', issue: 'fait', sorties: {} }),
};
// Le CLI par défaut du pipeline : ce que lancent ses nœuds d'IA qui n'en choisissent pas (`cli-noeud.js`).
const cliDuPipeline = { cle: 'cli', type: 'cli' };
const plafonds = [
  { cle: 'max_par_jour', type: 'nombre', defaut: 20, min: 1, max: 500 },
  { cle: 'simultanes', type: 'nombre', defaut: 1, min: 1, max: 10 },
  { cle: 'si_occupe', type: 'choix', choix: ['attendre', 'ignorer'], defaut: 'attendre' },
  { cle: 'ecritures_autorisees', type: 'case', defaut: false },
  cliDuPipeline,
];

const manuel = {
  ...commun,
  type: 'declencheur.manuel',
  champs: [{ cle: 'formulaire', type: 'formulaire' }, cliDuPipeline],
  sorties: (noeud, definition) => avecPerimetre(duFormulaire(definition)),
  donneMr: (params, noeud, definition) => formulaireDonneMr(definition || {}),
  aide: { montage: ['declencheur.manuel', 'codage'], avant: [], guide: 'declencheurs' },
};
const horaire = {
  ...commun,
  type: 'declencheur.horaire',
  champs: [
    { cle: 'horaire', type: 'horaire', obligatoire: true },
    { cle: 'depots', type: 'depots', obligatoire: true },
    { cle: 'sauter_si_inchange', type: 'case', defaut: false },
    ...plafonds,
  ],
  sorties: () => [{ cle: 'perimetre', type: 'perimetre' }],
  aide: { montage: ['declencheur.horaire', 'git'], avant: [], guide: 'declencheurs' },
};
const evenement = {
  ...commun,
  type: 'declencheur.evenement',
  champs: [
    { cle: 'evenement', type: 'evenement', obligatoire: true },
    { cle: 'depots', type: 'depots' },
    { cle: 'branche_cible', type: 'texte' },
    { cle: 'seulement_en_echec', type: 'case', defaut: false },
    ...plafonds,
  ],
  sorties: () => [
    { cle: 'perimetre', type: 'perimetre' }, { cle: 'evenement', type: 'texte' }, { cle: 'titre', type: 'texte' },
    { cle: 'note', type: 'nombre' }, { cle: 'verdict', type: 'texte' }, { cle: 'resultat', type: 'texte' }, { cle: 'url', type: 'texte' }, { cle: 'chemin', type: 'texte' },
  ],
  donneMr: (params) => EVENEMENTS_MR.includes(params.evenement),
  aide: { montage: ['declencheur.evenement', 'review'], avant: [], guide: 'declencheurs' },
};
const ticket = {
  ...commun,
  type: 'declencheur.ticket',
  champs: [
    { cle: 'statut', type: 'texte' },
    { cle: 'depots', type: 'depots' },
    ...plafonds,
  ],
  sorties: () => [{ cle: 'ticket', type: 'ticket' }, { cle: 'perimetre', type: 'perimetre' }],
  aide: { montage: ['declencheur.ticket', 'codage'], avant: [], guide: 'declencheurs' },
};

/* Écoutés SEULEMENT quand un pipeline armé les cite : les écouter fait travailler le cœur (`tag.created` : la
   découverte ne lit les tags sur la forge que si quelqu'un écoute). */
const EVENEMENTS_SUR_DEMANDE = ['tag.created'];
module.exports = { manuel, horaire, evenement, ticket, EVENEMENTS, EVENEMENTS_MR, EVENEMENTS_SUR_DEMANDE };
