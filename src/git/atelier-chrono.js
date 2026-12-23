'use strict';
/* « Dépôt local » → Chronologie : la frise de Git → Explorateur, lue dans le dossier de l'utilisateur, et ses tags.

   LES BRANCHES : les locales ET celles d'`origin`, réunies par nom — une release posée sur `origin/release/x` qu'on
   n'a jamais récupérée a sa ligne. Une branche qui existe des deux côtés se lit sur la locale (c'est le dépôt de
   l'utilisateur, avec ses commits pas encore poussés). Les dates et origines viennent de `gitgraph.analyzeBranches`,
   comme dans l'explorateur ; les merge requests, quand l'`origin` du dossier est un dépôt enregistré (la route les
   passe — la couche git ne connaît pas les dépôts de Mergerie).

   LES TAGS : créer (léger, ou annoté avec un message) et supprimer, et — case cochée par défaut — pousser le geste
   sur `origin`. Un tag qui existe déjà ne s'écrase pas ; une forge qui protège un tag refuse sa suppression, et son
   message est rendu tel quel. Rien ne touche à l'arbre de travail.

   ACTUALISER : `git fetch --prune --prune-tags --force origin` — ce qui a disparu d'origin disparaît d'ici, branches
   d'origin et TAGS compris. Un tag local jamais poussé partirait avec : l'aperçu les nomme d'abord. */

const A = require('./atelier');
const git = require('./git');
const gitgraph = require('./gitgraph');
const { t } = require('../core/i18n');

const PERIODE_J = 400;   // la plus longue période de la frise (12 mois), avec de la marge
const MAX_TAGS = 200;

// `origin`, et lui seul : c'est lui que la frise lit (`refs/remotes/origin`) et que les gestes poussent.
async function aOrigin(dir) {
  try { return (await A.g(dir, ['remote'])).stdout.split('\n').map((s) => s.trim()).includes('origin'); } catch { return false; }
}

