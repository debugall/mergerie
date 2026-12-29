'use strict';
/* LE CHARGEUR. Il découvre les plugins (`plugins/` du dépôt, puis `<dataDir>/plugins/`), lit
   leurs manifestes, tient leur état (activé ou non, version, erreur) en base, et les active
   ou les désactive À CHAUD — sans redémarrer Mergerie.

   Deux chemins, UNE API : un plugin embarqué tourne dans le processus du serveur, un plugin
   tiers dans un worker_thread où le ctx lui parvient par RPC (`hote-worker.js`). Le ctx est
   construit par `contexte.js` dans les deux cas, depuis les mêmes permissions ; le worker
   n'ajoute qu'une frontière, jamais une primitive.

   Désactiver = `deactivate()` du plugin, puis tout ce qu'il avait posé est retiré :
   abonnements au bus, tâches périodiques, routes, déclarations d'écran, dictionnaires,
   services. Ses tables restent. Réactiver refait `activate(ctx)`. Un plugin qui lève au
   `activate()` est marqué « en erreur », avec le message ; le serveur démarre quand même.

   `requires` : un plugin dont une dépendance est inactive s'affiche inactif, avec la raison,
   et n'est pas chargé. */
const fs = require('fs');
const path = require('path');
const jobsPlugins = require('./jobs-plugins');

const manifesteMod = require(path.join(__dirname, '..', '..', 'sdk', 'lib', 'manifeste.js'));
const dbplugin = require(path.join(__dirname, '..', '..', 'sdk', 'lib', 'dbplugin.js'));
const { creerContexte, retirerDicts, connaitreLesPlugins } = require('./contexte');
const registre = require('./registre');
const horloge = require('./horloge');
const events = require('../core/events');
const garde = require('./garde-require');
const pageplugins = require('./pageplugins');
const politique = require('../core/politique');
const i18n = require('../core/i18n');

const RACINE = path.join(__dirname, '..', '..');
/* Le dossier des plugins embarqués : celui du dépôt — ou, pour les tests d'extériorité, un autre
   (`MERGERIE_BUILTIN_PLUGINS_DIR`, par exemple un dossier vide : le plugin embarqué est alors
   installé comme un tiers, et doit se comporter pareil). */
const EMBARQUES = process.env.MERGERIE_BUILTIN_PLUGINS_DIR ? path.resolve(process.env.MERGERIE_BUILTIN_PLUGINS_DIR) : path.join(RACINE, 'plugins');

/** @type {Map<string, any>} nom → fiche { manifeste, dir, origin, erreurs, enabled, actif, error, instance, ctx, sortie, hote }  */
const fiches = new Map();
let journal = (m) => console.log(m);
let dossierUtilisateur = null;

const db = () => require('../db');

function lireEtat(nom) { return db().prepare('SELECT * FROM plugin_state WHERE name = ?').get(nom) || null; }
function ecrireEtat(nom, patch) {
  const cur = lireEtat(nom) || { name: nom, enabled: 0, version: '', origin: 'user', error: null };
  const next = { ...cur, ...patch, updated_at: new Date().toISOString() };
  db().prepare(`INSERT INTO plugin_state (name, enabled, version, origin, error, updated_at) VALUES (@name, @enabled, @version, @origin, @error, @updated_at)
    ON CONFLICT(name) DO UPDATE SET enabled = @enabled, version = @version, origin = @origin, error = @error, updated_at = @updated_at`)
    .run({ name: nom, enabled: next.enabled ? 1 : 0, version: String(next.version || ''), origin: next.origin || 'user', error: next.error || null, updated_at: next.updated_at });
}

/** D'où le plugin a été installé — ce que « Mettre à jour » rejoue. `null` : inconnu (installé avant que l'adresse soit gardée). */
function lireSource(nom) {
  const e = lireEtat(nom);
  try { const v = e && e.source ? JSON.parse(e.source) : null; return v && (v.url || v.path) ? v : null; } catch { return null; }
}
function ecrireSource(nom, source) {
  if (!lireEtat(nom)) ecrireEtat(nom, {});
  db().prepare('UPDATE plugin_state SET source = ? WHERE name = ?').run(source ? JSON.stringify(source) : null, nom);
}

