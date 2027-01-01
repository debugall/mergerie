'use strict';
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

// Charge le .env du projet par chemin ABSOLU, AVANT tout require qui lit l'env
// (copilot lit COPILOT_ARGS, gitlab lit GITLAB_*). Robuste quel que soit le
// répertoire de lancement, la façon de lancer (npm/node), ET la version de Node
// (process.loadEnvFile n'existe qu'à partir de Node 20.12 -> parseur de secours).
function loadEnv(file) {
  if (!fs.existsSync(file)) {
    /* On ne l'annonce QUE s'il n'y en a pas non plus dans le dossier courant : celui-là est
       déjà chargé par `--env-file-if-exists` au démarrage du processus. Sous `npx`, la racine
       du paquet est un cache sans `.env` — annoncer « absent » juste après avoir écrit un
       `.env` dans le dossier de l'utilisateur ne serait pas faux, seulement incompréhensible. */
    if (!fs.existsSync(path.resolve('.env'))) {
      console.log(`.env absent (${file}) — variables d'environnement uniquement`);
    }
    return;
  }
  if (typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(file);
    console.log(require('./core/i18n').t('log.boot.env-natif', { file }));
    return;
  }
  // Parseur minimal pour Node < 20.12
  const txt = fs.readFileSync(file, 'utf8');
  let n = 0;
  for (const raw of txt.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) { process.env[key] = val; n += 1; }
  }
  console.log(require('./core/i18n').t('log.boot.env-repli', { n, file }));
}
loadEnv(path.join(__dirname, '..', '.env'));
/* LE `.env` DU DOSSIER COURANT CHOISIT LE BINAIRE DE L'AGENT. Lancé depuis un dépôt cloné (le
   `.env` d'un autre), `COPILOT_BIN` ou `COPILOT_ARGS` y désignent ce qui sera EXÉCUTÉ à chaque
   review. On ne le refuse pas — c'est aussi là que l'utilisateur de `npx` met le sien —, on le
   dit au démarrage, avec la valeur, pour qu'il se voie. */
{
  const ici = path.resolve('.env');
  if (ici !== path.join(__dirname, '..', '.env') && fs.existsSync(ici)) {
    try {
      const lignes = fs.readFileSync(ici, 'utf8').split('\n').map((l) => l.trim())
        .filter((l) => /^(AGENT_BIN|AGENT_ARGS|COPILOT_BIN|COPILOT_ARGS)\s*=/.test(l));
      if (lignes.length) {
        console.warn(require('./core/i18n').t('log.boot.env-agent', { ici, lignes: lignes.join(' ; ') }));
        console.warn(require('./core/i18n').t('log.boot.env-agent-verif'));
      }
    } catch { /* illisible : rien à dire de plus que ce que le chargement dira */ }
  }
}

const { app } = require('./app/app');
const store = require('./data/store');
const datasync = require('./data/datasync');
const proc = require('./core/proc');
const { creerArret, demanderClavier } = require('./core/arret');
const approbation = require('./data/approbation');
const identite = require('./core/identite');
const configModule = require('./data/config');
const { getConfig, updateConfig } = configModule;
const i18n = require('./core/i18n');
const retention = require('./session/retention');
const notes = require('./notes/notes');
const { t } = i18n;
const git = require('./git/git');
const demoMode = require('./demo/mode');
const verifyrun = require('./verify/verifyrun');
const worktreeRevue = require('./review/worktree-revue');
const epreuve = require('./verify/epreuve');
const criteresLecture = require('./session/criteres-lecture');
const copilot = require('./agent/copilot');
const agentprofile = require('./agent/profile');
const agentschedule = require('./agent/schedule');
const jobs = require('./jobs');
const pipelines = require('./jobs/pipeline');
const events = require('./core/events');
const plugins = require('./plugins');
const coffre = require('./data/coffre');
const politique = require('./core/politique');
/* B2 : sous politique, les variables qui coupent la vérification TLS sont retirées AVANT toute connexion, et à chaque
   bascule de la politique ; hors politique, rien ne change (l'écran les signale). */
const tlsnonsur = require('./core/tlsnonsur');
tlsnonsur.brancher();

