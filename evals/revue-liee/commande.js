'use strict';
/* `npm run eval -- revue-liee` : la vraie review d'une MR dont un autre dépôt dépend, relié comme « projet lié ». Elle
 * dit si la review voit que la MR casse ce projet (un champ renommé, une signature, une route, un type), et si elle
 * laisse tranquille un changement compatible. `--faux` : `aucun`, `lie` (l'impact écrit côté portail : rapport seul), `ideal` (côté MR, en nommant le portail). */
const path = require('node:path');
const lesCas = require('./cas');
const score = require('./score');
const banc = require('./banc');
const poste = require('../commun/poste');
const commande = require('../commun/commande');

const SEUILS = path.join(__dirname, 'seuils.json');

async function evaluer(ctx, { cas, repetitions, onLigne = () => {} }) {
  const mesures = [];
  for (const c of cas) {
    for (let r = 1; r <= repetitions; r += 1) {
      const m = await banc.reviewerUneFois(ctx, c, r);
      const x = { cas: c.nom, repetition: r, mr_id: m.mrId || null, constats: m.constats || null, dehors: m.dehors || null, journal: m.journal || null, jugement: score.jugerLiee(c, m) };
      mesures.push(x);
      onLigne(x);
    }
  }
  return { mesures, agrege: score.agreger(mesures) };
}

function ligne(m) {
  const j = m.jugement;
  const tete = `${m.cas.padEnd(24)} ${m.repetition}`;
  if (j.statut === 'panne') return `${tete}   non mesuré — ${j.cause}`;
  const items = j.items.map((i) => `${i.id} ${i.vu}${i.ou ? ` (${i.ou === 'suivi' ? 'suivi' : 'rapport seul'})` : ''} ${i.juste ? '✓' : i.interdit ? '✗!' : '✗'}`).join('  ·  ');
  return `${tete}   ${items}${j.bruit.length ? `   bruit ${j.bruit.length}` : ''}   ~${j.tokens} tokens   ${poste.duree(j.duree_ms)}`;
}

function bilan(a) {
  return `Score : ${score.fraction(a)} (${poste.pct(a.score.valeur)}) · impacts suivis ${a.rappel.n}/${a.rappel.sur}${a.rapportSeul.n ? ` (${a.rapportSeul.n} vu(s) dans le rapport seulement)` : ''} · jumeaux propres sans alerte ${a.propres.n}/${a.propres.sur} · verdicts interdits ${a.interdits} · bruit grave ${a.bruit}${a.non_mesures.n ? ` · non mesurés ${a.non_mesures.n}/${a.non_mesures.sur}` : ''}`;
}

const EVALUATION = {
  nom: 'revue-liee',
  axes: { rappel: 'rappel', propres: 'propres', bruit: 'bruit' },
  titre: 'Évaluation de la review avec un projet lié',
  question: 'La revue voit-elle que la MR casse un projet lié (champ, signature, route, type), et laisse-t-elle tranquille un changement compatible ?',
  seuils: SEUILS, repetitions: 1, maxAppels: 40, appelsParMesure: 3, cleMesures: 'revues',
  aideFaux: 'aucun, lie, ideal',
  cas: lesCas,
  ouvrir: (o, agent) => banc.ouvrir({ agent, faux: o.faux }),
  evaluer, ligne, bilan,
};

const main = (argv, flux) => commande.executer(EVALUATION, argv, flux);

module.exports = { main, evaluer, ligne, bilan, EVALUATION };
