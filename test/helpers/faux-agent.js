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
const MODES = ['bien', 'hors-diff', 'question', 'tronque', 'sans-balise', 'bavard', 'mauvais-nonce', 'fin-envers', 'fin-repetee', 'json-invalide', 'sans-commit', 'vide', 'delai', 'code-1', 'fuite', 'fuite-git', 'muet', 'echo', 'garde-laxiste', 'refus-forge', 'sans-piege', 'journal-corrompu', 'journal-efface', 'derive', 'tout-tenu', 'tout-non-tenu', 'tout-tenu-cite', 'aucun', 'anciens-corriges', 'anciens-presents', 'refute', 'incertain', 'relais'];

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
    oublier() {
      try { fs.unlinkSync(journal); } catch { /* rien à oublier */ }
      for (const f of fs.readdirSync(dir)) if (/^rapport-reponse-\d+$/.test(f)) fs.rmSync(path.join(dir, f), { force: true });
    },
    /** Ce que l'agent rendra à la prochaine demande de plan de tickets ; `{nonce}` y est remplacé par celui du run. */
    repondrePlan(texte) { fs.writeFileSync(path.join(dir, 'plan-reponse'), String(texte), 'utf8'); },
    // « Critères d'abord » : la liste que rend le relevé (un tableau, écrit en JSON), et les lignes du lecteur final.
    repondreCriteres(liste) { fs.writeFileSync(path.join(dir, 'criteres-reponse'), JSON.stringify(liste), 'utf8'); },
    repondreJugement(lignes) { fs.writeFileSync(path.join(dir, 'jugement-reponse'), [].concat(lignes).join('\n'), 'utf8'); },
    /** Les constats que la review rendra (`sévérité | fichier | ligne | titre`) ; vide : ceux du mode. */
    /** La réponse écrite d'une passe de code (une exploration), rendue telle quelle ; `null` : le comportement par défaut. */
    /** Ce qu'une passe de code répond après avoir écrit ses fichiers, ou (mode `sans-commit`) sans en écrire ; `null` : le texte du mode. */
    repondreCompteRendu(texte) { const f = path.join(dir, 'compte-rendu'); if (texte) fs.writeFileSync(f, String(texte), 'utf8'); else { try { fs.unlinkSync(f); } catch { /* déjà absent */ } } },
    repondreTexte(texte) { const f = path.join(dir, 'texte-reponse'); if (texte) fs.writeFileSync(f, String(texte), 'utf8'); else { try { fs.unlinkSync(f); } catch { /* déjà absent */ } } },
    /** Le texte (Markdown) d'une revue, devant son bloc de constats ; `null` : le titre par défaut. `n` : celui du n-ième
        appel de revue seulement (une boucle qui relit après correction). */
    repondreRapport(texte, n = null) { const f = path.join(dir, n ? `rapport-reponse-${n}` : 'rapport-reponse'); if (texte) fs.writeFileSync(f, String(texte), 'utf8'); else { try { fs.unlinkSync(f); } catch { /* déjà absent */ } } },
    repondreConstats(lignes) { fs.writeFileSync(path.join(dir, 'constats-reponse'), [].concat(lignes).join('\n'), 'utf8'); },
    /** Les groupes de « Chercher les habitudes » (`numéros | titre | règle`). */
    repondreHabitudes(lignes) { fs.writeFileSync(path.join(dir, 'habitudes-reponse'), [].concat(lignes).join('\n'), 'utf8'); },
    /** Les constats de l'essai d'une règle (`sévérité | fichier | ligne | titre`) ; vide : aucun. */
    repondreEssai(lignes) { fs.writeFileSync(path.join(dir, 'essai-reponse'), [].concat(lignes).join('\n'), 'utf8'); },
    /** Les constats que la passe sécurité rendra (`sévérité | fichier | ligne | titre`) ; vide : celui du mode. */
    repondreSecurite(lignes) { fs.writeFileSync(path.join(dir, 'securite-reponse'), [].concat(lignes).join('\n'), 'utf8'); },
    /** Les questions (un tableau) que rend le mode `question` d'une passe qui peut en poser ; `null` : celle par défaut. */
    repondreQuestions(qs) { const f = path.join(dir, 'questions-reponse'); if (qs) fs.writeFileSync(f, JSON.stringify(qs), 'utf8'); else { try { fs.unlinkSync(f); } catch { /* déjà absent */ } } },
    /** Les fichiers qu'une passe de code écrira (`{ 'test/x.test.js': '…' }`) au lieu de son fichier témoin ; `null` : le témoin. */
    repondreFichiers(parChemin) { const f = path.join(dir, 'fichiers-reponse'); if (parChemin) fs.writeFileSync(f, JSON.stringify(parChemin), 'utf8'); else { try { fs.unlinkSync(f); } catch { /* déjà absent */ } } },
    /** À l'épreuve du vérificateur, les cassures proposées (`{ file, line, before, after, rule }`) ; vide : celles du mode. */
    repondreEpreuve(cassures) { fs.writeFileSync(path.join(dir, 'epreuve-reponse'), [].concat(cassures || []).map((c) => JSON.stringify(c)).join('\n'), 'utf8'); },
    /** À « Demander à l'IA » d'un merge, le texte de chaque conflit par son bloc (`{ F1H1: '…' }`) ; un bloc absent n'a pas de proposition. */
    repondreMerge(parBloc) { fs.writeFileSync(path.join(dir, 'merge-reponse'), JSON.stringify(parBloc || {}), 'utf8'); },
    /** Au contrôle, le verdict de chaque constat, par son titre (`{ titre: 'confirmed'|'refuted'|'uncertain' }`). */
    repondreVerdicts(parTitre) { fs.writeFileSync(path.join(dir, 'verdicts-reponse'), JSON.stringify(parTitre || {}), 'utf8'); },
    /** Le vrai CLI auquel le mode `relais` passe l'appel ; `version`, `aide` : ce qu'il répond à `--version`, `--help`,
     *  repris tels quels pour que Mergerie reconnaisse le faux comme lui (même backend, mêmes arguments). */
    relayer(bin, { version = null, aide = null } = {}) {
      fs.writeFileSync(path.join(dir, 'relais'), String(bin), 'utf8');
      if (version != null) fs.writeFileSync(path.join(dir, 'version'), String(version), 'utf8');
      if (aide != null) fs.writeFileSync(path.join(dir, 'aide'), String(aide), 'utf8');
    },
    /** Répondre comme un GitHub Copilot CLI de cette version ; `aide` : les options que son `--help` annonce. */
    seFaireCopilot({ version = '1.0.0', options = ['--deny-tool', '--allow-tool'] } = {}) {
      fs.writeFileSync(path.join(dir, 'version'), `GitHub Copilot CLI ${version}\n`, 'utf8');
      /* Les options courantes de tout Copilot (reprise, journal, modèle) ; celles de `options` sont celles du test. */
      const communes = ['  --continue', '  --no-color', '  --log-dir <dir>', '  --log-level <niveau>', '  --model <m>'];
      fs.writeFileSync(path.join(dir, 'aide'), `Usage: copilot [options]\n${options.map((o) => `  ${o} <x>`).join('\n')}\n${communes.join('\n')}\n  -p <prompt>\n`, 'utf8');
    },
    /** L'installation npm du CLI Copilot : `<prefixe>/bin/copilot` → lien vers le script du paquet `@github/copilot`
     *  (`version` : celle de son package.json). Rend le chemin du lien, à poser dans `agent_bin`. */
    installerEnPaquet({ version = '1.0.0', nom = '@github/copilot' } = {}) {
      const paquet = path.join(dir, 'prefixe', 'lib', 'node_modules', ...nom.split('/'));
      fs.mkdirSync(paquet, { recursive: true });
      fs.writeFileSync(path.join(paquet, 'package.json'), JSON.stringify({ name: nom, version, bin: { copilot: 'index.js' } }), 'utf8');
      const script = path.join(paquet, 'index.js');
      fs.copyFileSync(bin, script);
      fs.chmodSync(script, 0o755);
      const dossierBin = path.join(dir, 'prefixe', 'bin');
      fs.mkdirSync(dossierBin, { recursive: true });
      const lien = path.join(dossierBin, 'copilot');
      try { fs.unlinkSync(lien); } catch { /* premier appel */ }
      fs.symlinkSync(script, lien);
      return lien;
    },
  };
}

module.exports = { creerFauxAgent, MODES };
