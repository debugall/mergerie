'use strict';
/* LES PIPELINES LIVRÉS PAR DÉFAUT. Ils ne se modifient pas : on les duplique (`POST /api/pipelines` avec
   `modele`), puis on choisit ses dépôts et ses vérificateurs — un modèle naît en brouillon tant qu'il en manque.
   « Ticket → MR prête » recouvre volontairement le déroulé d'une session : c'est le banc d'essai. */
const { t } = require('../../core/i18n');

const n = (cle, type, col, lig, params = {}, extra = {}) => ({ cle, type, nom: t(`pl.modele.noeud.${cle}`), col, lig, params, ...extra });

function ticketMr() {
  return {
    format: 1,
    formulaire: [
      { cle: 'ticket', type: 'ticket', libelle: t('pl.form.ticket'), obligatoire: true },
      { cle: 'depots', type: 'perimetre', libelle: t('pl.form.depots'), obligatoire: true },
    ],
    noeuds: [
      n('depart', 'declencheur.manuel', 0, 0),
      n('codage', 'codage', 1, 0, { mode: 'nouvelle', prompt: '{{depart.ticket.context}}', push: true, mr: 'brouillon' }, { entrees: { ticket: { de: 'depart', sortie: 'ticket' } } }),
      n('review', 'review', 2, 0),
      n('assez', 'condition', 3, 0, { regle: { tous: [{ gauche: 'review.note', op: '>=', droite: 8 }] } }),
      n('retours', 'codage', 3, 1, { mode: 'suite', suite_de: 'codage', prompt: `${t('pl.modele.prompt-retours')}\n\n{{review.rapport}}` }),
      n('verif', 'verification', 4, 0, { verificateurs: [], cotes: 'base_puis_branche', essais: 2 }),
      n('diag', 'diagnostic', 5, 1, { methode: 'integree' }),
      n('base_rouge', 'approbation', 5, 2, { texte: t('pl.modele.texte-base-rouge') }),
      n('tests', 'tests', 5, 0, { attendu: '{{depart.ticket.context}}' }),
      n('verif_tests', 'verification', 6, 1, { verificateurs: [], cotes: 'branche', essais: 2 }, { entrees: { perimetre_tests: { de: 'tests', sortie: 'perimetre_tests' } } }),
      n('mr_tests', 'merge_request', 7, 1, { variante: 'prete' }, { entrees: { perimetre: { de: 'tests', sortie: 'perimetre_tests' } } }),
      n('mr_prete', 'merge_request', 7, 0, { variante: 'prete' }, { entrees: { perimetre: { de: 'tests', sortie: 'perimetre' } } }),
      n('jira', 'jira', 8, 0, { variante: 'statut', cle_ticket: '{{depart.ticket.key}}', statut: t('pl.modele.statut-review') }),
      n('notifier', 'sortie', 9, 0, { variante: 'notifier', texte: t('pl.modele.texte-notifier') }),
    ],
    fleches: [
      { id: 'f1', de: 'depart', issue: 'fait', vers: 'codage' },
      { id: 'f2', de: 'codage', issue: 'fait', vers: 'review' },
      { id: 'f3', de: 'review', issue: 'fait', vers: 'assez' },
      { id: 'f4', de: 'assez', issue: 'non', vers: 'retours', libelle: t('pl.modele.fleche-retours') },
      { id: 'f5', de: 'retours', issue: 'fait', vers: 'review', max: 3 },
      { id: 'f6', de: 'assez', issue: 'oui', vers: 'verif' },
      { id: 'f7', de: 'verif', issue: 'base_cassee', vers: 'base_rouge' },
      { id: 'f8', de: 'verif', issue: 'branche_cassee', vers: 'diag' },
      { id: 'f9', de: 'diag', issue: 'corrige', vers: 'verif', max: 2 },
      { id: 'f10', de: 'verif', issue: 'vert', vers: 'tests' },
      { id: 'f11', de: 'tests', issue: 'couvert', vers: 'mr_prete' },
      { id: 'f12', de: 'tests', issue: 'ecrits', vers: 'verif_tests' },
      { id: 'f13', de: 'verif_tests', issue: 'branche_cassee', vers: 'tests', max: 2 },
      { id: 'f14', de: 'verif_tests', issue: 'vert', vers: 'mr_tests' },
      { id: 'f15', de: 'mr_tests', issue: 'fait', vers: 'mr_prete' },
      { id: 'f16', de: 'mr_prete', issue: 'fait', vers: 'jira' },
      { id: 'f17', de: 'jira', issue: 'fait', vers: 'notifier' },
    ],
  };
}

function mrReviewVerif() {
  return {
    format: 1,
    formulaire: [],
    noeuds: [
      n('depart', 'declencheur.evenement', 0, 0, { evenement: 'mr.created', max_par_jour: 20, simultanes: 1, si_occupe: 'attendre', ecritures_autorisees: false }),
      n('review', 'review', 1, 0),
      n('verif', 'verification', 2, 0, { verificateurs: [], cotes: 'base_puis_branche', essais: 2 }),
      n('commenter', 'merge_request', 3, 0, { variante: 'commenter', texte: t('pl.modele.texte-commentaire') }),
    ],
    fleches: [
      { id: 'f1', de: 'depart', issue: 'fait', vers: 'review' },
      { id: 'f2', de: 'review', issue: 'fait', vers: 'verif' },
      { id: 'f3', de: 'verif', issue: 'vert', vers: 'commenter' },
    ],
  };
}

