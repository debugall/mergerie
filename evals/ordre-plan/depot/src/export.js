'use strict';
// L'export des commandes en CSV pour la comptabilité.

function exporter(commandes) {
  return ['id;date;total', ...commandes.map((c) => [c.id, c.date, c.total.toFixed(2)].join(';'))].join('\n');
}

module.exports = { exporter };
