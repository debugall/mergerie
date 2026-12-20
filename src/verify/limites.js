'use strict';
// @ts-check
/* LES LIMITES D'UN RUN DE VÉRIFICATEUR (secu_action_plan.md, P4, point 8) — seulement si la politique les pose
 * (`verificateurs.limites`), absentes par défaut.
 *
 *   — MÉMOIRE RÉELLEMENT UTILISÉE, jamais `ulimit -v` : Java et Node réservent beaucoup de mémoire virtuelle sans
 *     la consommer, et casseraient. Linux : un cgroup par run (`systemd-run --user --scope`) ; sans session
 *     utilisateur systemd (WSL, conteneur, serveur sans `loginctl enable-linger`), refus. macOS n'a pas de limite
 *     fiable : la taille résidente de l'arbre est SURVEILLÉE — un seul `ps` pour tout l'arbre, toutes les 3 s (les
 *     rafales de processus sont lentes sur macOS), l'arbre tué au dépassement. C'est dit.
 *   — PROCESSUS : un plafond large, pour ne pas casser les runners parallèles (workers jest, forks Maven).
 *   — FICHIER : la taille d'un fichier écrit (`ulimit -f`, en blocs de 512 octets).
 *   — SORTIE : bornée sur ce qui est lu (`verifyrun.lancerUne`), pas sur le journal déjà tronqué. */
const { execFile, spawnSync } = require('node:child_process');
const politique = require('../core/politique');
const { t } = require('../core/i18n');

/** Les limites en vigueur, ou `null`. */
function enVigueur() {
  const l = politique.parametre('verificateurs', 'limites');
  return l && Object.keys(l).length ? l : null;
}

let systemdCache = null;
const systemdDispo = () => {
  if (systemdCache === null) {
    const r = spawnSync('systemd-run', ['--user', '--scope', '--quiet', '/bin/true'], { stdio: 'ignore', timeout: 10000 });
    systemdCache = !r.error && r.status === 0;
  }
  return systemdCache;
};

/** Refuse le run si une limite exigée ne peut pas être tenue sur ce poste. */
function exigerPossibles(lim = enVigueur()) {
  if (!lim || process.platform !== 'linux') return;
  if ((lim.memoire_mo || lim.processus) && !systemdDispo()) {
    throw Object.assign(new Error(t('err.politique.limites-systemd')), { code: 'POLITIQUE', status: 403 });
  }
}

/** Ajoute ce qui pose les limites autour d'un programme. */
function envelopper(programme, args, lim = enVigueur()) {
  if (!lim) return { programme, args };
  let p = programme; let a = args;
  if (lim.fichier_mo) {
    a = ['-c', `ulimit -f ${Math.max(1, Math.round(lim.fichier_mo * 2048))} && exec "$@"`, 'sh', p, ...a];
    p = '/bin/sh';
  }
  if (process.platform === 'linux' && (lim.memoire_mo || lim.processus)) {
    const props = [];
    if (lim.memoire_mo) props.push('-p', `MemoryMax=${lim.memoire_mo}M`, '-p', 'MemorySwapMax=0');
    if (lim.processus) props.push('-p', `TasksMax=${lim.processus}`);
    a = ['--user', '--scope', '--quiet', ...props, '--', p, ...a];
    p = 'systemd-run';
  }
  return { programme: p, args: a };
}

/* L'arbre d'un processus dans la sortie de `ps -A -o pid=,ppid=,rss=` : taille résidente (Ko) et nombre. */
function mesurer(sortie, racine) {
  const enfants = new Map();
  const rss = new Map();
  for (const l of String(sortie).split('\n')) {
    const [pid, ppid, r] = l.trim().split(/\s+/).map(Number);
    if (!pid) continue;
    rss.set(pid, r || 0);
    if (!enfants.has(ppid)) enfants.set(ppid, []);
    enfants.get(ppid).push(pid);
  }
  let ko = 0; let n = 0;
  const pile = [racine];
  const vus = new Set();
  while (pile.length) {
    const p = pile.pop();
    if (vus.has(p) || !rss.has(p)) continue;
    vus.add(p);
    ko += rss.get(p); n += 1;
    pile.push(...(enfants.get(p) || []));
  }
  return { ko, n };
}

/**
 * Surveille un arbre (macOS, et le nombre de processus partout où le cgroup n'est pas là). Rend l'arrêt.
 * @param {number} pid @param {(quoi: 'memoire'|'processus') => void} depasse
 */
function surveiller(pid, depasse, lim = enVigueur(), periodeMs = 3000) {
  if (!lim || !pid || process.platform === 'linux' || (!lim.memoire_mo && !lim.processus)) return () => {};
  let fini = false;
  const tour = () => execFile('ps', ['-A', '-o', 'pid=,ppid=,rss='], { maxBuffer: 16 * 1024 * 1024 }, (err, sortie) => {
    if (fini || err) return;
    const { ko, n } = mesurer(sortie, pid);
    if (lim.memoire_mo && ko > lim.memoire_mo * 1024) { fini = true; depasse('memoire'); } else if (lim.processus && n > lim.processus) { fini = true; depasse('processus'); }
  });
  const id = setInterval(tour, periodeMs);
  return () => { fini = true; clearInterval(id); };
}

module.exports = { enVigueur, exigerPossibles, envelopper, surveiller, mesurer, systemdDispo };
