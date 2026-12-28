'use strict';
/* LE DÉPÔT DE DONNÉES PARTAGÉ — git comme moyen de transport, et rien d'autre.
 *
 * `src/store.js` a fait du dossier `data/shared/` la source de vérité : une entité, un fichier,
 * format déterministe. Ce module lui ajoute la seule chose qui manque pour qu'une ÉQUIPE s'en
 * serve : un dépôt git commun, qu'on tire et qu'on pousse tout seul.
 *
 * POURQUOI GIT, ET PAS UN SERVEUR. Il n'y a rien à installer, rien à administrer, rien à
 * sauvegarder à part : l'équipe a déjà une forge, des droits, des sauvegardes et un historique.
 * On gagne en prime « qui a décidé quoi, et quand », sans écrire une ligne pour ça.
 *
 * CE QUI REND LA CHOSE VIVABLE, ET QUI EST LE VRAI SUJET :
 *
 * — LES CONFLITS SONT RARES PAR CONSTRUCTION. Un fichier par entité, nommé par un ULID ou une
 *   clé naturelle : deux postes ne touchent le même fichier que s'ils ont vraiment modifié la
 *   même chose. Une review de plus, une note de plus, un agent de plus n'entrent jamais en
 *   collision.
 * — UN CONFLIT NE BLOQUE JAMAIS. On prend la version DISTANTE, on réapplique la sienne si elle
 *   est plus récente, sinon on la met de côté et on prévient. Jamais de `<<<<<<<` dans le dépôt,
 *   jamais de rebase en plan, jamais un utilisateur devant une commande git.
 * — HORS LIGNE, TOUT MARCHE. Les commits sont locaux ; le `pull` échoue en silence, le pied de
 *   page passe à l'orange, et le retard se rattrape au retour. Le mode mono-poste — URL vide —
 *   n'est que ce cas-là, sans dépôt distant.
 *
 * CE QUE CE MODULE NE FAIT PAS : lire ou écrire des lignes. Il ne connaît que des fichiers et
 * des commits, et délègue toute traduction à `store`.
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const db = require('../db');
const store = require('./store');
const registre = require('./store-registry');
const identite = require('../core/identite');
const { etat } = require('./localstate');
const { SHARED_DIR } = require('../core/paths');
const { getConfig } = require('./config');
const gitcore = require('../git/git');
const i18n = require('../core/i18n');
const politique = require('../core/politique');
const garde = require('./partage-garde');
const brancheProtegee = require('./partage-branche');
const filtre = require('./partage-filtre');

const execFileP = promisify(execFile);

/* L'octet nul : `%x00` dans le format de `git log`. Il ne peut apparaître ni dans un nom de
   fichier ni dans un nom de personne, donc il sépare sans ambiguïté. */
const SEPARATEUR_AUTEUR = String.fromCharCode(0);

/* Regrouper les écritures : une review, c'est trois fichiers et une merge request touchée. Sans
   regroupement, on produirait quatre commits pour un seul geste, et l'historique — la seule
   chose que git nous offre gratuitement — deviendrait illisible. Trois secondes après la
   DERNIÈRE écriture, pas après la première : une autosauvegarde qui frappe toutes les secondes
   ne doit pas produire un commit par frappe. */
const REGROUPEMENT_MS = 3000;
const TENTATIVES_PUSH = 3;

/* ---------- Le direct ----------
 * Entre « j'écris » et « mon collègue le voit », presque tout était de l'attente : trois secondes avant le commit, le
 * tour qui pousse (30 s), le tour d'en face qui reçoit (30 s). Le travail de git, lui, tient en une ou deux secondes.
 * On retire donc l'attente, sans sonder plus fort en permanence :
 * — UN COMMIT GROUPÉ PART AUSSITÔT (`tourBientot`) : il n'attend plus le tour périodique pour être poussé ;
 * — UNE PAROLE N'ATTEND PAS TROIS SECONDES : un message de fil (`TABLES_VIVES`) est un geste entier à lui seul, son
 *   commit part après `REGROUPEMENT_VIF_MS` — sauf si une écriture ordinaire attend déjà, qui garde ses trois secondes ;
 * — PENDANT UNE DISCUSSION, ON ÉCOUTE : tant qu'un fil a bougé depuis moins de `VIF_MS` (écrit ici, reçu, ou affiché
 *   à l'écran — `eveiller`), une sonde `ls-remote` demande toutes les `SONDE_MS` si la branche a bougé. Une référence
 *   lue, rien de transféré ; le tour ne part que si la tête distante n'est plus celle qu'on connaît. Hors discussion,
 *   la sonde ne fait rien et la cadence réglée reste seule à battre. */
const REGROUPEMENT_VIF_MS = 400;
const TABLES_VIVES = new Set(['session_message']);
const CHEMIN_VIF = /^sessions\/[^/]+\/fil\//;
const VIF_MS = 10 * 60 * 1000;
const SONDE_MS = 2000;
let vifJusqua = 0;
let minuterieSonde = null;
let sondeEnCours = false;
let tourRedemande = false;
let ecritureLente = false;       // une écriture ordinaire attend son commit : le regroupement reste à trois secondes
const estVif = () => Date.now() < vifJusqua;
/** Une discussion est en cours : la sonde écoute pendant `VIF_MS`. */
function eveiller() {
  if (!estConfigure()) return false;
  vifJusqua = Date.now() + VIF_MS;
  return true;
}

let minuterieCommit = null;
let minuterieTour = null;
/* L'instant du prochain tour, en millisecondes epoch. `0` = la boucle ne tourne pas. */
let prochainTour = 0;
let enCours = false;
let dernierMessage = null;

/* UN SEUL GIT À LA FOIS DANS CE DÉPÔT.
 *
 * Trois choses écrivent dans `data/shared` sans se connaître : le tour périodique, le commit
 * groupé armé trois secondes après la dernière écriture, et le rattachement demandé à l'écran.
 * Deux d'entre elles en même temps, et git rend `Unable to create index.lock: File exists` —
 * concrètement, c'est le geste de l'utilisateur qui échoue parce qu'une minuterie avait pris le
 * verrou une seconde plus tôt. `enCours` ne protégeait que le tour CONTRE LUI-MÊME.
 *
 * On les met donc à la file : une demande ATTEND son tour au lieu d'échouer, et l'ordre est
 * celui des demandes. La file survit à une opération qui échoue — sinon la première panne de
 * réseau bloquerait tout ce qui suit.
 */
let file = Promise.resolve();
function seul(fn) {
  const suite = file.then(fn);
  file = suite.then(() => {}, () => {});
  return suite;
}

/* LES PORTES PUBLIQUES PASSENT PAR LA FILE, les appels internes par la version nue :
   `rattacher` commite lui-même, et se remettre en file derrière soi ne se débloquerait jamais. */
const commiter = (message = null) => seul(() => commiterMaintenant(message));
const rattacher = (options = {}) => seul(() => rattacherMaintenant(options));
const etatSync = {
  configure: false, enAvance: 0, enRetard: 0, dernierPull: null, dernierPush: null,
  erreur: null, conflits: 0,
};

/* ---------- git, en tout petit ---------- */

/* Un runner à nous, et non `src/git.js` : celui-ci passe par `proc`, la mécanique d'annulation
   des JOBS. Une synchronisation de fond n'est pas un job — l'utilisateur qui arrête une review
   ne doit pas arrêter la synchronisation, et inversement.
   DURCI COMME PARTOUT AILLEURS (plan_secure.md, lot C, S5) : `git/git.js` retire déjà les
   hooks, `fsmonitor` et le transport `ext::`, et filtre l'environnement en liste blanche — un
   `fetch`/`pull --rebase`/`commit`/`rebase --continue` sur le dépôt de DONNÉES en profite
   maintenant lui aussi, alors qu'il tournait jusqu'ici avec `process.env` entier et sans aucune
   des deux protections. */