/* L'ORDRE DE MONTAGE EST LA SÉCURITÉ DU SERVEUR (réorganisation de src/ par couches). Chaque fichier de
   `app/middleware/` s'accroche à l'application quand on le charge : la ligne où il est chargé
   est la place qu'il prend dans la chaîne. Les en-têtes d'abord, pour que même un refus les
   porte ; la garde d'origine avant tout ce qui lit une requête ; le mémo de requête, la langue et
   l'écriture du dépôt avant les routes ; les lecteurs de corps et les fichiers statiques en
   dernier. */
require('./app/middleware/entetes');
const { JETON_ACCES } = require('./app/middleware/origine');
require('./app/middleware/jeton-local');
require('./app/middleware/memo-requete');
require('./app/middleware/langue');
require('./app/middleware/coffre');
require('./app/middleware/ecriture-depot');
require('./app/middleware/corps');
/* LE MODE RESTREINT (politique de l'organisation invalide ou absente alors qu'exigée) : consultation
   seule. APRÈS `corps` — il lit le corps pour laisser passer le changement de langue seul — et
   après le coffre, qui sert déjà ses propres formulaires. */
require('./app/middleware/restreint');
// P7 : les limites de débit sous la politique (écritures et lancements seulement), après le mode restreint.
require('./app/middleware/debit');
// Une session partagée ne se pilote que chez son auteur : les routes d'action refusent un collègue.
require('./app/middleware/pilote');

/* LES ROUTES, un fichier par domaine, chargés dans l'ordre alphabétique. Express fait jouer
   l'ordre de déclaration sur les chemins qui se recouvrent (`/api/x/:id` avalerait
   `/api/x/liste` déclaré après lui) : au découpage, chaque paire « motif / chemin littéral »
   de même méthode a été relue, et aucune n'a changé d'ordre. Une nouvelle route littérale sous
   un préfixe qui porte un motif se déclare dans le fichier du motif, avant lui. */
require('./app/routes/activite');
require('./app/routes/agent-clis');
require('./app/routes/agent-passes');
require('./app/routes/agents');
require('./app/routes/coffre');
require('./app/routes/config');
require('./app/routes/conformite');
require('./app/routes/croisements');
require('./app/routes/tests-touches');
require('./app/routes/dependances');
require('./app/routes/empilees');
require('./app/routes/cockpit');
require('./app/routes/chantiers');
require('./app/routes/live');
require('./app/routes/data-sync');
require('./app/routes/git');
require('./app/routes/git-compare');
require('./app/routes/git-merge');
require('./app/routes/git-atelier');
require('./app/routes/groupes');
require('./app/routes/maintenance');
require('./app/routes/jira');
require('./app/routes/jira-spec');
require('./app/routes/jira-plan');
require('./app/routes/jira-stats');
require('./app/routes/jobs');
require('./app/routes/launcher');
require('./app/routes/local-tasks');
require('./app/routes/mrs');
require('./app/routes/mrs-commentaires');
require('./app/routes/mrs-resume');
require('./app/routes/mrs-ci');
require('./app/routes/notes');
require('./app/routes/periode');
require('./app/routes/habitudes');
require('./app/routes/plans-verif');
require('./app/routes/pieces');
require('./app/routes/plugins');
require('./app/routes/politique');
require('./app/routes/premier-pas');
require('./app/routes/equipe');
require('./app/routes/programmation');
require('./app/routes/recurrences');
require('./app/routes/pipelines');
require('./app/routes/questions');
require('./app/routes/repos');
require('./app/routes/retouches');
require('./app/routes/reviewer-skill');
require('./app/routes/rules');
require('./app/routes/statut');
require('./app/routes/tasks');
require('./app/routes/tasks-actions');
require('./app/routes/tasks-iterations');
require('./app/routes/tasks-liste');
require('./app/routes/tasks-fil');
require('./app/routes/tasks-reprise');
require('./app/routes/tasks-tests');
require('./app/routes/verifications');
require('./app/routes/epreuves');
require('./app/routes/criteres');
require('./app/routes/verifiers');
require('./app/middleware/erreurs');

const { restartJiraWatch, arreterJiraWatch } = require('./app/lib/jira');
const { nommerBranches } = require('./app/lib/branches');
const planification = require('./app/planification');
const { restartAutoRefresh } = planification;

/* LE PORT IMPOSÉ (P7, `reseau.port`) : seulement pour l'instance réelle — la démo garde le sien, sinon elle
   entrerait en collision avec elle. Un `PORT` contraire est refusé au démarrage, plus bas. */
