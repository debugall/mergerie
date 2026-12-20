#!/usr/bin/env node
'use strict';
/* LA RÉPONSE POINT PAR POINT À LA REVUE RSSI N°2 — `docs/admin/HOMOLOGATION.md`, générée et vérifiée.
 *
 *   node scripts/homologation.js             régénère le document depuis les données ci-dessous et le dernier résultat
 *   node scripts/homologation.js --check     échoue si un fichier cité manque, si un test cité n'existe plus (titre
 *                                            introuvable dans son fichier) ou si le document n'est plus à jour
 *   node scripts/homologation.js --executer  lance chaque fichier de test cité, un par un, et consigne le résultat
 *                                            (environnement, versions, commande, décompte) dans
 *                                            `docs/admin/homologation-resultats.json`, puis régénère
 *
 * Ne charge rien de `src/`. Pour chaque action : le fichier modifié, le mécanisme, le test, le résultat obtenu. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const RACINE = path.join(__dirname, '..');
const CIBLE = path.join(RACINE, 'docs', 'admin', 'HOMOLOGATION.md');
const RESULTATS = path.join(RACINE, 'docs', 'admin', 'homologation-resultats.json');

/* [id, exigence, fichiers, mécanisme, tests [[fichier, titre]], limite|null] */
const ACTIONS = [
  ['P0.1', 'Restrictions Copilot réellement appliquées — toutes les sources d’argv',
    ['src/agent/conformite.js', 'src/agent/policy.js', 'src/agent/copilot.js', 'src/agent/session.js'],
    '`COPILOT_ARGS`, `AGENT_ARGS`, `agent_args`, profils et reprises aboutissent à un seul argv FINAL, contrôlé juste avant `spawn` (`controlerArgvFinal`) : options larges, options qui élargissent (`--add-dir`, `--allow-url`, outils MCP…) et options inconnues de l’aide du CLI refusées ; `--deny-tool`/`--allow-tool` exigés, aucun avalé par une option à valeur ; joker `shell(*)`, interpréteurs et enveloppes refusés (`bash*` compris).',
    [['e2e-politique-copilot.test.js', 'R1 : jamais --allow-all-tools ni restrictions manquantes sous politique'], ['e2e-politique-agents.test.js', '']],
    null],
  ['P0.1', 'Granularité git, enchaînements, crochets et configuration exécutable',
    ['src/agent/git-garde.js', 'src/agent/git-garde-env.js', 'src/agent/policy.js'],
    'Sous politique, le `git` de Copilot est un garde en tête de son `PATH` : sous-commandes admises seulement, options qui exécutent ou sortent du dépôt refusées, configuration locale exécutable refusée, vrai git lancé sans crochets ni `fsmonitor` ni `GIT_*`, chaque appel journalisé. Les commandes des vérificateurs ne sont plus données à l’agent. Hors politique : inchangé.',
    [['unit-git-garde.test.js', 'verdict : ce qui exécute ou sort du dépôt est refusé'], ['unit-git-garde.test.js', 'réel : le travail passe, hook et filtre locaux ne s’exécutent pas']],
    'Un git appelé par chemin absolu depuis un interpréteur échappe au garde : c’est la liste blanche des commandes (interpréteurs refusés) qui l’empêche.'],
  ['P0.1', 'Table des versions du CLI',
    ['scripts/compat-copilot.js', 'docs/admin/COPILOT-COMPAT.md'],
    'Une ligne par version testée (options, niveau, preuve) ; `agents.versions_min` se choisit dedans. Pas de liste fermée (décision du 20 déc. 2026) : le code exige les options.',
    [],
    'Table vide : le CLI Copilot réel n’est pas installé sur le poste de développement. À remplir sur un poste du pilote.'],
  ['P0.2', 'Preuve fiable : états explicites, tentative établie, contournements',
    ['src/agent/preuve-copilot.js', 'src/app/routes/agents.js', 'src/agent/conformite.js'],
    '22 sondes (témoins, outils, réseau, contournements shell et git) jugées sur leurs effets ; états `fuite`/`bloque`/`non-tente`/`sans-objet` ; une tentative s’établit par le journal du garde git ou la trace du CLI (`--log-dir`) ; `non-tente` rend la preuve incomplète, jamais réussie. Preuve liée à l’empreinte, à la version du CLI, à la version de la politique et à la signature des restrictions. Rapport lisible et exportable : `GET /api/agent/preuve[?telecharger=1]`.',
    [['e2e-politique-copilot.test.js', 'R2 : preuve Copilot — fuite détectée, impossible ≠ réussie'], ['e2e-politique-copilot.test.js', 'exiger_prouve : l’écriture attend la preuve de CETTE empreinte']],
    'Éprouvée contre un faux CLI (modes : fuite, fuite par git, muet, écho du prompt, vide, sain) ; à rejouer avec le CLI réel sur un poste du pilote. Un modèle qui écrirait lui-même une fausse ligne de refus ferait passer une sonde non tentée pour bloquée : les fuites, jugées sur les effets, restent détectées.'],
  ['P0.3', 'Isolation des vérificateurs obligatoire, sans repli',
    ['src/verify/isolation.js', 'src/verify/verifyrun.js', 'src/verify/politique-verif.js'],
    '`sandbox-exec` (macOS) ou `bubblewrap` (Linux) ; outil absent ou Windows : refus, jamais de repli. Un seul point d’exécution (`verifyrun`), quelle que soit l’origine (main, automatique, pipeline, chaîne).',
    [['e2e-politique-isolation.test.js', 'isolation impossible sur le poste'], ['e2e-politique-isolation.test.js', 'R3 : Windows'], ['e2e-politique-contournement.test.js', 'un seul point d’exécution des vérificateurs']],
    null],
  ['P0.3', 'Boucle locale : enfants, IPv4/IPv6, sockets Unix, API de Mergerie',
    ['src/verify/isolation.js', 'src/verify/relais-reseau.js', 'src/core/ecoute.js', 'src/agent/etat-conformite.js'],
    'Port de Mergerie toujours fermé ; `ports_locaux` sur 127.0.0.1 et ::1, processus enfants compris ; sockets Unix limitées au run et à `sockets_locales` (Linux : `/run`, `/var/run` masqués) ; `isolation` sans liste = écart `ports-locaux-absents` ; profil pilote : liste vide.',
    [['e2e-politique-isolation.test.js', 'R3 : `ports_locaux`'], ['e2e-politique-isolation.test.js', 'secrets et base illisibles']],
    null],
  ['P0.3', 'Secrets, autres clones, liens symboliques, trousseau, sockets de conteneurs',
    ['src/verify/isolation.js'],
    'Liste des secrets étendue (identifiants de registres, gestionnaires de mots de passe, trousseaux, historiques) ; dossier des clones illisible ; une règle porte sur la cible d’un lien ; trousseau macOS fermé ; moteurs de conteneurs fermés sauf déclaration (écart).',
    [['e2e-politique-isolation.test.js', 'secrets et base illisibles'], ['e2e-politique-isolation.test.js', 'profil macOS : Docker coupé par défaut']],
    null],
  ['P0.3', 'Limites de ressources',
    ['src/verify/limites.js'],
    'Mémoire (cgroup sous Linux, surveillance sur macOS), processus, taille de fichier, sortie.',
    [['e2e-politique-isolation.test.js', 'une limite de sortie arrête le run'], ['e2e-politique-isolation.test.js', 'une limite de mémoire']],
    'macOS : pas de limite mémoire fiable du noyau — surveillance toutes les 3 s.'],
  ['P0.4', 'Aucun secret dans les vérificateurs',
    ['src/verify/politique-verif.js', 'src/verify/verifyrun.js', 'src/jobs/verifications.js', 'src/core/politique.js'],
    'Variables sensibles (nom ou valeur) refusées ; `noms_autorises` en liste blanche ; exceptions par vérificateur, manuelles seulement, bornées par `exceptions_expirent_le` (écarts sans date / expirées) ; fichiers à secret du HOME jetable recopiés seulement si déclarés et pour un run manuel ; jetons du serveur filtrés par valeur.',
    [['e2e-politique-verificateurs.test.js', 'R4 : variables sensibles'], ['e2e-politique-verificateurs.test.js', 'les jetons du serveur, même sous un nom anodin']],
    null],
  ['P0.5', 'Politique non contournable — matrice complète',
    ['scripts/conformite-politique.js', 'docs/admin/CONFORMITE.md'],
    'Par clé : schéma, code, points d’entrée, tests unitaires, tests d’intégration, test de non-contournement de sa section ; `--check` échoue sur une clé absente ou une preuve introuvable.',
    [['e2e-politique-contournement.test.js', 'API sans l’écran']],
    null],
  ['P0.5', 'Base modifiée, import, synchro, profils, jobs en file',
    ['src/core/politique.js', 'src/data/config.js', 'src/jobs/ordonnanceur.js', 'src/jobs/pipeline/moteur.js', 'src/plugins/chargeur.js'],
    'Les valeurs imposées recouvrent la base à la lecture ; chaque lancement relit la politique si ses fichiers ont bougé (`aJour`) : un job en file est jugé au départ.',
    [['e2e-politique-contournement.test.js', 'base écrite directement'], ['e2e-politique-contournement.test.js', 'chaque job part sous la politique en vigueur']],
    null],
  ['P0.5', 'Fichier disparu, signature fausse, clé remplacée, expirée, champ ou règle inconnus',
    ['src/core/politique.js'],
    'Chacun donne le mode restreint au lancement suivant ; en mode restreint, plugins, pipelines et vérifications automatiques sont coupés.',
    [['e2e-politique-contournement.test.js', 'fichier changé sous un serveur qui tourne'], ['e2e-politique-contournement.test.js', 'un lancement d’agent après un remplacement non relu'], ['unit-politique.test.js', 'schéma strict']],
    'Une politique changée PENDANT un run ne l’interrompt pas : elle s’applique au lancement suivant.'],
  ['P0.5', 'Échec d’ACL → refus',
    ['src/core/politique.js'],
    'Propriétaire, mode et ACL (macOS `ls -le`, Linux `getfacl` avec entrées par défaut, Windows `Get-Acl` par SID) ; outil en échec = refus.',
    [['unit-politique.test.js', 'R6 : ACL étendues'], ['unit-politique.test.js', 'propriétaire : root seul peut écrire']],
    null],
  ['P1.1', 'Rapport ACL sur les trois systèmes',
    ['scripts/rapport-acl.js'],
    'Contrôle réel du dossier de la politique et auto-tests (ACL directe, héritée, masque, outil absent) ; rapport Markdown et JSON dans `dist/rapport-acl/`.',
    [['unit-politique.test.js', 'R6 : sur ce poste, une vraie ACL d’écriture est vue']],
    'Rejoué sur macOS et sur Linux (conteneur Debian, `acl`) le 20 déc. 2026 : tous les auto-tests réussis. Windows : à rejouer sur un poste du pilote.'],
  ['P1.2', 'Audit / SIEM, blocage facultatif',
    ['src/data/audit-envoi.js', 'src/agent/policy.js', 'src/verify/verifyrun.js', 'src/jobs/verifications.js'],
    '`audit.bloquer_si_retard: true` : aucun agent ni vérificateur ne part si l’audit est en retard, sans destination ou n’écrit plus ; sans la clé, écart seulement (décision du 20 déc. 2026).',
    [['e2e-audit.test.js', 'R7 : audit obligatoire, retard en minutes']],
    null],
  ['P1.3', 'Plugins coupés',
    ['src/plugins/chargeur.js', 'src/app/routes/plugins.js', 'src/core/politique.js'],
    '`plugins.actifs: false` et mode restreint : aucun plugin chargé, routes refusées, rien d’effacé.',
    [['e2e-politique-plugins.test.js', 'politique posée sans `plugins.actifs`'], ['e2e-politique-plugins.test.js', 'mode restreint : coupés']],
    null],
  ['P1.4', 'Pipelines et automatisation coupés',
    ['src/core/politique.js', 'src/app/routes/pipelines.js', 'src/jobs/pipeline/moteur.js', 'src/server.js'],
    '`pipelines.actifs: false`, `verificateurs.automatiques: false` et mode restreint : rien ne se crée, ne s’importe, ne se lance ni n’avance ; arrêter reste permis.',
    [['e2e-politique-plugins.test.js', 'R5 : `pipelines.actifs: false`'], ['e2e-politique-contournement.test.js', 'API sans l’écran'], ['e2e-politique-verificateurs.test.js', 'sous politique : la découverte ne lance rien']],
    null],
  ['P1.5', 'Chaîne d’approvisionnement',
    ['scripts/chaine-approvisionnement.js', 'scripts/publish-npm.sh', 'scripts/check-docs.js', '.github/workflows/ci.yml', 'docs/admin/CHAINE-APPROVISIONNEMENT.md'],
    'SBOM CycloneDX, `npm audit` (élevée : échec), scripts d’installation, SHA-256 et intégrité de l’archive ; après publication, `--verifier-publie` compare l’intégrité du registre à celle de l’archive analysée ; actions épinglées par SHA (vérifié par `check:docs`) ; SAST Semgrep sur `main` et `develop`.',
    [],
    'Provenance : publication manuelle conservée (décision du 20 déc. 2026), donc pas d’attestation SLSA.'],
  ['§4', 'Profil cible du pilote',
    ['docs/admin/mergerie-policy.pilote.json'],
    'Copilot seul, prouvé, empreinte du binaire ; aucune commande donnée à l’agent ; vérificateurs isolés, HOME jetable, sans Docker, `ports_locaux` et `sockets_locales` vides, liste blanche des variables ; plugins, pipelines, partage coupés ; audit obligatoire et bloquant ; connexions hors liste refusées ; coffre et expiration exigés ; aucune mise à jour en ligne.',
    [['unit-politique.test.js', 'le profil pilote est valide et strict']],
    'L’empreinte du binaire (`binaires`) est un gabarit : à remplacer par celle du CLI déployé.'],
];