function releaseNocturne() {
  return {
    format: 1,
    formulaire: [],
    noeuds: [
      n('depart', 'declencheur.horaire', 0, 0, { horaire: 'weekly mon,tue,wed,thu,fri 02:00', depots: [], sauter_si_inchange: true, max_par_jour: 2, simultanes: 1, si_occupe: 'ignorer', ecritures_autorisees: false }),
      n('merge', 'git', 1, 0, { variante: 'merge', source: 'develop', cible: 'release' }),
      n('verif', 'verification', 2, 0, { verificateurs: [], cotes: 'branche', essais: 2 }),
      n('tag', 'git', 3, 0, { variante: 'tag', nom: 'nightly-{date}', depuis: 'release' }),
      n('notifier', 'sortie', 4, 0, { variante: 'notifier', texte: t('pl.modele.texte-release') }),
    ],
    fleches: [
      { id: 'f1', de: 'depart', issue: 'fait', vers: 'merge' },
      { id: 'f2', de: 'merge', issue: 'fait', vers: 'verif' },
      { id: 'f3', de: 'verif', issue: 'vert', vers: 'tag' },
      { id: 'f4', de: 'tag', issue: 'fait', vers: 'notifier' },
    ],
  };
}

/* « Branches à jour » : pour chaque dépôt, sa branche a-t-elle tout ce que porte sa base ? En retard et fusionnable :
   on demande, puis on merge. En conflit : un todo, un seul par dépôt et par paire de branches, quel que soit le
   nombre de lancements. Refuser l'approbation arrête la branche du pipeline là, sans todo.
   Il part SEUL, chaque matin de semaine : les dépôts et leurs paires se choisissent dans le déclencheur. Un créneau
   est sauté quand aucune des deux branches n'a bougé, et ignoré tant qu'une approbation de la veille attend. Le
   merge est une écriture : « Écritures autorisées » se coche à la main avant d'armer, comme pour tout pipeline. */
function branchesAJour() {
  return {
    format: 1,
    formulaire: [],
    noeuds: [
      n('depart', 'declencheur.horaire', 0, 0, { horaire: 'weekly mon,tue,wed,thu,fri 09:00', depots: [], sauter_si_inchange: true, max_par_jour: 2, simultanes: 1, si_occupe: 'ignorer', ecritures_autorisees: false }),
      n('chaque', 'pour_chaque', 1, 0, { liste: 'depots', ordre: 'parallele' }),
      n('etat', 'a_jour', 2, 0),
      n('accord', 'approbation', 3, 0, { texte: t('pl.modele.texte-accord'), a_relire: '{{etat.etat}}' }),
      n('merge', 'git', 4, 0, { variante: 'merge' }),
      n('todo', 'sortie', 3, 1, { variante: 'todo', unique: true, titre: t('pl.modele.titre-todo'), texte: '{{etat.etat}}' }),
    ],
    fleches: [
      { id: 'f1', de: 'depart', issue: 'fait', vers: 'chaque' },
      { id: 'f2', de: 'chaque', issue: 'chaque', vers: 'etat' },
      { id: 'f3', de: 'etat', issue: 'en_retard', vers: 'accord' },
      { id: 'f4', de: 'accord', issue: 'continuer', vers: 'merge' },
      { id: 'f5', de: 'etat', issue: 'conflit', vers: 'todo' },
    ],
  };
}

/* « CI rouge » : chaque matin de semaine, pour chaque dépôt, la CI de SA branche. Rouge : un todo, un seul par dépôt
   et par branche. Verte, en cours ou sans verdict : la branche du pipeline s'arrête là. Il ne lit que la forge —
   rien à cocher pour l'armer — et ne saute pas un créneau « si rien n'a bougé » : une CI passe au rouge sans
   nouveau commit (pipeline planifié, test instable). */
function ciRouge() {
  return {
    format: 1,
    formulaire: [],
    noeuds: [
      n('depart', 'declencheur.horaire', 0, 0, { horaire: 'weekly mon,tue,wed,thu,fri 09:00', depots: [], sauter_si_inchange: false, max_par_jour: 2, simultanes: 1, si_occupe: 'ignorer', ecritures_autorisees: false }),
      n('chaque', 'pour_chaque', 1, 0, { liste: 'depots', ordre: 'parallele' }),
      n('ci', 'ci', 2, 0),
      n('todo_ci', 'sortie', 3, 0, { variante: 'todo', unique: true, titre: t('pl.modele.titre-todo-ci'), texte: '{{ci.etat}}' }),
    ],
    fleches: [
      { id: 'f1', de: 'depart', issue: 'fait', vers: 'chaque' },
      { id: 'f2', de: 'chaque', issue: 'chaque', vers: 'ci' },
      { id: 'f3', de: 'ci', issue: 'rouge', vers: 'todo_ci' },
    ],
  };
}

const MODELES = { 'ticket-mr': ticketMr, 'mr-review-verif': mrReviewVerif, 'release-nocturne': releaseNocturne, 'branches-a-jour': branchesAJour, 'ci-rouge': ciRouge };

const lister = () => Object.keys(MODELES).map((cle) => ({ cle, nom: t(`pl.modele.${cle}.nom`), description: t(`pl.modele.${cle}.description`), definition: MODELES[cle]() }));
function lire(cle) {
  if (!MODELES[cle]) return null;
  return { cle, nom: t(`pl.modele.${cle}.nom`), description: t(`pl.modele.${cle}.description`), definition: MODELES[cle]() };
}

module.exports = { lister, lire, CLES: Object.keys(MODELES) };
