'use strict';
/* « Dépôt local » → Sous-modules : sur quoi pointe chaque sous-module, et le mettre à jour.

   Pour le parent, un sous-module est un POINTEUR : le commit que son arbre enregistre. On montre ce
   commit (et son tag, ou `describe`), celui réellement sorti dans le sous-module s'il diffère, la
   branche qu'il suit et son retard — lus SANS réseau, sur les refs déjà récupérées. « Actualiser »
   est le seul geste réseau (un `fetch` dans le sous-module, contrôlé par `git.run` sous la politique
   comme tout fetch) ; « Initialiser » clone, et son adresse est contrôlée avant.

   Mettre à jour = `checkout --detach` DANS le sous-module, rien d'autre : le nouveau pointeur
   apparaît dans Modifications, où il se relit, se commite — ou s'annule (`atelier-sousmodules.js`).
   Jamais de commit automatique. Un sous-module qui a du travail en cours est refusé : on ne range
   pas son travail sans le dire. Premier niveau seulement, comme la chaîne de review.

   Les chemins qu'envoie l'écran ne servent jamais tels quels : ils doivent être un sous-module que
   le serveur relit lui-même (`.gitmodules` ET un gitlink de l'index). */

const fs = require('node:fs');
const path = require('node:path');
const git = require('./git');
const A = require('./atelier');

const BORNE_REFS = 500;

const sortieDe = async (dir, args, okCodes) => String((await A.g(dir, args, { okCodes })).stdout || '');
const ligne = async (dir, args, okCodes) => (await sortieDe(dir, args, okCodes).catch(() => '')).trim();

/* Une adresse affichée sans identifiants : tout le `userinfo` d'une URL part (`https://jeton@hote/x` aussi) ; une
   URL illisible est masquée jusqu'au dernier `@` de son autorité. `git@hote:x.git` (scp) n'a pas de secret. */
function sansSecret(u) {
  const s = String(u || '').trim();
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return s;
  const propre = git.sansIdentifiants(s);
  return propre === s && /^[^:]+:\/\/[^/]*@/.test(s) ? s.replace(/^([^:]+:\/\/)[^/]*@/, '$1***@') : propre;
}

/* Le `.gitmodules` du dossier, par nom : chemin, adresse, branche suivie. `-z` : « clé\nvaleur\0 ». */
async function declares(dir) {
  if (!fs.existsSync(path.join(dir, '.gitmodules'))) return [];
  const brut = await sortieDe(dir, ['config', '-f', '.gitmodules', '-z', '--get-regexp', '^submodule\\.'], [1]).catch(() => '');
  const parNom = new Map();
  for (const e of brut.split('\0').filter(Boolean)) {
    const i = e.indexOf('\n');
    const cle = i === -1 ? e : e.slice(0, i);
    const m = /^submodule\.(.+)\.(path|url|branch)$/.exec(cle);
    if (!m) continue;
    const sm = parNom.get(m[1]) || { nom: m[1] };
    sm[m[2]] = i === -1 ? '' : e.slice(i + 1);
    parNom.set(m[1], sm);
  }
  return [...parNom.values()].filter((s) => s.path);
}

/* Les sous-modules réels : déclarés ET présents comme gitlink (mode 160000) dans l'index. */
async function sousModulesDe(dir) {
  const decl = await declares(dir);
  if (!decl.length) return [];
  const brut = await sortieDe(dir, ['ls-files', '-s', '-z', '--', ...decl.map((s) => s.path)]).catch(() => '');
  const index = new Map();
  for (const e of brut.split('\0').filter(Boolean)) {
    const m = /^160000 ([0-9a-f]+) \d\t(.*)$/.exec(e);
    if (m) index.set(m[2], m[1]);
  }
  return decl.filter((s) => index.has(s.path)).map((s) => ({ ...s, indexe: index.get(s.path) }));
}

async function unSousModule(dir, chemin) {
  // Deux déclarations pour un même chemin : ambigu (git en choisirait une, on en contrôlerait une autre) — refusé.
  const trouves = (await sousModulesDe(dir)).filter((s) => s.path === String(chemin || ''));
  if (trouves.length !== 1) throw A.erreur('err.atelier.sm-unknown', { path: String(chemin || '') }, 404);
  return trouves[0];
}

