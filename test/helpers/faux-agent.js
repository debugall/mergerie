'use strict';
/* LE FAUX AGENT SCÉNARISÉ — l'agent qui se comporte mal, à la demande.
 *
 * Le dry-run des tests (`COPILOT_DRY_RUN=1`) répond toujours proprement, et par un raccourci : ni
 * processus, ni délai, ni code de sortie, ni analyse d'une sortie ratée. Ce faux binaire passe par le
 * vrai chemin et rejoue les écarts d'un vrai agent : bloc tronqué, oublié, au mauvais nonce, JSON cassé,
 * prose à n'en plus finir, rien de modifié, délai dépassé, code de sortie 1. Le programme et ses modes
 * sont décrits dans `faux-agent-bin.js`.
 *
 *   const faux = creerFauxAgent(dir);
 *   process.env.COPILOT_DRY_RUN = '0';                     // le serveur est en processus
 *   await app.api('PUT', '/api/config', { agent_bin: faux.bin });
 *   faux.jouer('review=tronque,*=bien');
 *   … faux.appels() …
 *
 * Son nom et son `--version` ne disent aucun CLI connu : backend `unknown`, lancé tel quel (`-p`). */
const fs = require('node:fs');
const path = require('node:path');

const PROGRAMME = path.join(__dirname, 'faux-agent-bin.js');
const MODES = ['bien', 'question', 'tronque', 'sans-balise', 'bavard', 'mauvais-nonce', 'json-invalide', 'sans-commit', 'vide', 'delai', 'code-1'];

function creerFauxAgent(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const bin = path.join(dir, 'faux-agent');
  fs.writeFileSync(bin, [
    `#!${process.execPath}`,
    `process.env.FAUX_AGENT_DIR = ${JSON.stringify(dir)};`,
    `require(${JSON.stringify(PROGRAMME)});`,
    '',
  ].join('\n'), 'utf8');
  fs.chmodSync(bin, 0o755);
  const journal = path.join(dir, 'appels.ndjson');
  return {
    bin,
    dir,
    jouer(scenario) {
      for (const m of String(scenario).split(',').flatMap((x) => x.split('=').pop().split('>')).map((x) => x.trim())) {
        if (!MODES.includes(m) && !/^[a-z_]+$/.test(m)) throw new Error(`faux agent : mode inconnu « ${m} »`);
      }
      fs.writeFileSync(path.join(dir, 'scenario'), String(scenario), 'utf8');
    },
    appels() {
      try { return fs.readFileSync(journal, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; }
    },
    oublier() { try { fs.unlinkSync(journal); } catch { /* rien à oublier */ } },
  };
}

module.exports = { creerFauxAgent, MODES };
