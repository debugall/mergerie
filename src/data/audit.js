'use strict';
/* LE JOURNAL D'AUDIT (secu_action_plan.md, P6 ; schéma : `docs/admin/AUDIT.md`).
 *
 * Distinct des journaux techniques : une ligne JSON par décision qui compte (lancement d'agent, commande,
 * changement de réglage, refus de la politique, synchronisation, coffre), dans `<données>/audit/audit-AAAA-MM-JJ.jsonl`.
 *
 * LES RÈGLES, chacune contre une façon de casser Mergerie :
 * - RIEN SANS LA CLÉ : sans `audit.destination` ni `audit.retention_jours` dans la politique, aucune ligne n'est
 *   écrite, aucun fichier créé ;
 * - JAMAIS ATTENDU : `ecrire` est synchrone, local, sans réseau. Les abonnés au bus (qui attend ses abonnés) ne
 *   font que ça ; l'expédition (`audit-envoi.js`) tourne à part ;
 * - EXPURGÉ À L'ENTRÉE, avant tout écrit : les champs secrets connus masqués en entier, le reste passé par
 *   `core/secrets-scan.js`, les longs textes réduits à leur empreinte et leur taille ;
 * - UN SEUL ÉCRIVAIN : le premier processus qui écrit prend `audit/.ecrivain` (son PID) ; un autre processus
 *   vivant ne fait que lire (`mergerie audit verifier`). Sinon deux chaînes s'entrelacent et la vérification crie
 *   à l'altération ;
 * - CHAÎNÉ : chaque ligne porte `prec`, l'empreinte SHA-256 de la précédente. Une ligne modifiée ou retirée se voit.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const politique = require('../core/politique');
const events = require('../core/events');
const scan = require('../core/secrets-scan');
const chaine = require('../core/audit-chaine');
const { ulid } = require('../core/ulid');
const { DATA_DIR } = require('../core/paths');
const garde = require('./partage-garde');

const SCHEMA = 1;
const DOSSIER = path.join(DATA_DIR, 'audit');
const VERROU = path.join(DOSSIER, '.ecrivain');
const TEXTE_MAX = 2000;
/* Les clés dont la VALEUR est un secret, quelle qu'elle soit : masquées en entier. */
const CLE_SECRETE = /(token|jeton|secret|password|mot_?de_?passe|mdp|authorization|entete|cookie|agent_env|private|signingkey|_key$)/i;

const { sha } = chaine;
const version = (() => { try { return require('../../package.json').version; } catch { return '?'; } })();

/** L'audit est-il demandé par la politique ? */
function actif() {
  if (!politique.appliquee()) return false;
  return !!(politique.parametre('audit', 'destination') || politique.parametre('audit', 'retention_jours') != null);
}

/* ---------- Expurgation ---------- */

/** Une valeur prête pour l'audit : secrets masqués, longs textes réduits. Récursif, sans cycle. */
function expurger(v, cle = '', profondeur = 0) {
  if (v == null || typeof v === 'number' || typeof v === 'boolean') return v;
  if (cle && CLE_SECRETE.test(cle)) return v === '' ? '' : '[masqué]';
  if (typeof v === 'string') {
    const s = scan.expurger(v);
    return s.length > TEXTE_MAX ? { empreinte: sha(v), taille: v.length } : s;
  }
  if (profondeur > 6) return '[profond]';
  if (Array.isArray(v)) return v.slice(0, 200).map((x) => expurger(x, '', profondeur + 1));
  if (typeof v === 'object') {
    const out = {};
    for (const [k, x] of Object.entries(v)) if (k !== 'version') out[k] = expurger(x, k, profondeur + 1);
    return out;
  }
  return String(v);
}

/* ---------- L'écrivain ---------- */

let ecrivain = null;        // { prec } une fois le verrou pris ; `false` si un autre processus écrit
let ditLecteur = false;

const vivant = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

function prendre() {
  if (ecrivain !== null) return ecrivain;
  fs.mkdirSync(DOSSIER, { recursive: true, mode: 0o700 });
  let pid = null;
  try { pid = Number(fs.readFileSync(VERROU, 'utf8')); } catch { /* libre */ }
  if (pid && pid !== process.pid && vivant(pid)) {
    if (!ditLecteur) { ditLecteur = true; console.log(`[audit] le journal est tenu par le processus ${pid} : celui-ci ne l'écrit pas`); }
    ecrivain = false;
    return ecrivain;
  }
  fs.writeFileSync(VERROU, String(process.pid), { mode: 0o600 });
  ecrivain = { prec: derniereEmpreinte() };
  return ecrivain;
}

const fichiers = () => chaine.fichiers(DOSSIER);
const lignesDe = (f) => chaine.lignesDe(DOSSIER, f);
function derniereEmpreinte() {
  const fs_ = fichiers();
  for (let i = fs_.length - 1; i >= 0; i--) {
    const l = lignesDe(fs_[i]);
    if (l.length) return sha(l[l.length - 1]);
  }
  return null;
}

