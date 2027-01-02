'use strict';
/* The command line of `lancer.sh` / `lancer.cmd`:
     PROJ-123                  the first field of the form (the ticket)
     --entree field=value      any field of the form, once per field
     --ui                      the local page
     --reprendre <id|ticket>   resume a run
     --verifier                only the checks, then exit
     --aide                    help */
const { t } = require('./textes');

function parse(argv) {
  const out = { positional: [], inputs: {}, ui: false, resume: null, verify: false, help: false, errors: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const value = (name) => {
      if (a.includes('=') && a.startsWith(`${name}=`)) return a.slice(name.length + 1);
      i += 1;
      if (i >= argv.length) { out.errors.push(t('cli.value-missing', { option: name })); return null; }
      return argv[i];
    };
    if (a === '--ui') out.ui = true;
    else if (a === '--verifier') out.verify = true;
    else if (a === '--aide' || a === '--help' || a === '-h') out.help = true;
    else if (a === '--reprendre' || a.startsWith('--reprendre=')) out.resume = value('--reprendre');
    else if (a === '--entree' || a.startsWith('--entree=')) {
      const v = value('--entree');
      if (v == null) continue;
      const j = v.indexOf('=');
      if (j <= 0) out.errors.push(t('cli.input-invalid', { value: v }));
      else out.inputs[v.slice(0, j).trim()] = v.slice(j + 1);
    } else if (a.startsWith('--')) out.errors.push(t('cli.unknown', { option: a }));
    else out.positional.push(a);
  }
  return out;
}

module.exports = { parse };
