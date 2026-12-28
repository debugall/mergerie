'use strict';
/* LA COUCHE QUI FAIT DU DOSSIER DE FICHIERS LA SOURCE DE VÉRITÉ.
 *
 * On ne remplace pas SQLite. Le code compte plus de huit cents requêtes préparées, et les
 * jointures, les tris et la recherche en dépendent : un moteur maison sur fichiers coûterait des
 * mois pour un résultat moins bon. On change seulement QUI FAIT FOI.
 *
 *    écran ──► API ──► store ──► fichiers de `data/shared/` ──► git ──► autres postes
 *                        │                                        │
 *                        ▼                                        ▼  pull
 *                    SQLite (cache)  ◄──── hydratation ◄──── fichiers modifiés
 *                        ▲
 *                        │ lit (les 852 requêtes, inchangées)
 *    écran ◄── API ◄─────┘
 *
 * TROIS RÈGLES, ET ELLES EXPLIQUENT TOUT LE FICHIER :
 *
 * 1. UN FICHIER PAR ENTITÉ, nommé par une identité qui ne dépend d'aucun poste (un ULID, ou une
 *    clé naturelle). C'est ce qui rend les conflits rares : deux postes ne touchent presque
 *    jamais le même fichier, et quand ils le font, c'est qu'ils ont vraiment modifié la même
 *    chose.
 * 2. SÉRIALISATION DÉTERMINISTE. Deux écritures du même état donnent le même octet, sinon
 *    « git status propre » ne voudrait plus dire « rien n'a changé » et chaque sauvegarde
 *    produirait un commit de bruit.
 * 3. LA BASE NE PEUT PAS ÊTRE EN AVANCE SUR LES FICHIERS. Toute écriture passe par une
 *    transaction SQLite qui écrit AUSSI le fichier : si le fichier échoue, la base revient en
 *    arrière. « Enregistré » ne peut jamais vouloir dire « enregistré ici seulement ».
 *
 * Ce que ce module ne fait PAS : du git. Commits, `pull --rebase` et `push` vivent ailleurs ;
 * ici, on ne connaît que des fichiers.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const db = require('../db');
const { SHARED_DIR, DATA_DIR, ensureDir } = require('../core/paths');
const registre = require('./store-registry');
const crypto = require('node:crypto');
const { etat } = require('./localstate');
const filtre = require('./partage-filtre');

/* ---------- « Ajout seul », appliqué et non plus seulement déclaré ----------
 *
 * Un rapport de review, la sortie d'une passe d'agent, une version de carte de domaine sont
 * écrits UNE fois, par le poste qui les a produits, dans un fichier nommé par un uid : le
 * registre les déclare `fusion: 'append-only'`. Mais rien ne le faisait respecter — c'était un
 * commentaire. Or c'est exactement ce qui nourrit un agent : un rapport modifié après coup dans
 * le dépôt devenait le rapport courant, et « Faire corriger » le collait tel quel dans le prompt.
 *
 * Un tel corps qui CHANGE n'a aucun cas légitime (le modifier crée une nouvelle version, sous un
 * nouvel uid). Donc : on retient l'empreinte du corps à la première vue — à l'écriture ici, ou à
 * la première hydratation —, et un corps qui revient différent est REFUSÉ et signalé. L'original
 * reste ce qu'on lit. Pas de faux positif possible, donc pas de porte à cliquer. */
const APPEND = 'append-only';
const empreinte = (texte) => crypto.createHash('sha256').update(String(texte == null ? '' : texte)).digest('hex');
const corpsAjoutSeul = (table) => {
  const e = registre.pour(table);
  return !!(e && e.fusion === 'append-only' && e.corps);
};

/* La version du FORMAT DE FICHIERS, indépendante des migrations SQLite. Un dépôt écrit par une
   version plus récente est refusé au démarrage : hydrater à moitié ferait pire que ne rien
   faire — on afficherait des objets amputés en les croyant complets. */
const SCHEMA = 1;
const MARQUEUR = '.mergerie-data.json';

/* ---------- 1. Sérialisation déterministe ---------- */

/* Clés triées RÉCURSIVEMENT, deux espaces, une nouvelle ligne finale, et aucun champ nul ou
   indéfini (omis plutôt qu'écrit `null` : « absent » et « vide » ne doivent pas produire deux
   octets différents pour le même état). Les tableaux gardent leur ordre — il porte du sens
   (les commandes d'un vérificateur : `npm ci` avant `npm test`). */
function trier(v) {
  if (Array.isArray(v)) return v.map(trier);
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    const out = {};
    for (const k of Object.keys(v).sort()) {
      if (v[k] === null || v[k] === undefined) continue;
      out[k] = trier(v[k]);
    }
    return out;
  }
  return v;
}

const serialize = (obj) => `${JSON.stringify(trier(obj), null, 2)}\n`;

/* ---------- 2. Écriture atomique sous `data/shared/` ---------- */

/* Un chemin de fichier VENU D'UNE DONNÉE ne doit jamais sortir du dépôt. Un slug, une clé de
   ticket ou un nom de projet traversent des formulaires : `..` y est concevable, et un
   `notes/../../.ssh/config` écrirait chez l'utilisateur. On résout et on vérifie. */
function absolu(relatif) {
  const p = path.resolve(SHARED_DIR, relatif);
  const racine = path.resolve(SHARED_DIR) + path.sep;
  if (p !== path.resolve(SHARED_DIR) && !p.startsWith(racine)) {
    throw new Error(`store : chemin hors du dépôt de données — ${relatif}`);
  }
  return p;
}

/* LE MÊME GARDE, DANS L'AUTRE SENS. `absolu` protège le dépôt de ce que l'utilisateur tape ;
   celui-ci protège `data/` de ce que le DÉPÔT raconte. Le nom d'une capture, le dossier d'un
   agent viennent d'un fichier écrit sur un AUTRE poste : un `../../.ssh/authorized_keys` y est
   tout aussi concevable, et l'hydratation le déposerait sans broncher. On résout, on vérifie,
   et on refuse — un fichier refusé vaut mieux qu'un fichier écrit hors du dossier de données. */
function sousDonnees(sousDossier, nom) {
  const racine = path.resolve(DATA_DIR) + path.sep;
  const p = path.resolve(DATA_DIR, String(sousDossier || ''), String(nom || ''));
  if (!p.startsWith(racine) || /\0/.test(`${sousDossier}${nom}`)) {
    throw new Error(`store : chemin hors du dossier de données — ${sousDossier}/${nom}`);
  }
  return p;
}

/* `write` puis `rename` : un lecteur (ou un `git add` déclenché au même instant) voit l'ancien
   fichier ou le nouveau, jamais un fichier à moitié écrit. */
