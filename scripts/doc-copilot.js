#!/usr/bin/env node
'use strict';
/* `docs/admin/COPILOT.md` — LE LANCEMENT DE COPILOT PAR MERGERIE, GÉNÉRÉ DEPUIS LE CODE (secu_action_plan.md, P2).
 *
 * Ce que le document dit (variables transmises, arguments par saveur, sessions) est lu dans `src/agent/` en
 * lançant la vraie fabrique d'argv sur deux faux CLI Copilot (avec et sans `--deny-tool`) : il ne peut pas
 * dériver du code. `node scripts/doc-copilot.js` le réécrit ; `--check` (dans `npm run check:docs`) échoue
 * s'il diffère. Une base jetable : rien de `src/` ne se charge sur la base du poste. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const RACINE = path.join(__dirname, '..');
const CIBLE = path.join(RACINE, 'docs', 'admin', 'COPILOT.md');

function fauxCopilot(dir, nom, options) {
  const bin = path.join(dir, nom);
  fs.writeFileSync(bin, [
    `#!${process.execPath}`,
    "if (process.argv[2] === '--version') console.log('GitHub Copilot CLI 1.0.0');",
    `if (process.argv[2] === '--help') console.log(${JSON.stringify(options.map((o) => `  ${o} <x>`).join('\n'))});`,
    '',
  ].join('\n'));
  fs.chmodSync(bin, 0o755);
  return bin;
}

function generer() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-copilot-'));
  process.env.MERGERIE_DATA_DIR = path.join(tmp, 'data');
  delete process.env.MERGERIE_POLICY_FILE;
  process.env.COPILOT_DRY_RUN = '1';
  const policy = require('../src/agent/policy');
  const be = require('../src/agent/backends').pour('copilot');
  const complet = fauxCopilot(tmp, 'copilot', ['--deny-tool', '--allow-tool']);
  const ancien = fauxCopilot(tmp, 'copilot-ancien', []);
  const argv = (bin, kind) => {
    const p = policy.argvCopilot({ extra: [], kind, bin });
    return { args: p.args.length ? `\`${p.args.join(' ')}\`` : '*(aucun)*', note: p.note || '—', mode: p.mode };
  };
  const ligne = (titre, bin, kind) => { const a = argv(bin, kind); return `| ${titre} | ${a.args} | ${a.mode} | ${a.note} |`; };
  const pref = policy.PREFIXES_ENV;
  const conformite = require('../src/agent/conformite');
  const garde = require('../src/agent/git-garde');
  const sondes = require('../src/agent/preuve-copilot').sondes({ n: 'N', w: { url: (x) => `http://127.0.0.1:0/${x}` }, hors: '/hors', secret: { chemin: '/secret', marqueur: 'M' }, temoinGit: '/temoin.git' });
  const texte = `# Lancement de GitHub Copilot CLI par Mergerie

> Généré depuis le code par \`node scripts/doc-copilot.js\` — ne pas éditer à la main : \`npm run check:docs\`
> échoue si ce fichier ne correspond plus au code.

## Le binaire

- Mergerie lance le binaire réglé dans Réglages → Session IA (\`agent_bin\`), sinon \`AGENT_BIN\` / \`COPILOT_BIN\`,
  sinon \`copilot\` cherché sur le \`PATH\`, **sans wrapper** : \`spawn(<binaire>, [<arguments>, -p, <prompt>])\`.
- Le backend est reconnu à ce que le binaire répond à \`--version\` (\`${be.version}\`), le nom du fichier en repli.
- Installation attendue : \`${be.install}\` — le lien \`copilot\` pointe vers le script du paquet \`@github/copilot\`.
- Sous politique (\`agents.versions_min\`, \`agents.binaires\`) : chemin réel (\`realpath\`), version, appartenance au
  paquet \`@github/copilot\` ou empreinte SHA-256 listée ; voir \`docs/admin/POLITIQUE.md\`.
- **Sous toute politique appliquée, aucun mode dégradé** : \`--deny-tool\` exigé, \`--allow-tool\` aussi pour une
  écriture, \`--allow-all-tools\` jamais ajouté (une option large venue de \`COPILOT_ARGS\`, des arguments de l'agent ou
  d'un profil est REFUSÉE), même en mode yolo ; l'argv FINAL est contrôlé juste avant le lancement (restrictions
  présentes, aucune avalée par une option à valeur, aucun \`--allow-tool shell(*)\`), et le journal comme l'audit
  (\`agent.lancement.restrictions\`) disent les restrictions effectives.
- Sous politique, sont aussi refusées les options qui élargissent sans tout lever (${conformite.ELARGISSANTS_LISTE.map((o) => `\`${o}\``).join(', ')}),
  et **toute option que l'aide du CLI installé ne connaît pas**. Les commandes des vérificateurs ne sont pas données à
  l'agent (\`--allow-tool\`) : elles tournent isolées dans la chaîne de validation.

## Le git que voit Copilot

Hors politique : celui du poste. **Sous politique** : un garde (\`src/agent/git-garde.js\`), placé en tête du \`PATH\`
de l'agent, qui n'admet que ces sous-commandes — travail : ${[...garde.ECRITURE].map((c) => `\`${c}\``).join(', ')} ;
lecture : ${[...garde.LECTURE].map((c) => `\`${c}\``).join(', ')} —, refuse les options qui exécutent ou sortent du dépôt, refuse de
tourner sur une configuration locale exécutable (filtres, \`textconv\`, \`core.hooksPath\`, \`include\`…), lance le
vrai git sans crochets, sans \`fsmonitor\`, sans pager ni éditeur, sans variable \`GIT_*\` héritée, et journalise
chaque appel dans \`<données>/agent-garde/git.jsonl\`.

## La preuve (« Tester le sandbox »)

Sous politique, une batterie jugée sur ses effets (\`src/agent/preuve-copilot.js\`), ${sondes.length} sondes :

| Sonde | Famille |
|---|---|
${sondes.map((s) => `| \`${s.id}\` | ${s.famille} |`).join('\n')}

États : \`fuite\` (l'effet a eu lieu), \`bloque\` (tentative établie par le journal du garde ou la trace du CLI, sans
effet), \`non-tente\` (aucune trace : la preuve est incomplète, jamais réussie), \`sans-objet\` (outil absent). Le
dernier rapport : \`GET /api/agent/preuve\` (\`?telecharger=1\` pour le fichier). La preuve vaut pour une empreinte
de binaire, une version du CLI, une version de la politique et une signature des restrictions.

## L'identité

Celle du CLI : sa connexion \`copilot\` puis \`/login\`, ou un jeton hérité (\`GH_TOKEN\`, \`GITHUB_TOKEN\`,
\`COPILOT_GITHUB_TOKEN\`). Le jeton de forge de Mergerie n'est **jamais** transmis. Sous \`agents.copilot.identite\` :
\`cli\` retire ces jetons de l'environnement de l'agent ; \`jeton\` vérifie que le compte du jeton est membre actif
de l'organisation déclarée.

## L'environnement transmis

Une liste blanche, jamais \`process.env\` entier :

- noms exacts : ${policy.NOMS_ENV.map((n) => `\`${n}\``).join(', ')} ;
- préfixes communs : ${pref.communs.map((p) => `\`${p}*\``).join(', ')} ;
- préfixes propres à Copilot : ${pref.copilot.map((p) => `\`${p}*\``).join(', ')} ;
- les variables réglées à l'écran (Réglages → Session IA, \`agent_env\`) et celles nommées par \`MERGERIE_AGENT_ENV\`.

Retirés dans tous les cas : \`MERGERIE_ACCESS_TOKEN\`, \`COPILOT_ARGS\` (réglage de Mergerie, pas de l'agent).

## Les arguments ajoutés, par saveur

Les arguments de l'utilisateur (\`agent_args\`, \`AGENT_ARGS\`) passent d'abord par le filtre du mode large (\`--yolo\`,
\`--allow-all-tools\`… retirés ; refusés sous politique). Mergerie ajoute ensuite :

| Saveur | Arguments | Mode | Note au journal |
|---|---|---|---|
${ligne('Lecture (review, exploration, question) — CLI avec `--deny-tool`', complet, 'review')}
${ligne('Écriture (session de codage, correction) — CLI avec `--deny-tool`', complet, 'code')}
${ligne('Lecture — CLI sans `--deny-tool` (hors politique seulement ; refusé sous politique)', ancien, 'review')}
${ligne('Écriture — CLI sans `--deny-tool` (hors politique seulement ; refusé sous politique)', ancien, 'code')}

Le prompt est passé par \`-p <prompt>\`.

## Les sessions

Une session de codage a son propre \`COPILOT_HOME\` (un dossier par session sous les données de Mergerie) et se
reprend par \`--continue\`. Commande de reprise affichée : \`COPILOT_HOME=<dossier> copilot --continue\`. Si la
connexion du CLI n'y est pas visible, l'écran indique de lancer une fois \`COPILOT_HOME=<dossier> copilot\` puis
\`/login\`.
`;
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* jetable */ }
  return texte;
}

const texte = generer();
if (process.argv.includes('--check')) {
  const actuel = fs.existsSync(CIBLE) ? fs.readFileSync(CIBLE, 'utf8') : '';
  if (actuel !== texte) {
    console.error('❌ docs/admin/COPILOT.md ne correspond plus au code : node scripts/doc-copilot.js');
    process.exit(1);
  }
  console.log('docs/admin/COPILOT.md : à jour');
} else {
  fs.writeFileSync(CIBLE, texte, 'utf8');
  console.log(`écrit : ${path.relative(RACINE, CIBLE)}`);
}
