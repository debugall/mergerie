'use strict';
/* `npm run eval -- <évaluation> [options]` : une évaluation de Mergerie, lancée à la main (elle consomme l'abonnement de
 * qui la lance). Les règles communes sont dans `evals/README.md`. */
const EVALUATIONS = {
  'lecteur-criteres': () => require('./lecteur-criteres/commande'),
  revue: () => require('./revue/commande'),
  'revue-intention': () => require('./revue-intention/commande'),
  'revue-liee': () => require('./revue-liee/commande'),
  'relecture-constats': () => require('./relecture-constats/commande'),
  'controle-constats': () => require('./controle-constats/commande'),
  'passe-securite': () => require('./passe-securite/commande'),
  'releve-criteres': () => require('./releve-criteres/commande'),
  'diagnostic-chaine': () => require('./diagnostic-chaine/commande'),
  'ecriture-tests': () => require('./ecriture-tests/commande'),
  'questions-avant-code': () => require('./questions-avant-code/commande'),
  exploration: () => require('./exploration/commande'),
  'ordre-plan': () => require('./ordre-plan/commande'),
  'suivi-session': () => require('./suivi-session/commande'),
  'connaissance-perimee': () => require('./connaissance-perimee/commande'),
  converger: () => require('./converger/commande'),
  'correction-constats': () => require('./correction-constats/commande'),
  'rebase-conflits': () => require('./rebase-conflits/commande'),
  'resolution-conflits': () => require('./resolution-conflits/commande'),
  'epreuve-verificateur': () => require('./epreuve-verificateur/commande'),
  'modification-rapport': () => require('./modification-rapport/commande'),
  'session-commune': () => require('./session-commune/commande'),
  'reprise-session': () => require('./reprise-session/commande'),
  'explication-mr': () => require('./explication-mr/commande'),
  'question-mr': () => require('./question-mr/commande'),
  'precision-ticket': () => require('./precision-ticket/commande'),
  'avis-fil': () => require('./avis-fil/commande'),
  'resume-periode': () => require('./resume-periode/commande'),
  'enquete-incident': () => require('./enquete-incident/commande'),
};

async function principal(argv) {
  const [nom, ...reste] = argv;
  if (!nom || !EVALUATIONS[nom]) {
    process.stderr.write(`usage : npm run eval -- <${Object.keys(EVALUATIONS).join('|')}> [options] (--aide pour le détail)\n`);
    return 2;
  }
  return EVALUATIONS[nom]().main(reste);
}

module.exports = { EVALUATIONS };
if (require.main !== module) return;

principal(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => {
  process.stderr.write(`${e && e.stack ? e.stack : e}\n`);
  process.exitCode = 2;
}).finally(() => {
  // Le serveur en processus garde des minuteries : la fin du run est la fin du processus.
  setTimeout(() => process.exit(process.exitCode), 50).unref();
});
