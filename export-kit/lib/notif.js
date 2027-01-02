'use strict';
/* The webhook of the final notification: `POST {"text": "..."}`, the format Teams and Slack accept. A webhook
   that fails is logged and changes nothing else. */
const cfgModule = require('./config');
const { log, mask } = require('./journal');
const { t } = require('./textes');

async function sendWebhook(text) {
  const url = cfgModule.config.notifWebhook;
  if (!url) return false;
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: mask(text) }) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return true;
  } catch (e) {
    log(t('notif.webhook-failed', { detail: mask(e.message) }));
    return false;
  }
}

module.exports = { sendWebhook };