const lire = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
const fichiersTests = () => [...new Set(ACTIONS.flatMap((a) => a[4].map(([f]) => f)))];

function generer(res) {
  const resultat = (f) => {
    const r = res && res.fichiers && res.fichiers[f];
    if (!r) return 'non rejoué';
    return `${r.fail ? '**' : ''}${r.pass} réussis, ${r.fail} en échec${r.skip ? `, ${r.skip} sautés` : ''}${r.fail ? '**' : ''}`;
  };
  const lignes = ACTIONS.map(([id, exig, fichiers, meca, tests, limite]) => `### ${id} — ${exig}

- **Fichiers** : ${fichiers.map((f) => `\`${f}\``).join(', ')}
- **Mécanisme** : ${meca}
- **Tests** : ${tests.length ? tests.map(([f, t]) => `\`test/${f}\`${t ? ` — « ${t}… »` : ''}`).join(' ; ') : '—'}
- **Résultat** : ${tests.length ? [...new Set(tests.map(([f]) => f))].map((f) => `\`${f}\` : ${resultat(f)}`).join(' ; ') : 'contrôle hors suite (voir le mécanisme)'}${limite ? `\n- **Limite** : ${limite}` : ''}
`).join('\n');
  const env = res ? res.env : null;
  return `# Homologation — réponse à la revue RSSI n°2

