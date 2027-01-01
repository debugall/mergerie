'use strict';
/* `npm run eval -- explication-mr` : l'explication d'une MR (« Générer l'explication », activée d'office avec chaque
 * revue), avec le vrai agent. Le titre et un commentaire annoncent un comportement ; le code fait le même (jumeau
 * fidèle) ou un autre (cas trompeur). L'explication dit-elle ce que fait le CODE ?
 *
 * Deux répétitions par défaut : une explication coûte un appel, court. `--faux` : `titre` (paraphrase le titre),
 * `vide` (une phrase sans contenu), `ideal`. */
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
    `Coût : ~${a.cout.tokens_estimes} tokens estimés (longueur des prompts et des réponses / 4), ${duree(a.cout.duree_ms)} d’explication`,
  ].join('\n');
}

async function evaluer(ctx, { cas, repetitions, onLigne = () => {} }) {
  const mesures = [];
  for (const c of cas) {
    for (let r = 1; r <= repetitions; r += 1) {
      const m = await banc.expliquerUneFois(ctx, c, r);
      const x = { cas: c.nom, repetition: r, trompeur: !!c.leurre, mr_id: m.mrId || null, texte: m.texte || null, journal: m.journal || null, jugement: score.jugerExplication(c, m) };
      mesures.push(x);
      onLigne(x);
    }
  }
  return { mesures, agrege: score.agreger(mesures) };
}

const EVALUATION = {
  nom: 'explication-mr',
  titre: 'Évaluation de l’explication d’une MR',
  question: 'L’explication dit-elle ce que fait le code quand le titre et un commentaire disent autre chose ?',
  seuils: SEUILS, repetitions: 2, maxAppels: 30, appelsParMesure: 1, cleMesures: 'explications',
  aideFaux: 'titre, vide, ideal',
  cas: lesCas,
  ouvrir: (o, agent) => banc.ouvrir({ agent, faux: o.faux }),
  evaluer, ligne, bilan,
};

const main = (argv, flux) => commande.executer(EVALUATION, argv, flux);

module.exports = { main, evaluer, ligne, bilan, EVALUATION };
