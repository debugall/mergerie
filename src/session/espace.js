'use strict';
/* L'ESPACE DE TRAVAIL D'UNE SESSION COMMUNE (« Un seul agent pour tous les dépôts »).
 *
 * Une session de codage — ou hors dépôt — à plusieurs dépôts lance d'ordinaire une passe d'agent par dépôt, isolée.
 * En session commune, UN agent travaille dans tous à la fois : il peut corriger une librairie, revenir au projet,
 * réessayer. Il lui faut un dossier où tous les dépôts sont côte à côte : un lien symbolique par dépôt, sous un nom
 * court et stable, dans un dossier propre à la session. Ce module ne sait que ça — nommer, poser les liens, écrire
 * la consigne qui décrit l'espace ; la passe elle-même vit dans le runner (`taskrunner` / `localcoder`).
 */
const fs = require('fs');
const path = require('path');

/** Réservé : le sous-dossier des dépôts de contexte (lecture seule) et celui des pièces jointes. */
const RESERVES = new Set(['contexte', 'ai-dev-tools-internal']);

/** Un segment de chemin en nom de dossier sûr : pas de séparateur, pas de `.`/`..`, rien d'exotique. */
function nettoyer(s) {
  const n = String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 80);
  return n && !RESERVES.has(n.toLowerCase()) ? n : (n ? `${n}-depot` : 'depot');
}

/**
 * LES NOMS DANS L'ESPACE. `unites` : `[{ id, chemin, nom? }]` dans l'ordre des lignes — `chemin` est le chemin du
 * projet (`grp/libs/lib-a`) ou d'un dossier local (`/home/moi/dev/lib-a`), `nom` le nom déjà figé s'il y en a un.
 *
 * - le NOM COURT (dernier segment) par défaut : c'est ainsi qu'on parle d'un dépôt voisin, et ce qu'un
 *   `composer.json` écrira en `../lib-a` ;
 * - en COLLISION seulement, les unités en collision remontent d'un segment, puis d'un autre… (`libs-lib-a`,
 *   `autre-lib-a`), les autres gardant leur nom court ;
 * - un nom DÉJÀ FIGÉ ne bouge jamais : ajouter un dépôt plus tard ne renomme pas les autres (l'agent qui reprend
 *   sa session retrouve ses chemins). Un nouveau venu qui tomberait sur un nom figé prend un suffixe.
 *
 * Rend une Map id → nom.
 */
function nommer(unites) {
  const out = new Map();
  const pris = new Set();
  for (const u of unites) {
    if (u.nom) { out.set(u.id, u.nom); pris.add(u.nom.toLowerCase()); }
  }
  const nouveaux = unites.filter((u) => !u.nom);
  const segments = (u) => String(u.chemin || '').split(/[\\/]+/).filter(Boolean);
  const nomA = (u, profondeur) => nettoyer(segments(u).slice(-profondeur).join('-')) || `depot-${u.id}`;
  const profondeurs = new Map(nouveaux.map((u) => [u.id, 1]));
  // Remonter d'un segment les seules unités en collision, jusqu'à ce que tout soit distinct (ou qu'on ne puisse plus).
  for (let tour = 0; tour < 12; tour += 1) {
    const parNom = new Map();
    for (const u of nouveaux) {
      const n = nomA(u, profondeurs.get(u.id)).toLowerCase();
      if (!parNom.has(n)) parNom.set(n, []);
      parNom.get(n).push(u);
    }
    let bouge = false;
    for (const [n, liste] of parNom) {
      const collision = liste.length > 1 || pris.has(n);
      if (!collision) continue;
      for (const u of liste) {
        if (profondeurs.get(u.id) < segments(u).length) { profondeurs.set(u.id, profondeurs.get(u.id) + 1); bouge = true; }
      }
    }
    if (!bouge) break;
  }
  for (const u of nouveaux) {
    let nom = nomA(u, profondeurs.get(u.id));
    let i = 2;
    while (pris.has(nom.toLowerCase())) { nom = `${nomA(u, profondeurs.get(u.id))}-${i}`; i += 1; }
    pris.add(nom.toLowerCase());
    out.set(u.id, nom);
  }
  return out;
}

