'use strict';
/* « Dépôt local » → les CONFLITS : lire les trois versions d'un fichier en conflit, enregistrer la
   résolution, terminer ou abandonner l'opération en cours, et merger une branche dans la courante.

   Les trois versions viennent de l'index de git, pas des marqueurs `<<<<<<<` du fichier : `:1:`
   l'ancêtre commun, `:2:` la nôtre (gauche), `:3:` la leur (droite). Une version absente veut dire
   « supprimé de ce côté » (ou ajouté des deux côtés, sans ancêtre). Le fusionneur à trois volets
   (public/runtime/fusion-runtime.js) part de là.

   Enregistrer une résolution écrase le fichier de travail : il est SAUVEGARDÉ d'abord, comme
   pour annuler. Abandonner une opération aussi : `merge --abort` jette ce qu'on a résolu. */

const fs = require('node:fs');
const path = require('node:path');
const { t } = require('../core/i18n');
const A = require('./atelier');
const { BRANCHE_RE } = require('./atelier-historique');

// git ne nous ouvre jamais d'éditeur : on ne le verrait pas, et le geste attendrait pour toujours.
const SANS_EDITEUR = { GIT_EDITOR: 'true', GIT_SEQUENCE_EDITOR: 'true' };
const traces = (st) => st.files.filter((f) => f.nature !== 'nouveau');

function enConflit(st, chemin) {
  const [f] = A.choisir(st, [chemin]);
  if (f.nature !== 'conflit') throw A.erreur('err.atelier.not-conflict', { path: f.path }, 409);
  return f;
}

// Les entrées de l'index pour ce chemin : { 1: {mode, sha}, 2: …, 3: … }.
async function etages(dir, chemin) {
  const { stdout } = await A.g(dir, ['ls-files', '-u', '-z', '--', chemin]);
  const out = {};
  for (const e of stdout.split('\0')) {
    const m = /^(\d+) ([0-9a-f]+) ([123])\t/.exec(e);
    if (m) out[m[3]] = { mode: m[1], sha: m[2] };
  }
  return out;
}

/* UN POINTEUR DE SOUS-MODULE (mode 160000) n'est pas un fichier : son SHA désigne un commit du dépôt du
   sous-module, absent de celui-ci — `cat-file` échouait (« could not get object info »). On rend le commit, et son
   sujet quand le sous-module est extrait et le connaît. */
async function pointeur(dir, chemin, e) {
  if (!e) return null;
  let sujet = null;
  try {
    const sous = A.dansLeDepot(dir, chemin);
    if (fs.existsSync(path.join(sous, '.git'))) sujet = (await A.g(sous, ['log', '-1', '--format=%s', e.sha, '--'])).stdout.trim() || null;
  } catch { /* commit pas encore récupéré dans le sous-module */ }
  return { sha: e.sha, sujet };
}

async function contenu(dir, e) {
  if (!e) return { texte: null };
  if (e.mode === '160000') return { texte: null, binaire: true };
  const taille = Number((await A.g(dir, ['cat-file', '-s', e.sha])).stdout.trim());
  if (taille > A.DIFF_MAX) return { texte: null, trop_gros: true };
  const { stdout } = await A.g(dir, ['cat-file', 'blob', e.sha]);
  if (stdout.includes('\0') || e.mode === '160000' || e.mode === '120000') return { texte: null, binaire: true };
  return { texte: stdout };
}

async function conflit(rootId, name, chemin) {
  const dir = A.dossier(rootId, name);
  const st = await A.lireStatut(dir);
  const f = enConflit(st, chemin);
  const e = await etages(dir, f.path);
  const [base, ours, theirs] = await Promise.all([contenu(dir, e[1]), contenu(dir, e[2]), contenu(dir, e[3])]);
  const versions = [base, ours, theirs];
  const sousModule = [e[1], e[2], e[3]].some((x) => x && x.mode === '160000')
    ? { base: await pointeur(dir, f.path, e[1]), ours: await pointeur(dir, f.path, e[2]), theirs: await pointeur(dir, f.path, e[3]) }
    : null;
  const crlf = [ours, theirs].some((v) => v.texte && v.texte.includes('\r\n'));
  const net = (v) => (v.texte == null ? null : v.texte.replace(/\r\n/g, '\n'));
  return {
    path: f.path,
    base: net(base), ours: net(ours), theirs: net(theirs),
    absent: { base: !e[1], ours: !e[2], theirs: !e[3] },
    // Ligne à ligne seulement quand les deux côtés existent et sont du texte de taille raisonnable.
    texte: !!(e[2] && e[3]) && !versions.some((v) => v.binaire || v.trop_gros),
    trop_gros: versions.some((v) => v.trop_gros),
    sous_module: sousModule,
    eol: crlf ? 'crlf' : 'lf',
    operation: await A.operation(dir, st),
  };
}