const PORT_IMPOSE = process.env.MERGERIE_DEMO === '1' ? null : politique.parametre('reseau', 'port');
const PORT = Number(process.env.PORT || PORT_IMPOSE || 4319);

// Bind sûr par défaut : localhost SEULEMENT. HOST=0.0.0.0 est un opt-in explicite pour exposer
// sur le réseau (voir la section Sécurité du README).
const HOST = process.env.HOST || '127.0.0.1';

// L'avertissement porte sur « ce n'est PAS une boucle locale », pas sur l'égalité à 0.0.0.0 :
// HOST est un nom très répandu (tcsh, PaaS, images CI) et n'importe quelle valeur héritée de
// l'environnement (`::`, une IP de LAN…) expose l'app, qui n'a aucune authentification.
let retentionTimer = null;

let archiveTimer = null;

const LOOPBACK = ['127.0.0.1', 'localhost', '::1'];

const HOST_EXPOSED = !LOOPBACK.includes(HOST);

// IPv6 : l'hôte doit être crocheté dans l'URL (http://[::1]:4319).
const HOST_SHOWN = HOST === '0.0.0.0' ? 'localhost' : (HOST.includes(':') ? `[${HOST}]` : HOST);

/* ARRÊTER LE SERVEUR ARRÊTE CE QU'IL A LANCÉ. Les agents, les commandes de vérificateur et git
   tournent chacun dans leur propre groupe de processus (`proc.options`) : un Ctrl-C ne les
   atteint plus directement. Sans ce relais, arrêter Mergerie laissait un agent continuer
   d'écrire dans un clone, un `npm test` de tourner, sans plus personne pour les regarder. */
let arretLance = false;
function arreterTout() {
  if (arretLance) return;
  arretLance = true;
  proc.tuerTout('SIGTERM');
  setTimeout(() => { proc.tuerTout('SIGKILL'); process.exit(0); }, 500);
}
/* CE QUI TOURNE, dit en une ligne chacun : les jobs en cours (review, codage, vérification…), ceux qui attendent
   leur tour, et — s'il n'y a aucun job — les processus lancés d'un écran (un push du dépôt local, un fetch). */
function travauxEnCours() {
  const lignes = jobs.runningJobs().map((j) => {
    const cle = `job.kind.${j.kind}`;
    const nom = t(cle);
    return [nom === cle ? j.kind : nom, String(j.message || '').split('\n')[0].slice(0, 120)].filter(Boolean).join(' — ');
  });
  const attente = jobs.queueCount();
  if (attente) lignes.push(t('job.arret.attente', { n: attente, count: attente }));
  const vifs = proc.vivantsCount();
  if (!lignes.length && vifs) lignes.push(t('job.arret.processus', { n: vifs, count: vifs }));
  return lignes;
}
const surSignal = creerArret({
  enCours: travauxEnCours,
  arreter: arreterTout,
  demander: () => demanderClavier(`${t('job.arret.question')} `),
  interactif: () => !!(process.stdin.isTTY && process.stdout.isTTY),
  dire: (quoi, lignes) => {
    if (quoi === 'continue') { console.log(t('job.arret.continue')); return; }
    console.log(`\n${t('job.arret.titre')}`);
    for (const l of lignes) console.log(`  • ${l}`);
  },
});
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => { surSignal(signal).catch(arreterTout); });

/* EXPOSÉ SANS JETON, ON NE DÉMARRE PAS. Un avertissement dans la console ne protégeait
   personne : l'outil n'a pas de comptes, et quiconque joignait le port pilotait les agents du
   poste avec ses jetons. Le refus dit quoi faire. */
/* SOUS UNE POLITIQUE QUI INTERDIT L'EXPOSITION (P7), ON NE DÉMARRE PAS EXPOSÉ — même avec un jeton d'accès. `HOST`
   est souvent hérité (tcsh le pose au nom de la machine, des images CI aussi) : le message dit d'où il vient et quoi
   retirer. */