/** Le dossier des plugins de l'utilisateur, sous le dossier de données. */
function dossierUser() {
  if (dossierUtilisateur) return dossierUtilisateur;
  const { DATA_DIR } = require('../core/paths');
  dossierUtilisateur = path.join(DATA_DIR, 'plugins');
  return dossierUtilisateur;
}

/* ---------- Découverte ---------- */
function scanner(dir, origin) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((e) => ({ ...manifesteMod.lire(path.join(dir, e.name)), origin, dossierNom: e.name }));
}

/** (Re)lit les dossiers. Un plugin déjà actif dont la version a changé est signalé (`updateAvailable`). */
/* LA POLITIQUE DE L'ORGANISATION COUPE LES PLUGINS (secu_action_plan.md, P3.1) : ni découverte, ni activation, ni
   worker. Rien n'est effacé — `plugin_state` et les tables des plugins restent, pour que le retrait de la
   politique rende l'état d'avant. */
function exigerPluginsPermis() {
  if (!politique.pluginsCoupes()) return;
  politique.signalerRefus('plugins');
  throw Object.assign(new Error(i18n.t('err.plugins.politique')), { status: 403, code: 'POLITIQUE_PLUGINS' });
}
function decouvrir() {
  if (politique.pluginsCoupes()) return [];
  const trouves = [...scanner(EMBARQUES, 'builtin'), ...scanner(dossierUser(), 'user')];
  const vus = new Set();
  for (const tv of trouves) {
    const nom = (tv.manifeste && tv.manifeste.name) || tv.dossierNom;
    if (vus.has(nom)) { journal(i18n.t('log.plugins.doublon', { nom, dir: fiches.get(nom).dir })); continue; }
    vus.add(nom);
    if (tv.manifeste && tv.manifeste.name && tv.manifeste.name !== tv.dossierNom) tv.erreurs.push(i18n.t('err.plugins.nom-dossier', { dossier: tv.dossierNom, plugin: tv.manifeste.name }));
    const existante = fiches.get(nom);
    const fiche = existante || { nom, actif: false, instance: null, ctx: null, sortie: null, hote: null, error: null };
    fiche.manifeste = tv.manifeste; fiche.dir = tv.dir; fiche.origin = tv.origin; fiche.erreurs = tv.erreurs; fiche.valide = tv.ok;
    const enClair = (tv.secretsEnClair || []).join(', ');
    if (enClair && enClair !== fiche.secretsSignales) journal(i18n.t('log.plugins.secret-clair', { nom, enClair }));
    fiche.secretsSignales = enClair; fiche.secretsEnClair = tv.secretsEnClair || [];
    const etat = lireEtat(nom);
    if (!etat) {
      // Un embarqué est activé d'office SEULEMENT s'il le dit (`enabledByDefault: true`) ; sinon, comme un tiers, il attend qu'on l'active.
      // Les embarqués du dépôt sont tous désactivés sur une première installation ; un poste qui monte de version garde ses plugins
      // sortis du cœur (Docker, Jenkins, Liens) grâce à l'état que `db/schema/18-plugins.js` pose avant ce passage.
      const dOffice = tv.origin === 'builtin' && !!(tv.manifeste && tv.manifeste.enabledByDefault === true);
      ecrireEtat(nom, { enabled: dOffice ? 1 : 0, version: (tv.manifeste && tv.manifeste.version) || '', origin: tv.origin });
    }
    const e = lireEtat(nom);
    fiche.enabled = !!e.enabled;
    fiche.versionEnregistree = e.version || '';
    fiche.updateAvailable = !!(fiche.actif && tv.manifeste && tv.manifeste.version !== fiche.versionActive);
    if (!existante) fiches.set(nom, fiche);
  }
  for (const [nom, f] of [...fiches]) if (!vus.has(nom)) { if (f.actif) desactiver(nom, { raison: 'dossier disparu' }); fiches.delete(nom); }
  return liste();
}

