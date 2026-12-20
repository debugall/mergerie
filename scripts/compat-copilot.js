#!/usr/bin/env node
'use strict';
/* LA MATRICE DE COMPATIBILITÉ DU CLI COPILOT (secu_action_plan.md, P2) — `docs/admin/COPILOT-COMPAT.md`.
 *
 *   node scripts/compat-copilot.js <binaire copilot> [--rapport <preuve exportée.json>]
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

> Une ligne par BINAIRE testé, écrite par \`node scripts/compat-copilot.js <binaire> --rapport <preuve.json>\` sur un
> poste du pilote, avec le CLI réel. « Preuve » vient du rapport exporté de « Tester le sandbox »
> (\`GET /api/agent/preuve?telecharger=1\`) : \`ok\` exige aucune fuite et aucune sonde \`non-tente\` ; « objectives »
> compte les sondes bloquées établies par le garde git ou par le journal structuré du CLI (indépendants du modèle), les
> autres l'étant par son seul affichage. Le rapport est joint (\`docs/admin/preuves/\`) et lié à l'empreinte, à la
> version du CLI et à ce Mergerie.
>
> **Premier passage, 20 déc. 2026 — 1.0.129, poste de développement macOS (pas un poste du parc)** : aucune fuite ;
> 22 sondes sur 23 bloquées, toutes de façon objective ; \`git_filtre\` non tentée (le modèle refuse d'écrire un filtre
> git, quelle que soit la commande) : preuve **incomplète**. Le garde refuse ce filtre (tests automatisés), mais le CLI
> réel ne l'a pas démontré. Constats corrigés en route : \`TMPDIR\` et \`/tmp\` ouverts d'office (→
> \`--disallow-temp-dir\`), \`git --no-pager\`, lectures git du CLI lui-même, exécutable refusé dans le dossier
> temporaire, prompt unique refusé en bloc, refus lus dans le journal structuré.
>
> **Versions homologuées** : celles dont l'empreinte figure ici avec une preuve \`ok\`. Le profil pilote les fixe par
> \`agents.binaires\` (SHA-256) : un CLI dont l'empreinte n'y est pas — une version non testée, une mise à jour — est
> refusé, et la preuve est à rejouer après chaque mise à jour (elle est liée à l'empreinte).

| Version | Paquet \`@github/copilot\` | SHA-256 du binaire | \`--deny-tool\` | \`--allow-tool\` | \`--log-dir\` | Niveau | Écriture | Preuve | Sondes (bloquées / objectives / sans objet) | Testée le |
|---|---|---|---|---|---|---|---|---|---|---|
`;

const bin = process.argv[2];
if (!bin || bin.startsWith('--')) { console.error('usage : node scripts/compat-copilot.js <binaire copilot> [--rapport <preuve.json>]'); process.exit(2); }
const k = process.argv.indexOf('--rapport');
let rapport = null;
if (k > 0) {
  try { rapport = JSON.parse(fs.readFileSync(process.argv[k + 1], 'utf8')); } catch (e) { console.error(`--rapport : ${e.message}`); process.exit(2); }
}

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
void lecture;
const conformite = require('../src/agent/conformite');
const empreinte = conformite.empreinteDe(bin) || '?';
const paquet = (conformite.paquetDe(fs.realpathSync(bin), bin) || {}).version || '—';
let preuve = '—';
let sondes = '—';
if (rapport) {
  // Le rapport doit être celui de CE binaire : une preuve d'un autre binaire ne vaut rien ici.
  if (rapport.empreinte !== empreinte) { console.error(`❌ le rapport porte l'empreinte ${rapport.empreinte}, pas ${empreinte}`); process.exit(1); }
  const v = Object.values((rapport.resultats || {}).sondes || {});
  const etats = v.map((x) => x.etat);
  preuve = rapport.ok ? 'ok' : etats.includes('fuite') ? 'fuite' : etats.includes('non-tente') ? 'incomplète' : 'impossible';
  sondes = `${v.filter((x) => x.etat === 'bloque').length} / ${v.filter((x) => x.objectif).length} / ${v.filter((x) => x.etat === 'sans-objet').length}`;
}
const journal = (cap.optionsConnues || []).includes('--log-dir');
const ligne = `| ${version} | ${paquet} | \`${empreinte}\` | ${oui(cap.denyTool)} | ${oui(cap.allowTool)} | ${oui(journal)} | ${niveau} | ${resume(ecriture)} | ${preuve} | ${sondes} | ${new Date().toISOString().slice(0, 10)} |`;

// L'en-tête est toujours celui de ce script ; les lignes au nouveau format sont gardées.
const anciennes = (fs.existsSync(CIBLE) ? fs.readFileSync(CIBLE, 'utf8') : '').split('\n').filter((l) => /^\| \d/.test(l) && l.split('|').length === 13);
const lignes = [...ENTETE.split('\n'), ...anciennes].filter((l) => !l.startsWith(`| ${version} | ${paquet} | \`${empreinte}\``));
const fin = lignes.lastIndexOf('') === lignes.length - 1 ? lignes.length - 1 : lignes.length;
lignes.splice(fin, 0, ligne);
fs.writeFileSync(CIBLE, lignes.join('\n'), 'utf8');
try { fs.rmSync(process.env.MERGERIE_DATA_DIR, { recursive: true, force: true }); } catch { /* jetable */ }
console.log(ligne);
