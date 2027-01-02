'use strict';
/* LES PIPELINES ENREGISTRÉS : créer, lire, enregistrer (une version à chaque fois, les 20 dernières
   gardées), dupliquer, exporter, importer, partager, supprimer. De poste par défaut ; coché « partager »,
   le dessin part dans le dépôt de données (`data/store-registry.js`, table `pipeline`) et tout le monde
   le modifie. Un pipeline dont le document a des erreurs s'enregistre en BROUILLON, non lançable. */
const db = require('../../db');
const { ulid } = require('../../core/ulid');
const { t } = require('../../core/i18n');
const catalogue = require('./catalogue');
const modele = require('./modele');
const depots = require('./depots');
const suspendus = require('./suspendus');
const cliNoeud = require('./cli-noeud');

const VERSIONS_GARDEES = 20;
const maintenant = () => new Date().toISOString();
const lire = (j, d) => { try { return JSON.parse(j); } catch { return d; } };
/* Un refus : son statut HTTP, son `code` (que l'écran reconnaît), et ce qu'il doit montrer (`extra`, rendu par `wrap`). */
const refus = (message, status = 400, extra = {}) => Object.assign(new Error(message), { status, ...(extra.code ? { code: extra.code } : {}), extra });

function decoder(p) {
  if (!p) return null;
  return { ...p, definition: lire(p.definition_json, {}), trigger: lire(p.trigger_json, {}) || {}, enabled: !!p.enabled, draft: !!p.draft, builtin: !!p.builtin, shared: !!p.shared };
}
const parUid = (uid) => decoder(db.prepare('SELECT * FROM pipeline WHERE uid = ?').get(String(uid)));
const tous = () => db.prepare('SELECT * FROM pipeline ORDER BY name COLLATE NOCASE').all().map(decoder);

/* Ce qu'un document cite et que ce poste ne connaît pas : dépôts, vérificateurs, profils d'agent. */
function referencesManquantes(definition) {
  const manque = [];
  for (const n of definition.noeuds || []) {
    const d = catalogue.declaration(n.type);
    if (!d) continue;
    for (const c of d.champs) {
      const v = (n.params || {})[c.cle];
      if (v == null) continue;
      if (c.type === 'depots') for (const x of v) { if (!depots.depotParCle(x.repo_id != null ? x.repo_id : x.depot)) manque.push({ cle: n.cle, champ: c.cle, genre: 'depot', valeur: String(x.depot || x.repo_id) }); }
      /* Un dossier vit sur UN poste : le dessin partagé ou importé qui en cite un absent d'ici s'enregistre en brouillon,
         et le dit — plutôt que de partir et d'échouer. */
      if (c.type === 'dossiers' && Array.isArray(v)) for (const p of v) { if (!depots.dossierConnu(p)) manque.push({ cle: n.cle, champ: c.cle, genre: 'dossier', valeur: String(p) }); }
      if (c.type === 'verificateurs') for (const nom of v) { if (!depots.verificateurParNom(nom)) manque.push({ cle: n.cle, champ: c.cle, genre: 'verificateur', valeur: String(nom) }); }
      if (c.type === 'profil' && v !== '' && !db.prepare('SELECT 1 FROM agent WHERE name = ? OR id = ?').get(String(v), Number(v) || -1)) manque.push({ cle: n.cle, champ: c.cle, genre: 'profil', valeur: String(v) });
    }
  }
  return manque;
}
/* Les noms de CLI qu'un document cite et que ce poste n'a pas : un avertissement, jamais une erreur. */
function cliAbsents(definition) {
  const out = [];
  for (const n of definition.noeuds || []) {
    const d = catalogue.declaration(n.type);
    for (const c of (d ? d.champs : []).filter((x) => x.type === 'cli')) {
      const nom = String((n.params || {})[c.cle] || '').trim();
      if (nom && !cliNoeud.profilParNom(nom)) out.push({ cle: n.cle, champ: c.cle, valeur: nom });
    }
  }
  return out;
}
/* La validation complète d'un document : le modèle, puis ce que ce poste ne connaît pas. */
function valider(definition, { nom } = {}) {
  const r = modele.valider(definition, { nom });
  if (definition && Array.isArray(definition.noeuds)) {
    for (const m of referencesManquantes(definition)) {
      r.erreurs.push({ cle: m.cle, champ: m.champ, code: `inconnu-${m.genre}`, message: t(`pl.val.inconnu-${m.genre}`, { valeur: m.valeur }) });
    }
    // Un CLI que ce poste n'a pas n'empêche rien : le nœud partira sur le binaire par défaut, et on le dit.
    for (const m of cliAbsents(definition)) {
      r.avertissements.push({ cle: m.cle, champ: m.champ, code: 'cli-absent', message: t('pl.val.cli-absent', { valeur: m.valeur }) });
    }
  }
  return r;
}