if (HOST_EXPOSED && politique.appliquee() && politique.parametre('reseau', 'exposition') === false) {
  console.error(`✗ la politique de votre organisation interdit d'exposer Mergerie au réseau, et HOST=${HOST} l'expose. HOST vient de l'environnement (variable du shell — tcsh la pose d'office —, du .env ou du lanceur) : retirez-le, ou posez HOST=127.0.0.1.\n✗ your organization's policy forbids exposing Mergerie to the network, and HOST=${HOST} does. Unset HOST, or set HOST=127.0.0.1.`);
  process.exit(1);
}
if (PORT_IMPOSE && process.env.PORT && Number(process.env.PORT) !== PORT_IMPOSE) {
  console.error(`✗ la politique de votre organisation impose le port ${PORT_IMPOSE}, et PORT=${process.env.PORT} en demande un autre : retirez PORT (variable du shell, .env du dossier, ou ~/.mergerie/.env écrit par \`mergerie\`).\n✗ your organization's policy sets port ${PORT_IMPOSE}, and PORT=${process.env.PORT} asks for another: unset PORT.`);
  process.exit(1);
}
if (HOST_EXPOSED && !JETON_ACCES) {
  console.error(t('log.boot.host-sans-jeton', { host: HOST }));
  process.exit(1);
}