function ecrireFichier(relatif, contenu) {
  const p = absolu(relatif);
  ensureDir(path.dirname(p));
  const tmp = `${p}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, contenu);
  fs.renameSync(tmp, p);
}

function supprimerFichier(relatif) {
  try { fs.unlinkSync(absolu(relatif)); } catch { /* déjà parti */ }
}

const lireFichier = (relatif) => {
  try { return fs.readFileSync(absolu(relatif), 'utf8'); } catch { return null; }
};

const existe = (relatif) => fs.existsSync(absolu(relatif));

/** Tous les fichiers du dépôt, en chemins relatifs, `.git/` exclu. */
function listerFichiers(sous = '') {
  const racine = absolu(sous);
  const out = [];
  const marcher = (dir, prefixe) => {
    let entrees;
    try { entrees = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entrees.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name === '.git') continue;
      const rel = prefixe ? `${prefixe}/${e.name}` : e.name;
      if (e.isDirectory()) marcher(path.join(dir, e.name), rel);
      else if (!e.name.endsWith('.tmp') && !/\.tmp-\d+$/.test(e.name)) out.push(rel);
    }
  };
  marcher(racine, sous);
  return out;
}

/* ---------- 3. Le contexte : traduire les références d'un poste à l'autre ---------- */

/* Un fichier ne contient JAMAIS d'identifiant entier. Deux postes créent chacun le dépôt n° 12 ;
   écrire `repo_id: 12` désignerait deux choses différentes. Le fichier porte donc une clé
   naturelle (`gitlab/acme/web`) ou un `uid`, et c'est ici qu'on traduit dans les deux sens.
   Les caches évitent une requête par ligne : une hydratation complète en fait des milliers. */
/* LE COMPTEUR DES VALEURS PROVISOIRES, au niveau du MODULE et non du contexte. L'hydratation
   refait un contexte à chaque ligne — les caches doivent voir ce qui vient d'être inséré —, et
   un compteur remis à zéro à chaque fois donnerait deux fois `-1` : exactement la collision que
   ces valeurs existent pour éviter. Il ne sert qu'entre l'insertion et la renumérotation. */
let provisoire = 0;

function contexte() {
  const memo = new Map();
  const memoise = (cle, calcul) => {
    if (!memo.has(cle)) memo.set(cle, calcul());
    return memo.get(cle);
  };
  return {
    /** L'uid d'une ligne, depuis son id entier. */
    uid(table, id) {
      if (!id) return null;
      const r = memoise(`u:${table}:${id}`,
        () => db.prepare(`SELECT uid FROM ${table} WHERE id = ?`).get(Number(id)));
      return r ? r.uid : null;
    },
    /** L'id entier d'une ligne SUR CE POSTE, depuis son uid. */
    id(table, uid) {
      if (!uid) return null;
      const r = memoise(`i:${table}:${uid}`,
        () => db.prepare(`SELECT id FROM ${table} WHERE uid = ?`).get(String(uid)));
      return r ? r.id : null;
    },
    /** La clé naturelle d'un dépôt : `gitlab/acme/web`. */
    repoRef(id) {
      if (!id) return null;
      const r = memoise(`rr:${id}`,
        () => db.prepare('SELECT forge, project FROM repo WHERE id = ?').get(Number(id)));
      return r ? `${r.forge || 'gitlab'}/${r.project}` : null;
    },
    /** … et le chemin inverse. `null` si ce poste ne connaît pas ce dépôt. */
    repoId(ref) {
      if (!ref) return null;
      const i = String(ref).indexOf('/');
      if (i <= 0) return null;
      const forge = ref.slice(0, i);
      const project = ref.slice(i + 1);
      const r = memoise(`ri:${ref}`,
        () => db.prepare('SELECT id FROM repo WHERE forge = ? AND project = ?').get(forge, project));
      return r ? r.id : null;
    },
    /** Ce qu'une liste fille n'a pas pu rattacher à l'hydratation, parce qu'elle désignait un
        dépôt que CE poste ne suit pas : gardé tel quel sous le PARENT (`table` = la table fille —
        `mr_link`, `verifier_repo`, `agent_repo`), et repris ici à l'export pour ne pas le retirer
        du fichier au prochain écrit de ce poste. Voir `garderHorsPerimetre`, côté import. */
    margeInconnue(table, refParent, dejaEmis = []) {
      if (!refParent) return [];
      const brute = memoise(`mi:${table}:${refParent}`, () => {
        const r = db.prepare("SELECT value FROM local_state WHERE kind = 'store_hors_perimetre' AND ref = ? AND key = ?")
          .get(String(refParent), table);
        if (!r) return [];
        try { const v = JSON.parse(r.value); return Array.isArray(v) ? v : []; } catch { return []; }
      });
      /* LA MARGE N'EST RAFRAÎCHIE QU'À LA PROCHAINE HYDRATATION DE CE FICHIER PRÉCIS — qui ne
         rejoue pas sans nouveau commit. Entre CE poste et cette prochaine hydratation, il peut
         apprendre à RÉSOUDRE un dépôt qu'il porte encore dans sa marge — l'avoir ajouté à ses
         dépôts suivis — sans qu'aucune ligne fille n'existe pour autant : la résolution du dépôt
         ne crée pas la ligne, seul `remplace` le fait, au prochain passage sur CE fichier.
         Filtrer la marge sur la seule résolvabilité (`ctx.repoId`) retirait donc une entrée qui
         n'était nulle part ailleurs — recréant l'amputation que la marge devait empêcher. Ce qui
         compte est de ne jamais répéter un dépôt DÉJÀ ÉMIS par le parent (`dejaEmis`, les lignes
         réellement résolues localement) : c'est LÀ que serait le doublon qui casse l'import sur
         la clé primaire (`verifier_id, repo_id`) — pas dans la simple résolvabilité. */
      const emis = new Set(dejaEmis.map((x) => x.repo));
      const vus = new Set();
      const reste = brute.filter((x) => {
        if (!x || !x.repo || emis.has(x.repo) || vus.has(x.repo)) return false;
        vus.add(x.repo);
        return true;
      });
      /* UNE ENTRÉE QU'UNE LIGNE LOCALE A REPRISE N'APPARTIENT PLUS À LA MARGE. Sans cette purge,
         décocher la couverture ensuite retirait la ligne mais pas la marge, qui la réémettait au
         prochain export : un choix de l'utilisateur annulé sans qu'il le sache. */
      if (reste.length !== brute.length) {
        const cle = [String(refParent), table];
        if (reste.length) {
          db.prepare("UPDATE local_state SET value = ?, updated_at = ? WHERE kind = 'store_hors_perimetre' AND ref = ? AND key = ?")
            .run(JSON.stringify(reste), new Date().toISOString(), ...cle);
        } else {
          db.prepare("DELETE FROM local_state WHERE kind = 'store_hors_perimetre' AND ref = ? AND key = ?").run(...cle);
        }
        memo.set(`mi:${table}:${refParent}`, reste);
      }
      return reste;
    },
    /** Le slug d'un agent ou d'une page — ce qui nomme son fichier. */
    slug(table, id) {
      if (!id) return null;
      const r = memoise(`s:${table}:${id}`,
        () => db.prepare(`SELECT slug FROM ${table} WHERE id = ?`).get(Number(id)));
      return r ? r.slug : null;
    },
    /** Un nom unique PAR UN AUTRE uid sur ce poste ? Un pipeline reçu dont le nom est déjà pris ici
        (`pipeline.name` est UNIQUE) se renomme au lieu de faire échouer l'hydratation. */
    nomPris(table, colonne, valeur, uid) {
      const r = db.prepare(`SELECT uid FROM ${table} WHERE ${colonne} = ? COLLATE NOCASE`).get(String(valeur));
      return !!(r && r.uid !== uid);
    },
    idParSlug(table, slug) {
      if (!slug) return null;
      const r = memoise(`is:${table}:${slug}`,
        () => db.prepare(`SELECT id FROM ${table} WHERE slug = ?`).get(String(slug)));
      return r ? r.id : null;
    },
    /* SORTIR UN BINAIRE DU DÉPÔT POUR LE SERVIR. Une capture collée dans une page vit dans le
       dépôt sous le dossier de sa page ; l'application, elle, la sert depuis `data/notes/<id>/`.
       On la recopie donc à l'hydratation — la recopie est idempotente, et une image absente du
       dépôt rend `null` plutôt que de faire échouer toute la passe pour une vignette. */
    copierDepuisDepot(relatif, sousDossier, nom) {
      if (!relatif) return null;
      let source; let dest;
      try { source = absolu(relatif); dest = sousDonnees(sousDossier, nom); } catch { return null; }
      /* Un binaire du dépôt n'est recopié que s'il EST un fichier : `copyFileSync` suit les liens
         symboliques, et `piece.png -> ~/.ssh/id_rsa` recopierait la clé dans la base locale. */
      let st;
      try { st = fs.lstatSync(source); } catch { return null; }
      if (!st.isFile() || st.size > TAILLE_MAX_DOCUMENT * 4) return null;
      if (!filtre.binaireAdmis(relatif, source)) return null;   // P5 : un secret dans une pièce jointe reçue
      ensureDir(path.dirname(dest));
      try { fs.copyFileSync(source, dest); } catch { return null; }
      return dest;
    },
    /* LE CORPS D'UN DOCUMENT QUI VIT SUR LE DISQUE. La carte d'un agent de domaine est un
       Markdown dans `data/agents/<id>/` ; le dépôt, lui, veut le TEXTE. Un fichier illisible
       rend une chaîne vide plutôt que de faire échouer tout l'export : mieux vaut une carte
       vide et visible qu'une équipe sans carte du tout. */
    lireDisque(p) {
      if (!p) return '';
      try { return fs.readFileSync(p, 'utf8'); } catch { return ''; }
    },
    /* … et le chemin inverse : on repose le corps sur le disque local, là où l'application le
       lit, et on rend son chemin absolu — qui, lui, ne repart jamais dans le dépôt. */
    ecrireDisque(sousDossier, nom, contenu) {
      const dest = sousDonnees(sousDossier, nom);
      ensureDir(path.dirname(dest));
      fs.writeFileSync(dest, contenu, 'utf8');
      return dest;
    },
    /* UNE VALEUR PROVISOIRE, UNIQUE, POUR UNE COLONNE QUI SERA RECALCULÉE. `version` est
       `NOT NULL` et unique par agent, mais c'est un COMPTEUR LOCAL : sa vraie valeur se déduit
       de l'ordre des uid, donc seulement une fois toutes les lignes posées. On pose donc un
       négatif distinct — jamais deux lignes égales, et `apresHydratation` renumérote. */
    sequence() { provisoire -= 1; return provisoire; },
    /* CE QUI SORT NE DIT PAS OÙ L'ON HABITE. Les textes produits par un processus lancé ici —
       l'erreur d'une session, l'extrait de journal d'une vérification — citent volontiers
       `/Users/amady/…` ou `C:\\Users\\amady\\…`. Ce n'est pas un secret, mais c'est un
       identifiant de poste, et la règle est qu'aucun n'entre dans le dépôt. On remplace donc les
       trois racines connues par un repère lisible : le message garde son sens, et le collègue
       lit `<clones>/api/src/x.js` au lieu d'un chemin qui n'existe pas chez lui.
       Le plus LONG d'abord : le dossier de données vit souvent sous le home, et masquer le home
       en premier empêcherait de reconnaître le reste. */
    masquer(texte) {
      if (!texte) return texte;
      let out = String(texte);
      const cfg = (() => { try { return require('./config').getConfig(); } catch { return {}; } })();
      const racines = [
        [DATA_DIR, '<data>'],
        [String(cfg.clone_path || '').trim(), '<clones>'],
        [os.homedir(), '~'],
      ].filter(([r]) => r && r.length > 3).sort((a, b) => b[0].length - a[0].length);
      for (const [racine, repere] of racines) {
        out = out.split(racine).join(repere);
        // …et la même racine écrite à la Windows, telle qu'un outil peut la rendre.
        const dos = racine.replace(/\//g, '\\');
        if (dos !== racine) out = out.split(dos).join(repere);
      }
      return out;
    },
    /** Les colonnes d'équipe d'une table — le registre fait foi, on ne les recopie nulle part. */
    champsPartages: (table) => ((registre.pour(table) || {}).partagees || []),
    /** Les lignes filles d'un parent — la liste que le fichier du parent héberge. */
    enfants(table, colonneParent, idParent) {
      if (!idParent) return [];
      /* `rowid` et non `id` : une table de jointure comme `verifier_command` n'a pas de clé
         primaire propre — (vérificateur, position) la décrit entièrement —, donc pas de colonne
         `id`. `rowid` existe partout et donne l'ordre d'insertion, qui est ce qu'on veut. */
      return memoise(`e:${table}:${colonneParent}:${idParent}`, () => db.prepare(
        `SELECT * FROM ${table} WHERE ${colonneParent} = ? ORDER BY rowid`,
      ).all(Number(idParent)));
    },
    /* LES TROIS MORCEAUX DU CHEMIN D'UNE MERGE REQUEST. Tout ce qui pend à une MR — sa review,
       ses versions, ses brouillons — se range sous elle, et c'est la clé naturelle qui nomme le
       dossier : `mrs/gitlab/acme/web/218`. Un id entier donnerait deux dossiers différents chez
       deux personnes pour la même merge request. */
    mrChemin(id) {
      if (!id) return null;
      const r = memoise(`mc:${id}`, () => db.prepare(
        'SELECT repo.forge AS forge, repo.project AS project, mr.iid AS iid FROM mr JOIN repo ON repo.id = mr.repo_id WHERE mr.id = ?',
      ).get(Number(id)));
      return r ? { forge: r.forge || 'gitlab', project: r.project, iid: r.iid } : null;
    },
    /* L'uid de la SESSION qui possède cette passe ou cette pièce jointe. Quatre tables parentes
       possibles selon le `scope` — c'est déjà la raison pour laquelle ces tables n'ont pas de
       clé étrangère. */
    sessionUid(scope, id) {
      const table = { task: 'task', local: 'local_task', ask: 'question', review: 'mr' }[scope];
      return table ? this.uid(table, id) : null;
    },
    sessionId(scope, uid) {
      const table = { task: 'task', local: 'local_task', ask: 'question', review: 'mr' }[scope];
      return table ? this.id(table, uid) : null;
    },
    /* CETTE SESSION SE PARTAGE-T-ELLE ? Les passes et les pièces jointes n'ont pas de case à
       elles : une session ne peut pas être « à moitié » partagée, sinon on publierait le
       retour de l'agent sans la demande qui l'a produit. Le `review` est le seul scope qui n'a
       pas de session — une question posée sur un rapport reste PRIVÉE : le rapport lui-même est
       le produit d'équipe, pas la curiosité personnelle de qui le lit ni la réponse qu'elle a
       reçue. Jamais partagée, donc, quel que soit le dépôt de données de la MR. */
    sessionPartagee(scope, id) {
      if (scope === 'review') return false;
      const table = { task: 'task', local: 'local_task', ask: 'question' }[scope];
      if (!table || !id) return false;
      const r = memoise(`sp:${table}:${id}`,
        () => db.prepare(`SELECT shared FROM ${table} WHERE id = ?`).get(Number(id)));
      return Boolean(r && r.shared);
    },
    /* …et la même question posée par l'UID de la session : un message du fil (`session_message`) désigne sa
       session ainsi, pour ne pas dépendre de l'ordre d'arrivée des fichiers. */
    sessionPartageeParUid(uid) {
      if (!uid) return false;
      const r = memoise(`spu:${uid}`, () => db.prepare('SELECT shared FROM task WHERE uid = ?').get(String(uid)));
      return Boolean(r && r.shared);
    },
    /* CE CHANTIER SE PARTAGE-T-IL ? Ses décisions n'ont pas de case à elles : elles suivent leur
       chantier, comme une passe suit sa session. */
    chantierPartage(uid) {
      if (!uid) return false;
      const r = memoise(`cp:${uid}`, () => db.prepare('SELECT shared FROM workspace WHERE uid = ?').get(String(uid)));
      return Boolean(r && r.shared);
    },
    /** La désignation d'une merge request : `gitlab/acme/web!218`. */
    mrRef(id) {
      if (!id) return null;
      const r = memoise(`mr:${id}`, () => db.prepare(
        'SELECT repo.forge AS forge, repo.project AS project, mr.iid AS iid FROM mr JOIN repo ON repo.id = mr.repo_id WHERE mr.id = ?',
      ).get(Number(id)));
      return r ? `${r.forge || 'gitlab'}/${r.project}!${r.iid}` : null;
    },
    mrId(ref) {
      if (!ref) return null;
      const m = /^(.+)!(\d+)$/.exec(String(ref));
      if (!m) return null;
      const repoId = this.repoId(m[1]);
      if (!repoId) return null;
      const r = memoise(`mi:${ref}`,
        () => db.prepare('SELECT id FROM mr WHERE repo_id = ? AND iid = ?').get(repoId, Number(m[2])));
      return r ? r.id : null;
    },
  };
}

/* ---------- 4. Les fichiers d'une ligne ---------- */

/**
 * Le chemin du fichier d'une ligne, ou `null` si elle n'en a pas encore (référence manquante).
 * Sert à demander « qui a écrit ça ? » à git, sans avoir à tenir une colonne `author`.
 */
function cheminSur(table, row) {
  const e = registre.pour(table);
  if (!e || !e.chemin || !e.toFile || !row) return null;
  try { return cheminDe(table, { ...row, ...e.toFile(row, contexte()) }); } catch { return null; }
}

/** Le chemin du fichier principal d'une ligne. */
function cheminDe(table, row) {
  const e = registre.pour(table);
  if (!e || !e.chemin) throw new Error(`store : ${table} n'a pas de fichier propre`);
  return registre.cheminDe(table, row);
}