function nomLibre(nom, saufUid = null) {
  const pris = db.prepare('SELECT uid FROM pipeline WHERE name = ? COLLATE NOCASE').get(nom);
  return !pris || pris.uid === saufUid;
}
function exigerNom(nom, saufUid = null) {
  const n = String(nom || '').trim();
  if (!n) throw refus(t('pl.val.nom-vide'));
  if (n.length > 120) throw refus(t('pl.err.nom-trop-long'));
  // Un nom tient sur une ligne : il est recopié dans des titres, des journaux, et le code d'un export.
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(n)) throw refus(t('pl.err.nom-controle'));
  if (!nomLibre(n, saufUid)) throw refus(t('pl.err.nom-pris', { nom: n }));
  return n;
}
function exigerTaille(definition) {
  if (!definition || typeof definition !== 'object' || Array.isArray(definition)) throw refus(t('pl.val.document'));
  if (Array.isArray(definition.noeuds) && definition.noeuds.length > modele.MAX_NOEUDS) throw refus(t('pl.val.trop-de-noeuds', { max: modele.MAX_NOEUDS }));
  if (Array.isArray(definition.fleches) && definition.fleches.length > modele.MAX_FLECHES) throw refus(t('pl.val.trop-de-fleches', { max: modele.MAX_FLECHES }));
}
function ajouterVersion(uid, n, definition) {
  db.prepare('INSERT INTO pipeline_version (pipeline_uid, n, definition_json, saved_at) VALUES (?, ?, ?, ?)').run(uid, n, JSON.stringify(definition), maintenant());
  const limite = db.prepare('SELECT n FROM pipeline_version WHERE pipeline_uid = ? ORDER BY n DESC LIMIT 1 OFFSET ?').get(uid, VERSIONS_GARDEES - 1);
  if (limite) db.prepare('DELETE FROM pipeline_version WHERE pipeline_uid = ? AND n < ?').run(uid, limite.n);
}

function creer({ name, definition, enabled = false, builtin = false }) {
  const nom = exigerNom(name);
  const defn = definition || { format: modele.FORMAT, formulaire: [], noeuds: [], fleches: [] };
  exigerTaille(defn);
  const v = valider(defn, { nom });
  const uid = ulid();
  const now = maintenant();
  db.prepare(`INSERT INTO pipeline (uid, name, definition_json, enabled, builtin, draft, version, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`).run(uid, nom, JSON.stringify(defn), enabled && !v.erreurs.length ? 1 : 0, builtin ? 1 : 0, v.erreurs.length ? 1 : 0, now, now);
  ajouterVersion(uid, 1, defn);
  return { ...parUid(uid), validation: v };
}

