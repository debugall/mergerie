'use strict';
/* LES NŒUDS DE PIPELINE D'UN PLUGIN : la forme d'une déclaration (`ctx.pipelines.registerNode`), validée ICI — par le
   cœur comme par le SDK de test, pour qu'un plugin refusé par l'un le soit par l'autre.

   Un nœud de plugin est une OPÉRATION : il reçoit ses champs (variables déjà remplies) et le périmètre amont, et rend
   `done` ou `failed` — tout de suite, ou plus tard par `ctx.pipelines.finish(token, …)` quand il a répondu
   `{ wait: true }` (un build Jenkins). Ses libellés sont des clés de SON dictionnaire, par convention :
     <plugin>.node.<id>.name · .phrase · .when · .when_not · .needs · .field.<key> · .choice.<key>.<valeur> · .output.<key>

   CHAMPS DYNAMIQUES — ce que le plugin ne connaît qu'une fois un autre champ rempli (les paramètres d'UN job Jenkins) :
     — `form` : un formulaire dont les sous-champs viennent du plugin ; sa valeur est un objet { nom: valeur } ;
     — `choice` + `dynamicChoices: true` : une liste dont les valeurs viennent du plugin (le paramètre qui reçoit la branche).
   `dependsOn` nomme les champs dont ils dépendent ; l'éditeur appelle alors `describe(params)` (3e argument de
   `registerNode`), qui rend { forms: { <key>: [sous-champ] }, choices: { <key>: [valeur] }, error? }. Le moteur ne
   les vérifie pas contre la description (elle vit chez le plugin, peut changer) : le plugin relit ce qu'il reçoit.
   Pur : aucune dépendance. */

const ID = /^[a-z][a-z0-9-]*$/;
const CLE = /^[a-z][a-z0-9_]*$/;
const CHAMPS = { text: 'texte', long_text: 'texte_long', number: 'nombre', checkbox: 'case', choice: 'choix', form: 'valeurs' };
// Les sous-champs d'un formulaire dynamique.
const SOUS = { text: 'texte', long_text: 'texte_long', number: 'nombre', checkbox: 'case', choice: 'choix' };
const MAX_SOUS = 200;
const MAX_CHOIX = 500;
const SORTIES = { text: 'texte', number: 'nombre' };
const ISSUES = { done: 'fait', failed: 'echec' };
// Les sorties que le moteur pose lui-même sur tout nœud : un plugin ne les redéclare pas.
const RESERVEES = new Set(['statut', 'lien', 'duree', 'tour', 'perimetre', 'raison']);

const exiger = (cond, message) => { if (!cond) throw new Error(message); };

/** Valide et normalise une déclaration ; lève avec un message qui nomme le plugin et le défaut. */
function valider(plugin, spec) {
  const ou = `${plugin} : pipelines.registerNode`;
  exiger(spec && typeof spec === 'object', `${ou}({ id, fields, outputs }) attendu`);
  exiger(ID.test(String(spec.id || '')), `${ou} — id en kebab-case requis`);
  const fields = Array.isArray(spec.fields) ? spec.fields : [];
  const vus = new Set();
  const champs = fields.map((f) => {
    exiger(f && CLE.test(String(f.key || '')), `${ou}(${spec.id}) — champ sans key en snake_case`);
    exiger(!vus.has(f.key), `${ou}(${spec.id}) — champ « ${f.key} » en double`);
    vus.add(f.key);
    exiger(Object.prototype.hasOwnProperty.call(CHAMPS, f.type), `${ou}(${spec.id}) — champ « ${f.key} » : type parmi ${Object.keys(CHAMPS).join(', ')}`);
    const c = { cle: String(f.key), type: CHAMPS[f.type], obligatoire: !!f.required };
    if (f.default !== undefined) c.defaut = f.default;
    const dynamique = f.type === 'form' || (f.type === 'choice' && f.dynamicChoices === true);
    if (f.type === 'choice' && dynamique) {
      c.type = 'choix_dynamique';
    } else if (f.type === 'choice') {
      exiger(Array.isArray(f.choices) && f.choices.length && f.choices.every((v) => typeof v === 'string' && v), `${ou}(${spec.id}) — champ « ${f.key} » : choices, une liste de chaînes`);
      c.choix = f.choices.map(String);
    }
    if (f.dependsOn !== undefined) {
      exiger(dynamique, `${ou}(${spec.id}) — champ « ${f.key} » : dependsOn n’a de sens que pour un champ form ou dynamicChoices`);
      exiger(Array.isArray(f.dependsOn) && f.dependsOn.every((k) => typeof k === 'string'), `${ou}(${spec.id}) — champ « ${f.key} » : dependsOn, une liste de keys`);
      c.dependDe = f.dependsOn.map(String);
    } else if (dynamique) c.dependDe = [];
    return c;
  });
  for (const c of champs) {
    for (const k of c.dependDe || []) {
      const cible = champs.find((x) => x.cle === k);
      exiger(cible && !cible.dependDe, `${ou}(${spec.id}) — champ « ${c.cle} » : dependsOn « ${k} » n’est pas un champ simple du nœud`);
    }
  }
  const sorties = (Array.isArray(spec.outputs) ? spec.outputs : []).map((o) => {
    exiger(o && CLE.test(String(o.key || '')), `${ou}(${spec.id}) — sortie sans key en snake_case`);
    exiger(!RESERVEES.has(o.key), `${ou}(${spec.id}) — sortie « ${o.key} » réservée au moteur`);
    exiger(Object.prototype.hasOwnProperty.call(SORTIES, o.type || 'text'), `${ou}(${spec.id}) — sortie « ${o.key} » : type parmi ${Object.keys(SORTIES).join(', ')}`);
    return { cle: String(o.key), type: SORTIES[o.type || 'text'] };
  });
  return { id: String(spec.id), champs, sorties, ecritDehors: spec.writesOutside !== false, dynamique: champs.some((c) => c.dependDe) };
}

