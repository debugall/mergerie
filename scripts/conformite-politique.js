#!/usr/bin/env node
'use strict';
/* LA MATRICE DE CONFORMITÉ DE LA POLITIQUE (retours RSSI, R5) : pour CHAQUE clé du schéma (`src/core/politique.js`),
 * ce qu'elle fait, le code qui l'applique et le test qui le prouve. Écrit `docs/admin/CONFORMITE.md` ;
 * `--check` (dans `npm run check:docs`) échoue si :
 *   - une clé du schéma manque ici (une clé ajoutée sans son application ni sa preuve) — ou une entrée d'ici n'est
 *     plus dans le schéma ;
 *   - un fichier cité n'existe pas, ou ne contient plus la chaîne qui y désigne l'application ou la preuve ;
 *   - le document généré diffère de celui du dépôt.
 * Une clé « métadonnée » ne protège rien et le dit ; aucune clé n'est « lue seulement » : une clé qui n'agit pas
 * n'a pas sa place dans le schéma (le schéma refuse ce qu'il ne connaît pas).
 * Le schéma est lu sans charger la base (`core/politique.js` n'importe que `core/`). */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const RACINE = path.join(__dirname, '..');
const CIBLE = path.join(RACINE, 'docs', 'admin', 'CONFORMITE.md');
process.env.MERGERIE_DATA_DIR = process.env.MERGERIE_DATA_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'conformite-'));
const { SCHEMA } = require('../src/core/politique');