/* ---------- Activation ---------- */
function dependancesManquantes(f) {
  const req = Array.isArray(f.manifeste && f.manifeste.requires) ? f.manifeste.requires : [];
  return req.filter((r) => { const d = fiches.get(r); return !d || !d.actif; });
}

/* R7 : chaque tentative d'activation, réussie, refusée ou en erreur, va sur le bus (`plugin.activation`, audité sous
   politique). */
async function activer(nom, o = {}) {
  require('../core/politique').aJour();   // revue n°2 (P0.5)
  let f;
  try { f = await activerBrut(nom, o); } catch (e) {
    events.emit('plugin.activation', { nom, resultat: 'refuse', erreur: String((e && e.message) || e).slice(0, 200) }).catch(() => {});
    throw e;
  }
  events.emit('plugin.activation', { nom, version: f && f.manifeste ? f.manifeste.version : null, origine: f ? f.origin : null,
    resultat: f && f.actif ? 'actif' : 'erreur', erreur: f && !f.actif ? f.error || null : null }).catch(() => {});
  return f;
}
async function activerBrut(nom, { persister = true } = {}) {
  exigerPluginsPermis();
  const f = fiches.get(nom);
  if (!f) throw Object.assign(new Error(`plugin inconnu : ${nom}`), { status: 404 });
  if (f.actif) return f;
  if (!f.valide) { f.error = f.erreurs.join(' ; '); if (persister) ecrireEtat(nom, { enabled: 1, error: f.error }); f.enabled = true; return f; }
  const manquantes = dependancesManquantes(f);
  if (manquantes.length) {
    f.error = i18n.t('err.plugins.depend', { noms: manquantes.join(', ') }); f.attendDependance = true;
    if (persister) ecrireEtat(nom, { enabled: 1, error: f.error });
    f.enabled = true;
    return f;
  }
  garde.surveiller(f.dir);
  const sortie = {};
  const log = (m) => journal(`[${nom}] ${m}`);
  try {
    if (f.origin === 'builtin') {
      const ctx = creerContexte(f.manifeste, { log, sortie });
      // Un plugin rechargé après désactivation repart d'un module frais : son état précédent s'en va avec lui.
      const principal = path.join(f.dir, f.manifeste.main);
      for (const k of Object.keys(require.cache)) if (k.startsWith(f.dir + path.sep)) delete require.cache[k];
      const instance = require(principal);
      if (typeof instance.activate !== 'function') throw new Error('index.js n’exporte pas activate(ctx)');
      await avecDelai(instance.activate(ctx), 10_000, i18n.t('err.plugins.activate-delai', { nom, s: 10 }));
      f.instance = instance; f.ctx = ctx; f.sortie = sortie; f.hote = null;
    } else {
      const { HoteWorker } = require('./hote-worker');
      const hote = new HoteWorker(f, { log, sortie });
      await hote.activer();
      f.instance = null; f.ctx = hote.ctx; f.sortie = sortie; f.hote = hote;
    }
    /* Une politique arrivée PENDANT l'activation (son `arreter()` n'a pas vu ce plugin, encore inactif) : on défait
       au lieu de le marquer actif. L'état persisté reste celui d'avant — rien n'est effacé. */
    if (politique.pluginsCoupes()) {
      try {
        if (f.hote) await avecDelai(f.hote.desactiver(), 5_000, i18n.t('err.plugins.deactivate-delai'));
        else if (f.instance && typeof f.instance.deactivate === 'function') await avecDelai(f.instance.deactivate(), 5_000, i18n.t('err.plugins.deactivate-delai'));
      } catch (e) { log(`deactivate : ${e.message}`); }
      nettoyer(nom, f);
      f.actif = false;
      log(i18n.t('log.plugins.activation-annulee'));
      return f;
    }
    f.actif = true; f.error = null; f.attendDependance = false; f.versionActive = f.manifeste.version; f.updateAvailable = false;
    if (persister) ecrireEtat(nom, { enabled: 1, version: f.manifeste.version, error: null, origin: f.origin });
    f.enabled = true;
    log(i18n.t('log.plugins.active', { version: f.manifeste.version, origine: f.origin === 'builtin' ? i18n.t('log.plugins.embarque') : 'worker' }));
    for (const [autre, g] of fiches) if (!g.actif && g.enabled && g.valide && !dependancesManquantes(g).length && g.error && g.attendDependance) await activer(autre, { persister }).catch(() => {});
  } catch (e) {
    f.error = (e && e.message) || String(e);
    nettoyer(nom, f);
    if (persister) ecrireEtat(nom, { enabled: 1, error: f.error });
    f.enabled = true; f.actif = false;
    log(`en erreur : ${f.error}`);
  }
  return f;
}