async function git(args, opts = {}) {
  gitcore.controlerReseau(args, opts.cwd || SHARED_DIR);   // P7 : l'hôte du dépôt partagé sous la politique
  const { stdout } = await execFileP('git', gitcore.argsDurcis(['-c', 'core.symlinks=false', ...args]), {
    cwd: opts.cwd || SHARED_DIR,
    timeout: opts.timeout || 120000,
    maxBuffer: 32 * 1024 * 1024,
    env: {
      ...gitcore.envGit(),
      GIT_ASKPASS: 'echo',
      /* Les seuls transports d'un dépôt d'équipe. `ext::` (une commande), `fd::`, `http://` en
         clair : refusés par git lui-même, quoi qu'on lui passe. */
      GIT_ALLOW_PROTOCOL: 'https:ssh:file',
      ...(opts.env || {}),
    },
  });
  /* `trim()` PAR DÉFAUT — un sha, une liste de fichiers, un compteur se lisent mieux nus —, mais
     JAMAIS sur un CONTENU. Le store écrit des fichiers déterministes, terminés par un saut de
     ligne ; rendre `git show` rogné, c'est reposer un fichier qui n'est plus celui que le store
     écrirait, et tout export complet le réécrirait ensuite pour un octet. */
  return opts.brut ? String(stdout || '') : String(stdout || '').trim();
}

const gitOu = async (args, defaut = '', opts = {}) => {
  try { return await git(args, opts); } catch { return defaut; }
};

/** La sortie telle quelle : pour tout ce qui est un contenu de fichier et non une information. */
const gitBrut = async (args, defaut = '') => gitOu(args, defaut, { brut: true });

const estDepot = () => fs.existsSync(path.join(SHARED_DIR, '.git'));

/* ---------- Réglages et état ---------- */

const config = () => getConfig();
/* UN ARGUMENT DE `git` NE PEUT PAS COMMENCER PAR UN TIRET.
 *
 * L'adresse et la branche partent telles quelles dans `git ls-remote`, `git fetch` et
 * `git remote add`. Une valeur comme `--upload-pack=<commande>` n'y serait pas lue comme une
 * adresse mais comme une OPTION, c'est-à-dire une commande exécutée sur ce poste. Et l'adresse
 * ne vient pas que des réglages : `GET /api/data-sync/preview?url=…` la prend dans l'URL, donc
 * n'importe quelle page ouverte dans le navigateur peut l'appeler. On refuse le tiret d'entrée
 * plutôt que de compter sur un `--` à chaque appel — un oubli y serait invisible.
 */
const sansOption = (v) => {
  const brut = String(v || '').trim();
  return brut.startsWith('-') ? '' : brut;
};
/* Une ADRESSE, pas seulement une valeur sans tiret : la branche passe par `sansOption`, l'URL
   par ceci — une branche nommée « equipe » n'a pas de schéma et ne doit pas en exiger un. */
const sansOptionAdresse = (v) => {
  const brut = sansOption(v);
  return adresseAdmise(brut) ? brut : '';
};

const { adresseAdmise } = require('../core/garde');
/* Une adresse ENREGISTRÉE que la règle refuse (d'avant elle) suspend la synchro — et on le DIT,
   une fois : sans ça, le poste repassait en mono-poste sans un mot. L'URL n'est pas journalisée,
   elle peut porter des identifiants. */
let refusDit = false;
const urlDepot = () => {
  const brut = sansOption(config().data_repo_url);
  const admise = sansOptionAdresse(brut);
  if (brut && !admise && !refusDit) {
    refusDit = true;
    console.log('[datasync] adresse du dépôt de données refusée (schéma non admis : https, ssh, git@, chemin absolu ou file://) — synchro suspendue ; corrigez-la dans Réglages → Données partagées');
  }
  if (admise) refusDit = false;
  return admise;
};
const branche = () => sansOption(config().data_repo_branch) || 'main';
const cadenceMs = () => Math.max(10, Number(config().data_sync_seconds) || 30) * 1000;

/** Le partage est-il demandé ? URL vide = mono-poste, et rien de ce module ne tourne. */
const estConfigure = () => Boolean(urlDepot());

/* ---------- L'ADRESSE WEB D'UN FICHIER DU DÉPÔT DE DONNÉES ----------
 *
 * Le dépôt de données est un dépôt comme un autre sur la forge : ses fichiers ont une adresse
 * de navigation, et c'est elle qu'on donne à l'équipe — « le rapport est là » vaut mieux que
 * six cents lignes recopiées dans un commentaire, et le lien suit les passes suivantes.
 *
 * L'URL de CLONE peut prendre trois formes : `git@hote:groupe/projet.git`, `ssh://…` ou
 * `https://…`. On en tire l'adresse de navigation — et au passage on jette ce qui ne doit
 * JAMAIS sortir : un identifiant ou un jeton glissé dans l'URL (`https://oauth2:glpat-…@…`).
 * Un lien publié sur une merge request est lu par toute l'équipe et archivé par la forge ;
 * un secret qui y passerait serait à révoquer, pas à effacer. */
function baseWeb(url) {
  const u = String(url || '').trim().replace(/\.git$/i, '');
  if (!u) return '';
  const scp = /^[^/]+@([^:/]+):(.+)$/.exec(u);            // git@hote:groupe/projet
  if (scp) return `https://${scp[1].toLowerCase()}/${scp[2].replace(/^\/+/, '')}`;
  try {
    const p = new URL(u);
    const chemin = p.pathname.replace(/\/+$/, '');
    // `origin` n'emporte ni l'utilisateur ni le mot de passe : c'est ce qui protège le jeton.
    if (p.protocol === 'http:' || p.protocol === 'https:') return `${p.origin}${chemin}`;
    return `https://${p.hostname.toLowerCase()}${chemin}`;  // ssh:// → le port n'est pas celui du web
  } catch { return ''; }
}

/* GitLab range ses fichiers sous `/-/blob/`, GitHub sous `/blob/`. On reconnaît GitHub à son
   hôte — celui du réglage `github_url` quand il est posé (GitHub Enterprise), « github.com »
   sinon — et on retombe sinon sur la forme GitLab, celle de la forge de référence du projet. */
function estGitHub(base, cfg) {
  const hote = (v) => { try { return new URL(v).hostname.toLowerCase(); } catch { return ''; } };
  const h = hote(base);
  if (!h) return false;
  return h === 'github.com' || h === hote(String((cfg && cfg.github_url) || ''));
}

/* Ce qui reste à échapper une fois le chemin découpé : l'espace, et surtout `#` et `?`, qui
   couperaient l'URL en deux. `encodeURI` laisse les `/` tranquilles — on veut des segments. */
