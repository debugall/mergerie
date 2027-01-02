'use strict';
/* LE CONTRÔLE DES CONSTATS — une review qui se relit avant de noter.
 *
 * La review écrit son rapport, ses constats et sa note d'un seul jet : rien ne vérifiait qu'un
 * constat existe avant qu'il ne pèse sur la note, la publication automatique ou l'arrêt de la
 * convergence. On garde la review telle quelle — gabarit, ancres de note, format — et on la fait
 * passer par trois temps (`reviewer.js` les enchaîne) :
 *   1. le rapport rendu est un BROUILLON ;
 *   2. chaque constat est contrôlé : d'abord mécaniquement (le fichier existe-t-il, la ligne
 *      aussi ?), puis par un agent en lecture seule, séparé de la session de review, qui part du
 *      principe que le constat est FAUX et doit le prouver vrai dans le code ;
 *   3. la session de review reprend avec les verdicts et réécrit son rapport — c'est lui qui est
 *      enregistré.
 * Ce module ne lance rien : il construit les prompts, lit les réponses, applique les garde-fous et
 * écrit la section « Contrôle des constats » ajoutée au rapport final. */

const fs = require('fs');
const path = require('path');
const { t } = require('../core/i18n');
const { nonFiable } = require('../core/nonfiable');
const { refermer } = require('../core/bloc');

const VERDICTS = ['confirmed', 'refuted', 'uncertain'];
const START = (nonce) => `<<<VERDICTS ${nonce}`;
const END = (nonce) => `VERDICTS ${nonce}>>>`;

/* CE QUE VAUT CHAQUE GRAVITÉ : la définition livrée, puis les précisions de l'équipe, qui priment. Le MÊME texte à la review
   et au contrôleur — sinon l'un rabaisserait ce que l'équipe a demandé à l'autre. */
function gravites(precisions) {
  const p = String(precisions || '').trim();
  return p ? `${t('review.severites')}\n\n${t('review.severites.equipe')}\n${p}` : t('review.severites');
}

/* LE CONTRÔLE MÉCANIQUE : ce qu'on sait sans IA. Un constat qui cite un fichier absent, ou une
   ligne au-delà de sa fin, parle d'un code qui n'existe pas — la forme la plus nette
   d'hallucination. Il est réfuté d'office et n'est pas soumis au contrôleur. Un constat sans
   fichier (remarque générale) ou sans ligne passe au contrôleur tel quel.
   `lire(fichier)` rend le texte du fichier AU COMMIT RELU (le clone n'est pas forcément sorti sur
   la tête de la MR : le diff se calcule par refs), `null` s'il n'y existe pas, `undefined` si on ne
   sait pas le dire — le constat passe alors au contrôleur. `racines` : les projets liés, montés
   en lecture sur leur branche — un constat peut citer un de leurs fichiers. */
async function controleMecanique(findings, lire, racines = []) {
  const out = new Map();
  for (const f of findings) {
    // Un chemin qui sort du dépôt (`..`, absolu) ne se contrôle pas ici : le contrôleur en jugera.
    if (!f.file || path.isAbsolute(f.file) || f.file.split(/[\\/]/).includes('..')) continue;
    // Cité là où la review monte les projets liés (`ai-dev-tools-internal/linked/<projet>/…`) : lu dans ces projets.
    const monte = /^ai-dev-tools-internal\/linked\/[^/]+\/(.+)$/.exec(f.file);
    let txt = monte ? null : await lire(f.file);
    if (txt === undefined) continue;
    if (txt === null) {
      const relatif = monte ? monte[1] : f.file;
      const lie = racines.map((r) => path.join(r, relatif)).find((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } });
      if (!lie) { out.set(f.fingerprint, { verdict: 'refuted', raison: t('review.check.mech.missing-file'), source: 'mecanique' }); continue; }
      try { txt = fs.readFileSync(lie, 'utf8'); } catch { continue; }
    }
    if (!f.line) continue;
    const n = txt.length ? txt.split('\n').length - (txt.endsWith('\n') ? 1 : 0) : 0;
    if (f.line > n) out.set(f.fingerprint, { verdict: 'refuted', raison: t('review.check.mech.line-out', { line: f.line, n }), source: 'mecanique', ligneFausse: true });
  }
  return out;
}

