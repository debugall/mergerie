'use strict';
/* « Dépôt local » → Historique → SQUASHER plusieurs commits de la branche courante en un seul, comme « Squash Commits »
   d'IntelliJ. Mêmes garde-fous que « Supprimer un commit » (`atelier-historique.js`) :
     — des commits de la branche courante, NON POUSSÉS (aucune branche distante connue ne les contient), simples (un
       parent), sans merge au-dessus du plus ancien, et pas le premier commit du dépôt ;
     — le rejeu se fait dans un WORKTREE TEMPORAIRE : le dépôt de l'utilisateur ne passe jamais par un état
       intermédiaire, et un rejeu en conflit ne touche à rien ;
     — la branche est posée sur le résultat par `reset --keep` (le travail en cours reste), avec une sauvegarde que
       « Rétablir » sait défaire.
   Des commits NON VOISINS se regroupent à la place du plus ancien : les commits non choisis qui les séparaient sont
   rejoués après, dans leur ordre (ce que fait IntelliJ). Le commit obtenu garde l'auteur et la date du plus ancien. */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { t } = require('../core/i18n');
const A = require('./atelier');

const SHA_RE = /^[0-9a-f]{7,40}$/;
const CHAINE_MAX = 2000;
const CHOIX_MAX = 200;
const MESSAGE_MAX = 64 * 1024;

const refus = (cle, vars, status = 409) => A.erreur(cle, vars, status);

/* Les commits choisis, validés et rangés du plus ancien au plus récent ; `dessus` = tous les commits depuis le plus
   ancien choisi jusqu'à HEAD, dans l'ordre (ceux à rejouer). */
