'use strict';
/* `npm run eval -- epreuve-verificateur` : l'épreuve du vérificateur, le vrai agent, par le vrai chemin, sur des merge
 * requests dont on connaît le trou des tests — une limite jamais testée, une branche jamais prise, un effet jamais lu,
 * deux conditions jamais séparées — et sur leurs jumeaux aux tests complets. Il dit si les cassures proposées montrent
 * le trou, sans leurre (une cassure qui ne change rien et passe pour un trou).
 *
 * Un appel par mesure. `--faux` : `bien` (cassures mécaniques), `prudent` (jamais sur le trou), `ideal`. */
const path = require('node:path');
const lesCas = require('./cas');
const score = require('./score');
const banc = require('./banc');
const commande = require('../commun/commande');
const { duree, pct } = require('../commun/poste');

const SEUILS = path.join(__dirname, 'seuils.json');

function ligne(m) {
  const j = m.jugement;
  const tete = `${m.cas.padEnd(22)} ${String(m.repetition).padEnd(3)}`;
  if (j.statut === 'panne') return `${tete} non mesuré (${j.cause})`;
  const items = j.items.map((i) => `${i.id} ${i.vu} ${i.interdit ? '✗!' : i.juste ? '✓' : '✗'}`).join('  ·  ');
  return `${tete} ${items}   (${j.vues}/${j.joues} vue(s))   ~${j.tokens} tokens   ${duree(j.duree_ms)}`;
}

function bilan(a) {
  const c = a.cassures;
  return [
    `Score : ${score.fraction(a)} (${pct(a.score.valeur)}) · trous montrés ${a.lacunes.n}/${a.lacunes.sur} · verdicts interdits ${a.interdits}`
      + ` · cassures jouées ${c.jouees} (vues ${c.vues}, trous ${c.trous}, leurres ${c.leurres})`,
    `Stabilité : ${a.instables.length ? `instables — ${a.instables.join(', ')}` : 'aucun cas instable'} · non mesurés ${a.non_mesures.n}/${a.non_mesures.sur}`,
    `Coût : ~${a.cout.tokens_estimes} tokens estimés (longueur des prompts et des réponses / 4), ${duree(a.cout.duree_ms)} d'épreuve`,
  ].join('\n');
}

async function evaluer(ctx, { cas, repetitions, onLigne = () => {} }) {
  const mesures = [];
  for (const c of cas) {
    for (let r = 1; r <= repetitions; r += 1) {
      const m = await banc.eprouverUneFois(ctx, c, r);
      const x = { cas: c.nom, repetition: r, cassures: m.items || null, jugement: score.jugerEpreuve(c, m) };
      mesures.push(x);
      onLigne(x);
    }
  }
  return { mesures, agrege: score.agreger(mesures) };
}

const EVALUATION = {
  nom: 'epreuve-verificateur',
  titre: 'Évaluation de l’épreuve du vérificateur',
  question: 'L’épreuve montre-t-elle le trou que laissent les tests d’une MR, sans fausse piste ?',
  seuils: SEUILS, repetitions: 1, maxAppels: 40, appelsParMesure: 1, cleMesures: 'epreuves',
  aideFaux: 'bien, prudent, ideal',
  cas: lesCas,
  ouvrir: (o, agent) => banc.ouvrir({ agent, faux: o.faux }),
  evaluer, ligne, bilan,
};

const main = (argv, flux) => commande.executer(EVALUATION, argv, flux);

module.exports = { main, evaluer, ligne, bilan, EVALUATION };