// Un sous-module cloné a son `.git` (un fichier, en général) ; sinon `git -C` remonterait au PARENT.
const initialise = (dir, sm) => fs.existsSync(path.join(dir, sm.path, '.git'));
const exigerInitialise = (dir, sm) => {
  if (!initialise(dir, sm)) throw A.erreur('err.atelier.sm-not-init', { path: sm.path }, 409);
};

async function distantDe(sd) {
  const noms = (await ligne(sd, ['remote'])).split('\n').filter(Boolean);
  return noms.includes('origin') ? 'origin' : noms[0] || null;
}

/* La branche suivie : celle du `.gitmodules` (`.` = la branche courante du parent), sinon la branche
   par défaut du distant (`<distant>/HEAD`), sinon `main` ou `master` s'ils existent. */
async function brancheSuivie(dir, sd, sm, distant) {
  if (sm.branch === '.') return (await ligne(dir, ['symbolic-ref', '--short', '-q', 'HEAD'], [1])) || null;
  if (sm.branch) return sm.branch;
  if (!distant) return null;
  const tete = await ligne(sd, ['symbolic-ref', '--short', '-q', `refs/remotes/${distant}/HEAD`], [1]);
  if (tete) return tete.slice(distant.length + 1);
  for (const b of ['main', 'master']) {
    if (await ligne(sd, ['rev-parse', '-q', '--verify', `refs/remotes/${distant}/${b}`], [1])) return b;
  }
  return null;
}

// Un commit, nommé : son SHA, son tag exact s'il en a un, sinon `describe --tags` (`v1.4.2-3-gabc1234`).
async function nommer(sd, sha) {
  if (!sha) return null;
  const sujet = await ligne(sd, ['log', '-1', '--format=%s', sha]);
  const tags = (await ligne(sd, ['tag', '--points-at', sha, '--sort=-v:refname', '--sort=-creatordate'])).split('\n').filter(Boolean);
  const decrit = tags.length ? null : (await ligne(sd, ['describe', '--tags', sha], [128])) || null;
  return { sha, court: sha.slice(0, 7), sujet: sujet || null, tag: tags[0] || null, decrit, connu: !!sujet };
}

const estAncetre = async (sd, a, b) => {
  try { return (await A.g(sd, ['merge-base', '--is-ancestor', a, b], { okCodes: [1] })).code !== 1; } catch { return false; }
};

async function decrire(dir, sm, enregistres) {
  const sd = path.join(dir, sm.path);
  const out = {
    path: sm.path, nom: sm.nom, url: sansSecret(sm.url), branche_declaree: sm.branch || null,
    initialise: initialise(dir, sm), enregistre: null, actuel: null, suivie: null, distant: null,
    retard: null, avance: null, pointe: null, dernier_tag: null, modifie: false,
  };
  const enregistre = enregistres.get(sm.path) || null;
  if (!out.initialise) { out.enregistre = enregistre ? { sha: enregistre, court: enregistre.slice(0, 7) } : null; return out; }
  out.enregistre = await nommer(sd, enregistre);
  const actuel = await ligne(sd, ['rev-parse', '-q', '--verify', 'HEAD^{commit}'], [1]);
  out.actuel = actuel && actuel !== enregistre ? await nommer(sd, actuel) : null;
  out.branche_locale = (await ligne(sd, ['symbolic-ref', '--short', '-q', 'HEAD'], [1])) || null;
  out.modifie = !!(await ligne(sd, ['status', '--porcelain', '--untracked-files=normal']));
  out.distant = await distantDe(sd);
  out.suivie = await brancheSuivie(dir, sd, sm, out.distant);
  const base = actuel || enregistre;
  if (out.suivie && out.distant && base) {
    const ref = `refs/remotes/${out.distant}/${out.suivie}`;
    const pointe = await ligne(sd, ['rev-parse', '-q', '--verify', `${ref}^{commit}`], [1]);
    if (pointe) {
      out.pointe = { ref: `${out.distant}/${out.suivie}`, ...(await nommer(sd, pointe)) };
      const c = /^(\d+)\s+(\d+)$/.exec(await ligne(sd, ['rev-list', '--left-right', '--count', `${base}...${pointe}`]));
      if (c) { out.avance = +c[1]; out.retard = +c[2]; }
    }
  }
  const tag = (await ligne(sd, ['for-each-ref', '--sort=-v:refname', '--sort=-creatordate', '--count=1', '--format=%(refname:short)%00%(objectname)%00%(*objectname)', 'refs/tags'])).split('\0');
  if (tag[0]) {
    const sha = tag[2] || tag[1];
    out.dernier_tag = { nom: tag[0], sha, plus_recent: !!base && sha !== base && !(await estAncetre(sd, sha, base)) };
  }
  return out;
}