/** Le `.json` jumeau d'un `.md` : les métadonnées d'un document dont le corps est le fichier. */
const jumeau = (chemin) => chemin.replace(/\.md$/, '.json');

/**
 * Les fichiers que cette ligne produit : `[{ chemin, contenu }]`.
 * Un document Markdown en produit DEUX — le corps, relisible tel quel hors de l'outil (une page
 * de notes exportée est déjà le fichier du dépôt), et son `.json` jumeau pour le reste.
 */
function fichiersDe(table, row, ctx) {
  const e = registre.pour(table);
  const doc = e.toFile(row, ctx);
  const chemin = cheminDe(table, { ...row, ...doc });
  if (!e.corps) return [{ chemin, contenu: serialize(doc) }];
  const corps = doc[e.corps];
  const meta = { ...doc };
  delete meta[e.corps];
  return [
    { chemin, contenu: typeof corps === 'string' ? corps : '' },
    { chemin: jumeau(chemin), contenu: serialize(meta) },
  ];
}

/**
 * Les fichiers BINAIRES qu'une ligne traîne : les captures collées dans une page, les pièces
 * jointes d'une session. Copiés tels quels — jamais de base64 dans un fichier texte, qui
 * rendrait un diff illisible et ferait grossir la ligne de plusieurs mégaoctets.
 * `[{ chemin, source }]`, `source` étant le fichier sur le disque local.
 */
function binairesDe(table, row, ctx) {
  const e = registre.pour(table);
  return e.binaires ? e.binaires(row, ctx).filter((b) => b.source && fs.existsSync(b.source)) : [];
}

/* CETTE LIGNE-CI PART-ELLE ? Par défaut oui : le registre classe par TABLE, et c'est ce qui
   rend le partage tenable. Quelques tables posent la question LIGNE PAR LIGNE — celles où l'on
   écrit sans destinataire : une page de notes, une session, une todo — et elles répondent non
   tant qu'on n'a pas coché.
   Le `ctx` est passé parce qu'un ENFANT ne décide pas de lui-même : une passe d'agent et une
   pièce jointe suivent leur session, et la retrouver demande de savoir résoudre les saveurs. */
const partageable = (table, row, ctx = null) => {
  const e = registre.pour(table);
  if (!e || !e.partageable) return true;
  return Boolean(e.partageable(row, ctx || contexte()));
};

/* Tous les chemins qu'une ligne occupe dans le dépôt, binaires compris et SANS filtrer sur
   l'existence de la source : c'est ce qu'il faut RETIRER quand une ligne cesse de se partager,
   et une capture disparue du disque ne doit pas laisser son double dans le dépôt. */
function cheminsDe(table, row, ctx) {
  const e = registre.pour(table);
  const bin = e.binaires ? e.binaires(row, ctx).map((b) => b.chemin) : [];
  return [...fichiersDe(table, row, ctx).map((f) => f.chemin), ...bin];
}

/**
 * Pose (ou retire) les fichiers d'une ligne. LE SEUL ENDROIT qui décide si une ligne devient un
 * fichier : décocher « partager » doit RETIRER du dépôt, pas simplement cesser d'y écrire —
 * sinon la page resterait chez tout le monde, et la case aurait menti.
 */
function poser(table, row, ctx) {
  /* P5 : une catégorie fermée par la politique n'est ni écrite NI RETIRÉE — le dépôt est à l'équipe. */
  if (filtre.exclue(table)) return;
  if (!partageable(table, row, ctx)) {
    for (const c of cheminsDe(table, row, ctx)) supprimerFichier(c);
    return;
  }
  const fichiers = fichiersDe(table, row, ctx);
  const binaires = binairesDe(table, row, ctx);
  // Un secret (document OU pièce jointe), un motif de la politique, une pierre tombale : rien ne part, la ligne reste ici.
  if (!filtre.exporter(table, fichiers, binaires)) return;
  for (const f of fichiers) {
    ecrireFichier(f.chemin, f.contenu);
    /* Écrit ICI : on retient son empreinte, pour reconnaître plus tard une réécriture venue
       d'ailleurs. Seulement la première fois — c'est la version d'origine qui fait foi. */
    if (corpsAjoutSeul(table) && f.chemin.endsWith('.md') && !etat.lire(APPEND, f.chemin, 'sha')) {
      etat.ecrire(APPEND, f.chemin, 'sha', empreinte(f.contenu));
    }
  }
  for (const b of binaires) copierBinaire(b.chemin, b.source);
}

/** Copie un fichier binaire dans le dépôt, sans le relire en mémoire. */
function copierBinaire(relatif, source) {
  const p = absolu(relatif);
  ensureDir(path.dirname(p));
  const tmp = `${p}.tmp-${process.pid}`;
  fs.copyFileSync(source, tmp);
  fs.renameSync(tmp, p);
}

/* ---------- 5. Écrire : la base ne peut pas être en avance ---------- */

/* QUI PRÉVENIR QUAND UN FICHIER CHANGE. `datasync` s'abonne ici pour marquer le dépôt « sale »
   et déclencher un commit trois secondes plus tard. On passe par un abonnement plutôt que par un
   `require` : `datasync` a besoin de `store`, et l'inverse ferait un cycle — le store doit
   pouvoir fonctionner seul, sans git, et c'est précisément le mode mono-poste. */
const abonnes = [];
const surEcriture = (fn) => { abonnes.push(fn); };
const prevenir = (table, row, genre) => {
  for (const fn of abonnes) { try { fn(table, row, genre); } catch { /* un abonné ne casse pas une écriture */ } }
};

/**
 * Applique une écriture en base ET écrit ses fichiers, dans UNE SEULE transaction SQLite.
 * Si l'écriture d'un fichier échoue — disque plein, droits, chemin refusé —, la base revient en
 * arrière et l'erreur remonte à l'écran. C'est la garantie n° 3 : « enregistré » ne veut jamais
 * dire « enregistré ici seulement ».
 *
 * @param {string} table
 * @param {() => number} ecrireEnBase rend l'`id` de la ligne écrite
 * @returns {object} la ligne telle qu'elle est en base après l'écriture
 */
function ecrire(table, ecrireEnBase) {
  /* On relit par `rowid`, pas par `id` : deux tables partagées n'ont pas de colonne `id` (les
     réglages, une veille Jira nommée par la clé du ticket), et `rowid` vaut `id` partout
     ailleurs. Un appelant rend donc toujours le `lastInsertRowid` ou l'`id` de sa ligne. */
  const lire = db.prepare(`SELECT * FROM ${table} WHERE rowid = ?`);
  return db.transaction(() => {
    const id = ecrireEnBase();
    const row = lire.get(Number(id));
    if (!row) throw new Error(`store : ${table}#${id} introuvable après écriture`);
    const ctx = contexte();
    poser(table, row, ctx);
    prevenir(table, row, 'ecrit');
    return row;
  })();
}

/** Supprime une ligne ET ses fichiers, même transaction, même garantie. */
function supprimer(table, id) {
  const lire = db.prepare(`SELECT * FROM ${table} WHERE rowid = ?`);
  return db.transaction(() => {
    const row = lire.get(Number(id));
    if (!row) return false;
    const ctx = contexte();
    const fichiers = cheminsDe(table, row, ctx);
    db.prepare(`DELETE FROM ${table} WHERE rowid = ?`).run(Number(id));
    if (!filtre.exclue(table)) for (const c of fichiers) supprimerFichier(c);
    prevenir(table, row, 'supprime');
    return true;
  })();
}

/** Réécrit le fichier d'une ligne sans rien changer en base — après un changement de liste fille. */
function rafraichir(table, id) {
  const row = db.prepare(`SELECT * FROM ${table} WHERE rowid = ?`).get(Number(id));
  if (!row) return null;
  const ctx = contexte();
  poser(table, row, ctx);
  prevenir(table, row, 'ecrit');
  return row;
}

/* ---------- 5 bis. Écouler ce que les déclencheurs ont noté ----------
 *
 * `src/db.js` pose un déclencheur par table partagée : toute écriture, d'où qu'elle vienne,
 * note la ligne dans `store_sale`. C'est ce qui rend l'invariant tenable — il y a plus de deux
 * cents écritures dans vingt modules, et les passer une par une en revue, c'est se donner
 * rendez-vous avec l'oubli.
 *
 * LA FILE EST DANS LA MÊME TRANSACTION QUE L'ÉCRITURE : si le processus meurt entre la ligne et
 * le fichier, la file a survécu et le démarrage suivant écrit le fichier manquant. Rien ne se
 * perd, tout au plus se retarde.
 */

/** Vrai s'il reste des fichiers à écrire. Sert au pied de page et aux tests. */
const enRetard = () => db.prepare('SELECT COUNT(*) n FROM store_sale').get().n
  + db.prepare('SELECT COUNT(*) n FROM store_menage').get().n;

/**
 * Écrit les fichiers des lignes notées, et balaie les tables où quelque chose a été supprimé.
 * Idempotent, et sans effet quand la file est vide — on peut l'appeler après chaque requête.
 * @returns {{ ecrits: number, supprimes: number }}
 */
/* Ce dont on a déjà parlé : un `ecouler()` par requête non-GET, on ne réécrit pas la même
   ligne d'alerte des centaines de fois pour une ligne qui attend sa dépendance. */
const signales = new Set();