const sansPrefixe = (ref) => ref.replace(/^refs\/(heads|remotes\/origin)\//, '');

/* Les branches, locales et d'origin réunies : { name, ref, sha, committed_date, author, local, distante }. */
async function branchesDe(dir) {
  const { stdout } = await A.g(dir, ['for-each-ref', '--format=%(refname)%1f%(objectname)%1f%(committerdate:iso-strict)%1f%(authorname)',
    'refs/heads', 'refs/remotes/origin']);
  const par = new Map();
  for (const l of stdout.split('\n').filter(Boolean)) {
    const [ref, sha, date, author] = l.split('\x1f');
    const name = sansPrefixe(ref);
    if (!name || name === 'HEAD') continue;
    const local = ref.startsWith('refs/heads/');
    const avant = par.get(name);
    if (local) par.set(name, { name, ref, sha, committed_date: date, author, local: true, distante: !!(avant && avant.distante) });
    else if (avant) avant.distante = true;
    else par.set(name, { name, ref, sha, committed_date: date, author, local: false, distante: true });
  }
  return [...par.values()];
}

/* La branche par défaut : celle qu'origin désigne, sinon main / master / develop, sinon la branche courante. */
async function brancheParDefaut(dir, noms) {
  try {
    const { stdout } = await A.g(dir, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
    const n = stdout.trim().replace(/^origin\//, '');
    if (n && noms.includes(n)) return n;
  } catch { /* pas de HEAD distant connu */ }
  const connue = ['main', 'master', 'develop'].find((n) => noms.includes(n));
  if (connue) return connue;
  const st = await A.lireStatut(dir);
  return (st.branch && noms.includes(st.branch) ? st.branch : noms[0]) || null;
}

async function tagsDe(dir) {
  const { stdout } = await A.g(dir, ['for-each-ref', '--sort=-creatordate',
    '--format=%(refname:strip=2)%1f%(objecttype)%1f%(objectname)%1f%(*objectname)%1f%(committerdate:iso-strict)%1f%(*committerdate:iso-strict)%1f%(taggername)%1f%(authorname)%1f%(*authorname)%1f%(contents:subject)',
    'refs/tags']);
  return stdout.split('\n').filter(Boolean).map((l) => {
    const [name, type, obj, cible, date, dateCible, tagger, auteur, auteurCible, sujet] = l.split('\x1f');
    const annote = type === 'tag';
    return {
      name, annotated: annote, sha: annote ? cible : obj,
      committed_date: (annote ? dateCible : date) || null,
      author: annote ? (tagger || auteurCible) : auteur, message: annote ? sujet : '',
    };
  }).filter((tg) => tg.sha);
}

async function lire(rootId, name, { mrs = [] } = {}) {
  const dir = A.dossier(rootId, name);
  const brs = await branchesDe(dir);
  const noms = brs.map((b) => b.name);
  const defaut = await brancheParDefaut(dir, noms);
  const refDe = (n) => (brs.find((b) => b.name === n) || {}).ref || `refs/heads/${n}`;
  const lignes = await gitgraph.analyzeBranches(dir, {
    branches: brs.map((b) => ({ ...b, default: b.name === defaut, protected: false })), defaultBranch: defaut, mrs, refDe, local: true,
  });
  for (const l of lignes) {
    const b = brs.find((x) => x.name === l.name);
    l.local = b.local; l.distante = b.distante;
  }
  /* Chaque tag sur la branche où il a été posé, comme dans l'explorateur : les branches qui portent son commit, puis
     celle dont la ligne de premier parent y passe. */
  const tags = await tagsDe(dir);
  const depuis = new Date(Date.now() - PERIODE_J * 86400000).toISOString();
  const fps = new Map();
  const fp = (b) => { if (!fps.has(b)) fps.set(b, git.premiersParents(dir, b, { depuis, ref: refDe(b) })); return fps.get(b); };
  // Les branches qui portent son commit : sur le graphe, pas un `for-each-ref --contains` par tag.
  const G = await gitgraph.chargerGraphe(dir, ['refs/heads', 'refs/remotes/origin']);
  await gitgraph.parLots(tags.slice(0, MAX_TAGS), 6, async (tg) => {
    const noms = [];
    for (const [ref, sha] of G.sommets) {
      const n = sansPrefixe(ref);
      if (n && n !== 'HEAD' && !noms.includes(n) && G.contient(sha, tg.sha)) noms.push(n);
    }
    tg.branches = noms;
    tg.branche = await git.brancheDuTag(tg.sha, tg.branches, defaut, fp);
  });
  const st = await A.lireStatut(dir);
  return { project: name, default: defaut, courante: st.branch || null, remote: await aOrigin(dir), branches: lignes, tags };
}

const NOM_TAG = /^[^\s~^:?*[\\]+$/;
async function nomValide(dir, nom) {
  if (!nom || !NOM_TAG.test(nom)) throw A.erreur('err.atelier.tag-invalid', { name: nom });
  try { await A.g(dir, ['check-ref-format', `refs/tags/${nom}`]); } catch { throw A.erreur('err.atelier.tag-invalid', { name: nom }); }
}

/* Pousser un geste sur origin ; un échec ne défait pas le geste local, il est rendu à côté. */
async function versOrigin(dir, args) {
  if (!(await aOrigin(dir))) return { pousse: false, erreur: A.erreur('err.atelier.no-origin').message };
  try { await A.g(dir, args); return { pousse: true }; } catch (e) { return { pousse: false, erreur: A.raison(e) }; }
}

async function creerTag(rootId, name, { nom, cible, message = '', pousser = true } = {}) {
  const dir = A.dossier(rootId, name);
  return A.verrou(dir, async () => {
    const n = String(nom || '').trim();
    await nomValide(dir, n);
    if ((await A.g(dir, ['tag', '--list', n])).stdout.trim()) throw A.erreur('err.atelier.tag-exists', { name: n });
    /* Une branche de la frise se lit sur sa ref : la locale, sinon celle d'origin (`release/x` qu'on n'a jamais
       récupérée n'existe ici que comme `origin/release/x`). Sinon : un SHA, HEAD. */
    const c = String(cible || 'HEAD').trim();
    const b = (await branchesDe(dir)).find((x) => x.name === c);
    let sha;
    try { sha = (await A.g(dir, ['rev-parse', '--verify', '--quiet', `${b ? b.ref : c}^{commit}`])).stdout.trim(); } catch { sha = ''; }
    if (!sha) throw A.erreur('err.atelier.tag-target', { target: cible });
    const msg = String(message || '').trim();
    await A.g(dir, msg ? ['tag', '-a', n, '-m', msg, sha] : ['tag', n, sha]);
    const p = pousser ? await versOrigin(dir, ['push', 'origin', `refs/tags/${n}`]) : { pousse: false };
    return { ok: true, nom: n, sha, ...p };
  });
}

async function supprimerTag(rootId, name, { nom, pousser = true } = {}) {
  const dir = A.dossier(rootId, name);
  return A.verrou(dir, async () => {
    const n = String(nom || '').trim();
    if (!n || !(await A.g(dir, ['tag', '--list', n])).stdout.trim()) throw A.erreur('err.atelier.tag-unknown', { name: n }, 404);
    let p = { pousse: false };
    /* Sur origin D'ABORD : une forge qui protège le tag refuse, et le tag local reste — on ne laisse pas l'utilisateur
       croire qu'il est parti. Absent d'origin (jamais poussé), ce n'est pas une erreur. */
    if (pousser) {
      let present = true;
      try { present = !!(await A.g(dir, ['ls-remote', '--tags', 'origin', `refs/tags/${n}`])).stdout.trim(); } catch { /* injoignable : le push le dira */ }
      if (!present) p = { pousse: false, absent: true };
      else {
        p = await versOrigin(dir, ['push', 'origin', '--delete', `refs/tags/${n}`]);
        if (!p.pousse) throw A.erreur('err.atelier.tag-delete-remote', { raison: p.erreur });
      }
    }
    await A.g(dir, ['tag', '-d', n]);
    return { ok: true, nom: n, ...p };
  });
}

/* Ce qu'Actualiser retirerait : les tags locaux absents d'origin (un appel réseau, `ls-remote`). */
async function apercuActualiser(rootId, name) {
  const dir = A.dossier(rootId, name);
  if (!(await aOrigin(dir))) throw A.erreur('err.atelier.no-origin');
  let distants;
  try {
    const { stdout } = await A.g(dir, ['ls-remote', '--tags', '--refs', 'origin']);
    distants = new Set(stdout.split('\n').map((l) => l.split('\t')[1]).filter(Boolean).map((r) => r.replace(/^refs\/tags\//, '')));
  } catch (e) { throw A.erreur('err.atelier.fetch-failed', { raison: A.raison(e) }); }
  const locaux = (await A.g(dir, ['tag', '--list'])).stdout.split('\n').map((s) => s.trim()).filter(Boolean);
  return { tags_locaux_seuls: locaux.filter((n) => !distants.has(n)) };
}

async function actualiser(rootId, name) {
  const dir = A.dossier(rootId, name);
  return A.verrou(dir, async () => {
    if (!(await aOrigin(dir))) throw A.erreur('err.atelier.no-origin');
    try {
      const r = await A.g(dir, ['fetch', '--prune', '--prune-tags', '--force', 'origin']);
      return { ok: true, sortie: (r.stderr || r.stdout || '').trim().slice(0, 2000) };
    } catch (e) { throw A.erreur('err.atelier.fetch-failed', { raison: A.raison(e) }); }
  });
}

/* LES BRANCHES, comme dans Git → Explorateur, mais ici, dans le dossier.

   RÉCUPÉRER dans une branche les modifications d'une autre : vérifier d'abord sans rien toucher (`merge-tree
   --write-tree` rejoue le merge en mémoire), puis, si c'est propre, un commit de merge LOCAL, pas poussé — pousser
   reste le geste de l'en-tête. La branche courante passe par un vrai `git merge`, qui met l'arbre de travail à jour
   (git refuse s'il écraserait des modifications en cours) ; une autre ne bouge que par sa ref, et seulement si elle
   n'a pas bougé entre-temps. Un conflit ne se résout pas ici : l'écran propose de se placer dessus et de merger.

   SUPPRIMER une branche : la locale, et — case cochée par défaut — celle d'origin, d'abord (une forge qui la protège
   refuse, et la locale reste). Ni la courante, ni celle par défaut. L'aperçu dit combien de ses commits ne sont sur
   aucune autre branche, et le SHA rendu permet de la recréer. */
async function brancheDe(dir, nom, brs) {
  const b = (brs || await branchesDe(dir)).find((x) => x.name === nom);
  if (!b) throw A.erreur('err.atelier.branch-unknown', { name: nom }, 404);
  return b;
}

/* LA SOURCE : une branche locale (`develop`) ou celle d'origin (`origin/develop`), exactement celle choisie — la
   liste propose les deux. Avant de comparer, on relit origin (best-effort : hors ligne, on compare avec ce qu'on
   a) : sans ce fetch, `origin/develop` restait celle du dernier fetch, et la vérification disait « rien à
   récupérer » quand un `git pull origin develop` apportait des commits. */
async function relireOrigin(dir) {
  if (!(await aOrigin(dir))) return null;
  try { await A.g(dir, ['fetch', '--prune', 'origin']); return null; } catch (e) { return A.raison(e); }
}

async function sourceDe(dir, source, brs) {
  const distante = source.startsWith('origin/') && brs.find((x) => x.name === source.slice(7) && x.distante);
  if (distante) {
    const { stdout } = await A.g(dir, ['rev-parse', '--verify', `refs/remotes/origin/${distante.name}^{commit}`]);
    return { sha: stdout.trim(), ref: source, local: false };
  }
  const b = await brancheDe(dir, source, brs);
  return { sha: b.sha, ref: b.local ? b.name : `origin/${b.name}`, local: b.local };
}

async function analyseRecup(dir, source, cible) {
  if (!source || !cible) throw new Error(t('err.merge.branches-required'));
  if (source === cible) throw new Error(t('err.merge.same-branch'));
  const fetchErreur = await relireOrigin(dir);
  const brs = await branchesDe(dir);
  const src = await sourceDe(dir, source, brs);
  const c = await brancheDe(dir, cible, brs);
  const commits = Number((await A.g(dir, ['rev-list', '--count', `${c.sha}..${src.sha}`])).stdout.trim()) || 0;
  const base = { commits, conflits: [], source_sha: src.sha, source_ref: src.ref, cible_sha: c.sha, source_locale: src.local,
    cible_locale: c.local, ...(fetchErreur ? { fetch_erreur: fetchErreur } : {}) };
  if (!commits) return { etat: 'a_jour', ...base };
  if (!(await A.g(dir, ['merge-base', c.sha, src.sha], { okCodes: [1] })).stdout.trim()) return { etat: 'sans_ancetre', ...base };
  // Code 0 : propre, la première ligne est l'arbre. Code 1 : conflits, un chemin par ligne après l'arbre.
  const r = await A.g(dir, ['merge-tree', '--write-tree', '--name-only', '--no-messages', c.sha, src.sha], { okCodes: [1] });
  const lignes = r.stdout.split('\n').map((l) => l.trim()).filter(Boolean);
  if (r.code === 0) return { etat: 'propre', ...base, arbre: lignes[0] };
  return { etat: 'conflit', ...base, conflits: [...new Set(lignes.slice(1))] };
}

async function verifierRecup(rootId, name, { source, cible } = {}) {
  const dir = A.dossier(rootId, name);
  // Sous le verrou du dépôt : le fetch écrit les refs d'origin, comme les autres gestes.
  return A.verrou(dir, async () => {
    const v = await analyseRecup(dir, String(source || ''), String(cible || ''));
    delete v.arbre;
    return v;
  });
}

/* POUSSER LA CIBLE APRÈS LA RÉCUPÉRATION — courante ou non. Un push nomme la ref : `git push origin
   refs/heads/<cible>:refs/heads/<distante>` envoie la branche telle qu'elle est, sans s'y placer. La destination est
   sa branche suivie sur origin (`<cible>@{upstream}`), sinon une branche du même nom, alors suivie dès ce push (`-u`).
   Jamais forcé : origin qui a avancé refuse, et le commit de merge reste ici — on le dit, rien n'est perdu. */
async function pousserCible(dir, cible) {
  let distante = cible;
  let suivie = false;
  try {
    const { stdout } = await A.g(dir, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', `${cible}@{upstream}`]);
    const u = stdout.trim();
    if (u.startsWith('origin/')) { distante = u.slice(7); suivie = true; }
  } catch { /* pas de branche suivie : même nom sur origin */ }
  const p = await versOrigin(dir, ['push', ...(suivie ? [] : ['-u']), 'origin', `refs/heads/${cible}:refs/heads/${distante}`]);
  return { pousse: p.pousse, push_erreur: p.pousse ? null : p.erreur, distante: `origin/${distante}` };
}

async function recupererBranche(rootId, name, { source, cible, pousser = false } = {}) {
  const dir = A.dossier(rootId, name);
  return A.verrou(dir, async () => {
    const v = await analyseRecup(dir, String(source || ''), String(cible || ''));
    if (v.etat !== 'propre') { delete v.arbre; return v; }
    const sujet = `Merge branch '${v.source_ref}' into ${cible}`;
    const st = await A.lireStatut(dir);
    let sha;
    if (!v.cible_locale) {
      /* Une cible qui n'est que sur origin : la branche locale naît ici, sur le commit de merge, suivant
         `origin/<cible>` — sans s'y placer. L'ancienne valeur vide : si elle est apparue entre-temps, rien n'est écrasé. */
      sha = (await A.g(dir, ['commit-tree', v.arbre, '-p', v.cible_sha, '-p', v.source_sha, '-m', sujet])).stdout.trim();
      try { await A.g(dir, ['update-ref', '-m', sujet, `refs/heads/${cible}`, sha, '']); }
      catch { throw A.erreur('err.atelier.branch-moved', { name: cible }); }
      await A.g(dir, ['branch', `--set-upstream-to=origin/${cible}`, cible]);
    } else if (st.branch === cible && !st.detached) {
      try { await A.g(dir, ['merge', '--no-ff', '-m', sujet, v.source_sha]); }
      catch (e) { throw A.erreur('err.atelier.recup-refused', { raison: A.raison(e) }); }
      sha = (await A.g(dir, ['rev-parse', 'HEAD'])).stdout.trim();
    } else {
      sha = (await A.g(dir, ['commit-tree', v.arbre, '-p', v.cible_sha, '-p', v.source_sha, '-m', sujet])).stdout.trim();
      // L'ancienne valeur attendue : si la branche a bougé depuis la vérification, rien n'est écrasé.
      try { await A.g(dir, ['update-ref', '-m', sujet, `refs/heads/${cible}`, sha, v.cible_sha]); }
      catch { throw A.erreur('err.atelier.branch-moved', { name: cible }); }
    }
    const push = pousser ? await pousserCible(dir, cible) : { pousse: false };
    return { etat: 'recupere', commits: v.commits, conflits: [], commit_sha: sha, courante: st.branch === cible,
      ...(v.cible_locale ? {} : { cree: true }), ...push };
  });
}

async function apercuSuppression(rootId, name, nom) {
  const dir = A.dossier(rootId, name);
  const brs = await branchesDe(dir);
  const b = await brancheDe(dir, String(nom || ''), brs);
  const autres = brs.filter((x) => x.name !== b.name).map((x) => `^${x.sha}`);
  const seuls = Number((await A.g(dir, ['rev-list', '--count', b.sha, ...autres])).stdout.trim()) || 0;
  const st = await A.lireStatut(dir);
  const defaut = await brancheParDefaut(dir, brs.map((x) => x.name));
  return { nom: b.name, sha: b.sha, local: b.local, distante: b.distante, commits_seuls: seuls,
    courante: b.local && st.branch === b.name, defaut: b.name === defaut, remote: await aOrigin(dir) };
}

async function supprimerBranche(rootId, name, { nom, pousser = true } = {}) {
  const dir = A.dossier(rootId, name);
  return A.verrou(dir, async () => {
    const a = await apercuSuppression(rootId, name, nom);
    if (a.courante) throw A.erreur('err.atelier.branch-current', { name: a.nom });
    if (a.defaut) throw A.erreur('err.atelier.branch-default', { name: a.nom });
    if (!a.local && !pousser) throw A.erreur('err.atelier.branch-origin-only', { name: a.nom });
    let p = { pousse: false };
    if (pousser && a.distante) {
      p = await versOrigin(dir, ['push', 'origin', '--delete', `refs/heads/${a.nom}`]);
      if (!p.pousse) throw A.erreur('err.atelier.branch-delete-remote', { raison: p.erreur });
    }
    if (a.local) await A.g(dir, ['branch', '-D', a.nom]);
    return { ok: true, nom: a.nom, sha: a.sha, local: a.local, ...p };
  });
}

module.exports = { lire, creerTag, supprimerTag, apercuActualiser, actualiser, verifierRecup, recupererBranche, apercuSuppression, supprimerBranche };
