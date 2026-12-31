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
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const lesCas = require('./cas');
const score = require('./score');

const RACINE_MERGERIE = path.resolve(__dirname, '..', '..');
const SEUILS = path.join(__dirname, 'seuils.json');
const MAX_APPELS = 40;

const AIDE = `usage : npm run eval -- lecteur-criteres [options]
  --cas <nom>          un cas (répétable, ou « a,b ») ; tous sans cette option
  --repetitions <n>    rejouer chaque cas n fois (défaut 2)
  --seuil              comparer au seuil enregistré (seuils.json) et régler le code de sortie
  --json <fichier>     écrire le résultat complet dans ce fichier
  --seuils <fichier>   un autre fichier des seuils que seuils.json (essais, tests)
  --agent-bin <bin>    un autre CLI que celui du poste
  --agent-args "<a>"   d'autres arguments (par exemple « --model … »)
  --donnees <dossier>  le dossier de données dont lire la configuration de l'agent
  --faux <scénario>    le faux agent des tests (tout-tenu, tout-non-tenu, ideal, sans-balise, code-1, delai…), gratuit
  --max-appels <n>     plafond d'appels à l'agent (défaut ${MAX_APPELS})
codes de sortie : 0 au-dessus du seuil ou sans --seuil · 1 sous le seuil · 2 non mesuré`;

class Usage extends Error {}

function lireArgs(argv) {
  const o = { cas: [], repetitions: 2, seuil: false, json: null, seuils: SEUILS, agentBin: null, agentArgs: null, donnees: null, faux: null, maxAppels: MAX_APPELS, aide: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const valeur = () => { if (i + 1 >= argv.length) throw new Usage(`${a} attend une valeur`); i += 1; return argv[i]; };
    if (a === '--cas') o.cas.push(...valeur().split(',').map((x) => x.trim()).filter(Boolean));
    else if (a === '--repetitions') o.repetitions = Number(valeur());
    else if (a === '--seuil') o.seuil = true;
    else if (a === '--json') o.json = valeur();
    else if (a === '--seuils') o.seuils = path.resolve(valeur());
    else if (a === '--agent-bin') o.agentBin = valeur();
    else if (a === '--agent-args') o.agentArgs = valeur();
    else if (a === '--donnees') o.donnees = valeur();
    else if (a === '--faux') o.faux = valeur();
    else if (a === '--max-appels') o.maxAppels = Number(valeur());
    else if (a === '--aide' || a === '--help' || a === '-h') o.aide = true;
    else throw new Usage(`option inconnue : ${a}`);
  }
  if (!Number.isInteger(o.repetitions) || o.repetitions < 1 || o.repetitions > 10) throw new Usage('--repetitions : un entier de 1 à 10');
  if (!Number.isInteger(o.maxAppels) || o.maxAppels < 1) throw new Usage('--max-appels : un entier positif');
  return o;
}

/* LA CONFIGURATION DE L'AGENT DU POSTE, sans rien ouvrir en écriture : le dossier nommé, sinon MERGERIE_DATA_DIR, sinon
   `data/` du dépôt s'il porte une base, sinon `~/.mergerie/data` (l'installation npm). `null` : aucune base. */
function dossierDuPoste(donnees) {
  if (donnees) return path.resolve(donnees);
  if (process.env.MERGERIE_DATA_DIR) return path.resolve(process.env.MERGERIE_DATA_DIR);
  const duDepot = path.join(RACINE_MERGERIE, 'data');
  return fs.existsSync(path.join(duDepot, 'reviewer.db')) ? duDepot : path.join(os.homedir(), '.mergerie', 'data');
}
function agentDuPoste(donnees) {
  const f = path.join(dossierDuPoste(donnees), 'reviewer.db');
  if (!fs.existsSync(f)) return null;
  // eslint-disable-next-line global-require
  const Database = require('better-sqlite3');
  const db = new Database(f, { readonly: true, fileMustExist: true });
  try {
    const c = db.prepare('SELECT * FROM local_config WHERE id = 1').get() || {};
    return { bin: c.agent_bin || '', args: c.agent_args || '', timeout_ms: Number(c.agent_timeout_ms) || 0, env: c.agent_env || '', backend: c.agent_backend || 'auto' };
  } catch { return null; } finally { db.close(); }
}

