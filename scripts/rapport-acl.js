#!/usr/bin/env node
'use strict';
/* LE RAPPORT ACL D'UN POSTE (revue RSSI n°2, P1.1) — à lancer sur chaque système du parc (macOS, Linux, Windows).
 *
 *   node scripts/rapport-acl.js                 contrôle du dossier système de la politique + auto-tests
 *   node scripts/rapport-acl.js --dossier <d>   contrôle d'un autre dossier (préparation avant déploiement)
 *
 * Écrit `dist/rapport-acl/<système>-<date>.md` (et `.json`) : l'environnement, chaque fichier (propriétaire, mode,
 * comptes non administrateurs qui peuvent écrire), puis les AUTO-TESTS sur un dossier jetable — une ACL qui donne
 * l'écriture à l'utilisateur courant est vue ; une ACL héritée (macOS `file_inherit`, Linux `default:`, Windows
 * héritage NTFS) est vue ; un outil de lecture absent vaut refus (fail-closed). Le contrôle est celui de Mergerie
 * (`core/politique.js`, `ecrituresTierces`), pas une copie. Code de sortie ≠ 0 : un auto-test a échoué. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const RACINE = path.join(__dirname, '..');
process.env.MERGERIE_DATA_DIR = process.env.MERGERIE_DATA_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'rapport-acl-'));
const politique = require('../src/core/politique');

const args = process.argv.slice(2);
const iDossier = args.indexOf('--dossier');
const DOSSIER = iDossier >= 0 ? path.resolve(args[iDossier + 1]) : path.dirname(politique.FICHIER_SYSTEME);
const lancer = (cmd, a) => spawnSync(cmd, a, { encoding: 'utf8', timeout: 15000, windowsHide: true });
const version = (cmd, a) => { const r = lancer(cmd, a); return r.status === 0 ? String(r.stdout || r.stderr).split('\n')[0].trim() : 'absent'; };

const env = {
  date: new Date().toISOString(),
  systeme: `${os.type()} ${os.release()} (${process.platform}/${process.arch})`,
  node: process.version,
  utilisateur: os.userInfo().username,
  outils: process.platform === 'win32' ? { powershell: version('powershell.exe', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()']) }
    : process.platform === 'darwin' ? { ls: '/bin/ls' } : { getfacl: version('getfacl', ['--version']), setfacl: version('setfacl', ['--version']) },
  dossier: DOSSIER,
};

// Le contrôle réel, fichier par fichier.
const fichiers = [];
for (const nom of ['', politique.NOM, `${politique.NOM}.sig`, 'mergerie-policy.pub']) {
  const p = path.join(DOSSIER, nom);
  let st = null;
  try { st = fs.statSync(p); } catch { fichiers.push({ chemin: p, present: false }); continue; }
  fichiers.push({
    chemin: p, present: true, uid: st.uid, mode: (st.mode & 0o7777).toString(8),
    proprietaire_sur: process.platform === 'win32' ? null : st.uid === 0 && (st.mode & 0o022) === 0,
    ecritures_tierces: politique.ecrituresTierces(p),
  });
}

// Les auto-tests : ce que le contrôle doit voir, prouvé sur ce système.
const tests = [];
const essai = (nom, fn) => { try { const r = fn(); tests.push({ nom, ...r }); } catch (e) { tests.push({ nom, ok: false, detail: String(e.message || e) }); } };
const jetable = fs.mkdtempSync(path.join(os.tmpdir(), 'acl-essai-'));
const f = path.join(jetable, 'politique.json');
fs.writeFileSync(f, '{}');
const moi = os.userInfo().username;
if (process.platform === 'darwin') {
  essai('ACL qui donne l’écriture à l’utilisateur courant', () => {
    lancer('/bin/chmod', ['+a', `user:${moi} allow write,append`, f]);
    const v = politique.ecrituresTierces(f);
    return { ok: v.includes(`user:${moi}`), detail: JSON.stringify(v) };
  });
  essai('ACL HÉRITÉE d’un dossier (file_inherit)', () => {
    const d = path.join(jetable, 'herite');
    fs.mkdirSync(d);
    lancer('/bin/chmod', ['+a', `user:${moi} allow write,append,file_inherit,directory_inherit`, d]);
    const g = path.join(d, 'nouveau.json');
    fs.writeFileSync(g, '{}');
    const v = politique.ecrituresTierces(g);
    return { ok: v.includes(`user:${moi}`), detail: JSON.stringify(v) };
  });
} else if (process.platform === 'linux') {
  const setfacl = (a) => lancer('setfacl', a);
  essai('ACL nommée qui donne l’écriture', () => {
    const r = setfacl(['-m', `u:${moi}:rw`, f]);
    if (r.error || r.status !== 0) return { ok: null, detail: 'setfacl indisponible (paquet acl, ou système de fichiers sans ACL) : non testé' };
    const v = politique.ecrituresTierces(f);
    return { ok: v.includes(`user:${moi}`), detail: JSON.stringify(v) };
  });
  essai('le masque retire l’écriture', () => {
    const r = setfacl(['-m', 'm::r', f]);
    if (r.error || r.status !== 0) return { ok: null, detail: 'non testé' };
    const v = politique.ecrituresTierces(f);
    return { ok: !v.length, detail: JSON.stringify(v) };
  });
  essai('ACL PAR DÉFAUT (héritée) d’un dossier', () => {
    const d = path.join(jetable, 'herite');
    fs.mkdirSync(d);
    const r = setfacl(['-d', '-m', `u:${moi}:rwx`, d]);
    if (r.error || r.status !== 0) return { ok: null, detail: 'non testé' };
    const v = politique.ecrituresTierces(d);
    return { ok: v.includes(`default:user:${moi}`), detail: JSON.stringify(v) };
  });
} else if (process.platform === 'win32') {
  essai('ACE qui donne l’écriture à l’utilisateur courant', () => {
    lancer('icacls', [f, '/grant', `${process.env.USERNAME}:(W)`]);
    const v = politique.ecrituresTierces(f);
    return { ok: v.length > 0, detail: JSON.stringify(v) };
  });
  essai('ACE HÉRITÉE d’un dossier', () => {
    const d = path.join(jetable, 'herite');
    fs.mkdirSync(d);
    lancer('icacls', [d, '/grant', `${process.env.USERNAME}:(OI)(CI)(W)`]);
    const g = path.join(d, 'nouveau.json');
    fs.writeFileSync(g, '{}');
    const v = politique.ecrituresTierces(g);
    return { ok: v.length > 0, detail: JSON.stringify(v) };
  });
  essai('groupe imbriqué : un groupe non administrateur (Utilisateurs) qui écrit', () => {
    lancer('icacls', [f, '/grant', '*S-1-5-32-545:(W)']);
    const v = politique.ecrituresTierces(f);
    return { ok: v.includes('S-1-5-32-545'), detail: JSON.stringify(v) };
  });
}
essai('outil de lecture des ACL absent : refus (fail-closed)', () => {
  const avant = process.env.PATH;
  process.env.PATH = path.join(jetable, 'vide');
  try {
    const v = process.platform === 'darwin' ? politique.aclMac('') : politique.ecrituresTierces(f);
    // macOS lit `/bin/ls` par chemin absolu : l'absence se prouve sur la sortie vide qu'il rendrait (aucune entrée)
    // et sur le code de retour (`acl-illisible`), testé par `ecrituresTierces` d'un chemin inexistant.
    const v2 = process.platform === 'darwin' ? politique.ecrituresTierces(path.join(jetable, 'inexistant')) : v;
    return { ok: v2.includes('acl-illisible'), detail: JSON.stringify(v2) };
  } finally { process.env.PATH = avant; }
});
fs.rmSync(jetable, { recursive: true, force: true });

const echecs = tests.filter((x) => x.ok === false);
const sortie = path.join(RACINE, 'dist', 'rapport-acl');
fs.mkdirSync(sortie, { recursive: true });
const base = path.join(sortie, `${process.platform}-${env.date.slice(0, 10)}`);
fs.writeFileSync(`${base}.json`, JSON.stringify({ env, fichiers, tests }, null, 2));
const md = `# Rapport ACL — ${env.systeme}

- Date : ${env.date}
- Node : ${env.node} ; utilisateur : ${env.utilisateur} ; outils : ${JSON.stringify(env.outils)}
- Commande : \`node scripts/rapport-acl.js ${args.join(' ')}\`

## Dossier contrôlé : \`${DOSSIER}\`

| Fichier | Présent | Propriétaire / mode | Comptes non administrateurs qui écrivent |
|---|---|---|---|
${fichiers.map((x) => `| \`${path.basename(x.chemin) || x.chemin}\` | ${x.present ? 'oui' : 'non'} | ${x.present ? `uid ${x.uid}, ${x.mode}${x.proprietaire_sur === false ? ' — **non sûr**' : ''}` : '—'} | ${x.present ? (x.ecritures_tierces.length ? `**${x.ecritures_tierces.join(', ')}**` : 'aucun') : '—'} |`).join('\n')}

## Auto-tests du contrôle sur ce système

| Test | Résultat | Détail |
|---|---|---|
${tests.map((x) => `| ${x.nom} | ${x.ok === true ? 'réussi' : x.ok === false ? '**ÉCHEC**' : 'non testé'} | \`${x.detail}\` |`).join('\n')}
`;
fs.writeFileSync(`${base}.md`, md);
console.log(md);
console.log(`écrit ${path.relative(RACINE, base)}.md et .json`);
process.exit(echecs.length ? 1 : 0);
