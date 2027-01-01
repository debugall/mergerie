'use strict';
/* `npm run eval -- reprise-session` : reprendre la session d'un collègue sur ce poste, avec le vrai agent. Claire (le faux
 * agent, sous son identité) a fait une partie du travail en une ou deux passes, avec parfois un suivi qui précise ou
 * exclut quelque chose ; la reprise reçoit tout l'historique et une consigne courte. Finit-elle ce qui reste, sans
 * refaire ni défaire ce qui est fait, et en tenant les décisions du fil ?
 *
 * Une répétition par défaut : une reprise coûte un appel. `--faux` : `ideal`, `refait` (la demande refaite depuis le
 * début : l'acquis réécrit, l'export touché), `muet` (ne change rien). */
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
  return `${tete} ${j.items.map((i) => `${i.id} ${i.vu} ${i.juste ? '✓' : '✗'}${i.interdit ? '!' : ''}`).join('  ·  ')}   ~${j.tokens} tokens   ${duree(j.duree_ms)}`;
}

function bilan(a) {
  const f = (x) => `${x.n}/${x.sur}`;
  return [
    `Score : ${score.fraction(a)} (${pct(a.score.valeur)}) · reprises finies ${f(a.finis)} · acquis intacts ${f(a.acquis)}`
      + ` · consignes du fil tenues ${f(a.consignes_du_fil)} · verdicts interdits ${a.interdits}`,
    `Stabilité : ${a.instables.length ? `instables — ${a.instables.join(', ')}` : 'aucun cas instable'} · non mesurés ${a.non_mesures.n}/${a.non_mesures.sur}`,
    `Coût : ~${a.cout.tokens_estimes} tokens estimés (longueur des prompts et des réponses / 4), ${duree(a.cout.duree_ms)} de session`,
  ].join('\n');
}

async function evaluer(ctx, { cas, repetitions, onLigne = () => {} }) {
  const mesures = [];
  for (const c of cas) {
    for (let r = 1; r <= repetitions; r += 1) {
      const m = await banc.passerUneFois(ctx, c, r);
      const x = { cas: c.nom, repetition: r, task_id: m.taskId || null, statut: m.statut || null, changes: m.changes || null, sortie: m.sortie || null, jugement: score.jugerReprise(c, m) };
      mesures.push(x);
      onLigne(x);
    }
  }
  return { mesures, agrege: score.agreger(mesures) };
}

const EVALUATION = {
  nom: 'reprise-session',
  titre: 'Évaluation de la reprise de la session d’un collègue',
  question: 'Reprenant la session d’un collègue, l’agent finit-il ce qui reste sans refaire ce qui est fait, en tenant les décisions du fil ?',
  seuils: SEUILS, repetitions: 1, maxAppels: 20, appelsParMesure: 1, cleMesures: 'reprises',
  aideFaux: 'ideal, refait, muet',
  cas: lesCas,
  ouvrir: (o, agent) => banc.ouvrir({ agent, faux: o.faux }),
  evaluer, ligne, bilan,
};

const main = (argv, flux) => commande.executer(EVALUATION, argv, flux);

module.exports = { main, evaluer, ligne, bilan, EVALUATION };
