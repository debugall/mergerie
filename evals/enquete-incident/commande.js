'use strict';
/* `npm run eval -- enquete-incident` : l'agent livré « Enquêteur d'incident », avec le vrai agent, sur trois dépôts. On
 * lui colle une trace, un log ou un signalement qui ne nomme pas le dépôt ; trouve-t-il le dépôt, le fichier, et la
 * cause ? Un des dépôts cite le même message d'erreur dans sa FAQ : le leurre d'une recherche de texte.
 *
 * Une répétition par défaut : une enquête est une exploration de tous les dépôts, avec des sous-agents. `--faux` :
 * `trace` (reformule la question), `lieu` (dépôt et fichier, sans la cause), `ideal`. */
const path = require('node:path');
const lesCas = require('./cas');
const score = require('./score');
const banc = require('./banc');
const commande = require('../commun/commande');
const { duree, pct } = require('../commun/poste');

const SEUILS = path.join(__dirname, 'seuils.json');

function ligne(m) {
  const j = m.jugement;
  const tete = `${m.cas.padEnd(18)} ${String(m.repetition).padEnd(3)}`;
  if (j.statut === 'panne') return `${tete} non mesuré (${j.cause})`;
  return `${tete} ${j.items.map((i) => `${i.id} ${i.juste ? '✓' : '✗'}`).join('  ·  ')}   ~${j.tokens} tokens   ${duree(j.duree_ms)}`;
}

function bilan(a) {
  const f = (x) => `${x.n}/${x.sur}`;
  return [
    `Score : ${score.fraction(a)} (${pct(a.score.valeur)}) · dépôts trouvés ${f(a.depots)} · fichiers ${f(a.fichiers)} · causes ${f(a.causes)}`,
    `Stabilité : ${a.instables.length ? `instables — ${a.instables.join(', ')}` : 'aucun cas instable'} · non mesurés ${a.non_mesures.n}/${a.non_mesures.sur}`,
    `Coût : ~${a.cout.tokens_estimes} tokens estimés (longueur des prompts et des réponses / 4), ${duree(a.cout.duree_ms)} d’enquête`,
  ].join('\n');
}

async function evaluer(ctx, { cas, repetitions, onLigne = () => {} }) {
  const mesures = [];
  for (const c of cas) {
    for (let r = 1; r <= repetitions; r += 1) {
      const m = await banc.enqueterUneFois(ctx, c, r);
      const x = { cas: c.nom, repetition: r, task_id: m.taskId || null, texte: m.texte ? m.texte.slice(0, 4000) : null, jugement: score.jugerEnquete(c, m) };
      mesures.push(x);
      onLigne(x);
    }
  }
  return { mesures, agrege: score.agreger(mesures) };
}

const EVALUATION = {
  nom: 'enquete-incident',
  titre: 'Évaluation de l’Enquêteur d’incident',
  question: 'D’une trace qui ne nomme aucun dépôt, l’Enquêteur trouve-t-il le dépôt, le fichier et la cause ?',
  seuils: SEUILS, repetitions: 1, maxAppels: 20, appelsParMesure: 1, cleMesures: 'enquetes',
  aideFaux: 'trace, lieu, ideal',
  cas: lesCas,
  ouvrir: (o, agent) => banc.ouvrir({ agent, faux: o.faux }),
  evaluer, ligne, bilan,
};

const main = (argv, flux) => commande.executer(EVALUATION, argv, flux);

module.exports = { main, evaluer, ligne, bilan, EVALUATION };