/* [état, effet, [[fichier de src/, chaîne]...], [[fichier de test/, chaîne]...]] */
const M = {
  version: ['métadonnée', 'identifie la politique : état, audit, preuve Copilot (une nouvelle version redemande la preuve)', [['core/politique.js', 'doc.version'], ['agent/conformite.js', 'versionPolitique']], [['unit-politique.test.js', 'version'], ['e2e-politique-copilot.test.js', "version: 'pol-2'"]]],
  organisation: ['métadonnée', 'informative, n’impose rien', [['core/politique.js', 'organisation:']], [['unit-politique.test.js', 'chaque clé du schéma']]],
  emise_le: ['métadonnée', 'informative, n’impose rien', [['core/politique.js', 'emise_le:']], [['unit-politique.test.js', 'chaque clé du schéma']]],
  expire_le: ['appliquée', 'expirée : mode restreint ; alerte à J-14', [['core/politique.js', 'expire_le']], [['unit-politique.test.js', 'expirée']]],
  'agents.mode': ['appliquée', '`secure` : mode sécurisé imposé (superposé à la lecture, refusé à l’écriture)', [['core/politique.js', 'agent_mode']], [['unit-politique.test.js', "mode: 'secure'"], ['e2e-politique-copilot.test.js', "mode: 'secure'"]]],
  'agents.backends_autorises': ['appliquée', 'backend hors liste refusé au lancement, sans bascule', [['agent/conformite.js', 'backends_autorises']], [['e2e-politique-copilot.test.js', 'backends_autorises']]],
  'agents.versions_min': ['appliquée', 'version du binaire contrôlée au lancement', [['agent/conformite.js', 'versions_min']], [['e2e-politique-copilot.test.js', 'versions_min']]],
  'agents.binaires': ['appliquée', 'empreinte SHA-256 (et chemin) du binaire exigée', [['agent/conformite.js', 'a.binaires']], [['e2e-politique-copilot.test.js', 'binaires:']]],
  'agents.args_interdits': ['appliquée', 'options interdites refusées à l’écriture et au lancement', [['core/politique.js', 'args_interdits'], ['agent/conformite.js', 'argsInterdits']], [['e2e-politique-copilot.test.js', 'args_interdits']]],
  'agents.args_autorises': ['appliquée', 'liste blanche des options de l’agent', [['agent/conformite.js', 'args_autorises']], [['e2e-politique-copilot.test.js', 'args_autorises']]],
  'agents.commandes_autorisees': ['appliquée', 'liste blanche des commandes de l’agent en écriture et des profils', [['agent/policy.js', 'commandes_autorisees']], [['e2e-politique-copilot.test.js', 'commandes_autorisees']]],
  'agents.copilot': ['appliquée', 'identité du compte (`cli`, `jeton`), preuve exigée pour écrire (`exiger_prouve`)', [['agent/conformite.js', 'exiger_prouve'], ['agent/preuve-copilot.js', 'batterie']], [['e2e-politique-copilot.test.js', 'exiger_prouve'], ['e2e-politique-copilot.test.js', "identite: 'cli'"]]],
  'plugins.actifs': ['appliquée', 'seul `true` autorise les plugins : sinon aucun découvert, activé, appelé', [['core/politique.js', 'pluginsCoupes'], ['app/routes/plugins.js', 'pluginsCoupes']], [['e2e-politique-plugins.test.js', 'actifs']]],
  'verificateurs.automatiques': ['appliquée', '`false` : aucune vérification partie seule (MR, périmée, pipeline)', [['core/politique.js', 'verifsAutoInterdites'], ['app/lib/decouverte.js', 'verifsAutoInterdites']], [['e2e-politique-verificateurs.test.js', 'automatiques']]],
  'verificateurs.commandes_autorisees': ['appliquée', 'commandes des vérificateurs par empreinte publiée', [['verify/politique-verif.js', 'commandes_autorisees']], [['e2e-politique-verificateurs.test.js', 'commandes_autorisees']]],
  'verificateurs.home_jetable': ['appliquée', 'HOME vide et jetable, même lancé à la main', [['verify/politique-verif.js', 'home_jetable']], [['e2e-politique-verificateurs.test.js', 'home_jetable']]],
  'verificateurs.home_fichiers': ['appliquée', 'fichiers copiés en lecture seule dans le HOME jetable', [['verify/politique-verif.js', 'home_fichiers']], [['e2e-politique-verificateurs.test.js', 'home_fichiers']]],
  'verificateurs.home_caches': ['appliquée', 'caches propres aux vérificateurs, liés dans le HOME jetable', [['verify/politique-verif.js', 'home_caches']], [['e2e-politique-verificateurs.test.js', 'home_caches']]],
  'verificateurs.isolation': ['appliquée', 'chaque commande en bac à sable (macOS, Linux) ; impossible : refus, jamais de repli', [['verify/politique-verif.js', 'isolation'], ['verify/isolation.js', 'profilMac']], [['e2e-politique-isolation.test.js', 'isolation: true']]],
  'verificateurs.lecture_interdite': ['appliquée', 'chemins ajoutés aux secrets illisibles du bac à sable', [['verify/isolation.js', 'lecture_interdite']], [['e2e-politique-isolation.test.js', 'lecture_interdite']]],
  'verificateurs.reseau_autorise': ['appliquée', 'seuls ces hôtes, par un proxy par exécution', [['verify/verifyrun.js', 'reseau_autorise']], [['e2e-politique-isolation.test.js', 'reseau_autorise']]],
  'verificateurs.docker': ['appliquée', 'moteur de conteneurs permis (tous, ou les vérificateurs listés) — écart déclaré `docker-autorise:<vérificateur>`', [['verify/isolation.js', 'dockerPermis'], ['agent/etat-conformite.js', 'docker-autorise']], [['e2e-politique-isolation.test.js', 'docker-autorise:integration']]],
  'verificateurs.ports_locaux': ['appliquée', 'liste blanche des ports de la boucle locale (processus enfants compris) ; absente : boucle ouverte, moteurs de conteneurs fermés ; inventaire dans l’état de conformité', [['verify/isolation.js', 'portsLocaux'], ['agent/etat-conformite.js', 'boucle_locale']], [['e2e-politique-isolation.test.js', 'ports_locaux: [portLocal]']]],
  'verificateurs.variables': ['appliquée', 'variables sensibles (nom ou valeur) refusées ; exception par vérificateur lancé à la main, jamais en automatique ; fichiers à secret du HOME jetable non recopiés sauf déclarés', [['verify/politique-verif.js', 'exigerVariables'], ['jobs/verifications.js', 'exigerVariables'], ['verify/verifyrun.js', 'exigerVariables']], [['e2e-politique-verificateurs.test.js', 'sensibles_autorisees']]],
  'verificateurs.limites': ['appliquée', 'mémoire, processus, taille de fichier, sortie', [['verify/limites.js', 'limites']], [['e2e-politique-isolation.test.js', 'limites:']]],
  'pipelines.actifs': ['appliquée', '`false` : aucun pipeline créé, importé, lancé ni avancé, API comprise ; arrêter reste permis', [['core/politique.js', 'pipelinesCoupes'], ['app/routes/pipelines.js', 'pipelinesCoupes'], ['jobs/pipeline/moteur.js', 'pipelinesCoupes']], [['unit-politique.test.js', 'pipelines: { actifs'], ['e2e-politique-plugins.test.js', 'pipelines: { actifs: false }']]],
  'partage.actif': ['appliquée', '`false` : aucune synchronisation du dépôt partagé', [['data/datasync.js', 'partage']], [['e2e-politique.test.js', 'partage: { actif: false }']]],
  'partage.categories': ['appliquée', 'seules ces catégories partent et arrivent', [['data/categories.js', 'categories']], [['e2e-partage-politique.test.js', 'categories']]],
  'partage.depot_impose': ['appliquée', 'synchronisation seulement vers ce dépôt', [['data/datasync.js', 'depot_impose']], [['e2e-partage-politique.test.js', 'depot_impose']]],
  'partage.secrets': ['appliquée', 'tout élément porteur d’un secret retenu, dans les deux sens', [['data/partage-filtre.js', 'secrets']], [['e2e-partage-politique.test.js', 'secrets']]],
  'partage.motifs': ['appliquée', 'motifs propres à l’organisation, retenus comme des secrets', [['data/partage-filtre.js', 'motifs']], [['e2e-partage-politique.test.js', 'motifs']]],
  'partage.tracer_poste': ['appliquée', 'identifiant opaque du poste sur chaque commit', [['data/partage-garde.js', 'tracer_poste']], [['e2e-partage-politique.test.js', 'tracer_poste']]],
  'partage.branche_protegee': ['appliquée', 'branche protégée vérifiée auprès de la forge', [['data/partage-branche.js', 'branche_protegee']], [['e2e-partage-politique.test.js', 'branche_protegee']]],
  'partage.signature': ['appliquée', 'commits signés SSH exigés à partir d’un commit', [['data/partage-garde.js', 'signature']], [['e2e-partage-politique.test.js', 'signature']]],
  'reseau.exposition': ['appliquée', '`false` : refus de démarrer exposé ; 503 si la politique arrive après', [['app/middleware/origine.js', 'exposition']], [['e2e-reseau-politique.test.js', 'exposition: false']]],
  'reseau.port': ['appliquée', 'port imposé à l’instance réelle', [['agent/etat-conformite.js', 'port']], [['e2e-reseau-politique.test.js', 'port:']]],
  'reseau.rotation_jeton_minutes': ['appliquée', 'rotation du jeton local, grâce de 10 min', [['core/jetonlocal.js', 'rotation_jeton_minutes']], [['e2e-reseau-politique.test.js', 'rotation_jeton_minutes']]],
  'reseau.debit': ['appliquée', 'écritures et lancements par minute, flux SSE ouverts', [['app/middleware/debit.js', 'debit']], [['e2e-reseau-politique.test.js', 'debit:']]],
  'reseau.connexions': ['appliquée', '`signaler` (écart) ou `refuser` (avant connexion) un hôte hors liste', [['core/sortie.js', 'connexions']], [['e2e-reseau-politique.test.js', "connexions: 'refuser'"]]],
  'audit.destination': ['appliquée', 'journal d’audit chaîné, expédié au SIEM ; poste muet = écart', [['data/audit.js', 'destination'], ['data/audit-envoi.js', 'destination']], [['e2e-audit.test.js', 'destination']]],
  'audit.obligatoire': ['appliquée', 'audit local toujours actif ; sans destination : écart `audit-sans-destination` (jamais un blocage)', [['data/audit.js', 'obligatoire'], ['agent/etat-conformite.js', 'audit-sans-destination']], [['e2e-audit.test.js', 'audit-sans-destination']]],
  'audit.retard_max_minutes': ['appliquée', 'SIEM muet au-delà de ce délai : écart `audit-en-retard` (jamais un blocage)', [['data/audit-envoi.js', 'retard_max_minutes']], [['e2e-audit.test.js', 'retard_max_minutes: 5']]],
  'audit.retention_jours': ['appliquée', 'rétention du journal local', [['data/audit.js', 'retention_jours']], [['e2e-audit.test.js', 'retention_jours']]],
  'audit.entete': ['appliquée', 'en-tête d’authentification HTTPS du SIEM', [['data/audit-envoi.js', 'entete']], [['e2e-audit.test.js', 'entete:']]],
  'audit.ca': ['appliquée', 'autorité de certification du SIEM', [['data/audit-envoi.js', 'audit.ca']], [['e2e-audit.test.js', 'ca:']]],
  'retention.historique_jours': ['appliquée', 'rétention de l’historique imposée', [['core/politique.js', 'historique_jours']], [['unit-politique.test.js', 'historique_jours']]],
  'retention.mr_jours': ['appliquée', 'rétention des MR fermées imposée', [['core/politique.js', 'mr_jours']], [['unit-politique.test.js', 'mr_jours']]],
  'retention.categories': ['appliquée', 'rétention par catégorie sur ce poste', [['data/retention-partage.js', 'categories']], [['e2e-partage-politique.test.js', 'retention']]],
  'secrets.coffre_obligatoire': ['appliquée', 'aucune intégration sans coffre ; écarts `coffre-absent`, `coffre-verrouille`', [['data/coffre.js', 'coffre_obligatoire']], [['e2e-secrets-politique.test.js', 'coffre_obligatoire']]],
  'secrets.expiration_obligatoire': ['appliquée', 'nouveau jeton de forge sans date refusé à la saisie', [['data/jetons.js', 'expiration_obligatoire']], [['e2e-secrets-politique.test.js', 'expiration_obligatoire']]],
  'mises_a_jour.autorisees': ['appliquée', '`false` : installation de plugin depuis git et mise à jour de plugin refusées (Mergerie ne se met jamais à jour seul)', [['app/routes/plugins.js', 'mises_a_jour']], [['e2e-politique-plugins.test.js', 'mises_a_jour: { autorisees: false }']]],
  'forges.hotes_autorises': ['appliquée', 'nouvelle URL hors liste refusée ; connexions contrôlées (`reseau.connexions`)', [['core/sortie.js', 'hotes_autorises'], ['core/politique.js', 'hotes_autorises']], [['e2e-reseau-politique.test.js', 'hotes_autorises']]],
};