/* Enregistrer la résolution d'un fichier : le texte du volet du milieu, ou un côté entier
   (`garder` = ours | theirs), ou sa suppression. Puis `git add` (ou `git rm`) : il est résolu. */
async function resoudre(rootId, name, { path: chemin, texte, garder, eol } = {}) {
  const dir = A.dossier(rootId, name);
  return A.verrou(dir, async () => {
    const st = await A.lireStatut(dir);
    const f = enConflit(st, chemin);
    const sauvegarde = A.sauvegarder(dir, [f.path], { raison: 'resoudre' });
    const abs = A.dansLeDepot(dir, f.path);
    if (typeof texte === 'string') {
      fs.writeFileSync(abs, eol === 'crlf' ? texte.replace(/\r?\n/g, '\r\n') : texte);
      await A.g(dir, ['add', '--', f.path]);
    } else if (garder === 'ours' || garder === 'theirs') {
      const e = await etages(dir, f.path);
      const choisi = e[garder === 'ours' ? 2 : 3];
      if (!choisi) await A.g(dir, ['rm', '-q', '-f', '--', f.path]);
      /* Un sous-module : on repose le POINTEUR choisi dans l'index (`checkout --ours` ne sait pas le faire pour un
         lien de sous-module). Son dossier n'est pas déplacé : Sous-modules → mettre à jour, si on le veut. */
      else if (choisi.mode === '160000') await A.g(dir, ['update-index', '--cacheinfo', `160000,${choisi.sha},${f.path}`]);
      else {
        await A.g(dir, ['checkout', '-q', `--${garder}`, '--', f.path]);
        await A.g(dir, ['add', '--', f.path]);
      }
    } else if (garder === 'supprimer') {
      await A.g(dir, ['rm', '-q', '-f', '--', f.path]);
    } else throw A.erreur('err.atelier.resolve-what');
    A.noterApres(dir, sauvegarde.id);
    const apres = await A.lireStatut(dir);
    return { ok: true, sauvegarde, restants: apres.files.filter((x) => x.nature === 'conflit').length };
  });
}

async function operationOuRefus(dir, st) {
  const op = await A.operation(dir, st);
  if (!op) throw A.erreur('err.atelier.no-operation', null, 409);
  return op;
}

// L'index d'un stash par son SHA (la position bouge dès qu'on en crée ou en retire un).
async function indexStash(dir, sha) {
  const { stdout } = await A.g(dir, ['stash', 'list', '--format=%H']);
  const i = stdout.split('\n').filter(Boolean).indexOf(sha);
  return i < 0 ? null : i;
}

/* Terminer : tous les conflits sont résolus. Un merge devient son commit (message par défaut), un
   rebase passe au commit suivant — qui peut tomber en conflit à son tour. Un stash : la marque
   saute, et un « appliquer et retirer » retire enfin le stash. */
async function continuer(rootId, name, { message } = {}) {
  const dir = A.dossier(rootId, name);
  return A.verrou(dir, async () => {
    const st = await A.lireStatut(dir);
    const op = await operationOuRefus(dir, st);
    if (op.conflits) throw A.erreur('err.atelier.conflicts');
    /* Le message du champ (pré-rempli de MERGE_MSG, peut-être retouché) remplace celui de git ; la liste des
       conflits y reste, comme PhpStorm (`commitOperation`). */
    const avecMessage = typeof message === 'string' && A.OPS_A_COMMIT.has(op.type);
    if (avecMessage && !A.sansCommentaires(message)) throw A.erreur('err.atelier.message-required');
    try {
      if (A.OPS_A_COMMIT.has(op.type)) await A.commitOperation(dir, op, avecMessage ? message.trim() : undefined);
      else if (op.type === 'rebase') await A.g(dir, ['rebase', '--continue'], { env: SANS_EDITEUR });
      else if (op.type === 'stash') {
        const m = await A.lireMarqueStash(dir);
        if (m && m.retirer) {
          const i = await indexStash(dir, m.sha);
          if (i != null) await A.g(dir, ['stash', 'drop', '-q', `stash@{${i}}`]);
        }
        await A.poserMarqueStash(dir, null);
      } else throw A.erreur('err.atelier.no-operation', null, 409);
    } catch (e) {
      if (e.status) throw e;
      const apres = await A.lireStatut(dir);
      const n = apres.files.filter((f) => f.nature === 'conflit').length;
      if (n) return { ok: true, type: op.type, conflits: n };
      throw new Error(t('err.atelier.continue-failed', { raison: A.raison(e) }));
    }
    const apres = await A.lireStatut(dir);
    return { ok: true, type: op.type, conflits: 0, encore: !!(await A.operation(dir, apres)) };
  });
}

