'use strict';
/* CE QUI EST COMMUN AUX CAS DE TOUTES LES ÉVALUATIONS : un dossier par cas, un nom en minuscules, une description d'une
 * phrase, des arbres non vides, et aucun fichier de configuration d'agent dedans (la garde le refuserait : sa règle,
 * `data/configagent.estSensible`, est passée une fois le serveur démarré, jamais recopiée). */
const fs = require('node:fs');
const path = require('node:path');

/** Les fichiers d'un arbre, chemins relatifs, triés. */
function fichiers(dir) {
  const out = [];
  const marcher = (d, rel) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) marcher(path.join(d, e.name), r);
      else if (e.isFile()) out.push(r);
    }
  };
  if (fs.existsSync(dir)) marcher(dir, '');
  return out;
}

/** Les noms des cas d'un dossier `cas/`, triés. */
const nomsDans = (dossier) => (fs.existsSync(dossier) ? fs.readdirSync(dossier, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort() : []);

/** Les erreurs communes d'un cas : nom, description, arbres (`{ libellé: dossier }`), fichiers de configuration d'agent. */
function erreursCommunes({ nom, description, arbres, estSensible = null }) {
  const e = [];
  if (!/^[a-z0-9][a-z0-9-]*$/.test(nom)) e.push('nom de dossier : minuscules, chiffres et tirets');
  const phrase = String(description || '').trim();
  if (!phrase) e.push('description absente');
  else if (!/[.!?]$/.test(phrase) || /[.!?]\s+\S/.test(phrase.slice(0, -1).replace(/\.\.\./g, '…'))) e.push('description : une seule phrase');
  for (const [libelle, dir] of Object.entries(arbres)) {
    const f = fichiers(dir);
    if (!f.length) e.push(`arbre ${libelle} vide`);
    if (estSensible) for (const x of f) if (estSensible(x)) e.push(`fichier de configuration d’agent dans un arbre : ${x}`);
  }
  return e;
}

/* LE BAC À SABLE DES TESTS ÉCRITS PAR L'AGENT (une évaluation les joue sur le poste) : le modèle de permissions de Node
   borne lectures et écritures au dossier jetable `d` et refuse tout sous-processus — d'où des tests joués dans le même
   processus (`--experimental-test-isolation=none`) ; un HOME jetable, rien de l'environnement du poste. Le réseau
   n'est pas coupé : Node ne sait pas le faire. */
const bacASable = (d) => {
  const reel = fs.realpathSync(d);   // macOS : le dossier temporaire passe par un lien (/var → /private/var)
  return ['--permission', `--allow-fs-read=${reel}`, `--allow-fs-write=${reel}`, '--experimental-test-isolation=none'];
};
const envBac = (d) => ({ PATH: process.env.PATH, HOME: d });

module.exports = { fichiers, nomsDans, erreursCommunes, bacASable, envBac };
