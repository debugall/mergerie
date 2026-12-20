'use strict';
// @ts-check
/* LE GARDE GIT (`git-garde.js`) DANS L'ENVIRONNEMENT D'UN COPILOT ADMINISTRÉ : un dossier `bin/` en tête du PATH, qui
   ne contient qu'un `git` — le garde —, le vrai git trouvé dans le PATH d'origine, un dossier de crochets vide, et le
   journal des appels. Hors politique, `garder` n'est jamais appelé : l'environnement reste celui d'avant. */
const fs = require('node:fs');
const path = require('node:path');
const { DATA_DIR } = require('../core/paths');

const BASE = path.join(DATA_DIR, 'agent-garde');
const BIN = path.join(BASE, 'bin');
const SANS_HOOKS = path.join(BASE, 'sans-hooks');
const JOURNAL = path.join(BASE, 'git.jsonl');
const GARDE = path.join(__dirname, 'git-garde.js');
/* LA CONFIGURATION GLOBALE DU GIT DE COPILOT (revue RSSI du 20 déc. 2026, P0.1) : celle de l'utilisateur
   (`~/.gitconfig`, ses `include`) et celle du système ne sont JAMAIS lues par le vrai git — `GIT_CONFIG_NOSYSTEM`,
   `GIT_CONFIG_GLOBAL` pointé ici. On n'y recopie que l'identité et quelques réglages de texte, aucune commande : un
   `.gitattributes` qui nomme un filtre ou un pilote de diff ne trouve donc plus de définition nulle part. */
const CONFIG = path.join(BASE, 'gitconfig');
const RECOPIES = /^(user\.(name|email)|core\.(autocrlf|eol|safecrlf|ignorecase|precomposeunicode|quotepath)|init\.defaultbranch|safe\.directory|commit\.gpgsign|tag\.gpgsign)$/i;
const { createHash } = require('node:crypto');
/* L'empreinte du garde au chargement du serveur : un garde modifié pendant que Mergerie tourne n'est plus lancé. */
const empreinteFichier = (f) => { try { return createHash('sha256').update(fs.readFileSync(f)).digest('hex'); } catch { return null; } };
const EMPREINTE_GARDE = empreinteFichier(GARDE);

/** Le vrai `git` du PATH, le dossier du garde exclu. */
function gitReel(chemin) {
  const noms = process.platform === 'win32' ? ['git.exe', 'git.cmd', 'git.bat'] : ['git'];
  for (const d of String(chemin || '').split(path.delimiter).filter(Boolean)) {
    if (path.resolve(d) === BIN) continue;
    for (const n of noms) {
      const p = path.join(d, n);
      try { fs.accessSync(p, fs.constants.X_OK); if (fs.statSync(p).isFile()) return p; } catch { /* suivant */ }
    }
  }
  return null;
}

/** La configuration globale maîtrisée : l'identité (et quelques réglages inertes) de l'utilisateur, rien d'autre. */
function configMaitrisee(reel) {
  const { spawnSync } = require('node:child_process');
  let lignes = [];
  if (reel) {
    const r = spawnSync(reel, ['config', '--global', '--list', '-z'], { encoding: 'utf8', timeout: 5000, env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } });
    lignes = String(r.stdout || '').split('\0').filter(Boolean).map((l) => [l.split('\n')[0], l.split('\n').slice(1).join('\n')])
      .filter(([k, v]) => RECOPIES.test(k) && !/[\n\r]/.test(v));
  }
  // Une signature de commit lancerait `gpg.program` : non recopiée, coupée (limite dite dans POLITIQUE.md).
  lignes = lignes.filter(([k]) => !/gpgsign$/i.test(k)).concat([['commit.gpgsign', 'false'], ['tag.gpgsign', 'false']]);
  const echapper = (v) => `"${String(v).replace(/(["\\])/g, '\\$1')}"`;
  const parSection = new Map();
  for (const [k, v] of lignes) {
    const i = k.indexOf('.');
    const s = k.slice(0, i).toLowerCase();
    if (!parSection.has(s)) parSection.set(s, []);
    parSection.get(s).push(`\t${k.slice(i + 1)} = ${echapper(v)}`);
  }
  return [...parSection].map(([s, l]) => `[${s}]\n${l.join('\n')}`).join('\n') + '\n';
}