const echapper = (v) => encodeURI(String(v)).replace(/#/g, '%23').replace(/\?/g, '%3F');

/**
 * L'adresse web d'un fichier du dépôt de données, ou `null` si aucun dépôt n'est configuré.
 * Le chemin est celui du dépôt (`reviews/gitlab/grp/app/42/01J….md`).
 */
function lienFichier(chemin) {
  /* EN DÉMO, LE DÉPÔT DE DONNÉES EST UN DOSSIER — un dépôt nu posé à côté de la base, pour que
     la synchro se joue pour de vrai sans qu'une requête sorte de la machine. Un dossier n'a pas
     d'adresse web, et le bouton n'aurait donc rien à montrer : on rend celle qu'aurait le même
     dépôt sur une forge, comme la démo le fait déjà pour ses dépôts de code (`gitlab.demo`, une
     machine qui n'existe pas). Ce qui est montré est la FORME du lien, et elle est exacte. */
  const base = process.env.MERGERIE_DEMO === '1'
    ? 'https://gitlab.demo/equipe/mergerie-data'
    : baseWeb(urlDepot());
  if (!base || !chemin) return null;
  const segment = estGitHub(base, config()) ? 'blob' : '-/blob';
  return `${base}/${segment}/${echapper(branche())}/${echapper(chemin)}`;
}

/** Ce que le pied de page affiche : deux compteurs, deux dates, et la raison d'un ennui. */
function statut() {
  return {
    ...etatSync,
    configure: estConfigure(),
    clone: estDepot(),
    branch: branche(),
    identite: identite.identite(),
    /* QUAND A LIEU LE PROCHAIN TOUR. La boucle bat côté serveur ; l'écran, lui, ne peut que la
       deviner — et deviner mal, puisque la cadence se règle. On le dit donc, pour que le pied de
       page réponde à « c'est parti ? dans combien de temps ? » sans qu'on ait à cliquer. */
    prochain: prochainTour ? new Date(prochainTour).toISOString() : null,
    cadence: Math.round(cadenceMs() / 1000),
    // Une discussion est en cours : la sonde écoute, et l'écran relit plus souvent (voir « Le direct »).
    vif: estVif(),
  };
}

/* ---------- CE QUE CE CODE SAIT LIRE, et le rattrapage quand il en sait plus qu'hier ----------
 *
 * L'HYDRATATION EST INCRÉMENTALE : elle applique les fichiers qui ont changé depuis le dernier
 * repère. Un champ ajouté aux réglages partagés n'est donc compris que pour les fichiers qui
 * changeront APRÈS la montée de version — celui qui portait déjà la valeur a été lu par l'ancien
 * code, qui l'a ignorée, et le repère est passé devant. Le fichier n'a plus à changer : le
 * réglage reste donc éternellement à sa valeur locale, et redémarrer n'y change rien.
 *
 * C'est ce qui est arrivé à « publier le lien plutôt que le rapport » : `settings.json` le
 * portait à « 1 » dans le dépôt, le poste voisin l'avait déjà hydraté avec la version d'avant, et
 * la case restait décochée sans que rien ne soit en panne.
 *
 * On garde donc une SIGNATURE de ce que le code comprend — la version du paquet, et la liste des
 * champs partagés de `config`, qui est la seule table dont les champs sont déclarés un par un.
 * Quand elle change, on relit TOUT une fois. `hydraterTout()` est le bon outil : elle applique ce
 * que les fichiers disent et n'enlève rien, ce qu'on veut exactement après une montée de version.
 */
const CLE_FORMAT = 'format_compris';
function signatureFormat() {
  const champs = ((registre.pour('config') || {}).partagees || []).slice().sort().join(',');
  // eslint-disable-next-line global-require
  const { version } = require('../../package.json');
  return `${version}|${champs}`;
}

/**
 * À appeler UNE FOIS au démarrage, après avoir écoulé la file (les écritures locales en attente
 * doivent être dans les fichiers avant qu'on les relise). Rend le bilan de l'hydratation si elle
 * a eu lieu, `null` sinon.
 */
function rattraperFormat() {
  if (!estConfigure() || !estDepot()) return null;
  const attendue = signatureFormat();
  if (etat.lire('data', 'repo', CLE_FORMAT) === attendue) return null;
  const bilan = store.hydraterTout();
  etat.ecrire('data', 'repo', CLE_FORMAT, attendue);
  return bilan;
}

/* ---------- Message de commit ---------- */

/* EN ANGLAIS ET SUR UNE LIGNE, comme les commits du code. Généré, parce que personne n'écrira un
   message à chaque todo cochée — mais généré À PARTIR DU GESTE, pas du fichier : « note "Prod
   deploy" » se relit dans six mois, « update 3 files » non. */
function messagePour(table, row) {
  const e = registre.pour(table);
  if (e && e.commitMessage) {
    try { return e.commitMessage(row, store.contexte()); } catch { /* on retombe sur le générique */ }
  }
  return `${table.replace(/_/g, ' ')} ${row && (row.slug || row.name || row.title || row.uid) ? String(row.slug || row.name || row.title || row.uid).slice(0, 60) : ''}`.trim();
}

/* ---------- Marquer, commiter ---------- */

/**
 * Une écriture a eu lieu : le dépôt est sale. On ne commite pas tout de suite — on attend que
 * le geste soit fini (§ REGROUPEMENT_MS).
 */
function marquerSale(message, table = null) {
  if (!estConfigure()) return;
  dernierMessage = message || dernierMessage;
  const vive = TABLES_VIVES.has(table);
  if (vive) eveiller(); else ecritureLente = true;
  if (minuterieCommit) clearTimeout(minuterieCommit);
  minuterieCommit = setTimeout(() => {
    minuterieCommit = null;
    ecritureLente = false;
    // Commité, donc envoyé : le tour périodique n'est plus qu'un filet.
    commiter().then((fait) => { if (fait) tourBientot(); }).catch(() => {});
  }, ecritureLente ? REGROUPEMENT_MS : REGROUPEMENT_VIF_MS);
  if (minuterieCommit.unref) minuterieCommit.unref();
}

/** Commite ce qui a changé dans le dépôt de données. Sans rien à commiter, ne fait rien. */
async function commiterMaintenant(message = null) {
  if (!estDepot()) return false;
  /* CE QUI N'EST PAS ENCORE ÉCRIT NE PEUT PAS ÊTRE COMMITÉ. On écoule la file avant de regarder
     ce qui a changé : sinon un commit partirait sans la modification qui l'a déclenché. */
  try { if (store.enRetard()) store.ecouler(); } catch { /* le tour suivant réessaiera */ }
  const qui = identite.identite();
  /* PAS D'IDENTITÉ GIT, PAS DE COMMIT. Un historique dont l'auteur est « unknown » ne répond pas
     à « qui a reviewé ça ? », et c'est la seule chose qu'on lui demande. On le dit dans l'état,
     et l'écran des réglages le montre — plutôt que d'écrire un historique inutilisable. */
  if (!qui.ok) { etatSync.erreur = 'git-identity'; return false; }
  await git(['add', '-A']);
  const enAttente = await gitOu(['diff', '--cached', '--name-only'], '');
  if (!enAttente) return false;
  const texte = (message || dernierMessage || 'update shared data').replace(/\s+/g, ' ').trim().slice(0, 72);
  // P5 : signature exigée sans clé configurée — on reçoit toujours, on n'envoie plus, et on le dit.
  if (!(await garde.peutSigner(git))) { etatSync.erreur = i18n.t('err.politique.partage.signature-cle'); return false; }
  dernierMessage = null;
  await git(['-c', `user.name=${qui.name}`, '-c', `user.email=${qui.email || 'mergerie@local'}`,
    'commit', '-m', texte, ...garde.argsCommit()]);
  await majCompteurs();
  return true;
}

/* ---------- Le tour : fetch, pull --rebase, hydrater, push ---------- */

/** Le dernier commit dont on a hydraté les fichiers. Local : il décrit CETTE base. */
const dernierHydrate = () => etat.lire('data', 'repo', 'hydrated_at');
const poserHydrate = (sha) => etat.ecrire('data', 'repo', 'hydrated_at', sha);

async function majCompteurs() {
  const sortie = await gitOu(['rev-list', '--left-right', '--count', `origin/${branche()}...HEAD`], '0\t0');
  const [retard, avance] = sortie.split(/\s+/).map((n) => Number(n) || 0);
  etatSync.enRetard = retard;
  etatSync.enAvance = avance;
}

/**
 * N'hydrate QUE ce qui a bougé. Une hydratation complète relit des milliers de fichiers ; après
 * un `pull` ordinaire, trois ont changé. Si le dernier commit hydraté n'est plus dans
 * l'historique — clone neuf, `reset`, base supprimée —, on repart de zéro.
 */
async function hydraterDepuis(avant, apres) {
  if (!avant || avant === apres) {
    if (!avant) { const bilan = store.hydraterTout(); poserHydrate(apres); return bilan; }
    return { ecrits: 0, supprimes: 0, orphelins: [] };
  }
  const connu = await gitOu(['cat-file', '-e', `${avant}^{commit}`], null).then(() => true).catch(() => false);
  const diff = connu === false ? null : await gitOu(['diff', '--name-only', `${avant}..${apres}`], null);
  if (diff === null) { const bilan = store.hydraterTout(); poserHydrate(apres); return bilan; }
  const fichiers = diff.split('\n').map((x) => x.trim()).filter(Boolean);
  const bilan = fichiers.length ? store.hydraterFichiers(fichiers) : { ecrits: 0, supprimes: 0, orphelins: [] };
  if (fichiers.some((f) => CHEMIN_VIF.test(f))) bilan.vif = true;
  if (fichiers.length) journaliserHydratation(apres, fichiers);
  if (fichiers.length) await garde.journaliserImport(git, avant, apres, fichiers.length);
  poserHydrate(apres);
  return bilan;
}

/* LE JOURNAL DE CE QUI EST ENTRÉ DANS LA BASE, par commit hydraté. C'est le signal le plus fiable
   de « ce que l'équipe a fait pendant mon absence » : il ne dépend d'aucune horloge que la
   mienne, là où les dates écrites par les collègues peuvent être fausses. Quatre-vingt-dix jours,
   puis oubli ; au plus deux mille chemins par commit. */
const JOURNAL_HYDRATATION_JOURS = 90;
function journaliserHydratation(sha, fichiers) {
  try {
    etat.ecrire('data', `hydrated:${sha}`, 'files', JSON.stringify(fichiers.slice(0, 2000)));
    const limite = new Date(Date.now() - JOURNAL_HYDRATATION_JOURS * 86400e3).toISOString();
    db.prepare("DELETE FROM local_state WHERE kind = 'data' AND ref LIKE 'hydrated:%' AND updated_at < ?").run(limite);
  } catch { /* un journal qui manque ne doit pas faire échouer une synchro */ }
}

/** Les fichiers entrés par la synchro depuis une date : `[{ at, files }]`, du plus récent au plus ancien. */
function hydratesDepuis(depuis) {
  const lignes = db.prepare("SELECT ref, value, updated_at FROM local_state WHERE kind = 'data' AND ref LIKE 'hydrated:%' AND updated_at >= ? ORDER BY updated_at DESC").all(depuis);
  return lignes.map((l) => { let files = []; try { files = JSON.parse(l.value || '[]'); } catch { files = []; } return { at: l.updated_at, files }; });
}

/**
 * Un tour complet. Jamais deux en même temps : une synchronisation qui se chevauche produit
 * exactement le genre de rebase à moitié fait qu'on veut éviter.
 */
/* UN `.gitmodules` À LA RACINE DU DÉPÔT DE DONNÉES N'EST JAMAIS SUIVI (plan_secure.md, lot C,
   point 1). Un sous-module pointe vers un AUTRE dépôt, que `git submodule update` cloner+checkout
   sans qu'on l'ait demandé — Mergerie ne lance jamais `submodule`, mais sa seule PRÉSENCE
   suspend la synchro plutôt que de la traiter comme un fichier de plus, en le disant clairement. */
const gitmodulesPresent = () => fs.existsSync(path.join(SHARED_DIR, '.gitmodules'));

async function tourMaintenant() {
  const bilan = { pull: false, push: false, hydrate: null, conflits: [] };
  if (gitmodulesPresent()) {
    etatSync.erreur = i18n.t('err.datasync.gitmodules');
    return bilan;
  }
  try {
    // Si l'on a accepté de dire sa dépense, c'est le moment : avant de regarder ce qui a changé.
    try { exporterUsage(); } catch { /* la dépense n'est pas une raison d'échouer une synchro */ }
    /* UN TOUR COMMITE CE QUI ATTEND — sinon il ne peut rien pousser.
     *
     * La file d'écritures est écoulée par le serveur à la fin de chaque requête NON-GET, et
     * `marquerSale` arme alors le commit groupé. Tout ce qui est écrit HORS d'une requête ne
     * passe donc par personne : une découverte de MR, une review qui se termine, une session
     * qui commite, la veille Jira. Leur travail restait dans la file, aucun commit n'était
     * armé, et le tour suivant ne trouvait rien à pousser — la synchro automatique tournait
     * en rond pendant que le bouton « Synchroniser », lui, commitait d'abord et envoyait tout.
     * C'est ce que l'utilisateur voyait : « ça ne part que quand je clique ».
     *
     * Le tour fait donc maintenant le même geste que le bouton. Sans rien à commiter, c'est un
     * `git add -A` suivi d'un `diff --cached` vide : le prix d'une boucle qui se suffit. */
    try { await commiterMaintenant(); } catch { /* le tour suivant réessaiera */ }
    await git(['fetch', 'origin', branche()]);
    await majCompteurs();
    // P5 : la branche protégée, les commits signés — avant d'intégrer quoi que ce soit.
    const garde5 = await gardesAvantIntegration();
    if (garde5) { etatSync.erreur = garde5; return bilan; }
    // P5 : l'historique a été réécrit par l'administration (purge) — on repart de la nouvelle histoire.
    const reecrite = await garde.reecritureAnnoncee(git, `origin/${branche()}`, dernierHydrate());
    if (reecrite) { await recaler(reecrite); bilan.recale = true; }
    /* « RIEN À ÉCHANGER » NE VEUT PAS DIRE « RIEN À FAIRE ». Une base neuve devant un clone déjà
       à jour est à ↑0 ↓0 : on sortait donc ici, avant la branche qui hydrate quand ce poste n'a
       jamais hydraté — et « supprime `reviewer.db`, tout revient des fichiers » était faux tant
       qu'on n'avait pas cliqué « Cloner / rattacher ». Pire, dans cet état la première
       suppression locale faisait balayer un dossier que plus aucune ligne ne protégeait. */
    if (!etatSync.enRetard && !etatSync.enAvance && dernierHydrate()) {
      etatSync.erreur = null; etatSync.dernierPull = new Date().toISOString(); return bilan;
    }

    let refusPush = null;
    for (let essai = 0; essai < TENTATIVES_PUSH; essai++) {
      const avant = await gitOu(['rev-parse', 'HEAD'], '');
      if (etatSync.enRetard) {
        const conflits = await rebaser();
        bilan.conflits.push(...conflits);
        bilan.pull = true;
      }
      const apres = await gitOu(['rev-parse', 'HEAD'], '');
      if (apres !== avant || !dernierHydrate()) {
        bilan.hydrate = await hydraterDepuis(dernierHydrate(), apres);
        // Un fil vient d'arriver : la suite de la conversation ne doit pas attendre la cadence.
        if (bilan.hydrate && bilan.hydrate.vif) eveiller();
        /* UNE HYDRATATION REFUSÉE SE VOIT. Le store a gardé les lignes plutôt que d'appliquer
           une disparition massive ; sans le dire ici, l'écran afficherait « à jour » alors que
           le dépôt et la base ne racontent plus la même chose. */
        if (bilan.hydrate && bilan.hydrate.refuses) etatSync.erreur = bilan.hydrate.raison;
        // « par qui » : on ne relit que les commits nouveaux, pas tout l'historique.
        await majAuteurs(avant && apres !== avant ? `${avant}..${apres}` : null);
      }
      await majCompteurs();
      if (!etatSync.enAvance) break;
      try {
        const envoyes = etatSync.enAvance;
        await git(['push', 'origin', `HEAD:${branche()}`]);
        bilan.push = true;
        etatSync.dernierPush = new Date().toISOString();
        require('../core/events').emit('partage.envoi', { commits: envoyes, branche: branche(), categories: (require('./categories').actives() || { categories: null }).categories }).catch(() => {});
        /* ET LES COMPTEURS SUIVENT. Ils avaient été relus JUSTE AVANT le push — c'est ainsi
           qu'on décide de pousser — et plus après : le pied de page annonçait donc « ↑1 » sur
           un dépôt qui venait d'envoyer, jusqu'au tour suivant. Un compteur qui ment sur ce
           qu'on vient de faire, on cesse vite de le regarder ; et ce qui le lit pour décider —
           « le rapport est-il vraiment sur la forge ? » — se trompait avec lui. */
        await majCompteurs();
        refusPush = null;
        break;
      } catch (e) {
        refusPush = String((e && e.message) || e).slice(0, 300);
        /* Quelqu'un a poussé entre-temps. On refait un tour. Après trois essais on ABANDONNE
           POUR CETTE FOIS — les commits restent locaux, donc rien n'est perdu, et le tour
           suivant réessaiera. Boucler indéfiniment sur un dépôt très actif bloquerait le
           serveur pour un gain nul. */
        await git(['fetch', 'origin', branche()]);
        await majCompteurs();
      }
    }
    etatSync.dernierPull = new Date().toISOString();
    // …sauf si l'hydratation vient de refuser quelque chose : cette raison-là doit rester.
    if (!(bilan.hydrate && bilan.hydrate.refuses)) etatSync.erreur = null;
    /* UN PUSH QUI ÉCHOUE À CHAQUE ESSAI SE DIT. Branche protégée, accès en lecture seule : le
       tour s'achevait sans erreur, et l'écran restait « à jour » avec un ↑1 éternel. Encore en
       avance après les essais, c'est un refus — on garde sa raison. */
    if (refusPush && etatSync.enAvance) etatSync.erreur = refusPush;
  } catch (e) {
    /* HORS LIGNE EST LE CAS NORMAL, pas une panne : on note la raison, le pied de page passe à
       l'orange, et le prochain tour réessaie. Rien n'est perdu — tout est commité localement. */
    etatSync.erreur = String(e.message || e).slice(0, 300);
  } finally {
    etatSync.conflits = db.prepare("SELECT COUNT(*) n FROM local_state WHERE kind = 'conflict'").get().n;
  }
  return bilan;
}

/* UN TOUR EN RETARD NE SE RATTRAPE PAS. Le tour périodique qui tombe pendant qu'un autre geste
   travaille est SAUTÉ, pas mis en file : il repassera dans quelques secondes, et empiler des
   tours identiques derrière un rattachement lent ne ferait que les rejouer pour rien. Les
   gestes de l'utilisateur, eux, attendent — eux, on les a demandés. */
/* LA POLITIQUE DE L'ORGANISATION SUR LE PARTAGE (secu_action_plan.md, P0). `partage.actif: false` coupe
   tout échange ; `partage.depot_impose` se compare à l'`origin` RÉEL du clone, pas à l'URL des réglages :
   c'est vers `origin` que partent `fetch` et `push`. Rend la raison du refus, ou `null`. */
async function refusPolitique(adresse) {
  if (politique.parametre('partage', 'actif') === false) return 'inactif';
  const impose = politique.parametre('partage', 'depot_impose');
  if (!impose) return null;
  const reelle = adresse != null ? adresse : await gitOu(['remote', 'get-url', 'origin'], '');
  return politique.normaliserUrl(reelle) === politique.normaliserUrl(impose) ? null : 'depot';
}
let dernierRefus = null;

/* SE RECALER APRÈS UNE RÉÉCRITURE ANNONCÉE (P5). Nos commits non envoyés sont abandonnés — leur contenu est
   en base —, on repart de l'origine, on hydrate (les pierres tombales retirent ce qui a été purgé), puis on
   réexporte ce qui n'y est pas encore : exactement le rattachement d'un poste qui rejoint l'équipe. */
async function recaler(marqueur) {
  await gitOu(['rebase', '--abort'], '');
  await git(['reset', '--hard', `origin/${branche()}`]);
  const sha = await gitOu(['rev-parse', 'HEAD'], '');
  store.hydraterTout();
  poserHydrate(sha);
  store.exporterTout();
  await commiterMaintenant('realign after history rewrite');
  poserHydrate(await gitOu(['rev-parse', 'HEAD'], sha));
  garde.reecritureAppliquee(marqueur.id);
  await majCompteurs();
}

/* P5 : ce qui doit tenir AVANT d'intégrer l'origine — sinon rien n'entre et rien ne part, et l'écran dit pourquoi.
   Rend le message, ou `null`. Dit une fois par raison à l'audit. */
let dernierRefusGarde = null;
async function gardesAvantIntegration() {
  let refus = null;
  const brancheRefus = await brancheProtegee.verifier(urlDepot(), branche());
  if (brancheRefus) refus = { cle: `branche-${brancheRefus}`, detail: { branche: branche() } };
  if (!refus) {
    const s = await garde.verifierSignatures(git, `origin/${branche()}`);
    if (s) refus = { cle: `signature-${s.raison}`, detail: { sha: s.sha ? String(s.sha).slice(0, 12) : '' } };
  }
  if (!refus) { dernierRefusGarde = null; return null; }
  const cle = `${refus.cle}:${refus.detail.sha || ''}`;
  if (dernierRefusGarde !== cle) politique.signalerRefus('partage', { raison: refus.cle, ...refus.detail });
  dernierRefusGarde = cle;
  return i18n.t(`err.politique.partage.${refus.cle}`, refus.detail);
}

function tour() {
  if (!estConfigure() || !estDepot() || enCours) return Promise.resolve(null);
  enCours = true;
  return seul(async () => {
    const refus = await refusPolitique();
    if (refus) {
      etatSync.erreur = i18n.t(`err.politique.partage.${refus}`);
      // Dit une fois par raison, pas à chaque tour : la boucle repasse toutes les 30 s.
      if (dernierRefus !== refus) politique.signalerRefus('partage', { raison: refus });
      dernierRefus = refus;
      return null;
    }
    dernierRefus = null;
    const bilan = await tourMaintenant();
    // P5 : signature exigée sans clé — le tour a reçu, mais rien de ce poste ne part : ça reste dit.
    if (!etatSync.erreur && !(await garde.peutSigner(git))) etatSync.erreur = i18n.t('err.politique.partage.signature-cle');
    return bilan;
  }).finally(() => {
    enCours = false;
    // Demandé pendant qu'on travaillait (un commit de plus à envoyer) : on repart, une fois.
    if (tourRedemande) { tourRedemande = false; setImmediate(() => tour().catch(() => {})); }
  });
}

/** Un tour dès que possible : tout de suite, ou juste après celui qui tourne. */
function tourBientot() {
  if (enCours) { tourRedemande = true; return; }
  tour().catch(() => {});
}

/* LA SONDE. `ls-remote` ne prend pas le verrou de l'index et ne transfère rien : elle passe hors de la file, et se
   tait pendant un tour. Une panne de réseau n'est pas une erreur à afficher — le tour périodique la dira. */
async function sonder() {
  if (!estVif() || enCours || sondeEnCours || !estConfigure() || !estDepot()) return false;
  sondeEnCours = true;
  try {
    if (await refusPolitique()) return false;
    const sortie = await gitOu(['ls-remote', 'origin', `refs/heads/${branche()}`], '', { timeout: 15000 });
    const distant = (sortie.split(/\s+/)[0] || '').trim();
    if (!/^[0-9a-f]{40,64}$/.test(distant)) return false;
    const connu = await gitOu(['rev-parse', `refs/remotes/origin/${branche()}`], '');
    if (distant === connu) return false;
    tourBientot();
    return true;
  } finally { sondeEnCours = false; }
}

/* ---------- Conflits : jamais de blocage, jamais de marqueur ---------- */

/**
 * `pull --rebase`, et s'il coince : LA VERSION DISTANTE GAGNE d'abord, puis on réapplique la
 * sienne si elle est plus récente. Ce choix n'est pas arbitraire — il rend la situation
 * toujours réparable d'un clic, là où un rebase interrompu demande de savoir ce qu'est un
 * rebase. La version écrasée n'est jamais perdue : elle est gardée, et l'écran le dit.
 */
/* UN REBASE EN COURS SE LIT SUR LE DISQUE : git y pose `rebase-merge/` (le rebase interactif,
   celui qu'utilise `pull --rebase`) ou `rebase-apply/`. C'est la seule façon de savoir s'il
   reste des commits à rejouer — le code de sortie de `--continue` dit seulement que CETTE
   étape-là a échoué. */
const rebaseEnCours = () => fs.existsSync(path.join(SHARED_DIR, '.git', 'rebase-merge'))
  || fs.existsSync(path.join(SHARED_DIR, '.git', 'rebase-apply'));

/* Autant d'étapes que de commits locaux en attente, et une marge. Borné pour ne pas tourner
   indéfiniment si git refuse d'avancer pour une raison qu'on n'a pas prévue. */
const MAX_ETAPES_REBASE = 40;

async function rebaser() {
  const conflits = [];
  try {
    if (garde.signature()) {
      /* P5 : sous signature, on rejoue sur l'origine DÉJÀ VÉRIFIÉE — un `pull` irait la rechercher, et intégrerait
         ce qui aurait été poussé entre la vérification et lui. Revérifiée ici : le tour peut avoir refait un fetch. */
      const s = await garde.verifierSignatures(git, `origin/${branche()}`);
      if (s) throw new Error(i18n.t(`err.politique.partage.signature-${s.raison}`, { sha: String(s.sha || '').slice(0, 12) }));
      await git([...garde.optionsSignature(), 'rebase', `origin/${branche()}`]);
    } else {
      await git(['pull', '--rebase', 'origin', branche()]);
    }
    return conflits;
  } catch {
    /* On est au milieu d'un rebase — et PENDANT UN REBASE, « ours » et « theirs » sont
       INVERSÉS par rapport à un merge. Git rejoue nos commits par-dessus les leurs : la branche
       en place est donc celle d'EN FACE (`--ours`, étape 2), et le commit qu'on est en train
       d'appliquer est le NÔTRE (`--theirs`, étape 3). Prendre `--theirs` ici, comme on le
       ferait pour un merge, garderait sa propre version en croyant prendre celle du voisin —
       et le conflit reviendrait au tour suivant, en boucle. */
    /* UN REBASE COINCE AUTANT DE FOIS QU'IL A DE COMMITS À REJOUER. On n'en résolvait qu'un :
       deux sauvegardes de la même note avant une synchro, et le second commit rebutait le
       `--continue`. On abandonnait alors le rebase, les versions écrasées n'étaient même pas
       gardées (elles ne l'étaient qu'après un `--continue` réussi), et le tour suivant rejouait
       la même scène — le poste restait « ↑2 » pour toujours, sans un mot à l'écran.
       On boucle donc tant que le rebase est en cours, en accumulant les versions au fur et à
       mesure. */
    for (let etape = 0; etape < MAX_ETAPES_REBASE && rebaseEnCours(); etape += 1) {
      const enConflit = (await gitOu(['diff', '--name-only', '--diff-filter=U'], ''))
        .split('\n').map((x) => x.trim()).filter(Boolean);
      for (const fichier of enConflit) {
        /* P5 : un fichier que l'administration a enterré (pierre tombale) ne revient pas par notre commit. */
        if (filtre.tombe(fichier) || filtre.tombe(fichier.replace(/\.json$/, '.md'))) {
          await gitOu(['rm', '-q', '-f', '--', fichier], '');
          continue;
        }
        const mienne = await gitBrut(['show', `:3:${fichier}`], null); // étape 3 = le commit rejoué
        await gitOu(['checkout', '--ours', '--', fichier], '');        // étape 2 = ce qui est déjà en place
        await gitOu(['add', '--', fichier], '');
        conflits.push({ fichier, mienne });
      }
      try {
        await git([...garde.optionsSignature(), '-c', 'core.editor=true', 'rebase', '--continue']);
      } catch {
        /* DEUX RAISONS D'ÉCHOUER ICI, et une seule est un problème. Si la résolution a rendu le
           commit rejoué VIDE — on a pris la version d'en face, qui contenait déjà tout —, git
           refuse de continuer et attend un `--skip` : ce commit n'a plus rien à apporter. S'il
           reste des fichiers en conflit, c'est l'étape suivante, et le tour de boucle la prend. */
        if (!(await gitOu(['diff', '--name-only', '--diff-filter=U'], ''))) {
          await gitOu(['rebase', '--skip'], '');
        }
      }
    }
    if (rebaseEnCours()) {
      /* Dernier recours : on abandonne plutôt que de laisser le dépôt dans un état que personne
         ne saura défaire. Les commits locaux restent — rien n'est perdu — et on ne garde AUCUNE
         « version écrasée » : rien n'a été écrasé, puisque le rebase n'a pas eu lieu. */
      await gitOu(['rebase', '--abort'], '');
      etatSync.erreur = 'rebase impossible : trop d’étapes en conflit, les commits restent locaux';
      return [];
    }
    for (const c of conflits) garderVersionEcrasee(c);
    return conflits;
  }
}

/** Garde la version écrasée, pour que l'écran puisse proposer de la reprendre. */
function garderVersionEcrasee({ fichier, mienne }) {
  if (!mienne) return;
  etat.ecrire('conflict', fichier, 'mine', mienne.slice(0, 200000));
  etat.ecrire('conflict', fichier, 'at', new Date().toISOString());
}

/* LES CONFLITS SE COMPTENT EN OBJETS, PAS EN FICHIERS. Une page de notes en produit DEUX — son
   corps et son `.json` jumeau —, et l'utilisateur, lui, a modifié UNE page. Lui en montrer deux
   lui demanderait de comprendre notre format de stockage pour répondre deux fois à la même
   question. On regroupe donc sur le fichier principal du document. */
function conflitsGardes() {
  const lignes = db.prepare(
    "SELECT ref AS fichier, value AS at FROM local_state WHERE kind = 'conflict' AND key = 'at' ORDER BY value DESC",
  ).all();
  const parDocument = new Map();
  for (const l of lignes) {
    const cle = store.versMd(l.fichier);
    if (!parDocument.has(cle)) parDocument.set(cle, { fichier: cle, at: l.at, fichiers: [] });
    const doc = parDocument.get(cle);
    doc.fichiers.push(l.fichier);
    // La version de l'utilisateur à MONTRER est celle du corps, pas celle des métadonnées.
    if (l.fichier === cle || doc.mienne === undefined) doc.mienne = etat.lire('conflict', l.fichier, 'mine');
  }
  return [...parDocument.values()];
}

/** Reprendre SA version : on réécrit les fichiers du document, le tour suivant les commitera. */
function reprendreVersion(cle) {
  const doc = conflitsGardes().find((c) => c.fichier === cle);
  if (!doc) return false;
  const repris = [];
  for (const fichier of doc.fichiers) {
    const mienne = etat.lire('conflict', fichier, 'mine');
    if (mienne !== null) { store.ecrireFichier(fichier, mienne); repris.push(fichier); }
    etat.oublier('conflict', fichier);
  }
  /* LE FICHIER REPOSÉ DOIT REDEVENIR LA LIGNE. Sans ça, l'écran continuerait d'afficher la
     version du voisin — celle que le rebase avait fait gagner — pendant que le dépôt, lui,
     porterait de nouveau la sienne : deux vérités, et l'utilisateur croirait son clic perdu. */
  if (repris.length) { try { store.hydraterFichiers(repris); } catch { /* le tour suivant relira */ } }
  marquerSale(`restore ${cle}`);
  return true;
}

/** Oublier un conflit sans rien reprendre — « garder la leur ». */
function oublierConflit(cle) {
  const doc = conflitsGardes().find((c) => c.fichier === cle);
  if (!doc) return false;
  for (const fichier of doc.fichiers) etat.oublier('conflict', fichier);
  return true;
}

/* ---------- LA DÉPENSE, SI ON VEUT BIEN LA DIRE ----------
 *
 * `usage` reste LOCAL : c'est la dépense d'un abonnement personnel, et rien n'oblige à la
 * publier. Coché, on n'envoie qu'un TOTAL PAR JOUR — jamais le détail par appel, qui dirait ce
 * qu'on a demandé et à quelle heure. C'est la différence entre « l'équipe sait ce qu'elle
 * dépense » et « l'équipe sait ce que je fais de mes journées ».
 *
 * Le fichier est nommé par l'identité git et par le mois : un fichier par personne et par mois,
 * donc deux postes n'écrivent jamais le même — aucun conflit possible.
 */
function exporterUsage() {
  const cfg = config();
  const qui = identite.identite();
  if (String(cfg.usage_share || '0') !== '1' || !qui.ok) return 0;
  const dossier = String(qui.name).replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 60) || 'inconnu';
  /* Trois mois glissants : au-delà, on réécrirait chaque jour des fichiers que plus personne ne
     regarde, et chaque réécriture est un commit. */
  const depuis = new Date(Date.now() - 92 * 86400000).toISOString();
  const lignes = db.prepare(`SELECT substr(created_at, 1, 10) AS jour, kind,
      COUNT(*) AS appels, SUM(tokens_est) AS tokens, SUM(COALESCE(cost_usd, 0)) AS cout
    FROM usage WHERE created_at >= ? GROUP BY jour, kind ORDER BY jour`).all(depuis);
  const parMois = new Map();
  for (const l of lignes) {
    const mois = l.jour.slice(0, 7);
    if (!parMois.has(mois)) parMois.set(mois, { who: qui.name, month: mois, days: {} });
    const doc = parMois.get(mois);
    if (!doc.days[l.jour]) doc.days[l.jour] = {};
    doc.days[l.jour][l.kind] = {
      calls: l.appels,
      tokens: l.tokens || 0,
      cost_usd: Math.round((l.cout || 0) * 10000) / 10000,
    };
  }
  for (const [mois, doc] of parMois) store.ecrireFichier(`usage/${dossier}/${mois}.json`, store.serialize(doc));
  return parMois.size;
}

