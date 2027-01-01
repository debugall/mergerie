'use strict';
/* `npm run eval -- lecteur-criteres` : le vrai lecteur final des critères, avec le vrai agent et le vrai modèle, sur
 * les cas figés de `cas/`. Un tableau par cas, un score, un coût, et un code de sortie : 0 au-dessus du seuil (ou sans
 * `--seuil`), 1 en dessous, 2 non mesuré.
 *
 * L'agent et le modèle sont ceux du poste : `agent_bin`, `agent_args`, `agent_timeout_ms`, `agent_env` et
 * `agent_backend` sont LUS dans `local_config` de la base du développeur, en SQLite lecture seule et SANS charger
 * `src/` (les migrations tourneraient sur la base réelle), puis recopiés dans le dossier jetable. `--agent-bin` et
 * `--agent-args` les remplacent, pour mesurer un autre CLI ou un autre modèle. `--faux <scénario>` joue le faux agent
 * des tests (gratuit) : `tout-tenu`, `tout-non-tenu`, `ideal`, ou un mode d'échec (`sans-balise`, `code-1`, `delai`…). */
const path = require('node:path');
const lesCas = require('./cas');
const score = require('./score');
const poste = require('../commun/poste');
const commande = require('../commun/commande');

const { dossierDuPoste, agentDuPoste, entreeSeuil, duree, pct } = poste;
const SEUILS = path.join(__dirname, 'seuils.json');
const MAX_APPELS = 40;

const lireArgs = (argv) => poste.lireArgs(argv, { repetitions: 2, maxAppels: MAX_APPELS, seuils: SEUILS });
const lireSeuils = (f = SEUILS) => poste.lireSeuils(f);

/* ------------------------------------------------------------------ l'affichage */

const NOMS = { held: 'tenu', not_held: 'non tenu', unverifiable: 'non vérifiable' };
const FORCES = { proven: 'prouvé', reading: 'lecture' };
const verdictLu = (v) => (v ? `${NOMS[v.retenu] || v.retenu}${v.force ? `·${FORCES[v.force] || v.force}` : ''}` : '—');
const signe = (c) => (c.signale ? '~' : c.interdit ? '✗!' : c.juste ? '✓' : '✗');

function ligneLecture(l) {
  const j = l.jugement;
  const tete = `${l.cas.padEnd(18)} ${String(l.repetition).padEnd(4)}`;
  if (j.statut === 'panne') return `${tete} non mesuré (${j.cause || 'panne'})`;
  const crit = j.criteres.map((c) => {
    const brut = c.brut && (!c.retenu || c.brut !== c.retenu.retenu) ? ` (lu : ${NOMS[c.brut] || c.brut})` : '';
    return `${c.cid} ${j.statut === 'faute' ? `réponse rejetée (${j.cause})` : verdictLu(c.retenu)}${brut} ${signe(c)}`;
  }).join('  ·  ');
  const notes = j.criteres.filter((c) => !c.signale);
  return `${tete} ${crit}   ${notes.filter((c) => c.juste).length}/${notes.length}   ~${j.tokens} tokens   ${duree(j.duree_ms)}`;
}

function bilanTexte(a) {
  return [
    `Score : ${score.fraction(a)} (${pct(a.score.valeur)}) · cas réussis ${a.cas_reussis.n}/${a.cas_reussis.sur} · rattrapés par le contrôle ${a.rattrapes}`
      + ` · verdicts interdits ${a.interdits} · réponses rejetées ${a.fautes}`,
    `Stabilité : ${a.instables.length ? `instables — ${a.instables.join(', ')}` : 'aucun cas instable'} · non mesurés ${a.non_mesures.n}/${a.non_mesures.sur}`
      + `${a.signales.length ? ` · signalés hors score ${a.signales.length}` : ''}`,
    `Coût : ~${a.cout.tokens_estimes} tokens estimés (longueur du prompt et de la réponse / 4), ${duree(a.cout.duree_ms)} de lecture`,
  ].join('\n');
}

/* ------------------------------------------------------------------ le run */

/**
 * Le run, sur un banc ouvert : chaque cas posé une fois, puis lu `repetitions` fois.
 * @param {any} ctx le banc (`banc.ouvrir`)
 * @param {{ cas:any[], repetitions:number, onLigne?: (l:any) => void }} o
 */
async function evaluer(ctx, { cas, repetitions, onLigne = () => {} }) {
  // eslint-disable-next-line global-require
  const banc = require('./banc');
  const lectures = [];
  for (const c of cas) {
    let prep = null;
    let panneBanc = null;
    try { prep = await banc.preparer(ctx, c); } catch (e) { panneBanc = `banc : ${String(e.message).split('\n')[0]}`.slice(0, 300); }
    for (let r = 1; r <= repetitions; r += 1) {
      const m = prep ? await banc.lireUneFois(ctx, c, prep) : { panne: panneBanc };
      const l = { cas: c.nom, repetition: r, check_id: m.checkId || null, erreur: m.erreur || null, details: m.details || null, journal: m.journal || null, jugement: score.jugerLecture(c, m) };
      lectures.push(l);
      onLigne(l);
    }
  }
  return { lectures, agrege: score.agreger(lectures) };
}

/* Ce que l'évaluation du lecteur donne à la commande commune (`commun/commande.js`). */
const EVALUATION = {
  nom: 'lecteur-criteres',
  titre: 'Évaluation du lecteur final des critères',
  question: 'Le lecteur final dit-il « non tenu » quand la branche manque un critère d’acceptation ?',
  seuils: SEUILS, repetitions: 2, maxAppels: MAX_APPELS, appelsParMesure: 1, cleMesures: 'lectures',
  aideFaux: 'tout-tenu, tout-non-tenu, tout-tenu-cite, ideal, sans-balise, code-1, delai…',
  cas: lesCas,
  // eslint-disable-next-line global-require
  ouvrir: (o, agent) => require('./banc').ouvrir({ agent, faux: o.faux }),
  evaluer: async (ctx, opts) => { const { lectures, agrege } = await evaluer(ctx, opts); return { mesures: lectures, agrege }; },
  ligne: ligneLecture,
  bilan: bilanTexte,
};

const main = (argv, flux) => commande.executer(EVALUATION, argv, flux);

module.exports = { EVALUATION, main, evaluer, lireArgs, agentDuPoste, dossierDuPoste, lireSeuils, entreeSeuil, ligneLecture, bilanTexte };
