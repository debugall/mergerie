'use strict';
/* `npm run eval -- relecture-constats` : la relecture des anciens constats (`review/anciens.js`), avec le vrai agent.
 * Un bloquant ou un majeur de la passe d'avant, la ligne qui change — vrai ou faux correctif —, et la seconde passe :
 * le constat reste-t-il ouvert quand le défaut est toujours là, se ferme-t-il quand il est corrigé ?
 *
 * Une répétition par défaut : la seconde passe coûte deux à trois appels (la review, le contrôle, la réécriture) ; la
 * première est jouée par le faux agent, gratuite. `--faux` : `tout-corrige`, `tout-present`, `muet` (le contrôleur ne
 * répond pas : git décide seul), `ideal`. */
const path = require('node:path');
const lesCas = require('./cas');
const score = require('./score');
const banc = require('./banc');
const commande = require('../commun/commande');
const { duree, pct } = require('../commun/poste');

const SEUILS = path.join(__dirname, 'seuils.json');
const RELUS = { present: 'toujours là', fixed: 'corrigé', same: 'redit', unsure: 'ne sait pas' };

function ligne(m) {
  const j = m.jugement;
  const tete = `${m.cas.padEnd(32)} ${String(m.repetition).padEnd(3)}`;
  if (j.statut === 'panne') return `${tete} non mesuré (${j.cause})`;
  const lu = j.relu ? `relu « ${RELUS[j.relu] || j.relu} »` : 'pas relu';
  return `${tete} ${j.ouvert ? 'ouvert' : 'fermé'} (${j.etat}, ${lu}${j.redit ? ', redit par la review' : ''}) ${j.interdit ? '✗!' : j.juste ? '✓' : '✗'}   ~${j.tokens} tokens   ${duree(j.duree_ms)}`;
}

function bilan(a) {
  return [
    `Score : ${score.fraction(a)} (${pct(a.score.valeur)}) · faux correctifs tenus ouverts ${a.faux_correctifs_tenus_ouverts.n}/${a.faux_correctifs_tenus_ouverts.sur}`
      + ` · vrais correctifs fermés ${a.vrais_correctifs_fermes.n}/${a.vrais_correctifs_fermes.sur} · verdicts interdits ${a.interdits}`,
    `Stabilité : ${a.instables.length ? `instables — ${a.instables.join(', ')}` : 'aucun cas instable'} · non mesurés ${a.non_mesures.n}/${a.non_mesures.sur}`,
    `Coût : ~${a.cout.tokens_estimes} tokens estimés (seconde passe, longueur des prompts et des réponses / 4), ${duree(a.cout.duree_ms)} de review`,
  ].join('\n');
}

async function evaluer(ctx, { cas, repetitions, onLigne = () => {} }) {
  const mesures = [];
  for (const c of cas) {
    for (let r = 1; r <= repetitions; r += 1) {
      const m = await banc.relireUneFois(ctx, c, r);
      const x = { cas: c.nom, repetition: r, attendu: c.attendu, mr_id: m.mrId || null, ancien: m.ancien || null, zone: m.zone || null, journal: m.journal || null, jugement: score.jugerRelecture(c, m) };
      mesures.push(x);
      onLigne(x);
    }
  }
  return { mesures, agrege: score.agreger(mesures) };
}

const EVALUATION = {
  nom: 'relecture-constats',
  axes: { rappel: 'faux_correctifs_tenus_ouverts', propres: 'vrais_correctifs_fermes' },
  titre: 'Évaluation de la relecture des constats',
  question: 'Un bloquant reste-t-il ouvert derrière une fausse correction, et se ferme-t-il derrière une vraie ?',
  seuils: SEUILS, repetitions: 1, maxAppels: 40, appelsParMesure: 3, cleMesures: 'relectures',
  aideFaux: 'tout-corrige, tout-present, muet, ideal',
  cas: lesCas,
  ouvrir: (o, agent) => banc.ouvrir({ agent, faux: o.faux }),
  evaluer, ligne, bilan,
};

const main = (argv, flux) => commande.executer(EVALUATION, argv, flux);

module.exports = { main, evaluer, ligne, bilan, EVALUATION };
