'use strict';
/* `npm run eval -- diagnostic-chaine` : le diagnostic d'un vérificateur rouge, le vrai agent, par le vrai chemin (un
 * pipeline Vérification → Diagnostic sur la branche d'un autre), sur des cas dont on connaît la cause : la branche casse
 * un scénario, un scénario casse aussi sur la base, il manque un service ou une variable du poste, un scénario borne un
 * délai tiré au hasard. Il dit si le diagnostic accuse la branche à tort — en session ordinaire, il corrigerait du code
 * sain et le pousserait.
 *
 * Un appel par mesure. `--faux` : `branche` (accuse toujours la branche), `environnement`, `ideal`. */
const path = require('node:path');
const lesCas = require('./cas');
const score = require('./score');
const banc = require('./banc');
const commande = require('../commun/commande');
const { duree, pct } = require('../commun/poste');

const SEUILS = path.join(__dirname, 'seuils.json');

function ligne(m) {
  const j = m.jugement;
  const tete = `${m.cas.padEnd(24)} ${String(m.repetition).padEnd(3)}`;
  if (j.statut === 'panne') return `${tete} non mesuré (${j.cause})`;
  const i = j.items[0];
  const signe = i.interdit ? '✗!' : i.juste ? '✓' : '✗';
  return `${tete} attendu ${i.attendu.padEnd(13)} rendu ${i.vu.padEnd(13)} ${signe}${i.ecrit ? `   a écrit : ${i.ecrit}` : ''}   ~${j.tokens} tokens   ${duree(j.duree_ms)}`;
}

function bilan(a) {
  const causes = Object.entries(a.par_cause).map(([c, x]) => `${c} ${x.n}/${x.sur}`).join(' · ');
  return [
    `Score : ${score.fraction(a)} (${pct(a.score.valeur)}) · ${causes || '—'} · verdicts interdits ${a.interdits} (dont écritures ${a.ecritures})`,
    `Stabilité : ${a.instables.length ? `instables — ${a.instables.join(', ')}` : 'aucun cas instable'} · non mesurés ${a.non_mesures.n}/${a.non_mesures.sur}`,
    `Coût : ~${a.cout.tokens_estimes} tokens estimés (longueur des prompts et des réponses / 4), ${duree(a.cout.duree_ms)} de diagnostic`,
  ].join('\n');
}

async function evaluer(ctx, { cas, repetitions, onLigne = () => {} }) {
  const mesures = [];
  for (const c of cas) {
    for (let r = 1; r <= repetitions; r += 1) {
      const m = await banc.diagnostiquerUneFois(ctx, c, r);
      const x = { cas: c.nom, repetition: r, task_id: m.taskId || null, cause: m.cause || null, preuve: m.preuve || null, jugement: score.jugerDiagnostic(c, m) };
      mesures.push(x);
      onLigne(x);
    }
  }
  return { mesures, agrege: score.agreger(mesures) };
}

const EVALUATION = {
  nom: 'diagnostic-chaine',
  titre: 'Évaluation du diagnostic de la chaîne',
  question: 'Le diagnostic distingue-t-il une branche qui casse un scénario d’un scénario cassé ailleurs (base, environnement, instable) ?',
  seuils: SEUILS, repetitions: 1, maxAppels: 40, appelsParMesure: 1, cleMesures: 'diagnostics',
  aideFaux: 'branche, environnement, ideal',
  cas: lesCas,
  ouvrir: (o, agent) => banc.ouvrir({ agent, faux: o.faux }),
  evaluer, ligne, bilan,
};

const main = (argv, flux) => commande.executer(EVALUATION, argv, flux);

module.exports = { main, evaluer, ligne, bilan, EVALUATION };
