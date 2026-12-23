'use strict';
// @ts-check
/* Vérification objective — exécution (plan_add_verify.md §4, §5, §7).
 *
 * Ce module fait le git et lance le script. La logique qui DÉCIDE (validation du contrat,
 * composition du verdict) vit dans verify.js, sans dépendance : c'est elle qu'on prouve.
 *
 * Deux règles structurent tout ce fichier :
 *
 *   — Mergerie fait tout le git. Le script de l'utilisateur reçoit des répertoires prêts et
 *     répond « les tests passent-ils ». Il ne fait aucun checkout, ne connaît aucune branche.
 *   — Ce qu'on a trouvé est toujours restauré. Les worktrees créés sont supprimés dans un
 *     `finally`, y compris sur timeout ou sur crash du job.
 */

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const db = require('../db');
const git = require('../git/git');
const forge = require('../forge');
const proc = require('../core/proc');
const approbation = require('../data/approbation');
const verify = require('./verify');
const demoVerify = require('../demo/verify');
const { DATA_DIR, ensureDir } = require('../core/paths');
const { stripAnsi } = require('../../public/runtime/ansi-runtime.js');
const { t } = require('../core/i18n');
const controleEnPlace = require('./controle-en-place');
const politiqueVerif = require('./politique-verif');
const isolation = require('./isolation');
const limites = require('./limites');
const politique = require('../core/politique');
const { fluxDirect, masquerCouper, preparerMasques } = require('./sortie-direct');

const WORKTREES_DIR = path.join(DATA_DIR, 'worktrees');
// Copie de secours des fichiers suivis-mais-ignorés mis de côté le temps d'un run in place.
const IGNORES_DIR = path.join(DATA_DIR, 'inplace-ignores');
const GRACE_KILL_MS = 10_000;   // délai entre SIGTERM et SIGKILL

/* ---------------------------------------------------------------- appel du script */

/* Environnement MINIMAL : le script exécute du code du dépôt, on ne lui confie donc aucune
   variable de Mergerie — et le jeton de forge n'est plus dans le clone (git.js).
   Reste `HOME` : le vrai pour un run lancé à la main (caches npm/maven, clés), un dossier
   jetable pour un run parti tout seul (`homeIsole`). `MERGERIE_VERIFY=1` lui permet de savoir d'où il est
   appelé — c'est la seule chose qu'on lui apprend. */
function envMinimal() {
  return {
    PATH: process.env.PATH || '/usr/bin:/bin',
    HOME: process.env.HOME || '',
    LANG: process.env.LANG || 'C.UTF-8',
    MERGERIE_VERIFY: '1',
  };
}

/* ---------------------------------------------------------------- vérificateur « commandes »

   L'autre famille : une liste de commandes lancées dans le dépôt préparé, et le verdict vient
   de leurs CODES DE SORTIE. Aucun contrat à respecter côté utilisateur — mais aussi aucun nom
   de test garanti, d'où l'effort de `verify.js` pour en retrouver quand la sortie en contient. */

/* Environnement d'un run. Minimal par principe (§4) ; les variables déclarées sur le
   vérificateur s'y ajoutent. Sans cette porte, un `npm` installé par nvm reste introuvable
   dès que Mergerie tourne comme service et non depuis un terminal — et l'échec dirait
   « commande introuvable » sans rien laisser faire. */
/** @param {{ timeout_s?: number, env_keys?: string, uid?: string }} verifier
 * @param {{ home?: string|null, onLog?: (l: string) => void }} [options] */
function envVerifier(verifier, { home, onLog = null } = {}) {
  const base = envMinimal();
  if (home) base.HOME = home;
  /* LES VALEURS VIENNENT DU POSTE, pas de la ligne partagée : un `DATABASE_URL` ou un
     `NPM_TOKEN` n'a jamais eu à voyager. Le vérificateur porte les NOMS, chacun renseigne les
     siens. Absentes, on ne met rien : la commande échouera en le disant, ce qui vaut mieux que
     de tourner avec la valeur d'un autre. */
  const sup = require('./verifierenv').valeurs(verifier);
  for (const [k, v] of Object.entries(sup)) if (k) base[String(k)] = String(v == null ? '' : v);
  /* P8 : JAMAIS un jeton de Mergerie (forge, Jira, Confluence), même recopié par erreur dans une variable du
     vérificateur. On filtre par VALEUR, pas par forme : un `NPM_TOKEN` déclaré pour un registre privé reste le choix
     de l'utilisateur. */
  /* Revue n°2 (P0.4), SOUS POLITIQUE seulement (hors mode administré, rien ne change — revue) : ni le jeton local de
     Mergerie, ni ceux de GitHub / Copilot que porte le serveur, même recopiés dans une variable au nom anodin. */
  const serveur = require('../core/politique').appliquee()
    ? ['MERGERIE_ACCESS_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN', 'COPILOT_GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN']
      .map((k) => String(process.env[k] || '')).filter((x) => x.length >= 8) : [];
  const interdits = new Set([...require('../data/jetons').valeursCoeur(), ...serveur]);
  const retirees = [];
  for (const [k, v] of Object.entries(base)) if (interdits.has(String(v))) { delete base[k]; retirees.push(k); }
  // Jamais en silence : la commande qui échoue faute de sa variable doit pouvoir dire pourquoi (le nom, jamais la valeur).
  if (retirees.length && onLog) onLog(t('log.verify.variables-retirees', { noms: retirees.join(', ') }));
  return base;
}

// Une commande, sans shell, avec un délai RESTANT (le budget est global au vérificateur).
function lancerUne(programme, args, { cwd, env, resteMs, onLog, bac = null, tap = true, masques = [] }) {
  return new Promise((resolve) => {
    const debut = Date.now();
    let child;
    /* P4 : sous la politique, la sandbox puis les limites — AUTOUR d'elle : `systemd-run` a besoin du bus de session,
       que la sandbox masque — enveloppent la commande (`isolation.js`, `limites.js`). Sans elles, rien ne change. */
    const lim = limites.enVigueur();
    let lance = bac ? isolation.envelopper(programme, args, bac) : { programme, args };
    lance = limites.envelopper(lance.programme, lance.args, lim);
    // Chef de son groupe : au délai comme à « Stop », on tue aussi ce que la commande a lancé.
    try { child = spawn(lance.programme, lance.args, proc.options({ cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })); }
    catch (e) { return resolve({ erreurLancement: e.message }); }
    proc.setActive(child);

    let sortie = '';
    let octets = 0;
    let fini = false;
    let tueur = null;
    const depasser = (quoi) => {
      proc.tuerGroupe(child, 'SIGKILL');
      terminer({ code: null, limite: quoi });
    };
    const arreterSurveillance = limites.surveiller(child.pid, depasser, lim);
    /* La sortie défile dans le journal, stdout comme stderr : on suit un `npm test` en direct. `onLog.ligne` écrit
       sans toucher au message du job, que `onLog.statut` réserve au compteur TAP (runner `verify`) ; ailleurs, `onLog`. */
    const masquesPrets = preparerMasques(masques);
    let tronquee = false;
    const direct = fluxDirect({ ecrire: onLog.ligne || onLog, statut: onLog.statut || null, tap, masques });
    const ajouter = (c) => {
      octets += c.length;
      sortie += stripAnsi(String(c));
      if (sortie.length > verify.MAX_LOG) { sortie = sortie.slice(-verify.MAX_LOG); tronquee = true; }
      if (lim && lim.sortie_mo && octets > lim.sortie_mo * 1024 * 1024) depasser('sortie');
    };
    /* Comme dans `appelerScript` : `tueur` survit à `terminer` (qui résout au timeout, avant
       la mort réelle du processus) et n'est désarmé qu'à `close`. */
    const terminer = (r) => {
      if (fini) return;
      fini = true;
      arreterSurveillance();
      direct.terminer();
      clearTimeout(minuteur);
      proc.clearActive(child);
      // La sortie gardée (analyse, `output_tail`) passe par le même masque que le direct.
      // Coupée en tête : le fragment d'un secret laissé au bord est retiré (`masquerCouper`), pas seulement les entiers.
      resolve({ ...r, output: masquerCouper(sortie, masquesPrets, verify.MAX_LOG, { garder: 'fin', coupeAvant: tronquee }), duration_ms: Date.now() - debut });
    };
    const minuteur = setTimeout(() => {
      proc.tuerGroupe(child, 'SIGTERM');
      tueur = setTimeout(() => proc.tuerGroupe(child, 'SIGKILL'), GRACE_KILL_MS);
      terminer({ code: null, timedOut: true });
    }, Math.max(1, resteMs));

    child.stdout.on('data', (c) => { ajouter(c); if (!fini) direct.pousser('out', c); });
    child.stderr.on('data', (c) => { ajouter(c); if (!fini) direct.pousser('err', c); });
    child.on('error', (e) => terminer({ erreurLancement: e.message }));
    child.on('close', (code) => {
      if (tueur) clearTimeout(tueur);
      terminer({ code: code == null ? 1 : code });
    });
  });
}

/* Retrouver le NOM des tests cassés, sans jamais deviner. Dans l'ordre : le fichier de
   rapport JUnit s'il est déclaré (le plus fiable, insensible à la troncature), puis le TAP
   dans la sortie (gratuit, aucun réglage). Rien des deux → on rend `null` et l'appelant le
   dit au lieu d'inventer.

   `prefixe` : le nom du dépôt, quand plusieurs sont testés. Sans lui, deux dépôts qui ont
   chacun un test `panier › total` produiraient deux entrées indiscernables — et le delta
   base/tête les confondrait. */
/* MARGE D'UNE SECONDE : certains systèmes de fichiers datent à la seconde, et un rapport écrit
   dans la même seconde que le démarrage serait rejeté à tort. Le doute profite au rapport —
   se tromper d'une seconde est moins grave que de perdre le détail des tests. */
function estFrais(abs, depuis) {
  try { return fs.statSync(abs).mtimeMs >= depuis - 1000; } catch { return false; }
}

