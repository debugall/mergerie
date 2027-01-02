'use strict';
/* The run log: one timestamped line per event, in `etat/<id>/journal.log` and on standard output.
   MASKING: every occurrence of the values of FORGE_TOKEN and JIRA_TOKEN — and of any variable named like a
   secret (TOKEN, SECRET, PASSWORD, KEY, WEBHOOK…) — becomes `***` — in the log, in
   etat.json, in the saved agent outputs and in error messages. Everything that is written goes through
   `mask` first. */
const fs = require('node:fs');

const SECRET_VARS = ['FORGE_TOKEN', 'JIRA_TOKEN'];
let file = null;
let quiet = false;
const listeners = new Set();

// Any other variable named like a secret is masked too (8 characters at least: a short value is not one).
const SECRET_NAME = /TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|PRIVATE_?KEY|WEBHOOK|CREDENTIAL/i;
/* The secrets, longest first: a secret that contains another one is masked whole, not in two pieces. */
function secrets(env = process.env) {
  const named = Object.keys(env).filter((k) => !SECRET_VARS.includes(k) && SECRET_NAME.test(k)).map((k) => String(env[k] || '').trim()).filter((v) => v.length >= 8);
  return [...new Set([...SECRET_VARS.map((k) => String(env[k] || '').trim()).filter((v) => v.length >= 4), ...named])]
    .sort((a, b) => b.length - a.length);
}
function mask(text, env = process.env) {
  let s = String(text == null ? '' : text);
  for (const m of secrets(env)) if (s.includes(m)) s = s.split(m).join('***');
  return s;
}
/* A whole JSON value, masked string by string (etat.json, questions.json). */
function maskDeep(value, env = process.env) {
  if (typeof value === 'string') return mask(value, env);
  if (Array.isArray(value)) return value.map((v) => maskDeep(v, env));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, maskDeep(v, env)]));
  return value;
}

const stamp = (d = new Date()) => d.toISOString().replace('T', ' ').slice(0, 19);

function open(path) { file = path; }
function close() { file = null; }
function setQuiet(q) { quiet = !!q; }
function onLine(fn) { listeners.add(fn); return () => listeners.delete(fn); }

function log(message) {
  const line = `${stamp()} ${mask(message)}`;
  if (file) { try { fs.appendFileSync(file, `${line}\n`); } catch { /* a log that cannot be written never stops the run */ } }
  if (!quiet) process.stdout.write(`${line}\n`);
  for (const fn of listeners) { try { fn(line); } catch { /* ignore */ } }
  return line;
}

/* The last n lines of the log file, for the local page. */
function tail(path, n = 20) {
  try { return fs.readFileSync(path, 'utf8').trimEnd().split('\n').slice(-n); } catch { return []; }
}

module.exports = { log, mask, maskDeep, secrets, open, close, setQuiet, onLine, tail, SECRET_VARS };