function avecDelai(promesse, ms, message) {
  return new Promise((resolve, reject) => {
    const minuteur = setTimeout(() => reject(new Error(message)), ms);
    Promise.resolve(promesse).then((v) => { clearTimeout(minuteur); resolve(v); }, (e) => { clearTimeout(minuteur); reject(e); });
  });
}

/** Retire tout ce qu'un plugin a posé. Les tables restent. */
function nettoyer(nom, f) {
  events.offAll(nom);
  horloge.arreterTout(nom);
  registre.oublier(nom);
  jobsPlugins.oublier(nom);
  retirerDicts(nom);
  if (f.hote) { try { f.hote.terminer(); } catch { /* déjà parti */ } }
  f.hote = null; f.instance = null; f.ctx = null; f.sortie = null;
  for (const k of Object.keys(require.cache)) if (f.dir && k.startsWith(f.dir + path.sep)) delete require.cache[k];
}

async function desactiver(nom, { persister = true, raison = '' } = {}) {
  const f = fiches.get(nom);
  if (!f) throw Object.assign(new Error(`plugin inconnu : ${nom}`), { status: 404 });
  if (f.actif) {
    try {
      if (f.hote) await avecDelai(f.hote.desactiver(), 5_000, i18n.t('err.plugins.deactivate-delai'));
      else if (f.instance && typeof f.instance.deactivate === 'function') await avecDelai(f.instance.deactivate(), 5_000, i18n.t('err.plugins.deactivate-delai'));
    } catch (e) { journal(`[${nom}] deactivate : ${e.message}`); }
  }
  nettoyer(nom, f);
  f.actif = false; f.error = null;
  if (persister) ecrireEtat(nom, { enabled: 0, error: null });
  f.enabled = false;
  journal(`[${nom}] ${i18n.t('log.plugins.desactive')}${raison ? ` (${raison})` : ''}`);
  // Ceux qui en dépendent s'arrêtent, et le disent.
  for (const [autre, g] of fiches) {
    if (g.actif && Array.isArray(g.manifeste && g.manifeste.requires) && g.manifeste.requires.includes(nom)) {
      await desactiver(autre, { persister: false, raison: i18n.t('log.plugins.raison-depend', { nom }) });
      g.enabled = true; g.error = i18n.t('err.plugins.depend', { noms: nom }); g.attendDependance = true;
    }
  }
  return f;
}

/* LE DÉMARRAGE EN COURS, que la page attend (`pret`). Le serveur écoute AVANT que ses plugins soient activés : une page
   servie dans cet intervalle n'a ni leurs onglets ni leurs scripts — c'est ce qu'on voyait au premier rechargement après la
   mise à jour d'un plugin sous `npm run dev` (`--watch` redémarre le serveur quand les fichiers du plugin changent), et il
   fallait recharger une seconde fois. */
