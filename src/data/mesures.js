'use strict';
/* MESURER AVANT DE CORRIGER : où l'interface fait attendre, et quels gestes on répète.
 *
 * L'écran relève, pour chaque geste (un clic sur un bouton, un onglet, une carte), le temps jusqu'à l'affichage et
 * le nombre de clics depuis l'arrivée sur l'écran (`public/js/transverse/mesure.js`). Ici on ne garde qu'un TOTAL
 * PAR JOUR, par écran et par action : combien de fois, combien de temps en tout, le pire, combien au-delà d'une
 * seconde. Pas une ligne par geste — ce serait un journal de ce que la personne a fait, minute par minute.
 *
 * RIEN NE SORT DU POSTE : la table est de famille locale (`store-registry.js`), aucune route ne l'envoie ailleurs.
 * UNE ACTION N'EST JAMAIS UN CONTENU : c'est l'identifiant d'un bouton, un attribut ou une clé de libellé, validé
 * par un motif — jamais le titre d'une merge request ni un texte saisi. Trente jours, puis oubli. */

const db = require('../db');

const GARDE_JOURS = 30;
const MAX_LIGNES = 200;
const SEUIL_LENT_MS = 1000;
const PLAFOND_MS = 60000;
const MIN_MESURES = 3;       // en dessous, une moyenne ne dit rien
const SEUIL_REPETE = 10;     // « plus de dix fois par jour »
const RE_ECRAN = /^[a-zA-Z][\w-]{0,39}$/;
const RE_ACTION = /^[\w#.:[\]=-]{1,80}$/;
const RE_APPEL = /^(GET|POST|PUT|PATCH|DELETE) (\/([a-z][a-z-]{0,29}|:x)?){1,12}$/;   // la forme d'une route, jamais une clé ni un nom

const jourLocal = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const entier = (v, max) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n > 0 ? Math.min(max, n) : 0; };

/* Ce que l'écran envoie : `[{ ecran, action, n, ms, max, lents, clics }]`, des totaux depuis son dernier envoi. Une
   ligne mal formée est ignorée, pas refusée : un relevé ne doit jamais faire échouer l'écran. Rend le nombre gardé. */
function enregistrer(lignes, maintenant = new Date()) {
  const jour = jourLocal(maintenant);
  const poser = db.prepare(`INSERT INTO mesure_geste (jour, ecran, action, n, ms_total, ms_max, lents, clics_total, appel, appel_ms)
    VALUES (@jour, @ecran, @action, @n, @ms, @max, @lents, @clics, @appel, @appelMs)
    ON CONFLICT(jour, ecran, action) DO UPDATE SET n = n + @n, ms_total = ms_total + @ms,
      ms_max = MAX(ms_max, @max), lents = lents + @lents, clics_total = clics_total + @clics,
      appel = CASE WHEN @appelMs > appel_ms THEN @appel ELSE appel END, appel_ms = MAX(appel_ms, @appelMs)`);
  let gardees = 0;
  db.transaction(() => {
    for (const l of (Array.isArray(lignes) ? lignes : []).slice(0, MAX_LIGNES)) {
      if (!l || !RE_ECRAN.test(String(l.ecran || '')) || !RE_ACTION.test(String(l.action || ''))) continue;
      const n = entier(l.n, 10000);
      if (!n) continue;
      const appel = RE_APPEL.test(String(l.appel || '')) ? String(l.appel) : '';
      poser.run({
        jour, ecran: String(l.ecran), action: String(l.action), n,
        ms: entier(l.ms, n * PLAFOND_MS), max: entier(l.max, PLAFOND_MS), lents: Math.min(n, entier(l.lents, n)), clics: entier(l.clics, n * 1000),
        appel, appelMs: appel ? entier(l.appel_ms, PLAFOND_MS) : 0,
      });
      gardees += 1;
    }
    const limite = new Date(maintenant.getTime() - GARDE_JOURS * 86400e3);
    db.prepare('DELETE FROM mesure_geste WHERE jour < ?').run(jourLocal(limite));
  })();
  return gardees;
}

/* Les dix pires attentes et les dix gestes les plus répétés, sur `jours` jours.
   — `lents` : par moyenne décroissante, à partir de trois mesures (un seul clic lent n'est pas une lenteur) ;
   — `repetes` : les actions faites plus de dix fois dans une même journée, avec le nombre de clics qu'il a fallu,
     en moyenne, pour y arriver depuis l'entrée sur l'écran. */
function resume({ jours = 7, maintenant = new Date() } = {}) {
  const j = Math.min(GARDE_JOURS, Math.max(1, Number(jours) || 7));
  const depuis = jourLocal(new Date(maintenant.getTime() - (j - 1) * 86400e3));
  const base = `SELECT ecran, action, SUM(n) n, SUM(ms_total) ms, MAX(ms_max) ms_max, SUM(lents) lents, SUM(clics_total) clics,
      COUNT(DISTINCT jour) jours, MAX(n) max_jour
    FROM mesure_geste WHERE jour >= ? GROUP BY ecran, action`;
  const forme = (r) => ({
    ecran: r.ecran, action: r.action, n: r.n, moyenne_ms: Math.round(r.ms / r.n), max_ms: r.ms_max, lents: r.lents,
    jours: r.jours, par_jour: Math.round((r.n / r.jours) * 10) / 10, clics: Math.round((r.clics / r.n) * 10) / 10,
  });
  const pire = db.prepare(`SELECT appel, appel_ms FROM mesure_geste WHERE jour >= ? AND ecran = ? AND action = ? AND appel <> ''
    ORDER BY appel_ms DESC LIMIT 1`);
  const lents = db.prepare(`${base} HAVING SUM(n) >= ? ORDER BY (SUM(ms_total) * 1.0 / SUM(n)) DESC, SUM(n) DESC LIMIT 10`).all(depuis, MIN_MESURES).map(forme)
    .map((r) => ({ appel: '', appel_ms: 0, ...r, ...(pire.get(depuis, r.ecran, r.action) || {}) }));
  const repetes = db.prepare(`${base} HAVING MAX(n) > ? ORDER BY SUM(n) DESC LIMIT 10`).all(depuis, SEUIL_REPETE).map(forme);
  const tot = db.prepare('SELECT COALESCE(SUM(n), 0) n, COUNT(DISTINCT jour) jours, COALESCE(SUM(lents), 0) lents FROM mesure_geste WHERE jour >= ?').get(depuis);
  return { jours: j, depuis, gestes: tot.n, jours_mesures: tot.jours, gestes_lents: tot.lents, seuil_lent_ms: SEUIL_LENT_MS, plafond_ms: PLAFOND_MS, lents, repetes };
}

const effacer = () => db.prepare('DELETE FROM mesure_geste').run().changes;

module.exports = { enregistrer, resume, effacer, SEUIL_LENT_MS, GARDE_JOURS };
