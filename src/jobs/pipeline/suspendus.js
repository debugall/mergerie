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

/* DEUXIÈME RAISON (P4) : un pipeline à déclencheur AUTOMATIQUE qui contient une vérification, sous une politique
   qui coupe les vérifications parties seules. Refusé dès le déclenchement — jamais au milieu, ce qui laisserait
   des nœuds passés et une branche poussée. Il reste lançable et modifiable à la main : seuls les déclencheurs
   l'ignorent (`declencheurs.armes`). */
const noeuds = (definition) => (definition && definition.noeuds) || [];
const declencheAuto = (definition) => noeuds(definition).some((n) => {
  const d = catalogue.declaration(n.type);
  return d && d.famille === 'declencheur' && n.type !== 'declencheur.manuel';
});
const aVerification = (definition) => noeuds(definition).some((n) => n.type === 'verification');
const verifAutoInterdite = (definition) => politique.verifsAutoInterdites() && declencheAuto(definition) && aVerification(definition);
/** La raison de suspension, `plugin` (rien ne tourne) ou `verif-auto` (pas de déclenchement automatique), ou `null`. */
const raison = (definition) => (suspendu(definition) ? 'plugin' : verifAutoInterdite(definition) ? 'verif-auto' : null);

module.exports = { noeudsDePlugin, aNoeudDePlugin, suspendu, verifAutoInterdite, raison };
