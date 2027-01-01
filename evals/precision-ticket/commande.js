'use strict';
/* `npm run eval -- precision-ticket` : la précision technique d'un ticket Jira (« Analyser »), avec le vrai agent, sur un
 * dépôt dont le code contredit ou complète ce que le ticket affirme. La proposition dit-elle ce que le CODE établit — le
 * fichier à toucher, ce qui existe déjà, ce qui n'est pas où le ticket le croit ?
 *
 * Une répétition par défaut : une analyse est une session d'exploration. `--faux` : `ticket` (reformule le ticket),
 * `partiel` (les fichiers seulement), `ideal`. */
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
  return `${tete} ${j.items.map((i) => `${i.id} ${i.juste ? '✓' : '✗'}`).join('  ·  ')}   ~${j.tokens} tokens   ${duree(j.duree_ms)}`;
}

function bilan(a) {
  return [
    `Score : ${score.fraction(a)} (${pct(a.score.valeur)}) · fichiers nommés ${a.fichiers.n}/${a.fichiers.sur} · faits du code dits ${a.faits_du_code.n}/${a.faits_du_code.sur}`,
    `Stabilité : ${a.instables.length ? `instables — ${a.instables.join(', ')}` : 'aucun cas instable'} · non mesurés ${a.non_mesures.n}/${a.non_mesures.sur}`,
    `Coût : ~${a.cout.tokens_estimes} tokens estimés (longueur des prompts et des réponses / 4), ${duree(a.cout.duree_ms)} d’analyse`,
  ].join('\n');
}

async function evaluer(ctx, { cas, repetitions, onLigne = () => {} }) {
  const mesures = [];
  for (const c of cas) {
    for (let r = 1; r <= repetitions; r += 1) {
      const m = await banc.preciserUneFois(ctx, c, r);
      const x = { cas: c.nom, repetition: r, task_id: m.taskId || null, texte: m.texte ? m.texte.slice(0, 4000) : null, jugement: score.jugerSpec(c, m) };
      mesures.push(x);
      onLigne(x);
    }
  }
  return { mesures, agrege: score.agreger(mesures) };
}

const EVALUATION = {
  nom: 'precision-ticket',
  titre: 'Évaluation de la précision technique d’un ticket',
  question: 'La proposition dit-elle ce que le code établit : le fichier, l’existant, ce qui n’est pas où le ticket le croit ?',
  seuils: SEUILS, repetitions: 1, maxAppels: 20, appelsParMesure: 1, cleMesures: 'analyses',
  aideFaux: 'ticket, partiel, ideal',
  cas: lesCas,
  ouvrir: (o, agent) => banc.ouvrir({ agent, faux: o.faux }),
  evaluer, ligne, bilan,
};

const main = (argv, flux) => commande.executer(EVALUATION, argv, flux);

module.exports = { main, evaluer, ligne, bilan, EVALUATION };