let demarrage = null;
function demarrer(opts) {
  const p = demarrerPlugins(opts);
  demarrage = p;
  p.then(() => { if (demarrage === p) demarrage = null; }, () => { if (demarrage === p) demarrage = null; });
  return p;
}
/** Rend la main quand le démarrage des plugins est fini (tout de suite s'il n'y en a pas en cours), au plus tard après `ms`. */
function pret(ms = 10_000) {
  if (!demarrage) return Promise.resolve();
  return new Promise((resolve) => {
    const minuteur = setTimeout(resolve, ms);
    demarrage.then(() => { clearTimeout(minuteur); resolve(); }, () => { clearTimeout(minuteur); resolve(); });
  });
}

/** Au démarrage : découverte, puis activation de ce qui est activé — dans l'ordre des dépendances. */
async function demarrerPlugins({ log } = {}) {
  if (log) journal = log;
  // Coupés : une liste vide, jamais une exception — `app.ready` part à la suite de cette promesse.
  if (politique.pluginsCoupes()) return [];
  decouvrir();
  const aActiver = [...fiches.values()].filter((f) => f.enabled);
  const faits = new Set();
  let tour = 0;
  while (faits.size < aActiver.length && tour < 10) {
    tour += 1;
    for (const f of aActiver) {
      if (faits.has(f.nom)) continue;
      const req = Array.isArray(f.manifeste && f.manifeste.requires) ? f.manifeste.requires : [];
      if (req.every((r) => faits.has(r) || !aActiver.some((g) => g.nom === r))) { await activer(f.nom, { persister: false }); faits.add(f.nom); }
    }
  }
  horloge.demarrer({ demo: process.env.MERGERIE_DEMO === '1' });
  return liste();
}

/** À l'arrêt : deactivate() partout, sans toucher à l'état persisté. */
async function arreter() {
  // Un démarrage en cours finit d'abord : sinon un plugin activé après ce parcours resterait actif.
  await pret();
  for (const [nom, f] of fiches) if (f.actif) await desactiver(nom, { persister: false, raison: i18n.t('log.plugins.raison-arret') }).catch(() => {});
  horloge.arreter();
}

/* ---------- Installation ---------- */
function copierDossier(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.git') continue;
    const s = path.join(src, e.name); const d = path.join(dst, e.name);
    if (e.isDirectory()) copierDossier(s, d); else fs.copyFileSync(s, d);
  }
}

/** Installe depuis un dossier local : manifeste vérifié AVANT copie. Désactivé par défaut. */
function installerDepuisDossier(source, { memoriser = true } = {}) {
  exigerPluginsPermis();
  const src = path.resolve(String(source || ''));
  if (!src || !fs.existsSync(src) || !fs.statSync(src).isDirectory()) throw Object.assign(new Error('dossier introuvable'), { status: 400 });
  const lu = manifesteMod.lire(src);
  if (!lu.ok) throw Object.assign(new Error(i18n.t('err.plugins.refuse', { erreurs: lu.erreurs.join(' ; ') })), { status: 400 });
  const nom = lu.manifeste.name;
  if (fiches.has(nom) && fiches.get(nom).origin === 'builtin') throw Object.assign(new Error(i18n.t('err.plugins.embarque', { nom })), { status: 409 });
  const dst = path.join(dossierUser(), nom);
  if (path.resolve(src) === path.resolve(dst)) { decouvrir(); return fiches.get(nom); }
  const existait = fs.existsSync(dst);
  if (existait) {
    if (fiches.get(nom) && fiches.get(nom).actif) throw Object.assign(new Error(i18n.t('err.plugins.actif', { nom })), { status: 409 });
    fs.rmSync(dst, { recursive: true, force: true });
  }
  copierDossier(src, dst);
  decouvrir();
  if (memoriser) ecrireSource(nom, { path: src });
  return fiches.get(nom);
}