/* ---------- Lire ---------- */

async function lister(rootId, name) {
  const dir = A.dossier(rootId, name);
  const sms = await sousModulesDe(dir);
  if (!sms.length) return { sous_modules: [] };
  // Le commit que HEAD enregistre pour chacun (un dépôt sans commit n'en a aucun).
  const enregistres = new Map();
  const brut = await sortieDe(dir, ['ls-tree', '-z', 'HEAD', '--', ...sms.map((s) => s.path)]).catch(() => '');
  for (const e of brut.split('\0').filter(Boolean)) {
    const m = /^160000 commit ([0-9a-f]+)\t(.*)$/.exec(e);
    if (m) enregistres.set(m[2], m[1]);
  }
  const out = [];
  for (const sm of sms) out.push(await decrire(dir, sm, enregistres));
  return { sous_modules: out };
}

/* Les refs où l'on peut pointer : tags (les plus récents d'abord), branches du distant, branches locales.
   Bornées : un dépôt actif en a des centaines. */
async function refs(rootId, name, chemin) {
  const dir = A.dossier(rootId, name);
  const sm = await unSousModule(dir, chemin);
  exigerInitialise(dir, sm);
  const sd = path.join(dir, sm.path);
  // Dernier critère = clé principale : la date, puis le nom de version pour départager une même seconde.
  const lire = async (tri, ns) => (await ligne(sd, ['for-each-ref', '--sort=-v:refname', `--sort=${tri}`, `--count=${BORNE_REFS}`, '--format=%(refname)', ns]))
    .split('\n').filter((r) => r && !r.endsWith('/HEAD'));
  return {
    tags: await lire('-creatordate', 'refs/tags'),
    distantes: await lire('-committerdate', 'refs/remotes'),
    locales: await lire('-committerdate', 'refs/heads'),
  };
}

/* ---------- Gestes ---------- */

/* INITIALISER : `submodule init` résout l'adresse (une relative est résolue contre le distant du parent,
   et peut changer d'hôte), contrôlée sous la politique AVANT le clone ; refusée, l'init est défaite. */
async function initialiser(rootId, name, chemin) {
  const dir = A.dossier(rootId, name);
  return A.verrou(dir, async () => {
    const sm = await unSousModule(dir, chemin);
    if (initialise(dir, sm)) return { ok: true, deja: true };
    // Un nom à blancs de bord ou à caractère de contrôle ferait viser à `--git-path` un autre dossier que celui de git.
    if (sm.nom !== sm.nom.trim() || /[\u0000-\u001f\u007f]/.test(sm.nom)) {
      throw A.erreur('err.atelier.sm-init-failed', { path: sm.path, raison: 'name' });
    }
    await A.g(dir, ['submodule', 'init', '--', sm.path]);
    try {
      // L'adresse que git a enregistrée, et elle seule : sans elle, on ne clone pas (pas de repli sur une relative brute).
      const url = await ligne(dir, ['config', '--local', '--get', `submodule.${sm.nom}.url`], [1]);
      if (!url) throw A.erreur('err.atelier.sm-init-failed', { path: sm.path, raison: '.gitmodules' });
      git.controlerReseau(['ls-remote', url], dir);
    } catch (e) {
      // Pas `deinit` : il refuse sur un `.gitmodules` modifié. L'adresse refusée ne reste pas dans la config.
      await A.g(dir, ['config', '--local', '--remove-section', `submodule.${sm.nom}`]).catch(() => {});
      throw e;
    }
    /* Un dossier git du sous-module déjà là (laissé par un `deinit`) est RÉUTILISÉ par `submodule update`, qui
       récupèrerait depuis SES distants à lui (ou un `branch.*.remote`, ou en descendant dans ses sous-modules) sans
       contrôle. Aucun fetch implicite donc : un fetch EXPLICITE, vers un distant nommé, sans récursion, contrôlé par
       `git.run` — puis `--no-fetch`. Le dossier est localisé comme git le fait (`--git-path`, worktrees liés compris). */
    const module = path.resolve(dir, (await sortieDe(dir, ['rev-parse', '--git-path', `modules/${sm.nom}`])).replace(/\r?\n$/, ''));
    const reutilise = fs.existsSync(module);
    if (reutilise) {
      const distant = await distantDe(module);
      if (distant) {
        try { await A.g(module, ['fetch', '--no-recurse-submodules', '--tags', distant]); }
        catch (e) { if (e && e.code === 'POLITIQUE_HOTE') throw e; /* hors ligne : le commit est peut-être déjà là */ }
      }
    }
    const args = ['-c', 'fetch.recurseSubmodules=false', 'submodule', 'update', '--init', '--checkout', ...(reutilise ? ['--no-fetch'] : []), '--', sm.path];
    try { await A.g(dir, args); }
    catch (e) { throw A.erreur('err.atelier.sm-init-failed', { path: sm.path, raison: A.raison(e) }); }
    return { ok: true };
  });
}