/* Enregistrer porte la version LUE : si le pipeline a été enregistré entre-temps, 409 « modifié ailleurs ». */
function enregistrer(uid, { name, definition, version, enabled }) {
  const p = parUid(uid);
  if (!p) throw refus(t('pl.err.introuvable'), 404);
  if (p.builtin) throw refus(t('pl.err.livre'), 409);
  if (version != null && Number(version) !== p.version) throw refus(t('pl.err.modifie-ailleurs'), 409, { code: 'MODIFIE_AILLEURS', version: p.version });
  const nom = name !== undefined ? exigerNom(name, uid) : p.name;
  const defn = definition !== undefined ? definition : p.definition;
  /* SUSPENDU PAR LA POLITIQUE (P3.1) : enregistrer revalide et le passerait en brouillon, désarmé pour de bon. La
     seule écriture permise est celle qui retire ses nœuds de plugin — le moyen de le rendre exécutable. */
  if (suspendus.suspendu(p.definition) && suspendus.aNoeudDePlugin(defn)) throw refus(t('err.politique.pipeline-plugin'), 403, { code: 'POLITIQUE_PLUGINS' });
  exigerTaille(defn);
  const v = valider(defn, { nom });
  const brouillon = v.erreurs.length ? 1 : 0;
  let arme = enabled !== undefined ? !!enabled : p.enabled;
  if (brouillon) arme = false;
  const change = definition !== undefined && JSON.stringify(defn) !== JSON.stringify(p.definition);
  const n = p.version + 1;
  // Modifié ou réactivé : un horaire repart de maintenant.
  const trigger = (change || (arme && !p.enabled)) ? { ...p.trigger, depuis: maintenant(), tetes: null } : p.trigger;
  db.prepare('UPDATE pipeline SET name = ?, definition_json = ?, draft = ?, enabled = ?, version = ?, trigger_json = ?, updated_at = ? WHERE uid = ?')
    .run(nom, JSON.stringify(defn), brouillon, arme ? 1 : 0, n, JSON.stringify(trigger), maintenant(), uid);
  if (change) ajouterVersion(uid, n, defn);
  return { ...parUid(uid), validation: v };
}

function nomCopie(nom) {
  const base = t('pl.copie', { nom });
  let n = base;
  for (let i = 2; !nomLibre(n); i += 1) n = `${base} ${i}`;
  return n;
}
/* La copie complète, déclencheur automatique DÉSACTIVÉ, sans historique de lancements. */
function dupliquer(uid) {
  const p = parUid(uid);
  if (!p) throw refus(t('pl.err.introuvable'), 404);
  return creer({ name: nomCopie(p.name), definition: p.definition, enabled: false });
}

function supprimer(uid, { nonTermines }) {
  const p = parUid(uid);
  if (!p) throw refus(t('pl.err.introuvable'), 404);
  if (nonTermines && nonTermines.length) throw refus(t('pl.err.lancement-en-cours'), 409, { code: 'EN_COURS', run_id: nonTermines[0] });
  const n = db.prepare('SELECT COUNT(*) n FROM pipeline_run WHERE pipeline_uid = ?').get(uid).n;
  /* Ses lancements terminés partent avec lui (passages et journal en cascade) ; les sessions, rapports et
     vérifications qu'ils ont créés RESTENT. */
  db.transaction(() => {
    const ids = db.prepare('SELECT id FROM pipeline_run WHERE pipeline_uid = ?').all(uid).map((r) => r.id);
    for (const id of ids) {
      db.prepare('DELETE FROM pipeline_run_node WHERE run_id = ?').run(id);
      db.prepare('DELETE FROM pipeline_run_log WHERE run_id = ?').run(id);
    }
    db.prepare('DELETE FROM pipeline_run WHERE pipeline_uid = ?').run(uid);
    db.prepare('DELETE FROM pipeline_run_log WHERE pipeline_uid = ?').run(uid);
    db.prepare('DELETE FROM pipeline_version WHERE pipeline_uid = ?').run(uid);
    db.prepare('DELETE FROM pipeline WHERE uid = ?').run(uid);
  })();
  return { ok: true, lancements: n };
}

/* UN DESSIN REÇU DU DÉPÔT n'est pas passé par `enregistrer` : l'historique de CE poste ne le connaît pas
   encore. Il y entre à la première lecture de l'historique, sous son numéro — de quoi revenir plus tard à la
   version qu'un collègue avait posée avant la sienne. */