const server = app.listen(PORT, HOST, () => {
  require('./core/ecoute').poser(server.address().port);
  console.log(`Mergerie sur http://${HOST_SHOWN}:${server.address().port}`);
  /* B1 : sous politique, la page ne donne le jeton qu'en échange d'une amorce — celle-ci, valable une heure et une
     fois ; ensuite `mergerie lien` en imprime une neuve. */
  if (!HOST_EXPOSED && require('./core/jetonlocal').amorceExigee()) {
    console.log(`  politique : ouvrez http://${HOST_SHOWN}:${server.address().port}/?amorce=${require('./core/jetonlocal').creerAmorce(3600_000)} (une seule fois ; sinon \`mergerie lien\`)`);
  }
  if (HOST_EXPOSED) console.log(t('log.boot.expose', { host: HOST }));
  console.log(`  agent   : ${copilot.binActuel()} ${[...copilot.argsActuels(), '-p', '"<prompt>"'].join(' ')}  (${require('./agent/policy').backendDe(copilot.binActuel())}${t(getConfig().agent_bin ? 'log.boot.agent-ecran' : 'log.boot.agent-env')})`);
  console.log(`  dry-run : ${copilot.isDryRun()}${copilot.isDryRun() && !copilot.dryRunForce() ? t('log.boot.dryrun-binaire') : ''}`);
  {
    const LARGES_ENV = /--dangerously-skip-permissions|--allow-dangerously-skip-permissions|--yolo|--allow-all-tools/;
    let cfg = {};
    try { cfg = getConfig(); } catch { /* base pas encore prête */ }
    console.log(`  mode    : ${t(cfg.agent_mode !== 'yolo' ? 'log.boot.mode-securise' : 'log.boot.mode-yolo')}`);
    /* SOUS POLITIQUE (P1), l'avertissement devient un refus des LANCEMENTS, jamais du démarrage : un serveur
       qui ne démarre pas empêcherait d'ouvrir l'interface pour corriger. */
    const bloque = copilot.blocageAgent();
    if (bloque) console.warn(t('log.boot.agent-bloque', { motif: bloque.motif, detail: bloque.detail }));
    else if (cfg.agent_mode !== 'yolo' && LARGES_ENV.test(copilot.argsActuels().join(' '))) {
      const mode = cfg.agent_write_mode || 'sandbox';
      console.warn(t('log.boot.mode-large', { mode }));
    }
  }
  /* Les agents livrés, semés une fois. Jamais réécrits ensuite : le rôle a pu être affiné au
     fil des runs, et un semis qui écrase serait une perte silencieuse à chaque redémarrage. */
  try { agentprofile.seedBuiltins(); } catch (e) { console.log(`[agents] ${e.message}`); }
  /* UN PLAN APPARTIENT À UN CHANTIER. Ceux d'avant la règle en reçoivent un, une fois : rejouable, un plan déjà retenu
     par un chantier n'est plus touché. */
  try {
    // eslint-disable-next-line global-require
    const n = require('./notes/chantiers').rattacherPlansOrphelins();
    if (n) console.log(t('log.boot.chantiers', { n }));
  } catch (e) { console.log(`[chantiers] ${e.message}`); }
  /* LA SYNCHRONISATION DU DÉPÔT DE DONNÉES. Sans URL configurée, `demarrer()` rend `false` et
     rien ne tourne : le mode mono-poste est exactement ce cas, et il ne coûte pas un timer. */
  /* EN DÉMO, LE DÉPÔT DE DONNÉES EXISTE VRAIMENT. Sans lui, la section « Données partagées »
     afficherait « mode mono-poste », le pied de page se tairait et le bouton « Historique »
     d'une page de notes resterait caché : on montrerait la fonctionnalité en la décrivant. */
  if (process.env.MERGERIE_DEMO === '1') {
    try {
      // eslint-disable-next-line global-require
      const origine = require('./demo/shared').preparer((m) => console.log(m));
      if (origine) updateConfig({ data_repo_url: origine, data_repo_branch: 'main' });
    } catch (e) { console.log(t('log.boot.demo-depot', { message: e.message })); }
  }
  /* CE QUI RESTAIT À ÉCRIRE. La file a survécu à l'arrêt — elle est dans la base : on la vide
     avant toute chose, pour que le dépôt reparte complet même après une coupure en plein vol. */
  try {
    const retard = store.ecouler();
    if (retard.ecrits || retard.supprimes) {
      console.log(t('log.boot.partage-retard', { ecrits: retard.ecrits, supprimes: retard.supprimes }));
    }
  } catch (e) { console.log(`[store] ${e.message}`); }
  /* L'EXISTANT EST APPROUVÉ UNE FOIS, avant que la synchro n'apporte quoi que ce soit : sans ça,
     la montée de version bloquerait d'un coup tous les vérificateurs et agents de l'utilisateur. */
  try {
    const repris = approbation.reprendreLExistant(configModule.configBrute);
    if (repris) console.log(`  approbations : ${repris} objet(s) existant(s) repris tels quels`);
  } catch (e) { console.log(`[approbation] ${e.message}`); }
  /* CE CODE EN SAIT-IL PLUS QU'HIER ? L'hydratation est incrémentale : un réglage d'équipe ajouté
     par une nouvelle version n'est jamais lu si le fichier qui le porte a déjà été hydraté par
     l'ancienne. On relit donc tout une fois quand la signature du format change — après avoir
     écoulé la file, pour que ce qui attendait localement soit déjà dans les fichiers. */
  try {
    const rattrapage = datasync.rattraperFormat();
    if (rattrapage) {
      console.log(t('log.boot.partage-format', { n: rattrapage.ecrits }));
    }
  } catch (e) { console.log(`[store] rattrapage de format : ${e.message}`); }
  verifyrun.gcWorktrees((m) => console.log(`[verify] ${m}`));
  worktreeRevue.gc();   // les worktrees de review laissés par un arrêt brutal
  /* L'épreuve du vérificateur : les HOME jetables qu'un arrêt brutal a laissés, et les notes de remise d'une épreuve
     « in place » coupée — le dossier de l'utilisateur revient, sans lancer aucune commande du vérificateur. */
  try { epreuve.gcHomes(); } catch (e) { console.log(`[epreuve] ${e.message}`); }
  // Les lectures finales de critères coupées par un arrêt brutal : conclues « en erreur », le verdict reste absent.
  try { criteresLecture.gc(); } catch (e) { console.log(`[criteres] ${e.message}`); }
  epreuve.reprendreRemises().then((n) => { if (n) console.log(`[epreuve] ${n} note(s) de remise reprise(s)`); })
    .catch((e) => console.log(`[epreuve] ${e.message}`));
  annoncerPolitique();
  menage();
  /* COFFRE VERROUILLÉ : ce qui parle à la forge, à Jira ou aux plugins attend le mot de passe maître —
     sans jetons, chaque tour échouerait, et un plugin démarrerait sans ses secrets. */
  if (coffre.verrouille()) console.log(t('log.boot.coffre'));
  else if (!politique.valide()) console.log(t('log.boot.restreint'));
  else demarrerFond();
  politique.demarrerRelecture();
});

/* LE MÉNAGE (purge de l'historique, archivage des todos) : il écrit en base et retire des fichiers du
   dépôt partagé, donc il s'arrête en mode restreint. Le coffre, lui, ne l'a jamais retenu. */
