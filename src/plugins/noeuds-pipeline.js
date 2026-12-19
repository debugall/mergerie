'use strict';
/* LA FIN D'UN NŒUD DE PIPELINE DE PLUGIN (`ctx.pipelines.finish`) : le plugin rend son issue plus tard — un build
   Jenkins fini. Le moteur de pipelines vit AU-DESSUS de ce dossier (`jobs/`) : il se branche ici au démarrage, et un
   plugin ne l'importe jamais. Sans moteur branché (un test sans pipelines), `finish` rend `false`. */
let recevoir = null;
function brancher(fn) { recevoir = typeof fn === 'function' ? fn : null; }
function finir(plugin, token, result) { return recevoir ? recevoir(plugin, token, result) : false; }

module.exports = { brancher, finir };
