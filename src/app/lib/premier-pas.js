'use strict';
/* LE PREMIER PAS : une adresse collée, et ce qu'il faut pour en tirer un premier résultat.

   L'assistant de démarrage demandait cinq étapes avant de montrer quoi que ce soit. Ici, on part de ce que la
   personne a sous la main — l'adresse d'une merge request, d'un ticket ou d'un dépôt — et on en DÉDUIT le reste :
   la forge, son hôte, le projet, le numéro. `analyser` ne lit que le texte (aucune base, aucun réseau) ; `etat` dit,
   au vu des réglages et des dépôts suivis, ce qui manque encore pour avancer.

   Une adresse n'est jamais « presque » reconnue : ce qui ne ressemble à rien de connu rend `genre: null`, et
   l'écran le dit avec des exemples — deviner une forge enverrait un jeton au mauvais endroit. */
const db = require('../../db');
const forge = require('../../forge');
const jira = require('../../integrations/jira');
const { getConfig } = require('../../data/config');
const { nonFiable } = require('../../core/nonfiable');
const { t } = require('../../core/i18n');
const equipe = require('../../notes/equipe');
const datasync = require('../../data/datasync');

const RE_CLE = /^[A-Z][A-Z0-9_]+-\d+$/;
const sansFin = (s) => String(s || '').replace(/\/+$/, '');
const estLocal = (h) => /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(h);

/* Le chemin d'un projet : au moins deux segments, sans segment vide ni réservé. */
function projetValide(p) {
  const bouts = String(p || '').split('/');
  return bouts.length >= 2 && bouts.every((b) => /^[\w.][\w.-]*$/.test(b));
}

function analyserUrl(u) {
  const origine = u.origin;
  const chemin = decodeURIComponent(u.pathname).replace(/\/+$/, '');
  // Jira : …/browse/CLE, ou ?selectedIssue=CLE sur un tableau.
  let m = /^(.*)\/browse\/([A-Za-z][A-Za-z0-9_]+-\d+)$/.exec(chemin);
  if (m) return { genre: 'ticket', cle: m[2].toUpperCase(), jira_url: origine + m[1] };
  const choisi = u.searchParams.get('selectedIssue');
  if (choisi && RE_CLE.test(choisi.toUpperCase())) return { genre: 'ticket', cle: choisi.toUpperCase(), jira_url: origine };
  // GitLab : <projet>/-/merge_requests/<n> (le « /-/ » manque sur les vieilles instances).
  m = /^\/(.+?)(?:\/-)?\/merge_requests\/(\d+)(?:\/.*)?$/.exec(chemin);
  if (m && projetValide(m[1])) {
    return { genre: 'mr', forge: 'gitlab', hote: origine, projet: m[1], iid: Number(m[2]), url_depot: `${origine}/${m[1]}.git` };
  }
  // GitHub : <owner>/<repo>/pull/<n>.
  m = /^\/([^/]+\/[^/]+)\/pull\/(\d+)(?:\/.*)?$/.exec(chemin);
  if (m && projetValide(m[1])) {
    return { genre: 'mr', forge: 'github', hote: origine, projet: m[1], iid: Number(m[2]), url_depot: `${origine}/${m[1]}.git` };
  }
  // Un dépôt : son adresse web ou de clone. Tout ce qui porte « /-/ » est une page de GitLab, pas un dépôt.
  const projet = chemin.replace(/^\//, '').replace(/\.git$/i, '');
  if (!chemin.includes('/-/') && projetValide(projet)) {
    return { genre: 'depot', forge: null, hote: origine, projet, url_depot: `${origine}/${projet}.git` };
  }
  return { genre: null };
}

/* Ce que le texte désigne. `forge: null` sur un dépôt : seul l'hôte, comparé aux réglages, la donnera (`etat`). */
function analyser(adresse) {
  const s = String(adresse || '').trim();
  if (!s) return { genre: null };
  // L'invitation d'un collègue : `mergerie-equipe:<adresse du dépôt de données>`. Testée d'abord — l'adresse
  // qu'elle porte ressemble à celle d'un dépôt de code, et ce n'en est pas un.
  const invitee = equipe.adresseInvitee(s);
  if (invitee) return { genre: 'equipe', url: invitee };
  if (RE_CLE.test(s.toUpperCase())) return { genre: 'ticket', cle: s.toUpperCase(), jira_url: null };
  if (/^https?:\/\//i.test(s)) {
    let u;
    try { u = new URL(s); } catch { return { genre: null }; }
    return analyserUrl(u);
  }
  // git@hote:groupe/projet.git, ssh://git@hote/groupe/projet.git
  const ssh = /^(?:ssh:\/\/)?[\w.-]+@([\w.-]+)[:/](.+?)(?:\.git)?\/?$/i.exec(s);
  if (ssh && projetValide(ssh[2])) return { genre: 'depot', forge: null, hote: `https://${ssh[1]}`, projet: ssh[2], url_depot: s };
  // Un chemin absolu : un dépôt sur ce poste (le décor de démo, les tests). Aucune forge à connecter pour le lire.
  if (/^\/\S+$/.test(s)) {
    const projet = s.replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '');
    return { genre: 'depot', forge: 'gitlab', hote: null, projet, url_depot: s, local: true };
  }
  return { genre: null };
}

/* https, ou http vers ce poste seulement (les tests, une instance de développement). */
function adresseSure(url) {
  try { const u = new URL(url); return u.protocol === 'https:' || (u.protocol === 'http:' && estLocal(u.hostname)); } catch { return false; }
}
const hoteDe = (url) => { try { return new URL(url).host.toLowerCase(); } catch { return ''; } };