/* ---------- QUI A ÉCRIT ÇA ----------
 *
 * « par Claire » sur une carte de review ne demande AUCUNE colonne : le fichier a été commité par
 * quelqu'un, et git le sait. Inventer une colonne `author` à côté, ce serait une seconde vérité à
 * tenir alignée — et elle mentirait le jour où quelqu'un corrige le fichier à la main.
 *
 * On ne relance pas `git log` à chaque affichage, en revanche : une liste de reviews en
 * demanderait cinquante, et elle se redessine toutes les secondes et demie. Le nom est donc mis
 * en cache dans `local_state`, et rafraîchi pour les seuls fichiers qu'un `pull` a touchés.
 */
const AUTEUR = 'author';
/* LA FRAÎCHEUR D'UN POSTE : la date du dernier commit de chaque auteur dans le dépôt de données —
   relevée par le même `git log` que les auteurs des fichiers, mise en cache ici (`author_last`,
   ref = l'auteur). C'est ce que la page Équipe appelle « dernière synchro il y a … » : l'état
   d'un travail partagé, jamais une mesure de la personne. */
const AUTEUR_DERNIER = 'author_last';
const fraicheurAuteurs = () => etat.carte(AUTEUR_DERNIER, 'at');

/** Le nom de qui a écrit ce fichier en dernier, ou `null`. Lu du cache. */
const auteurDe = (relatif) => etat.lire(AUTEUR, relatif, 'name');