function menage() {
  if (!politique.valide()) {
    if (retentionTimer) { clearInterval(retentionTimer); retentionTimer = null; }
    if (archiveTimer) { clearInterval(archiveTimer); archiveTimer = null; }
    return;
  }
  // Les todos automatiques d'un genre retiré, restées ouvertes : cochées une fois (`notes.fermerTodosAutoRetirees`).
  try {
    const fermees = require('./notes/notes').fermerTodosAutoRetirees();
    if (fermees) console.log(t('log.boot.todos', { n: fermees }));
  } catch (e) { console.log(t('log.boot.todos-ko', { message: e.message })); }
  // Ménage de l'historique : au démarrage, puis une fois par jour.
  if (!retentionTimer) {
    retentionTimer = retention.demarrer(
      () => getConfig().retention_days,
      (m) => console.log(`[retention] ${m}`),
      () => getConfig().mr_retention_days,
    );
  }
  // Les todos faites depuis plus de sept jours quittent la liste — sans jamais être supprimées.
  if (!archiveTimer) archiveTimer = notes.demarrerArchivage((m) => console.log(`[notes] ${m}`));
}

/* CE QUE LA POLITIQUE DIT AU DÉMARRAGE, et à chaque bascule : son état, et les écarts entre la base
   et ce qu'elle impose (une fois — l'écran les montre ensuite). */
function annoncerPolitique() {
  const e = politique.etat();
  // P7 : la rotation du jeton local suit la politique (démarrée, changée ou arrêtée à chaque bascule, retrait compris).
  if (require('./core/jetonlocal').demarrerRotation()) console.log(t('log.boot.rotation', { min: politique.parametre('reseau', 'rotation_jeton_minutes') }));
  const tls = tlsnonsur.etat();
  if (e.etat === 'absente') return;
  /* B4 : l'empreinte du code, calculée en arrière-plan sous politique ; l'état de conformité repart quand elle est
     connue (le SIEM repère une copie non homologuée). */
  require('./core/installation').calculer()
    .then(() => {
      const ec = require('./core/installation').ecarts();
      if (ec.length) console.log(`  ⚠ politique : installation — ${ec.join(', ')}`);
      require('./agent/etat-conformite').annoncer();
    })
    .catch((err) => console.log(`[installation] ${err.message}`));
  if (tls.retirees.length) console.log(t('log.boot.tls-ignorees', { noms: tls.retirees.join(', ') }));
  /* P2 : la version et l'empreinte du binaire par défaut, relues dès maintenant, hors de tout lancement — le
     premier lancement trouve le cache prêt, même sur une machine chargée. */
  try {
    const bin = copilot.binActuel();
    require('./agent/conformite').preparer(bin, require('./agent/policy').backendDe(bin)).catch(() => {});
  } catch { /* base pas prête : le premier lancement relira */ }
  if (e.etat === 'appliquee') console.log(t('log.boot.politique', { version: e.version, origine: e.origine, expire: e.expire_le }));
  if (e.etat === 'restreint') console.log(`  ⚠ politique : mode restreint (${e.raison}${e.detail && e.detail.length ? ` — ${e.detail.join(' ; ')}` : ''})`);
  let ecarts = [];
  try { ecarts = configModule.ecartsPolitique(); } catch { /* base pas prête */ }
  for (const x of ecarts) console.log(t('log.boot.ecart', { champ: x.champ, base: JSON.stringify(x.base), detail: x.impose != null ? t('log.boot.ecart-impose', { v: x.impose }) : t('log.boot.ecart-regle', { v: x.regle }) }));
  // P4 : l'isolation des vérificateurs exigée mais impossible ici — dit au démarrage, avant le premier run.
  try {
    const b = require('./verify/isolation').blocage();
    if (b) console.log(`  ⚠ ${t('log.boot.verificateurs-bloques')} — ${t(b.raison === 'limites-systemd' ? 'err.politique.limites-systemd' : `err.politique.isolation.${b.raison}`)}`);
  } catch { /* le run le dira */ }
  try { demarrerAudit(); } catch (err) { console.log(`[audit] ${err.message}`); }   // avant les émissions : elles y entrent
  events.emit('politique.chargement', { ...politique.etat(), parametres: undefined, ecarts }).catch(() => {});
  if (ecarts.length) events.emit('politique.ecart', { version: e.version, ecarts }).catch(() => {});
}

/* L'AUDIT (P6) : sans clé `audit` dans la politique, rien — ni fichier, ni connexion, ni minuterie. Avec : les
   abonnés au bus (écriture locale, jamais de réseau), l'expédition à part, l'état de conformité toutes les heures
   et à chaque bascule de la politique. */