/* UNE LIGNE QUI N'EXISTE PAS NE RESTE JAMAIS DANS LE SUIVI : quand le contrôle échoue (le brouillon est gardé) ou que la
   réécriture en introduit une, le constat reste — il peut être vrai — mais sans ligne, plutôt qu'à un endroit faux. */
const sansLigneFausse = (findings, mecanique) => findings.map((f) => ((mecanique.get(f.fingerprint) || {}).ligneFausse ? { ...f, line: null } : f));

/* HORS DIFF. Le contrôleur dit si un constat est VRAI, pas s'il est dans le périmètre : un défaut réel
   dans un fichier que la merge request ne touche pas ressortait « confirmé » et pesait sur la note
   d'un changement qui n'y est pour rien. On le marque ici, sans IA : son fichier n'est dans aucun
   en-tête du diff de TOUTE la MR (pas du delta d'une re-review). Il reste dans le rapport — un
   appelant cassé par la MR se signale ainsi —, mais la note se fait sans lui. Un constat sans
   fichier, ou réfuté, n'est pas marqué ; sans liste de fichiers (diff illisible), personne ne l'est. */
/* LES FICHIERS DE LA MR, LUS DANS SON DIFF — OU RIEN. Cette liste écarte des constats de la note et du
   suivi : la lire de travers ferait sortir un vrai constat. Un nom que git a mis entre guillemets
   (accents, espaces en fin, octets hors UTF-8) ou un en-tête ambigu ne se devine pas — `null`, et
   personne n'est marqué. Seuls les en-têtes d'un bloc comptent (avant son premier `@@`) : une ligne
   supprimée « -- a/x » se lit `--- a/x` dans le corps. */