/** Clone SANS shell dans un dossier temporaire ; rend la racine du plugin (à la racine du dépôt, ou dans un sous-dossier `plugin/`) et de quoi nettoyer. */
async function cloner(url, ref) {
  const u = String(url || '').trim();
  if (!/^(https?:\/\/|git@|ssh:\/\/|file:\/\/|\/)/.test(u)) throw Object.assign(new Error('adresse git attendue (https://, ssh://, git@ ou chemin local)'), { status: 400 });
  const os = require('os');
  const git = require('../git/git');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mergerie-plugin-'));
  const nettoyer = () => fs.rmSync(tmp, { recursive: true, force: true });
  try {
    const args = ['clone', '--depth', '1', '--no-local', '--', u, tmp];
    if (ref) args.splice(1, 0, '--branch', String(ref));
    await git.run('git', args, { cwd: os.tmpdir() });
    return { racine: fs.existsSync(path.join(tmp, 'plugin.json')) ? tmp : path.join(tmp, 'plugin'), nettoyer, url: u, ref: ref ? String(ref) : '' };
  } catch (e) { nettoyer(); throw e; }
}

/** Installe depuis une URL git : clone, manifeste vérifié, puis copie. L'adresse est gardée pour « Mettre à jour ». */
async function installerDepuisGit(url, ref) {
  exigerPluginsPermis();
  const c = await cloner(url, ref);
  try {
    const f = installerDepuisDossier(c.racine, { memoriser: false });
    ecrireSource(f.nom, { url: c.url, ref: c.ref });
    return f;
  } finally { c.nettoyer(); }
}

/** METTRE À JOUR : rejoue l'installation depuis la même source — clone d'abord (un échec réseau laisse le plugin intact), puis désactive, remplace le dossier,
    réactive s'il l'était. Données, réglages et secrets ne bougent pas ; les migrations du plugin en attente se jouent à l'activation. */
async function mettreAJour(nom) {
  exigerPluginsPermis();
  const f = fiches.get(nom);
  if (!f) throw Object.assign(new Error(`plugin inconnu : ${nom}`), { status: 404 });
  if (f.origin === 'builtin') throw Object.assign(new Error(i18n.t('err.plugins.maj-embarque')), { status: 409 });
  const source = lireSource(nom);
  if (!source) throw Object.assign(new Error(i18n.t('err.plugins.source-inconnue')), { status: 409 });
  const avant = (f.manifeste && f.manifeste.version) || '';
  const etaitActif = !!f.actif;
  const voulaitEtreActif = etaitActif || !!(lireEtat(nom) && lireEtat(nom).enabled);
  const c = source.url ? await cloner(source.url, source.ref) : { racine: source.path, nettoyer: () => {} };
  try {
    const lu = manifesteMod.lire(c.racine);
    if (!lu.ok) throw Object.assign(new Error(i18n.t('err.plugins.maj-refusee', { erreurs: lu.erreurs.join(' ; ') })), { status: 400 });
    if (lu.manifeste.name !== nom) throw Object.assign(new Error(`la source est le plugin « ${lu.manifeste.name} », pas « ${nom} »`), { status: 400 });
    if (etaitActif) await desactiver(nom, { persister: false, raison: i18n.t('log.plugins.raison-maj') });
    installerDepuisDossier(c.racine, { memoriser: false });
    if (voulaitEtreActif) await activer(nom);
  } finally { c.nettoyer(); }
  const g = fiches.get(nom);
  return { fiche: g, from: avant, to: (g.manifeste && g.manifeste.version) || '', wasActive: etaitActif };
}

