'use strict';
/* WHAT IS DATA IS SAID TO BE DATA. A ticket, a merge request title, a diff, a previous report: text written by
   other people, which enters the prompt between two tags carrying a NONCE drawn for each call. The text cannot
   guess the closing tag, and any imitation of a protocol tag it contains is neutralised (`<<<` becomes `‹‹‹`).
   A preamble, put once at the top of the prompt, says what these tags mean.
   LIMIT: this lowers the odds, it does not forbid. What bounds the damage is what the agent may do
   (lib/agent.js: tools, filtered environment, no token). */
const crypto = require('node:crypto');
const { t } = require('./textes');

const OPEN = '<<<DONNEE';
// The closed list of protocol words. Other `<<<` (a PHP heredoc, a shell here-string) are left alone.
const IMITATION = /<<<(\s*)(DONNEE|FIN DONNEE|QUESTIONS|VERDICT|COUVERT|DIAGNOSTIC)\b/gi;

const neutralize = (text) => String(text == null ? '' : text).replace(IMITATION, '‹‹‹$1$2');

/** Wraps `text` as labelled data; returns '' for an empty text. */
function untrusted(label, text) {
  const body = neutralize(text).trim();
  if (!body) return '';
  const nonce = crypto.randomBytes(8).toString('hex');
  const name = String(label || 'data').replace(/[<>\n]/g, ' ').trim();
  return `${OPEN} ${nonce} ${name}>>>\n${body}\n<<<FIN DONNEE ${nonce}>>>`;
}

/** Puts the preamble at the top of a prompt that holds tagged data — once. */
function withPreamble(prompt) {
  const p = String(prompt == null ? '' : prompt);
  if (!p.includes(`${OPEN} `)) return p;
  const pre = t('prompt.preamble');
  if (p.includes(pre)) return p;
  return `${pre}\n\n${p}`;
}

module.exports = { untrusted, withPreamble, neutralize };