function ecouler() {
  const bilan = { ecrits: 0, supprimes: 0 };
  /* DISTINCT : la file accepte les doublons — `INSERT OR IGNORE` ne fonctionne pas dans un
     déclencheur SQLite, qui applique la résolution de conflit de l'instruction extérieure. */
  const sales = db.prepare('SELECT DISTINCT tbl, rid FROM store_sale ORDER BY tbl, rid').all();
  const menages = db.prepare('SELECT DISTINCT tbl FROM store_menage').all().map((r) => r.tbl);
  if (!sales.length && !menages.length) return bilan;

  const ctx = contexte();
  const oublier = db.prepare('DELETE FROM store_sale WHERE tbl = ? AND rid = ?');
  for (const { tbl, rid } of sales) {
    const e = registre.pour(tbl);
    if (!e || !e.toFile) { oublier.run(tbl, rid); continue; }
    const row = db.prepare(`SELECT * FROM ${tbl} WHERE rowid = ?`).get(rid);
    if (!row) {
      /* La ligne a été écrite puis supprimée avant qu'on passe : c'est au balayage de retirer
         son fichier, puisque lui seul sait comparer le dossier aux lignes restantes. */
      db.prepare('INSERT INTO store_menage (tbl) VALUES (?)').run(tbl);
      oublier.run(tbl, rid);
      continue;
    }
    /* UNE LIGNE QUI NE SAIT PAS ENCORE DEVENIR UN FICHIER N'EST PAS UNE PANNE. Une review dont
       la merge request vient d'être supprimée, une passe dont la session ne se résout pas encore :
       on la LAISSE DANS LA FILE, et le passage suivant réessaiera. Ce qui ne doit jamais
       arriver, c'est qu'une erreur ici fasse échouer la requête qui l'a déclenchée.
       C'était l'intention, et elle ne s'appliquait pas : un `oublier.run()` inconditionnel
       suivait le `catch` et retirait la ligne de la file de toute façon. Une passe dont le
       chemin n'avait pas pu être calculé disparaissait donc POUR TOUJOURS — le fichier n'était
       jamais écrit, la file était vide, et rien ne le disait. Vu de l'équipe : un suivi qui
       n'arrive jamais chez personne.
       Et la condition regardait la mauvaise moitié des erreurs : le « pas encore » typique est
       `store-registry: champ « session » manquant`, qui ne porte pas le préfixe `store :`. */
    let garder = false;
    try {
      poser(tbl, row, ctx);
      prevenir(tbl, row, 'ecrit');
      bilan.ecrits += 1;
    } catch (err) {
      const message = String((err && err.message) || err);
      garder = /^store :|^store-registry:/.test(message);
      /* CE QU'ON JETTE, ON LE DIT. Une ligne qui ne pourra jamais devenir un fichier est un
         défaut de programme, pas un état transitoire : la taire, c'est ce qui a permis à deux
         suivis de s'évaporer sans laisser de trace. Une fois par ligne et par processus, pour
         ne pas transformer un détail en tapis de journal. */
      const cle = `${tbl}#${rid}`;
      if (!signales.has(cle)) {
        signales.add(cle);
        console.log(`[store] ${cle} ${garder ? 'pas encore écrivable' : 'ne peut pas devenir un fichier'} : ${message}`);
      }
    }
    if (!garder) oublier.run(tbl, rid);
  }

  for (const tbl of menages) {
    bilan.supprimes += balayer(tbl, ctx);
    db.prepare('DELETE FROM store_menage WHERE tbl = ?').run(tbl);
  }
  return bilan;
}

/**
 * LE BALAYAGE. Une suppression ne peut pas dire quel fichier retirer — le chemin se calcule en
 * JavaScript, pas en SQL. On compare donc ce que le dossier contient à ce que les lignes
 * RESTANTES devraient produire, et on retire la différence. C'est plus coûteux qu'une
 * suppression ciblée, mais ça ne tourne qu'après une suppression, et surtout : c'est le seul
 * moyen de garantir qu'il ne reste jamais un fichier orphelin — lequel ferait revenir l'objet à
 * la prochaine hydratation.
 */
function balayer(table, ctx = contexte()) {
  const e = registre.pour(table);
  if (!e || !e.chemin || !e.toFile || filtre.exclue(table)) return 0;
  const attendus = new Set();
  for (const row of db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()) {
    /* Une ligne qui ne se partage plus NE PROTÈGE PLUS SES FICHIERS : c'est ainsi que le
       balayage retire du dépôt une page qu'on vient de décocher, même si personne n'a pensé
       à la retirer nommément. */
    if (!partageable(table, row, ctx)) continue;
    try {
      for (const f of fichiersDe(table, row, ctx)) attendus.add(f.chemin);
      for (const b of binairesDe(table, row, ctx)) attendus.add(b.chemin);
    } catch { /* une ligne incomplète ne protège aucun fichier : le balayage retirera le sien */ }
  }
  /* On ne balaie que sous la RACINE du gabarit — `notes/`, `reviews/`, `sessions/` —, et jamais
     tout le dépôt : deux tables peuvent partager un dossier (les trois saveurs de session), et
     un balayage trop large effacerait les fichiers de la voisine. */
  const racine = e.chemin.split('/')[0];
  if (racine.includes('{')) return 0;
  const motif = motifDe(e);
  const aRetirer = [];
  /* UN CACHE PAR PASSAGE, PAS PLUS : `depotDuFichier` lit et parse un fichier candidat pour les
     tables scopées par CONTENU (`rules/`, `sessions/`) — et depuis que ce poste n'hydrate plus
     les dépôts qu'il ne suit pas, ce sont justement ceux-là qui restent candidats à CHAQUE
     balayage, sans jamais être retirés. Sur un dépôt d'équipe de plusieurs milliers de sessions,
     relire chaque passe ET sa session parente à chaque suppression aurait fait des milliers de
     lectures disque synchrones dans le chemin d'une requête. Le cache vit le temps d'un seul
     `balayer()` — plusieurs passes d'une même session partagent une seule lecture du parent. */
  const cachePortee = new Map();
  for (const relatif of listerFichiers(racine)) {
    if (attendus.has(relatif)) continue;
    const nom = canonique(e, relatif);
    if (!motif.test(nom)) continue;          // un fichier d'une autre table : ce n'est pas le nôtre
    if (attendus.has(nom) || filtre.echu(nom)) continue;   // échu ICI : il reste à l'équipe
    /* UN FICHIER QUI DÉSIGNE UN DÉPÔT QUE CE POSTE NE SUIT PAS N'EST PAS À LUI DE LE JUGER.
       `repo` est locale depuis peu : ce poste n'hydrate plus les MR, reviews, convergences,
       sessions et pièces jointes des dépôts qu'il ne suit pas — leur absence d'ici ne veut donc
       plus dire « supprimées », mais « jamais connues ». Sans ce garde, la suppression d'UNE de
       ses propres lignes (ou la cascade d'un dépôt qu'il retire) balayait tout le reste de la
       racine — le travail de dépôts qu'il n'a jamais suivis — et poussait sa disparition à toute
       l'équipe. */
    const depot = depotDuFichier(e, nom, cachePortee);
    if (depot !== undefined && !ctx.repoId(depot)) continue;
    aRetirer.push(relatif);
  }
  /* UNE TABLE VIDE NE VIDE PAS LE DÉPÔT. Le pendant exact du garde-fou de l'hydratation, dans
     l'autre sens : si plus AUCUNE ligne ne protège de fichier et que le dépôt en porte une
     dizaine, ce n'est pas qu'on vient de tout supprimer à la main — c'est que cette base-ci ne
     sait pas encore ce que le dépôt contient (base neuve, hydratation pas encore faite). Le
     balayage y effacerait le travail de toute l'équipe, et le pousserait. Supprimer sa dernière
     note, elle, retire un ou deux fichiers : ce cas-là passe toujours. */
  if (!attendus.size && aRetirer.length >= 10) {
    console.log(`[store] balayage de « ${table} » refusé : ${aRetirer.length} fichier(s) dans le dépôt et aucune ligne ici — base non hydratée, pas objets supprimés`);
    return 0;
  }
  for (const relatif of aRetirer) supprimerFichier(relatif);
  return aRetirer.length;
}

/**
 * RETIRER UN DÉPÔT DE SES DÉPÔTS SUIVIS NE LE RETIRE PAS DES LISTES DE L'ÉQUIPE. La cascade SQL
 * emporte les lignes `verifier_repo` et `agent_repo` de ce dépôt (et `mr_link` n'en garde qu'un
 * `repo_id` orphelin, que `repoRef` ne sait plus nommer) : réécrits, le vérificateur, l'agent et
 * la MR repartiraient SANS lui, chez des collègues qui le suivent encore — la couverture ou le
 * périmètre amputé que la marge empêche déjà à l'import. À appeler AVANT `DELETE FROM repo` :
 * les membres passent dans la marge de leur parent (voir `margeInconnue`), et les `mr_link`
 * sont retirés pour qu'un `repo_id` réattribué ne les rattache pas à un autre dépôt.
 */
function verserEnMarge(repoId) {
  const repo = db.prepare('SELECT id, forge, project FROM repo WHERE id = ?').get(Number(repoId));
  if (!repo) return;
  const ref = `${repo.forge || 'gitlab'}/${repo.project}`;
  const specs = [
    ['verifier_repo', 'verifier', 'verifier_id', (r) => ({ repo: ref, mode: r.mode })],
    ['agent_repo', 'agent', 'agent_id', (r) => ({ repo: ref, branch: r.branch || null, role: r.role })],
    ['mr_link', 'mr', 'mr_id', (r) => ({ repo: ref, branch: r.branch || null })],
    /* La cible telle que la session l'écrit dans son fichier : on demande son `toFile` à la
       session plutôt que de recopier ses champs ici. */
    ['task_target', 'task', 'task_id', (r, p) => (registre.pour('task').toFile(p, ctx).targets || [])
      .find((t) => t.uid === r.uid)],
  ];
  const ctx = contexte();
  const lire = db.prepare("SELECT value FROM local_state WHERE kind = 'store_hors_perimetre' AND ref = ? AND key = ?");
  const ecrire = db.prepare(`INSERT INTO local_state (kind, ref, key, value, updated_at)
    VALUES ('store_hors_perimetre', ?, ?, ?, ?)
    ON CONFLICT (kind, ref, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`);
  db.transaction(() => {
    for (const [fille, parent, colonne, item] of specs) {
      for (const r of db.prepare(`SELECT * FROM ${fille} WHERE repo_id = ?`).all(repo.id)) {
        const p = db.prepare(`SELECT * FROM ${parent} WHERE id = ?`).get(r[colonne]);
        if (!p || !p.uid) continue;
        const membre = item(r, p);
        if (!membre) continue;
        const brut = lire.get(p.uid, fille);
        let marge = [];
        try { marge = brut ? JSON.parse(brut.value) : []; } catch { marge = []; }
        if (!Array.isArray(marge)) marge = [];
        if (!marge.some((x) => x && x.repo === ref && x.uid === membre.uid)) marge.push(membre);
        ecrire.run(p.uid, fille, JSON.stringify(marge), new Date().toISOString());
      }
    }
    db.prepare('DELETE FROM mr_link WHERE repo_id = ?').run(repo.id);
  })();
}

/* ---------- 6. Export complet ---------- */

/* Les tables qui portent leur propre fichier, parents avant enfants. `mr` en fait partie bien
   qu'elle soit un CACHE : la forge fait foi de son titre et de ses branches, mais l'état du
   travail du relecteur — « à traiter », « reviewée », le contexte saisi à la main — est
   exactement ce qu'une équipe a intérêt à partager. Ce sont ses `partagees` qui partent, et
   elles seules. */
/* La famille sous laquelle l'aperçu du rattachement compte une table : c'est aussi la clé de son
   libellé, `datasync.apercu.<famille>`. Une table partagée absente d'ici s'affichait sous son nom
   brut de clé de traduction — un test vérifie que chaque table de `tablesFichier()` a la sienne. */
const GROUPES_APERCU = {
  mr: 'mrs', review: 'reviews', review_version: 'reviews', finding: 'reviews',
  convergence_run: 'reviews', review_rule: 'rules', verifier: 'verifiers', verification: 'verifiers',
  agent: 'agents', agent_knowledge: 'agents', task: 'sessions', local_task: 'sessions',
  question: 'sessions', agent_pass: 'sessions', piece_jointe: 'sessions', session_message: 'sessions',
  note_page: 'notes', todo: 'todos', lot: 'lots', config: 'settings',
  repo_group: 'repo_groups', ticket_spec: 'specs', ticket_spec_version: 'specs',
};
const groupeApercu = (table) => GROUPES_APERCU[table] || table;

const tablesFichier = () => registre.REGISTRE
  .filter((e) => (e.famille === 'P' || (e.partagees || []).length) && e.chemin && e.toFile)
  .map((e) => e.table);

/** (Ré)écrit le marqueur de format. Le dépôt doit pouvoir se présenter avant d'être lu. */
function marquer() {
  const version = (() => {
    try { return require('../../package.json').version; } catch { return '?'; }
  })();
  ecrireFichier(MARQUEUR, serialize({ created_by: `mergerie ${version}`, schema: SCHEMA }));
}

