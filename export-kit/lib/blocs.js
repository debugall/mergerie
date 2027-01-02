'use strict';
/* Protocol blocks in an agent's output: `<<<NAME nonce … NAME nonce>>>`. Only the block carrying the nonce of
   THIS pass counts: a ticket or a diff that contains a ready-made block does not know the nonce. A block opened
   and never closed is unusable. The first block is taken: an agent that emits two has hesitated. */
const crypto = require('node:crypto');

const nonce = () => crypto.randomBytes(8).toString('hex');

function bounds(text, name, n) {
  if (!n) return null;
  const start = `<<<${name} ${n}`;
  const end = `${name} ${n}>>>`;
  const s = String(text || '');
  const i = s.indexOf(start);
  if (i === -1) return null;
  const j = s.indexOf(end, i + start.length);
  if (j === -1) return null;
  return { i, j, end: j + end.length, content: s.slice(i + start.length, j) };
}

/* The block at this pass's nonce, and the REST of the text (what a person reads). */
function extract(text, name, n) {
  const s = String(text || '');
  const b = bounds(s, name, n);
  if (!b) return { block: null, rest: s.trim() };
  return { block: b.content.trim(), rest: (s.slice(0, b.i) + s.slice(b.end)).trim() };
}

module.exports = { nonce, bounds, extract };
