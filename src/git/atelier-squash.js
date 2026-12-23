'use strict';
/* « Dépôt local » → Historique → SQUASHER plusieurs commits de la branche courante en un seul, comme « Squash Commits »
   d'IntelliJ. Mêmes garde-fous que « Supprimer un commit » (`atelier-historique.js`) :
     — des commits de la branche courante, simples (un parent), sans merge au-dessus du plus ancien, et pas le premier
       commit du dépôt ;
     — des commits DÉJÀ POUSSÉS seulement si l'écran le dit (`pousses`, après l'avertissement) : c'est réécrire un
       historique partagé. Le push forcé qui suit (`forcer`) passe par `--force-with-lease` sur le commit attendu
       (`atelier.pousserForceSansVerrou`), jamais sur la branche par défaut du distant — qui refuse alors le squash de
       ses commits poussés, puisqu'il ne pourrait aboutir. Un push forcé refusé (le distant a bougé) laisse le squash
       fait en local, rétablissable : la réponse le dit ;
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
async function preparer(dir, shas, { pousses = false } = {}) {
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
  // Les branches distantes qui contiennent déjà le plus ancien choisi (`origin/HEAD` n'est qu'un alias : écarté).
  const distantes = (await A.g(dir, ['for-each-ref', '--contains', plusAncien, '--format=%(refname)', 'refs/remotes'])).stdout
    .split('\n').filter((r) => r && !r.endsWith('/HEAD')).map((r) => r.replace(/^refs\/remotes\//, ''));
  const pousseSurDistant = new Set();
  for (const c of choisis) {
    // eslint-disable-next-line no-await-in-loop
    const r = (await A.g(dir, ['for-each-ref', '--count=1', '--contains', c, '--format=%(refname)', 'refs/remotes'])).stdout.trim();
    if (r) pousseSurDistant.add(c);
  }
  // Interroge le distant (branche par défaut) : seulement quand des commits poussés sont en jeu.
  const cible = pousseSurDistant.size ? await A.cibleForcee(dir, st.branch) : null;
  if (pousseSurDistant.size) {
    const c = [...pousseSurDistant][0];
    if (!pousses) throw refus('err.atelier.squash-pushed', { sha: c.slice(0, 7), ref: distantes[0] || '?' });
    if (cible && cible.defaut && distantes.includes(cible.nom)) throw refus('err.atelier.force-default', { ref: cible.nom });
  }
  const parents = (await A.g(dir, ['show', '-s', '--format=%P', plusAncien])).stdout.trim().split(' ').filter(Boolean);
  if (!parents.length) throw refus('err.atelier.squash-root');
  if (parents.length > 1) throw refus('err.atelier.squash-merge');
  if ((await A.g(dir, ['rev-list', '--count', '--merges', `${plusAncien}..HEAD`])).stdout.trim() !== '0') throw refus('err.atelier.squash-merge');
  const dessus = chaine.slice(index.get(plusAncien));
  // Un push forcé n'a de sens que si la branche suivie contient déjà ce qu'on réécrit.
  const aForcer = !!(pousseSurDistant.size && cible && distantes.includes(cible.nom));
  /* EN RETARD : le distant a des commits que la branche locale n'a pas (la lease n'est pas un ancêtre de HEAD). Les
     forcer après le squash les effacerait sans qu'on les ait vus : le push forcé est refusé — tirer d'abord. */
  const retard = aForcer && cible.lease
    ? await A.g(dir, ['merge-base', '--is-ancestor', cible.lease, 'HEAD']).then(() => false, () => true) : false;
  return {
    retard, st, choisis, base: parents[0], dessus, pousses: [...pousseSurDistant], distantes, cible, aForcer };
}

const messageDe = async (dir, sha) => (await A.g(dir, ['show', '-s', '--format=%B', sha])).stdout.replace(/\s+$/, '');

/** Ce que le squash va faire, avant de le faire : les commits (du plus ancien au plus récent) avec leur message, le
 *  message proposé (les messages bout à bout, comme git), et combien de commits non choisis seront rejoués après. */
async function apercu(rootId, name, shas) {
  const dir = A.dossier(rootId, name);
  const { choisis, dessus, pousses, distantes, cible, aForcer, retard } = await preparer(dir, shas, { pousses: true });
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
    // Déjà poussés : combien, où, et le push forcé proposé (sur la branche suivie seulement).
    pousses: pousses.length,
    distantes,
    forcer: aForcer ? { cible: cible.nom, retard, defaut: cible.defaut } : null,
  };
}

async function squasher(rootId, name, { shas, message, pousses = false, forcer = false } = {}) {
  const dir = A.dossier(rootId, name);
  const texte = String(message == null ? '' : message);
  if (!texte.trim()) throw refus('err.atelier.squash-message', null, 400);
  if (texte.length > MESSAGE_MAX) throw refus('err.atelier.squash-message', null, 400);
  return A.verrou(dir, async () => {
    const { st, choisis, base, dessus, cible, aForcer, retard } = await preparer(dir, shas, { pousses });
    // Refusé AVANT de réécrire : un push forcé qui effacerait des commits distants jamais vus ici, ou vers une branche
    // dont on ne sait pas si c'est la branche par défaut du distant.
    if (forcer && aForcer && retard) throw refus('err.atelier.force-behind', { ref: cible.nom });
    if (forcer && aForcer && cible.defaut === null) throw refus('err.atelier.force-default-unknown', { ref: cible.nom });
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
    const fait = { ok: true, sauvegarde, sha: nouveau, squashes: choisis.length, rejoues: autres.length };
    if (!forcer || !aForcer) return fait;
    // La lease est le suivi distant lu AVANT le squash : un distant qui a bougé depuis fait refuser le push.
    try { fait.push = await A.pousserForceSansVerrou(dir, st.branch, cible); }
    catch (e) { fait.push = { ok: false, cible: cible.nom, erreur: e.message }; }
    return fait;
  });
}

module.exports = { apercu, squasher };