/** Désinstalle un plugin utilisateur. `garderDonnees` : ses tables, réglages et secrets restent. */
async function desinstaller(nom, { garderDonnees = true } = {}) {
  const f = fiches.get(nom);
  if (!f) throw Object.assign(new Error(`plugin inconnu : ${nom}`), { status: 404 });
  if (f.origin === 'builtin') throw Object.assign(new Error(i18n.t('err.plugins.desinstaller-embarque')), { status: 409 });
  if (f.actif) await desactiver(nom);
  fs.rmSync(f.dir, { recursive: true, force: true });
  fiches.delete(nom);
  const d = db();
  d.prepare('DELETE FROM plugin_state WHERE name = ?').run(nom);
  if (!garderDonnees) {
    /* Les tables de CE plugin : celles dont il est le propriétaire (préfixe le plus long). Un `LIKE 'plugin_a_%'` emporterait aussi
       celles de `a-b` — le « _ » y est un joker, et `plugin_a_` est le début de `plugin_a_b_` —, donc les données d'un autre plugin. */
    const connus = [...fiches.keys(), nom];
    for (const tb of d.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()) {
      if (dbplugin.proprietaire(tb.name, connus) === nom) d.exec(`DROP TABLE IF EXISTS "${tb.name.replace(/"/g, '""')}"`);
    }
    d.prepare('DELETE FROM plugin_setting WHERE plugin = ?').run(nom);
    try { require('../data/coffre').magasinPlugins.delPlugin(nom); } catch { /* coffre verrouillé : ses secrets restent chiffrés */ }
    d.prepare('DELETE FROM plugin_migration WHERE plugin = ?').run(nom);
    require('./donnees').effacer(nom);
  }
  return { ok: true, dataKept: garderDonnees };
}

/* ---------- Lecture ---------- */
function fiche(nom) { return fiches.get(nom) || null; }
// Le garde SQL départage les préfixes qui se chevauchent : il lui faut les noms de TOUS les plugins connus, actifs ou non.
connaitreLesPlugins(() => [...fiches.keys()]);
function liste() {
  return [...fiches.values()].map((f) => {
    const m = f.manifeste || {};
    const d = f.actif ? registre.declarations(f.nom) : null;
    return {
      name: f.nom, displayName: m.displayName || f.nom, description: m.description || '', version: m.version || '', apiVersion: m.apiVersion || '',
      author: m.author || '', homepage: m.homepage || '', license: m.license || '',
      origin: f.origin, dir: f.dir, builtin: f.origin === 'builtin',
      enabled: !!f.enabled, active: !!f.actif,
      state: f.actif ? 'active' : (!f.valide ? 'incompatible' : (f.error ? 'error' : (f.enabled ? 'error' : 'inactive'))),
      error: f.error || (f.valide ? null : f.erreurs.join(' ; ')),
      errors: f.erreurs || [],
      clearSecrets: f.secretsEnClair || [],
      requires: Array.isArray(m.requires) ? m.requires : [],
      missing: f.valide ? dependancesManquantes(f) : [],
      permissions: manifesteMod.permissionsDe(m),
      events: { listens: f.actif ? events.ecoutesPar(f.nom) : (m.events && m.events.listens) || [], emits: (m.events && m.events.emits) || [] },
      settingsSchema: m.settingsSchema || null,
      updateAvailable: !!f.updateAvailable,
      ui: d ? { tabs: d.tabs.map((o) => o.id), settingsTabs: d.settingsTabs.map((o) => o.id), actions: d.actions.length, decorators: d.decorators.length } : null,
      schedules: f.actif ? horloge.tachesDe(f.nom).length : 0,
      source: f.origin === 'builtin' ? null : lireSource(f.nom),
      canUpdate: f.origin !== 'builtin' && !!lireSource(f.nom),
    };
  });
}

/** Les plugins actifs, pour l'assemblage de page. */
function actifsPourPage() {
  return [...fiches.values()].filter((f) => f.actif).map((f) => ({ manifeste: f.manifeste, dir: f.dir, declarations: registre.declarations(f.nom) }));
}