const commitMergerie = () => { try { return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: RACINE_MERGERIE, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { return null; } };
const lireSeuils = (f = SEUILS) => JSON.parse(fs.readFileSync(f, 'utf8'));
const entreeSeuil = (seuils, agent, modele) => (seuils.entrees || []).find((e) => e.agent === agent && e.modele === modele) || null;

/* ------------------------------------------------------------------ l'affichage */

const NOMS = { held: 'tenu', not_held: 'non tenu', unverifiable: 'non vérifiable' };
const FORCES = { proven: 'prouvé', reading: 'lecture' };
const verdictLu = (v) => (v ? `${NOMS[v.retenu] || v.retenu}${v.force ? `·${FORCES[v.force] || v.force}` : ''}` : '—');
const signe = (c) => (c.signale ? '~' : c.interdit ? '✗!' : c.juste ? '✓' : '✗');
const duree = (ms) => { const s = Math.round(ms / 1000); return s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`; };
const pct = (v) => (v === null ? '—' : `${(v * 100).toFixed(1).replace('.', ',')} %`);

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

/* Le dossier de données jetable du run (`startApp` le crée sous le dossier temporaire) : effacé même sur un arrêt. */
function proteger(avant) {
  const nettoyer = () => {
    const d = process.env.MERGERIE_DATA_DIR;
    if (d && d !== avant && path.basename(d).startsWith('proj-e2e-') && path.resolve(d).startsWith(path.resolve(os.tmpdir()))) {
      try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* best-effort */ }
    }
  };
  const arret = (sig) => () => { process.stderr.write(`\nArrêt (${sig}) : le dossier de données jetable est effacé, rien n’est mesuré.\n`); nettoyer(); process.exit(2); };
  process.once('SIGINT', arret('SIGINT'));
  process.once('SIGTERM', arret('SIGTERM'));
  return nettoyer;
}

async function main(argv, { sortie = process.stdout, erreur = process.stderr } = {}) {
  const dire = (s = '') => sortie.write(`${s}\n`);
  let o;
  try { o = lireArgs(argv); } catch (e) { if (e instanceof Usage) { erreur.write(`${e.message}\n${AIDE}\n`); return 2; } throw e; }
  if (o.aide) { dire(AIDE); return 0; }

  // Refus de mesurer du vide : sous le dry-run, aucun modèle ne répondrait.
  if (process.env.COPILOT_DRY_RUN === '1' && !o.faux) { erreur.write('COPILOT_DRY_RUN=1 : aucun modèle ne répondrait. Retire la variable, ou passe --faux <scénario>.\n'); return 2; }

  const noms = o.cas.length ? o.cas : lesCas.nomsDesCas();
  const inconnus = noms.filter((n) => !lesCas.nomsDesCas().includes(n));
  if (inconnus.length) { erreur.write(`cas inconnu : ${inconnus.join(', ')}\n`); return 2; }
  const incomplets = noms.map((n) => [n, lesCas.erreursDuCas(n)]).filter(([, e]) => e.length);
  if (incomplets.length) { erreur.write(incomplets.map(([n, e]) => `cas ${n} incomplet :\n  - ${e.join('\n  - ')}`).join('\n') + '\n'); return 2; }
  const cas = noms.map((n) => lesCas.lireCas(n));

  const appels = cas.length * o.repetitions;
  if (appels > o.maxAppels) { erreur.write(`${appels} appels à l’agent prévus, au-delà du plafond (${o.maxAppels}) : --max-appels pour le relever.\n`); return 2; }

  // L'agent du poste, lu en lecture seule AVANT de démarrer quoi que ce soit (startApp repose MERGERIE_DATA_DIR).
  const poste = o.faux ? null : agentDuPoste(o.donnees);
  const agent = o.faux ? null : { ...(poste || {}), ...(o.agentBin ? { bin: o.agentBin } : {}), ...(o.agentArgs != null ? { args: o.agentArgs } : {}) };

  const avant = process.env.MERGERIE_DATA_DIR;
  const nettoyer = proteger(avant);
  // eslint-disable-next-line global-require
  const banc = require('./banc');
  let ctx = null;
  try {
    ctx = await banc.ouvrir({ agent, faux: o.faux });
    const garde = ctx.configagent.estSensible;
    const sensibles = noms.map((n) => [n, lesCas.erreursDuCas(n, { estSensible: garde })]).filter(([, e]) => e.length);
    if (sensibles.length) { erreur.write(sensibles.map(([n, e]) => `cas ${n} : ${e.join(' ; ')}`).join('\n') + '\n'); return 2; }
    const qui = banc.quelAgent(ctx);
    if (!qui.disponible) { erreur.write(`Agent introuvable : ${qui.bin}. Rien n’est mesuré.\n`); return 2; }

    dire(`Évaluation du lecteur final des critères — agent ${qui.agent}, modèle ${qui.modele} (${qui.bin}${qui.args.length ? ` ${qui.args.join(' ')}` : ''})`);
    dire(`${cas.length} cas × ${o.repetitions} répétition(s) = ${appels} appel(s) à l’agent (plafond ${o.maxAppels}) · Mergerie ${commitMergerie() || '?'}`);
    dire(`Données jetables : ${ctx.app.dataDir}`);
    dire();
    const { lectures, agrege } = await evaluer(ctx, { cas, repetitions: o.repetitions, onLigne: (l) => dire(ligneLecture(l)) });
    dire();
    dire(bilanTexte(agrege));

    const seuils = lireSeuils(o.seuils);
    const entree = entreeSeuil(seuils, qui.agent, qui.modele);
    const issue = score.codeSortie(agrege, { seuilDemande: o.seuil, entree });
    dire(`Issue : ${issue.raison} → code ${issue.code}`);
    if (o.json) {
      const resultat = {
        evaluation: 'lecteur-criteres', agent: qui.agent, modele: qui.modele, bin: qui.bin, args: qui.args,
        date: new Date().toISOString(), commit: commitMergerie(), repetitions: o.repetitions, cas: noms,
        lectures: lectures.map((l) => ({ ...l, jugement: { ...l.jugement } })), agrege, seuil: entree ? entree.seuil : null, code: issue.code,
      };
      fs.writeFileSync(path.resolve(o.json), `${JSON.stringify(resultat, null, 2)}\n`);
      dire(`Résultat écrit : ${path.resolve(o.json)}`);
    }
    return issue.code;
  } catch (e) {
    erreur.write(`Le run n’a pas abouti : ${e && e.stack ? e.stack : e}\n`);
    return 2;
  } finally {
    try { await banc.fermer(ctx); } catch { /* le dossier est effacé quand même */ }
    nettoyer();
  }
}

module.exports = { main, evaluer, lireArgs, agentDuPoste, dossierDuPoste, lireSeuils, entreeSeuil, ligneLecture, bilanTexte };
