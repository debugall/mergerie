#!/usr/bin/env node
'use strict';
/* LA CHAÎNE D'APPROVISIONNEMENT D'UNE VERSION (retours RSSI, R10). Ce qu'une DSI demande avant de déployer :
 *   - la nomenclature (SBOM CycloneDX) des dépendances de PRODUCTION, celles qui partent chez l'utilisateur ;
 *   - leurs vulnérabilités connues (`npm audit`, base GitHub Advisory) — élevée ou critique : échec ;
 *   - les dépendances qui exécutent un script à l'installation (le moment où un paquet piégé agit) ;
 *   - l'archive publiée (`npm pack`) et son SHA-256, à comparer à celle du registre ;
 *   - le commit, l'étiquette et l'état de l'arbre dont elle sort.
 * Tout part dans `dist/chaine/<version>/` : `sbom.cdx.json`, `rapport.json`, `SHA256SUMS`.
 *
 *   node scripts/chaine-approvisionnement.js                 tout, échec sur une vulnérabilité élevée
 *   node scripts/chaine-approvisionnement.js --sans-reseau   sans `npm audit` (hors ligne) — dit dans le rapport
 *   node scripts/chaine-approvisionnement.js --sans-archive  sans `npm pack` (la CI, à chaque poussée)
 *   node scripts/chaine-approvisionnement.js --verifier-publie
 *       APRÈS la publication (revue n°2, P1.5) : l'intégrité que le registre npm annonce pour cette version doit être
 *       celle de l'archive analysée (`rapport.json`) — sinon ce qui est distribué n'est pas ce qui a été contrôlé.
 *
 * Appelé par `scripts/publish-npm.sh` avant toute publication, et par la CI. Ne charge rien de `src/`. */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const RACINE = path.join(__dirname, '..');
const pkg = require('../package.json');
const args = new Set(process.argv.slice(2));
const SORTIE = path.join(RACINE, 'dist', 'chaine', pkg.version);
fs.mkdirSync(SORTIE, { recursive: true });

const lancer = (cmd, a) => spawnSync(cmd, a, { cwd: RACINE, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, shell: process.platform === 'win32' });
const sha256 = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const echecs = [];

/* Revue n°2 (P1.5) : ce que le registre distribue EST l'archive analysée. Lit le rapport déjà écrit, ne refait rien. */
if (args.has('--verifier-publie')) {
  let rapport0 = null;
  try { rapport0 = JSON.parse(fs.readFileSync(path.join(SORTIE, 'rapport.json'), 'utf8')); } catch { /* absent */ }
  if (!rapport0 || !rapport0.archive) { console.error(`✗ aucun rapport d'archive pour ${pkg.version} : lancer d'abord ce script sans option`); process.exit(1); }
  const r = lancer('npm', ['view', `${pkg.name}@${pkg.version}`, 'dist.integrity', '--json']);
  const publie = r.status === 0 ? JSON.parse(r.stdout || 'null') : null;
  if (!publie) { console.error(`✗ ${pkg.name}@${pkg.version} introuvable sur le registre`); process.exit(1); }
  const ok = publie === rapport0.archive.integrite;
  fs.writeFileSync(path.join(SORTIE, 'publie.json'), `${JSON.stringify({ verifie_le: new Date().toISOString(), registre: publie, analyse: rapport0.archive.integrite, conforme: ok }, null, 2)}\n`);
  console.log(`${ok ? '✓' : '✗'} registre : ${publie}\n  analysé : ${rapport0.archive.integrite}`);
  process.exit(ok ? 0 : 1);
}

// 1. SBOM des dépendances de production, d'après le fichier de verrouillage (rien n'est installé ni exécuté).
const sbom = lancer('npm', ['sbom', '--sbom-format', 'cyclonedx', '--omit', 'dev', '--package-lock-only']);
if (sbom.status !== 0) echecs.push(`npm sbom : ${sbom.stderr.trim().split('\n').pop()}`);
else fs.writeFileSync(path.join(SORTIE, 'sbom.cdx.json'), sbom.stdout);
const composants = sbom.status === 0 ? (JSON.parse(sbom.stdout).components || []).length : null;

