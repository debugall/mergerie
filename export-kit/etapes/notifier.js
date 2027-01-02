'use strict';
/* NOTIFY: the text goes to the log, is shown at the end of the run (terminal and page) and, when NOTIF_WEBHOOK
   is set, is posted as `{"text": "..."}`. A webhook that fails is logged and does not change the exit code. */
const { current } = require('../lib/deroule');
const { sendWebhook } = require('../lib/notif');
const { log, mask } = require('../lib/journal');

async function notify({ text }) {
  const { run } = current();
  const s = mask(String(text == null ? '' : text));
  log(s);
  run.notifications = [...(run.notifications || []), s];
  await sendWebhook(s);
  return { issue: 'fait', outputs: {} };
}

module.exports = notify;