let auditDemarre = false;
function demarrerAudit() {
  const audit = require('./data/audit');
  if (!audit.actif()) return;
  audit.brancher();
  if (!auditDemarre) {
    auditDemarre = true;
    audit.ecrire('mergerie.demarrage', { version: require('../package.json').version, node: process.version, plateforme: process.platform, expose: HOST_EXPOSED });
    audit.retenir();
  }
  require('./data/audit-envoi').demarrer();
  require('./agent/etat-conformite').demarrer({ expose: HOST_EXPOSED, port: server.address() ? server.address().port : PORT });
}

/* CE QUI TOURNE EN FOND AVEC LES JETONS : rafraîchissements, surveillance Jira, agents et sessions
   programmés, synchro du dépôt partagé, plugins. Démarré au lancement — ou au déverrouillage du coffre —,
   arrêté quand on le verrouille. */
let fondDemarre = false;
function demarrerFond() {
  if (fondDemarre) return;
  fondDemarre = true;
  restartAutoRefresh();
  /* La forge est-elle joignable (VPN pas encore connecté) ? Sondée sans rien attendre ; à son retour, une découverte. */
  require('./app/lib/connectivite').demarrer({ retour: () => require('./app/lib/decouverte').decouvrir() });
  restartJiraWatch();
  agentschedule.demarrer((m) => console.log(`[agents] ${m}`));
  // Les sessions et suivis programmés à une date : même cadence, même forme.
  jobs.programmation.demarrer((m) => console.log(`[programmation] ${m}`));
  // Les sessions récurrentes : un modèle, une session neuve à chaque échéance.
  jobs.recurrences.demarrer((m) => console.log(`[${t('log.boot.recurrences')}] ${m}`));
  /* LES CLONES D'AVANT portaient le jeton de la forge dans `origin` : on le retire de ceux qui
     dorment, sans attendre leur prochain fetch. */
  git.nettoyerOrigines(getConfig())
    .then((n) => { if (n) console.log(t('log.boot.clones', { n })); })
    .catch((e) => console.log(`[git] nettoyage des origines : ${e.message}`));
  if (datasync.demarrer()) {
    console.log(`  ${t('log.boot.partage')} : ${getConfig().data_repo_url} (${getConfig().data_sync_seconds}s)`);
    if (!identite.identite().ok) console.log(t('log.boot.git-identite'));
    datasync.tour().catch(() => {});
  }
  /* LES PLUGINS, puis le bus : `app.ready` part quand tout — cœur et plugins — est en place.
     Un plugin qui lève à l'activation est marqué en erreur et le serveur continue. */
  plugins.demarrer({ log: (m) => console.log(m) })
    .then((liste) => { const actifs = liste.filter((p) => p.active).map((p) => p.name); if (actifs.length) console.log(`  plugins : ${actifs.join(', ')}`); })
    .catch((e) => console.log(`[plugins] ${e.message}`))
    /* Les pipelines APRÈS les plugins : leurs lancements non terminés sont réévalués, puis un tick par minute (pauses,
       horaires). Avant, un nœud de plugin en attente n'avait pas encore son type au catalogue et finissait en
       « type absent » à chaque redémarrage. */
    .then(() => { if (fondDemarre) pipelines.demarrer((m) => console.log(`[pipelines] ${m}`)); })
    .then(() => events.emit('app.ready', { port: server.address().port, host: HOST, demo: demoMode.isDemo() }).catch(() => {}));
}
async function arreterFond() {
  if (!fondDemarre) return;
  fondDemarre = false;
  planification.arreterAutoRefresh();
  require('./app/lib/connectivite').arreter();
  arreterJiraWatch();
  agentschedule.arreter();
  jobs.programmation.arreter();
  jobs.recurrences.arreter();
  pipelines.arreter();
  datasync.arreter();
  await plugins.arreter().catch(() => {});
}
/* LES TÂCHES DE FOND tournent si et seulement si le coffre est déverrouillé ET la politique valide : une
   seule condition, que les deux événements (coffre, politique) réévaluent. Sinon, déverrouiller le
   coffre en mode restreint redémarrerait tout. */