/** Vérifie qu'on sait lire ce dépôt. Un format plus récent est refusé, pas hydraté à moitié. */
function verifierFormat() {
  const brut = lireFichier(MARQUEUR);
  if (!brut) return { ok: true, neuf: true };
  let doc = null;
  try { doc = JSON.parse(brut); } catch { return { ok: false, raison: 'marqueur illisible' }; }
  const n = Number(doc.schema);
  if (!Number.isFinite(n)) return { ok: false, raison: 'marqueur sans version de format' };
  if (n > SCHEMA) return { ok: false, raison: `format ${n} — mettez Mergerie à jour (cette version lit ${SCHEMA})` };
  return { ok: true, neuf: false };
}

/* LE DÉPÔT SE PRÉSENTE DÈS SA PREMIÈRE LIGNE. Sans marqueur, un dossier de fichiers ne dit pas
   quel format il parle, et la version suivante de Mergerie ne saurait pas s'il faut le migrer ou
   le refuser. On l'écrit donc au chargement s'il manque — et JAMAIS s'il existe : écraser un
   marqueur plus récent que ce qu'on sait lire, ce serait se donner la permission de l'abîmer. */
if (!existe(MARQUEUR)) marquer();

/* CE QUI A ÉTÉ PARTAGÉ ET NE DOIT PLUS L'ÊTRE DOIT EN SORTIR.
 *
 * Quatre onglets sont redevenus locaux — Docker, Git, Jira, et l'ancien onglet de CI devenu plugin : ils décrivent une machine,
 * ses accès et sa façon de travailler, pas un travail accumulé. Leurs fichiers, eux, sont déjà dans le dépôt des équipes qui
 * ont synchronisé avant ce changement, et rien ne les en retirerait : le balayage ne connaît
 * que les tables qui écrivent encore, et une table devenue locale n'en fait plus partie. Ils
 * resteraient donc là, et la prochaine hydratation d'un collègue les reposerait chez lui.
 * On les retire donc UNE FOIS, au premier démarrage qui suit. Les dépôts suivis sont remis dans
 * la file pour que leur fichier se réécrive sans son ancien bloc de jobs liés. */
const RACINES_RETIREES = ['git-commands', 'git-ops', 'docker-backups', 'jira'];
{
  const fait = db.prepare(
    "SELECT 1 FROM local_state WHERE kind = 'data' AND ref = 'depot' AND key = 'menus_locaux'",
  ).get();
  if (!fait) {
    let n = 0;
    for (const racine of RACINES_RETIREES) {
      for (const relatif of listerFichiers(racine)) { supprimerFichier(relatif); n += 1; }
    }
    if (n) console.log(`[store] ${n} fichier(s) d'onglets redevenus locaux retirés du dépôt`);
    try {
      db.prepare("INSERT INTO store_sale (tbl, rid) SELECT 'repo', rowid FROM repo").run();
    } catch { /* la file sera remplie au prochain démarrage */ }
    db.prepare(`INSERT INTO local_state (kind, ref, key, value, updated_at)
      VALUES ('data', 'depot', 'menus_locaux', '1', ?)`).run(new Date().toISOString());
  }
}

/* LA LISTE DES DÉPÔTS SUIVIS REJOINT LA MÊME FAMILLE, PLUS TARD, DONC À PART.
 *
 * `repo` (et `repo_link`, sa liste de projets liés) partait dans le dépôt d'équipe, nommée par
 * sa clé naturelle : ajouter un dépôt sur un poste le faisait apparaître chez tout le monde, avec
 * son clonage et la découverte de ses merge requests au démarrage suivant, sans case à cocher pour
 * le refuser. Ce que chacun suit est une décision de poste, pas un travail accumulé — le même
 * raisonnement que pour Docker, Git et Jira ci-dessus, sur un calendrier différent, d'où
 * un second passage plutôt qu'une entrée de plus dans `RACINES_RETIREES` : un poste déjà à jour du
 * premier ne doit pas sauter le second. Les fichiers déjà poussés restent dans le dépôt jusqu'à ce
 * retrait, sans quoi ils reviendraient chez un collègue à sa prochaine synchronisation ; ce que ce
 * poste suit, lui, ne bouge pas — retiré du dépôt d'équipe, `repo` continue d'exister en local. */
{
  const fait = db.prepare(
    "SELECT 1 FROM local_state WHERE kind = 'data' AND ref = 'depot' AND key = 'repos_locaux'",
  ).get();
  if (!fait) {
    let n = 0;
    for (const relatif of listerFichiers('repos')) { supprimerFichier(relatif); n += 1; }
    if (n) console.log(`[store] ${n} fichier(s) de dépôts suivis, redevenus locaux, retirés du dépôt`);
    db.prepare(`INSERT INTO local_state (kind, ref, key, value, updated_at)
      VALUES ('data', 'depot', 'repos_locaux', '1', ?)`).run(new Date().toISOString());
  }
}

/* CE QUE L'EXPORT FERAIT, SANS LE FAIRE.
 *
 * On compose en mémoire exactement ce que `exporterTout` écrirait, et on le compare à ce que le
 * dépôt porte déjà : un fichier absent est un ajout, un fichier différent une modification, un
 * fichier identique ne bougera pas (git ne verra rien). Ce qui ne figure pas dans la liste n'est
 * pas touché — et c'est là que vivent les documents des collègues : l'export ÉCRIT, il ne
 * supprime jamais, d'où `supprimes: 0` qui n'est pas une approximation mais une propriété.
 * Rien n'est écrit sur le disque par cette fonction : c'est toute la raison de son existence. */
function apercuExport() {
  const ctx = contexte();
  const attendus = new Map();
  for (const table of tablesFichier()) {
    for (const row of db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()) {
      if (!partageable(table, row, ctx)) continue;
      try {
        for (const f of fichiersDe(table, row, ctx)) attendus.set(f.chemin, f.contenu);
        for (const b of binairesDe(table, row, ctx)) attendus.set(b.chemin, null);
      } catch { /* une ligne qui ne sait pas encore devenir un fichier ne compte pas */ }
    }
  }
  let nouveaux = 0;
  let modifies = 0;
  let identiques = 0;
  for (const [chemin, contenu] of attendus) {
    if (contenu === null) { (existe(chemin) ? identiques++ : nouveaux++); continue; }  // binaire : on ne relit pas des Mo
    const actuel = lireFichier(chemin);
    if (actuel === null) nouveaux += 1;
    else if (actuel === contenu) identiques += 1;
    else modifies += 1;
  }
  const intacts = listerFichiers().filter((f) => f !== MARQUEUR && !attendus.has(f)).length;
  return { nouveaux, modifies, identiques, intacts, supprimes: 0 };
}

/** Écrit TOUT ce qui est partagé. Le point de départ d'une équipe, et le filet d'un doute. */
function exporterTout() {
  marquer();
  const ctx = contexte();
  const compte = {};
  for (const table of tablesFichier()) {
    /* `rowid` et non `id` : `jira_watch` est nommée par la clé du ticket et n'a pas de colonne
       `id`, pas plus que `config`. `rowid` existe partout et donne l'ordre d'insertion. */
    const rows = db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()
      .filter((row) => partageable(table, row, ctx));
    for (const row of rows) poser(table, row, ctx);
    compte[table] = rows.length;
  }
  return compte;
}

module.exports = {
  SCHEMA,
  verserEnMarge,
  surEcriture,
  ecouler,
  enRetard,
  balayer,
  MARQUEUR,
  serialize,
  contexte,
  cheminDe,
  cheminSur,
  jumeau,
  fichiersDe,
  binairesDe,
  copierBinaire,
  ecrire,
  supprimer,
  rafraichir,
  ecrireFichier,
  supprimerFichier,
  lireFichier,
  existe,
  listerFichiers,
  tablesFichier,
  partageable,
  apercuExport,
  groupeApercu,
  marquer,
  verifierFormat,
  exporterTout,
};

/* ---------- 7. Hydrater : des fichiers vers SQLite ----------
 *
 * Le chemin inverse, et le plus délicat : ce qui arrive vient d'un AUTRE poste, où les
 * identifiants entiers n'ont pas la même valeur. Trois règles le gouvernent :
 *
 *   — UPSERT, jamais « tout effacer puis tout réinsérer ». Un `DELETE` en cascade emporterait
 *     les merge requests d'un dépôt, les préférences locales rattachées, le cache.
 *   — LES RÉFÉRENCES SE RÉSOLVENT PAR CLÉ NATURELLE, et une référence qui ne se résout pas n'est
 *     jamais devinée : elle est mise de côté et retentée en fin de passe (une sous-page qui
 *     arrive avant son parent), puis abandonnée. Perdre un lien vaut mieux que pointer à côté.
 *   — UN FICHIER SUPPRIMÉ SUPPRIME SA LIGNE, par son uid.
 */