/* Abandonner : revenir à l'état d'avant l'opération. Ce qui avait été résolu est sauvegardé
   d'abord — c'est du travail. Un stash n'a pas d'`--abort` : on défait ce qu'il a touché (et
   seulement ça : le travail qui était là avant lui reste), comme quand il était refusé d'office. */
async function abandonner(rootId, name) {
  const dir = A.dossier(rootId, name);
  return A.verrou(dir, async () => {
    const st = await A.lireStatut(dir);
    const op = await operationOuRefus(dir, st);
    if (op.type === 'inconnue') throw A.erreur('err.atelier.abort-unknown', null, 409);
    const sauvegarde = traces(st).length ? A.sauvegarder(dir, traces(st).map((f) => f.path), { raison: 'abandon' }) : null;
    try {
      if (op.type === 'stash') await defaireStash(dir, st, await A.lireMarqueStash(dir));
      else await A.g(dir, [op.type, '--abort']);
    } catch (e) { throw new Error(t('err.atelier.abort-failed', { raison: A.raison(e) })); }
    return { ok: true, type: op.type, sauvegarde };
  });
}

async function defaireStash(dir, st, marque) {
  const avant = new Set((marque && marque.avant) || []);
  const touches = st.files.filter((f) => !avant.has(f.path));
  const crees = touches.filter((f) => f.nature === 'nouveau' || f.nature === 'ajoute' || (f.nature === 'conflit' && f.x === 'A'));
  const suivis = touches.filter((f) => !crees.includes(f)).map((f) => f.path);
  if (suivis.length) await A.g(dir, ['checkout', '-q', 'HEAD', '--', ...suivis]);
  for (const f of crees) {
    if (f.nature !== 'nouveau') await A.g(dir, ['rm', '-q', '--cached', '-f', '--', f.path]).catch(() => {});
    const abs = A.dansLeDepot(dir, f.path);
    fs.rmSync(abs, { force: true });
    A.nettoyerDossiers(dir, abs);
  }
  await A.poserMarqueStash(dir, null);
}

/* Merger une branche (locale, ou distante par `origin/x`) dans la branche courante. Refusé sur
   un arbre suivi modifié : un merge par-dessus du travail en cours mélange les deux, et
   l'abandonner ne saurait plus les séparer. */
async function merger(rootId, name, { branche, distante } = {}) {
  const dir = A.dossier(rootId, name);
  return A.verrou(dir, async () => {
    const st = await A.lireStatut(dir);
    if (st.detached || !st.branch) throw A.erreur('err.atelier.detached');
    if (await A.operation(dir, st)) throw A.erreur('err.atelier.operation-running', null, 409);
    if (traces(st).length) throw A.erreur('err.atelier.dirty');
    const b = String(branche || distante || '');
    if (!BRANCHE_RE.test(b)) throw A.erreur('err.navigate.invalid-branch', { branch: b });
    await A.g(dir, ['show-ref', '--verify', '-q', (distante ? 'refs/remotes/' : 'refs/heads/') + b])
      .catch(() => { throw A.erreur('err.navigate.invalid-branch', { branch: b }); });
    if (b === st.branch) throw A.erreur('err.atelier.merge-self');
    try { await A.g(dir, ['merge', '--no-edit', '-q', b], { env: SANS_EDITEUR }); }
    catch (e) {
      const apres = await A.lireStatut(dir);
      const conflits = apres.files.filter((f) => f.nature === 'conflit').map((f) => f.path);
      if (conflits.length) return { ok: true, resultat: 'conflits', conflits };
      throw new Error(t('err.atelier.merge-failed', { raison: A.raison(e) }));
    }
    const { stdout } = await A.g(dir, ['rev-list', '--parents', '-n1', 'HEAD']);
    const sha = stdout.trim().split(' ')[0];
    const resultat = sha === st.sha ? 'a-jour' : stdout.trim().split(' ').length > 2 ? 'commit' : 'avance-rapide';
    return { ok: true, resultat, sha };
  });
}

module.exports = { conflit, resoudre, continuer, abandonner, merger, defaireStash };