// 2. Vulnérabilités connues des dépendances de production.
let audit = { fait: false, raison: 'sans réseau (--sans-reseau)' };
if (!args.has('--sans-reseau')) {
  const r = lancer('npm', ['audit', '--omit=dev', '--json']);
  try {
    const a = JSON.parse(r.stdout);
    const vulns = Object.entries(a.vulnerabilities || {}).map(([nom, v]) => ({ nom, gravite: v.severity, directe: !!v.isDirect,
      correctif: v.fixAvailable === true ? 'disponible' : v.fixAvailable ? `${v.fixAvailable.name}@${v.fixAvailable.version}` : 'aucun',
      avis: (v.via || []).filter((x) => typeof x === 'object').map((x) => x.url) }));
    audit = { fait: true, totaux: (a.metadata && a.metadata.vulnerabilities) || {}, vulnerabilites: vulns };
    const graves = vulns.filter((v) => v.gravite === 'high' || v.gravite === 'critical');
    if (graves.length) echecs.push(`vulnérabilités élevées ou critiques : ${graves.map((v) => `${v.nom} (${v.gravite})`).join(', ')}`);
  } catch {
    audit = { fait: false, raison: `npm audit illisible : ${(r.stderr || '').trim().split('\n').pop()}` };
    echecs.push(audit.raison);
  }
}

// 3. Les dépendances de production qui exécutent un script à l'installation.
const verrou = require('../package-lock.json');
const scriptsInstallation = Object.entries(verrou.packages || {})
  .filter(([k, v]) => k && !v.dev && v.hasInstallScript)
  .map(([k, v]) => ({ paquet: k.replace(/^.*node_modules\//, ''), version: v.version, integrite: v.integrity || null }));

// 4. L'archive publiée et son empreinte.
let archive = null;
if (!args.has('--sans-archive')) {
  const r = lancer('npm', ['pack', '--json', '--pack-destination', SORTIE]);
  if (r.status !== 0) echecs.push(`npm pack : ${r.stderr.trim().split('\n').pop()}`);
  else {
    const p = JSON.parse(r.stdout)[0];
    const f = path.join(SORTIE, p.filename);
    archive = { fichier: p.filename, sha256: sha256(f), integrite: p.integrity, fichiers: p.entryCount, taille: p.size };
  }
}

// 5. D'où elle sort.
const git = (...a) => { const r = lancer('git', a); return r.status === 0 ? r.stdout.trim() : null; };
const origine = {
  commit: git('rev-parse', 'HEAD'),
  etiquette: git('describe', '--tags', '--exact-match'),
  arbre_propre: git('status', '--porcelain', '--untracked-files=no') === '',
};

const rapport = {
  paquet: pkg.name, version: pkg.version, genere_le: new Date().toISOString(), node: process.version,
  origine, sbom: composants == null ? null : { fichier: 'sbom.cdx.json', composants, sha256: sha256(path.join(SORTIE, 'sbom.cdx.json')) },
  audit, scripts_installation: scriptsInstallation, archive, echecs,
};
fs.writeFileSync(path.join(SORTIE, 'rapport.json'), `${JSON.stringify(rapport, null, 2)}\n`);
const sommes = fs.readdirSync(SORTIE).filter((f) => f !== 'SHA256SUMS').sort().map((f) => `${sha256(path.join(SORTIE, f))}  ${f}`);
fs.writeFileSync(path.join(SORTIE, 'SHA256SUMS'), `${sommes.join('\n')}\n`);

console.log(`chaîne d'approvisionnement de ${pkg.name} ${pkg.version} → ${path.relative(RACINE, SORTIE)}/`);
console.log(`  SBOM : ${composants == null ? '—' : `${composants} composants`}`);
console.log(`  audit : ${audit.fait ? `${audit.vulnerabilites.length} vulnérabilité(s)` : audit.raison}`);
console.log(`  scripts d'installation : ${scriptsInstallation.map((s) => s.paquet).join(', ') || 'aucun'}`);
if (archive) console.log(`  archive : ${archive.fichier}  sha256 ${archive.sha256}`);
console.log(`  commit : ${origine.commit}${origine.etiquette ? ` (${origine.etiquette})` : ''}${origine.arbre_propre ? '' : ' — arbre modifié'}`);
if (echecs.length) { console.error(`✗ ${echecs.join('\n✗ ')}`); process.exit(1); }