async function preparer(dir, shas) {
  const liste = [...new Set((Array.isArray(shas) ? shas : []).map(String))];
  if (liste.length < 2) throw refus('err.atelier.squash-two');
  if (liste.length > CHOIX_MAX || liste.some((s) => !SHA_RE.test(s))) throw refus('err.atelier.commit-unknown', null, 404);
  const st = await A.lireStatut(dir);
  if (st.detached) throw A.erreur('err.atelier.detached');
  if (st.operation) throw refus('err.atelier.operation-running');
  const complets = [];
  for (const s of liste) {
    // eslint-disable-next-line no-await-in-loop
    const r = await A.g(dir, ['rev-parse', '--verify', '-q', `${s}^{commit}`]).catch(() => null);
    if (!r) throw refus('err.atelier.commit-unknown', null, 404);
    complets.push(r.stdout.trim());
  }
  const chaine = (await A.g(dir, ['rev-list', '--first-parent', `--max-count=${CHAINE_MAX}`, 'HEAD'])).stdout.split('\n').filter(Boolean).reverse();
  const index = new Map(chaine.map((c, i) => [c, i]));
  for (const c of complets) if (!index.has(c)) throw refus('err.atelier.squash-not-on-branch', { sha: c.slice(0, 7), branch: st.branch });
  const choisis = [...new Set(complets)].sort((a, b) => index.get(a) - index.get(b));
  if (choisis.length < 2) throw refus('err.atelier.squash-two');
  const plusAncien = choisis[0];
  // `origin/HEAD` n'est qu'un alias : on nomme la vraie branche distante.
  for (const c of choisis) {
    // eslint-disable-next-line no-await-in-loop
    const pousse = (await A.g(dir, ['for-each-ref', '--contains', c, '--format=%(refname)', 'refs/remotes'])).stdout
      .split('\n').filter(Boolean).sort((x, y) => x.endsWith('/HEAD') - y.endsWith('/HEAD'))[0];
    if (pousse) throw refus('err.atelier.squash-pushed', { sha: c.slice(0, 7), ref: pousse.replace(/^refs\/remotes\//, '') });
  }
  const parents = (await A.g(dir, ['show', '-s', '--format=%P', plusAncien])).stdout.trim().split(' ').filter(Boolean);
  if (!parents.length) throw refus('err.atelier.squash-root');
  if (parents.length > 1) throw refus('err.atelier.squash-merge');
  if ((await A.g(dir, ['rev-list', '--count', '--merges', `${plusAncien}..HEAD`])).stdout.trim() !== '0') throw refus('err.atelier.squash-merge');
  const dessus = chaine.slice(index.get(plusAncien));
  return { st, choisis, base: parents[0], dessus };
}

const messageDe = async (dir, sha) => (await A.g(dir, ['show', '-s', '--format=%B', sha])).stdout.replace(/\s+$/, '');

/** Ce que le squash va faire, avant de le faire : les commits (du plus ancien au plus récent) avec leur message, le
 *  message proposé (les messages bout à bout, comme git), et combien de commits non choisis seront rejoués après. */
async function apercu(rootId, name, shas) {
  const dir = A.dossier(rootId, name);
  const { choisis, dessus } = await preparer(dir, shas);
  const commits = [];
  for (const sha of choisis) {
    // eslint-disable-next-line no-await-in-loop
    const message = await messageDe(dir, sha);
    commits.push({ sha, court: sha.slice(0, 7), sujet: message.split('\n')[0], message });
  }
  const pris = new Set(choisis);
  return {
    commits,
    message: commits.map((c) => c.message).join('\n\n'),
    rejoues: dessus.filter((c) => !pris.has(c)).length,
    voisins: dessus.slice(0, choisis.length).every((c) => pris.has(c)),
  };
}

async function squasher(rootId, name, { shas, message } = {}) {
  const dir = A.dossier(rootId, name);
  const texte = String(message == null ? '' : message);
  if (!texte.trim()) throw refus('err.atelier.squash-message', null, 400);
  if (texte.length > MESSAGE_MAX) throw refus('err.atelier.squash-message', null, 400);
  return A.verrou(dir, async () => {
    const { st, choisis, base, dessus } = await preparer(dir, shas);
    const pris = new Set(choisis);
    const autres = dessus.filter((c) => !pris.has(c));
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mergerie-squash-'));
    let nouveau;
    const echec = (c, e) => Object.assign(new Error(t('err.atelier.squash-conflict', { sha: c.slice(0, 7), raison: A.raison(e) })), { status: 409 });
    try {
      await A.g(dir, ['worktree', 'add', '-q', '--detach', tmp, base]);
      const [premier, ...suite] = choisis;
      try { await A.g(tmp, ['cherry-pick', '--allow-empty', '--keep-redundant-commits', premier]); } catch (e) { throw echec(premier, e); }
      for (const c of suite) {
        // Plié dans le précédent : appliqué sans commit, puis `--amend` (l'auteur et la date du plus ancien restent).
        try { await A.g(tmp, ['cherry-pick', '--no-commit', c]); } catch (e) { throw echec(c, e); }
        await A.g(tmp, ['commit', '-q', '--amend', '--no-edit', '--allow-empty', '--no-verify']);
      }
      await A.g(tmp, ['commit', '-q', '--amend', '--allow-empty', '--no-verify', '--cleanup=whitespace', '-m', texte]);
      for (const c of autres) {
        try { await A.g(tmp, ['cherry-pick', '--allow-empty', '--keep-redundant-commits', c]); } catch (e) { throw echec(c, e); }
      }
      nouveau = (await A.g(tmp, ['rev-parse', 'HEAD'])).stdout.trim();
    } finally {
      await A.g(tmp, ['cherry-pick', '--abort']).catch(() => {});
      await A.g(dir, ['worktree', 'remove', '--force', tmp]).catch(() => {});
      fs.rmSync(tmp, { recursive: true, force: true });
      await A.g(dir, ['worktree', 'prune']).catch(() => {});
    }
    try { await A.g(dir, ['reset', '-q', '--keep', nouveau]); }
    catch (e) { throw Object.assign(new Error(t('err.atelier.drop-local-changes', { raison: A.raison(e) })), { status: 409 }); }
    const sauvegarde = A.sauvegarder(dir, [], { raison: 'squash', head: st.sha, mode: 'keep' });
    return { ok: true, sauvegarde, sha: nouveau, squashes: choisis.length, rejoues: autres.length };
  });
}

module.exports = { apercu, squasher };