/** Le dispatch HTTP d'un plugin actif : ses routes, à plat. `null` si inactif. */
function routesDe(nom) {
  const f = fiches.get(nom);
  if (!f || !f.actif || !f.sortie) return null;
  /* `source` : l'objet de sortie de l'activation COURANTE. Il change à chaque (ré)activation — c'est ce qui dit au routeur mis en cache que
     ses handlers sont ceux d'un ctx périmé — et reste le même tant que le plugin reste actif. */
  return { routes: f.sortie.routes || [], sse: f.sortie.sse || [], source: f.sortie };
}

/** Sème la démo de chaque plugin actif. */
async function semerDemo() {
  const comptes = {};
  for (const [nom, f] of fiches) {
    if (!f.actif || !f.sortie) continue;
    for (const seed of f.sortie.seeds || []) {
      try { await seed(f.ctx); comptes[nom] = (comptes[nom] || 0) + 1; }
      catch (e) { journal(`[${nom}] demo.seed : ${e.message}`); }
    }
    if (f.hote) { try { comptes[nom] = (comptes[nom] || 0) + await f.hote.semer(); } catch (e) { journal(`[${nom}] demo.seed : ${e.message}`); } }
  }
  return comptes;
}

/** Réglages d'un plugin, masqués (`***`) pour l'écran. */
function reglagesPourEcran(nom) {
  const f = fiches.get(nom);
  if (!f || !f.manifeste) throw Object.assign(new Error(`plugin inconnu : ${nom}`), { status: 404 });
  const schema = require(path.join(__dirname, '..', '..', 'sdk', 'lib', 'schema.js'));
  const s = f.manifeste.settingsSchema || { type: 'object', properties: {} };
  const d = schema.defauts(s);
  const secrets = new Set(schema.secrets(s));
  const base = db();
  for (const r of base.prepare('SELECT key, value FROM plugin_setting WHERE plugin = ?').all(nom)) {
    if (!Object.prototype.hasOwnProperty.call(s.properties, r.key) || secrets.has(r.key)) continue;
    try { d[r.key] = JSON.parse(r.value); } catch { d[r.key] = r.value; }
  }
  for (const k of secrets) d[k] = require('../data/coffre').magasinPlugins.has(nom, k) ? '***' : '';
  return d;
}
/** La valeur d'un secret de plugin, pour le bouton « copier » — et seulement si le schéma du plugin le déclare `x-secret`. */
function lireSecretPourCopie(nom, cle) {
  const f = fiches.get(nom);
  if (!f || !f.manifeste) throw Object.assign(new Error(`plugin inconnu : ${nom}`), { status: 404 });
  const schema = require(path.join(__dirname, '..', '..', 'sdk', 'lib', 'schema.js'));
  if (!schema.secrets(f.manifeste.settingsSchema || { properties: {} }).includes(String(cle))) throw Object.assign(new Error(`« ${cle} » n'est pas un secret de ce plugin`), { status: 400 });
  return require('../data/coffre').magasinPlugins.get(nom, String(cle));
}
function ecrireReglages(nom, patch) {
  const f = fiches.get(nom);
  if (!f || !f.manifeste) throw Object.assign(new Error(`plugin inconnu : ${nom}`), { status: 404 });
  // Actif : par SON ctx, pour que ses abonnés `onChange` soient prévenus. Inactif : la même écriture, sans abonnés.
  if (f.actif && f.ctx && f.ctx.settings) f.ctx.settings.set(patch);
  else {
    const sortie = {};
    const ctx = creerContexte({ ...f.manifeste, permissions: ['settings'] }, { sortie, log: () => {} });
    ctx.settings.set(patch);
  }
  return reglagesPourEcran(nom);
}

function reset() { fiches.clear(); dossierUtilisateur = null; }

module.exports = {
  exigerPluginsPermis,
  decouvrir, activer, desactiver, demarrer, pret, arreter, installerDepuisDossier, installerDepuisGit, mettreAJour, desinstaller,
  fiche, liste, actifsPourPage, routesDe, semerDemo, reglagesPourEcran, lireSecretPourCopie, ecrireReglages, dossierUser, reset,
  EMBARQUES, pageplugins,
};