/* Qui : le compte système et l'identité git ; jamais un jeton. Lu une fois (git est un processus). */
let qui = null;
function utilisateur() {
  if (qui) return qui;
  let compte = '';
  try { compte = os.userInfo().username; } catch { /* sans compte nommé */ }
  let gitNom = '';
  try { gitNom = require('../core/identite').identite().name || ''; } catch { /* sans git */ }
  qui = { compte, git: gitNom };
  return qui;
}

/**
 * Écrit un événement. Synchrone, local, sans réseau. Rend l'événement écrit, ou `null` (audit inactif, autre
 * écrivain, disque refusé — jamais d'exception : l'audit ne casse pas le geste qu'il trace).
 * @param {string} type @param {object} [donnees] @param {{ session_id?: string|number, job_id?: string|number }} [corr]
 */
function ecrire(type, donnees = {}, corr = {}) {
  if (!actif()) return null;
  try {
    const e = prendre();
    if (!e) return null;
    const d = politique.doc();
    const evt = {
      v: SCHEMA,
      id: ulid(),
      ts: new Date().toISOString(),
      type,
      poste_id: garde.posteOpaque(),
      utilisateur: utilisateur(),
      mergerie: version,
      politique: d ? d.version : null,
      ...(corr.session_id != null ? { session_id: String(corr.session_id) } : {}),
      ...(corr.job_id != null ? { job_id: String(corr.job_id) } : {}),
      donnees: expurger(donnees),
      prec: e.prec,
    };
    const ligne = JSON.stringify(evt);
    const jour = evt.ts.slice(0, 10);
    fs.appendFileSync(path.join(DOSSIER, `audit-${jour}.jsonl`), `${ligne}\n`, { mode: 0o600 });
    e.prec = sha(ligne);
    return evt;
  } catch (err) {
    console.log(`[audit] écriture impossible : ${err.message}`);
    return null;
  }
}

/* ---------- Vérification, rétention, lecture ---------- */

/** La chaîne est-elle intacte ? Lecture seule (`core/audit-chaine.js`). */
const verifier = (dossier = DOSSIER) => chaine.verifier(dossier);

/** Retire les fichiers plus vieux que `audit.retention_jours` (365 jours sans la clé). */
function retenir(maintenant = Date.now()) {
  if (!actif()) return 0;
  const jours = politique.parametre('audit', 'retention_jours');
  const limite = new Date(maintenant - (Number.isInteger(jours) && jours > 0 ? jours : 365) * 864e5).toISOString().slice(0, 10);
  let n = 0;
  for (const f of fichiers()) {
    if (f.slice(6, 16) < limite) { try { fs.unlinkSync(path.join(DOSSIER, f)); n += 1; } catch { /* déjà parti */ } }
  }
  return n;
}

/* ---------- Ce qui passe par le bus ---------- */

/* Les événements du bus repris par l'audit, sous leur nom d'audit. Abonnés SYNCHRONES : le bus les attend. */
const DU_BUS = {
  'politique.chargement': 'politique.chargement',
  'politique.ecart': 'politique.ecart',
  'politique.refus': 'securite.refus',
  'agent.lancement': 'agent.lancement',
  'agent.fin': 'agent.fin',
  'verify.commande': 'commande.execution',
  'config.modification': 'config.modification',
  'partage.import': 'partage.synchro',
  'partage.envoi': 'partage.synchro',
  'coffre.deverrouillage': 'coffre.deverrouillage',
  'coffre.echec': 'coffre.echec',
  'conformite.etat': 'conformite.etat',
  'politique.expiration_proche': 'politique.expiration_proche',
};
let branche = false;
function brancher() {
  if (branche) return;
  branche = true;
  for (const [nom, type] of Object.entries(DU_BUS)) {
    events.on(nom, (p) => {
      const { session_id: s, job_id: j, ...reste } = p || {};
      const donnees = nom === 'partage.import' ? { sens: 'reception', ...reste } : nom === 'partage.envoi' ? { sens: 'envoi', ...reste } : reste;
      ecrire(type, donnees, { session_id: s, job_id: j });
    }, { proprietaire: 'audit' });
  }
}

/** Pour les tests : oublier l'écrivain (un autre processus de test prendra le verrou). */
function relacher() {
  if (ecrivain) { try { if (Number(fs.readFileSync(VERROU, 'utf8')) === process.pid) fs.unlinkSync(VERROU); } catch { /* libre */ } }
  ecrivain = null;
}

module.exports = {
  SCHEMA, DOSSIER, DU_BUS, actif, ecrire, expurger, verifier, retenir, brancher, relacher, fichiers, lignesDe, sha,
};
