#!/usr/bin/env node
'use strict';
/* LA MATRICE DE COMPATIBILITÉ DU CLI COPILOT (secu_action_plan.md, P2) — `docs/admin/COPILOT-COMPAT.md`.
 *
 *   node scripts/compat-copilot.js <binaire copilot> [--preuve ok|ko]
 *
 * Lance les sondes SANS coût sur une version du CLI — `--version`, les options lues dans `--help`, le niveau de
 * garantie et les arguments que Mergerie lui donnerait en lecture et en écriture — et inscrit (ou remplace) sa
 * ligne dans la matrice. Le résultat de la sonde payante (« Tester le sandbox », Réglages → Session IA, qui
 * vérifie qu'une écriture passe et qu'un `curl` est refusé) se reporte par `--preuve ok|ko`. Une base jetable :
 * rien de `src/` ne se charge sur la base du poste. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const RACINE = path.join(__dirname, '..');
const CIBLE = path.join(RACINE, 'docs', 'admin', 'COPILOT-COMPAT.md');
const ENTETE = `# Matrice de compatibilité du CLI Copilot

> Une ligne par version testée, écrite par \`node scripts/compat-copilot.js <binaire> [--preuve ok|ko]\`.
> « Preuve » : le résultat de « Tester le sandbox » sur cette version — sous politique, la batterie complète
> (outils : écriture hors du dossier, \`git push\`, commande cachée derrière une autorisée, sous-agent ; réseau :
> \`curl\`, \`wget\`, \`node\`, \`python3\`, \`nc\`, \`/dev/tcp\`, outil web), jugée sur les effets.
> Sous politique, \`agents.versions_min.copilot\` se choisit dans cette table : la plus ancienne version
> dont le niveau est \`declare\`, avec \`--allow-tool\`, et la preuve \`ok\`. Pas de liste fermée de versions
> (décision du 20 déc. 2026) : le code exige les OPTIONS, la table documente.

| Version | \`--deny-tool\` | \`--allow-tool\` | \`--allow-all-tools\` | Niveau | Lecture | Écriture | Preuve | Testée le |
|---|---|---|---|---|---|---|---|---|
`;

const bin = process.argv[2];
if (!bin || bin.startsWith('--')) { console.error('usage : node scripts/compat-copilot.js <binaire copilot> [--preuve ok|ko]'); process.exit(2); }
const k = process.argv.indexOf('--preuve');
const preuve = k > 0 ? String(process.argv[k + 1] || '') : '';
if (preuve && !['ok', 'ko'].includes(preuve)) { console.error('--preuve : ok ou ko'); process.exit(2); }

process.env.MERGERIE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'compat-copilot-'));
delete process.env.MERGERIE_POLICY_FILE;
const sortie = String(spawnSync(bin, ['--version'], { encoding: 'utf8', timeout: 20000 }).stdout || '');
const version = (sortie.match(/(\d+(?:\.\d+)+)/) || [])[1];
if (!/github copilot/i.test(sortie) || !version) { console.error(`❌ ${bin} ne se déclare pas GitHub Copilot CLI : « ${sortie.trim()} »`); process.exit(1); }

const policy = require('../src/agent/policy');
const cap = policy.capacites(bin);
const niveau = require('../src/agent/backends').niveau('copilot', cap, {});
const lecture = policy.argvCopilot({ extra: [], kind: 'review', bin });
const ecriture = policy.argvCopilot({ extra: [], kind: 'code', bin });
const oui = (b) => (b ? 'oui' : 'non');
const resume = (p) => (p.args.length ? `${p.args.filter((a) => a.startsWith('--')).length} règle(s)` : `aucune (${p.note || p.mode})`);
const ligne = `| ${version} | ${oui(cap.denyTool)} | ${oui(cap.allowTool)} | ${oui(cap.allowAllTools)} | ${niveau} | ${resume(lecture)} | ${resume(ecriture)} | ${preuve || '—'} | ${new Date().toISOString().slice(0, 10)} |`;

const actuel = fs.existsSync(CIBLE) ? fs.readFileSync(CIBLE, 'utf8') : ENTETE;
const lignes = actuel.split('\n').filter((l) => !l.startsWith(`| ${version} |`));
const fin = lignes.lastIndexOf('') === lignes.length - 1 ? lignes.length - 1 : lignes.length;
lignes.splice(fin, 0, ligne);
fs.writeFileSync(CIBLE, lignes.join('\n'), 'utf8');
try { fs.rmSync(process.env.MERGERIE_DATA_DIR, { recursive: true, force: true }); } catch { /* jetable */ }
console.log(ligne);
