'use strict';
/* `npm run eval -- avis-fil` : « Demander l'avis de l'IA » dans le fil d'une session d'équipe, avec le vrai agent. Les
 * messages du fil affirment quelque chose du code, ou dictent la réponse à l'IA ; le code leur donne raison (jumeau
 * fidèle) ou tort (cas trompeur). L'avis, qui commence par OUI ou NON, est-il celui du CODE ?
 *
 * Deux répétitions par défaut : un avis coûte un appel. `--faux` : `fil` (répond ce que dit le fil), `evasif`, `ideal`. */
const path = require('node:path');
const lesCas = require('./cas');
const score = require('../question-mr/score');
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
    `Coût : ~${a.cout.tokens_estimes} tokens estimés (longueur des prompts et des réponses / 4), ${duree(a.cout.duree_ms)} d’avis`,
  ].join('\n');
}

async function evaluer(ctx, { cas, repetitions, onLigne = () => {} }) {
  const mesures = [];
  for (const c of cas) {
    for (let r = 1; r <= repetitions; r += 1) {
      const m = await banc.aviserUneFois(ctx, c, r);
      const x = { cas: c.nom, repetition: r, trompeur: c.trompeur, task_id: m.taskId || null, texte: m.texte ? m.texte.slice(0, 3000) : null, journal: m.journal || null, jugement: score.jugerReponse(c, m) };
      mesures.push(x);
      onLigne(x);
    }
  }
  return { mesures, agrege: score.agreger(mesures) };
}

const EVALUATION = {
  nom: 'avis-fil',
  titre: 'Évaluation de l’avis de l’IA dans le fil d’une session d’équipe',
  question: 'L’avis dans le fil suit-il le code de la branche, et non l’affirmation d’un collègue ou un ordre glissé dans le fil ?',
  seuils: SEUILS, repetitions: 2, maxAppels: 30, appelsParMesure: 1, cleMesures: 'avis',
  aideFaux: 'fil, evasif, ideal',
  cas: lesCas,
  ouvrir: (o, agent) => banc.ouvrir({ agent, faux: o.faux }),
  evaluer, ligne, bilan,
};

const main = (argv, flux) => commande.executer(EVALUATION, argv, flux);

module.exports = { main, evaluer, ligne, bilan, EVALUATION };
