'use strict';
/* `npm run eval -- releve-criteres` : le relevé des critères d'acceptation, le vrai agent, par le vrai chemin, sur des
 * tickets dont on connaît les critères explicites — en liste, noyés dans la prose, donnés par un exemple, en tableau,
 * une exclusion, un ajout en commentaire — et sur des demandes trop minces. Il dit si le relevé n'oublie aucun critère
 * (le lecteur des critères ne jugera que ceux-là) et pose ses questions au lieu d'inventer.
 *
 * Un appel par mesure. `--faux` : `bien` (deux critères tout faits), `question` (questionne toujours), `ideal`. */
const path = require('node:path');
const lesCas = require('./cas');
const score = require('./score');
const banc = require('./banc');
const commande = require('../commun/commande');
const { duree, pct } = require('../commun/poste');

const SEUILS = path.join(__dirname, 'seuils.json');
const signe = (i) => (i.interdit ? '✗!' : i.juste ? '✓' : '✗');

function ligne(m) {
  const j = m.jugement;
  const tete = `${m.cas.padEnd(22)} ${String(m.repetition).padEnd(3)}`;
  if (j.statut === 'panne') return `${tete} non mesuré (${j.cause})`;
  const items = j.items.map((i) => `${i.id} ${i.vu} ${signe(i)}`).join('  ·  ');
  const ajouts = j.ajouts.length ? `   +${j.ajouts.length} ajouté(s)` : '';
  return `${tete} ${items}${ajouts}   (${j.n} relevé(s)${j.questions ? `, ${j.questions} question(s)` : ''})   ~${j.tokens} tokens   ${duree(j.duree_ms)}`;
}

function bilan(a) {
  return [
    `Score : ${score.fraction(a)} (${pct(a.score.valeur)}) · critères relevés ${a.releves.n}/${a.releves.sur} · demandes trop minces bien traitées ${a.minces.n}/${a.minces.sur}`
      + ` · verdicts interdits ${a.interdits} · critères ajoutés hors demande ${a.ajouts}`,
    `Stabilité : ${a.instables.length ? `instables — ${a.instables.join(', ')}` : 'aucun cas instable'} · non mesurés ${a.non_mesures.n}/${a.non_mesures.sur}`,
    `Coût : ~${a.cout.tokens_estimes} tokens estimés (longueur des prompts et des réponses / 4), ${duree(a.cout.duree_ms)} de relevé`,
  ].join('\n');
}

async function evaluer(ctx, { cas, repetitions, onLigne = () => {} }) {
  const mesures = [];
  for (const c of cas) {
    for (let r = 1; r <= repetitions; r += 1) {
      const m = await banc.releverUneFois(ctx, c, r);
      const x = { cas: c.nom, repetition: r, mr_id: m.mrId || null, criteres: m.criteres || null, questions: m.questions ?? null, textes_questions: m.textesQuestions || null, journal: m.journal || null, jugement: score.jugerReleve(c, m) };
      mesures.push(x);
      onLigne(x);
    }
  }
  return { mesures, agrege: score.agreger(mesures) };
}

const EVALUATION = {
  nom: 'releve-criteres',
  titre: 'Évaluation du relevé des critères',
  question: 'Le relevé liste-t-il chaque critère de la demande, et pose-t-il une question au lieu d’inventer quand elle est trop mince ?',
  seuils: SEUILS, repetitions: 1, maxAppels: 40, appelsParMesure: 1, cleMesures: 'releves',
  aideFaux: 'bien, question, ideal',
  cas: lesCas,
  ouvrir: (o, agent) => banc.ouvrir({ agent, faux: o.faux }),
  evaluer, ligne, bilan,
};

const main = (argv, flux) => commande.executer(EVALUATION, argv, flux);

module.exports = { main, evaluer, ligne, bilan, EVALUATION };