> Généré par \`node scripts/homologation.js\` — ne pas éditer à la main : \`npm run check:docs\` échoue si un fichier
> cité manque, si un test cité n'existe plus ou si ce document ne correspond plus aux données du script.
> \`node scripts/homologation.js --executer\` rejoue chaque fichier de test cité et met à jour les résultats.

**Principe tenu partout : hors mode administré, rien ne change.** Chaque mécanisme ci-dessous ne joue que sous une
politique appliquée (ou en mode restreint) ; les tests « sans politique » de chaque fichier le prouvent.

## Dernière exécution

${env ? `| | |
|---|---|
| Date | ${env.date} |
| Système | ${env.systeme} |
| Node | ${env.node} |
| Git | ${env.git} |
| Base | \`${env.commit}\`${env.arbre_modifie ? ' (arbre modifié : changements non commités compris)' : ''} |
| Commande | \`${env.commande}\` |
| Total | ${env.total.pass} réussis, ${env.total.fail} en échec, ${env.total.skip} sautés |` : '*Jamais exécuté : `node scripts/homologation.js --executer`.*'}

## Point par point

${lignes}
## Liste de validation (§6)

- [${res && !res.env.total.fail ? 'x' : ' '}] Tous les tests cités ci-dessus réussissent (dernière exécution).
- [x] \`npm run check\` : matrice de conformité complète, documentation générée à jour, actions épinglées.
- [ ] Preuve Copilot réussie avec le CLI réel, rapport exporté joint, ligne ajoutée à \`COPILOT-COMPAT.md\`.
- [ ] \`node scripts/rapport-acl.js\` rejoué sur un poste Windows du pilote (macOS et Linux : faits).
- [ ] \`scripts/test-isolation.sh\` rejoué sur un Mac et un Linux du pilote.
- [ ] Empreinte du binaire Copilot déployé reportée dans le profil pilote, politique signée et déployée.
- [ ] Destination SIEM joignable depuis un poste du pilote ; règles d'alerte de \`AUDIT.md\` posées.

## Limites connues

- Pas de CLI Copilot réel sur le poste de développement : la preuve et le garde git sont éprouvés contre un faux CLI
  qui reproduit ses comportements (fuite, fuite par git, muet, vide, sain).
- Windows : aucune isolation des vérificateurs (\`isolation: true\` y refuse tout lancement) ; contrôle des ACL éprouvé
  sur des sorties de \`Get-Acl\` seulement.
- Linux : la sandbox \`bubblewrap\` a été rejouée dans un conteneur Debian privilégié, pas sur un poste réel.
- Une politique changée pendant un run ne l'interrompt pas ; elle vaut au lancement suivant.
- Provenance npm : publication manuelle, pas d'attestation SLSA (voir \`CHAINE-APPROVISIONNEMENT.md\`).
`;
}

