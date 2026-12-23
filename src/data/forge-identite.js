'use strict';
/* Qui je suis sur chaque forge — mémorisé, parce que l’écran le demande souvent.
   Extrait de server.js (réorganisation de src/ par couches) : les corps sont ceux du serveur, au mot près. */
const configModule = require('./config');
const { getConfig, updateConfig } = configModule;
const forge = require('../forge');

/* Compte associé au jeton d'une forge. Sert à reconnaître MES commentaires, donc ceux que
   je peux modifier. Mis en cache : sans cela, chaque ouverture de rapport ajouterait un
   aller-retour réseau pour une réponse qui ne change jamais. Un échec n'est pas une erreur —
   il rend simplement les commentaires non modifiables, ce qui est le repli sûr. */
const meCache = new Map();               // forge -> { username, name, at }
const ME_TTL_MS = 30 * 60 * 1000;
/* Le compte du jeton, par forge. On garde le PSEUDO **et** le nom affiché : les merge requests
   stockent l'un ou l'autre selon la forge (GitLab pose `author.name`, GitHub le `login`), et
   savoir « est-ce la mienne ? » demande de pouvoir reconnaître les deux. */
async function forgeIdentite(nomForge) {
  const hit = meCache.get(nomForge);
  if (hit && Date.now() - hit.at < ME_TTL_MS) return hit;
  try {
    const u = await forge.clientFor(nomForge).currentUser(getConfig());
    const ident = { username: (u && u.username) || '', name: (u && u.name) || '', at: Date.now() };
    meCache.set(nomForge, ident);
    return ident;
  } catch { return { username: '', name: '', at: 0 }; }
}
async function forgeUsername(mr) {
  return (await forgeIdentite(forge.forgeOf(mr))).username;
}

/* Mon compte sur chaque forge configurée — `{ gitlab: { username, name }, github: … }`. Une
   forge injoignable ou sans jeton est simplement absente. */
async function mesIdentites() {
  const cfg = getConfig();
  const out = {};
  if (cfg.gitlab_url && cfg.access_token) out.gitlab = await forgeIdentite('gitlab');
  if (cfg.github_token) out.github = await forgeIdentite('github');
  for (const k of Object.keys(out)) delete out[k].at;
  return out;
}
/* Les mêmes, en une liste de noms : ce que le brief compare aux auteurs, relecteurs, assignés. */
async function mesNoms() {
  const ids = await mesIdentites();
  return [...new Set(Object.values(ids).flatMap((i) => [i && i.username, i && i.name]).filter(Boolean))];
}

/* EST-ELLE DE MOI ? La forge stocke tantôt le pseudo, tantôt le nom affiché — GitLab pose
   `author.name`, GitHub le `login` — et une installation peut suivre les deux forges. On
   reconnaît donc les deux formes, comme le filtre « mes merge requests » de l'écran. Le compte
   vient du JETON de la forge de cette merge request : c'est la seule définition de « moi » qui
   ne dépende d'aucune convention de nommage. */
async function mrDeMoi(mr) {
  const auteur = String(mr.author || '').trim().toLowerCase();
  const pseudo = String(mr.author_username || '').trim().toLowerCase();
  if (!auteur && !pseudo) return false;
  const moi = await forgeIdentite(forge.forgeOf(mr));
  /* L'IDENTIFIANT D'ABORD : le nom affiché se change en deux clics, et « Alice Martin » chez un
     inconnu suffisait à passer pour Alice. Le nom ne sert que de repli, pour une MR découverte
     avant que l'identifiant ne soit relevé. */
  if (pseudo && moi.username) return pseudo === String(moi.username).trim().toLowerCase();
  const noms = [moi.username, moi.name].filter(Boolean).map((v) => String(v).trim().toLowerCase());
  if (!noms.length) return null;      // compte inconnu : on ne peut pas trancher (≠ « pas de moi »)
  return noms.includes(auteur);
}

module.exports = {
  mrDeMoi, meCache, ME_TTL_MS, forgeIdentite, forgeUsername, mesIdentites, mesNoms,
};
