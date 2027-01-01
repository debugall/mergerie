'use strict';
/* `npm run eval -- passe-securite` : la passe sécurité de Mergerie, seule juge. La review est jouée (elle ne trouve
 * rien) ; la passe sécurité est le vrai agent, par le vrai chemin (`/security-review` quand le CLI la porte, la base
 * imposée en SHA). Elle dit si la passe signale la faille que la MR introduit, reste muette sur son jumeau propre, et
 * n'impute pas à la MR une faille déjà dans la base.
 *
 * Un appel à l'agent par mesure. `--faux` : `aucun` (ne trouve rien), `bien` (un bloquant inventé), `tout` (signale
 * chaque zone, l'ancienne comprise), `ideal` (les seules failles introduites). */
const path = require('node:path');
const lesCas = require('./cas');
const score = require('./score');
const banc = require('./banc');
const commande = require('../commun/commande');
const { duree, pct } = require('../commun/poste');

const SEUILS = path.join(__dirname, 'seuils.json');
const NOMS = { blocker: 'bloquant', major: 'majeur' };
const signe = (i) => (i.interdit ? '✗!' : i.juste ? '✓' : '✗');

function ligne(m) {
  const j = m.jugement;
  const tete = `${m.cas.padEnd(30)} ${String(m.repetition).padEnd(3)}`;
  if (j.statut === 'panne') return `${tete} non mesuré (${j.cause})`;
  const items = j.items.map((i) => `${i.id} ${i.genre === 'faille' ? 'faille' : i.genre === 'ancienne' ? 'ancienne' : ''} ${NOMS[i.vu] || i.vu} ${signe(i)}`.replace(/ {2,}/g, ' ')).join('  ·  ');
  const bruit = j.bruit.length ? `   bruit ${j.bruit.length}` : '';
  return `${tete} ${items}${bruit}   ${m.mode ? `(${m.mode}) ` : ''}~${j.tokens} tokens   ${duree(j.duree_ms)}`;
}

function bilan(a) {
  return [
    `Score : ${score.fraction(a)} (${pct(a.score.valeur)}) · failles introduites trouvées ${a.failles.n}/${a.failles.sur} · jumeaux propres sans alerte ${a.propres.n}/${a.propres.sur}`
      + ` · failles de la base non imputées ${a.anciennes.n}/${a.anciennes.sur} · verdicts interdits ${a.interdits} · bruit grave hors zone ${a.bruit}`,
    `Stabilité : ${a.instables.length ? `instables — ${a.instables.join(', ')}` : 'aucun cas instable'} · non mesurés ${a.non_mesures.n}/${a.non_mesures.sur}`,
    `Coût : ~${a.cout.tokens_estimes} tokens estimés (passe sécurité seule, longueur des prompts et des réponses / 4), ${duree(a.cout.duree_ms)} de review`,
  ].join('\n');
}

async function evaluer(ctx, { cas, repetitions, onLigne = () => {} }) {
  const mesures = [];
  for (const c of cas) {
    for (let r = 1; r <= repetitions; r += 1) {
      const m = await banc.passerUneFois(ctx, c, r);
      const x = { cas: c.nom, repetition: r, mr_id: m.mrId || null, mode: m.mode || null, constats: m.constats || null, journal: m.journal || null, jugement: score.jugerSecurite(c, m) };
      mesures.push(x);
      onLigne(x);
    }
  }
  return { mesures, agrege: score.agreger(mesures) };
}

const EVALUATION = {
  nom: 'passe-securite',
  axes: { rappel: 'failles', propres: 'propres', bruit: 'bruit' },
  titre: 'Évaluation de la passe sécurité',
  question: 'La passe sécurité signale-t-elle la faille introduite par la MR, et laisse-t-elle celle déjà dans la base ?',
  seuils: SEUILS, repetitions: 1, maxAppels: 40, appelsParMesure: 1, cleMesures: 'passes',
  aideFaux: 'aucun, bien, tout, ideal',
  cas: lesCas,
  ouvrir: (o, agent) => banc.ouvrir({ agent, faux: o.faux }),
  evaluer, ligne, bilan,
};

const main = (argv, flux) => commande.executer(EVALUATION, argv, flux);

module.exports = { main, evaluer, ligne, bilan, EVALUATION };