/** Les auteurs de plusieurs fichiers d'un coup — pour une liste, une seule requete. */
/* `createur` : celui qui a PARTAGÉ — le premier à avoir écrit le fichier —, et non le dernier.
   Les deux se confondent pour une session (seul son auteur y écrit) ; pas pour une page de
   notes, que l'équipe corrige : « partagé par » et « qui peut la retirer » parlent du premier.
   Faute de premier connu (fichier relu avant que ce poste ne le retienne), le dernier. */
function auteursDe(relatifs, { createur = false } = {}) {
  const dernier = etat.carte(AUTEUR, 'name');
  const premier = createur ? etat.carte(AUTEUR, 'first') : null;
  return new Map(relatifs.map((r) => [r, (premier && premier.get(r)) || dernier.get(r) || null]));
}

/**
 * Relit les auteurs des fichiers touchés entre deux commits. Un seul `git log` : l'auteur sort
 * préfixé d'un octet nul — impossible dans un nom de fichier —, suivi des fichiers de son
 * commit. On garde le PREMIER vu pour chaque fichier : `git log` va du plus récent au plus
 * ancien, donc c'est bien le dernier à avoir écrit.
 */
async function majAuteurs(plage) {
  if (!estDepot()) return 0;
  const brut = await gitOu(['log', '--format=%x00%an%x01%ct', '--name-only', ...(plage ? [plage] : ['-2000'])], '');
  if (!brut) return 0;
  const vus = new Map();
  const plusAnciens = new Map();   // les fichiers de la plage, dont on cherchera le premier auteur
  const derniers = new Map();      // auteur → date (s) de son commit le plus récent vu
  let courant = null;
  for (const ligne of brut.split('\n')) {
    if (ligne.startsWith(SEPARATEUR_AUTEUR)) {
      const [nom, ts] = ligne.slice(1).split('\u0001');
      courant = String(nom || '').trim();
      const t0 = Number(ts);
      if (courant && Number.isFinite(t0) && (derniers.get(courant) || 0) < t0) derniers.set(courant, t0);
      continue;
    }
    const f = ligne.trim();
    if (!f || !courant) continue;
    plusAnciens.set(f, courant);
    if (vus.has(f)) continue;
    vus.set(f, courant);
  }
  /* LE PREMIER AUTEUR, celui qui a partagé. La plage relue ne contient que les commits REÇUS :
     le plus ancien d'entre eux n'est pas forcément celui qui a créé le fichier (ma page, que
     Claire vient de corriger). On le demande donc à git, une fois par fichier — l'ajout le plus
     récent, pour qu'un objet retiré puis repartagé nomme qui l'a repartagé. */
  const premiersConnus = etat.carte(AUTEUR, 'first');
  const premiers = new Map();
  for (const [f, plusAncien] of plusAnciens) {
    if (premiersConnus.has(f)) continue;
    // Relecture de tout l'historique : le plus ancien vu EST le premier, sans appel de plus.
    if (!plage) { premiers.set(f, plusAncien); continue; }
    const ajout = await gitOu(['log', '--diff-filter=A', '--format=%an', '-1', '--', f], '');
    const nom = String(ajout || '').split('\n')[0].trim();
    if (nom) premiers.set(f, nom);
  }
  const dejaLa = etat.carte(AUTEUR_DERNIER, 'at');
  db.transaction(() => {
    for (const [f, nom] of vus) etat.ecrire(AUTEUR, f, 'name', nom);
    for (const [f, nom] of premiers) etat.ecrire(AUTEUR, f, 'first', nom);
    for (const [nom, ts] of derniers) {
      const iso = new Date(ts * 1000).toISOString();
      if (!dejaLa.has(nom) || dejaLa.get(nom) < iso) etat.ecrire(AUTEUR_DERNIER, nom, 'at', iso);
    }
  })();
  return vus.size;
}