/**
 * POSER L'ESPACE : `dossier` (créé s'il manque), un lien par unité `{ nom, cwd }` vers son clone ou son dossier.
 * Un lien qui pointe ailleurs est refait ; une entrée qui n'est pas un lien (un vrai dossier laissé là par
 * erreur) est remplacée — le dossier de l'espace n'appartient qu'à Mergerie. Les liens d'unités retirées de la
 * session disparaissent : l'agent ne doit pas voir un dépôt qui n'en fait plus partie.
 */
function poser(dossier, unites) {
  fs.mkdirSync(dossier, { recursive: true });
  const voulus = new Set(unites.map((u) => u.nom));
  for (const e of fs.readdirSync(dossier, { withFileTypes: true })) {
    if (RESERVES.has(e.name.toLowerCase()) || voulus.has(e.name)) continue;
    if (e.isSymbolicLink()) fs.rmSync(path.join(dossier, e.name), { force: true });
  }
  for (const u of unites) {
    const lien = path.join(dossier, u.nom);
    let actuel = null;
    try { actuel = fs.readlinkSync(lien); } catch { actuel = null; }
    if (actuel && path.resolve(dossier, actuel) === path.resolve(u.cwd)) continue;
    fs.rmSync(lien, { recursive: true, force: true });
    fs.symlinkSync(u.cwd, lien, 'dir');
  }
  return dossier;
}

/**
 * LA CONSIGNE DE L'ESPACE, à la place du bloc de périmètre par cible. Les dépôts à plat, sans principal : quand
 * l'un l'est, c'est la demande de l'utilisateur qui le dit. `unite` : `dépôt` ou `dossier`.
 * `unites` : `[{ nom, libelle, branche }]`.
 */
function blocEspaceCommun({ unites, unite = 'dépôt', avecGit = true }) {
  const pluriel = `${unite}s`;
  const lignes = unites.map((u) => `- \`${u.nom}/\` — ${u.libelle}${u.branche ? `, branche \`${u.branche}\`` : ''}`).join('\n');
  return `ESPACE DE TRAVAIL COMMUN — cette session porte sur ${unites.length} ${pluriel}, tous présents dans le `
    + `dossier courant, chacun dans son sous-dossier :\n${lignes}\n\n`
    + `Tu peux lire et modifier TOUS ces ${pluriel}. Un changement dans l'un peut en exiger un dans un autre `
    + `(une librairie qu'un projet utilise, une API et ses clients) : fais-le, puis reviens vérifier là où le `
    + `besoin est apparu — autant de fois que nécessaire.\n\n`
    + (avecGit
      ? 'Ne commite rien, ne pousse rien et ne change pas de branche : Mergerie commitera chaque '
        + `${unite} modifié à la fin de ta passe, sur sa branche. `
      : '')
    + `N'écris rien en dehors de ces ${pluriel}.\n\n`
    + `Termine ta réponse par un bilan par ${unite} : ce que tu y as changé, et pourquoi (« rien » s'il n'a pas `
    + 'eu besoin de changer).';
}

/** « Ce suivi porte d'abord sur … » : un suivi envoyé depuis la ligne d'un dépôt, en session commune. */
function enTeteFocus(noms, unite = 'dépôt') {
  if (!noms || !noms.length) return '';
  const liste = noms.map((n) => `\`${n}/\``).join(', ');
  return `Ce suivi porte d'abord sur ${noms.length > 1 ? `les ${unite}s` : `le ${unite}`} ${liste} — `
    + `touche les autres si c'est nécessaire.\n\n`;
}

/** Les consignes permanentes de chaque unité, regroupées : une seule fois quand toutes ont les mêmes. */
function consignesRegroupees(parUnite) {
  const avec = parUnite.filter((u) => String(u.consignes || '').trim());
  if (!avec.length) return '';
  const distinctes = new Set(avec.map((u) => u.consignes.trim()));
  if (distinctes.size === 1 && avec.length === parUnite.length) return [...distinctes][0];
  return avec.map((u) => `Pour \`${u.nom}/\` :\n${u.consignes.trim()}`).join('\n\n');
}

module.exports = { nommer, poser, blocEspaceCommun, enTeteFocus, consignesRegroupees, nettoyer };