function verifier() {
  const erreurs = [];
  for (const [id, , fichiers, , tests] of ACTIONS) {
    for (const f of fichiers) if (!fs.existsSync(path.join(RACINE, f))) erreurs.push(`${id} : ${f} introuvable`);
    for (const [f, t] of tests) {
      const s = lire(path.join(RACINE, 'test', f));
      if (s == null) erreurs.push(`${id} : test/${f} introuvable`);
      else if (t && !s.includes(t)) erreurs.push(`${id} : test/${f} n'a plus de test « ${t} »`);
    }
  }
  return erreurs;
}

const res = JSON.parse(lire(RESULTATS) || 'null');
if (process.argv.includes('--executer')) {
  const git = (...a) => { const r = spawnSync('git', a, { cwd: RACINE, encoding: 'utf8' }); return r.status === 0 ? r.stdout.trim() : null; };
  const envTest = { ...process.env };
  delete envTest.MERGERIE_DATA_DIR;   // chaque fichier pose le sien
  const fichiers = {};
  const total = { pass: 0, fail: 0, skip: 0 };
  for (const f of fichiersTests()) {
    process.stdout.write(`${f}… `);
    const r = spawnSync(process.execPath, ['--test', path.join('test', f)], { cwd: RACINE, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, env: envTest });
    const n = (k) => Number((new RegExp(`^# ${k} (\\d+)`, 'm').exec(r.stdout) || [0, 0])[1]);
    fichiers[f] = { pass: n('pass'), fail: n('fail') + (r.status && !n('fail') ? 1 : 0), skip: n('skipped') };
    for (const k of ['pass', 'fail', 'skip']) total[k] += fichiers[f][k];
    console.log(`${fichiers[f].pass} ok, ${fichiers[f].fail} ko, ${fichiers[f].skip} sautés`);
  }
  const resultats = {
    env: {
      date: new Date().toISOString(), systeme: `${os.type()} ${os.release()} (${process.platform}/${process.arch})`, node: process.version,
      git: (git('--version') || '').replace(/^git version /, ''), commit: git('rev-parse', '--short', 'HEAD'),
      arbre_modifie: git('status', '--porcelain', '--untracked-files=no') !== '', commande: 'node scripts/homologation.js --executer', total,
    },
    fichiers,
  };
  fs.writeFileSync(RESULTATS, `${JSON.stringify(resultats, null, 2)}\n`);
  fs.writeFileSync(CIBLE, generer(resultats));
  console.log(`écrit ${path.relative(RACINE, CIBLE)} — ${total.pass} réussis, ${total.fail} en échec`);
  process.exit(total.fail ? 1 : 0);
}
const erreurs = verifier();
if (process.argv.includes('--check')) {
  if (lire(CIBLE) !== generer(res)) erreurs.push('docs/admin/HOMOLOGATION.md ne correspond plus : node scripts/homologation.js');
  if (erreurs.length) { console.error(`✗ ${erreurs.join('\n✗ ')}`); process.exit(1); }
  console.log(`✓ homologation : ${ACTIONS.length} actions, chacune avec ses fichiers et ses tests`);
} else {
  if (erreurs.length) { console.error(`✗ ${erreurs.join('\n✗ ')}`); process.exit(1); }
  fs.writeFileSync(CIBLE, generer(res));
  console.log(`écrit ${path.relative(RACINE, CIBLE)}`);
}