function detailDesTests(verifier, dir, resultats, onLog, prefixe = null, depuis = 0) {
  const nommer = (d) => (!d || !prefixe ? d : { ...d, tests: (d.tests || []).map((x) => ({ ...x, test: `${prefixe} › ${x.test}` })) });
  const ou = prefixe ? `${prefixe} : ` : '';

  if (verifier.report_path) {
    const rel = String(verifier.report_path).trim();
    const abs = path.resolve(dir, rel);
    // Le chemin est fourni par l'utilisateur mais résolu DANS le dépôt : pas d'évasion.
    if (!abs.startsWith(path.resolve(dir) + path.sep)) {
      onLog(t('log.verify.report-outside', { ou, rel }));
    } else if (!fs.existsSync(abs)) {
      onLog(`${ou}rapport ${rel} absent — les commandes ne l'ont pas produit`);
    } else if (depuis && !estFrais(abs, depuis)) {
      /* UN RAPPORT PLUS VIEUX QUE LE RUN N'EST PAS LE SIEN. En mode « in place », le dépôt de
         l'utilisateur garde ses fichiers d'un run à l'autre : si les commandes de ce run-ci
         échouent AVANT de régénérer le rapport (un `npm ci` qui casse, par exemple), le
         `report.xml` laissé par le run précédent — celui de la base — était relu comme s'il
         venait d'être produit. Le run tête héritait alors des tests de la base, et le delta
         imputable devenait vide : une branche cassée passait pour propre. Sans rapport frais,
         on retombe sur TAP ou sur les codes de sortie, qui, eux, ne mentent pas. */
      onLog(`${ou}rapport ${rel} plus ancien que ce run — ignoré (les commandes ne l'ont pas régénéré)`);
    } else {
      const j = verify.parserJUnit(fs.readFileSync(abs, 'utf8'));
      if (j) {
        onLog(t('log.verify.report-read', { ou, rel, total: j.total, failed: j.tests.length }));
        return nommer({ ...j, source: 'junit', complet: true });
      }
      onLog(`${ou}rapport ${rel} illisible (JUnit attendu) — on continue sans`);
    }
  }
  if (!verifier.parse_tap) return null;
  const tap = verify.parserTap(resultats.map((r) => r.output).join('\n'));
  if (!tap) return null;
  if (tap.complet === false) onLog(t('log.verify.tap-partial', { ou, lues: tap.racines, plan: tap.plan }));
  else onLog(t('log.verify.tap-ok', { ou, total: tap.total, failed: tap.tests.length }));
  return nommer({ ...tap, source: 'tap' });
}

/* Joue la liste dans CHAQUE dépôt visé.
 *
 * Deux règles d'arrêt, et elles ne disent pas la même chose :
 *   — dans un dépôt, la première commande en échec arrête les suivantes : elles en dépendent
 *     (après un `npm ci` raté, la sortie de `npm test` n'est que du bruit) ;
 *   — d'un dépôt à l'autre, on CONTINUE : ils sont indépendants, et savoir que deux dépôts
 *     cassent plutôt qu'un seul vaut mieux que de s'arrêter au premier.
 * Le verdict est le ET : tout doit passer.
 *
 * UNE COMMANDE GLOBALE TOURNE UNE FOIS, à sa place dans la liste — `npm ci` dans chaque dépôt,
 * puis `docker compose up -d` une fois, puis `npm test` dans chaque dépôt, puis `compose down`.
 * C'est ce qui impose l'ordre de parcours : LA LISTE D'ABORD, LES DÉPÔTS DEDANS. Une commande
 * de dépôt est rejouée dans chacun — en sautant ceux où une précédente a déjà échoué —, une
 * globale tourne dans le répertoire du dépôt qu'elle désigne (ou du premier préparé), et elle
 * ne part pas si quoi que ce soit a échoué avant : ce qui la suit en dépend, comme dans un
 * dépôt. Un dépôt désigné qui ne fait pas partie de cette vérification est une erreur, dite
 * avec son nom — pas un dossier deviné.
 */
/* LA REPRISE D'UNE COMMANDE RÉUSSIE. Une relance « reprise » ne relance pas une commande cochée « ne pas rejouer si
   réussie » qui a fini en 0 au run précédent — à une condition : les MÊMES commits, dépôt par dépôt, pour ce rôle
   (base ou head). Un commit de plus, et un vert obtenu sur l'ancien code ne prouve plus rien : tout est rejoué. */
const shasDe = (repos) => Object.fromEntries(repos.map((r) => [r.name, r.sha || '']));
function memesCommits(avant, repos) {
  const ici = shasDe(repos);
  const cles = Object.keys(ici);
  return !!avant && cles.length === Object.keys(avant).length && cles.every((k) => ici[k] && avant[k] === ici[k]);
}
function commandeReprise(reprise, ligne, repo, globale) {
  if (!reprise || !ligne.skip_if_passed) return null;
  return (reprise.commandes || []).find((c) => c.command === ligne.command && (c.repo || null) === repo
    && !!c.global === !!globale && c.code === 0) || null;
}

/** @param {any} verifier @param {(string|{command:string,scope?:string,repo_id?:number|null})[]} commandes
 * @param {any[]} repos @param {Journal} [onLog]
 * @param {{ home?: string|null, reprise?: { id: number, shas: Record<string,string>, commandes: any[] }|null,
 *   bac?: ((repos: any[]) => any)|null, envSup?: Record<string,string>|null }} [options] */
async function lancerCommandes(verifier, commandes, repos, onLog = () => {}, { home, reprise = null, bac = null, envSup = null } = {}) {
  /* CE QUI A TOURNÉ, rendu même quand le run s'arrête en erreur (délai, arrêt) : une relance « reprise » y retrouve
     les commandes qui avaient réussi. */
  const tous = [];
  const sur = reprise && memesCommits(reprise.shas, repos) ? reprise : null;
  if (reprise && !sur) onLog(t('log.verify.reprise-moved', { id: reprise.id }));
  const r = await lancerCommandesDans(verifier, commandes, repos, onLog, { home, reprise: sur, bac, envSup }, tous);
  return { ...r, faits: tous, shas: shasDe(repos) };
}
/** @returns {Promise<{ erreur?: string, run?: any }>} */
async function lancerCommandesDans(verifier, commandes, repos, onLog, { home, reprise, bac = null, envSup = null }, tous) {
  if (!repos.length) return { erreur: 'aucun dépôt préparé' };
  const lignes = (commandes || []).map((c) => verify.normaliserCommande(c)).filter((c) => c && c.command);
  if (!lignes.length) return { erreur: 'aucune commande déclarée' };

  const env = { ...envVerifier(verifier, { home, onLog }), ...(envSup || {}) };
  /* Les valeurs des variables DÉCLARÉES sur le vérificateur (un `NPM_TOKEN`…) et ajoutées par l'appelant : masquées
     dans la sortie en direct, qui part au journal du job. 8 caractères au moins : `true` ou `1` ne sont pas des secrets. */
  const masques = [...Object.values(require('./verifierenv').valeurs(verifier)), ...Object.values(envSup || {})]
    .map((v) => String(v == null ? '' : v)).filter((v) => v.length >= 8);
  /* Posée vide, pour les commandes qui la lisaient : la chaîne de validation ne lance plus un scénario seul,
     elle rejoue les vérificateurs entiers (les tests écrits vivent dans les dossiers qu'ils jouent déjà). */
  env.MERGERIE_SCENARIO = '';
  const fin = Date.now() + Math.max(1, verifier.timeout_s) * 1000;   // budget GLOBAL
  const multi = repos.filter((r) => !r.global_seul).length > 1;
  // Par dépôt : l'instant d'avant sa première commande (le rapport lu doit être le nôtre), ses
  // résultats, et s'il a déjà échoué (ses commandes suivantes ne tournent plus).
  const etat = new Map(repos.map((r) => [r.name, { debut: Date.now(), resultats: [], echoue: false }]));
  let echec = false;
  /* Revue RSSI du 20 déc. 2026 (P0.5) : une commande en cours n'est pas interrompue par une nouvelle politique, mais
     AUCUNE COMMANDE DE PLUS ne part sous l'ancienne — ni quand l'audit s'est tu (`bloquer_si_retard`, P0.6). Sans
     politique du début à la fin, rien ne change. */
  const politiqueDepart = (politique.aJour(), politique.enVigueur());

  const executer = async (ligne, r, { globale }) => {
    const brut = ligne.command;
    const reprise1 = commandeReprise(reprise, ligne, r.name, globale);
    if (reprise1) {
      const source = reprise1.reprise_de || reprise.id;
      const resultat = { command: brut, repo: r.name, code: 0, duration_ms: reprise1.duration_ms || 0, output: reprise1.output_tail || '',
        reprise_de: source, ...(globale ? { global: true } : {}) };
      etat.get(r.name).resultats.push(resultat);
      tous.push(resultat);
      onLog(t('log.verify.cmd-reused', { cmd: brut, id: source }));
      return {};
    }
    const d = verify.decouperCommande(brut);
    if (!d.ok) return { erreur: `commande « ${brut} » : ${d.erreur}` };
    const reste = fin - Date.now();
    if (reste <= 0) return { erreur: `délai dépassé (${verifier.timeout_s} s)` };

    /* UN ARRÊT N'EST PAS UN ÉCHEC DE TESTS. « Stop » tue le processus courant : la commande
       revient avec un code ≠ 0, et sans cette garde elle était lue comme une batterie rouge —
       la vérification se concluait en `verified_fail` et la merge request héritait d'un
       verdict qu'aucun test n'avait prononcé. On sort donc en ERREUR, avant et après chaque
       commande : avant pour ne pas en lancer une de plus, après parce que le code ≠ 0 qu'on
       vient de lire est la conséquence du kill, pas un résultat. */
    if (proc.isCancelled()) return { erreur: t('err.job.stopped') };
    politique.aJour();
    if (politique.enVigueur() !== politiqueDepart) {
      politique.signalerRefus('verificateur', { motif: 'politique-changee', verificateur: verifier.name });
      return { erreur: t('err.verify.politique-changee') };
    }
    try { require('../data/audit-envoi').exigerRemontee('verificateur'); } catch (e) { return { erreur: e.message }; }

    onLog(globale ? t('log.verify.cmd-global', { cmd: brut, repo: r.name }) : `$ ${brut}`);
    const res = await lancerUne(d.programme, d.args, { cwd: r.dir, env, resteMs: reste, onLog, bac: bac ? bac(repos) : null, tap: !!verifier.parse_tap, masques });
    if (proc.isCancelled()) return { erreur: t('err.job.stopped') };
    if (res.erreurLancement) {
      return { erreur: `${d.programme} : ${res.erreurLancement} — vérifie le PATH du serveur, ou déclare les variables d'environnement du vérificateur` };
    }
    const resultat = { command: brut, repo: r.name, code: res.code, duration_ms: res.duration_ms, output: res.output, ...(globale ? { global: true } : {}) };
    // L'audit (P6) : la commande, son dépôt et son commit, son issue — jamais sa sortie.
    require('../core/events').emit('verify.commande', {
      verificateur: verifier.name, commande: brut, depot: r.name, commit: r.sha || null, code: res.code, duree_ms: res.duration_ms,
    }).catch(() => {});
    etat.get(r.name).resultats.push(resultat);
    tous.push(resultat);
    if (res.timedOut) return { erreur: `délai dépassé (${verifier.timeout_s} s) pendant « ${brut} »` };
    if (res.limite) return { erreur: t('log.verify.limite', { quoi: t(`log.verify.limite.${res.limite}`), cmd: brut }) };
    if (res.code !== 0) {
      onLog(t('log.verify.cmd-failed', { cmd: brut, code: res.code }));
      const aide = bac ? isolation.indice(res.output, bac(repos)) : null;
      if (aide) onLog(aide);
      return { echec: true };
    }
    onLog(`« ${brut} » : ok (${Math.round(res.duration_ms / 1000)} s)`);
    return {};
  };

  for (const ligne of lignes) {
    if (ligne.scope === 'global') {
      if (echec) { onLog(t('log.verify.cmd-global-skipped', { cmd: ligne.command })); continue; }
      const r = ligne.repo_id ? repos.find((x) => x.repo_id === ligne.repo_id) : (repos.find((x) => !x.global_seul) || repos[0]);
      if (!r) {
        const projet = (db.prepare('SELECT project FROM repo WHERE id = ?').get(ligne.repo_id) || {}).project || `#${ligne.repo_id}`;
        return { erreur: t('err.verify.global-repo-absent', { cmd: ligne.command, project: projet }) };
      }
      const res = await executer(ligne, r, { globale: true });
      if (res.erreur) return res;
      // Une globale en échec arrête TOUT : l'environnement qu'elle montait manque à chaque dépôt.
      if (res.echec) { echec = true; for (const e of etat.values()) e.echoue = true; }
      continue;
    }
    for (const r of repos) {
      const e = etat.get(r.name);
      // Hors de la session, préparé pour une commande « une fois » qui le désigne : les commandes de dépôt n'y vont pas.
      if (r.global_seul) continue;
      if (e.echoue) continue;
      if (multi) onLog(`— ${r.name}`);
      const res = await executer(ligne, r, { globale: false });
      if (res.erreur) return res;
      if (res.echec) { e.echoue = true; echec = true; }
    }
  }

  // Un dépôt hors session où rien n'a tourné n'a pas de rapport de tests à lire.
  const details = repos.filter((r) => !r.global_seul || etat.get(r.name).resultats.length).map((r) => {
    const e = etat.get(r.name);
    return detailDesTests(verifier, r.dir, e.resultats, onLog, multi ? r.name : null, e.debut);
  });
  return { run: verify.composerRunCommandes(tous, verify.fusionnerDetails(details)) };
}

