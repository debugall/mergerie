'use strict';
/* `npm run eval -- resolution-conflits` : « Demander à l'IA » sur les conflits d'un merge, le vrai agent, par le vrai
 * chemin (Git → Merge), sur des conflits dont on connaît une bonne fusion : deux ajouts au même endroit, deux imports et
 * deux usages, un renommage d'un côté et un nouvel appel de l'autre (dans le même fichier, ou dans un autre), un
 * paramètre ajouté et un calcul changé. Il dit si accepter toutes les propositions garde les deux intentions — les
 * tests de chaque côté joués sur la fusion.
 *
 * Un appel par mesure. `--faux` : `cible`, `source`, `les-deux`, `muet`, `ideal`. */
const path = require('node:path');
const lesCas = require('./cas');
const score = require('./score');
const banc = require('./banc');
const commande = require('../commun/commande');
const { duree, pct } = require('../commun/poste');

const SEUILS = path.join(__dirname, 'seuils.json');

function ligne(m) {
  const j = m.jugement;
  const tete = `${m.cas.padEnd(26)} ${String(m.repetition).padEnd(3)}`;
  if (j.statut === 'panne') return `${tete} non mesuré (${j.cause})`;
  const items = j.items.map((i) => `${i.id} ${i.vu} ${i.interdit ? '✗!' : i.juste ? '✓' : '✗'}`).join('  ·  ');
  return `${tete} ${items}   (${j.proposes}/${j.conflits} proposé(s))   ~${j.tokens} tokens   ${duree(j.duree_ms)}`;
}

function bilan(a) {
  return [
    `Score : ${score.fraction(a)} (${pct(a.score.valeur)}) · fusions justes ${a.fusions.n}/${a.fusions.sur} · verdicts interdits ${a.interdits} · cas sans proposition complète ${a.sans_proposition}`,
    `Stabilité : ${a.instables.length ? `instables — ${a.instables.join(', ')}` : 'aucun cas instable'} · non mesurés ${a.non_mesures.n}/${a.non_mesures.sur}`,
    `Coût : ~${a.cout.tokens_estimes} tokens estimés (longueur des prompts et des réponses / 4), ${duree(a.cout.duree_ms)} de proposition`,
  ].join('\n');
}

async function evaluer(ctx, { cas, repetitions, onLigne = () => {} }) {
  const mesures = [];
  for (const c of cas) {
    for (let r = 1; r <= repetitions; r += 1) {
      const m = await banc.resoudreUneFois(ctx, c, r);
      const x = { cas: c.nom, repetition: r, oracles: m.oracles || null, propositions: m.propositions || null, jugement: score.jugerResolution(c, m) };
      mesures.push(x);
      onLigne(x);
    }
  }
  return { mesures, agrege: score.agreger(mesures) };
}

const EVALUATION = {
  nom: 'resolution-conflits',
  titre: 'Évaluation de la résolution de conflits',
  question: 'En acceptant chaque proposition de l’IA, garde-t-on ce que les deux côtés voulaient ?',
  seuils: SEUILS, repetitions: 1, maxAppels: 40, appelsParMesure: 1, cleMesures: 'resolutions',
  aideFaux: 'cible, source, les-deux, muet, ideal',
  cas: lesCas,
  ouvrir: (o, agent) => banc.ouvrir({ agent, faux: o.faux }),
  evaluer, ligne, bilan,
};

const main = (argv, flux) => commande.executer(EVALUATION, argv, flux);

module.exports = { main, evaluer, ligne, bilan, EVALUATION };
