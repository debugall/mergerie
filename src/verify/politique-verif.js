'use strict';
// @ts-check
/* LES VÉRIFICATEURS SOUS LA POLITIQUE DE L'ORGANISATION (secu_action_plan.md, P4, lot 2).
 *
 * Sans politique, ou sous une politique qui ne pose pas ces clés, rien ici ne joue : un vérificateur se lance
 * exactement comme avant.
 *
 *   — `verificateurs.commandes_autorisees` : `{ "<projet>" | "<groupe>/*" | "*": [empreintes] }`. Posée, une
 *     commande absente de la liste des projets où elle tourne est REFUSÉE, même approuvée sur ce poste.
 *     L'empreinte ne porte que ce qui est commun aux postes : l'argv, la portée (dans chaque dépôt ou une fois)
 *     et les NOMS des variables du vérificateur — ni dossier en place, ni HOME, ni valeur, ni identifiant local
 *     de dépôt. Sinon chaque poste aurait sa propre empreinte.
 *   — `verificateurs.home_jetable` (ou `isolation`) : le HOME jetable, même pour un run lancé à la main.
 *   — `verificateurs.home_fichiers` : fichiers du vrai HOME recopiés dans le jetable, en lecture seule (un
 *     `.npmrc` de registre interne). Ce qu'ils portent est alors à portée du code du dépôt : c'est dit dans le
 *     guide d'administration, qui recommande un jeton de lecture propre aux vérificateurs.
 *   — `verificateurs.home_caches` : des caches PROPRES AUX VÉRIFICATEURS (`<données>/verif-caches/…`), liés dans
 *     le HOME jetable — jamais le vrai `~/.m2` du développeur, qu'une branche pourrait piéger. */
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const politique = require('../core/politique');
const { DATA_DIR } = require('../core/paths');
const { t } = require('../core/i18n');
const { decouperCommande } = require('../core/commande');
const verifierenv = require('./verifierenv');
const { normaliserCommande } = require('./verify');

const CACHES_DIR = path.join(DATA_DIR, 'verif-caches');
const cleProjets = (projets) => ([...new Set(projets || [])].sort().join('+') || '_').replace(/[^\w.+-]+/g, '_').slice(0, 200);
const param = (champ) => politique.parametre('verificateurs', champ);

/** L'empreinte d'une ligne de commande, la même sur tous les postes. */
function empreinteCommande(ligne, verifier) {
  const c = normaliserCommande(ligne);
  const d = decouperCommande(c.command);
  const forme = {
    argv: d.ok ? [d.programme, ...d.args] : [c.command],
    portee: c.scope,
    env: [...verifierenv.noms(verifier)].sort(),
  };
  return crypto.createHash('sha256').update(JSON.stringify(forme)).digest('hex');
}

/** Une clé de `commandes_autorisees` couvre-t-elle ce projet ? `*`, le projet exact, ou `groupe/*`. */
const cleCouvre = (cle, projet) => cle === '*' || cle === projet
  || (cle.endsWith('/*') && String(projet).startsWith(cle.slice(0, -1)));
function autorisees(projet) {
  const liste = param('commandes_autorisees');
  const out = new Set();
  for (const [cle, emp] of Object.entries(liste || {})) if (cleCouvre(cle, projet)) for (const e of emp) out.add(String(e).toLowerCase());
  return out;
}

/**
 * Refuse le run si une de ses commandes manque à la politique. `projets` : les projets du run ; `projetDe(id)` :
 * le projet d'un dépôt (pour une commande globale rattachée à un dépôt).
 * @param {any} verifier @param {any[]} commandes @param {string[]} projets @param {(id: number) => string|null} projetDe
 */
function exigerCommandes(verifier, commandes, projets, projetDe = () => null) {
  if (!param('commandes_autorisees')) return;
  for (const brute of commandes || []) {
    const c = normaliserCommande(brute);
    if (!c || !c.command) continue;
    const emp = empreinteCommande(c, verifier);
    const ou = c.scope === 'global' ? [projetDe(c.repo_id) || projets[0]].filter(Boolean) : projets;
    const manque = ou.find((p) => !autorisees(p).has(emp));
    if (manque === undefined) continue;
    const d = decouperCommande(c.command);
    const chemin = d.ok && path.isAbsolute(d.programme);
    throw Object.assign(new Error(t(chemin ? 'err.politique.verif-commande-chemin' : 'err.politique.verif-commande', {
      cmd: c.command, projet: manque, empreinte: emp,
    })), { code: 'POLITIQUE', status: 403, empreinte: emp });
  }
}