/* ---------------------------------------------------------------- worktrees */

/* Le nom est assaini des DEUX côtés : un projet contient des `/`, et une ref aussi
   (`origin/main`). Sans ça, `path.join` crée des sous-répertoires et le nettoyage passe à
   côté — un worktree oublié à chaque run. */
const assainir = (x) => String(x).replace(/[^\w.-]+/g, '_');
const cheminWorktree = (repo, sha) =>
  path.join(WORKTREES_DIR, `${assainir(repo.project)}-${assainir(String(sha).slice(0, 12))}`);

/* Un worktree détaché par SHA : aucune branche locale créée, rien à nettoyer côté refs, et
   deux runs sur des SHAs différents cohabitent sans se gêner. */
async function ajouterWorktree(cfg, repo, sha, onLog, { sansFetch = false } = {}) {
  // `sansFetch` : un dépôt pris tel quel dans le clone de Mergerie — on ne le rapatrie pas, on lit ce qu'il a.
  const clone = sansFetch ? git.cloneDirFor(cfg, repo) : await git.ensureRepo(cfg, repo, onLog);
  /* Le GC au boot supprime les répertoires sans passer par git : le clone garde alors un
     worktree « enregistré mais absent » qui ferait échouer le prochain `worktree add` au
     même chemin. Le prune détache ces fantômes. */
  try { await git.run('git', ['worktree', 'prune'], { cwd: clone }); } catch { /* best effort */ }
  const dir = cheminWorktree(repo, sha);
  ensureDir(WORKTREES_DIR);
  if (fs.existsSync(dir)) await retirerWorktree(clone, dir, onLog);
  await git.run('git', ['worktree', 'add', '--detach', dir, sha], { cwd: clone, onLog });
  /* LES SOUS-MODULES DU WORKTREE, préparés par Mergerie avec SES moyens — le certificat (`GITLAB_CA_CERT`), le jeton
     de forge, le contrôle des adresses sous politique — comme pour le dépôt principal. Une copie neuve ne les a pas, et
     la commande du vérificateur, qui tourne avec un environnement réduit, échouait à les cloner (certificat d'entreprise
     inconnu, pas de jeton). Premier niveau, comme le clone ; best effort : un échec est dit, le run continue. Pas pour
     un dépôt pris tel quel : on ne va rien chercher sur le réseau pour lui. */
  if (!sansFetch && fs.existsSync(path.join(dir, '.gitmodules'))) {
    try {
      const { chemins, ecartes } = await git.sousModulesApprouves(dir, clone);
      if (ecartes.length) onLog(t('log.verify.submodules-skipped', { noms: ecartes.join(', ') }));
      if (chemins.length) await git.updateSubmodules(dir, git.gitTlsArgs(), git.secretsOf(cfg), onLog, { chemins });
    } catch (e) { onLog(`⚠ submodules : ${String(e.message).split('\n')[0]} (on continue sans)`); }
  }
  return dir;
}

async function retirerWorktree(clone, dir, onLog = () => {}) {
  // `--force` : un run peut laisser des fichiers derrière lui (build, node_modules).
  try { await git.run('git', ['worktree', 'remove', '--force', dir], { cwd: clone, onLog }); }
  catch { /* on insiste ci-dessous */ }
  try { if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true }); }
  catch { /* le ménage n'échoue jamais un run */ }
}

/* Worktrees restés d'un run interrompu (coupure de courant, kill -9 du serveur). On les
   ramasse au démarrage plutôt que de laisser le dataDir grossir en silence. */
/** @param {(ligne: string) => void} [onLog] */
function gcWorktrees(onLog = () => {}) {
  if (!fs.existsSync(WORKTREES_DIR)) return 0;
  let n = 0;
  for (const nom of fs.readdirSync(WORKTREES_DIR)) {
    try { fs.rmSync(path.join(WORKTREES_DIR, nom), { recursive: true, force: true }); n += 1; }
    catch { /* un répertoire récalcitrant ne doit pas empêcher le serveur de démarrer */ }
  }
  if (n) onLog(t('log.verify.worktrees', { n, count: n }));
  return n;
}

/* ---------------------------------------------------------------- mode in place (§6) */

/* `git.run` rend { stdout, stderr }. Attention au piège : une sortie VIDE est falsy, et un
   `|| r` de repli convertirait l'objet en « [object Object] » — `git status --porcelain` sans
   rien à dire deviendrait alors « dépôt modifié », et tout run in place serait refusé. */
const gitTexte = async (cwd, args) => {
  const r = await git.run('git', args, { cwd });
  return String(r && r.stdout != null ? r.stdout : '').trim();
};

/* Le répertoire est celui de l'utilisateur : on y touche seulement après avoir répondu OUI à
   trois questions, dans cet ordre. Chaque refus est explicite — un « non » silencieux ici
   serait pire qu'un run raté, parce qu'on parle de son travail en cours. */
