'use strict';
/* CE QUI EST COMMUN À TOUTES LES ÉVALUATIONS, hors du serveur : les options de la ligne de commande, l'agent du poste
 * (lu sans rien ouvrir en écriture), le commit de Mergerie, le fichier des seuils, et le dossier jetable effacé même
 * sur un arrêt. Rien ici ne charge `src/` : `MERGERIE_DATA_DIR` n'est posé qu'au démarrage du banc. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const RACINE_MERGERIE = path.resolve(__dirname, '..', '..');

class Usage extends Error {}

/** Les options communes ; `defauts` : la valeur par défaut des répétitions et du plafond d'appels de l'évaluation. */
function lireArgs(argv, { repetitions = 2, maxAppels = 40, seuils }) {
  const o = { cas: [], repetitions, seuil: false, json: null, seuils, agentBin: null, agentArgs: null, agentCli: null, donnees: null, faux: null, maxAppels, aide: false, etiquette: null, historique: null };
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
    else if (a === '--agent-cli') o.agentCli = valeur();
    else if (a === '--donnees') o.donnees = valeur();
    else if (a === '--faux') o.faux = valeur();
    else if (a === '--max-appels') o.maxAppels = Number(valeur());
    else if (a === '--etiquette') o.etiquette = valeur().trim();
    else if (a === '--historique') o.historique = path.resolve(valeur());
    else if (a === '--aide' || a === '--help' || a === '-h') o.aide = true;
    else throw new Usage(`option inconnue : ${a}`);
  }
  if (!Number.isInteger(o.repetitions) || o.repetitions < 1 || o.repetitions > 10) throw new Usage('--repetitions : un entier de 1 à 10');
  if (!Number.isInteger(o.maxAppels) || o.maxAppels < 1) throw new Usage('--max-appels : un entier positif');
  if (o.etiquette === '') throw new Usage('--etiquette : un nom non vide');
  if (o.historique && !o.etiquette) throw new Usage('--historique sans --etiquette : rien ne serait écrit');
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
/* UN CLI DÉCLARÉ DANS MERGERIE (Réglages → Agents, table `agent_cli`), par son nom : son binaire, ses arguments et son
   environnement — un modèle local derrière `ANTHROPIC_BASE_URL`, par exemple. Lu en lecture seule ; l'environnement
   ne passe jamais par la ligne de commande, où `ps` le montrerait. */
function cliDuPoste(donnees, nom) {
  const f = path.join(dossierDuPoste(donnees), 'reviewer.db');
  if (!fs.existsSync(f)) throw new Usage(`--agent-cli : aucune base dans ${dossierDuPoste(donnees)}`);
  // eslint-disable-next-line global-require
  const Database = require('better-sqlite3');
  const db = new Database(f, { readonly: true, fileMustExist: true });
  try {
    const c = db.prepare('SELECT * FROM agent_cli WHERE name = ?').get(String(nom));
    if (!c) throw new Usage(`--agent-cli : aucun CLI nommé « ${nom} » (${db.prepare('SELECT name FROM agent_cli ORDER BY id').all().map((x) => x.name).join(', ') || 'aucun'})`);
    return { bin: c.bin || '', args: c.args || '', env: c.env || '' };
  } finally { db.close(); }
}

/** L'agent à mesurer : celui du poste, ou ce que la ligne de commande remplace. `null` pour le faux agent. */
function agentAMesurer(o) {
  if (o.faux) return null;
  const poste = agentDuPoste(o.donnees);
  const cli = o.agentCli ? cliDuPoste(o.donnees, o.agentCli) : null;
  return { ...(poste || {}), ...(cli || {}), ...(o.agentBin ? { bin: o.agentBin } : {}), ...(o.agentArgs != null ? { args: o.agentArgs } : {}) };
}

const commitMergerie = () => { try { return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: RACINE_MERGERIE, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { return null; } };
/* Le code mesuré diffère-t-il du commit ? Seul ce que l'agent exécute compte (src, public, plugins), pas evals/. */
const arbreModifie = () => { try { return execFileSync('git', ['status', '--porcelain', '--', 'src', 'public', 'plugins'], { cwd: RACINE_MERGERIE, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() !== ''; } catch { return false; } };
const lireSeuils = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const entreeSeuil = (seuils, agent, modele) => (seuils.entrees || []).find((e) => e.agent === agent && e.modele === modele) || null;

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

const duree = (ms) => { const s = Math.round(ms / 1000); return s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`; };
const pct = (v) => (v === null || v === undefined ? '—' : `${(v * 100).toFixed(1).replace('.', ',')} %`);

module.exports = { RACINE_MERGERIE, Usage, lireArgs, dossierDuPoste, agentDuPoste, agentAMesurer, commitMergerie, arbreModifie, lireSeuils, entreeSeuil, proteger, duree, pct };