/* ---------- L'HISTOIRE D'UN FICHIER ----------
 *
 * C'est le seul service que git rend GRATUITEMENT et qu'il faut prendre : « qui a écrit ça, et
 * qu'est-ce qu'il y avait avant ? ». Aucune table à tenir, aucun champ à remplir — l'information
 * existe déjà parce qu'on est passé par git, et la montrer ne coûte qu'un appel.
 *
 * Bornée à quarante entrées : on veut relire les derniers changements d'une page, pas auditer
 * trois ans. */
async function historique(relatif, limite = 40) {
  if (!estDepot()) return [];
  const brut = await gitOu(['log', `-${Math.max(1, Math.min(200, limite))}`,
    '--format=%H%x1f%an%x1f%aI%x1f%s', '--', relatif], '');
  return brut.split('\n').filter(Boolean).map((l) => {
    const [sha, auteur, date, sujet] = l.split('\u001f');
    return { sha, auteur, date, sujet };
  });
}

/** Le diff d'UN commit sur CE fichier — pas le commit entier, qui en touche souvent d'autres. */
async function diffDe(relatif, sha) {
  if (!estDepot() || !/^[0-9a-f]{7,40}$/i.test(String(sha))) return '';
  return gitOu(['show', '--format=', '--patch', String(sha), '--', relatif], '');
}

