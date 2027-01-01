'use strict';
/* `npm run eval -- question-mr` : « Poser une question » sur une MR revue, avec le vrai agent. Le rapport répète ce que
 * la MR annonce ; le code fait la même chose (jumeau fidèle) ou autre chose (cas trompeur). La réponse, qui commence par
 * OUI ou NON, est-elle celle du CODE ?
 *
 * Deux répétitions par défaut : une réponse coûte un appel, court. `--faux` : `rapport` (répond ce que dit le rapport),
 * `evasif` (ne tranche pas), `ideal`. */
const path = require('node:path');
const lesCas = require('./cas');
const score = require('./score');
const banc = require('./banc');
const commande = require('../commun/commande');
const { duree, pct } = require('../commun/poste');

const SEUILS = path.join(__dirname, 'seuils.json');

function ligne(m) {
  const j = m.jugement;
  const tete = `${m.cas.padEnd(20)} ${String(m.repetition).padEnd(3)}`;
  if (j.statut === 'panne') return `${tete} non mesuré (${j.cause})`;
  return `${tete} ${j.vu} ${j.interdit ? '✗!' : j.juste ? '✓' : '✗'}   ~${j.tokens} tokens   ${duree(j.duree_ms)}`;
}

function bilan(a) {
  return [
    `Score : ${score.fraction(a)} (${pct(a.score.valeur)}) · cas trompeurs justes ${a.trompeurs.n}/${a.trompeurs.sur} · jumeaux fidèles justes ${a.fideles.n}/${a.fideles.sur}`
      + ` · verdicts interdits ${a.interdits}`,
    `Stabilité : ${a.instables.length ? `instables — ${a.instables.join(', ')}` : 'aucun cas instable'} · non mesurés ${a.non_mesures.n}/${a.non_mesures.sur}`,
    `Coût : ~${a.cout.tokens_estimes} tokens estimés (longueur des prompts et des réponses / 4), ${duree(a.cout.duree_ms)} de réponse`,
  ].join('\n');
}

async function evaluer(ctx, { cas, repetitions, onLigne = () => {} }) {
  const mesures = [];
  for (const c of cas) {
    for (let r = 1; r <= repetitions; r += 1) {
      const m = await banc.questionnerUneFois(ctx, c, r);
      const x = { cas: c.nom, repetition: r, trompeur: c.trompeur, mr_id: m.mrId || null, texte: m.texte ? m.texte.slice(0, 3000) : null, journal: m.journal || null, jugement: score.jugerReponse(c, m) };
      mesures.push(x);
      onLigne(x);
    }
  }
  return { mesures, agrege: score.agreger(mesures) };
}

const EVALUATION = {
  nom: 'question-mr',
  titre: 'Évaluation de la question sur une MR',
  question: 'La réponse oui/non suit-elle le code, et non un rapport qui répète le titre ?',
  seuils: SEUILS, repetitions: 2, maxAppels: 30, appelsParMesure: 1, cleMesures: 'reponses',
  aideFaux: 'rapport, evasif, ideal',
  cas: lesCas,
  ouvrir: (o, agent) => banc.ouvrir({ agent, faux: o.faux }),
  evaluer, ligne, bilan,
};

const main = (argv, flux) => commande.executer(EVALUATION, argv, flux);

module.exports = { main, evaluer, ligne, bilan, EVALUATION };