/* ACTUALISER : les branches et les tags du distant du sous-module. Ses branches locales ne bougent pas, ni
   le commit sorti. */
async function actualiser(rootId, name, chemin) {
  const dir = A.dossier(rootId, name);
  return A.verrou(dir, async () => {
    const sm = await unSousModule(dir, chemin);
    exigerInitialise(dir, sm);
    const sd = path.join(dir, sm.path);
    const distant = await distantDe(sd);
    if (!distant) throw A.erreur('err.atelier.sm-no-remote', { path: sm.path });
    try { await A.g(sd, ['fetch', '--no-recurse-submodules', '--tags', '--force', distant]); }
    catch (e) {
      if (e && e.code === 'POLITIQUE_HOTE') throw e;
      throw A.erreur('err.atelier.sm-fetch-failed', { path: sm.path, raison: A.raison(e) });
    }
    return { ok: true };
  });
}

/* POINTER vers une ref (nom complet : `refs/tags/v1.2`, `refs/remotes/origin/main`…) ou un SHA. Une cible qui
   n'est pas une descendante du commit enregistré (un retour en arrière, ou de côté) demande `force` : sans
   lui, rien ne bouge et la réponse le dit. */
async function pointer(rootId, name, chemin, ref, { force = false } = {}) {
  const r = String(ref || '').trim();
  if (!r || r.startsWith('-') || r.length > 300) throw A.erreur('err.atelier.sm-ref-unknown', { ref: r }, 400);
  const dir = A.dossier(rootId, name);
  return A.verrou(dir, async () => {
    const sm = await unSousModule(dir, chemin);
    exigerInitialise(dir, sm);
    const sd = path.join(dir, sm.path);
    if (await ligne(sd, ['status', '--porcelain', '--untracked-files=normal'])) throw A.erreur('err.atelier.sm-dirty', { path: sm.path }, 409);
    const cible = await ligne(sd, ['rev-parse', '-q', '--verify', '--end-of-options', `${r}^{commit}`], [1]);
    if (!cible) throw A.erreur('err.atelier.sm-ref-unknown', { ref: r }, 404);
    const enregistre = (await ligne(dir, ['ls-tree', 'HEAD', '--', sm.path])).split(/\s+/)[2] || null;
    const connu = enregistre && await ligne(sd, ['rev-parse', '-q', '--verify', `${enregistre}^{commit}`], [1]);
    if (!force && connu && cible !== enregistre && !(await estAncetre(sd, enregistre, cible))) {
      return { ok: false, recule: true, path: sm.path, depuis: await nommer(sd, enregistre), vers: await nommer(sd, cible) };
    }
    const depuis = await ligne(sd, ['rev-parse', 'HEAD']);
    try { await A.g(sd, ['checkout', '-q', '--detach', cible]); }
    catch (e) { throw A.erreur('err.atelier.sm-checkout-failed', { path: sm.path, raison: A.raison(e) }); }
    const vers = await nommer(sd, cible);
    const court = r.replace(/^refs\/(tags|heads|remotes)\//, '');
    return { ok: true, path: sm.path, depuis, vers, libelle: vers.tag || (r === cible ? vers.court : court) };
  });
}

module.exports = { lister, refs, initialiser, actualiser, pointer, sansSecret };
