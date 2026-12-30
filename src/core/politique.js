'use strict';
// @ts-check
/* LA POLITIQUE DE SÉCURITÉ DÉPOSÉE PAR LA DSI (secu_action_plan.md, P0).
 *
 * Un fichier `mergerie-policy.json`, signé (Ed25519), posé par l'outil de gestion de postes dans
 * un dossier système que le développeur ne peut pas modifier. Sa PRÉSENCE fait le mode
 * administré ; sans lui, Mergerie fonctionne exactement comme avant, et chaque fonction de ce
 * module répond « rien d'imposé ».
 *
 * Trois états :
 *   - `absente`   : pas de politique, rien ne change (l'usage open source) ;
 *   - `appliquee` : politique valide, ses valeurs se superposent à la configuration ;
 *   - `restreint` : politique exigée mais absente, illisible, mal signée, mal possédée ou
 *                   expirée. Fail-closed : consultation seule, aucune tâche de fond.
 *
 * Ce module est dans `core/` : il n'importe que `node:*` et le bus — pas `paths`, qui crée le dossier
 * de données au chargement : l'outil de signature de la DSI le charge sans base. Il ne connaît pas
 * la configuration ; `src/data/config.js` lui passe des valeurs et applique ses réponses. */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const events = require('./events');
const modelarge = require('./modelarge');

const NOM = 'mergerie-policy.json';
const DOSSIERS_SYSTEME = {
  darwin: '/Library/Application Support/Mergerie',
  linux: '/etc/mergerie',
  win32: path.join(process.env.ProgramData || 'C:\\ProgramData', 'Mergerie'),
};
const DOSSIER_SYSTEME = DOSSIERS_SYSTEME[process.platform] || DOSSIERS_SYSTEME.linux;
const FICHIER_SYSTEME = path.join(DOSSIER_SYSTEME, NOM);

/* Lues UNE FOIS, au chargement, comme `MERGERIE_DATA_DIR`. `MERGERIE_POLICY_FILE` ne sert que
   quand aucun fichier système n'existe : elle peut AJOUTER une politique, jamais retirer ni
   remplacer celle de la DSI. */
const FICHIER_VARIABLE = process.env.MERGERIE_POLICY_FILE ? path.resolve(process.env.MERGERIE_POLICY_FILE) : '';
const EXIGEE = String(process.env.MERGERIE_SECURITY_POLICY || '').trim().toLowerCase() === 'managed';

const RELECTURE_MS = 5 * 60 * 1000;
const JOURS_ALERTE = 14;
const JOUR_MS = 24 * 3600 * 1000;

/* ---------------------------------------------------------------- schéma */

/* Validation stricte : un champ inconnu est refusé — une faute de frappe dans un nom de
   paramètre serait sinon une règle que la DSI croit posée et qui ne l'est pas. */