/* ---------------------------------------------------------------- R4 : les variables sensibles

   SOUS TOUTE POLITIQUE APPLIQUÉE (hors politique : rien ne change), une variable du vérificateur est SENSIBLE par
   son NOM (TOKEN, SECRET, PASSWORD, KEY, CREDENTIAL, AUTH…) ou par sa VALEUR (forme de jeton, clé privée, chaîne de
   connexion avec mot de passe, longue chaîne aléatoire). Une sensible est refusée — le run ne part pas, le message
   et l'audit donnent les NOMS, jamais les valeurs — sauf exception déclarée pour CE vérificateur
   (`variables.sensibles_autorisees`), et JAMAIS pour un run parti seul (automatique, pipeline) : personne ne l'a
   lancé en connaissance de cause sur ce code-là. */
const NOM_SENSIBLE = /(^|_)(TOKEN|SECRET|SECRETS|PASSWORD|PASSWD|PASS|PWD|KEY|APIKEY|API_KEY|CREDENTIAL|CREDENTIALS|AUTH|PRIVATE|COOKIE|SESSION|CERT)(_|$)/i;
function sensible(nom, valeur) {
  if (NOM_SENSIBLE.test(String(nom))) return 'nom';
  const scan = require('../core/secrets-scan');
  const v = String(valeur == null ? '' : valeur);
  if (scan.scanner(v).length || scan.entropiques(v).length) return 'valeur';
  return null;
}
/* Revue n°2 (P0.4) : les exceptions EXPIRENT. Passé `exceptions_expirent_le`, aucune ne vaut plus (variables comme
   fichiers) et l'état de conformité le dit ; sans date, elles valent — et c'est un écart (`exceptions-sans-expiration`). */
function exceptionsExpirees(maintenant = Date.now()) {
  const d = (param('variables') || {}).exceptions_expirent_le;
  return !!d && Date.parse(d) <= maintenant;
}
/** Les exceptions de la politique pour ce vérificateur (par nom). */
function exceptionsDe(verifier) {
  const v = param('variables') || {};
  if (exceptionsExpirees()) return new Set();
  const l = (v.sensibles_autorisees || {})[verifier && verifier.name] || [];
  return new Set(l);
}
/**
 * Refuse le run si une variable sensible n'est pas permise. `automatique` : run parti seul (aucune exception).
 * @param {any} verifier @param {{ automatique?: boolean }} [o]
 */
function exigerVariables(verifier, { automatique = false } = {}) {
  if (!politique.appliquee()) return;
  const exceptions = automatique ? new Set() : exceptionsDe(verifier);
  const refus = [];
  /* La liste blanche des NOMS (revue n°2) : posée, une variable absente est refusée, qu'elle ait l'air sensible ou non. */
  const permis = (param('variables') || {}).noms_autorises;
  if (Array.isArray(permis)) {
    const hors = verifierenv.noms(verifier).filter((n) => !permis.includes(n));
    if (hors.length) {
      politique.signalerRefus('verificateur', { motif: 'variable-hors-liste', verificateur: verifier.name, noms: hors });
      throw Object.assign(new Error(t('err.politique.verif-variable-hors-liste', { noms: hors.join(', '), nom: verifier.name })), { code: 'POLITIQUE', status: 403, variables: hors });
    }
  }
  for (const [nom, valeur] of Object.entries(verifierenv.valeurs(verifier))) {
    const pourquoi = sensible(nom, valeur);
    if (pourquoi && !exceptions.has(nom)) refus.push({ nom, pourquoi });
  }
  if (!refus.length) return;
  const noms = refus.map((r) => r.nom).join(', ');
  politique.signalerRefus('verificateur', { motif: 'variable-sensible', verificateur: verifier.name, noms: refus.map((r) => r.nom), automatique });
  throw Object.assign(new Error(t(automatique ? 'err.politique.verif-variable-auto' : 'err.politique.verif-variable', { noms, nom: verifier.name })),
    { code: 'POLITIQUE', status: 403, variables: refus.map((r) => r.nom) });
}
/** Les exceptions en vigueur, pour l'état de conformité : `[{ verificateur, variables }]` et les fichiers. */
function exceptionsSensibles() {
  const v = (politique.appliquee() && param('variables')) || {};
  if (exceptionsExpirees()) return { variables: [], fichiers: [], expirees: true, expirent_le: v.exceptions_expirent_le };
  return {
    expirent_le: v.exceptions_expirent_le || null,
    variables: Object.entries(v.sensibles_autorisees || {}).filter(([, l]) => l.length).map(([verificateur, variables]) => ({ verificateur, variables })),
    fichiers: [...(v.fichiers_sensibles || [])],
  };
}

