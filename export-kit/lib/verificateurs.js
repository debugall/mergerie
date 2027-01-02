'use strict';
/* `verificateurs.json`, READ ONCE, at start, before any agent runs: checked, then frozen for the run — the steps
   use what `start` read, never the file again, so an agent that rewrites it mid-run changes nothing. Its hash is
   kept in the run's state: `--reprendre` refuses a run whose file changed since it started.
   Format: `{ verificateurs: [{ nom, depots, commandes, delai_s, rejouer_sur_base, env }], essais }`. `env`: names of
   variables given back to the commands (they get the program's environment WITHOUT its secrets, lib/commandes.js). */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const cfgModule = require('./config');
const { t } = require('./textes');

const FILE = 'verificateurs.json';
const oneLine = (s) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').trim();

/* The text of the file, checked. Without any verifier: null (a verification step then fails: nothing to verify).
   Anything malformed throws, naming the file. */
function parse(text) {
  const bad = (detail) => new Error(t('verify.file-invalid', { file: FILE, detail }));
  let raw;
  try { raw = JSON.parse(text); } catch (e) { throw bad(e.message); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw bad('{ "verificateurs": [...] }');
  const list = raw.verificateurs == null ? [] : raw.verificateurs;
  if (!Array.isArray(list)) throw bad('"verificateurs" is not a list');
  const essais = raw.essais == null ? 2 : Number(raw.essais);
  if (!Number.isInteger(essais) || essais < 1 || essais > 5) throw bad('"essais": a whole number from 1 to 5');
  const seen = new Set();
  const verifiers = list.map((v, i) => {
    const where = `verificateurs[${i}]`;
    if (!v || typeof v !== 'object') throw bad(where);
    const nom = oneLine(v.nom);
    if (!nom) throw bad(`${where}.nom`);
    if (seen.has(nom)) throw bad(`${where}.nom « ${nom} » twice`);
    seen.add(nom);
    const depots = v.depots == null ? ['*'] : v.depots;
    if (!Array.isArray(depots) || !depots.length || depots.some((d) => d !== '*' && !/^DEPOT_[1-9]\d*$/.test(String(d)))) throw bad(`${where}.depots: "*" or DEPOT_1, DEPOT_2…`);
    if (!Array.isArray(v.commandes) || !v.commandes.length || v.commandes.some((c) => typeof c !== 'string' || !c.trim())) throw bad(`${where}.commandes`);
    const delai = v.delai_s == null ? 900 : Number(v.delai_s);
    if (!Number.isFinite(delai) || delai <= 0) throw bad(`${where}.delai_s`);
    if (v.rejouer_sur_base != null && typeof v.rejouer_sur_base !== 'boolean') throw bad(`${where}.rejouer_sur_base: true or false`);
    const env = v.env == null ? [] : v.env;
    if (!Array.isArray(env) || env.some((n) => typeof n !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(n))) throw bad(`${where}.env: a list of variable names`);
    return { nom, depots: depots.map(String), commandes: v.commandes.map((c) => c.trim()), delai_s: delai, rejouer_sur_base: v.rejouer_sur_base !== false, env: [...new Set(env)] };
  });
  if (!verifiers.length) return null;
  return { verifiers, essais };
}

/* The file as it is now: `{ verifiers: { verifiers, essais } | null, sha }` — `null` when absent or empty, `sha` of
   its bytes (`absent` without a file). Malformed: throws, naming the file. */
function read(root = cfgModule.ROOT) {
  const file = path.join(root, FILE);
  if (!fs.existsSync(file)) return { verifiers: null, sha: 'absent' };
  const bytes = fs.readFileSync(file);
  return { verifiers: parse(bytes.toString('utf8')), sha: crypto.createHash('sha256').update(bytes).digest('hex') };
}
const loadVerifiers = (root) => read(root).verifiers;

module.exports = { read, parse, loadVerifiers, FILE };
