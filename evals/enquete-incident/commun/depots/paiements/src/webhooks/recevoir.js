'use strict';
const { verifierSignature } = require('./signature');

// POST /webhooks/paiement — le corps arrive déjà décodé par le middleware JSON.
function recevoir(req, res) {
  verifierSignature(JSON.stringify(req.body), req.headers['x-signature'], process.env.WEBHOOK_SECRET);
  res.statusCode = 204;
  res.end();
}

module.exports = { recevoir };