/** Le garde est-il celui que le serveur a chargé ? Sinon (modifié pendant la session), on ne le lance pas. */
function exigerGardeIntact() {
  const maintenant = empreinteFichier(GARDE);
  if (!EMPREINTE_GARDE || maintenant !== EMPREINTE_GARDE) {
    const politique = require('../core/politique');
    politique.signalerRefus('agent', { motif: 'garde-git-modifie' });
    throw Object.assign(new Error(require('../core/i18n').t('err.politique.garde-modifie')), { code: 'POLITIQUE', status: 403, motif: 'garde-git-modifie' });
  }
}

function installer(reel) {
  fs.mkdirSync(BASE, { recursive: true, mode: 0o700 });
  fs.mkdirSync(BIN, { recursive: true });
  fs.mkdirSync(SANS_HOOKS, { recursive: true });
  /* Réécrite à chaque lancement : modifiée entre deux sessions, elle redevient celle-ci. Le dossier des crochets est
     vidé de même, et rendu non inscriptible. */
  ecrireSiChange(CONFIG, configMaitrisee(reel), 0o400);
  // Vide, il reste supprimable (« Oublier ce poste », un dossier de données effacé) malgré son mode.
  try { fs.chmodSync(SANS_HOOKS, 0o700); } catch { /* best-effort */ }
  for (const f of fs.readdirSync(SANS_HOOKS)) { try { fs.rmSync(path.join(SANS_HOOKS, f), { recursive: true, force: true }); } catch { /* best-effort */ } }
  fs.chmodSync(SANS_HOOKS, 0o555);
  const q = (s) => `"${String(s).replace(/(["\\$`])/g, '\\$1')}"`;
  ecrireSiChange(path.join(BIN, 'git'), `#!/bin/sh\nexec ${q(process.execPath)} ${q(GARDE)} "$@"\n`, 0o555);
}
/* Écrit `contenu` si le fichier diffère (ou a été remplacé par un lien), puis pose `mode` : lecture seule, même pour
   son propriétaire — une modification exige d'abord un `chmod`, que la liste d'outils de Copilot ne permet pas. */
function ecrireSiChange(f, contenu, mode) {
  let avant = null;
  try { if (!fs.lstatSync(f).isSymbolicLink()) avant = fs.readFileSync(f, 'utf8'); } catch { /* absent */ }
  if (avant !== contenu) {
    fs.rmSync(f, { force: true });
    fs.writeFileSync(f, contenu, { mode });
  }
  fs.chmodSync(f, mode);
}

/**
 * L'environnement d'un Copilot administré, garde compris. `journal` : un autre journal (la batterie de preuve).
 * @param {Record<string, string|undefined>} env @param {{ journal?: string }} [o]
 */
function garder(env, { journal = JOURNAL } = {}) {
  /* Sous Windows, le garde ne serait qu'un `git.cmd` : `cmd.exe` réinterprète les arguments (`%…%`, `&`, `^`) AVANT
     que le garde ne les lise — rien de sûr à y construire. Fermé plutôt qu'à moitié gardé (revue RSSI, P0.1). */
  if (process.platform === 'win32') {
    require('../core/politique').signalerRefus('agent', { motif: 'garde-git-windows' });
    throw Object.assign(new Error(require('../core/i18n').t('err.politique.garde-windows')), { code: 'POLITIQUE', status: 403, motif: 'garde-git-windows' });
  }
  exigerGardeIntact();
  const cle0 = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  const reel0 = gitReel(env[cle0] || process.env.PATH);
  installer(reel0);
  const out = { ...env };
  /* Aucune variable git héritée : GIT_DIR, GIT_SSH_COMMAND, GIT_EXTERNAL_DIFF, GIT_CONFIG_* rendraient au garde ce
     qu'il retire. */
  for (const k of Object.keys(out)) if (/^GIT_/i.test(k)) delete out[k];
  const cle = Object.keys(out).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  const reel = gitReel(out[cle] || process.env.PATH);
  out[cle] = [BIN, ...String(out[cle] || '').split(path.delimiter).filter((d) => d && path.resolve(d) !== BIN)].join(path.delimiter);
  out.MERGERIE_GIT_REEL = reel || '';
  out.MERGERIE_GIT_SANS_HOOKS = SANS_HOOKS;
  out.MERGERIE_GIT_JOURNAL = journal;
  out.MERGERIE_GIT_CONFIG = CONFIG;
  return out;
}

module.exports = { garder, gitReel, configMaitrisee, exigerGardeIntact, BIN, JOURNAL, SANS_HOOKS, CONFIG, GARDE };
