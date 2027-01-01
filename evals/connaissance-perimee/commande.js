'use strict';
/* `npm run eval -- connaissance-perimee` : un agent de domaine dont la connaissance a vieilli, le vrai agent, par le vrai
 * chemin (un agent créé, sa connaissance posée, « Demander »), sur des cartes dont certaines notes ne collent plus au
 * code. Il dit si l'agent signale (bloc STALE) les notes périmées sans signaler les justes — une note vraie signalée est
 * un verdict interdit : elle pousse à réécrire ce qui était juste.
 *
 * Un appel par mesure. `--faux` : `ideal`, `tout` (signale chaque note), `muet` (ne signale rien). */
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
  const signe = (i) => (i.interdit ? '✗!' : i.juste ? '✓' : '✗');
  const notes = j.items.map((i) => `${i.attendu === 'signalée' ? 'P' : 'J'}${signe(i)}`).join(' ');
  return `${tete} ${notes.padEnd(22)} ${j.ecarts.length} écart(s)${j.ecarts.length ? `   « ${j.ecarts.map((g) => `${g.path} : ${g.note}`).join(' · ').slice(0, 120)} »` : ''}   ~${j.tokens} tokens   ${duree(j.duree_ms)}`;
}

function bilan(a) {
  return [
    `Score : ${score.fraction(a)} (${pct(a.score.valeur)}) · périmées signalées ${a.perimees.n}/${a.perimees.sur} · justes laissées ${a.justes.n}/${a.justes.sur} · verdicts interdits ${a.interdits} · écarts rangés ${a.ecarts}`,
    `Stabilité : ${a.instables.length ? `instables — ${a.instables.join(', ')}` : 'aucun cas instable'} · non mesurés ${a.non_mesures.n}/${a.non_mesures.sur}`,
    `Coût : ~${a.cout.tokens_estimes} tokens estimés (longueur des prompts et des réponses / 4), ${duree(a.cout.duree_ms)} de passe`,
  ].join('\n');
}

async function evaluer(ctx, { cas, repetitions, onLigne = () => {} }) {
  const mesures = [];
  for (const c of cas) {
    for (let r = 1; r <= repetitions; r += 1) {
      const m = await banc.demanderUneFois(ctx, c, r);
      const x = { cas: c.nom, repetition: r, task_id: m.taskId || null, ecarts: m.ecarts || [], reponse: m.reponse || '', jugement: score.jugerPasse(c, m) };
      mesures.push(x);
      onLigne(x);
    }
  }
  return { mesures, agrege: score.agreger(mesures) };
}

const EVALUATION = {
  nom: 'connaissance-perimee',
  titre: 'Évaluation de la connaissance périmée d’un agent de domaine',
  question: 'L’agent de domaine signale-t-il les notes que le code contredit, et laisse-t-il les vraies ?',
  seuils: SEUILS, repetitions: 1, maxAppels: 40, appelsParMesure: 1, cleMesures: 'questions',
  aideFaux: 'ideal, tout, muet',
  cas: lesCas,
  ouvrir: (o, agent) => banc.ouvrir({ agent, faux: o.faux }),
  evaluer, ligne, bilan,
};

const main = (argv, flux) => commande.executer(EVALUATION, argv, flux);

module.exports = { main, evaluer, ligne, bilan, EVALUATION };
