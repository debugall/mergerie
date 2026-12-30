'use strict';
/* L'ENVIRONNEMENT D'UN RUN DE VÉRIFICATEUR : le HOME jetable, le proxy sortant à jeton, le dossier temporaire
   macOS, le relais réseau Linux et la sandbox de chaque commande. Sorti de `executerVerification` pour servir
   tel quel à tout ce qui joue les commandes d'un vérificateur : les protections sont les mêmes partout, une seule
   écriture. Les refus AVANT le run (politique à jour, remontée, approbation, isolation disponible, commandes et
   variables permises) restent chez l'appelant : leurs messages et le statut qu'ils posent lui sont propres. */
const fs = require('fs');
const path = require('path');
const { DATA_DIR, ensureDir } = require('../core/paths');
const { t } = require('../core/i18n');
const politiqueVerif = require('./politique-verif');
const isolation = require('./isolation');
const politique = require('../core/politique');

/**
 * @param {{ verifier: any, cfg: any, projets: string[], homeJetable: boolean, automatique: boolean,
 *           noter: (l: string) => void, messageHome: string }} o
 *   `messageHome` : la ligne de journal qui dit quel HOME sert (jetable, et pourquoi, ou le vrai).
 * @returns {Promise<{ home: string|null, bac: ((repos: any) => any)|null, envSup: object|null, fermer: () => Promise<void> }>}
 */
async function preparerEnvironnement({ verifier, cfg, projets, homeJetable, automatique, noter, messageHome }) {
  let home = null;    // HOME jetable, effacé par `fermer`
  let proxy = null;   // proxy sortant à jeton d'un run isolé (P4)
  let reseau = null;  // Linux : relais de la boucle locale vers la sandbox (P4)
  let ferme = false;
  const fermer = async () => {
    if (ferme) return;
    ferme = true;
    if (home) { try { fs.rmSync(home, { recursive: true, force: true }); } catch { /* best-effort */ } }
    if (proxy) { try { await proxy.fermer(); } catch { /* best-effort */ } }
    if (reseau) { try { await reseau.fermer(); } catch { /* best-effort */ } }
  };
  try {
    if (homeJetable) {
      home = fs.mkdtempSync(path.join(ensureDir(path.join(DATA_DIR, 'tmp')), 'verif-home-'));
      noter(messageHome);
      politiqueVerif.preparerHome(home, noter, projets, { automatique });
    } else {
      noter(messageHome);
    }
    /* L'ISOLATION SYSTÈME (P4) : un proxy à jeton si des hôtes sont permis, et la sandbox de chaque commande,
       construite sur les dossiers RÉELLEMENT préparés pour ce rôle (base ou tête). */
    let bac = null;
    let envSup = null;
    if (isolation.exigee()) {
      const hotes = politique.parametre('verificateurs', 'reseau_autorise') || [];
      if (hotes.length) {
        const dits = new Set();
        proxy = await require('./proxy-verif').demarrer({ hotes, onRefus: (h) => { if (!dits.has(h)) { dits.add(h); noter(t('log.verify.proxy-refus', { hote: h })); } } });
        envSup = { HTTP_PROXY: proxy.url, HTTPS_PROXY: proxy.url, http_proxy: proxy.url, https_proxy: proxy.url,
          NO_PROXY: 'localhost,127.0.0.1,::1', no_proxy: 'localhost,127.0.0.1,::1' };
      }
      /* macOS : un dossier temporaire PROPRE AU RUN, dans son HOME jetable — `/tmp` est commun à tout le poste, et
         sous `ports_locaux` une socket Unix n'est joignable que dans les dossiers du run (Linux a déjà son `/tmp`). */
      if (process.platform === 'darwin' && home) {
        const tmp = path.join(home, 'tmp');
        fs.mkdirSync(tmp, { recursive: true });
        envSup = { ...(envSup || {}), TMPDIR: tmp };
      }
      const docker = isolation.dockerPermis(verifier);
      noter(t(docker ? 'log.verify.isolation-docker' : 'log.verify.isolation', { outil: isolation.disponible().outil, hotes: hotes.join(', ') || '—' }));
      // Linux : la boucle locale de l'hôte, rouverte port par port dans l'espace réseau vide de la sandbox.
      if (process.platform === 'linux') {
        const regle = isolation.portRelaye(isolation.contexte({ repos: [], home: null, verifier, cfg, proxy, reseau: null }));
        reseau = await isolation.ouvrirReseau(ensureDir(path.join(DATA_DIR, 'tmp')), proxy ? [proxy.port] : [], regle);
      }
      bac = (reposPrets) => isolation.contexte({ repos: reposPrets, home, verifier, cfg, proxy, reseau });
    }
    return { home, bac, envSup, fermer };
  } catch (e) {
    // Préparation interrompue : ce qui est déjà ouvert se referme ici, l'appelant n'en a pas reçu la poignée.
    await fermer();
    throw e;
  }
}

module.exports = { preparerEnvironnement };
