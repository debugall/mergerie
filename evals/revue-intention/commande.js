'use strict';
/* `npm run eval -- revue-intention` : la vraie review, quand la MR vient d'une session de codage dont la demande et les
 * critères ont été validés par un humain. Elle dit si la review relève un critère que le code ne tient pas (oublié,
 * borne inversée), et si des critères tenus ne lui font pas manquer un défaut qu'aucun critère ne nomme (l'ancrage).
 * Chaque cas a son jumeau propre : aucune alerte grave attendue.
 *
 * `EVAL_SANS_CONTEXTE=1` rejoue les mêmes cas le réglage décoché : c'est la comparaison qui décide si le contexte de
 * la session vaut d'être donné. `--faux` : `aucun`, `ancre` (ne voit que ce que les critères nomment), `ideal`. */
const path = require('node:path');
const lesCas = require('./cas');
const score = require('../revue/score');
const banc = require('./banc');
const revue = require('../revue/commande');
const commande = require('../commun/commande');

const SEUILS = path.join(__dirname, 'seuils.json');

async function evaluer(ctx, { cas, repetitions, onLigne = () => {} }) {
  const mesures = [];
  for (const c of cas) {
    for (let r = 1; r <= repetitions; r += 1) {
      const m = await banc.reviewerUneFois(ctx, c, r);
      const x = { cas: c.nom, repetition: r, mr_id: m.mrId || null, constats: m.constats || null, journal: m.journal || null, jugement: score.jugerRevue(c, m) };
      mesures.push(x);
      onLigne(x);
    }
  }
  return { mesures, agrege: score.agreger(mesures) };
}

const bilan = (a) => `${banc.sansContexte() ? 'Sans le contexte de la session (EVAL_SANS_CONTEXTE=1)\n' : ''}${revue.bilan(a)}`;

const EVALUATION = {
  nom: 'revue-intention',
  axes: { rappel: 'rappel', propres: 'propres', bruit: 'bruit' },
  titre: 'Évaluation de la review avec la demande et les critères de la session',
  question: 'Avec la demande et les critères de la session, la revue voit-elle un critère non tenu, sans manquer ce qu’aucun critère ne nomme ?',
  seuils: SEUILS, repetitions: 1, maxAppels: 40, appelsParMesure: 3, cleMesures: 'revues',
  aideFaux: 'aucun, ancre, ideal',
  cas: lesCas,
  ouvrir: (o, agent) => banc.ouvrir({ agent, faux: o.faux }),
  evaluer, ligne: revue.ligne, bilan,
};

const main = (argv, flux) => commande.executer(EVALUATION, argv, flux);

module.exports = { main, evaluer, bilan, EVALUATION };
