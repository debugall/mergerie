'use strict';
// @ts-check
/* Aiguillage de forge : GitLab ou GitHub, dépôt par dépôt.

   RÈGLE DU PROJET : aucun module n'appelle `gitlab.js` ou `github.js` en direct.
   On passe toujours par `clientFor(repo)`, qui renvoie le client de la forge du
   dépôt. Les deux clients exposent la MÊME interface et la même forme de données
   (celle historiquement produite par gitlab.js), si bien que l'appelant n'a aucune
   branche `if (github)` à écrire.

   `repo` est n'importe quelle ligne portant une colonne `forge` : une ligne `repo`,
   ou une jointure qui remonte `repo.forge AS forge` (mr, task_target…). Une valeur
   absente vaut 'gitlab' : les dépôts créés avant l'arrivée de GitHub restent valides
   sans migration de données. */

const gitlab = require('./gitlab');
const github = require('./github');

const FORGES = ['gitlab', 'github'];

function forgeOf(repo) {
  const f = repo && typeof repo === 'object' ? repo.forge : repo;
  return f === 'github' ? 'github' : 'gitlab';
}

function clientFor(repo) {
  return forgeOf(repo) === 'github' ? github : gitlab;
}

// Normalise une forge saisie côté API (défaut : gitlab, jamais d'erreur).
function normalizeForge(value) {
  return FORGES.includes(String(value || '').trim()) ? String(value).trim() : 'gitlab';
}

// Une forge est utilisable si sa connexion est renseignée.
function isConfigured(cfg, forge) {
  return forgeOf(forge) === 'github'
    ? !!(cfg && cfg.github_token)
    : !!(cfg && cfg.gitlab_url && cfg.access_token);
}

/* LES HÔTES À SURVEILLER (`core/joignable.js`) : une entrée par forge configurée — son nom, l'adresse de son API,
   sa sonde. Qui démarre l'application les déclare ; un dépôt cloné en ssh sur le même hôte suit le même état. */
function sondes(cfg) {
  const out = [];
  if (isConfigured(cfg, 'gitlab')) out.push({ forge: 'gitlab', nom: 'GitLab', url: gitlab.apiBase(cfg), sonde: () => gitlab.sonde(cfg) });
  if (isConfigured(cfg, 'github')) out.push({ forge: 'github', nom: 'GitHub', url: github.apiBase(cfg), alias: [github.webBase(cfg)], sonde: () => github.sonde(cfg) });
  return out;
}
/* L'adresse dont l'état dit si la forge de ce dépôt est joignable (`joignable.injoignable(adresse)`). */
const adresseDe = (cfg, repo) => (forgeOf(repo) === 'github' ? github.apiBase(cfg) : gitlab.apiBase(cfg));

// Libellé affichable (messages d'erreur, logs).
function label(forge) {
  return forgeOf(forge) === 'github' ? 'GitHub' : 'GitLab';
}

/* URL web d'une ref, pour les liens de l'onglet Git. GitLab : /-/tree|tags/<name>. */
function refUrl(cfg, repo, kind, name) {
  if (forgeOf(repo) === 'github') return github.refWebUrl(cfg, repo.project || repo, kind, name);
  const base = String(cfg.gitlab_url || '').replace(/\/+$/, '');
  const proj = gitlab.normalizeProject(repo.project || repo);
  const seg = kind === 'tag' ? 'tags' : 'tree';
  return `${base}/${proj}/-/${seg}/${encodeURIComponent(name)}`;
}

/* L'appartenance d'un jeton GitHub à une organisation (identité de l'agent Copilot, P2) : propre à GitHub, pas au
   dépôt — ce n'est pas une méthode du contrat commun des clients. */
const appartenanceGithub = (args) => github.appartenanceOrganisation(args);
/* Les droits et l'expiration du jeton d'une forge (P8) : même forme des deux côtés, `null` sans jeton. */
const infoJeton = (cfg, forge) => (forgeOf(forge) === 'github' ? github.infoJeton(cfg) : gitlab.infoJeton(cfg));

/* UN TEXTE QU'ON N'A PAS ÉCRIT SOI-MÊME NE DOIT PAS COMMANDER LA FORGE. GitLab exécute, avec le jeton de qui
   publie, toute ligne d'un commentaire de la forme `/commande` (`/merge`, `/approve`, `/assign @x`). Un rapport
   écrit par un agent qui a lu du code inconnu, ou un gabarit venu du dépôt partagé, peut en porter une. On la
   désarme sans changer ce qui s'affiche : une barre oblique échappée hors d'un bloc de code (Markdown rend « / »),
   un espace de largeur nulle dedans (une barre inverse s'y verrait). Seules les lignes qui ONT la forme d'une
   commande sont touchées — `// commentaire` et `/usr/bin/x` restent tels quels. Sans effet sur GitHub. */
function sansActionRapide(texte) {
  let dansBloc = false;
  // Les retours chariot d'abord : GitLab les lit comme des fins de ligne, `/merge\r` passerait sinon entre les mailles.
  return String(texte == null ? '' : texte).replace(/\r\n?/g, '\n').split('\n').map((ligne) => {
    if (/^\s*(```|~~~)/.test(ligne)) { dansBloc = !dansBloc; return ligne; }
    return ligne.replace(/^(\s*)\/(?=[a-z_]+(?:\s|$))/i, dansBloc ? '$1\u200b/' : '$1\\/');
  }).join('\n');
}

module.exports = { FORGES, forgeOf, clientFor, normalizeForge, isConfigured, label, refUrl, sondes, adresseDe, sansActionRapide, appartenanceGithub, infoJeton, gitlab, github };