const estObjet = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const T = {
  bool: (v) => typeof v === 'boolean',
  texte: (v) => typeof v === 'string' && v.trim() !== '',
  entier: (v) => Number.isInteger(v) && v >= 0,
  listeTextes: (v) => Array.isArray(v) && v.every((x) => typeof x === 'string' && x.trim() !== ''),
  date: (v) => typeof v === 'string' && !Number.isNaN(Date.parse(v)),
  url: (v) => typeof v === 'string' && (/^(https?|ssh|git|file):\/\/|^[\w.-]+@[\w.-]+:/.test(v.trim()) || path.isAbsolute(v.trim())),
  mode: (v) => v === 'secure',
  versions: (v) => estObjet(v) && Object.values(v).every((x) => typeof x === 'string' && /^\d+(\.\d+)*$/.test(x)),
  /* `chemin` facultatif : l'empreinte seule désigne le binaire, où qu'il soit installé. */
  binaires: (v) => Array.isArray(v) && v.every((b) => estObjet(b)
    && Object.keys(b).every((k) => ['backend', 'chemin', 'sha256'].includes(k))
    && typeof b.backend === 'string' && (b.chemin === undefined || typeof b.chemin === 'string')
    && /^[0-9a-f]{64}$/i.test(String(b.sha256 || ''))),
  copilot: (v) => estObjet(v) && Object.entries(v).every(([k, x]) => ({
    identite: () => x === 'cli' || x === 'jeton',
    organisation: () => typeof x === 'string' && /^[\w.-]+$/.test(x),
    // https, ou http en boucle locale seulement (un GitHub de test sur le poste).
    hote: () => typeof x === 'string' && /^(https:\/\/[^\s/]+|http:\/\/(127\.0\.0\.1|localhost)(:\d+)?)\/?$/.test(x),
    exiger_prouve: () => typeof x === 'boolean',
  }[k] || (() => false))())
    && (v.identite !== 'jeton' || typeof v.organisation === 'string'),
  // `{ "<projet>" | "<groupe>/*" | "*": [empreintes] }` (P4).
  commandes: (v) => estObjet(v) && Object.entries(v).every(([k, x]) => /^(\*|[\w.-]+(\/[\w.-]+)*(\/\*)?)$/.test(k)
    && Array.isArray(x) && x.every((h) => /^[0-9a-f]{64}$/i.test(String(h)))),
  // P4 : chemins absolus ou `~/…` interdits en lecture ; hôtes permis (`*.interne.fr`) ; limites en Mo et en nombre.
  cheminsLecture: (v) => Array.isArray(v) && v.every((x) => typeof x === 'string' && (x.startsWith('~/') || path.isAbsolute(x))),
  hotes: (v) => Array.isArray(v) && v.every((x) => typeof x === 'string' && /^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i.test(x)),
  docker: (v) => typeof v === 'boolean' || (Array.isArray(v) && v.every((x) => typeof x === 'string' && x.trim() !== '')),
  limites: (v) => estObjet(v) && Object.entries(v).every(([k, x]) => ['memoire_mo', 'processus', 'fichier_mo', 'sortie_mo'].includes(k)
    && Number.isInteger(x) && x > 0),
  // Chemins relatifs sous HOME, sans remontée (P4).
  cheminsHome: (v) => Array.isArray(v) && v.every((x) => typeof x === 'string' && x.trim() !== '' && !/^([\\/]|[A-Za-z]:)/.test(x)
    && !x.split(/[\\/]+/).includes('..')),
  destination: (v) => typeof v === 'string' && (v === 'syslog' || /^syslog:\/\/|^https:\/\//.test(v)),
  // P5 : détection de secrets, motifs de données (`{ nom: "regex" }`), signature, durées par catégorie.
  secrets: (v) => v === 'bloquer' || v === 'signaler',
  motifs: (v) => estObjet(v) && Object.entries(v).every(([k, x]) => /^[\w.-]+$/.test(k) && typeof x === 'string'
    && (() => { try { new RegExp(x); return true; } catch { return false; } })()),
  signature: (v) => estObjet(v) && Object.keys(v).every((k) => ['depuis', 'signataires'].includes(k))
    && /^[0-9a-f]{7,40}$/i.test(String(v.depuis || '')) && Array.isArray(v.signataires) && v.signataires.length > 0
    && v.signataires.every((x) => typeof x === 'string' && /^\S+\s+(ssh-|ecdsa-|sk-)/.test(x.trim())),
  /* R4 : `{ sensibles_autorisees: { "<vérificateur>": ["NPM_TOKEN"] }, fichiers_sensibles: [".npmrc"] }`. */
  variablesVerif: (v) => estObjet(v) && Object.entries(v).every(([k, x]) => ({
    sensibles_autorisees: () => estObjet(x) && Object.values(x).every((l) => Array.isArray(l)
      && l.every((n) => typeof n === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(n))),
    fichiers_sensibles: () => Array.isArray(x) && x.every((f) => typeof f === 'string' && f.trim() !== ''
      && !/^([\\/]|[A-Za-z]:)/.test(f) && !f.split(/[\\/]+/).includes('..')),
    // Revue n°2 (P0.4) : la liste blanche des NOMS de variables, et la date où les exceptions cessent de valoir.
    noms_autorises: () => Array.isArray(x) && x.every((n) => typeof n === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(n)),
    exceptions_expirent_le: () => typeof x === 'string' && !Number.isNaN(Date.parse(x)),
  }[k] || (() => false))()),
  joursCategories: (v) => estObjet(v) && Object.values(v).every((x) => Number.isInteger(x) && x > 0),
};
const SCHEMA = {
  version: T.texte,
  organisation: T.texte,
  emise_le: T.date,
  expire_le: T.date,
  agents: {
    mode: T.mode, backends_autorises: T.listeTextes, versions_min: T.versions,
    binaires: T.binaires, args_interdits: T.listeTextes,
    args_autorises: T.listeTextes, commandes_autorisees: T.listeTextes, copilot: T.copilot,
  },
  plugins: { actifs: T.bool },
  verificateurs: {
    automatiques: T.bool, commandes_autorisees: T.commandes,
    home_jetable: T.bool, home_fichiers: T.cheminsHome, home_caches: T.cheminsHome,
    isolation: T.bool, lecture_interdite: T.cheminsLecture, reseau_autorise: T.hotes, docker: T.docker, limites: T.limites,
    variables: T.variablesVerif,
    // R3 : la liste blanche des ports de la boucle locale ; absente, la boucle reste ouverte (décision du 20 déc. 2026).
    ports_locaux: (v) => Array.isArray(v) && v.every((x) => Number.isInteger(x) && x > 0 && x < 65536),
    sockets_locales: T.cheminsLecture,
    /* L'épreuve du vérificateur : `false` l'interdit quel que soit le réglage du poste (absente, le poste décide), et
       `epreuve_en_place: false` interdit celle qui tourne dans le dossier de travail d'un vérificateur « in place ». */
    epreuve: T.bool, epreuve_en_place: T.bool,
  },
  pipelines: { actifs: T.bool },
  partage: {
    actif: T.bool, categories: T.listeTextes, depot_impose: T.url,
    secrets: T.secrets, motifs: T.motifs, tracer_poste: T.bool, branche_protegee: T.bool, signature: T.signature,
  },
  /* P7 : port imposé, rotation du jeton local, limites de débit, et ce que fait un hôte sortant hors de
     `forges.hotes_autorises` (`signaler` par défaut : écart et audit ; `refuser` : coupé avant toute connexion). */
  reseau: {
    exposition: T.bool,
    port: (v) => Number.isInteger(v) && v > 0 && v < 65536,
    rotation_jeton_minutes: (v) => Number.isInteger(v) && v >= 5,
    debit: (v) => estObjet(v) && Object.entries(v).every(([k, x]) => ['ecritures_minute', 'lancements_minute', 'flux_sse'].includes(k)
      && Number.isInteger(x) && x > 0),
    connexions: (v) => v === 'signaler' || v === 'refuser',
  },
  /* R7 : `obligatoire` — sans destination, ou SIEM muet au-delà de `retard_max_minutes`, le poste est en ÉCART de
     conformité (décision du 20 déc. 2026 : jamais un blocage). */
  audit: { obligatoire: T.bool, retard_max_minutes: (v) => Number.isInteger(v) && v >= 1, bloquer_si_retard: T.bool,
    destination: T.destination, retention_jours: T.entier, entete: (v) => typeof v === 'string' && /^[\w-]+:\s*\S/.test(v),
    ca: (v) => typeof v === 'string' && /-----BEGIN CERTIFICATE-----/.test(v) },
  retention: { historique_jours: T.entier, mr_jours: T.entier, categories: T.joursCategories },
  secrets: { coffre_obligatoire: T.bool, expiration_obligatoire: T.bool },
  mises_a_jour: { autorisees: T.bool },
  /* B4 : la version minimale de Mergerie lui-même et les empreintes admises de son code (`mergerie empreinte`). Hors
     d'elles, un écart — jamais un blocage (décision du 21 déc. 2026). */
  installation: {
    version_min: (v) => typeof v === 'string' && /^\d+\.\d+\.\d+/.test(v),
    empreintes: (v) => Array.isArray(v) && v.length > 0 && v.every((h) => /^[0-9a-f]{64}$/i.test(String(h))),
  },
  forges: { hotes_autorises: T.listeTextes },
};
const OBLIGATOIRES = ['version', 'expire_le'];

function valider(doc) {
  const erreurs = [];
  if (!estObjet(doc)) return [require('./i18n').t('err.politique.doc-objet')];
  for (const k of OBLIGATOIRES) if (!(k in doc)) erreurs.push(`champ obligatoire absent : ${k}`);
  for (const [k, v] of Object.entries(doc)) {
    const regle = SCHEMA[k];
    if (!regle) { erreurs.push(`champ inconnu : ${k}`); continue; }
    if (typeof regle === 'function') { if (!regle(v)) erreurs.push(`valeur invalide : ${k}`); continue; }
    if (!estObjet(v)) { erreurs.push(require('./i18n').t('err.politique.cle-objet', { k })); continue; }
    for (const [sk, sv] of Object.entries(v)) {
      if (!regle[sk]) erreurs.push(`champ inconnu : ${k}.${sk}`);
      else if (!regle[sk](sv)) erreurs.push(`valeur invalide : ${k}.${sk}`);
    }
  }
  return erreurs;
}

/* ---------------------------------------------------------------- intégrité */

/* Le propriétaire : root, et personne d'autre ne peut écrire (ni le groupe ni les autres), pour
   le fichier, sa signature, la clé et le dossier qui les contient. Pur : reçoit des `fs.Stats`,
   pour qu'un test le vérifie sans fichier appartenant à root. */
function proprietaireSur(stats) {
  return stats.every((s) => s && s.uid === 0 && (s.mode & 0o022) === 0);
}

const cleDe = (dossier) => path.join(dossier, 'mergerie-policy.pub');

/* ---------------------------------------------------------------- R6 : les ACL

   Le propriétaire root et les bits de mode ne disent pas tout : une ACL étendue peut donner l'écriture à un
   utilisateur ordinaire sur un fichier `root 0644`. Sous Windows, `uid` vaut toujours 0 : seules les ACL NTFS
   parlent. Chaque lecteur rend la liste des entrées qui laissent ÉCRIRE un compte qui n'est pas administrateur ;
   un outil absent ou illisible vaut refus (fail-closed). Lus à chaque relecture, comme le reste. */
const DROITS_ECRITURE_MAC = /\b(write|append|delete|add_file|add_subdirectory|delete_child|writeattr|writeextattr|writesecurity|chown)\b/;
const ADMINS_MAC = new Set(['user:root', 'group:wheel', 'group:admin']);
/** macOS, sortie de `ls -led` : les entrées `allow` qui donnent l'écriture à un autre que root, wheel ou admin. */
function aclMac(sortie) {
  const out = [];
  for (const l of String(sortie || '').split('\n')) {
    const m = /^\s*\d+:\s+(user|group):(\S+)\s+(?:inherited\s+)?(allow|deny)\s+(.+)$/.exec(l);
    if (!m || m[3] !== 'allow') continue;
    if (!ADMINS_MAC.has(`${m[1]}:${m[2]}`) && DROITS_ECRITURE_MAC.test(m[4])) out.push(`${m[1]}:${m[2]}`);
  }
  return out;
}
/** Linux, sortie de `getfacl -c` : les entrées NOMMÉES (utilisateur ou groupe) qui écrivent, masque compris. */
function aclLinux(sortie) {
  const lignes = String(sortie || '').split('\n').map((l) => l.replace(/#.*$/, '').trim()).filter(Boolean);
  const out = [];
  /* Les entrées d'accès sous leur masque ; les entrées PAR DÉFAUT (héritées par ce qui sera créé dans le dossier —
     une politique remplacée demain) sous le leur (revue n°2, P1.1). */
  for (const prefixe of ['', 'default:']) {
    const masque = lignes.map((l) => new RegExp(`^${prefixe}mask::([rwx-]{3})`).exec(l)).find(Boolean);
    if (masque && masque[1][1] !== 'w') continue;
    for (const l of lignes) {
      const m = new RegExp(`^${prefixe}(user|group):([^:]+):([rwx-]{3})`).exec(l);
      if (m && m[3][1] === 'w' && m[2] !== 'root') out.push(`${prefixe}${m[1]}:${m[2]}`);
    }
  }
  return out;
}
/* Windows : SYSTEM, Administrateurs, TrustedInstaller — par SID, jamais par nom (les noms sont traduits). */
const ADMINS_WIN = new Set(['S-1-5-18', 'S-1-5-32-544', 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464', 'S-1-3-0']);
// WriteData, AppendData, WriteEA, DeleteChild, WriteAttributes, Delete, WRITE_DAC, WRITE_OWNER, GENERIC_ALL, GENERIC_WRITE.
const ECRITURE_WIN = 0x2 | 0x4 | 0x10 | 0x40 | 0x100 | 0x10000 | 0x40000 | 0x80000 | 0x10000000 | 0x40000000;
/** Windows, lignes `PROPRIETAIRE|<sid>` puis `<sid>|Allow|<droits>` : propriétaire non admin, ou un non-admin qui écrit. */
function aclWindows(sortie) {
  const out = [];
  let proprietaire = null;
  for (const l of String(sortie || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean)) {
    const p = l.split('|');
    if (p[0] === 'PROPRIETAIRE') { proprietaire = p[1]; continue; }
    if (p.length < 3 || p[1] !== 'Allow') continue;
    if (!ADMINS_WIN.has(p[0]) && (Number(p[2]) & ECRITURE_WIN)) out.push(p[0]);
  }
  if (!proprietaire) return ['proprietaire-illisible'];
  if (!ADMINS_WIN.has(proprietaire)) out.push(`proprietaire:${proprietaire}`);
  return out;
}
/** Les comptes non administrateurs qui peuvent écrire `p` (vide : sûr). Fail-closed : un outil qui échoue rend un refus. */
function ecrituresTierces(p) {
  const lancer = (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8', timeout: 15000, windowsHide: true });
  if (process.platform === 'darwin') {
    const r = lancer('/bin/ls', ['-led', p]);
    return r.status === 0 ? aclMac(r.stdout) : ['acl-illisible'];
  }
  if (process.platform === 'win32') {
    const lp = String(p).replace(/'/g, "''");
    const script = `$a = Get-Acl -LiteralPath '${lp}'; 'PROPRIETAIRE|' + (New-Object Security.Principal.NTAccount($a.Owner)).Translate([Security.Principal.SecurityIdentifier]).Value; `
      + "$a.Access | ForEach-Object { $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value + '|' + $_.AccessControlType + '|' + [int]$_.FileSystemRights }";
    const r = lancer('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]);
    return r.status === 0 ? aclWindows(r.stdout) : ['acl-illisible'];
  }
  // Linux : une ACL étendue se voit au `+` de `ls -ld` ; sans elle, les bits de mode suffisent (déjà contrôlés).
  const l = lancer('ls', ['-ld', p]);
  if (l.status !== 0) return ['acl-illisible'];
  if (!/^\S{10}\+/.test(String(l.stdout))) return [];
  const g = lancer('getfacl', ['-c', '--absolute-names', p]);
  return g.status === 0 ? aclLinux(g.stdout) : ['acl-illisible'];
}

/* UN POSTE ADMINISTRÉ SE RECONNAÎT À SA CLÉ (retours RSSI, R5) : la DSI y a déposé `mergerie-policy.pub` dans le
   dossier système. Si la politique en disparaît ensuite (retirée, renommée, perdue à une mise à jour), le poste ne
   revient pas en silence au fonctionnement standard : mode restreint, raison `absente`. Un poste jamais administré
   n'a pas ce dossier : inchangé. La variable `MERGERIE_SECURITY_POLICY` (que l'utilisateur contrôle) n'est plus la
   seule à pouvoir l'exiger. */
function administreParDossier(dossier) {
  try { return fs.existsSync(cleDe(dossier)); } catch { return false; }
}

function lireFichier(fichier, { systeme }) {
  const dossier = path.dirname(fichier);
  const sig = `${fichier}.sig`;
  const cle = cleDe(dossier);
  /* SOUS WINDOWS, `fs.stat().uid` vaut toujours 0 : le propriétaire et les droits se lisent dans les ACL NTFS
     (PowerShell `Get-Acl`, par SID). */
  if (systeme && process.platform === 'win32') {
    /* R6 : sous Windows, les ACL NTFS — propriétaire administrateur, et aucun compte ordinaire ne peut écrire le
       fichier, la signature, la clé ou le dossier. Avant R6, rien n'était vérifié (à la charge de la DSI). */
    for (const p of [fichier, sig, cle, dossier]) {
      if (!fs.existsSync(p)) continue;
      const tiers = ecrituresTierces(p);
      if (tiers.length) return { erreur: 'proprietaire', detail: tiers.map((x) => `${path.basename(p)} : ${x}`) };
    }
  }
  if (systeme && process.platform !== 'win32') {
    /* FAIL-CLOSED : un fichier absent est refusé plus bas (signature, clé illisibles) ; tout autre échec
       de lecture des droits refuse la politique plutôt que de sauter le contrôle. */
    const stats = [];
    for (const p of [fichier, sig, cle, dossier]) {
      try { stats.push(fs.statSync(p)); } catch (e) { if (e.code !== 'ENOENT') return { erreur: 'proprietaire' }; }
    }
    if (!proprietaireSur(stats)) return { erreur: 'proprietaire' };
    // R6 : root et 0644 ne suffisent pas — une ACL étendue peut donner l'écriture à un utilisateur ordinaire.
    for (const p of [fichier, sig, cle, dossier]) {
      if (!fs.existsSync(p)) continue;
      const tiers = ecrituresTierces(p);
      if (tiers.length) return { erreur: 'proprietaire', detail: tiers.map((x) => `${path.basename(p)} : ${x}`) };
    }
  }
  let brut;
  try { brut = fs.readFileSync(fichier); } catch { return { erreur: 'illisible' }; }
  let signature;
  let clePublique;
  try { signature = Buffer.from(fs.readFileSync(sig, 'utf8').trim(), 'base64'); } catch { return { erreur: 'signature' }; }
  try { clePublique = crypto.createPublicKey(fs.readFileSync(cle, 'utf8')); } catch { return { erreur: 'cle' }; }
  let ok = false;
  try { ok = crypto.verify(null, brut, clePublique, signature); } catch { ok = false; }
  if (!ok) return { erreur: 'signature' };
  let doc;
  try { doc = JSON.parse(brut.toString('utf8')); } catch { return { erreur: 'schema', detail: ['JSON illisible'] }; }
  const erreurs = valider(doc);
  if (erreurs.length) return { erreur: 'schema', detail: erreurs };
  return { doc, empreinte: crypto.createHash('sha256').update(brut).digest('hex') };
}

/* ---------------------------------------------------------------- état */

let courant = { etat: 'absente', raison: null, detail: [], doc: null, origine: null, chemin: null, empreinte: null, lu_le: null };
const abonnes = [];
let minuterie = null;
let derniereAlerte = '';

function calculer(maintenant = new Date(), { dossierSysteme = DOSSIER_SYSTEME } = {}) {
  const base = { detail: [], doc: null, origine: null, chemin: null, empreinte: null, lu_le: maintenant.toISOString() };
  let fichier = null;
  let systeme = false;
  const fichierSysteme = path.join(dossierSysteme, NOM);
  /* Un poste ADMINISTRÉ (la clé de la DSI dans le dossier système) ne suit jamais la variable : sinon, la politique
     système retirée, un utilisateur sortirait du mode restreint avec un fichier signé par sa propre clé. */
  const administre = administreParDossier(dossierSysteme);
  if (fs.existsSync(fichierSysteme)) { fichier = fichierSysteme; systeme = true; }
  /* Exigée, la politique ne peut venir que du dossier système : sinon n'importe qui satisferait l'exigence
     avec un fichier et une clé à lui. */
  else if (FICHIER_VARIABLE && !EXIGEE && !administre) fichier = FICHIER_VARIABLE;
  /* Le fichier désigné par la variable et absent vaut « pas de politique » : c'est ainsi qu'un
     test la retire. Seule l'exigence (`MERGERIE_SECURITY_POLICY=managed`) rend l'absence fatale. */
  if (!fichier || (!systeme && !fs.existsSync(fichier))) {
    if (EXIGEE || administre) return { ...base, etat: 'restreint', raison: 'absente', chemin: fichier || fichierSysteme };
    return { ...base, etat: 'absente', raison: null };
  }
  const origine = systeme ? 'systeme' : 'variable';
  const lu = lireFichier(fichier, { systeme });
  if (lu.erreur) return { ...base, etat: 'restreint', raison: lu.erreur, detail: lu.detail || [], origine, chemin: fichier };
  if (Date.parse(lu.doc.expire_le) <= maintenant.getTime()) {
    return { ...base, etat: 'restreint', raison: 'expiree', doc: lu.doc, origine, chemin: fichier, empreinte: lu.empreinte };
  }
  return { ...base, etat: 'appliquee', raison: null, doc: lu.doc, origine, chemin: fichier, empreinte: lu.empreinte };
}

/* Qui garantit que l'utilisateur ne peut pas modifier le fichier : Mergerie (propriétaire et ACL vérifiés, sur les
   trois systèmes depuis R6), ou personne (`MERGERIE_POLICY_FILE`, réservée aux tests). */
// eslint-disable-next-line no-unused-vars
const droitsDe = (origine, plateforme = process.platform) => (origine === 'variable' ? 'dispense' : 'verifies');

const cle = (e) => `${e.etat}|${e.raison || ''}|${e.empreinte || ''}`;

/* L'ÉTAT DES FICHIERS (revue n°2, P0.5) : inode, taille, dates de contenu et de métadonnées (une ACL changée touche
   `ctime`) de la politique, de sa signature, de la clé et du dossier. Une relecture complète coûte (signature, ACL par
   commande externe) ; un `stat` non : `aJour` relit dès que l'un d'eux bouge, AVANT chaque lancement. */
let empreinteFs = null;
function empreinteFichiers() {
  const f = fs.existsSync(FICHIER_SYSTEME) ? FICHIER_SYSTEME : (FICHIER_VARIABLE || FICHIER_SYSTEME);
  return [f, `${f}.sig`, cleDe(path.dirname(f)), path.dirname(f)].map((p) => {
    try { const s = fs.statSync(p); return `${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`; } catch { return '-'; }
  }).join('|');
}
/** Avant un lancement : la politique EN VIGUEUR, jamais celle d'il y a une minute. Rend l'état. */
function aJour(maintenant = new Date()) {
  const expiree = courant.etat === 'appliquee' && courant.doc && Date.parse(courant.doc.expire_le) <= maintenant.getTime();
  if (expiree || empreinteFichiers() !== empreinteFs) return relire(maintenant);
  return etat();
}

/** Relit et vérifie le fichier ; prévient les abonnés si l'état a changé. Rend l'état. */
function relire(maintenant = new Date()) {
  const avant = courant;
  empreinteFs = empreinteFichiers();
  courant = calculer(maintenant);
  if (cle(avant) !== cle(courant)) {
    for (const fn of abonnes) { try { fn(etat(), resume(avant)); } catch (e) { console.log(`[politique] ${e.message}`); } }
    events.emit('politique.changement', { avant: resume(avant), apres: resume(courant) }).catch(() => {});
  }
  alerterExpiration(maintenant);
  return etat();
}

function joursRestants(maintenant = new Date()) {
  if (!courant.doc || courant.etat !== 'appliquee') return null;
  return Math.max(0, Math.ceil((Date.parse(courant.doc.expire_le) - maintenant.getTime()) / JOUR_MS));
}

/* Une fois par jour au plus, tant qu'on est à J-14 ou moins : la DSI le voit avant que le parc
   ne bascule d'un coup. */
function alerterExpiration(maintenant) {
  const j = joursRestants(maintenant);
  if (j == null || j > JOURS_ALERTE) return;
  const jour = maintenant.toISOString().slice(0, 10);
  if (derniereAlerte === jour) return;
  derniereAlerte = jour;
  events.emit('politique.expiration_proche', { version: courant.doc.version, expire_le: courant.doc.expire_le, jours: j }).catch(() => {});
}

function resume(e = courant) {
  return { etat: e.etat, raison: e.raison, version: e.doc ? e.doc.version : null, origine: e.origine };
}

/** L'état courant, sérialisable (route `GET /api/politique`, audit). */
function etat(maintenant = new Date()) {
  const j = joursRestants(maintenant);
  return {
    etat: courant.etat,
    raison: courant.raison,
    detail: courant.detail,
    version: courant.doc ? courant.doc.version : null,
    organisation: courant.doc ? courant.doc.organisation || null : null,
    expire_le: courant.doc ? courant.doc.expire_le : null,
    jours_restants: j,
    expiration_proche: j != null && j <= JOURS_ALERTE,
    origine: courant.origine,
    droits: courant.origine ? droitsDe(courant.origine) : null,
    chemin: courant.chemin,
    lu_le: courant.lu_le,
    parametres: courant.etat === 'appliquee' ? courant.doc : null,
  };
}

const appliquee = () => courant.etat === 'appliquee';
/** L'identité de la politique en vigueur (état, raison, empreinte du fichier) : deux valeurs égales = la même règle. */
const enVigueur = () => cle(courant);
/* LES PLUGINS SONT COUPÉS dès qu'une politique est présente ou exigée, QUEL QUE SOIT SON ÉTAT, sauf si elle dit
   explicitement `plugins.actifs: true`. En mode restreint, ce paramètre ne peut pas être lu : couper est la seule
   réponse sûre — un poste dont la signature est cassée n'exécute pas du code que la DSI a peut-être interdit. */
const pluginsCoupes = () => courant.etat !== 'absente'
  && !(courant.etat === 'appliquee' && courant.doc.plugins && courant.doc.plugins.actifs === true);
const restreint = () => courant.etat === 'restreint';
/* PIPELINES COUPÉS PAR LA POLITIQUE (R5) : `pipelines.actifs: false` ne coupe pas que les déclencheurs (le réglage
   superposé) — aucun pipeline ne se crée, ne s'importe, ne se lance ni n'avance, même à la main ou par l'API. */
/* Revue n°2 (P1.4) : en mode RESTREINT aussi (politique invalide, expirée, retirée d'un poste administré) — une
   politique cassée ne rouvre jamais l'automatisation. */
const pipelinesCoupes = () => courant.etat === 'restreint'
  || (appliquee() && !!courant.doc.pipelines && courant.doc.pipelines.actifs === false);
/* LE MODE SÉCURISÉ IMPOSÉ (P1) : tout ce qui suit sur l'agent ne joue que là. Sans politique, ou sous une
   politique qui ne dit rien de `agents.mode`, rien ne change. */
/** La liste des options interdites en vigueur : celle de la politique, sinon le défaut sous mode sécurisé. */
const argsInterdits = () => {
  const a = courant.etat === 'appliquee' && courant.doc.agents;
  if (a && a.args_interdits) return a.args_interdits;
  return agentsSecurises() ? modelarge.ARGS_INTERDITS_DEFAUT : [];
};
/** Un paramètre de la section `agents` (P2), ou `undefined` sans politique appliquée. */
const agents = () => (courant.etat === 'appliquee' && courant.doc.agents) || {};
const agentsSecurises = () => courant.etat === 'appliquee' && !!(courant.doc.agents && courant.doc.agents.mode === 'secure');
/** Pas de politique, ou une politique valide : ce qui n'a besoin que de « pas restreint ». */
const valide = () => !restreint();
/** La politique en vigueur (objet du fichier), ou `null`. */
const doc = () => (appliquee() ? courant.doc : null);
/* P4 : `verificateurs.automatiques: false` coupe aussi les VÉRIFICATIONS parties seules (découverte d'une MR,
   rapport périmé, pipeline à déclencheur automatique) — pas seulement les reviews. */
const verifsAutoInterdites = () => {
  if (courant.etat === 'restreint') return true;   // revue n°2 : rien ne part seul sous une politique cassée
  const d = doc();
  return !!(d && d.verificateurs && d.verificateurs.automatiques === false);
};
const parametre = (section, champ) => {
  const d = doc();
  return d && d[section] && champ in d[section] ? d[section][champ] : undefined;
};

function surChangement(fn) { abonnes.push(fn); return () => { const i = abonnes.indexOf(fn); if (i >= 0) abonnes.splice(i, 1); }; }

function demarrerRelecture() {
  arreterRelecture();
  minuterie = setInterval(() => relire(), RELECTURE_MS);
  // Sinon le minuteur garde le processus en vie, et un fichier de test ne rend jamais la main.
  if (minuterie.unref) minuterie.unref();
}
function arreterRelecture() { if (minuterie) clearInterval(minuterie); minuterie = null; }

/* ---------------------------------------------------------------- règles sur la configuration */

/* LES CHAMPS À VALEUR IMPOSÉE UNIQUE : la politique les recouvre à la lecture. Un paramètre qui
   AUTORISE (`pipelines.actifs: true`) n'impose rien : l'utilisateur garde son choix. */
function imposes() {
  const d = doc();
  if (!d) return {};
  const out = {};
  if (d.agents && d.agents.mode === 'secure') out.agent_mode = 'secure';
  if (d.pipelines && d.pipelines.actifs === false) out.pipelines_enabled = '0';
  if (d.verificateurs && d.verificateurs.automatiques === false) {
    out.auto_review_new = '0';
    out.auto_rereview_stale = '0';
  }
  if (d.verificateurs && d.verificateurs.epreuve === false) out.probe_enabled = '0';
  if (d.verificateurs && d.verificateurs.epreuve_en_place === false) out.probe_in_place_enabled = '0';
  if (d.retention && Number.isInteger(d.retention.historique_jours)) out.retention_days = d.retention.historique_jours;
  if (d.retention && Number.isInteger(d.retention.mr_jours)) out.mr_retention_days = d.retention.mr_jours;
  return out;
}

/** La configuration recouverte par les valeurs imposées. Ne modifie pas son argument. */
function superposer(cfg) {
  const i = imposes();
  /* `agent_write_mode = 'large'` est un yolo déguisé (`extra` passe sans filtre) : sous mode sécurisé
     imposé, il se lit `allowlist`, le mode le plus proche — jamais `sandbox`, qui couperait le réseau d'un
     poste qui en a besoin. Une règle, pas une valeur imposée : `sandbox` reste au choix. */
  if (agentsSecurises() && cfg && cfg.agent_write_mode === 'large') i.agent_write_mode = 'allowlist';
  return Object.keys(i).length ? { ...cfg, ...i } : cfg;
}

const normaliserUrl = (v) => String(v || '').trim().replace(/\/+$/, '').replace(/\.git$/i, '').toLowerCase();
function hoteDe(v) {
  const s = String(v || '').trim();
  if (!s) return '';
  try { return new URL(s).hostname.toLowerCase(); } catch { /* forme scp : git@hote:chemin */ }
  const m = /^[^@\s]+@([^:\s]+):/.exec(s);
  return m ? m[1].toLowerCase() : '';
}
const CHAMPS_URL = ['gitlab_url', 'github_url', 'jira_url', 'confluence_url'];

/* LES CHAMPS À RÈGLE : la politique n'y impose pas une valeur, elle en interdit certaines. La
   valeur de la base reste, et n'est refusée qu'à l'écriture d'une valeur NOUVELLE contraire. */
function violation(champ, valeur) {
  const d = doc();
  if (!d) return null;
  const v = String(valeur == null ? '' : valeur);
  if (champ === 'agent_backend') {
    const liste = d.agents && d.agents.backends_autorises;
    if (liste && v && v !== 'auto' && !liste.includes(v)) return 'backend';
  }
  if (champ === 'agent_args') {
    const jetons = v.split(/\s+/).filter(Boolean);
    if (jetons.includes('--') || modelarge.argsInterditsDans(jetons, argsInterdits()).length) return 'argument';
    const autorises = d.agents && d.agents.args_autorises;
    if (autorises && modelarge.optionsHorsListe(jetons, autorises).length) return 'argument-non-autorise';
    if (agentsSecurises() && modelarge.modeLargeDans(jetons, '').length) return 'mode-large';
  }
  if (agentsSecurises()) {
    if (champ === 'agent_write_mode' && v === 'large') return 'mode-large';
    if (champ === 'agent_write_allow' && modelarge.jokersTropLarges(modelarge.entreesListe(v)).length) return 'joker';
    const commandes = d.agents && d.agents.commandes_autorisees;
    if (champ === 'agent_write_allow' && commandes && modelarge.commandesHorsListe(modelarge.entreesListe(v), commandes).length) return 'commande-non-autorisee';
    if (champ === 'agent_env' && modelarge.variablesLarges(modelarge.envDeTexte(v)).length) return 'variable-large';
  }
  if (CHAMPS_URL.includes(champ)) {
    const hotes = d.forges && d.forges.hotes_autorises;
    if (hotes && v.trim() && !hotes.map((h) => h.toLowerCase()).includes(hoteDe(v))) return 'hote';
  }
  if (champ === 'data_repo_url') {
    const impose = d.partage && d.partage.depot_impose;
    if (impose && v.trim() && normaliserUrl(v) !== normaliserUrl(impose)) return 'depot';
  }
  return null;
}
const CHAMPS_A_REGLE = ['agent_backend', 'agent_args', 'agent_write_mode', 'agent_write_allow', 'agent_env', ...CHAMPS_URL, 'data_repo_url'];

/**
 * Le contrôle d'une écriture de configuration. `patch` : ce qui est reçu ; `avant` : la
 * configuration BRUTE (sans la politique). Rend le patch à écrire — les champs reçus avec la
 * valeur imposée en sont RETIRÉS, pour qu'elle ne finisse jamais en base — et les refus.
 */
function contraindre(patch, avant) {
  const i = imposes();
  const net = { ...patch };
  const refus = [];
  if (!appliquee()) return { patch: net, refus };
  for (const [champ, valeur] of Object.entries(i)) {
    if (!(champ in net) || net[champ] == null) continue;
    if (String(net[champ]) === String(valeur)) delete net[champ];
    else refus.push({ champ, raison: 'impose', impose: String(valeur) });
  }
  /* Le formulaire renvoie ce qu'il affiche : `allowlist` superposé sur un `large` de la base. L'écrire
     perdrait `large` au retrait de la politique — on le retire du patch, comme une valeur imposée. */
  if (agentsSecurises() && avant && avant.agent_write_mode === 'large' && net.agent_write_mode === 'allowlist') delete net.agent_write_mode;
  for (const champ of CHAMPS_A_REGLE) {
    if (!(champ in net) || net[champ] == null) continue;
    const ancien = String(avant && avant[champ] != null ? avant[champ] : '');
    if (String(net[champ]).trim() === ancien.trim()) continue;   // inchangé : un écart déjà là, pas une écriture
    const r = violation(champ, net[champ]);
    if (r) refus.push({ champ, raison: r });
  }
  return { patch: net, refus };
}

/** Les écarts entre la configuration brute et la politique, pour l'écran et le journal. */
function ecarts(brute) {
  if (!appliquee()) return [];
  const out = [];
  for (const [champ, valeur] of Object.entries(imposes())) {
    if (String(brute[champ] == null ? '' : brute[champ]) !== String(valeur)) {
      out.push({ champ, base: String(brute[champ] == null ? '' : brute[champ]), impose: String(valeur) });
    }
  }
  for (const champ of CHAMPS_A_REGLE) {
    const r = violation(champ, brute[champ]);
    if (r) out.push({ champ, base: String(brute[champ] == null ? '' : brute[champ]), regle: r });
  }
  return out;
}

/** Signaler un refus : le bus le porte jusqu'à l'audit (P6). */
function signalerRefus(quoi, detail = {}) {
  events.emit('politique.refus', { quoi, version: doc() ? doc().version : null, ...detail }).catch(() => {});
}

// Le premier état, lu au chargement : tout module qui le consulte voit déjà la bonne réponse.
courant = calculer();

module.exports = {
  NOM, FICHIER_SYSTEME, FICHIER_VARIABLE, EXIGEE, RELECTURE_MS, JOURS_ALERTE,
  relire, aJour, etat, appliquee, enVigueur, restreint, valide, pluginsCoupes, pipelinesCoupes, agentsSecurises, argsInterdits, agents, doc, parametre, surChangement, verifsAutoInterdites,
  demarrerRelecture, arreterRelecture,
  imposes, superposer, contraindre, violation, ecarts, signalerRefus, normaliserUrl, hoteDe,
  // exposés pour les tests unitaires
  valider, proprietaireSur, droitsDe, SCHEMA, administreParDossier, calculer, aclMac, aclLinux, aclWindows, ecrituresTierces,
};