/** Ce que rend `describe(params)`, nettoyé dans les mots du contrat : { forms, choices, error }. Ce qui ne correspond à
    aucun champ dynamique du nœud est ignoré ; un sous-champ mal formé lève (c'est un défaut du plugin). */
function description(plugin, decl, r) {
  const ou = `${plugin} : describe(${decl.id})`;
  exiger(r && typeof r === 'object', `${ou} — { forms, choices } attendu`);
  const forms = {}; const choices = {};
  for (const c of decl.champs) {
    if (c.type === 'valeurs' && r.forms && Array.isArray(r.forms[c.cle])) {
      const vus = new Set();
      forms[c.cle] = r.forms[c.cle].slice(0, MAX_SOUS).map((s) => {
        exiger(s && typeof s.name === 'string' && s.name.trim(), `${ou} — sous-champ de « ${c.cle} » sans name`);
        const name = s.name.trim().slice(0, 200);
        exiger(!vus.has(name), `${ou} — sous-champ « ${name} » en double`);
        vus.add(name);
        const type = s.type || 'text';
        exiger(Object.prototype.hasOwnProperty.call(SOUS, type), `${ou} — sous-champ « ${name} » : type parmi ${Object.keys(SOUS).join(', ')}`);
        const out = { name, type };
        if (s.required) out.required = true;
        if (s.default !== undefined && s.default !== null) out.default = typeof s.default === 'boolean' || typeof s.default === 'number' ? s.default : String(s.default).slice(0, 2000);
        if (s.description) out.description = String(s.description).slice(0, 500);
        if (type === 'choice') out.choices = (Array.isArray(s.choices) ? s.choices : []).slice(0, MAX_CHOIX).map((v) => String(v));
        return out;
      });
    }
    if (c.type === 'choix_dynamique' && r.choices && Array.isArray(r.choices[c.cle])) {
      choices[c.cle] = [...new Set(r.choices[c.cle].slice(0, MAX_CHOIX).map((v) => String(v)).filter(Boolean))];
    }
  }
  return { forms, choices, error: r.error ? String(r.error).slice(0, 300) : null };
}

/** La valeur d'un champ `form` telle qu'elle est enregistrée : un objet plat { nom: texte | nombre | booléen }. */
function valeursValides(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v)
    && Object.entries(v).every(([k, x]) => k && k.length <= 200 && ['string', 'number', 'boolean'].includes(typeof x));
}

/** Le résultat d'un démarrage ou d'un `finish`, dans les mots du moteur : { issue, sorties, raison } ou { attente }. */
function resultat(plugin, r, { attenteAdmise = true } = {}) {
  exiger(r && typeof r === 'object', `${plugin} : un nœud de pipeline rend { issue } ou { wait: true }`);
  if (r.wait === true) {
    exiger(attenteAdmise, `${plugin} : pipelines.finish — { issue } attendu, pas { wait }`);
    return { attente: true };
  }
  exiger(Object.prototype.hasOwnProperty.call(ISSUES, r.issue), `${plugin} : issue « ${r.issue} » — done ou failed`);
  const sorties = {};
  for (const [k, v] of Object.entries(r.outputs && typeof r.outputs === 'object' ? r.outputs : {})) {
    if (!CLE.test(k) || RESERVEES.has(k)) continue;
    sorties[k] = typeof v === 'number' ? v : String(v == null ? '' : v).slice(0, 4000);
  }
  return { issue: ISSUES[r.issue], sorties, raison: r.reason ? String(r.reason).slice(0, 500) : null };
}

/** Les clés de libellé du cœur → celles du plugin (l'éditeur les lit sous leur nom du cœur). */
function libelles(plugin, n) {
  const type = `${plugin}.${n.id}`;
  const base = `${plugin}.node.${n.id}`;
  const out = {
    [`pl.noeud.${type}.nom`]: `${base}.name`,
    [`pl.aide.${type}.phrase`]: `${base}.phrase`,
    [`pl.aide.${type}.quand`]: `${base}.when`,
    [`pl.aide.${type}.quand_pas`]: `${base}.when_not`,
    [`pl.aide.${type}.il_faut`]: `${base}.needs`,
  };
  for (const c of n.champs) {
    out[`pl.champ.${type}.${c.cle}`] = `${base}.field.${c.cle}`;
    for (const v of c.choix || []) out[`pl.choix.${c.cle}.${v}`] = `${base}.choice.${c.cle}.${v}`;
  }
  for (const s of n.sorties) out[`pl.sortie.${s.cle}`] = `${base}.output.${s.cle}`;
  return out;
}

module.exports = { valider, resultat, libelles, description, valeursValides, ISSUES, CHAMPS, SOUS, SORTIES };