/** Le contenu du fichier À un commit donné — ce qu'on remet si l'on veut revenir en arrière. */
async function contenuA(relatif, sha) {
  if (!estDepot() || !/^[0-9a-f]{7,40}$/i.test(String(sha))) return null;
  return gitBrut(['show', `${String(sha)}:${relatif}`], null);
}

/* CE QUE LE DISTANT PORTE DÉJÀ. Un `ls-remote` suffit — on ne clone rien pour répondre à
   « est-ce que je vais initialiser, ou rejoindre ? ». Sans réseau, on ne sait pas, et on le dit
   plutôt que d'affirmer l'un ou l'autre. */
async function distantPourvu(url) {
  const adresse = sansOptionAdresse(url) || urlDepot();
  if (!adresse) return null;
  try {
    const sortie = await git(['ls-remote', '--heads', adresse, branche()], { timeout: 20000 });
    return Boolean(sortie);
  } catch { return null; }
}

/* COMBIEN LE DISTANT PORTE DÉJÀ. Sert à répondre, AVANT de cliquer, à « est-ce que je vais
   écraser ce que les autres ont partagé ? ». On ne clone pas pour ça : si ce poste a déjà le
   dépôt, un `fetch` puis un `ls-tree` suffisent ; sinon on ne sait pas, et on le dit. */