/** Le motif de fichier d'une table, en expression régulière, pour reconnaître un chemin. */
function motifDe(e) {
  const source = e.chemin
    .split(/(\{\w+\})/)
    .map((bout) => (/^\{\w+\}$/.test(bout)
      // Un segment de gabarit ne traverse pas les `/` — sauf `{project}`, qui EST un chemin
      // (`acme/sous-groupe/web`) : c'est la seule clé naturelle à plusieurs segments.
      ? (bout === '{project}' ? '(.+)' : '([^/]+)')
      : bout.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    .join('');
  return new RegExp(`^${source}$`);
}

/** Le dépôt d'une session, par sa première cible — la même règle que `task.porteeRepo`,
    appliquée ici au fichier de session lui-même plutôt qu'à un document qui le désigne. */
const depotDeLaSession = (doc) => ((doc.targets || [])[0] && doc.targets[0].repo) || undefined;

/**
 * LE DÉPÔT QUE CE FICHIER DÉSIGNE, pour que `balayer()` sache s'il a voix au chapitre.
 * `undefined` : la table n'est pas scopée par dépôt (ou ce document-ci ne l'est pas — une règle
 *   de review sans dépôt limité, une passe hors dépôt ou de question libre, par exemple) — le
 *   balayage juge comme avant, sur les lignes restantes.
 * Une chaîne, ou `null` : la table EST scopée par dépôt. `null` — gabarit qui ne matche pas,
 * fichier illisible — se traite comme un dépôt inconnu : PAR PRUDENCE, on ne balaie pas ce qu'on
 * ne sait pas juger.
 * `e.porteeRepo === 'chemin'` : le gabarit porte `{forge}` et `{project}`, on les relit du nom de
 * fichier (`mr`, `review`, `review_version`). Une fonction qui rend une CHAÎNE : on relit le
 * CONTENU du fichier — le dépôt n'est pas dans le chemin (`review_rule` par son champ `repo`,
 * `task` par la première cible de `targets`, `convergence_run` par le dépôt de sa référence de
 * MR). Une fonction qui rend `{ parent }` : le dépôt n'est même pas dans CE fichier, mais dans
 * celui de son PARENT (`agent_pass`, `piece_jointe` — une passe ou une pièce jointe d'une session
 * de codage suit le dépôt de cette session).
 * `cache`, PARTAGÉ PAR TOUT UN `balayer()` : plusieurs passes d'une même session ne relisent le
 * fichier de leur parent qu'une fois.
 */
function depotDuFichier(e, nom, cache) {
  if (!e.porteeRepo) return undefined;
  if (e.porteeRepo === 'chemin') {
    const champs = (e.chemin.match(/\{(\w+)\}/g) || []).map((x) => x.slice(1, -1));
    const m = motifDe(e).exec(nom);
    if (!m) return null;
    const valeurs = Object.fromEntries(champs.map((c, i) => [c, m[i + 1]]));
    return (valeurs.forge && valeurs.project) ? `${valeurs.forge}/${valeurs.project}` : null;
  }
  if (cache && cache.has(nom)) return cache.get(nom);
  const lireDoc = (chemin) => {
    if (cache && cache.has(`doc:${chemin}`)) return cache.get(`doc:${chemin}`);
    let doc = null;
    try { doc = JSON.parse(lireFichier(chemin)); } catch { /* illisible : `doc` reste `null` */ }
    if (cache) cache.set(`doc:${chemin}`, doc);
    return doc;
  };
  /* `nom` DÉSIGNE LE CORPS (`.md`) pour une table à document Markdown (`agent_pass`) : ses
     métadonnées — dont `session` — vivent dans le `.json` jumeau, jamais dans le texte lui-même. */
  const doc = lireDoc(e.corps ? jumeau(nom) : nom);
  let resultat;
  if (!doc) {
    resultat = null;
  } else {
    const r = e.porteeRepo(doc);
    if (r && typeof r === 'object') {
      /* UN PARENT ABSENT N'EST PAS UN DÉPÔT INCONNU, C'EST UNE SESSION SUPPRIMÉE : rien à
         protéger, le balayage doit juger comme avant. Le confondre avec un parent illisible
         (fichier présent mais corrompu, où la prudence s'impose) laissait les passes et pièces
         jointes d'une session supprimée dans le dépôt d'équipe pour toujours — orphelines et
         signalées à chaque hydratation, alors que leur propriétaire les avait retirées. */
      if (!existe(r.parent)) resultat = undefined;
      else { const parentDoc = lireDoc(r.parent); resultat = parentDoc ? depotDeLaSession(parentDoc) : null; }
    } else {
      resultat = r || undefined;
    }
  }
  if (cache) cache.set(nom, resultat);
  return resultat;
}

/** À quelle table appartient ce fichier ? `null` s'il n'est à personne (le marqueur, un binaire). */
function tablePour(relatif) {
  const candidates = registre.REGISTRE.filter((e) => (e.famille === 'P' || (e.partagees || []).length)
    && e.chemin && e.toFile);
  /* DEUX PASSES, et l'ordre compte. `reviews/…/218/review.json` est le fichier de la review
     COURANTE ; lu comme le `.json` jumeau d'un document Markdown, il passerait pour une version
     nommée « review ». On essaie donc d'abord les correspondances directes, et seulement ensuite
     les jumeaux. */
  for (const e of candidates) if (motifDe(e).test(relatif)) return e.table;
  for (const e of candidates) {
    if (e.corps && motifDe(e).test(relatif.replace(/\.json$/, '.md'))) return e.table;
  }
  return null;
}

/** Le `.md` d'une entité Markdown, depuis l'un ou l'autre de ses deux fichiers. */
const versMd = (relatif) => (relatif.endsWith('.json') ? relatif.replace(/\.json$/, '.md') : relatif);

/* LE FICHIER QUI NOMME L'ENTITÉ. Pour un document Markdown, c'est son `.md` — son `.json`
   jumeau désigne la même chose. Pour tout le reste, c'est le fichier lui-même : appliquer
   `versMd` à `todos/<uid>.json` en ferait un `.md` qui ne correspond à aucun gabarit, et le
   fichier ne serait plus reconnu — ni pour l'hydrater, ni pour le balayer. */
const canonique = (e, relatif) => (e && e.corps ? versMd(relatif) : relatif);

/** Relit le document complet d'une entité depuis ses fichiers. `null` s'il a disparu. */
/* ---------- Ce qu'on accepte de lire dans le dépôt de données ----------
 *
 * LE DÉPÔT EST ÉCRIT PAR D'AUTRES. Le store y pose des fichiers réguliers, de taille raisonnable,
 * au format qu'il connaît ; tout ce qui s'en écarte vient d'ailleurs et n'est pas lu :
 *   — un LIEN SYMBOLIQUE : `rapport.md -> ~/.ssh/id_rsa` ferait recopier une clé privée dans la
 *     base, puis dans le prochain export — chez toute l'équipe ;
 *   — un fichier DÉMESURÉ : un rapport fait quelques centaines de Ko, cinquante Mo sont une
 *     attaque ou un accident, et dans les deux cas ils ne doivent pas remplir la mémoire ;
 *   — un document dont un champ n'a pas la forme attendue : un `iid` qui n'est pas un entier
 *     finissait rendu tel quel à l'écran (`7<img onerror=…>`), une `web_url` en `javascript:`
 *     devenait un lien cliquable.
 * Un tel document est SIGNALÉ ET SAUTÉ — jamais traité comme supprimé : un fichier refusé ne doit
 * pas faire disparaître la ligne qu'il portait. */
const TAILLE_MAX_DOCUMENT = 8 * 1024 * 1024;

function lireFichierImport(relatif) {
  const chemin = absolu(relatif);
  let st;
  try { st = fs.lstatSync(chemin); } catch { return null; }          // absent : c'est une disparition
  if (st.isSymbolicLink()) throw new Error(`store : ${relatif} est un lien symbolique — refusé`);
  if (!st.isFile()) return null;
  if (st.size > TAILLE_MAX_DOCUMENT) {
    throw new Error(`store : ${relatif} pèse ${Math.round(st.size / 1e6)} Mo — refusé (plafond ${TAILLE_MAX_DOCUMENT / 1e6} Mo)`);
  }
  return fs.readFileSync(chemin, 'utf8');
}

const ENTIERS = ['iid', 'mr_iid', 'existing_mr_iid', 'n', 'position'];
const URLS_WEB = ['web_url', 'mr_url'];
/* Les listes FERMÉES de ce qui décide d'une exécution. Une valeur hors liste ne serait pas une
   variante : ce serait une option que le code ne sait pas traiter — ou une injection. */
const ENUMS = {
  verifier: { kind: ['commands', 'script'] },
  agent: { kind: ['explore', 'code'], permission_mode: ['acceptEdits', 'plan', 'dontAsk', 'default', null, ''] },
  mr: { status: ['to_review', 'reviewed', 'done'] },
  review_version: { findings_check: ['verified', 'unverified', null] },
};
const MODES_DEPOT = ['worktree', 'in_place'];

function champInvalide(obj, cheminParent = '') {
  if (!obj || typeof obj !== 'object') return null;
  for (const c of ENTIERS) {
    if (obj[c] === undefined || obj[c] === null || obj[c] === '') continue;
    if (!/^-?\d+$/.test(String(obj[c]))) return `${cheminParent}${c} n’est pas un entier`;
  }
  for (const c of URLS_WEB) {
    if (obj[c] === undefined || obj[c] === null || obj[c] === '') continue;
    if (!/^https?:\/\//i.test(String(obj[c]))) return `${cheminParent}${c} n’est pas une adresse http(s)`;
  }
  return null;
}

/** Rend la raison d'un refus, ou `null` si le document a la forme attendue. */
function validerDocument(table, doc) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return 'le document n’est pas un objet';
  const direct = champInvalide(doc);
  if (direct) return direct;
  for (const [cle, valeur] of Object.entries(doc)) {
    if (!Array.isArray(valeur)) continue;
    for (const item of valeur) {
      const r = champInvalide(item, `${cle}[].`);
      if (r) return r;
    }
  }
  for (const [champ, admis] of Object.entries(ENUMS[table] || {})) {
    if (doc[champ] === undefined) continue;
    if (!admis.includes(doc[champ])) return `${champ} « ${String(doc[champ]).slice(0, 40)} » hors de la liste admise`;
  }
  if (table === 'verifier' && Array.isArray(doc.repos)) {
    const mauvais = doc.repos.find((r) => r && r.mode && !MODES_DEPOT.includes(r.mode));
    if (mauvais) return `repos[].mode « ${String(mauvais.mode).slice(0, 40)} » hors de la liste admise`;
  }
  /* Une chaîne par ligne — ou, pour une commande GLOBALE, un objet `{ command, global, repo }` dont
     la commande est une chaîne. Rien d'autre : un objet quelconque n'a pas à passer la porte. */
  const ligneAdmise = (c) => typeof c === 'string'
    || (c && typeof c === 'object' && !Array.isArray(c) && typeof c.command === 'string'
      && (c.repo == null || typeof c.repo === 'string') && (c.global == null || typeof c.global === 'boolean'));
  if (table === 'verifier' && doc.commands !== undefined
    && (!Array.isArray(doc.commands) || doc.commands.some((c) => !ligneAdmise(c)))) {
    return 'commands n’est pas une liste de chaînes (ou d’objets { command, global, repo })';
  }
  return null;
}

function lireDocument(table, relatif) {
  const e = registre.pour(table);
  if (!e.corps) {
    const brut = lireFichierImport(relatif);
    if (brut === null) return null;
    try { return JSON.parse(brut); } catch { throw new Error(`store : ${relatif} illisible (JSON)`); }
  }
  const md = versMd(relatif);      // ici l'entité a forcément un corps : on est dans la branche `e.corps`
  const corps = lireFichierImport(md);
  const metaBrut = lireFichierImport(jumeau(md));
  if (corps === null && metaBrut === null) return null;
  let meta = {};
  if (metaBrut !== null) {
    try { meta = JSON.parse(metaBrut); } catch { throw new Error(`store : ${jumeau(md)} illisible (JSON)`); }
  }
  return { ...meta, [e.corps]: corps === null ? '' : corps };
}

/** Écrit une ligne dans SQLite par son `uid` : insertion ou mise à jour, jamais de doublon. */
function upsert(table, row) {
  /* `config` n'a ni `uid` ni plusieurs lignes : c'est LA ligne des réglages. On la met à jour
     en place — un `INSERT … ON CONFLICT (uid)` n'aurait rien sur quoi s'appuyer. */
  if (table === 'config') {
    const champs = Object.keys(row).filter((c) => c !== 'id');
    if (champs.length) {
      db.prepare(`UPDATE config SET ${champs.map((c) => `${c} = @${c}`).join(', ')} WHERE id = 1`).run(row);
    }
    return db.prepare('SELECT * FROM config WHERE id = 1').get();
  }
  /* SUR QUOI SE FAIT LE RAPPROCHEMENT. Presque partout, l'`uid` : c'est l'identité qui survit au
     partage. Quelques tables n'en ont pas parce qu'elles portent déjà une clé naturelle qui a le
     même sens partout — un ticket Jira est `PROJ-1408` chez tout le monde. */
  const e = registre.pour(table);
  const cle = e && e.uidPropre ? 'uid' : (e && e.cle) || 'uid';
  const colonnes = Object.keys(row).filter((c) => c !== 'id');
  const set = colonnes.filter((c) => c !== cle).map((c) => `${c} = excluded.${c}`).join(', ');

  /* DEUX POSTES, LE MÊME OBJET, DEUX UID. C'est le cas du poste qui rejoint : il a installé le
     même agent livré (« Documentaliste »), écrit la même page de notes, suivi le même dépôt —
     chacun avec un uid tiré chez lui. Le fichier, lui, est nommé par la CLÉ NATURELLE
     (`agents/documentaliste/`, `notes/deploiement-prod.md`, `repos/gitlab/eq__api.json`) : deux
     fichiers de même nom sont le même document, il ne peut pas y en avoir deux.
     Le cas le plus courant n'est même pas celui-là : DEUX POSTES DÉCOUVRENT LA MÊME MERGE
     REQUEST chez la forge, chacun lui donnant son uid. Le premier qui la reviewe la partage, et
     le second ne pouvait pas la recevoir — `UNIQUE(repo_id, iid)`. Sa relecture n'arrivait
     jamais, alors que c'est exactement ce qu'une équipe attend du partage.
     Sans ce rapprochement, l'insertion butait sur l'unicité de la clé — « UNIQUE constraint
     failed: agent.slug » — et faisait échouer tout le rattachement, donc l'arrivée de TOUT le
     reste. La ligne locale adopte donc l'identité du dépôt : c'est lui qui fait foi, et l'uid
     local n'était qu'une identité parallèle pour ce que l'équipe connaît déjà. */
  const naturelle = registre.cleNaturelle(table);
  if (naturelle && row.uid && naturelle.every((c) => row[c] != null)) {
    const homonyme = db.prepare(
      `SELECT id, uid FROM ${table} WHERE ${naturelle.map((c) => `${c} = ?`).join(' AND ')}`,
    ).get(...naturelle.map((c) => row[c]));
    if (homonyme && homonyme.uid !== row.uid) {
      db.prepare(`UPDATE ${table} SET ${colonnes.map((c) => `${c} = @${c}`).join(', ')} WHERE id = ${homonyme.id}`).run(row);
      return db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(homonyme.id);
    }
  }

  db.prepare(`INSERT INTO ${table} (${colonnes.join(', ')})
              VALUES (${colonnes.map((c) => `@${c}`).join(', ')})
              ON CONFLICT (${cle}) DO UPDATE SET ${set}`).run(row);
  return db.prepare(`SELECT * FROM ${table} WHERE ${cle} = ?`).get(row[cle]);
}

/**
 * Hydrate une liste de fichiers (chemins relatifs). Un fichier absent du disque est traité
 * comme supprimé. Rend un compte-rendu : ce qui est entré, ce qui est parti, ce qui manque.
 */
/* LE NUMÉRO DES DONNÉES REÇUES. Il avance quand une hydratation a posé ou retiré des lignes :
   `/api/status` le sert, et la page, qui l'interroge toutes les quelques secondes, sait ainsi
   qu'un collègue a changé quelque chose — sans lui, rien à l'écran ne suivait une synchro. */
let versionDonnees = 0;
function hydraterFichiers(relatifs) {
  const ctx = contexte();
  const bilan = { ecrits: 0, supprimes: 0, orphelins: [] };

  /* CE QUI ATTENDAIT DÉJÀ DANS LA FILE N'EST PAS À NOUS. On vide la file à la fin — les lignes
     que l'hydratation vient d'écrire n'ont pas à être réexportées —, mais ce vidage emportait
     aussi ce qui attendait AVANT : une ligne gardée faute de dépendance résolue, et tout ce
     qu'un traitement de fond avait écrit sans qu'aucune requête ne l'écoule. Ces fichiers-là
     n'auraient plus été écrits qu'à la prochaine modification de leur ligne, c'est-à-dire
     peut-être jamais. On relève donc la file d'avant, et on la remet. */
  const fileDAvant = db.prepare('SELECT DISTINCT tbl, rid FROM store_sale').all();
  const menagesDAvant = db.prepare('SELECT DISTINCT tbl FROM store_menage').all().map((r) => r.tbl);

  /* DANS L'ORDRE DU REGISTRE, PARENTS D'ABORD. Git rend ses fichiers par ordre alphabétique :
     `convergences/` arrive avant `mrs/`, qui arrive avant `repos/`. Hydrater dans cet ordre-là
     obligerait à trois passes de rattrapage pour une chaîne dépôt → merge request → review.
     Le registre, lui, est écrit dans l'ordre des dépendances — on s'en sert. */
  const rang = new Map(registre.REGISTRE.map((e, i) => [e.table, i]));
  const vus = new Set();
  const aPoser = [];
  for (const relatif of relatifs) {
    const table = tablePour(relatif);
    if (!table) continue;
    // P5 : fermée par la politique, ou échue ici — ni lue ni retirée ; sous une pierre tombale, retirée plus bas.
    const canon = canonique(registre.pour(table), relatif);
    if (filtre.exclue(table) || filtre.echu(canon) || filtre.tombe(canon)) continue;
    const cle = `${table}::${canonique(registre.pour(table), relatif)}`;
    if (vus.has(cle)) continue;            // les deux fichiers d'un document ne comptent qu'une fois
    vus.add(cle);
    aPoser.push({ table, relatif });
  }
  aPoser.sort((a, b) => (rang.get(a.table) - rang.get(b.table)));
  /* LES PIERRES TOMBALES (P5) : une suppression VOULUE par l'administration, dite explicitement — elle échappe donc
     au garde-fou des disparitions massives, et un collègue qui a encore la ligne ne la fait plus revenir. */
  const tombees = [];
  for (const t of relatifs.filter((r) => r.startsWith(`${filtre.TOMBES}/`))) {
    let chemin = null;
    try { chemin = JSON.parse(lireFichierImport(t) || 'null').chemin; } catch { /* illisible : ignorée */ }
    const table = chemin && filtre.cheminTombe(chemin) === t && tablePour(chemin);   // son nom est l'empreinte de son chemin
    if (table && !filtre.exclue(table)) tombees.push({ e: registre.pour(table), table, relatif: chemin });
  }
  // Authentifiées (signature), elles s'appliquent ; sinon, elles comptent comme des disparitions (garde-fou plus bas).
  if (filtre.tombesAuthentifiees()) for (const d of tombees.splice(0)) if (supprimerLigne(d.e, d.table, d.relatif)) bilan.supprimes += 1;

  /* UNE SYNCHRO NE VIDE PAS UNE BASE.
   *
   * « Un fichier parti emporte sa ligne » est juste pour UN document : quelqu'un a supprimé une
   * note, elle disparaît chez tout le monde. Appliquée à un dépôt qu'on vient de vider — une
   * remise à zéro, un `push --force` malheureux, un clone tronqué —, la même règle efface
   * reviews, sessions, agents et vérificateurs d'un coup, et la cascade SQL emporte le reste.
   * C'est arrivé, et ça ne doit plus pouvoir arriver : le travail de quelqu'un ne se supprime
   * pas parce qu'un fichier manque à l'appel.
   * On compare donc ce qui disparaît à ce qui RESTE. Un dépôt qui perd la moitié de ses
   * documents d'un coup n'est pas une suppression, c'est un accident : on refuse, on garde
   * tout, et on le DIT — l'écran de la synchro passe au rouge avec la raison. Rien n'est perdu
   * dans les deux sens : les fichiers manquants se réécrivent d'un « Cloner / rattacher ». */
  const disparus = [...tombees];
  const enAttente = [];
  for (const { table, relatif } of aPoser) {
    const e = registre.pour(table);
    /* REFUSÉ N'EST PAS DISPARU : un fichier illisible, un lien symbolique, un document hors de
       sa forme sont signalés et sautés — la ligne qu'ils portaient reste telle quelle ici. */
    let doc;
    try { doc = lireDocument(table, relatif); } catch (err) {
      bilan.orphelins.push(`${relatif} : ${(err && err.message) || err}`);
      continue;
    }
    if (doc === null) { disparus.push({ e, table, relatif }); continue; }
    const invalide = validerDocument(table, doc) || filtre.importer(table, canonique(e, relatif), doc);
    if (invalide) { bilan.orphelins.push(`${relatif} : refusé — ${invalide}`); continue; }
    if (e.cheminExact) {
      const m = motifDe(e).exec(canonique(e, relatif));
      const champs = (e.chemin.match(/\{(\w+)\}/g) || []).map((x) => x.slice(1, -1));
      // Des identifiants sans surprise : un nom que git citerait entre guillemets ne retrouverait pas son auteur.
      if (!m || champs.some((c, i) => String(doc[c]) !== m[i + 1] || !/^[0-9A-Za-z_-]{1,64}$/.test(m[i + 1]))) {
        bilan.orphelins.push(`${relatif} : refusé — le document ne désigne pas ce fichier`);
        continue;
      }
    }
    if (corpsAjoutSeul(table)) {
      const md = versMd(relatif);
      const sha = empreinte(doc[e.corps]);
      const connu = etat.lire(APPEND, md, 'sha');
      if (connu && connu !== sha) {
        bilan.orphelins.push(`${md} : modifié après sa création — ignoré, l'original reste celui qu'on lit`);
        continue;
      }
      if (!connu) etat.ecrire(APPEND, md, 'sha', sha);
    }
    /* MÊME GARDE, POUR UN DOCUMENT JSON ENTIER (plan_secure.md, lot C, S5) : `verification` et
       `piece_jointe` ne sont pas le format à deux fichiers de `corps` — `verdictImmuable` nomme
       les champs qui FONT le document ; ce qui vient après (`comment_posted_at`…) n'y figure
       pas exprès.
       UNE VÉRIFICATION EN COURS N'EST PAS ENCORE CE DOCUMENT — MAIS UNE EMPREINTE DÉJÀ CONNUE
       S'APPLIQUE TOUJOURS (revue de add-secure-layer-2, 2e passe) : `status` passe à `running`
       avant que `verdict` n'existe (`verifyrun.js`), et ce fichier-là est bien exporté
       entre-temps — fixer l'empreinte sur cette version SANS VERDICT refusait ensuite le verdict
       final comme « modifié après sa création ». Mais l'inverse est un trou : si le verdict est
       DÉJÀ figé et qu'un document « en cours » (sans verdict) revient ensuite pour le même uid —
       une synchro désynchronisée, ou une donnée forgée —, sauter la garde entière l'aurait
       effacé en silence, exactement la réécriture que ce mécanisme existe pour refuser. On ne
       s'abstient donc de figer une empreinte QUE tant qu'aucune n'est encore connue ; une fois
       connue, elle s'applique quel que soit l'état du document entrant. */
    const connuAvant = e.verdictImmuable ? etat.lire(APPEND, relatif, 'sha') : null;
    const verificationEnCours = e.table === 'verification' && !doc.finished_at && !doc.verdict;
    if (e.verdictImmuable && (connuAvant || !verificationEnCours)) {
      const champs = [...e.verdictImmuable, ...(e.verdictImmuableSiPresent || []).filter((c) => doc[c] != null)];
      const sha = empreinte(JSON.stringify(champs.map((champ) => (doc[champ] == null ? null : doc[champ]))));
      if (connuAvant && connuAvant !== sha) {
        bilan.orphelins.push(`${relatif} : modifié après sa création — ignoré, l'original reste celui qu'on lit`);
        continue;
      }
      if (!connuAvant) etat.ecrire(APPEND, relatif, 'sha', sha);
    }
    /* Une entité se reconnaît à son uid — sauf celles qui ont une clé naturelle et une seule
       ligne possible : `settings.json`, ou un ticket Jira nommé par sa clé. */
    if (!doc.uid && e.cle !== 'id' && !doc[e.cle]) { bilan.orphelins.push(`${relatif} : sans identité`); continue; }
    enAttente.push({ table, relatif, doc });
  }

  /* ON N'INSÈRE JAMAIS UNE LIGNE AMPUTÉE. Une review dont la merge request n'est pas encore
     posée serait refusée par la base (`mr_id NOT NULL`) — ou pire, acceptée avec un trou, et
     rattachée plus tard à ce qu'on aurait sous la main. On la remet donc à la passe suivante,
     tant qu'une passe fait progresser quelque chose. Trois tours suffisent à la plus longue
     chaîne (dépôt → merge request → review) ; au-delà, c'est que la cible n'arrivera pas. */
  let reste = enAttente;
  for (let tour = 0; tour < 4 && reste.length; tour++) {
    const encore = [];
    for (const item of reste) {
      const e = registre.pour(item.table);
      const ctxTour = contexte();
      /* `fromFile` LÈVE, LUI AUSSI. Il écrit sur le disque (`ecrireDisque`, `copierDepuisDepot`)
         et refuse un chemin qui sortirait du dossier de données ; un disque plein ou un droit
         manquant lèvent de la même façon. Hors du `try`, l'exception remontait jusqu'au tour :
         `hydrated_at` n'avançait pas, et chaque tour rejouait le même échec — la synchro de
         TOUTE l'équipe bloquée par un fichier qu'un seul poste avait écrit. */
      let row;
      try {
        row = e.fromFile(item.doc, ctxTour);
      } catch (err) {
        bilan.orphelins.push(`${item.relatif} : ${(err && err.message) || err}`);
        continue;
      }
      /* `fromFile` peut REFUSER une ligne : une pièce jointe dont le binaire n'est pas dans le
         dépôt (clone sans LFS) vaut mieux absente qu'affichée en vignette cassée. */
      if (!row) { bilan.orphelins.push(`${item.relatif} : ignoré ici (contenu absent du dépôt)`); continue; }
      const manque = (e.referencesDifferees || [])
        .filter((c) => row[c] === null && item.doc[e.refSource[c]]);
      if (manque.length && tour < 3) { encore.push(item); continue; }
      if (manque.length) {
        for (const c of manque) {
          bilan.orphelins.push(`${item.relatif} : ${c} → « ${item.doc[e.refSource[c]]} » inconnu ici`);
        }
        continue;
      }
      /* UN FICHIER QUI PASSE MAL N'EMPORTE PAS LES AUTRES. Une passe d'hydratation pose des
         centaines de documents ; laisser une exception remonter, c'est perdre TOUT ce qui suit
         dans l'ordre du registre — et l'ordre du registre étant celui des dépendances, ce qui
         suit est précisément le plus intéressant. Le poste qui rejoignait avec un agent de même
         nom recevait ainsi ses reviews (posées avant) mais ni ses sessions, ni ses notes, ni
         même les pointeurs vers ses rapports, calculés tout à la fin. On le signale comme
         orphelin — c'est visible dans l'état de la synchro — et on continue. */
      /* Une entrée peut ARBITRER entre ce qui arrive et ce qu'elle tient déjà (`fusionner`,
         voir `mr` dans le registre) : elle rend la ligne à écrire, éventuellement amputée des
         colonnes que la version locale, plus récente, garde. */
      if (e.fusionner) row = e.fusionner(row, db) || row;
      let ligne;
      try {
        ligne = upsert(item.table, row);
      } catch (err) {
        bilan.orphelins.push(`${item.relatif} : ${(err && err.message) || err}`);
        continue;
      }
      /* Les lignes FILLES aussi : `hydraterListes` appelle `upsert` sans protection, et une
         contrainte d'unicité sur une cible de session suffisait à emporter tout le reste. */
      try {
        if (e.listes) hydraterListes(e, ligne, item.doc, ctxTour, (m) => bilan.orphelins.push(`${item.relatif} : ${m}`));
      } catch (err) {
        bilan.orphelins.push(`${item.relatif} : ${(err && err.message) || err}`);
      }
      bilan.ecrits += 1;
    }
    if (encore.length === reste.length) {
      /* Aucune progression : inutile de tourner. On signale, et on passe à la suite. */
      for (const item of encore) {
        const e = registre.pour(item.table);
        for (const c of (e.referencesDifferees || [])) {
          if (item.doc[e.refSource[c]]) bilan.orphelins.push(`${item.relatif} : ${c} → « ${item.doc[e.refSource[c]]} » inconnu ici`);
        }
      }
      reste = [];
      break;
    }
    reste = encore;
  }

  /* LE GARDE-FOU, appliqué AVANT les suppressions. `restants` compte les documents que le dépôt
     porte encore : s'il en reste moins qu'il n'en disparaît, c'est le dépôt qui a été vidé, pas
     les documents qui ont été supprimés un par un. Le seuil de dix évite de gêner le cas
     ordinaire — supprimer trois notes reste possible. */
  if (disparus.length) {
    // Un fichier sous pierre tombale n'est pas « restant » : la pierre le retire autant qu'une suppression.
    const restants = listerFichiers().filter((f) => tablePour(f) && !filtre.tombe(canonique(registre.pour(tablePour(f)), f))).length;
    /* DEUX SIGNATURES D'ACCIDENT, pas une. La seconde — « il ne reste RIEN » — est celle d'un
       petit dépôt : à huit documents, le seuil de dix ne se déclencherait jamais, et une équipe
       qui débute perdrait tout par la même porte. Or personne ne supprime le dernier document
       d'un dépôt par un `pull` : ça se fait chez soi, et ça passe par un autre chemin. */
    if ((disparus.length >= 10 && disparus.length > restants) || restants === 0) {
      bilan.refuses = disparus.length;
      bilan.raison = `hydratation refusée : ${disparus.length} document(s) disparus pour ${restants} restant(s) — le dépôt a été vidé, pas les objets supprimés`;
      bilan.vide = restants === 0;
      console.log(`[store] ${bilan.raison}`);
    } else {
      for (const d of disparus) if (supprimerLigne(d.e, d.table, d.relatif)) bilan.supprimes += 1;
    }
  }

  /* CE QUI SE RECALCULE UNE FOIS TOUT POSÉ. Les numéros de version et de passe sont des
     compteurs par parent — locaux par nature. On les renumérote dans l'ordre des uid, qui est
     l'ordre de création et le même chez tout le monde : deux postes qui produisent chacun une
     carte donnent v4 et v5, jamais deux v4. */
  const touchees = new Set(aPoser.map((x) => x.table));
  /* DANS L'ORDRE DU REGISTRE là aussi : une reprise qui lit les lignes d'une autre table doit
     passer après elle. */
  for (const e of registre.REGISTRE) {
    if (e.apresHydratation && touchees.has(e.table)) e.apresHydratation(db, contexte());
  }

  /* CE QU'ON VIENT D'IMPORTER N'EST PAS « SALE ». Les déclencheurs ont noté chaque ligne écrite
     par l'hydratation — et par les renumérotations ci-dessus. Les réexporter produirait
     exactement les mêmes octets, donc aucun commit, mais ferait relire des centaines de fichiers
     pour rien. Vidé APRÈS les reprises, sans quoi elles rempliraient la file qu'on vient de
     nettoyer. */
  db.exec('DELETE FROM store_sale');
  db.exec('DELETE FROM store_menage');
  // Les écrans ouverts se rafraîchissent sur ce numéro (voir `versionDonnees`).
  if (bilan.ecrits || bilan.supprimes) versionDonnees += 1;
  /* …et on remet ce qui attendait avant nous. Une ligne écrite entre-temps par l'hydratation
     elle-même porte le même (tbl, rid) que sa version d'avant : la remettre ne coûte qu'une
     réécriture d'octets identiques, là où l'oublier perdrait le fichier. */
  const remettre = db.prepare('INSERT INTO store_sale (tbl, rid) VALUES (?, ?)');
  for (const r of fileDAvant) remettre.run(r.tbl, r.rid);
  const remettreMenage = db.prepare('INSERT INTO store_menage (tbl) VALUES (?)');
  for (const t of menagesDAvant) remettreMenage.run(t);
  return bilan;
}

/**
 * Un fichier parti emporte sa ligne — retrouvée par ce qui NOMME le fichier.
 *
 * On ne cherche QUE parmi les champs du gabarit qui sont de vraies colonnes : `notes/{slug}.md`
 * se retrouve par son slug, `todos/{uid}.json` par son uid. Certains fichiers ne portent rien de
 * tel — `reviews/<forge>/<projet>/<iid>/review.json` est nommé par sa merge request, pas par
 * lui-même. On ne devine pas : ces fichiers-là ne disparaissent que quand leur merge request ou
 * leur dépôt disparaît, et la cascade SQL s'en charge déjà.
 */
function supprimerLigne(e, table, relatif) {
  const m = motifDe(e).exec(canonique(e, relatif));
  if (!m) return false;
  const champs = (e.chemin.match(/\{(\w+)\}/g) || []).map((x) => x.slice(1, -1));
  let cible;
  if (e.ligneDuChemin) {
    /* Un fichier nommé par SON PARENT (`review.json`, par sa merge request) : l'entrée du
       registre dit comment retrouver la ligne. Sans elle, un rapport supprimé chez un collègue
       survivait ici, ouvrable, à côté d'une merge request repassée « à traiter ». */
    const valeursChemin = Object.fromEntries(champs.map((c, i) => [c, m[i + 1]]));
    cible = e.ligneDuChemin(db, valeursChemin);
  } else {
    const colonnes = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
    const conditions = [];
    const valeurs = [];
    champs.forEach((c, i) => {
      if (!colonnes.has(c) || m[i + 1] === undefined) return;
      conditions.push(`${c} = ?`);
      valeurs.push(m[i + 1]);
    });
    if (!conditions.length) return false;
    cible = db.prepare(`SELECT rowid AS r, * FROM ${table} WHERE ${conditions.join(' AND ')}`).get(...valeurs);
  }
  if (!cible) return false;
  /* UN FICHIER ABSENT PARCE QU'ON L'A VOULU N'EST PAS UNE SUPPRESSION. Décocher « partager »
     retire la page du dépôt ; le commit qui la retire revient ensuite par l'hydratation, et
     sans ce garde-fou il emporterait la page de la base de celui-là même qui l'a décochée. La
     règle « un fichier parti emporte sa ligne » ne vaut que pour les lignes qui se partagent. */
  if (!partageable(table, cible, contexte())) return false;
  db.prepare(`DELETE FROM ${table} WHERE rowid = ?`).run(cible.r);
  return true;
}

/** Les listes filles d'un parent : remplacées en bloc, elles n'ont de sens qu'avec lui. */
function hydraterListes(e, parent, doc, ctx, signaler = () => {}) {
  for (const l of e.listes) {
    const items = Array.isArray(doc[l.liste]) ? doc[l.liste] : [];
    /* DEUX FAÇONS DE POSER UNE LISTE FILLE, selon que ses lignes ont une identité propre.
       `verifier_command` n'en a pas — (vérificateur, position) la décrit entièrement —, donc la
       liste se remplace en bloc. `note_image` en a une, donc chaque ligne se retrouve par son
       uid et seules les disparues sont retirées. */
    if (l.remplace) { l.remplace(db, parent, items, ctx, signaler); continue; }
    const gardes = new Set();
    const horsPerimetre = [];
    for (const item of items) {
      if (l.horsPerimetre && l.horsPerimetre(item, ctx)) { horsPerimetre.push(item); continue; }
      const row = l.fromItem(item, ctx, parent);
      if (!row) continue;
      upsert(l.table, row);
      gardes.add(row.uid);
    }
    /* Ce que le fichier ne mentionne plus a été retiré chez celui qui l'a écrit : le fichier
       fait foi, et la liste fille ne vit que par lui. */
    for (const r of db.prepare(`SELECT id, uid FROM ${l.table} WHERE ${l.colonneParent} = ?`).all(parent.id)) {
      if (!gardes.has(r.uid)) db.prepare(`DELETE FROM ${l.table} WHERE id = ?`).run(r.id);
    }
    if (l.horsPerimetre) garderMarge(l.table, parent.uid, horsPerimetre);
  }
}

/** Remplace la marge d'une liste fille (voir `margeInconnue`) ; vide, elle disparaît. */
function garderMarge(table, refParent, items) {
  if (!refParent) return;
  if (!items.length) {
    db.prepare("DELETE FROM local_state WHERE kind = 'store_hors_perimetre' AND ref = ? AND key = ?")
      .run(String(refParent), table);
    return;
  }
  db.prepare(`INSERT INTO local_state (kind, ref, key, value, updated_at)
    VALUES ('store_hors_perimetre', ?, ?, ?, ?)
    ON CONFLICT (kind, ref, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
    .run(String(refParent), table, JSON.stringify(items), new Date().toISOString());
}

/** Hydrate TOUT le dépôt — au premier démarrage, après un clone, ou quand la base a disparu. */
function hydraterTout() {
  const format = verifierFormat();
  if (!format.ok) throw new Error(`store : dépôt de données illisible — ${format.raison}`);
  return hydraterFichiers(listerFichiers());
}

module.exports.versMd = versMd;
module.exports.motifDe = motifDe;
/* Pour relire ce qu'une synchro a fait entrer (Notes → Période, « fait par l'équipe ») : la table
   d'un fichier du dépôt de données, et le document qu'il porte. */
module.exports.tablePour = tablePour;
module.exports.lireDocument = lireDocument;
module.exports.tablePour = tablePour;
module.exports.lireDocument = lireDocument;
module.exports.validerDocument = validerDocument;
module.exports.upsert = upsert;
module.exports.hydraterFichiers = hydraterFichiers;
module.exports.hydraterTout = hydraterTout;
module.exports.versionDonnees = () => versionDonnees;
