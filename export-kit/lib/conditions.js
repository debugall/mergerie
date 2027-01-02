'use strict';
/* The helpers of the conditions written in pipeline.js. A missing output makes a line FALSE, whatever the
   operator — `!=` included. Texts compare without case. */
const present = (v) => v !== undefined && v !== null;
const num = (v) => (typeof v === 'number' ? v : Number(String(v).replace(',', '.')));

const eq = (v, n) => present(v) && num(v) === n;
const ne = (v, n) => present(v) && num(v) !== n;
const contains = (v, s) => present(v) && String(v).toLowerCase().includes(String(s).toLowerCase());
const notContains = (v, s) => present(v) && !String(v).toLowerCase().includes(String(s).toLowerCase());
const isEmpty = (v) => present(v) && (Array.isArray(v) ? v.length === 0 : !String(v).trim());
const notEmpty = (v) => present(v) && (Array.isArray(v) ? v.length > 0 : !!String(v).trim());

module.exports = { present, eq, ne, contains, notContains, isEmpty, notEmpty };