function fichiersDuDiff(diff) {
  const out = new Set();
  for (const bloc of String(diff || '').split(/^(?=diff --git )/m)) {
    if (!bloc.startsWith('diff --git ')) continue;
    const lignes = bloc.split('\n');
    const fin = lignes.findIndex((l) => l.startsWith('@@'));
    const tete = fin === -1 ? lignes : lignes.slice(0, fin);
    if (tete.some((l) => /^(diff --git|---|\+\+\+|rename (from|to)|copy (from|to)) "/.test(l))) return null;
    let n = 0;
    for (const l of tete.slice(1)) {
      const m = /^(?:--- a\/|\+\+\+ b\/|rename from |rename to |copy from |copy to )(.+)$/.exec(l);
      // git termine `---`/`+++` par une TABULATION quand le nom a une espace ; une vraie tabulation serait entre guillemets.
      if (m) { out.add(/^(---|\+\+\+) /.test(l) ? m[1].replace(/\t$/, '') : m[1]); n += 1; }
    }
    if (n) continue;
    // Ni contenu ni renommage (droits changés, binaire, fichier vide) : l'en-tête, s'il dit deux fois le même nom.
    const reste = tete[0].slice('diff --git '.length);
    const p = reste.slice(2, 2 + (reste.length - 5) / 2);
    if (!p || reste !== `a/${p} b/${p}`) return null;
    out.add(p);
  }
  return [...out];
}

const cheminNet = (f) => String(f || '').replace(/\\/g, '/').replace(/^(\.\/)+/, '');
function marquerHorsDiff(verdicts, fichiersMr) {
  const dans = new Set([...(fichiersMr || [])].map(cheminNet));
  if (!dans.size) return verdicts;
  return verdicts.map((v) => (v.file && v.verdict !== 'refuted' && !dans.has(cheminNet(v.file)) ? { ...v, horsDiff: true } : v));
}

/* …ET ILS NE SONT LÀ QU'À TITRE D'INFORMATION : la convergence corrige ce que la merge request change.
   Le rapport qu'on lui passe est complet — sans cette consigne, elle irait modifier un fichier que
   la MR ne touche pas. `detail` : le détail JSON de la dernière passe contrôlée (`review_version`). */
function blocHorsDiff(detail) {
  let d = detail;
  if (typeof d === 'string') { try { d = JSON.parse(d); } catch { return ''; } }
  /* Le détail vient d'une IA qui a lu la MR, et peut venir d'un autre poste : une DONNÉE, sur une ligne,
     bornée, dans sa clôture à nonce — jamais une consigne de plus dans le prompt de correction. */
  const uneLigne = (x, max) => String(x == null ? '' : x).replace(/\s+/g, ' ').trim().slice(0, max);
  const lignes = ((d && Array.isArray(d.items) && d.items) || [])
    .filter((i) => i && i.hors_diff === true && typeof i.file === 'string' && uneLigne(i.file, 300))
    .slice(0, 50)
    .map((i) => `- ${uneLigne(i.file, 300)}${Number.isInteger(i.line) && i.line > 0 ? `:${i.line}` : ''} — ${uneLigne(i.title, 200)}`);
  if (!lignes.length) return '';
  return `${t('review.check.fix-outside')}\n\n${nonFiable(t('review.check.fix-outside-label'), lignes.join('\n'))}`;
}

/* `vieux` : la question sur les constats d'avant (`anciens.prompt`), dans le même appel — ou seule. */
/* LE PROMPT DU CONTRÔLEUR. Il reçoit les constats numérotés et le brouillon comme une donnée — le
   titre seul ne suffirait pas toujours à savoir de quoi il s'agit —, mais la consigne le met en
   position d'avocat de la défense : chaque constat est une hypothèse à réfuter, et seul ce qu'il
   voit dans le code compte. Il répond directement, sans écrire de fichier (il est en lecture
   seule), dans un bloc à nonce. */
function promptControle({ nonce, aControler, brouillonRel, diffRel, linesRel, vieux = '', precisions = '' }) {
  if (!aControler.length) return vieux;
  const liste = aControler.map((f, i) => `${i + 1}. [${f.severity}] ${f.file || '—'}${f.line ? `:${f.line}` : ''} — ${f.title}`).join('\n');
  const base = t('review.check.prompt', {
    list: liste, draft: brouillonRel, diff: diffRel, lines: linesRel,
    start: START(nonce), end: END(nonce), n: aControler.length, severites: gravites(precisions),
  });
  return vieux ? `${base}\n\n${vieux}` : base;
}

/* LA GRAVITÉ, CONTRÔLÉE AUSSI : `confirmed:minor` — le problème est vrai, mais surclassé. Le contrôleur ne peut que la
   BAISSER : la relever serait un constat de plus, ce qu'on ne lui demande pas. */
const RANG = ['info', 'minor', 'major', 'blocker'];
const plusBasse = (g, severity) => RANG.includes(g) && RANG.indexOf(g) < RANG.indexOf(severity);

/* Les verdicts du contrôleur : `numéro | verdict[:gravité] | raison`, dans SON bloc. Un numéro absent, en
   double ou hors liste est ignoré ; un constat sans verdict lisible reste « incertain ». */
function lireVerdicts(texte, nonce, n) {
  const s = refermer(texte, 'VERDICTS', nonce);
  const debut = s.lastIndexOf(START(nonce));
  if (debut === -1) return null;
  const fin = s.indexOf(END(nonce), debut);
  if (fin === -1) return null;
  const bloc = s.slice(debut + START(nonce).length, fin);
  const out = new Map();
  for (const brut of bloc.split('\n')) {
    const parts = brut.split('|').map((x) => x.trim());
    if (parts.length < 2) continue;
    const i = parseInt(parts[0].replace(/^#/, ''), 10);
    const [v, g] = String(parts[1] || '').toLowerCase().split(':').map((x) => x.trim());
    if (!(i >= 1 && i <= n) || out.has(i) || !VERDICTS.includes(v)) continue;
    out.set(i, { verdict: v, raison: parts.slice(2).join(' | ').slice(0, 400), ...(v === 'confirmed' && RANG.includes(g) ? { gravite: g } : {}) });
  }
  return out;
}

/* Fusionne : mécanique d'abord, puis le contrôleur, puis « incertain » pour ce qui reste. */
function assembler(findings, mecanique, aControler, verdictsIA) {
  return findings.map((f) => {
    const m = mecanique.get(f.fingerprint);
    if (m) return { ...f, ...m };
    const i = aControler.indexOf(f);
    const v = i !== -1 && verdictsIA ? verdictsIA.get(i + 1) : null;
    if (v && v.gravite && !plusBasse(v.gravite, f.severity)) { const { gravite, ...reste } = v; return { ...f, ...reste, source: 'ia' }; }
    return v ? { ...f, ...v, source: 'ia' } : { ...f, verdict: 'uncertain', raison: t('review.check.no-verdict'), source: 'ia' };
  });
}

/* LE PROMPT DE RÉVISION. La session de review reprend (ou, sans reprise, relit son brouillon
   joint) : elle garde son rapport, son format, ses ancres de note — elle les applique aux
   constats contrôlés. Elle peut contester un « réfuté », à condition de citer le code : le
   garde-fou le marquera quand même à l'écran. */
/* `demande` : la demande du relecteur, quand ce contrôle suit « Régénérer le rapport ». Elle est
   RAPPELÉE ici : la réécriture après contrôle ne doit pas la défaire — c'est elle qui a motivé le run. */
function promptRevision({ verdicts, brouillonRel, demande = '', anciens = '' }) {
  const lignes = verdicts.map((v) => `- [${t(`review.check.v.${v.verdict}`)}${v.horsDiff ? ` · ${t('review.check.v.outside')}` : ''}${v.gravite ? ` · ${t('review.check.v.severity', { severity: v.gravite })}` : ''}] ${v.file || '—'}${v.line ? `:${v.line}` : ''} — ${v.title} : ${v.raison}`).join('\n');
  let base = t('review.check.revision', { verdicts: lignes || '—', draft: brouillonRel }) + anciens;
  if (verdicts.some((v) => v.horsDiff)) base += `\n\n${t('review.check.revision-outside')}`;
  return demande ? `${base}\n\n${t('review.modify.revision-reminder', { demande })}` : base;
}

/* L'ANCIEN RAPPORT SANS SA SECTION DE CONTRÔLE. Elle est écrite par l'application, pour CETTE
   version : donnée telle quelle à l'agent qui régénère, il pourrait la recopier, et la nouvelle
   version afficherait un contrôle qui n'est pas le sien. Toujours en fin de rapport. */
function sansSection(md) {
  // Le titre dans TOUTES les langues : le rapport a pu être écrit avant un changement de langue.
  const { dict } = require('../core/i18n');
  const titres = Object.values(dict || {}).map((d) => d && d['review.check.section.title']).filter(Boolean);
  let out = String(md || '');
  for (const titre of new Set(titres)) {
    const i = out.lastIndexOf(`\n---\n\n#### ${titre}`);
    if (i !== -1) out = out.slice(0, i);
  }
  return out.trimEnd();
}

/* LES GARDE-FOUS sur le rapport final. Un constat réfuté qui revient (même empreinte) n'est pas
   cru sur parole ; une note ≥ 7 avec un bloquant confirmé contredit les ancres du gabarit. */
function gardeFous(finaux, verdicts, note10, bloquantAncien = false) {
  const refutes = new Set(verdicts.filter((v) => v.verdict === 'refuted').map((v) => v.fingerprint));
  const reintroduits = finaux.filter((f) => refutes.has(f.fingerprint));
  const bloquantConfirme = verdicts.some((v) => v.verdict === 'confirmed' && v.severity === 'blocker' && !v.gravite && !v.horsDiff
    && finaux.some((f) => f.fingerprint === v.fingerprint));
  return { reintroduits, noteBloquant: note10 != null && note10 >= 7 && (bloquantConfirme || bloquantAncien) };
}

/* LA SECTION AJOUTÉE AU RAPPORT FINAL — écrite par l'application, pas par l'IA. Jamais de
   fraction dedans (« 3/4 ») : `extractNote` en lirait une comme une note. */
function section({ verdicts, garde, statut, anciens = [] }) {
  const n = (v) => verdicts.filter((x) => x.verdict === v).length;
  /* Titres et raisons viennent d'une IA qui a lu la MR : « 10/10 », ou « 1/2/3 », s'y lirait comme la note du rapport. */
  const rendre = (l) => l.join('\n').replace(/(?<=\d)\s*\/\s*(?=\d)/g, '∕');
  const out = ['', '---', '', `#### ${t('review.check.section.title')}`, ''];
  if (statut === 'unverified') {
    out.push(t('review.check.section.unverified'), ...anciens);
    return rendre(out);
  }
  // `anciens` : les lignes de `anciens.section`. Seules, quand la passe n'avait aucun constat à contrôler.
  if (verdicts.length || !anciens.length) out.push(t('review.check.section.counts', { confirmed: n('confirmed'), refuted: n('refuted'), uncertain: n('uncertain') }));
  const retires = verdicts.filter((v) => v.verdict === 'refuted');
  if (retires.length) {
    out.push('', `**${t('review.check.section.refuted')}**`, '');
    for (const v of retires) out.push(`- ${v.file ? `\`${v.file}${v.line ? `:${v.line}` : ''}\` — ` : ''}${v.title} — _${v.raison}_`);
  }
  const incertains = verdicts.filter((v) => v.verdict === 'uncertain');
  if (incertains.length) {
    out.push('', `**${t('review.check.section.uncertain')}**`, '');
    for (const v of incertains) out.push(`- ${v.file ? `\`${v.file}${v.line ? `:${v.line}` : ''}\` — ` : ''}${v.title} — _${v.raison}_`);
  }
  const dehors = verdicts.filter((v) => v.horsDiff);
  if (dehors.length) {
    out.push('', `**${t('review.check.section.outside')}**`, '');
    for (const v of dehors) out.push(`- \`${v.file}${v.line ? `:${v.line}` : ''}\` — ${v.title}`);
  }
  if (garde.reintroduits.length) {
    out.push('', `⚠ **${t('review.check.section.reintroduced')}**`, '');
    for (const f of garde.reintroduits) out.push(`- ${f.file ? `\`${f.file}\` — ` : ''}${f.title}`);
  }
  out.push(...anciens);
  if (garde.noteBloquant) out.push('', `⚠ ${t('review.check.section.note-blocker')}`);
  return rendre(out);
}

/* LES CHIFFRES DE Statistiques → Qualité, sur les passes contrôlées (`review_version` : projet, état,
   détail JSON). Fonction pure : la route lit les lignes, ceci compte. Le détail peut venir d'un autre
   poste par le dépôt d'équipe : on ne garde que ce qui est dans les listes (verdict, source,
   sévérité), le reste est ignoré plutôt que compté de travers.
   Les taux sont en %, à une décimale, et `null` sans constat — jamais un 0 % qui ferait croire à
   une mesure. */
const SEVERITES = ['blocker', 'major', 'minor', 'info'];
const SOURCES = ['mecanique', 'ia'];
const taux = (n, total) => (total ? Math.round((n / total) * 1000) / 10 : null);
function statistiques(lignes) {
  const out = {
    passes: 0, unverified: 0, total: 0, confirmed: 0, refuted: 0, refutedMech: 0, refutedIa: 0, uncertain: 0, kept: 0,
  };
  const parSev = new Map(SEVERITES.map((x) => [x, { severity: x, total: 0, refuted: 0 }]));
  const parAgent = new Map();
  const parProjet = new Map();
  for (const l of lignes) {
    if (l.findings_check === 'unverified') { out.unverified += 1; continue; }
    if (l.findings_check !== 'verified' || !l.findings_check_detail) continue;
    let d;
    try { d = JSON.parse(l.findings_check_detail); } catch { continue; }
    const items = d && Array.isArray(d.items) ? d.items : null;
    if (!items) continue;
    out.passes += 1;
    const agent = String((d && d.agent) || '?').slice(0, 60);
    const a = parAgent.get(agent) || { agent, total: 0, refuted: 0, uncertain: 0 };
    const p = parProjet.get(l.project) || { project: l.project, total: 0, refuted: 0 };
    for (const it of items) {
      if (!it || !VERDICTS.includes(it.verdict)) continue;
      out.total += 1; a.total += 1; p.total += 1;
      const sev = parSev.get(SEVERITES.includes(it.severity) ? it.severity : 'minor');
      sev.total += 1;
      if (it.verdict === 'confirmed') out.confirmed += 1;
      if (it.verdict === 'uncertain') { out.uncertain += 1; a.uncertain += 1; }
      if (it.verdict === 'refuted') {
        out.refuted += 1; a.refuted += 1; p.refuted += 1; sev.refuted += 1;
        if (it.source === 'mecanique') out.refutedMech += 1;
        else if (SOURCES.includes(it.source)) out.refutedIa += 1;
        if (it.repris === true) out.kept += 1;
      }
    }
    parAgent.set(agent, a);
    parProjet.set(l.project, p);
  }
  return {
    ...out,
    rate: { rejected: taux(out.refuted, out.total), mechanical: taux(out.refutedMech, out.total), uncertain: taux(out.uncertain, out.total), confirmed: taux(out.confirmed, out.total) },
    bySeverity: [...parSev.values()].filter((x) => x.total).map((x) => ({ ...x, rate: taux(x.refuted, x.total) })),
    byAgent: [...parAgent.values()].filter((x) => x.total).map((x) => ({ ...x, rate: taux(x.refuted, x.total), uncertainRate: taux(x.uncertain, x.total) }))
      .sort((x, y) => y.total - x.total),
    byProject: [...parProjet.values()].filter((x) => x.total).map((x) => ({ ...x, rate: taux(x.refuted, x.total) }))
      .sort((x, y) => (y.rate - x.rate) || (y.total - x.total)),
  };
}

/* LES CONSTATS DÉMENTIS, MOTIF PAR MOTIF (Stats → Qualité) — la matière d'une règle NÉGATIVE (« ne pas signaler X
   quand Y »), symétrique des constats qui reviennent. Deux sources, étiquetées : le contrôle (`lignes`, mêmes
   colonnes que `statistiques` plus la MR) et les rejets faits à la main (`rejets`, table `finding_rejection`).
   Les démentis MÉCANIQUES n'y sont pas : un fichier absent ou une ligne hors du fichier est une invention pure,
   aucune règle ne s'en tire — ils restent dans le taux. Regroupés par titre normalisé, comptés en merge
   requests DISTINCTES (trois passes d'une même MR ne font pas trois preuves) ; la raison montrée est la plus
   récente, celle d'un humain d'abord — `human` le dit : seule une raison ÉCRITE PAR UN HUMAIN peut être proposée comme
   texte de règle (celle du contrôleur est le produit d'un agent qui a lu le code de la MR, donc orientable par lui). */
const titreNormal = (x) => String(x || '').trim().toLowerCase().replace(/[.\s]+$/, '');
/* Titres et raisons viennent d'un agent qui a lu la MR, ou d'un autre poste : une ligne, bornée, avant d'aller à l'écran. */
const uneLigneBornee = (x, max) => String(x || '').replace(/\s+/g, ' ').trim().slice(0, max);
function dementis(lignes, rejets = [], max = 40) {
  const groupes = new Map();
  const poser = (source, titre, { mr, fichier, raison, auteur, quand }) => {
    const cle = titreNormal(titre);
    if (!cle || !mr || !mr.id) return;
    const g = groupes.get(cle) || { title: uneLigneBornee(titre, 200), mrs: new Map(), files: new Set(), check: new Set(), rejected: new Set(), dernier: null };
    g.mrs.set(mr.id, mr);
    if (fichier) g.files.add(fichier);
    g[source === 'rejet' ? 'rejected' : 'check'].add(mr.id);
    const d = g.dernier;
    const humain = source === 'rejet';
    if (!d || (humain && !d.humain) || (humain === d.humain && String(quand) > String(d.quand))) {
      g.dernier = { humain, quand, raison: uneLigneBornee(raison, 400), auteur: auteur || null, mr };
    }
    groupes.set(cle, g);
  };
  for (const l of lignes) {
    if (l.findings_check !== 'verified' || !l.findings_check_detail) continue;
    let d;
    try { d = JSON.parse(l.findings_check_detail); } catch { continue; }
    for (const it of (d && Array.isArray(d.items) ? d.items : [])) {
      if (!it || it.verdict !== 'refuted' || it.source === 'mecanique') continue;
      poser('controle', it.title, { mr: { id: l.mr_id, iid: l.iid, project: l.project }, fichier: it.file, raison: it.raison, quand: l.created_at });
    }
  }
  for (const r of rejets) {
    poser('rejet', r.title, { mr: { id: r.mr_id, iid: r.iid, project: r.project }, fichier: r.file, raison: r.reason, auteur: r.author, quand: r.created_at });
  }
  return [...groupes.values()].map((g) => ({
    title: g.title, count: g.mrs.size,
    projects: [...new Set([...g.mrs.values()].map((m) => m.project))].sort(),
    files: [...g.files].sort().slice(0, 6),
    check: g.check.size, rejected: g.rejected.size,
    reason: g.dernier.raison, human: g.dernier.humain, by: g.dernier.auteur, at: g.dernier.quand, mr: g.dernier.mr,
  })).sort((a, b) => (b.count - a.count) || (b.rejected - a.rejected) || String(b.at).localeCompare(String(a.at))).slice(0, max);
}

module.exports = { gravites, sansLigneFausse, statistiques, dementis, marquerHorsDiff, blocHorsDiff, cheminNet, fichiersDuDiff, VERDICTS, START, END, controleMecanique, promptControle, lireVerdicts, assembler, promptRevision, gardeFous, section, sansSection };
