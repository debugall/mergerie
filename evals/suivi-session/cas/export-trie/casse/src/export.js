'use strict';
// L'export des commandes, par date croissante.

function exporter(commandes) {
  const triees = [...commandes].sort((a, b) => (a.date < b.date ? -1 : 1));
  return ['id;date;total', ...triees.map((c) => [c.id, c.date, c.total].join(';'))].join('\n');
}

module.exports = { exporter };