const tachesAutorisees = () => !coffre.verrouille() && politique.valide();
function reevaluerFond() {
  if (tachesAutorisees()) demarrerFond();
  else arreterFond().catch(() => {});
}
coffre.surDeverrouillage(reevaluerFond);
coffre.surVerrouillage(reevaluerFond);
let pluginsCoupesAvant = politique.pluginsCoupes();
let pipelinesCoupesAvant = politique.pipelinesCoupes();
politique.surChangement(() => {
  /* Un contrôle de binaire fait sous l'ancienne politique ne vaut plus. */
  const policy = require('./agent/policy');
  policy.oublierBackend(); policy.oublierCapacites();
  const fondAvant = fondDemarre;
  reevaluerFond();
  menage();
  /* LES PLUGINS SUIVENT LA POLITIQUE À CHAUD (P3.1) : déposée pendant que Mergerie tourne, elle les arrête —
     `deactivate()`, puis tout ce qu'ils avaient posé, `require.cache` compris, sans toucher à leur état en base ;
     retirée, ils repartent d'après `plugin_state` si les tâches de fond tournent. */
  const coupes = politique.pluginsCoupes();
  if (coupes) plugins.arreter().catch(() => {});
  // Rouverts seulement s'ils étaient coupés ; un fond qui vient de (re)démarrer les a déjà lancés.
  else if (pluginsCoupesAvant && fondAvant && fondDemarre) {
    plugins.demarrer({ log: (m) => console.log(m) })
      .then((liste) => { const actifs = liste.filter((p) => p.active).map((p) => p.name); if (actifs.length) console.log(`  plugins : ${actifs.join(', ')}`); })
      .catch((e) => console.log(`[plugins] ${e.message}`))
      // Les lancements suspendus pendant la coupure reprennent, leurs nœuds de nouveau au catalogue.
      .then(() => pipelines.moteur.demarrage())
      .catch((e) => console.log(`[pipelines] ${e.message}`));
  }
  pluginsCoupesAvant = coupes;
  // Pipelines rendus par la politique (R5) : les lancements gelés pendant la coupure reprennent.
  /* Seulement si le fond tournait déjà : un fond qui vient de (re)démarrer — sortie du mode restreint — a déjà repris
     les lancements, et deux reprises concurrentes du même lancement le laisseraient en suspens. */
  if (pipelinesCoupesAvant && !politique.pipelinesCoupes() && fondAvant && fondDemarre) pipelines.moteur.demarrage().catch((e) => console.log(`[pipelines] ${e.message}`));
  pipelinesCoupesAvant = politique.pipelinesCoupes();
  annoncerPolitique();
});

/* Exporté pour les tests de bout en bout : ils lancent le serveur EN PROCESSUS
   (PORT=0 → port libre attribué par l'OS) et l'arrêtent proprement à la fin.
   Le démarrage reste identique en usage normal (`node src/server.js`). */
module.exports = {
  app,
  server,
  /* Exportée pour les tests : elle ANNOTE des lignes de branches avec ce que la base sait
     (ticket, verdict, session). La route complète, elle, parle à la forge et au
     clone — la passer par un faux GitLab pour vérifier trois annotations n'éprouverait que le
     faux GitLab. */
  nommerBranches,
  /* Exportée pour les tests du mode restreint : ce qui tourne en fond, et le ménage. */
  etatFond: () => ({ fond: fondDemarre, menage: Boolean(retentionTimer && archiveTimer) }),
  async close() {
    await events.emit('app.shutdown', {}).catch(() => {});
    if (auditDemarre) {
      require('./data/audit').ecrire('mergerie.arret', {});
      require('./agent/etat-conformite').arreter();
      await require('./data/audit-envoi').arreter(2000);   // borné : ce qui n'est pas parti partira au prochain démarrage
    }
    await plugins.arreter().catch(() => {});
    planification.arreterAutoRefresh();
    require('./app/lib/connectivite').arreter();
    // Un timer oublié garde le process en vie : la suite de tests ne rendrait jamais la main.
    arreterJiraWatch();
    if (retentionTimer) { clearInterval(retentionTimer); retentionTimer = null; }
    if (archiveTimer) { clearInterval(archiveTimer); archiveTimer = null; }
    politique.arreterRelecture();
    require('./core/jetonlocal').arreterRotation();
    // Même raison pour le tic des horaires d'agents.
    agentschedule.arreter();
    jobs.programmation.arreter();
    jobs.recurrences.arreter();
    pipelines.arreter();
    return new Promise((resolve) => server.close(resolve));
  },
};