/* LES CONTOURNEMENTS FERMÉS : un chemin autre que l'écran principal par lequel une clé pourrait être évitée. */
const CONTOURNEMENTS = [
  ['Un job mis en file AVANT un changement de politique', 'chaque contrôle d’agent se fait au lancement réel (`argvSelonMode`, `controlerArgvFinal`), jamais à la mise en file : le job est jugé par la politique du moment où il part', [['agent/policy.js', 'controlerArgvFinal'], ['agent/copilot.js', 'controlerArgvFinal'], ['agent/session.js', 'controlerArgvFinal']], [['e2e-politique-copilot.test.js', 'controlerArgvFinal']]],
  ['Une politique retirée d’un poste administré', 'la clé publique reste dans le dossier système : mode restreint, raison `absente`', [['core/politique.js', 'administreParDossier']], [['unit-politique.test.js', 'administreParDossier']]],
  ['Les routes de l’API, appelées sans l’écran', 'mode restreint : toute écriture refusée ; plugins et pipelines coupés : 403 avant le handler', [['app/routes/plugins.js', 'refuserSiCoupes'], ['app/routes/pipelines.js', 'refuserSiCoupes']], [['e2e-politique.test.js', 'toute route d’écriture refusée'], ['e2e-politique-plugins.test.js', 'POLITIQUE_PIPELINES']]],
  ['Un profil d’agent venu de la synchronisation', 'approuvé sur le poste avant de tourner ; outils trop larges refusés à l’enregistrement et marqués non conformes', [['agent/profile/modele.js', 'jokersTropLarges']], [['e2e-politique-agents.test.js', 'policy_nonconform']]],
  ['L’import du dépôt partagé', 'catégories fermées ni lues ni écrites ; un élément porteur de secret n’entre pas', [['data/partage-filtre.js', 'secrets']], [['e2e-partage-politique.test.js', 'à l’import']]],
  ['Un pipeline importé ou lancé par l’API', '`pipelines.actifs: false` refuse import, lancement, rejeu ; le moteur gèle les lancements ouverts', [['jobs/pipeline/moteur.js', 'pipelinesCoupes']], [['e2e-politique-plugins.test.js', 'pipelines/import']]],
  ['Une option large glissée dans `COPILOT_ARGS`, un profil ou une reprise', 'refusée, jamais retirée en silence ; l’argv final est relu juste avant le lancement', [['agent/conformite.js', 'exigerArgvCopilot']], [['e2e-politique-copilot.test.js', 'copilot-argv-large']]],
];