function rattraperVersion(uid) {
  const p = parUid(uid);
  if (!p) return;
  const der = db.prepare('SELECT n, definition_json FROM pipeline_version WHERE pipeline_uid = ? ORDER BY n DESC LIMIT 1').get(uid);
  if (der && (der.n >= p.version || der.definition_json === JSON.stringify(p.definition))) return;
  ajouterVersion(uid, p.version, p.definition);
}
const versions = (uid) => {
  rattraperVersion(uid);
  return db.prepare('SELECT n, saved_at FROM pipeline_version WHERE pipeline_uid = ? ORDER BY n DESC').all(uid);
};
function version(uid, n) {
  const v = db.prepare('SELECT n, saved_at, definition_json FROM pipeline_version WHERE pipeline_uid = ? AND n = ?').get(uid, Number(n));
  if (!v) throw refus(t('pl.err.version-introuvable'), 404);
  return { n: v.n, saved_at: v.saved_at, definition: lire(v.definition_json, {}) };
}
// Restaurer une version en crée une nouvelle : l'historique ne se réécrit pas.
function restaurer(uid, n) {
  const v = version(uid, n);
  return enregistrer(uid, { definition: v.definition });
}

function exporter(uid) {
  const p = parUid(uid);
  if (!p) throw refus(t('pl.err.introuvable'), 404);
  return { mergerie_pipeline: 1, name: p.name, exported_at: maintenant(), definition: p.definition };
}
/* Importer : le document tel quel, en brouillon si ce poste ne connaît pas ses dépôts ou ses vérificateurs —
   la liste « à re-choisir » est rendue. */
function importer(doc) {
  if (!doc || typeof doc !== 'object' || !doc.mergerie_pipeline || !doc.definition || typeof doc.definition !== 'object') throw refus(t('pl.err.pas-un-pipeline'));
  const defn = doc.definition;
  if (Number.isInteger(defn.format) && defn.format > modele.FORMAT) throw refus(t('pl.val.format-trop-recent', { format: defn.format, courant: modele.FORMAT }));
  const migre = modele.migrer(defn);
  let nom = String(doc.name || '').trim() || t('pl.sans-nom');
  if (!nomLibre(nom)) nom = nomCopie(nom);
  const cree = creer({ name: nom, definition: migre, enabled: false });
  return { ...cree, a_rechoisir: referencesManquantes(migre) };
}

/* PARTAGER AVEC L'ÉQUIPE, ou cesser. L'écriture de la ligne suffit : le déclencheur de la table met le fichier
   dans la file, et l'écoulement le pose dans le dépôt — ou l'en retire. Un pipeline livré ne se partage pas. */
function partager(uid, shared) {
  const p = parUid(uid);
  if (!p) throw refus(t('pl.err.introuvable'), 404);
  if (p.builtin && shared) throw refus(t('pl.err.livre'), 409);
  db.prepare('UPDATE pipeline SET shared = ? WHERE uid = ?').run(shared ? 1 : 0, uid);
  return parUid(uid);
}

/* Armer ou désarmer le déclencheur automatique. Refusé sur un brouillon. */
function activer(uid, enabled, { controle } = {}) {
  const p = parUid(uid);
  if (!p) throw refus(t('pl.err.introuvable'), 404);
  // Suspendu : l'armer est refusé ; le désarmer reste permis (cela ne fait rien tourner).
  if (enabled && suspendus.suspendu(p.definition)) throw refus(t('err.politique.pipeline-plugin'), 403, { code: 'POLITIQUE_PLUGINS' });
  if (enabled && p.draft) throw refus(t('pl.err.brouillon-non-activable'));
  if (enabled && controle) controle(p);
  const trigger = enabled && !p.enabled ? { ...p.trigger, depuis: maintenant(), tetes: null } : p.trigger;
  db.prepare('UPDATE pipeline SET enabled = ?, trigger_json = ?, updated_at = ? WHERE uid = ?').run(enabled ? 1 : 0, JSON.stringify(trigger), maintenant(), uid);
  return parUid(uid);
}
const ecrireTrigger = (uid, trigger) => db.prepare('UPDATE pipeline SET trigger_json = ? WHERE uid = ?').run(JSON.stringify(trigger || {}), uid);

module.exports = {
  VERSIONS_GARDEES, refus,
  parUid, tous, valider, referencesManquantes, creer, enregistrer, dupliquer, supprimer, versions, version, restaurer, exporter, importer, partager, activer, ecrireTrigger, nomCopie,
};
