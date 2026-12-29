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
const { t } = require('../core/i18n');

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
  return !!(politique.parametre('audit', 'destination') || politique.parametre('audit', 'retention_jours') != null
    || politique.parametre('audit', 'obligatoire') === true);
}

/* ---------- Expurgation ---------- */

/** Une valeur prête pour l'audit : secrets masqués, longs textes réduits. Récursif, sans cycle. */
function expurger(v, cle = '', profondeur = 0) {
  if (v == null || typeof v === 'number' || typeof v === 'boolean') return v;
  if (cle && CLE_SECRETE.test(cle)) return v === '' ? '' : t('log.masque.valeur');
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

/* LE VERROU N'EST PAS UN PID NU. Un PID est recyclé : un verrou laissé par un serveur tué, dont le numéro est repris
   par un autre programme, aurait fait taire l'audit pour toujours. Le verrou porte `{ pid, nonce, ts }` ; l'écrivain
   rafraîchit `ts` chaque minute. Un verrou est tenu par un AUTRE seulement si son processus vit (EPERM = pas le
   nôtre : il ne partage pas ce dossier 0700) ET si `ts` a moins de 3 min. Un lecteur réessaie toutes les 30 s, et
   l'état de conformité dit « audit-non-ecrit » tant qu'un serveur sous audit n'écrit pas. */
const FRAIS_MS = 3 * 60_000;
const RAFRAICHIR_MS = 60_000;
const RELIRE_MS = 30_000;
const NONCE = require('node:crypto').randomBytes(8).toString('hex');
let ecrivain = null;        // { prec, seq } une fois le verrou pris ; `false` si un autre processus écrit
let lecteurJusqua = 0;
let ditLecteur = false;
let rafraichir = null;

const vivant = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const lireVerrou = () => { try { return JSON.parse(fs.readFileSync(VERROU, 'utf8')); } catch { return null; } };
const poserVerrou = () => fs.writeFileSync(VERROU, JSON.stringify({ pid: process.pid, nonce: NONCE, ts: Date.now() }), { mode: 0o600 });
const aMoi = (v) => !!v && v.pid === process.pid && v.nonce === NONCE;
const tenuParUnAutre = (v) => !!v && !aMoi(v) && Number.isInteger(v.pid) && vivant(v.pid) && Date.now() - Number(v.ts || 0) < FRAIS_MS;

function prendre() {
  if (ecrivain) {
    // Encore à moi ? (un autre a pu le juger périmé pendant une longue mise en veille.)
    if (aMoi(lireVerrou())) return ecrivain;
    ecrivain = null;
  }
  if (ecrivain === false && Date.now() < lecteurJusqua) return false;
  fs.mkdirSync(DOSSIER, { recursive: true, mode: 0o700 });
  const v = lireVerrou();
  if (tenuParUnAutre(v)) {
    if (!ditLecteur) { ditLecteur = true; console.log(`[audit] ${t('log.audit.lecteur', { pid: v.pid })}`); }
    ecrivain = false;
    lecteurJusqua = Date.now() + RELIRE_MS;
    return false;
  }
  poserVerrou();
  if (!rafraichir) {
    rafraichir = setInterval(() => { if (ecrivain && aMoi(lireVerrou())) { try { poserVerrou(); } catch { /* disque */ } } }, RAFRAICHIR_MS);
    if (rafraichir.unref) rafraichir.unref();
  }
  ditLecteur = false;
  ecrivain = { prec: derniereEmpreinte(), seq: dernierSeq() + 1 };
  return ecrivain;
}

/** Ce processus, sous audit, est-il réduit à lire (un autre tient le journal) ? */
const lecteur = () => actif() && ecrivain === false;

const fichiers = () => chaine.fichiers(DOSSIER);
const lignesDe = (f) => chaine.lignesDe(DOSSIER, f);
function derniereLigne() {
  const fs_ = fichiers();
  for (let i = fs_.length - 1; i >= 0; i--) {
    const l = lignesDe(fs_[i]);
    if (l.length) return l[l.length - 1];
  }
  return null;
}
function dernierSeq() {
  try { const n = Number(JSON.parse(derniereLigne()).seq); return Number.isInteger(n) ? n : 0; } catch { return 0; }
}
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
      seq: e.seq,
      prec: e.prec,
    };
    const ligne = JSON.stringify(evt);
    const jour = evt.ts.slice(0, 10);
    fs.appendFileSync(path.join(DOSSIER, `audit-${jour}.jsonl`), `${ligne}\n`, { mode: 0o600 });
    e.prec = sha(ligne);
    e.seq += 1;
    return evt;
  } catch (err) {
    console.log(`[audit] ${t('log.audit.ecriture-ko', { message: err.message })}`);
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
  'jeton.rotation': 'jeton.rotation',
  'jeton.rejete': 'jeton.rejete',
  'jeton.expiration_proche': 'jeton.expiration_proche',
  'poste.oubli': 'poste.oubli',
  'agent.preuve': 'agent.preuve',
  'reseau.connexion': 'reseau.connexion',
  // R7
  'agent.binaire': 'agent.binaire',
  'verificateur.lancement': 'verificateur.lancement',
  'plugin.activation': 'plugin.activation',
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
  if (ecrivain && aMoi(lireVerrou())) { try { fs.unlinkSync(VERROU); } catch { /* libre */ } }
  if (rafraichir) { clearInterval(rafraichir); rafraichir = null; }
  ecrivain = null;
}

module.exports = {
  SCHEMA, DOSSIER, DU_BUS, actif, lecteur, ecrire, expurger, verifier, retenir, brancher, relacher, fichiers, lignesDe, sha,
};
