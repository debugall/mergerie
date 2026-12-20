'use strict';
/* LES PIPELINES SUSPENDUS PAR LA POLITIQUE DE L'ORGANISATION (secu_action_plan.md, P3.1).
 *
 * Sous une politique qui coupe les plugins, un pipeline qui utilise un nœud de plugin ne peut pas tourner. Le
 * laisser au moteur, c'est le voir écrire `type-absent` sur ses passages, perdre son lancement en attente et
 * repasser en brouillon au premier enregistrement : au retrait de la politique, il ne reviendrait pas. Il est
 * donc SUSPENDU — ni le moteur ni les déclencheurs n'y touchent, et l'utilisateur ne peut l'enregistrer qu'en
 * retirant ses nœuds de plugin. Sans politique, rien de tout cela ne joue.
 *
 * Un nœud de plugin s'appelle `<plugin>.<id>` ; les nœuds du cœur aussi sont pointés (`declencheur.horaire`) :
 * on le reconnaît donc à ce qu'il est ABSENT du catalogue du cœur. */
const politique = require('../../core/politique');
const catalogue = require('./catalogue');

const noeudsDePlugin = (definition) => ((definition && definition.noeuds) || []).filter((n) => !catalogue.duCoeur(n.type));
const aNoeudDePlugin = (definition) => noeudsDePlugin(definition).length > 0;
/** Ce pipeline (ou ce lancement, par sa définition figée) est-il suspendu ? */
const suspendu = (definition) => politique.pluginsCoupes() && aNoeudDePlugin(definition);

module.exports = { noeudsDePlugin, aNoeudDePlugin, suspendu };