/* La forge d'un dépôt dont on n'a que l'hôte : celle des réglages si l'hôte est le sien, sinon le nom. */
function forgeDeLHote(a, cfg) {
  const h = hoteDe(a.hote);
  if (h && cfg.github_token && h === hoteDe(cfg.github_url || 'https://github.com')) return 'github';
  if (h && cfg.gitlab_url && h === hoteDe(cfg.gitlab_url)) return 'gitlab';
  return /github/i.test(h) ? 'github' : 'gitlab';
}

/* Où créer le jeton : la page de la forge, déjà remplie quand elle le permet. */
function lienJeton(nomForge, hote) {
  if (nomForge === 'github') return `${sansFin(hote || 'https://github.com')}/settings/tokens/new?scopes=repo&description=Mergerie`;
  return `${sansFin(hote)}/-/user_settings/personal_access_tokens?name=Mergerie&scopes=api,read_repository`;
}

/* Ce qui manque pour avancer. Rien n'est écrit ici : c'est l'écran qui enregistre le jeton (par la route des
   réglages, qui connaît le coffre et la politique) et ajoute le dépôt (par la route des dépôts). */
function etat(adresse, cfg = getConfig()) {
  const a = analyser(adresse);
  if (!a.genre) return a;
  if (a.genre === 'equipe') {
    /* Rien n'est joint ici : le rattachement (Réglages → Données partagées) montre ce qui arrive et ce qui part
       avant d'écrire. On refuse seulement ce qu'il refuserait de toute façon, et on dit si c'est déjà fait. */
    const out = { ...a, manque: {} };
    if (!datasync.adresseAdmise(a.url)) out.refus = 'equipe-adresse';
    else if (datasync.estConfigure()) out.refus = equipe.sansIdentifiants(cfg.data_repo_url) === a.url ? 'equipe-deja' : 'equipe-autre';
    return out;
  }
  const suivis = db.prepare('SELECT id, project, forge FROM repo ORDER BY project').all();
  const out = { ...a, depots_suivis: suivis.length };
  if (a.genre === 'ticket') {
    const configure = jira.isConfigured(cfg);
    // Une clé nue ne dit pas où est Jira : sans réglage, il faut aussi son adresse.
    out.jira_url = a.jira_url ? sansFin(a.jira_url) : (cfg.jira_url || null);
    /* Un Jira déjà réglé sur un AUTRE site : on ne remplace pas ses identifiants sur la foi d'une adresse collée. */
    if (configure && a.jira_url && hoteDe(a.jira_url) !== hoteDe(cfg.jira_url)) out.refus = 'autre-jira';
    // Comme pour la forge : pas d'identifiants vers un Jira en clair, hors poste local.
    if (!configure && out.jira_url && !adresseSure(out.jira_url)) out.refus = 'http';
    out.manque = { jira: !configure, jira_url: !out.jira_url, depot: suivis.length === 0 };
    out.lien_jeton = 'https://id.atlassian.com/manage-profile/security/api-tokens';
    return out;
  }
  out.forge = a.forge || forgeDeLHote(a, cfg);
  const suivi = suivis.find((r) => r.project === a.projet && (r.forge || 'gitlab') === out.forge) || null;
  out.depot = suivi ? { id: suivi.id, project: suivi.project } : null;
  if (a.local) { out.manque = { forge: null }; return out; }
  const configuree = forge.isConfigured(cfg, out.forge);
  /* UNE SEULE INSTANCE PAR FORGE. Une adresse sur un autre hôte que celui des réglages ne se connecte pas d'ici :
     on écraserait la connexion existante — c'est une décision pour Réglages → Git. */
  const reglee = out.forge === 'github' ? (cfg.github_url || 'https://github.com') : cfg.gitlab_url;
  if (configuree && hoteDe(reglee) !== hoteDe(a.hote)) out.refus = 'autre-forge';
  out.manque = { forge: configuree ? null : out.forge };
  out.lien_jeton = lienJeton(out.forge, a.hote);
  /* Une forge hébergée ne se joint qu'en https ; `http` reste permis pour un hôte local (les tests, une instance
     de développement) — on ne poserait pas un jeton sur une adresse en clair. */
  if (!adresseSure(a.hote)) out.refus = 'http';
  return out;
}

/* LA CONSIGNE D'UNE SESSION NÉE D'UN TICKET COLLÉ. Ailleurs (Jira → « Faire coder l'IA »), le texte du ticket
   est relu dans la fenêtre de session avant de partir ; ici la session part d'un clic. Tout ce qui vient de Jira
   — titre, description, commentaire technique, demande écrite dans le ticket — est donc enveloppé comme DONNÉE
   (`nonFiable`), et seule la consigne fixe reste dehors : rendre un plan. */
function consigneDuTicket(issue) {
  const { demande, context } = jira.demandeTicket(issue);
  const donnee = nonFiable(`ticket ${issue.key}`, [context, demande].map((x) => String(x || '').trim()).filter(Boolean).join('\n\n'));
  // La consigne d'abord : c'est elle que la carte de la session montre, le ticket suit.
  return [t('onboard.pp.ticket.demande'), t('task.jira.context-header', { key: issue.key }), donnee].filter(Boolean).join('\n\n');
}

module.exports = { analyser, etat, lienJeton, consigneDuTicket };