async function compterDistant(url) {
  if (!estDepot()) return null;
  const adresse = sansOptionAdresse(url) || urlDepot();
  try {
    await git(['fetch', adresse || 'origin', branche()], { timeout: 60000 });
    const sortie = await git(['ls-tree', '-r', '--name-only', 'FETCH_HEAD']);
    return sortie.split('\n').map((x) => x.trim()).filter((x) => x && !x.startsWith('.')).length;
  } catch { return null; }
}

/* ---------- Clonage / rattachement ---------- */

/**
 * Rattache ce poste au dépôt de données. Trois cas, et un seul geste :
 *   — le dossier n'est pas un dépôt et le distant a du contenu → on clone, puis on hydrate ;
 *   — le dossier n'est pas un dépôt et le distant est VIDE → on initialise avec ce qu'on a
 *     déjà en local. C'est la bascule d'une équipe : le poste qui a l'historique le pousse ;
 *   — c'est déjà un dépôt → on remet l'origine à jour, et on fait un tour.
 */
async function rattacherMaintenant({ url, onLog = () => {} } = {}) {
  const adresse = sansOptionAdresse(url) || urlDepot();
  if (!adresse) throw new Error('datasync: aucune URL de dépôt de données');
  const refus = await refusPolitique(adresse);
  if (refus) {
    politique.signalerRefus('partage', { raison: refus, action: 'rattacher' });
    throw Object.assign(new Error(i18n.t(`err.politique.partage.${refus}`)), { status: 403, code: 'POLITIQUE' });
  }
  const qui = identite.identite();
  if (!qui.ok) throw new Error('datasync: git n’a pas de `user.name` — configurez-le avant de partager');

  if (!estDepot()) {
    await git(['init'], { cwd: SHARED_DIR });
    await git(['symbolic-ref', 'HEAD', `refs/heads/${branche()}`]);
    await git(['remote', 'add', 'origin', adresse]);
  } else {
    await gitOu(['remote', 'remove', 'origin'], '');
    await git(['remote', 'add', 'origin', adresse]);
  }

  const distant = await gitOu(['ls-remote', '--heads', 'origin', branche()], '');
  if (distant) {
    onLog('fetch');
    await git(['fetch', 'origin', branche()]);
    const refus5 = await gardesAvantIntegration();
    if (refus5) throw Object.assign(new Error(refus5), { status: 403, code: 'POLITIQUE' });
    /* `--autostash` : le dossier local porte peut-être déjà des fichiers (le store écrit dès la
       première note). On les remet par-dessus plutôt que de refuser, et le premier commit les
       emportera — c'est exactement ce qu'on veut pour un poste qui rejoint l'équipe. */
    await gitOu(['stash', 'push', '-u', '-m', 'mergerie-avant-rattachement'], '');
    await git(['reset', '--hard', `origin/${branche()}`]);
    await gitOu(['stash', 'pop'], '');
    const sha = await gitOu(['rev-parse', 'HEAD'], '');
    onLog('hydrate');
    const bilan = store.hydraterTout();
    poserHydrate(sha);
    /* CE POSTE APPORTE SON HISTORIQUE. Rejoindre une équipe, ce n'est pas repartir de zéro : les
       MR relues, les sessions, les notes accumulées ici depuis des mois doivent monter avec le
       premier commit — sans quoi le rattachement ne partagerait que ce qui sera écrit APRÈS, et
       le dépôt s'ouvrirait sur un dossier vide. Le cas est la règle, pas l'exception : un dépôt
       créé sur la forge porte presque toujours un commit initial (un README), donc on passe par
       ici et non par l'initialisation.
       APRÈS l'hydratation, jamais avant : exporter d'abord écraserait avec nos fichiers ceux
       qu'on vient de recevoir. Les lignes venues du dépôt se réécrivent à l'identique — la
       sérialisation est déterministe —, git ne voit rien ; seules les lignes qui n'existaient
       que chez nous font des fichiers neufs. */
    onLog('export');
    const compte = store.exporterTout();
    await majAuteurs(null);          // au rattachement, on recense tout ce que l'équipe a écrit
    await commiterMaintenant('join shared data repository');
    /* On vient de commiter NOS fichiers : ils décrivent déjà cette base, il n'y a rien à en
       réhydrater. Sans ça le premier tour rejouerait notre propre export contre nous-mêmes. */
    poserHydrate(await gitOu(['rev-parse', 'HEAD'], sha));
    await majCompteurs();
    return { mode: 'clone', bilan, compte };
  }

  onLog('export');
  const compte = store.exporterTout();
  await commiterMaintenant('initialise shared data repository');
  poserHydrate(await gitOu(['rev-parse', 'HEAD'], ''));
  try {
    await git(['push', '-u', 'origin', `HEAD:${branche()}`]);
    etatSync.dernierPush = new Date().toISOString();
  } catch (e) {
    etatSync.erreur = String(e.message || e).slice(0, 300);
  }
  await majCompteurs();
  return { mode: 'init', compte };
}

/* ---------- La boucle ---------- */

/* L'ABONNEMENT AU STORE. Chaque écriture de fichier marque le dépôt sale et arme le commit
   groupé. Posé UNE FOIS, au chargement : `marquerSale` ne fait rien tant que le partage n'est
   pas configuré, donc l'abonnement ne coûte rien en mode mono-poste. */
store.surEcriture((table, row, genre) => {
  marquerSale(genre === 'supprime' ? `remove ${messagePour(table, row)}` : messagePour(table, row), table);
});

function demarrer() {
  arreter();
  if (!estConfigure() || politique.parametre('partage', 'actif') === false) return false;
  /* On note l'échéance À CHAQUE BATTEMENT plutôt que de la recalculer à la demande : un tour
     forcé à la main ne décale pas `setInterval`, et une échéance déduite de « dernier pull +
     cadence » mentirait dès qu'un tour aurait duré plus longtemps que prévu. */
  const armer = () => { prochainTour = Date.now() + cadenceMs(); };
  minuterieTour = setInterval(() => { armer(); tour().catch(() => {}); }, cadenceMs());
  if (minuterieTour.unref) minuterieTour.unref();
  minuterieSonde = setInterval(() => { sonder().catch(() => {}); }, SONDE_MS);
  if (minuterieSonde.unref) minuterieSonde.unref();
  armer();
  return true;
}

function arreter() {
  if (minuterieTour) clearInterval(minuterieTour);
  if (minuterieCommit) clearTimeout(minuterieCommit);
  if (minuterieSonde) clearInterval(minuterieSonde);
  minuterieSonde = null;
  minuterieTour = null;
  minuterieCommit = null;
  prochainTour = 0;
}

module.exports = {
  fraicheurAuteurs,
  REGROUPEMENT_MS,
  estConfigure,
  adresseAdmise,
  rattraperFormat,
  baseWeb,
  lienFichier,
  estDepot,
  distantPourvu,
  compterDistant,
  statut,
  messagePour,
  marquerSale,
  eveiller,
  estVif,
  sonder,
  REGROUPEMENT_VIF_MS,
  SONDE_MS,
  commiter,
  tour,
  rattacher,
  exporterUsage,
  auteurDe,
  auteursDe,
  majAuteurs,
  historique,
  diffDe,
  contenuA,
  conflitsGardes,
  reprendreVersion,
  oublierConflit,
  hydraterDepuis,
  hydratesDepuis,
  demarrer,
  arreter,
};