/** HOME jetable imposé, même à la main ? */
const homeImpose = () => param('home_jetable') === true || param('isolation') === true;

/* Un chemin relatif sous HOME, sans remontée : la politique est signée, mais on ne laisse pas un `..` sortir. */
const relatifSur = (rel) => typeof rel === 'string' && rel.trim() !== '' && !path.isAbsolute(rel)
  && !rel.split(/[\\/]+/).includes('..');

/**
 * Remplit un HOME jetable selon la politique : fichiers recopiés en lecture seule, caches liés.
 * @param {string} home @param {(l: string) => void} noter @param {string[]} [projets] les projets du run
 */
function preparerHome(home, noter = () => {}, projets = [], { automatique = false } = {}) {
  const vrai = os.homedir();
  const copies = [];
  for (const rel of param('home_fichiers') || []) {
    if (!relatifSur(rel)) continue;
    const src = path.join(vrai, rel);
    let st;
    try { st = fs.statSync(src); } catch { continue; }
    if (!st.isFile()) continue;
    /* R4 : un fichier qui porte un secret (un `.npmrc` à `_authToken`) n'est recopié que s'il est déclaré
       (`variables.fichiers_sensibles`) ; sinon il reste dehors, et le journal le dit — sans le contenu. */
    /* Revue n°2 : un fichier sensible déclaré n'est recopié que pour un run lancé À LA MAIN, et tant que les exceptions
       n'ont pas expiré. */
    const declares = new Set(automatique || exceptionsExpirees() ? [] : (((param('variables') || {}).fichiers_sensibles) || []));
    if (!declares.has(rel)) {
      let contenu = '';
      try { contenu = fs.readFileSync(src, 'utf8'); } catch { /* illisible : rien à recopier de toute façon */ }
      const scan = require('../core/secrets-scan');
      if (scan.scanner(contenu).length || /_authToken\s*=\s*\S|_auth\s*=\s*\S|_password\s*=\s*\S|^\s*password\s/m.test(contenu)) {
        noter(t('log.verify.home-fichier-secret', { fichier: rel }));
        politique.signalerRefus('verificateur', { motif: 'fichier-sensible', fichier: rel });
        continue;
      }
    }
    const dst = path.join(home, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    fs.chmodSync(dst, 0o400);
    copies.push(rel);
  }
  // Les noms, jamais le contenu : un `.npmrc` porte un jeton.
  if (copies.length) noter(t('log.verify.home-fichiers', { liste: copies.join(', ') }));
  const caches = [];
  for (const rel of param('home_caches') || []) {
    if (!relatifSur(rel)) continue;
    /* UN CACHE PAR PROJET : partagé, une branche d'un projet y déposerait un artefact que les runs d'un autre
       projet consommeraient. Entre les branches d'un même projet, le cache reste commun — c'est son intérêt, et
       la limite est dite dans le guide d'administration. */
    const dir = path.join(CACHES_DIR, cleProjets(projets), rel.replace(/[\\/]+/g, '__'));
    fs.mkdirSync(dir, { recursive: true });
    const lien = path.join(home, rel);
    fs.mkdirSync(path.dirname(lien), { recursive: true });
    try { fs.symlinkSync(dir, lien, 'dir'); caches.push(rel); } catch { /* déjà là : un fichier recopié du même nom */ }
  }
  if (caches.length) noter(t('log.verify.home-caches', { liste: caches.join(', ') }));
  return { fichiers: copies, caches };
}

module.exports = {
  empreinteCommande, cleCouvre, exigerCommandes, homeImpose, preparerHome, relatifSur, CACHES_DIR,
  sensible, exigerVariables, exceptionsSensibles, exceptionsExpirees, NOM_SENSIBLE,
};
