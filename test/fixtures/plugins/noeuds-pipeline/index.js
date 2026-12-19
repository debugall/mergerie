'use strict';
/* Trois nœuds : `annoncer` (instantané — `failed` si le texte demande l'échec), `attendre` (rend { wait: true }, garde
   son jeton ; la route POST /finir le termine, comme un build Jenkins fini) et `deployer`, à champs DYNAMIQUES : ses
   paramètres et la liste « paramètre de branche » dépendent du job saisi, comme ceux d'un vrai job Jenkins (`describe`).
   Les appels reçus sont relus par GET /appels. */
const JOBS = {
  app: [
    { name: 'ENV', type: 'choice', choices: ['dev', 'prod'], default: 'dev', description: 'Environnement cible' },
    { name: 'NOTE', type: 'text' },
    { name: 'DRY', type: 'checkbox', default: false },
    { name: 'BRANCH', type: 'text', default: 'main' },
  ],
};
const appels = [];
let jeton = null;

async function activate(ctx) {
  ctx.i18n.register('fr', {
    'noeuds-pipeline.node.annoncer.name': 'Annoncer (test)', 'noeuds-pipeline.node.annoncer.field.texte': 'Texte',
    'noeuds-pipeline.node.annoncer.output.message': 'Message annoncé', 'noeuds-pipeline.node.attendre.name': 'Attendre (test)',
    'noeuds-pipeline.node.deployer.name': 'Déployer (test)', 'noeuds-pipeline.node.deployer.field.job': 'Job',
    'noeuds-pipeline.node.deployer.field.parametres': 'Paramètres du job', 'noeuds-pipeline.node.deployer.field.branche_param': 'Paramètre de branche',
  });
  ctx.i18n.register('en', {
    'noeuds-pipeline.node.annoncer.name': 'Announce (test)', 'noeuds-pipeline.node.annoncer.field.texte': 'Text',
    'noeuds-pipeline.node.annoncer.output.message': 'Announced message', 'noeuds-pipeline.node.attendre.name': 'Wait (test)',
    'noeuds-pipeline.node.deployer.name': 'Deploy (test)', 'noeuds-pipeline.node.deployer.field.job': 'Job',
    'noeuds-pipeline.node.deployer.field.parametres': 'Job parameters', 'noeuds-pipeline.node.deployer.field.branche_param': 'Branch parameter',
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
  ctx.pipelines.registerNode({
    id: 'deployer',
    fields: [
      { key: 'job', type: 'text', required: true },
      { key: 'parametres', type: 'form', dependsOn: ['job'] },
      { key: 'branche_param', type: 'choice', dynamicChoices: true, dependsOn: ['job'] },
    ],
    outputs: [{ key: 'recu' }],
  }, (call) => {
    appels.push(call);
    const p = { ...(call.params.parametres || {}) };
    if (call.params.branche_param && call.scope[0]) p[call.params.branche_param] = call.scope[0].head;
    return { issue: 'done', outputs: { recu: JSON.stringify(p) } };
  }, (params) => {
    if (params.job === 'casse') throw new Error('Jenkins injoignable');
    const champs = JOBS[params.job];
    if (!champs) return { forms: {}, choices: {}, ...(params.job ? { error: `job inconnu : ${params.job}` } : {}) };
    return { forms: { parametres: champs }, choices: { branche_param: champs.map((c) => c.name) } };
  });
  ctx.http.router.get('/appels', () => ({ appels }));
  ctx.http.router.post('/finir', (req) => ({ ok: ctx.pipelines.finish(req.body.token || jeton, req.body.result) }));
}
module.exports = { activate, deactivate() {} };
