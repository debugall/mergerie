'use strict';
// Les codes promotionnels et leur période de validité.

const CODES = {
  NOEL: { taux: 0.15, fin: '2026-12-24T23:59:59Z' },
  BIENVENUE: { taux: 0.05, fin: null },
};

function codeValide(code, maintenant = new Date()) {
  const c = CODES[code];
  if (!c) return false;
  return c.fin === null || maintenant <= new Date(c.fin);
}

module.exports = { CODES, codeValide };