const cles = [];
for (const [k, v] of Object.entries(SCHEMA)) {
  if (typeof v === 'function') cles.push(k); else for (const sk of Object.keys(v)) cles.push(`${k}.${sk}`);
}
const erreurs = [];
for (const k of cles) if (!M[k]) erreurs.push(`clé du schéma absente de la matrice : ${k}`);
for (const k of Object.keys(M)) if (!cles.includes(k)) erreurs.push(`entrée de la matrice hors du schéma : ${k}`);
const lire = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
for (const [k, , code, tests] of [...Object.entries(M).map(([k, v]) => [k, ...v.slice(1)]), ...CONTOURNEMENTS]) {
  for (const [f, ch] of code) {
    const s = lire(path.join(RACINE, 'src', f));
    if (s == null) erreurs.push(`${k} : src/${f} introuvable`); else if (!s.includes(ch)) erreurs.push(`${k} : src/${f} ne contient pas « ${ch} »`);
  }
  if (!tests.length) erreurs.push(`${k} : aucun test`);
  for (const [f, ch] of tests) {
    const s = lire(path.join(RACINE, 'test', f));
    if (s == null) erreurs.push(`${k} : test/${f} introuvable`); else if (!s.includes(ch)) erreurs.push(`${k} : test/${f} ne contient pas « ${ch} »`);
  }
}

