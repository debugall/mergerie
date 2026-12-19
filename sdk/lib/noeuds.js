'use strict';
/* LES NŒUDS DE PIPELINE D'UN PLUGIN : la forme d'une déclaration (`ctx.pipelines.registerNode`), validée ICI — par le
   cœur comme par le SDK de test, pour qu'un plugin refusé par l'un le soit par l'autre.

   Un nœud de plugin est une OPÉRATION : il reçoit ses champs (variables déjà remplies) et le périmètre amont, et rend
   `done` ou `failed` — tout de suite, ou plus tard par `ctx.pipelines.finish(token, …)` quand il a répondu
   `{ wait: true }` (un build Jenkins). Ses libellés sont des clés de SON dictionnaire, par convention :
     <plugin>.node.<id>.name · .phrase · .when · .when_not · .needs · .field.<key> · .choice.<key>.<valeur> · .output.<key>
   Pur : aucune dépendance. */

const ID = /^[a-z][a-z0-9-]*$/;
const CLE = /^[a-z][a-z0-9_]*$/;
const CHAMPS = { text: 'texte', long_text: 'texte_long', number: 'nombre', checkbox: 'case', choice: 'choix' };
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
    if (f.type === 'choice') {
      exiger(Array.isArray(f.choices) && f.choices.length && f.choices.every((v) => typeof v === 'string' && v), `${ou}(${spec.id}) — champ « ${f.key} » : choices, une liste de chaînes`);
      c.choix = f.choices.map(String);
    }
    return c;
  });
  const sorties = (Array.isArray(spec.outputs) ? spec.outputs : []).map((o) => {
    exiger(o && CLE.test(String(o.key || '')), `${ou}(${spec.id}) — sortie sans key en snake_case`);
    exiger(!RESERVEES.has(o.key), `${ou}(${spec.id}) — sortie « ${o.key} » réservée au moteur`);
    exiger(Object.prototype.hasOwnProperty.call(SORTIES, o.type || 'text'), `${ou}(${spec.id}) — sortie « ${o.key} » : type parmi ${Object.keys(SORTIES).join(', ')}`);
    return { cle: String(o.key), type: SORTIES[o.type || 'text'] };
  });
  return { id: String(spec.id), champs, sorties, ecritDehors: spec.writesOutside !== false };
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

module.exports = { valider, resultat, libelles, ISSUES, CHAMPS, SORTIES };
