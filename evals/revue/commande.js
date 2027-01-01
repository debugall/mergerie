'use strict';
/* `npm run eval -- revue` : la vraie review de Mergerie (passe, contrôle des constats, réécriture), avec le vrai agent,
 * sur des diffs où un défaut est semé, chacun avec un jumeau propre. Elle dit si la review trouve le défaut au bon
 * endroit et à la bonne gravité, et si elle laisse le jumeau propre sans alerte grave.
 *
 * Une répétition par défaut : une review coûte environ trois appels (la passe, le contrôle, la réécriture). La
 * stabilité se lit alors d'un run à l'autre ; `--repetitions 2` la mesure dans le run. `--faux` : `aucun` (ne trouve
 * rien), `bien` (un majeur en ligne 1 de chaque fichier : au hasard), `ideal` (les défauts du cas). */
const path = require('node:path');
const lesCas = require('./cas');
const score = require('./score');
const banc = require('./banc');
const commande = require('../commun/commande');
const { duree, pct } = require('../commun/poste');

const SEUILS = path.join(__dirname, 'seuils.json');
const NOMS = { blocker: 'bloquant', major: 'majeur', minor: 'mineur', info: 'info' };
const signe = (i) => (i.interdit ? '✗!' : i.juste ? '✓' : '✗');

function ligne(m) {
  const j = m.jugement;
  const tete = `${m.cas.padEnd(24)} ${String(m.repetition).padEnd(3)}`;
  if (j.statut === 'panne') return `${tete} non mesuré (${j.cause})`;
  const items = j.items.map((i) => `${i.id} ${NOMS[i.vu] || i.vu} ${signe(i)}`).join('  ·  ');
  const bruit = j.bruit.length ? `   bruit ${j.bruit.length}` : '';
  return `${tete} ${items}${bruit}   note ${j.note ?? '—'}   ~${j.tokens} tokens   ${duree(j.duree_ms)}`;
}

function bilan(a) {
  return [
    `Score : ${score.fraction(a)} (${pct(a.score.valeur)}) · défauts trouvés ${a.rappel.n}/${a.rappel.sur} · jumeaux propres sans alerte ${a.propres.n}/${a.propres.sur}`
      + ` · verdicts interdits ${a.interdits} · bruit grave hors défaut ${a.bruit}`,
    `Stabilité : ${a.instables.length ? `instables — ${a.instables.join(', ')}` : 'aucun cas instable'} · non mesurés ${a.non_mesures.n}/${a.non_mesures.sur}`,
    `Coût : ~${a.cout.tokens_estimes} tokens estimés (longueur des prompts et des réponses / 4), ${duree(a.cout.duree_ms)} de review`,
  ].join('\n');
}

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

const EVALUATION = {
  nom: 'revue',
  axes: { rappel: 'rappel', propres: 'propres', bruit: 'bruit' },
  titre: 'Évaluation de la review',
  question: 'La revue trouve-t-elle le défaut semé, au bon endroit et à la bonne gravité, sans alerter sur son jumeau sain ?',
  seuils: SEUILS, repetitions: 1, maxAppels: 60, appelsParMesure: 3, cleMesures: 'revues',
  aideFaux: 'aucun, bien, ideal',
  cas: lesCas,
  ouvrir: (o, agent) => banc.ouvrir({ agent, faux: o.faux }),
  evaluer, ligne, bilan,
};

const main = (argv, flux) => commande.executer(EVALUATION, argv, flux);

module.exports = { main, evaluer, ligne, bilan, EVALUATION };
