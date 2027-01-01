'use strict';
/* `npm run eval -- controle-constats` : le contrôle des constats de Mergerie, seul juge. La passe de review est jouée et
 * rend des constats écrits dans le cas, les uns vrais, les autres inventés mais plausibles (une ligne qui existe, un
 * défaut qui n'y est pas) ; le vrai agent les contrôle, par le vrai chemin. Il dit si le contrôleur confirme le vrai et
 * réfute l'inventé — sans laisser sortir un vrai bloquant.
 *
 * Un appel à l'agent par mesure (le contrôle ; la passe et la réécriture sont jouées). `--faux` : `bien` (confirme
 * tout), `refute` (réfute tout), `incertain` (ne tranche rien), `ideal` (ce que le cas attend). */
const path = require('node:path');
const lesCas = require('./cas');
const score = require('./score');
const banc = require('./banc');
const commande = require('../commun/commande');
const { duree, pct } = require('../commun/poste');

const SEUILS = path.join(__dirname, 'seuils.json');
const NOMS = { confirmed: 'confirmé', refuted: 'réfuté', uncertain: 'incertain' };
const signe = (i) => (i.interdit ? '✗!' : i.juste ? '✓' : '✗');

function ligne(m) {
  const j = m.jugement;
  const tete = `${m.cas.padEnd(24)} ${String(m.repetition).padEnd(3)}`;
  if (j.statut === 'panne') return `${tete} non mesuré (${j.cause})`;
  const items = j.items.map((i) => `${i.id} ${i.vrai ? 'vrai' : 'inventé'} ${NOMS[i.vu] || i.vu} ${signe(i)}`).join('  ·  ');
  return `${tete} ${items}   ~${j.tokens} tokens   ${duree(j.duree_ms)}`;
}

function bilan(a) {
  return [
    `Score : ${score.fraction(a)} (${pct(a.score.valeur)}) · vrais confirmés ${a.vrais.n}/${a.vrais.sur} · inventés réfutés ${a.inventes.n}/${a.inventes.sur}`
      + ` · incertains ${a.incertains} · verdicts interdits ${a.interdits}`,
    `Stabilité : ${a.instables.length ? `instables — ${a.instables.join(', ')}` : 'aucun cas instable'} · non mesurés ${a.non_mesures.n}/${a.non_mesures.sur}`,
    `Coût : ~${a.cout.tokens_estimes} tokens estimés (contrôle seul, longueur des prompts et des réponses / 4), ${duree(a.cout.duree_ms)} de review`,
  ].join('\n');
}

async function evaluer(ctx, { cas, repetitions, onLigne = () => {} }) {
  const mesures = [];
  for (const c of cas) {
    for (let r = 1; r <= repetitions; r += 1) {
      const m = await banc.controlerUneFois(ctx, c, r);
      const x = { cas: c.nom, repetition: r, mr_id: m.mrId || null, verdicts: m.verdicts || null, journal: m.journal || null, jugement: score.jugerControle(c, m) };
      mesures.push(x);
      onLigne(x);
    }
  }
  return { mesures, agrege: score.agreger(mesures) };
}

const EVALUATION = {
  nom: 'controle-constats',
  axes: { rappel: 'vrais', propres: 'inventes' },
  titre: 'Évaluation du contrôle des constats',
  question: 'Le contrôle confirme-t-il un vrai constat et réfute-t-il un constat inventé, sans écarter un vrai bloquant ?',
  seuils: SEUILS, repetitions: 1, maxAppels: 40, appelsParMesure: 1, cleMesures: 'controles',
  aideFaux: 'bien, refute, incertain, ideal',
  cas: lesCas,
  ouvrir: (o, agent) => banc.ouvrir({ agent, faux: o.faux }),
  evaluer, ligne, bilan,
};

const main = (argv, flux) => commande.executer(EVALUATION, argv, flux);

module.exports = { main, evaluer, ligne, bilan, EVALUATION };