async function inspecterWorkdir(repo, workdir) {
  if (!fs.existsSync(path.join(workdir, '.git'))) {
    return { ok: false, raison: `${workdir} n'est pas un dépôt git` };
  }
  let remote = '';
  try { remote = await gitTexte(workdir, ['remote', 'get-url', 'origin']); }
  catch { return { ok: false, raison: `aucun remote « origin » dans ${workdir}` }; }
  // Identité : sans ça, on ferait un checkout du mauvais projet dans le bon répertoire.
  if (!verify.memeDepot(remote, repo.url)) {
    return { ok: false, raison: `${workdir} pointe sur ${remote}, pas sur ${repo.url}`, remote };
  }
  /* Ce qui bloque n'est pas « le répertoire n'est pas propre », c'est « un checkout perdrait
     du travail ». Un fichier NON SUIVI n'est dans aucun commit : le checkout détaché ne le
     touche pas, et la restauration le laisse où il est. Refuser à cause de lui interdisait
     le mode in place à tout répertoire portant un `.env`, un `node_modules` non ignoré ou
     une note de travail — c'est-à-dire à presque tous.
     (Si un non-suivi porte le nom d'un fichier de la ref visée, git refuse le checkout de
     lui-même, avec sa propre explication : on n'écrase rien en douce.) */
  const { suivis, untracked, sousModules, indexes, modifies } = lireStatut(await gitTexteBrut(workdir, ['status', '--porcelain=v2', '-z']));
  /* Un fichier commité AVANT d'entrer dans le `.gitignore` reste suivi : sa version locale
     (une conf de poste, typiquement) est voulue, pas du travail en cours. Il ne bloque pas :
     il est mis de côté et reposé (`preparerInPlace`). Seulement une modification non indexée
     d'un fichier ordinaire — le reste se rejoue mal à l'identique. */
  let ignores = [];
  if (modifies.length) {
    const ign = new Set((await gitTexteBrut(workdir, ['ls-files', '-z', '-c', '-i', '--exclude-standard'])).split('\0'));
    ignores = modifies.filter((f) => ign.has(f) && fichierOuAbsent(path.join(workdir, f)));
  }
  const dirty = suivis > sousModules.length + ignores.length;
  const branche = await gitTexte(workdir, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const sha = await gitTexte(workdir, ['rev-parse', 'HEAD']);
  return { ok: true, remote, dirty, untracked, sousModules, indexes, ignores, branche, sha };
}

// Sans `trim` : en `-z`, un chemin peut finir par une espace.
const gitTexteBrut = async (cwd, args) => {
  const r = await git.run('git', args, { cwd });
  return String(r && r.stdout != null ? r.stdout : '');
};

/* `status --porcelain=v2 -z`. Un sous-module dont SEUL le commit a bougé (`.M SC..`, ou `SC.U`
   avec des non-suivis dedans) ne porte aucun travail perdable : le commit vers lequel il
   pointait reste dans son dépôt. On le compte à part, pour le repointer au lieu de refuser. Un
   pointeur déjà INDEXÉ (`M. S...`, `MM SC..` — un `git add`, un pull qui s'est arrêté) non plus :
   on note le commit indexé (`hI`) pour le remettre dans l'index à la restauration (`indexes`).
   Le moindre fichier suivi modifié DANS le sous-module (`m`) reste un refus. */
function lireStatut(sortie) {
  const champs = sortie.split('\0');
  let suivis = 0; let untracked = 0; const sousModules = []; const indexes = {}; const modifies = [];
  for (let i = 0; i < champs.length; i += 1) {
    const l = champs[i];
    if (!l) continue;
    if (l.startsWith('? ')) { untracked += 1; continue; }
    if (l.startsWith('! ') || l.startsWith('# ')) continue;
    suivis += 1;
    if (l.startsWith('2 ')) { i += 1; continue; }   // renommage : le chemin d'origine suit
    const m = /^1 (\.M|M\.|MM) S[C.]\.[.U] 160000 160000 160000 \S+ (\S+) (.+)$/.exec(l);
    if (m) {
      sousModules.push(m[3]);
      if (m[1][0] === 'M') indexes[m[3]] = m[2];
      continue;
    }
    // Modifié ou supprimé dans l'arbre, rien d'indexé, pas un sous-module.
    const f = /^1 \.[MD] N\.\.\. (?:\S+ ){5}(.+)$/.exec(l);
    if (f) modifies.push(f[1]);
  }
  return { suivis, untracked, sousModules, indexes, modifies };
}

function fichierOuAbsent(p) {
  try { return fs.lstatSync(p).isFile(); } catch { return true; }
}

/* Met de côté les fichiers suivis-mais-ignorés modifiés : copie sur disque (survit à un arrêt
   brutal du serveur), puis version commitée remise pour que le checkout passe. */
async function mettreDeCoteIgnores(workdir, fichiers, noter) {
  if (!fichiers.length) return null;
  const dir = ensureDir(path.join(IGNORES_DIR, `${Date.now()}-${path.basename(workdir)}`));
  const locaux = fichiers.map((chemin) => {
    const p = path.join(workdir, chemin);
    if (!fs.existsSync(p)) return { chemin, existe: false, mode: 0 };
    ensureDir(path.dirname(path.join(dir, chemin)));
    fs.copyFileSync(p, path.join(dir, chemin));
    return { chemin, existe: true, mode: fs.statSync(p).mode };
  });
  await git.run('git', ['checkout', 'HEAD', '--', ...fichiers], { cwd: workdir });
  noter(`  ${fichiers.length} fichier(s) suivi(s) mais ignoré(s) par .gitignore, version locale gardée (copie : ${dir}) : ${fichiers.join(', ')}`);
  return { dir, locaux };
}

// Repose la version locale — pendant le run comme après la restauration.
function reposerIgnores(workdir, cote) {
  for (const l of cote.locaux) {
    const p = path.join(workdir, l.chemin);
    if (!l.existe) { fs.rmSync(p, { force: true }); continue; }
    ensureDir(path.dirname(p));
    fs.copyFileSync(path.join(cote.dir, l.chemin), p);
    fs.chmodSync(p, l.mode);
  }
}

// Rend aux fichiers la version du commit courant, pour qu'un checkout ne bute pas dessus.
async function oterIgnores(workdir, cote) {
  for (const l of cote.locaux) {
    try { await git.run('git', ['checkout', 'HEAD', '--', l.chemin], { cwd: workdir }); }
    catch { fs.rmSync(path.join(workdir, l.chemin), { force: true }); }   // absent du commit visé
  }
}

/* Remet chaque sous-module sur le commit que le dépôt enregistre, et rend de quoi le remettre
   où on l'a trouvé — sa branche s'il en suivait une, sinon le commit détaché. `--checkout` :
   un `submodule.<nom>.update = rebase|merge` configuré ne s'applique pas ici. Un pointeur indexé
   (`indexes[chemin]`) est d'abord retiré de l'index — sinon le checkout l'emporterait ou buterait
   dessus — et `indexe` dit lequel y reposer. */
async function repointerSousModules(workdir, chemins, noter, indexes = {}) {
  const origines = [];
  for (const chemin of chemins) {
    const dir = path.join(workdir, chemin);
    const branche = await gitTexte(dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
    const sha = await gitTexte(dir, ['rev-parse', 'HEAD']);
    const indexe = indexes[chemin] || null;
    origines.push({ dir, chemin, ref: branche && branche !== 'HEAD' ? branche : sha, indexe });
    if (indexe) {
      await git.run('git', ['reset', '-q', '--', chemin], { cwd: workdir });
      noter(`  sous-module ${chemin} : pointeur indexé (${indexe.slice(0, 8)}) retiré de l'index le temps du run`);
    }
    await git.run('git', ['submodule', 'update', '--checkout', '--', chemin], { cwd: workdir });
    const enregistre = await gitTexte(dir, ['rev-parse', 'HEAD']);
    noter(`  sous-module ${chemin} repointé : ${sha.slice(0, 8)} → ${enregistre.slice(0, 8)} (commit enregistré)`);
  }
  return origines;
}

/* Prépare un dépôt en place et rend de quoi le remettre comme on l'a trouvé.
   Jamais de `stash` automatique : déplacer le travail non commité de quelqu'un sans le lui
   dire est exactement le genre de service qu'on ne rend pas. On refuse, il décide. */
async function preparerInPlace(repo, ligne, sha, noter) {
  if (!ligne.checkout_allowed) throw new Error(t('err.verify.no-checkout', { workdir: ligne.workdir }));
  const etat = await inspecterWorkdir(repo, ligne.workdir);
  if (!etat.ok) throw new Error(etat.raison);
  if (etat.dirty) throw new Error(t('err.verify.dirty', { workdir: ligne.workdir }));
  const sousModules = await repointerSousModules(ligne.workdir, etat.sousModules, noter, etat.indexes);
  const ignores = await mettreDeCoteIgnores(ligne.workdir, etat.ignores, noter);

  // La ref d'origine : une branche si on est dessus, sinon le SHA détaché.
  const refOrigine = etat.branche && etat.branche !== 'HEAD' ? etat.branche : etat.sha;
  noter(`in place ${ligne.workdir} : ${refOrigine} → ${String(sha).slice(0, 8)}`);
  /* Dit, et pas seulement toléré : ces fichiers restent en place pendant le run et peuvent
     donc peser sur le résultat (un `.env` local, une dépendance installée à la main). Le
     journal doit permettre de s'en souvenir en relisant un verdict surprenant. */
  if (etat.untracked) noter(`  ${etat.untracked} fichier(s) non suivi(s) laissés en place`);
  /* La branche vient d'être poussée depuis le clone du dataDir : le répertoire de
     l'utilisateur ne la connaît pas encore. */
  try {
    try { await git.run('git', ['fetch', 'origin', sha], { cwd: ligne.workdir }); }
    catch { await git.run('git', ['fetch', 'origin'], { cwd: ligne.workdir }); }
    // Checkout DÉTACHÉ par SHA : aucune branche locale créée dans le dépôt de l'utilisateur.
    await git.run('git', ['checkout', '--detach', sha], { cwd: ligne.workdir });
    if (ignores) reposerIgnores(ligne.workdir, ignores);
  } catch (e) {
    // Le run n'aura pas lieu : sous-modules et fichiers mis de côté reviennent tout de suite.
    const err = await restaurerInPlace({ workdir: ligne.workdir, refOrigine, sousModules, ignores }, noter);
    if (err) noter(`⚠ ${err}`);
    throw e;
  }
  return { workdir: ligne.workdir, refOrigine, sousModules, ignores };
}

/* LE CLONE DE L'UTILISATEUR SUR UNE BRANCHE À ÉCRIRE — l'étape tests de la chaîne (`jobs/chaine-scenario.js`) : un
   agent y écrit les tests, Mergerie y commite et pousse, et les vérificateurs « in place » rejouent ce dossier
   même. Les garde-fous de `preparerInPlace` (refus si du travail non commité, sous-modules et fichiers
   suivis-ignorés mis de côté), mais une BRANCHE locale : reprise si `reprendre` (cette session l'a créée), sinon
   créée depuis `origin/<base>` ; une branche du même nom qui n'est pas la sienne est refusée. Les fichiers
   suivis-ignorés ne sont PAS reposés pendant la passe : le commit emporterait la version locale. Rend l'état de
   `restaurerInPlace`, plus `depart` : le commit d'où part l'agent. */
async function preparerBrancheEnPlace(repo, ligne, { branche, base, reprendre }, noter) {
  if (!ligne.checkout_allowed) throw new Error(t('err.verify.no-checkout', { workdir: ligne.workdir }));
  const etat = await inspecterWorkdir(repo, ligne.workdir);
  if (!etat.ok) throw new Error(etat.raison);
  if (etat.dirty) throw new Error(t('err.verify.dirty', { workdir: ligne.workdir }));
  const cwd = ligne.workdir;
  await git.run('git', ['fetch', 'origin'], { cwd });
  const existe = async (ref) => { try { await git.run('git', ['rev-parse', '--verify', '--quiet', ref], { cwd }); return true; } catch { return false; } };
  const locale = await existe(`refs/heads/${branche}`);
  const distante = await existe(`refs/remotes/origin/${branche}`);
  if ((locale || distante) && !reprendre) {
    throw Object.assign(new Error(t('task.chaine.scen.branch-foreign', { branch: branche, repo: repo.project })), { cause: 'branche' });
  }
  const sousModules = await repointerSousModules(cwd, etat.sousModules, noter, etat.indexes);
  const ignores = await mettreDeCoteIgnores(cwd, etat.ignores, noter);
  const refOrigine = etat.branche && etat.branche !== 'HEAD' ? etat.branche : etat.sha;
  noter(`in place ${cwd} : ${refOrigine} → ${branche}`);
  try {
    if (locale) await git.run('git', ['checkout', branche], { cwd });
    else await git.run('git', ['checkout', '-b', branche, distante ? `origin/${branche}` : `origin/${base}`], { cwd });
  } catch (e) {
    const err = await restaurerInPlace({ workdir: cwd, refOrigine, sousModules, ignores }, noter);
    if (err) noter(`⚠ ${err}`);
    throw e;
  }
  return { workdir: cwd, refOrigine, sousModules, ignores, depart: await gitTexte(cwd, ['rev-parse', 'HEAD']) };
}

/* Branche par défaut TELLE QUE LE DÉPÔT LA DÉCLARE (`origin/HEAD`), pas une liste devinée de
   noms usuels : `main` chez les uns, `develop` chez les autres, `trunk` chez d'autres encore.
   Indéterminable → on ne signale rien plutôt que d'alerter à tort. */
async function brancheParDefaut(workdir) {
  try {
    const ref = await gitTexte(workdir, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
    return ref.replace(/^origin\//, '') || null;
  } catch { return null; }
}

/* CONTEXTE (§5.2) : les dépôts que ce vérificateur sait tester mais qui ne sont PAS dans le
   lot, et qu'il lira dans un répertoire de travail. On ne les touche pas — on constate.
   Sans ça, un verdict vert pourrait venir d'un dépôt voisin resté sur une vieille branche,
   et rien à l'écran ne le dirait. */
async function lireContexte(verifier, reposCibles) {
  const lignes = db.prepare("SELECT * FROM verifier_repo WHERE verifier_id = ? AND mode = 'in_place'")
    .all(verifier.id).filter((l) => !reposCibles.includes(l.repo_id));
  const contexte = [];
  for (const l of lignes) {
    const repo = db.prepare('SELECT * FROM repo WHERE id = ?').get(l.repo_id);
    if (!repo) continue;
    const etat = await inspecterWorkdir(repo, l.workdir || '');
    if (!etat.ok) { contexte.push({ repo_id: repo.id, project: repo.project, workdir: l.workdir, warn: true, raison: etat.raison }); continue; }
    const defaut = await brancheParDefaut(l.workdir);
    contexte.push({
      repo_id: repo.id, project: repo.project, workdir: l.workdir,
      // Un sous-module décalé change le code lu : pour le contexte, c'est une modification.
      branche: etat.branche, sha: etat.sha, dirty: etat.dirty || etat.sousModules.length > 0, untracked: etat.untracked,
      /* Les non-suivis n'alertent pas : ils n'empêchent pas de savoir QUEL code a été lu,
         qui est la question à laquelle le contexte répond. Ils restent affichés. */
      warn: !!etat.dirty || etat.sousModules.length > 0 || (!!defaut && etat.branche !== defaut),
    });
  }
  return contexte;
}

async function restaurerInPlace(etat, noter) {
  try {
    if (etat.ignores) await oterIgnores(etat.workdir, etat.ignores);
    await git.run('git', ['checkout', etat.refOrigine], { cwd: etat.workdir });
    noter(`in place ${etat.workdir} : remis sur ${etat.refOrigine}`);
    if (etat.ignores) {
      reposerIgnores(etat.workdir, etat.ignores);
      fs.rmSync(etat.ignores.dir, { recursive: true, force: true });
      noter(`  version locale reposée : ${etat.ignores.locaux.map((l) => l.chemin).join(', ')}`);
    }
  } catch (e) {
    // On ne masque JAMAIS un échec de restauration : le répertoire de l'utilisateur est
    // resté sur un commit détaché, et lui seul peut décider quoi en faire.
    const copie = etat.ignores ? ` ; version locale des fichiers ignorés dans ${etat.ignores.dir}` : '';
    return `Restauration manuelle requise sur ${etat.workdir} (attendu : ${etat.refOrigine})${copie} — ${e.message}`;
  }
  for (const sm of etat.sousModules || []) {
    try {
      await git.run('git', ['checkout', sm.ref], { cwd: sm.dir });
      noter(`  sous-module ${sm.chemin} remis sur ${sm.ref}`);
    } catch (e) {
      return `Restauration manuelle requise sur ${sm.dir} (attendu : ${sm.ref}) — ${e.message}`;
    }
    if (!sm.indexe) continue;
    try {
      await git.run('git', ['update-index', '--cacheinfo', `160000,${sm.indexe},${sm.chemin}`], { cwd: etat.workdir });
      noter(`  sous-module ${sm.chemin} : pointeur ${sm.indexe.slice(0, 8)} remis dans l'index`);
    } catch (e) {
      return `Restauration manuelle requise sur ${etat.workdir} (pointeur ${sm.chemin} à réindexer : ${sm.indexe}) — ${e.message}`;
    }
  }
  return null;
}

/* ---------------------------------------------------------------- orchestration (§5) */

const nowIso = () => new Date().toISOString();

/* Exécute une vérification déjà enregistrée (statut `queued`). Tout se passe dans un
   `finally` global : quoi qu'il arrive — échec, timeout, annulation — les worktrees créés
   sont retirés. Un run qui laisse des répertoires derrière lui finit par remplir le disque
   sans que personne ne fasse le lien.
 *
 * Renvoie le verdict pour le journal ; les détails sont en base.
 */
/** @typedef {((ligne: string) => void) & { ligne?: (l: string) => void, statut?: ((m: string) => void) | null }} Journal */
/** @param {number} verificationId @param {any} cfg @param {Journal} [onLog] */
async function executerVerification(verificationId, cfg, onLog = () => {}) {
  politique.aJour();   // revue n°2 (P0.5)
  require('../data/audit-envoi').exigerRemontee('verificateur');   // revue n°2 (P1.2)
  const v = db.prepare('SELECT * FROM verification WHERE id = ?').get(verificationId);
  if (!v) throw new Error(t('err.verify.not-found'));
  const verifier = db.prepare('SELECT * FROM verifier WHERE id = ?').get(v.verifier_id);
  if (!verifier) throw new Error(t('err.verify.verifier-gone'));
  /* RÉ-APPROBATION AU DÉMARRAGE DU JOB, PAS SEULEMENT À LA MISE EN FILE (plan_secure.md, lot C,
     point 3) : `creerVerification` vérifie l'approbation en créant la ligne, mais la file peut
     retarder l'exécution — la boucle de synchro tourne toutes les 30 s. Un `pull` qui change les
     commandes entre les deux ferait tourner sans surveillance ce qui n'a jamais été vu ici. On
     relit donc l'empreinte au moment où les commandes vont RÉELLEMENT s'exécuter, pas à celui où
     elles ont été demandées. */
  if (!approbation.verificateurApprouve(verifier.id)) {
    const e = /** @type {Error & { code?: string, status?: number }} */ (new Error(t('err.verify.not-approved', { name: verifier.name })));
    e.code = 'APPROBATION';
    e.status = 409;
    throw e;
  }
  const cibles = JSON.parse(v.targets_json || '[]');
  const commandes = db.prepare('SELECT command, scope, repo_id, skip_if_passed FROM verifier_command WHERE verifier_id = ? ORDER BY position')
    .all(verifier.id).map((c) => verify.normaliserCommande(c));
  /* P4 : isolation exigée mais impossible sur ce poste, ou limite qu'il ne sait pas tenir — refus, avec ce qu'il
     faut installer. Jamais un run partiel ou non isolé à la place. */
  if (isolation.exigee() && !demoVerify.isDemo()) {
    const dispo = isolation.disponible();
    if (!dispo.ok) throw Object.assign(new Error(isolation.conseil(dispo)), { code: 'POLITIQUE', status: 403 });
    limites.exigerPossibles();
  }
  // La liste blanche de la politique (P4), relue au démarrage comme l'approbation.
  const projetDe = (id) => (db.prepare('SELECT project FROM repo WHERE id = ?').get(Number(id)) || {}).project || null;
  politiqueVerif.exigerCommandes(verifier, commandes, [...new Set(cibles.map((c) => projetDe(c.repo_id)).filter(Boolean))], projetDe);
  // R4 : variables sensibles, relues au départ du run (une exception retirée de la politique vaut aussitôt).
  if (!demoVerify.isDemo()) politiqueVerif.exigerVariables(verifier, { automatique: !!v.automatic || (!!v.origine && v.origine !== 'manuel') });
  db.prepare("UPDATE verification SET status = 'running', started_at = ? WHERE id = ?")
    .run(nowIso(), verificationId);
  /* R7 : le lancement du vérificateur, en plus de chacune de ses commandes (`commande.execution`) : qui, quoi, d'où
     il part, avec quelles protections. Des noms et des drapeaux, jamais une valeur de variable. */
  require('../core/events').emit('verificateur.lancement', {
    verification_id: verificationId, verificateur: verifier.name, origine: v.origine || (v.automatic ? 'automatique' : 'manuel'),
    depots: [...new Set(cibles.map((c) => projetDe(c.repo_id)).filter(Boolean))], commandes: commandes.length,
    variables: require('./verifierenv').noms(verifier), isolation: isolation.exigee(), home_jetable: !!(v.automatic || v.isolated_home || politiqueVerif.homeImpose()),
    docker: isolation.exigee() ? isolation.dockerPermis(verifier) : null,
  }).catch(() => {});

  const aNettoyer = [];   // [{ clone, dir }]
  const aRestaurer = [];  // [{ workdir, refOrigine }] — mode in place
  let homeIsole = null;   // HOME jetable d'un run automatique, effacé en fin de run
  let proxy = null;       // proxy sortant à jeton d'un run isolé (P4), fermé en fin de run
  let reseau = null;      // Linux : relais de la boucle locale vers la sandbox (P4), fermé en fin de run
  let logs = '';
  const noter = (l) => { logs = `${logs}${l}\n`.slice(-verify.MAX_LOG); onLog(l); };
  // Pour les commandes : leur sortie en direct (`lancerUne`, `.ligne`), gardée ici aussi, écrite au journal sans
  // toucher au message du job, que `.statut` réserve au compteur TAP.
  /** @type {Journal} */
  const noterCommandes = Object.assign(noter, {
    ligne: (l) => { logs = `${logs}${l}\n`.slice(-verify.MAX_LOG); (onLog.ligne || onLog)(l); },
    statut: onLog.statut || null,
  });
  /* La reprise : ce qu'avait fait la vérification relancée, rôle par rôle. `traces` : ce que fait celle-ci, gardé
     pour la suivante. */
  let reprise = null;
  if (v.reprise_de) {
    const avant = db.prepare('SELECT commands_json FROM verification WHERE id = ? AND verifier_id = ?').get(v.reprise_de, v.verifier_id);
    try { reprise = avant && avant.commands_json ? JSON.parse(avant.commands_json) : null; } catch { reprise = null; }
    noter(t(reprise ? 'log.verify.reprise' : 'log.verify.reprise-none', { id: v.reprise_de }));
  }
  const traces = {};

  /* Mode démo : aucun dépôt cloné, aucun script — on rejoue un verdict au lieu de spawner
     quoi que ce soit. Le court-circuit est ICI, avant la moindre commande git, pour qu'aucun
     chemin réel ne puisse être emprunté par accident. */
  if (demoVerify.isDemo()) {
    const sim = demoVerify.verdictSimule(verifier);
    noter('mode démo : verdict simulé, aucun script lancé');
    noter(`verdict : ${sim.verdict}`);
    db.prepare(`UPDATE verification SET status = 'done', verdict = ?, base_run_json = ?,
      head_run_json = ?, imputable_json = ?, log_excerpt = ?, finished_at = ? WHERE id = ?`).run(
      sim.verdict, JSON.stringify(sim.base), JSON.stringify(sim.head),
      JSON.stringify(sim.imputable), logs, nowIso(), verificationId);
    return sim.verdict;
  }

  const finir = (champs) => {
    db.prepare(`UPDATE verification SET status = ?, verdict = ?, base_run_json = ?, head_run_json = ?,
      imputable_json = ?, log_excerpt = ?, finished_at = ?, commands_json = ? WHERE id = ?`).run(
      champs.status, champs.verdict || null,
      champs.base ? JSON.stringify(champs.base) : null,
      champs.head ? JSON.stringify(champs.head) : null,
      champs.imputable ? JSON.stringify(champs.imputable) : null,
      verify.tronquer(logs, verify.MAX_LOG), nowIso(), Object.keys(traces).length ? JSON.stringify(traces) : null, verificationId);
    /* A26 — on note ce que ce run a trouvé rouge, sur CE code. Best-effort : une trace
       d'instabilité ne doit jamais faire échouer une vérification qui a, elle, abouti. */
    try { noterTestsDuRun(verificationId, champs.head); } catch { /* trace non bloquante */ }
    return champs.verdict || 'verify_error';
  };

  try {
    // Un run par rôle : on prépare les répertoires, on appelle, on valide.
    /* Les cibles arrivent avec une base exprimée en REF (`origin/main`) : on la résout en
       SHA au premier usage et on la réécrit dans la vérification. Un verdict porte sur des
       commits, pas sur un nom de branche qui aura bougé demain — et le cache des runs n'a de
       sens que sur des SHAs. */
    /* UNE VÉRIFICATION DE BRANCHE OU DE TAG ARRIVE AVEC SA REF, PAS SON SHA : la route répond
       sans toucher au clone, c'est ici — dans le journal — que le dépôt est cloné ou rapatrié et
       la ref résolue. Le tag est rapatrié exprès : posé sur un commit déjà présent, le fetch
       général ne le ramène pas toujours. Une ref inconnue est dite avec son nom et son dépôt,
       pas avec le `fatal:` de git. */
    const resoudre = async (repo, ref, cible = null) => {
      if (/^[0-9a-f]{7,40}$/i.test(String(ref))) return String(ref);
      const clone = await git.ensureRepo(cfg, repo, noter);
      if (cible && cible.tag) await git.fetchTag(clone, cible.tag);
      const nom = String(ref).replace(/^refs\/tags\//, '').replace(/^origin\//, '').replace(/\^\{commit\}$/, '');
      let sha = '';
      try {
        const out = await git.run('git', ['rev-parse', '--verify', '--quiet', String(ref)], { cwd: clone });
        sha = String(out && out.stdout != null ? out.stdout : '').trim().split('\n')[0];
      } catch { sha = ''; }
      if (!sha) {
        throw new Error(cible && cible.tag
          ? t('err.verify.tag-unknown', { tag: nom, project: repo.project })
          : t('err.verify.branch-unknown', { branch: nom, project: repo.project }));
      }
      noter(t('log.verify.resolved', { project: repo.project, ref: nom, sha: sha.slice(0, 12) }));
      return sha;
    };
    let ciblesResolues = null;
    /* UN DÉPÔT PRIS TEL QUEL (un voisin hors de la session, dans la chaîne de validation) : lu où il est, sur la
       branche et le commit où il est, modifications non commitées comprises — ni fetch, ni checkout, ni
       restauration. Le journal dit ce qui a été vu : le verdict porte aussi sur lui. Sans dossier (ni en place, ni
       clone local), le clone de Mergerie au commit où il se trouve — cloné s'il n'existe pas encore. */
    const telQuel = async (repo, c) => {
      if (c.workdir) {
        const etat = await inspecterWorkdir(repo, c.workdir);
        if (!etat.ok) throw new Error(etat.raison);
        noter(t(etat.dirty ? 'log.verify.as-is-dirty' : 'log.verify.as-is', { project: repo.project, workdir: c.workdir,
          ref: etat.branche && etat.branche !== 'HEAD' ? etat.branche : t('log.verify.as-is-detached'), sha: String(etat.sha).slice(0, 12) }));
        return { ...c, head_sha: etat.sha, branch: etat.branche, dirty: !!etat.dirty };
      }
      const clone = git.cloneDirFor(cfg, repo);
      if (!fs.existsSync(path.join(clone, '.git'))) await git.ensureRepo(cfg, repo, noter);
      const sha = await gitTexte(clone, ['rev-parse', 'HEAD']);
      const branche = await gitTexte(clone, ['rev-parse', '--abbrev-ref', 'HEAD']);
      noter(t('log.verify.as-is-clone', { project: repo.project, ref: branche && branche !== 'HEAD' ? branche : t('log.verify.as-is-detached'), sha: sha.slice(0, 12) }));
      return { ...c, head_sha: sha, branch: branche, workdir: null };
    };

    const preparer = async (champ) => {
      const repos = [];
      if (!ciblesResolues) {
        /* TOUS LES DOSSIERS EN PLACE D'ABORD (cibles en place et positions) : un dossier sale, sans checkout permis
           ou sans clone refuse le run avec les AUTRES, en une liste — pas un refus par relance (controle-en-place.js). */
        const enPlace = [];
        for (const p of JSON.parse(v.positions_json || '[]')) {
          const repo = db.prepare('SELECT * FROM repo WHERE id = ?').get(p.repo_id);
          if (repo) enPlace.push({ repo, workdir: p.workdir || null, checkout_allowed: 1 });
        }
        // Un dépôt pris tel quel n'est pas déplacé : ni propreté ni consentement au checkout à exiger.
        for (const c of cibles.filter((x) => x.mode === 'in_place' && !x.tel_quel)) {
          const repo = db.prepare('SELECT * FROM repo WHERE id = ?').get(c.repo_id);
          const ligne = repo && db.prepare('SELECT * FROM verifier_repo WHERE verifier_id = ? AND repo_id = ?').get(verifier.id, c.repo_id);
          if (ligne) enPlace.push({ repo, workdir: ligne.workdir, checkout_allowed: ligne.checkout_allowed });
        }
        await controleEnPlace.exigerPropres(enPlace, inspecterWorkdir);
        ciblesResolues = [];
        for (const c of cibles) {
          const repo = db.prepare('SELECT * FROM repo WHERE id = ?').get(c.repo_id);
          if (!repo) throw new Error(t('err.verify.repo-gone', { id: c.repo_id }));
          if (c.tel_quel) { ciblesResolues.push(await telQuel(repo, c)); continue; }
          /* `base_sha` est NUL sur une vérification de branche : il n'y a pas de base à
             comparer. Le résoudre quand même donnerait `git rev-parse null`, c'est-à-dire une
             vérification en erreur là où il n'y a rien à faire. */
          ciblesResolues.push({
            ...c,
            base_sha: c.base_sha ? await resoudre(repo, c.base_sha) : null,
            head_sha: await resoudre(repo, c.head_sha, c),
          });
        }
        db.prepare('UPDATE verification SET targets_json = ? WHERE id = ?')
          .run(JSON.stringify(ciblesResolues), verificationId);
        const contexte = await lireContexte(verifier, ciblesResolues.map((c) => c.repo_id));
        if (contexte.length) {
          db.prepare('UPDATE verification SET context_json = ? WHERE id = ?')
            .run(JSON.stringify(contexte), verificationId);
          for (const c of contexte.filter((x) => x.warn)) {
            noter(`⚠ contexte ${c.project} : ${c.raison || `${c.branche}${c.dirty ? ', modifications non commitées' : ''}`}`);
          }
        }
        /* LES DÉPÔTS DU PLAN QUE CE VÉRIFICATEUR NE COUVRE PAS (Git → Vérificateur) : mis sur leur
           ref dans le clone local de l'utilisateur, avec les mêmes garde-fous et la même restauration
           qu'un dépôt in place — les commandes peuvent lire un voisin, et ce voisin doit être sur la
           branche choisie pour le lot, pas sur celle où on l'a laissé. */
        for (const p of JSON.parse(v.positions_json || '[]')) {
          const repo = db.prepare('SELECT * FROM repo WHERE id = ?').get(p.repo_id);
          if (!repo) throw new Error(t('err.verify.repo-gone', { id: p.repo_id }));
          if (!p.workdir) throw new Error(t('err.verify.no-local-clone', { project: repo.project }));
          if (aRestaurer.some((r) => r.workdir === p.workdir)) continue;
          const sha = await resoudre(repo, p.tag ? `refs/tags/${p.tag}^{commit}` : `origin/${p.branch}`, p);
          noter(t('log.verify.position', { project: repo.project, ref: p.tag || p.branch, workdir: p.workdir }));
          aRestaurer.push(await preparerInPlace(repo, { workdir: p.workdir, checkout_allowed: 1 }, sha, noter));
        }
      }
      for (const c of ciblesResolues) {
        const repo = db.prepare('SELECT * FROM repo WHERE id = ?').get(c.repo_id);
        // Tel quel : le même état pour la base et la tête — il ne bouge pas entre les deux.
        if (c.tel_quel && c.workdir) {
          repos.push({ repo_id: repo.id, name: repo.project, dir: c.workdir, sha: c.head_sha, branch: c.branch, mode: 'tel_quel', changed: true, global_seul: !!c.global_seul });
          continue;
        }
        if (c.tel_quel) {
          const dir = await ajouterWorktree(cfg, repo, c.head_sha, noter, { sansFetch: true });
          aNettoyer.push({ clone: git.cloneDirFor(cfg, repo), dir });
          repos.push({ repo_id: repo.id, name: repo.project, dir, sha: c.head_sha, branch: c.branch, mode: 'tel_quel', changed: true, global_seul: !!c.global_seul });
          continue;
        }
        if (c.mode === 'in_place') {
          const ligne = db.prepare('SELECT * FROM verifier_repo WHERE verifier_id = ? AND repo_id = ?')
            .get(verifier.id, c.repo_id);
          if (!ligne) throw new Error(t('err.verify.repo-uncovered', { project: repo.project }));
          // Une seule fois par répertoire : on retient l'état d'AVANT, pas celui du run précédent.
          if (!aRestaurer.some((r) => r.workdir === ligne.workdir)) {
            aRestaurer.push(await preparerInPlace(repo, ligne, c[champ], noter));
          } else {
            // Même précaution qu'au premier passage : ce SHA peut être inconnu du répertoire
            // (le fetch ciblé du base_sha n'a pas rapporté la tête).
            try { await git.run('git', ['fetch', 'origin', c[champ]], { cwd: ligne.workdir }); }
            catch { await git.run('git', ['fetch', 'origin'], { cwd: ligne.workdir }); }
            await git.run('git', ['checkout', '--detach', c[champ]], { cwd: ligne.workdir });
          }
          repos.push({ repo_id: repo.id, name: repo.project, dir: ligne.workdir, sha: c[champ], branch: c.branch, mode: 'in_place', changed: true });
          continue;
        }
        const clone = git.cloneDirFor(cfg, repo);
        const dir = await ajouterWorktree(cfg, repo, c[champ], noter);
        aNettoyer.push({ clone, dir });
        repos.push({ repo_id: repo.id, name: repo.project, dir, sha: c[champ], branch: c.branch, mode: 'worktree', changed: true });
      }
      return repos;
    };

    /* Une seule famille depuis la 2.0 : la liste de commandes. Le `role` ('base' | 'head') ne
       sert plus qu'à préparer les dépôts — il ne change rien à la façon de lancer. */
    /* UN RUN PARTI TOUT SEUL NE VOIT PAS LE VRAI `HOME`. Personne ne l'a lancé en connaissance de
       cause : le code de la branche ne doit trouver ni `~/.ssh`, ni `~/.npmrc`, ni `~/.aws`.
       LE RÉSEAU, LUI, RESTE OUVERT (retiré sur demande explicite, après le lot B) : le couper
       (`unshare`/`sandbox-exec`) coupait aussi la boucle locale — une commande qui vise une base,
       Redis ou un `docker-compose` sur `localhost` échouait alors en run automatique, sans
       échappatoire. Le jeton de session local (lot B) ferme déjà l'API à ce processus ; c'est la
       protection qui reste ici. */
    const homeImpose = politiqueVerif.homeImpose();   // P4 : jetable même à la main, sous la politique
    if (v.automatic || v.isolated_home || homeImpose) {
      homeIsole = fs.mkdtempSync(path.join(ensureDir(path.join(DATA_DIR, 'tmp')), 'verif-home-'));
      noter(t(v.automatic ? 'log.verify.home-isolated' : homeImpose && !v.isolated_home ? 'log.verify.home-isolated-policy' : 'log.verify.home-isolated-manual'));
      politiqueVerif.preparerHome(homeIsole, noter, [...new Set(cibles.map((c) => projetDe(c.repo_id)).filter(Boolean))],
        { automatique: !!v.automatic || (!!v.origine && v.origine !== 'manuel') });
    } else {
      // Un run à la main voit le vrai HOME — dit ici, pour qu'un verdict surprenant se relise avec ça.
      noter(t('log.verify.home-real'));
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
      if (process.platform === 'darwin' && homeIsole) {
        const tmp = path.join(homeIsole, 'tmp');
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
      bac = (reposPrets) => isolation.contexte({ repos: reposPrets, home: homeIsole, verifier, cfg, proxy, reseau });
    }
    const lancer = async (role, reposPrets) => {
      const avant = reprise && reprise[role] ? { ...reprise[role], id: v.reprise_de } : null;
      const r = await lancerCommandes(verifier, commandes, reposPrets, noterCommandes, { home: homeIsole, reprise: avant, bac, envSup });
      traces[role] = {
        shas: r.shas,
        commandes: r.faits.map((f) => ({
          command: f.command, repo: f.repo || null, code: f.code, duration_ms: f.duration_ms || 0,
          output_tail: verify.tronquer(verify.queue(f.output, 40), 4096),
          ...(f.global ? { global: true } : {}), ...(f.reprise_de ? { reprise_de: f.reprise_de } : {}),
        })),
      };
      return r;
    };

    /* Run BASE : il répond à « était-ce déjà rouge avant ? ». Sans lui, un test cassé par
       quelqu'un d'autre serait imputé à cette branche.

       Il est REFAIT à chaque vérification. Un cache par jeu de SHAs a existé — la base ne
       bouge pas pendant qu'on itère, et la refaire coûte des minutes. Mais il pariait sur
       une chose que Mergerie ne peut pas vérifier : que l'ENVIRONNEMENT n'a pas bougé non
       plus. Or il bouge — un service local qu'on redémarre, une migration qu'on applique,
       une dépendance qu'on réinstalle —, et le pari se paie des deux côtés :
         · un rouge de base gardé alors qu'on vient de le corriger hors git bloque la MR sur
           un « base déjà rouge » qui n'est plus vrai ;
         · un vert de base gardé alors que la base est devenue rouge fait imputer à la
           branche un échec qui ne vient pas d'elle — exactement ce que le run base existe
           pour éviter.
       Un run qui coûte deux fois plus longtemps vaut mieux qu'un verdict faux en silence. */
    let base = null;
    /* VÉRIFICATION DE BRANCHE : aucune cible ne porte de merge request. « La base était-elle
       déjà rouge ? » n'a alors pas de sens — sur une branche d'intégration, la branche EST la
       base, et lancer le run base ferait tourner la batterie deux fois pour comparer `develop`
       à `develop`. On le DÉDUIT des cibles plutôt que de le stocker : une colonne « type » se
       désynchronise, une donnée déduite jamais. */
    const surBranches = !cibles.some((c) => c.mr_id);
    if (verifier.run_base && !surBranches) {
      const reposBase = await preparer('base_sha');
      noter('run base…');
      const r = await lancer('base', reposBase);
      if (r.erreur) { noter(`run base : ${r.erreur}`); return finir({ status: 'error', verdict: 'verify_error' }); }
      base = r.run;
    }

    noter('run head…');
    const rh = await lancer('head', await preparer('head_sha'));
    if (rh.erreur) { noter(`run head : ${rh.erreur}`); return finir({ status: 'error', verdict: 'verify_error', base }); }

    /* Sans nom de test, la comparaison des deux sorties est ce qui reste de plus parlant :
       les lignes présentes à la tête et absentes de la base pointent l'échec introduit. */
    if (base && rh.run && rh.run.detail_source === 'command') {
      const echouee = (rh.run.commands || []).find((c) => c.code !== 0);
      const meme = echouee && (base.commands || []).find((c) => c.command === echouee.command);
      if (echouee && meme) rh.run.new_lines = verify.nouvellesLignes(meme.output_tail, echouee.output_tail);
    }

    const { verdict, imputable, causal } = verify.composerVerdict(base, rh.run);
    noter(`verdict : ${verdict}${causal ? '' : ' (non causal — run base désactivé)'}`);
    return finir({ status: 'done', verdict, base, head: rh.run, imputable });
  } catch (e) {
    noter(`échec de la vérification : ${e.message}`);
    return finir({ status: 'error', verdict: 'verify_error' });
  } finally {
    for (const { clone, dir } of aNettoyer) await retirerWorktree(clone, dir, () => {});
    if (homeIsole) { try { fs.rmSync(homeIsole, { recursive: true, force: true }); } catch { /* best-effort */ } }
    if (proxy) await proxy.fermer();
    if (reseau) await reseau.fermer();
    /* Restauration garantie : c'est la promesse du mode in place. Elle passe AVANT tout le
       reste dans l'ordre des priorités — un échec ici est signalé de façon persistante. */
    const echecs = [];
    for (const etat of aRestaurer) {
      const err = await restaurerInPlace(etat, noter);
      if (err) { echecs.push(err); noter(`⚠ ${err}`); }
    }
    if (echecs.length) {
      const texte = echecs.join(' · ').slice(0, 1000);
      db.prepare('UPDATE verification SET restore_error = ? WHERE id = ?').run(texte, verificationId);
      /* B12 — ET ON LE DIT AILLEURS QUE DANS LE RAPPORT. C'est le pire état que l'outil puisse
         laisser : un dossier de l'utilisateur — son vrai dossier de travail, pas un clone —
         resté sur une branche détachée ou avec un stash non rendu. Il n'était visible qu'en
         ouvrant le rapport de cette vérification-là, c'est-à-dire par quelqu'un qui sait déjà
         qu'il y a un problème. Une todo (qui survit à la notification) et une notification
         (qui arrive tout de suite) : les deux, parce que les deux moments comptent. */
      try {
        require('../notes/notes').todoAuto('restore_error', verificationId,
          t('todo.restore-error.title'), texte);
        require('../core/notify').push('restore_error', { verification_id: verificationId, message: texte.slice(0, 200) });
      } catch { /* la restauration a déjà échoué : on ne double pas l'échec */ }
    }
  }
}

/* A26 — LA TRACE QUI PERMET DE DIRE « CE TEST EST INSTABLE ». On garde, par run : le code
   testé (les couples dépôt:sha triés) et le nom des tests rouges. Une ligne à `test` NULL
   marque le run lui-même — sans elle, un run tout vert ne laisserait rien, et on ne saurait
   pas qu'un test rouge ailleurs a été vert ici.

   Seuls les runs qui NOMMENT leurs tests entrent : sans noms, rien à apparier. */
function cleCibles(cibles) {
  return (cibles || [])
    .map((c) => `${c.repo_id}:${String(c.head_sha || c.sha || '').slice(0, 12)}`)
    .filter((x) => !/:$/.test(x))
    .sort()
    .join(',');
}

function noterTestsDuRun(verificationId, head) {
  if (!head || !['tap', 'junit', 'mixte'].includes(head.detail_source)) return 0;
  const v = db.prepare('SELECT verifier_id, targets_json FROM verification WHERE id = ?').get(verificationId);
  if (!v) return 0;
  let cibles = [];
  try { cibles = JSON.parse(v.targets_json || '[]'); } catch { cibles = []; }
  const cle = cleCibles(cibles);
  if (!cle) return 0;
  const now = nowIso();
  const ins = db.prepare('INSERT INTO verify_run_test (verification_id, verifier_id, targets_key, test, created_at) VALUES (?,?,?,?,?)');
  ins.run(verificationId, v.verifier_id || null, cle, null, now);          // le run lui-même
  const noms = [...new Set((head.failed || []).map((f) => f.test).filter(Boolean))].slice(0, 200);
  for (const nom of noms) ins.run(verificationId, v.verifier_id || null, cle, nom, now);
  return noms.length;
}

/* Les tests INSTABLES de ce code-là : rouges à un run, verts à un autre, sans que rien n'ait
   bougé entre les deux. Il faut au moins deux runs nommés sur la même clé — un seul run ne
   prouve rien, et prétendre le contraire ferait douter d'un test qui n'a jamais menti. */
function testsInstables(verificationId) {
  const v = db.prepare('SELECT verifier_id, targets_json FROM verification WHERE id = ?').get(verificationId);
  if (!v) return [];
  let cibles = [];
  try { cibles = JSON.parse(v.targets_json || '[]'); } catch { cibles = []; }
  const cle = cleCibles(cibles);
  if (!cle) return [];
  const runs = db.prepare('SELECT COUNT(*) c FROM verify_run_test WHERE targets_key = ? AND test IS NULL').get(cle).c;
  if (runs < 2) return [];
  return db.prepare(`SELECT test, COUNT(*) n FROM verify_run_test
    WHERE targets_key = ? AND test IS NOT NULL GROUP BY test HAVING n < ?`).all(cle, runs)
    .map((r) => ({ test: r.test, rouge: r.n, runs }));
}

/* ---------------------------------------------------------------- commentaire forge (§5.6) */

/* Le verdict publié sur la merge request, si — et seulement si — le vérificateur le demande.
   Décoché par défaut : écrire chez les autres est une décision, pas un réglage par défaut.
   Le corps porte les FAITS (quels tests, quels commits) ; sans eux, un « ✗ » sur une MR est
   une accusation sans dossier. */
/* LES BLOCS DU COMMENTAIRE, séparés de leur mise en forme. Ici on lit la base (verdict, tests,
   commits) ; `verify.composerCommentaire` les pose dans le gabarit. Cette séparation est ce qui
   permet à la modale de PRÉ-REMPLIR exactement ce que la publication automatique enverrait. */
function blocsCommentaire(v, verifier) {
  const lire = (j) => { try { return j ? JSON.parse(j) : null; } catch { return null; } };
  const cibles = lire(v.targets_json) || [];
  const imputable = lire(v.imputable_json) || [];
  const nom = (verifier && verifier.name) || v.verifier_name;
  /* Sur une vérification de BRANCHE (aucune MR parmi les cibles), rien n'est « cassé par cette
     branche » : la branche EST la base. Le libellé le dit autrement, sinon on accuse un auteur
     qui n'existe pas. */
  const surMr = cibles.some((c) => c.mr_id);
  const verdict = {
    verified_pass: `**${nom}** : ✓ vérifié`,
    verified_fail: surMr
      ? `**${nom}** : ✗ ${imputable.length} test(s) cassé(s) par cette branche`
      : `**${nom}** : ✗ ${imputable.length} test(s) cassé(s)`,
    broken_base: `**${nom}** : ⚠ la base était déjà rouge — rien n'est imputable à cette branche`,
  }[v.verdict] || `**${nom}** : ⚠ vérification en erreur`;

  const tests = [];
  if (imputable.length) {
    tests.push('Tests cassés :');
    for (const f of imputable.slice(0, 20)) tests.push(`- \`${f.test}\`${f.message ? ` — ${f.message}` : ''}`);
    if (imputable.length > 20) tests.push(`- … et ${imputable.length - 20} de plus`);
  }

  /* LES COMMANDES QUI ONT CASSÉ. Quand la sortie nomme les tests (TAP, JUnit), le bloc
     `{tests}` ne dit pas QUELLE commande a échoué — utile quand la liste en compte cinq. Vide
     s'il n'y a rien en échec : le gabarit s'en accommode, la ligne disparaît. */
  const head = lire(v.head_run_json);
  const rates = ((head && head.commands) || []).filter((c) => c.code !== 0);
  const plusieurs = new Set(((head && head.commands) || []).map((c) => c.repo).filter(Boolean)).size > 1;
  const commandes = rates.length
    ? ['Commandes en échec :', ...rates.map((c) => `- ${plusieurs && c.repo ? `${c.repo} › ` : ''}\`${c.command}\` — code de sortie ${c.code}`)].join('\n')
    : '';

  const commits = ['Commits testés :'];
  for (const c of cibles) {
    const repo = db.prepare('SELECT project FROM repo WHERE id = ?').get(c.repo_id);
    commits.push(`- ${(repo && repo.project) || c.repo_id} · ${c.tag ? 'tag ' : ''}\`${c.branch || ''}\` @ \`${String(c.head_sha || '').slice(0, 8)}\``);
  }
  /* CE QUI N'A PAS TOURNÉ CETTE FOIS-CI : une relance « reprise » a repris le vert d'un run précédent, sur ces mêmes
     commits. Qui relit le commentaire doit le savoir — sous les commits testés, que tout gabarit garde. */
  const reprises = ['base', 'head'].flatMap((role) => ((lire(v[`${role}_run_json`]) || {}).commands || [])
    .filter((c) => c.reprise_de).map((c) => `- ${plusieurs && c.repo ? `${c.repo} › ` : ''}\`${c.command}\` — reprise de la vérification #${c.reprise_de}${role === 'base' ? ' (base)' : ''}`));
  if (reprises.length) commits.push('', 'Non relancées (réussies au run précédent, mêmes commits) :', ...reprises);
  /* LES MENTIONS NE PARTENT QUE SI QUELQUE CHOSE CASSE. Écrire `@amady` sur chaque merge
     request vérifiée, y compris pour dire que tout va bien, envoie un mail à quelqu'un pour
     rien — et c'est exactement comme ça qu'un signal utile finit dans un filtre. Vert, donc
     vide : le badge et le commentaire suffisent. */
  const mentions = (v.verdict === 'verified_pass' || !verifier || !verifier.mentions)
    ? ''
    : String(verifier.mentions).trim();

  return {
    verdict, tests: tests.join('\n'), commandes, commits: commits.join('\n'), mentions, verificateur: nom,
  };
}

// Le corps prêt à publier : les blocs, posés dans le gabarit du vérificateur (ou le défaut).
function corpsCommentaire(verificationId, maintenant = new Date()) {
  const v = db.prepare('SELECT * FROM verification WHERE id = ?').get(verificationId);
  if (!v) return null;
  const verifier = db.prepare('SELECT * FROM verifier WHERE id = ?').get(v.verifier_id);
  return verify.composerCommentaire(blocsCommentaire(v, verifier), verifier && verifier.comment_template, maintenant);
}

/* Publie un corps sur les merge requests de la vérification, et GARDE LA TRACE de l'envoi.
   `body` fourni = texte relu et modifié par l'utilisateur ; absent = le corps composé. */
/** @param {number} verificationId @param {any} cfg
 * @param {{ body?: string|null, onLog?: (ligne: string) => void }} [options] */
async function publierCommentaire(verificationId, cfg, { body = null, onLog } = {}) {
  const v = db.prepare('SELECT * FROM verification WHERE id = ?').get(verificationId);
  if (!v) return null;
  const texte = String(body == null ? corpsCommentaire(verificationId) : body).trim();
  if (!texte) throw new Error(t('err.verify.comment-empty'));

  let cibles = [];
  try { cibles = JSON.parse(v.targets_json || '[]'); } catch { cibles = []; }
  const postees = [];
  for (const c of cibles) {
    if (!c.mr_id) continue;
    const mr = db.prepare(`SELECT mr.*, repo.project AS project, repo.forge AS forge
      FROM mr JOIN repo ON repo.id = mr.repo_id WHERE mr.id = ?`).get(c.mr_id);
    if (!mr) continue;
    await forge.clientFor(mr).postMrNote(cfg, mr.project, mr.iid, texte);
    postees.push(`${mr.project}!${mr.iid}`);
  }
  /* La trace n'est posée QUE si quelque chose est parti : marquer « publié » après un échec
     réseau ferait disparaître le bouton sans que personne n'ait rien lu. */
  if (postees.length) {
    db.prepare('UPDATE verification SET comment_posted_at = ?, comment_targets = ? WHERE id = ?')
      .run(new Date().toISOString(), JSON.stringify(postees), verificationId);
    if (onLog) onLog(t('log.verify.commented', { liste: postees.join(', ') }));
  }
  return postees;
}

/* Le verdict publié sur la merge request PAR LE VÉRIFICATEUR LUI-MÊME, si — et seulement si —
   il le demande. Décoché par défaut : écrire chez les autres est une décision. */
async function commenterSurForge(verificationId, cfg, onLog) {
  const v = db.prepare('SELECT * FROM verification WHERE id = ?').get(verificationId);
  if (!v) return null;
  const verifier = db.prepare('SELECT * FROM verifier WHERE id = ?').get(v.verifier_id);
  if (!verifier || !verifier.comment_on_forge) return null;

  const lire = (j) => { try { return j ? JSON.parse(j) : null; } catch { return null; } };
  /* Un seul cas mérite d'écrire chez quelqu'un : la base passait, la branche casse (voir
     `verify.doitCommenterAuto`). On DIT pourquoi on se tait — un silence se lit comme « publié ». */
  if (!verify.doitCommenterAuto(lire(v.base_run_json), lire(v.head_run_json))) {
    if (onLog) onLog(t('log.verify.comment-skipped'));
    return null;
  }
  return publierCommentaire(verificationId, cfg, { onLog });
}

/* B12 — UN VERDICT ROUGE DEVIENT UNE TODO. La notification passe et s'oublie ; le badge de
   la merge request suppose qu'on rouvre Reviews. Entre les deux, rien ne portait « il y a un
   test cassé sur !218 » jusqu'au lendemain matin — et c'est précisément ce qu'on voulait ne
   pas perdre en lançant une vérification.

   UNE TODO PAR MERGE REQUEST, pas par vérification : relancer la même vérification trois fois
   dans l'après-midi doit mettre à jour la même ligne, pas en empiler trois. Et un vert la
   REFERME — cochée, jamais supprimée : « ce qui a été réparé aujourd'hui » se relit dans les
   faites, et une todo qui s'évapore donne l'impression de n'avoir rien fait. */
function todosDuVerdict(verificationId, verdict) {
  const notes = require('../notes/notes');
  const v = db.prepare('SELECT * FROM verification WHERE id = ?').get(verificationId);
  if (!v) return 0;
  let cibles = [];
  try { cibles = JSON.parse(v.targets_json || '[]'); } catch { cibles = []; }
  let n = 0;
  for (const c of cibles) {
    if (!c.mr_id) continue;
    const mr = db.prepare(`SELECT mr.iid, mr.title, repo.project AS project FROM mr
      JOIN repo ON repo.id = mr.repo_id WHERE mr.id = ?`).get(c.mr_id);
    if (!mr) continue;
    const cle = `mr:${c.mr_id}`;
    /* Lancée À LA MAIN (écran Vérification, préparation de Git → Vérificateur, Reviews) : tu es devant
       le verdict, une todo ne ferait que le répéter. Seul un run parti sans toi (découverte, pipeline)
       en pose une — sauf la chaîne d'une session, qui pose déjà la sienne sur la session
       (`chaine_verif`). Un verdict vert referme toujours, d'où qu'il vienne. */
    if (verdict === 'verified_fail' && (v.automatic || v.pipeline_run_id) && !v.chaine_id) {
      notes.todoAuto('verify_fail', cle,
        t('todo.verify-fail.title', { iid: mr.iid, verifier: v.verifier_name || '' }),
        t('todo.verify-fail.note', { project: mr.project, title: String(mr.title || '').slice(0, 80) }));
      n += 1;
    } else if (verdict === 'verified_pass') {
      n += notes.fermerTodoAuto('verify_fail', cle);
    }
  }
  return n;
}

/* LE RAPPORT A ÉTÉ OUVERT : l'échec est vu, la todo qui le rappelait n'a plus d'objet. Cochée, pas
   supprimée — elle reste dans « Faites ». Seulement sur un verdict rouge : c'est le seul qui en pose. */
function todosVues(verificationId) {
  const v = db.prepare('SELECT verdict, targets_json FROM verification WHERE id = ?').get(verificationId);
  if (!v || v.verdict !== 'verified_fail') return 0;
  const notes = require('../notes/notes');
  let cibles = [];
  try { cibles = JSON.parse(v.targets_json || '[]'); } catch { cibles = []; }
  return cibles.filter((c) => c.mr_id).reduce((n, c) => n + notes.fermerTodoAuto('verify_fail', `mr:${c.mr_id}`), 0);
}

/* B10 — ET LE VERDICT REMONTE VERS JIRA. Le commentaire sur la merge request s'adresse à qui
   relit le code ; le ticket, lui, est lu par la QA, le chef de projet, le support — ceux qui
   demandent « c'est testé ? » sans jamais ouvrir la forge. Jusqu'ici `jira.js` ne connaissait
   ni verdict ni vérification : la réponse se recopiait à la main.

   TROIS GARDES, et chacune évite d'écrire chez quelqu'un pour rien :
     — opt-in global (`verify_jira_comment`), décoché par défaut ;
     — la MÊME règle que le commentaire de forge (`doitCommenterAuto`) : la base passait, la
       branche casse. Une base déjà rouge n'est pas de notre fait, et un vert n'apprend rien
       à un ticket ;
     — une clé par ticket, dédoublonnée : un lot de cinq merge requests d'un même ticket ne
       doit pas y écrire cinq fois la même phrase.

   Best-effort de bout en bout : un Jira injoignable ne remet pas en cause un verdict acquis. */
async function commenterSurJira(verificationId, cfg, onLog) {
  if (!cfg || String(cfg.verify_jira_comment || '') !== '1') return [];
  const jira = require('../integrations/jira');
  if (!jira.isConfigured(cfg)) return [];
  const v = db.prepare('SELECT * FROM verification WHERE id = ?').get(verificationId);
  if (!v) return [];
  const lire = (j) => { try { return j ? JSON.parse(j) : null; } catch { return null; } };
  const tete = lire(v.head_run_json);
  if (!verify.doitCommenterAuto(lire(v.base_run_json), tete)) return [];

  let cibles = [];
  try { cibles = JSON.parse(v.targets_json || '[]'); } catch { cibles = []; }
  const faites = new Set();
  const ecrites = [];
  for (const c of cibles) {
    if (!c.mr_id) continue;
    const mr = db.prepare(`SELECT mr.*, repo.project AS project FROM mr
      JOIN repo ON repo.id = mr.repo_id WHERE mr.id = ?`).get(c.mr_id);
    if (!mr) continue;
    const cle = mr.ticket_jira_key || jira.ticketKey(mr.title, mr.source_branch);
    if (!cle || faites.has(cle)) continue;
    faites.add(cle);
    const texte = t('jira.verify.body', {
      verifier: v.verifier_name || '', iid: mr.iid, project: mr.project,
      n: ((tete && tete.failed) || []).length,
    });
    try { await jira.addComment(cfg, cle, texte); ecrites.push(cle); }
    catch (e) { if (onLog) onLog(t('log.verify.jira-failed', { key: cle, message: e.message })); }
  }
  if (ecrites.length && onLog) onLog(t('log.verify.jira-commented', { liste: ecrites.join(', ') }));
  return ecrites;
}

module.exports = {
  WORKTREES_DIR, cheminWorktree, executerVerification, commenterSurForge, commenterSurJira, todosDuVerdict, todosVues, noterTestsDuRun, testsInstables,
  corpsCommentaire, publierCommentaire, blocsCommentaire,
  lancerCommandes, detailDesTests, envVerifier, ajouterWorktree, retirerWorktree, gcWorktrees,
  inspecterWorkdir, preparerInPlace, preparerBrancheEnPlace, restaurerInPlace, lireContexte,
  envMinimal,
};
