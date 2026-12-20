'use strict';
/* LES GARDES GIT DU DÉPÔT PARTAGÉ (secu_action_plan.md, P5) : traçabilité, signature, branche protégée, réécriture
 * annoncée. `datasync.js` les appelle avec SON `git` (durci, sur le dossier partagé) : ce module ne lance rien seul.
 * Sans les clés de la politique, chaque garde répond « rien à faire ».
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const politique = require('../core/politique');
const events = require('../core/events');
const { DATA_DIR } = require('../core/paths');
const { etat } = require('./localstate');

const TRAILER_POSTE = 'Mergerie-Poste';

/* Un identifiant OPAQUE du poste : le dépôt ne doit porter ni nom de machine ni chemin (règle du store). */
function posteOpaque() {
  let qui = '';
  try { qui = os.userInfo().username; } catch { /* sans compte nommé */ }
  return crypto.createHash('sha256').update(`${os.hostname()}\0${qui}\0${DATA_DIR}`).digest('hex').slice(0, 16);
}

const signature = () => politique.parametre('partage', 'signature') || null;

/** Les arguments à ajouter à `git commit` : le poste en trailer, la signature exigée. */
function argsCommit() {
  const a = [];
  if (signature()) a.push('-S');
  if (politique.parametre('partage', 'tracer_poste') === true) a.push('--trailer', `${TRAILER_POSTE}: ${posteOpaque()}`);
  return a;
}
/** Les options à placer AVANT la sous-commande, pour qu'un rebase re-signe les commits qu'il rejoue. */
const optionsSignature = () => (signature() ? ['-c', 'commit.gpgsign=true'] : []);

/**
 * L'import se trace : qui a écrit, quand, depuis quel poste (s'il est dit). Un événement par import, que l'audit
 * (P6) reprend ; rien n'est écrit dans le dépôt.
 * @param {(args: string[]) => Promise<string>} git @param {string} avant @param {string} apres @param {number} n
 */
async function journaliserImport(git, avant, apres, n) {
  if (!politique.appliquee() || !avant || !apres || avant === apres) return null;
  let brut = '';
  try {
    brut = await git(['log', '--no-merges', '-n', '200', `--format=%H%x09%an%x09%aI%x09%(trailers:key=${TRAILER_POSTE},valueonly,separator=)`, `${avant}..${apres}`]);
  } catch { return null; }
  const commits = brut.split('\n').filter(Boolean).map((l) => {
    const [sha, auteur, date, poste] = l.split('\t');
    return { sha, auteur, date, poste: (poste || '').trim() || null };
  });
  const detail = { de: avant, a: apres, fichiers: n, commits };
  events.emit('partage.import', detail).catch(() => {});
  return detail;
}

/* ---------- Signature (lot 3) ---------- */

/* Le fichier `allowed_signers` de git, généré depuis la politique — jamais lu ailleurs. */
function fichierSignataires() {
  const s = signature();
  const p = path.join(DATA_DIR, 'partage-signataires');
  const contenu = `${s.signataires.map((x) => x.trim()).join('\n')}\n`;
  let actuel = null;
  try { actuel = fs.readFileSync(p, 'utf8'); } catch { /* premier passage */ }
  if (actuel !== contenu) fs.writeFileSync(p, contenu, { mode: 0o600 });
  return p;
}

/**
 * Les commits de `cible` postérieurs à `depuis` sont-ils tous signés par une clé de la politique ? Rend `null`
 * (rien à dire), ou `{ raison, sha? }`. Un commit vérifié l'est une fois pour toutes (mémorisé ici).
 * @param {(args: string[], opts?: object) => Promise<string>} git @param {string} cible
 */
async function verifierSignatures(git, cible) {
  const s = signature();
  if (!s) return null;
  try { await git(['cat-file', '-e', `${s.depuis}^{commit}`]); } catch { return { raison: 'depuis-inconnu', sha: s.depuis }; }
  let liste = '';
  const fichier = fichierSignataires();
  const empreinte = crypto.createHash('sha256').update(JSON.stringify(s)).digest('hex').slice(0, 16);
  /* La DERNIÈRE POINTE VÉRIFIÉE (revue) : tout ce qu'elle atteint l'a déjà été, sous cette même politique de signature.
     Sans elle, chaque tour (toutes les 30 s) relisait tout l'historique depuis `depuis`. Réécrite ou ramassée par le
     gc, elle n'existe plus : on repart de `depuis`. */
  const cle = `_pointe:${empreinte}`;
  const pointe = etat.lire('partage_signe', cle, 'sha');
  let tete = null;
  try { tete = String(await git(['rev-parse', `${cible}^{commit}`])).trim(); } catch { /* cible illisible : rev-list le dira */ }
  if (pointe && tete && pointe === tete) return null;
  // TOUS les commits, fusions comprises : une fusion non signée peut porter n'importe quel contenu.
  // Le premier commit vérifié lui-même : `^depuis` l'exclut, et c'est voulu (il est le point de départ connu).
  try { liste = await git(['rev-list', cible, `^${s.depuis}`, ...(pointe ? [`^${pointe}`] : [])]); } catch {
    try { liste = await git(['rev-list', `${s.depuis}..${cible}`]); } catch { return { raison: 'depuis-inconnu', sha: s.depuis }; }
  }
  for (const sha of liste.split('\n').filter(Boolean).reverse()) {
    if (etat.lire('partage_signe', sha, 'par') === empreinte) continue;
    try {
      await git(['-c', 'gpg.format=ssh', '-c', `gpg.ssh.allowedSignersFile=${fichier}`, 'verify-commit', sha]);
    } catch {
      return { raison: 'non-signe', sha };
    }
    etat.ecrire('partage_signe', sha, 'par', empreinte);
  }
  if (tete) etat.ecrire('partage_signe', cle, 'sha', tete);
  return null;
}

/** Ce poste peut-il signer ? `git config user.signingkey` doit exister. */
async function peutSigner(git) {
  if (!signature()) return true;
  try { return !!(await git(['config', '--get', 'user.signingkey'])); } catch { return false; }
}

/* ---------- Réécriture annoncée (lot 3) ---------- */

const MARQUEUR_REECRITURE = '.mergerie-reecriture.json';

/**
 * L'origine a-t-elle été réécrite PAR L'OUTIL D'ADMINISTRATION (`scripts/purge-historique.js`) ? Le dernier commit
 * hydraté n'en est plus un ancêtre, et elle porte un marqueur pas encore appliqué ici. Rend le marqueur, ou `null` :
 * un `push --force` sans marqueur reste un accident, traité comme avant.
 */
async function reecritureAnnoncee(git, cible, hydrate) {
  if (!hydrate) return null;
  try { await git(['merge-base', '--is-ancestor', hydrate, cible]); return null; } catch { /* plus un ancêtre */ }
  let m = null;
  try { m = JSON.parse(await git(['show', `${cible}:${MARQUEUR_REECRITURE}`])); } catch { return null; }
  if (!m || typeof m.id !== 'string' || etat.lire('partage_reecriture', m.id, 'le')) return null;
  return m;
}
const reecritureAppliquee = (id) => etat.ecrire('partage_reecriture', id, 'le', new Date().toISOString());

module.exports = {
  MARQUEUR_REECRITURE, reecritureAnnoncee, reecritureAppliquee,
  TRAILER_POSTE, posteOpaque, argsCommit, optionsSignature, journaliserImport, verifierSignatures, peutSigner, signature,
};