const doc = `# Matrice de conformité de la politique

> Généré par \`node scripts/conformite-politique.js\` — ne pas éditer à la main. \`npm run check:docs\` échoue si une
> clé du schéma n'a pas son application et son test, ou si un fichier cité ne la porte plus.

Chaque clé ne joue que si elle est posée ; sans politique, rien ne change. « Métadonnée » : ne protège rien.

| Clé | État | Effet | Appliquée par | Prouvée par |
|---|---|---|---|---|
${cles.filter((k) => M[k]).map((k) => {
    const [etat, effet, code, tests] = M[k];
    return `| \`${k}\` | ${etat} | ${effet} | ${code.map(([f]) => `\`src/${f}\``).join(', ')} | ${[...new Set(tests.map(([f]) => f))].map((f) => `\`test/${f}\``).join(', ')} |`;
  }).join('\n')}

## Les contournements fermés

| Chemin | Ce qui le ferme | Appliqué par | Prouvé par |
|---|---|---|---|
${CONTOURNEMENTS.map(([c, effet, code, tests]) => `| ${c} | ${effet} | ${code.map(([f]) => `\`src/${f}\``).join(', ')} | ${[...new Set(tests.map(([f]) => f))].map((f) => `\`test/${f}\``).join(', ')} |`).join('\n')}
`;

if (process.argv.includes('--check')) {
  if (lire(CIBLE) !== doc) erreurs.push('docs/admin/CONFORMITE.md n’est pas à jour : node scripts/conformite-politique.js');
  if (erreurs.length) { console.error(`✗ matrice de conformité :\n  ${erreurs.join('\n  ')}`); process.exit(1); }
  console.log(`✓ matrice de conformité : ${cles.length} clés, chacune appliquée et prouvée`);
} else {
  fs.writeFileSync(CIBLE, doc);
  if (erreurs.length) { console.error(`⚠ ${erreurs.length} écart(s) :\n  ${erreurs.join('\n  ')}`); process.exit(1); }
  console.log(`écrit ${path.relative(RACINE, CIBLE)}`);
}
