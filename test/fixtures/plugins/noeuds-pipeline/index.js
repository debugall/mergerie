'use strict';
/* Deux nœuds : `annoncer` (instantané — `failed` si le texte demande l'échec) et `attendre` (rend { wait: true }, garde
   son jeton ; la route POST /finir le termine, comme un build Jenkins fini). Les appels reçus sont relus par GET /appels. */
const appels = [];
let jeton = null;

async function activate(ctx) {
  ctx.i18n.register('fr', {
    'noeuds-pipeline.node.annoncer.name': 'Annoncer (test)', 'noeuds-pipeline.node.annoncer.field.texte': 'Texte',
    'noeuds-pipeline.node.annoncer.output.message': 'Message annoncé', 'noeuds-pipeline.node.attendre.name': 'Attendre (test)',
  });
  ctx.i18n.register('en', {
    'noeuds-pipeline.node.annoncer.name': 'Announce (test)', 'noeuds-pipeline.node.annoncer.field.texte': 'Text',
    'noeuds-pipeline.node.annoncer.output.message': 'Announced message', 'noeuds-pipeline.node.attendre.name': 'Wait (test)',
  });
  ctx.pipelines.registerNode({
    id: 'annoncer',
    fields: [{ key: 'texte', type: 'long_text', required: true }, { key: 'ton', type: 'choice', choices: ['calme', 'vif'], default: 'calme' }],
    outputs: [{ key: 'message' }],
  }, (call) => {
    appels.push(call);
    if (/ÉCHEC/.test(String(call.params.texte))) return { issue: 'failed', reason: 'échec demandé' };
    return { issue: 'done', outputs: { message: `${call.params.ton} : ${call.params.texte}` } };
  });
  ctx.pipelines.registerNode({ id: 'attendre', outputs: [{ key: 'numero', type: 'number' }], writesOutside: false }, (call) => {
    appels.push(call);
    jeton = call.token;
    return { wait: true };
  });
  ctx.http.router.get('/appels', () => ({ appels }));
  ctx.http.router.post('/finir', (req) => ({ ok: ctx.pipelines.finish(req.body.token || jeton, req.body.result) }));
}
module.exports = { activate, deactivate() {} };
