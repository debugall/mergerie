'use strict';
/* L'HISTORIQUE DES EXÉCUTIONS DU SCRIPT EXPORTÉ (localscript.js) : chaque run suivi, historisé et
   reprenable, y compris sur un autre poste. Un dossier par run sous `RUNS_DIR` — `state.json` (machine
   à états réécrite d'un bloc après chaque étape), `journal.jsonl` (chaque demande à l'agent et chaque
   réponse finale, en ajout seul), `raw/` (chaque appel en entier), les rapports de review, `handoff.md`
   — sans chemin absolu du poste : un dépôt y est son remote et sa branche. Tout ce qui s'y écrit passe
   par `mask` (motifs regroupés en un tableau, valeurs des variables secrètes).

   `ask_agent` est le SEUL appel à l'agent : il lit les options du CLI dans son `--help` (Claude et
   Copilot : `--session-id` choisi par le script, `--resume`), journalise et garde la sortie brute.
   `handoff.md` est écrit par le script, avec ce que le run a déjà — aucun appel d'agent en plus.
   `--list`, `--show` et `--resume` lisent ces fichiers avec jq ; un run ordinaire n'en a pas besoin.

   String.raw : du bash tel quel ; `${D}` écrit un `$`. Bash 3.2 compris. */

const D = '$';

function runsBash({ m, t, sq, conv }) {
  return String.raw`# ── ${t('local.script.runs-code')}
# One folder per run under RUNS_DIR: state.json (where it stands), journal.jsonl (every request and reply),
# raw/ (each agent call in full), prompt.md, reviews/, handoff.md. No absolute path of this machine in it:
# a repository is its origin remote and its branch, a folder its name under WORKSPACE_DIR.
SCRIPT_DIR=$(cd "$(dirname "${D}{BASH_SOURCE[0]}")" && pwd)
RUN_DIR=''; RUN_ID=''; RUN_STATUS=''; RUN_CREATED=''; RESUME=0; RESUME_RUN=''; RUNS_ACTION=''; RUNS_ARG=''
RESUME_STEP=''; RESUME_OPEN=''; CUR_REPO=''; CUR_DIR=''
REPLIES_DIR=$(mktemp -d)
FENCE=$(printf '\140\140\140')
RESUME_PROMPT=${sq(m('run-resume-prompt'))}
RUN_CLOSED=0

# ${D}{MASK_PATTERNS}: what is masked before anything reaches the journal, raw/, the reports or the note.
# One sed -E expression per line, portable (no I flag): add a line to mask something more. The values of
# the secret variables (tokens, and every variable of the environment or the .env whose name says
# TOKEN, SECRET, PASSWORD, KEY…) are masked as they are, whatever their shape.
MASK_PATTERNS=(
  's/([Aa]uthorization|AUTHORIZATION|[Pp]roxy-[Aa]uthorization)([[:space:]]*[:=][[:space:]]*)([Bb]earer|[Bb]asic|[Tt]oken)?[[:space:]]*[^[:space:]"]+/\1\2\3 ***/g'
  's/([Pp][Rr][Ii][Vv][Aa][Tt][Ee]-[Tt][Oo][Kk][Ee][Nn]|[Xx]-[Aa][Pp][Ii]-[Kk][Ee][Yy]|[Cc]ookie)([[:space:]]*:[[:space:]]*)[^[:space:]"]+/\1\2***/g'
  's/glpat-[A-Za-z0-9_-]{10,}/glpat-***/g'
  's/(gh[pousr]_|github_pat_)[A-Za-z0-9_]{20,}/\1***/g'
  's/(sk-[A-Za-z0-9-]*)[A-Za-z0-9_]{20,}/sk-***/g'
  's/xox[abposr]-[A-Za-z0-9-]{10,}/xox-***/g'
  's/AKIA[0-9A-Z]{16}/AKIA***/g'
  's/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/***.jwt/g'
  's/([A-Za-z0-9_]*([Pp][Aa][Ss][Ss][Ww][Oo][Rr][Dd]|[Pp][Aa][Ss][Ss][Ww][Dd]|[Ss][Ee][Cc][Rr][Ee][Tt]|[Tt][Oo][Kk][Ee][Nn]|[Aa][Pp][Ii]_?[Kk][Ee][Yy])["]?[[:space:]]*[:=][[:space:]]*["]?)[^"[:space:],;&]+/\1***/g'
  's#(://[^/:@[:space:]]+:)[^@/[:space:]]+@#\1***@#g'
  '/-----BEGIN [A-Z ]*PRIVATE KEY-----/,/-----END [A-Z ]*PRIVATE KEY-----/s/.*/[private key masked]/'
)
SECRET_NAMES='GITLAB_TOKEN GITHUB_TOKEN JIRA_TOKEN'
MASK_VALUES=''
# The secret values, read once the tokens are known (after they are asked): the names above, the .env's
# and the environment's whose name says it.
mask_init() {
  local n v
  MASK_VALUES=''
  for n in $SECRET_NAMES ${D}{ENV_SECRET_KEYS:-} $(compgen -e); do
    case $n in *[Tt][Oo][Kk][Ee][Nn]*|*[Ss][Ee][Cc][Rr][Ee][Tt]*|*[Pp][Aa][Ss][Ss][Ww]*|*_[Kk][Ee][Yy]|*[Aa][Pp][Ii][Kk][Ee][Yy]*|*[Cc][Rr][Ee][Dd][Ee][Nn][Tt][Ii][Aa][Ll]*) ;; *) continue ;; esac
    v=${D}{!n:-}
    [ ${D}{#v} -lt 6 ] || MASK_VALUES="$MASK_VALUES$v"$'\n'
  done
}
mask() {
  local e sed_args=()
  for e in "${D}{MASK_PATTERNS[@]}"; do sed_args+=(-e "$e"); done
  MASK_VALUES=$MASK_VALUES awk 'BEGIN { n = split(ENVIRON["MASK_VALUES"], v, "\n") }
    { for (i = 1; i <= n; i++) if (v[i] != "") while ((p = index($0, v[i])) > 0) $0 = substr($0, 1, p - 1) "***" substr($0, p + length(v[i])); print }' |
    sed -E "${D}{sed_args[@]}"
}
# Terminal escapes and control characters out: the journal stays valid JSON, readable by jq.
clean_text() { sed $'s/\033\\[[0-9;?]*[A-Za-z]//g' | tr -d '\000-\010\013\014\016-\037\177'; }
now_iso() { date -u +%Y-%m-%dT%H:%M:%SZ; }
new_uuid() {
  local u=''
  u=$(uuidgen 2>/dev/null || true)
  [ -n "$u" ] || [ ! -r /proc/sys/kernel/random/uuid ] || u=$(cat /proc/sys/kernel/random/uuid)
  if [ -z "$u" ]; then u=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n'); u="${D}{u:0:8}-${D}{u:8:4}-4${D}{u:13:3}-a${D}{u:17:3}-${D}{u:20:12}"; fi
  printf '%s' "$u" | tr 'A-Z' 'a-z'
}
res_all() { sed -n "s/^$2=//p" "$1"; }
res_has() { res_all "$1" "$2" | grep -qx -- "$3"; }

# The repository of a folder, the same on every machine: host/path of its origin remote, port and credentials left out.
repo_key() {
  remote_info "$(git -C "$1" remote get-url origin 2>/dev/null || true)"
  [ -z "$R_PATH" ] || printf '%s/%s' "${D}{R_HOST%%:*}" "$R_PATH"
}
# A folder's name: its path under WORKSPACE_DIR, otherwise its last component.
repo_name() {
  local ws=${D}{WORKSPACE_DIR:-}
  ws=${D}{ws/#\~/$HOME}; ws=${D}{ws%/}
  if [ -n "$ws" ] && [ "${D}{1#"$ws"/}" != "$1" ]; then printf '%s' "${D}{1#"$ws"/}"; else basename "$1"; fi
}

# One event per line, appended: when, which repository, which step and iteration, who (user = what the
# agent was asked, agent = its final reply, system = the script), what, the agent session and the commit.
journal() {
  [ -n "$RUN_DIR" ] || return 0
  local c sha=''
  c=$(printf '%s' "$4" | mask | clean_text)
  [ -z "$CUR_DIR" ] || sha=$(git -C "$CUR_DIR" rev-parse -q --verify HEAD 2>/dev/null || true)
  printf '{"ts":%s,"depot":%s,"etape":%s,"iteration":%s,"role":%s,"contenu":%s,"session":%s,"sha":%s}\n' \
    "$(json_str "$(now_iso)")" "$(json_str "$CUR_REPO")" "$(json_str "$2")" "${D}{3:-0}" "$(json_str "$1")" \
    "$(json_str "$c")" "$(json_str "${D}{5:-}")" "$(json_str "$sha")" >> "$RUN_DIR/journal.jsonl"
}

json_num() { case $1 in ''|*[!0-9.]*|*.*.*|.*) printf '%s' "${D}{2:-null}" ;; *) printf '%s' "$1" ;; esac; }
repo_json() {
  local f=$1 v st notes='' sessions='' done='' s a b dir sha=''
  for v in $(res_all "$f" score); do [ "$(json_num "$v" x)" = x ] || notes="$notes${D}{notes:+, }$v"; done
  while IFS='|' read -r s a b; do
    [ -z "$s" ] || sessions="$sessions${D}{sessions:+, }{\"id\": $(json_str "$s"), \"etape\": $(json_str "$a"), \"iteration\": $(json_num "$b" 0)}"
  done < <(res_all "$f" session)
  for v in $(res_all "$f" done); do done="$done${D}{done:+, }$(json_str "$v")"; done
  st=$(res_get "$f" status)
  case $st in ok|nothing|nobranch|uncommitted) v=termine ;; interrupted) v=interrompu ;; failed) v=echec ;; *) v=en_cours ;; esac
  dir=$(res_get "$f" dir)
  # The working branch's commit (the folder may be back on its own branch), otherwise the folder's.
  if [ -n "$dir" ]; then
    b=$(res_get "$f" branch)
    [ -z "$b" ] || sha=$(git -C "$dir" rev-parse -q --verify "refs/heads/$b" 2>/dev/null || true)
    [ -n "$sha" ] || sha=$(git -C "$dir" rev-parse -q --verify HEAD 2>/dev/null || true)
  fi
  printf '{"nom": %s, "depot": %s, "remote": %s, "branche": %s, "base": %s, "cible": %s, "branche_origine": %s, "etape": %s, "statut": %s, "resultat": %s, "iteration": %s, "sha": %s, "agent_start": %s, "mr": %s, "notes": [%s], "commits": %s, "duree": %s, "fait": [%s], "sessions": [%s], "session_ouverte": %s}' \
    "$(json_str "$(res_get "$f" name)")" "$(json_str "$(res_get "$f" repo)")" "$(json_str "$(res_get "$f" remote)")" \
    "$(json_str "$(res_get "$f" branch)")" "$(json_str "$(res_get "$f" base)")" "$(json_str "$(res_get "$f" target)")" \
    "$(json_str "$(res_get "$f" origin_branch)")" "$(json_str "$(res_get "$f" step)")" "$(json_str "$v")" "$(json_str "$st")" \
    "$(json_num "$(res_get "$f" iteration)" 0)" "$(json_str "$sha")" "$(json_str "$(res_get "$f" agent_start)")" \
    "$(json_str "$(res_get "$f" mr)")" "$notes" "$(json_str "$(res_get "$f" commits)")" "$(json_num "$(res_get "$f" seconds)" 0)" \
    "$done" "$sessions" "$(json_str "$(res_get "$f" session_open)")"
}
# state.json, whole, after every step: written next to it, then moved over it (never half-written).
write_state() {
  [ -n "$RUN_DIR" ] || return 0
  local n depots='' tmp="$RUN_DIR/.state.json.tmp"
  for n in $(ls "$RESULTS_DIR" | sort -n); do depots="$depots${D}{depots:+,
    }$(repo_json "$RESULTS_DIR/$n")"; done
  {
    printf '{\n  "version": 1,\n  "id": %s,\n  "statut": %s,\n  "cree": %s,\n  "maj": %s,\n  "agent": %s,\n' \
      "$(json_str "$RUN_ID")" "$(json_str "$RUN_STATUS")" "$(json_str "$RUN_CREATED")" "$(json_str "$(now_iso)")" "$(json_str "$(basename "$AGENT_BIN")")"
    printf '  "config": {"branch": %s, "base_branch": %s, "commit": %s, "push": %s, "create_mr": %s, "restore_branch": %s, "commit_message": %s, "mr_title": %s, "jira_ticket": %s, "converge": %s, "threshold": %s, "max_passes": %s},\n' \
      "$(json_str "$DEFAULT_BRANCH")" "$(json_str "$DEFAULT_BASE")" "$(json_num "$COMMIT" 1)" "$(json_num "$PUSH" 1)" "$(json_num "$CREATE_MR" 1)" \
      "$(json_num "$RESTORE_BRANCH" 1)" "$(json_str "$COMMIT_MESSAGE")" "$(json_str "$MR_TITLE")" \
      "$(json_str "$JIRA_TICKET")" "$(json_num "${D}{CONVERGE:-0}" 0)" "$(json_num "${D}{THRESHOLD:-}" null)" "$(json_num "${D}{MAX_PASSES:-}" null)"
    printf '  "depots": [\n    %s\n  ]\n}\n' "$depots"
  } > "$tmp" && mv -f "$tmp" "$RUN_DIR/state.json"
}

# RUNS_DIR: ~ and a relative path resolved from the script's folder, like the .env.
runs_root() {
  local r=${D}{RUNS_DIR:-.runs}
  r=${D}{r/#\~/$HOME}
  case $r in /*) ;; *) r="$SCRIPT_DIR/$r" ;; esac
  printf '%s' "${D}{r%/}"
}
run_start() {
  local root slug
  root=$(runs_root)
  if ! { mkdir -p "$root" && chmod 700 "$root"; } 2>/dev/null; then warn "$(printf ${sq(m('run-dir-failed'))} "$root")"; return 0; fi
  if git -C "$root" rev-parse --is-inside-work-tree >/dev/null 2>&1; then warn "$(printf ${sq(m('run-dir-in-repo'))} "$root")"; fi
  slug=$(printf '%s' "${D}{COMMIT_MESSAGE:-${D}{PROMPT%%$'\n'*}}" | LC_ALL=C sed -E 's/à|â|ä|À|Â/a/g; s/é|è|ê|ë|É|È/e/g; s/î|ï/i/g; s/ô|ö/o/g; s/ù|û|ü/u/g; s/ç|Ç/c/g' \
    | LC_ALL=C tr 'A-Z' 'a-z' | LC_ALL=C sed -E 's/[^a-z0-9]+/-/g; s/^-+//; s/-+$//' | cut -c1-40)
  RUN_ID="$(date +%Y%m%d-%H%M%S)-${D}{slug:-run}-$(od -An -N2 -tx1 /dev/urandom | tr -d ' \n')"
  RUN_DIR="$root/$RUN_ID"
  mask_init
  mkdir -p "$RUN_DIR/raw" "$RUN_DIR/reviews"; chmod 700 "$RUN_DIR"
  printf '%s\n' "$PROMPT" | mask > "$RUN_DIR/prompt.md"
  : > "$RUN_DIR/journal.jsonl"
  RUN_STATUS=en_cours; RUN_CREATED=$(now_iso)
  write_state
  journal system start 0 "$(printf ${sq(m('run-started'))} "$RUN_ID")"
  say "$(printf ${sq(m('run-dir'))} "$RUN_DIR")"
}
# The end of a run, whatever ends it: an unexpected exit leaves it failed, never "in progress".
run_close() {
  [ -n "$RUN_DIR" ] && [ "$RUN_CLOSED" = 0 ] || return 0
  RUN_CLOSED=1
  [ -z "${D}{1:-}" ] || RUN_STATUS=$1
  [ "$RUN_STATUS" != en_cours ] || RUN_STATUS=echec
  CUR_REPO=''; CUR_DIR=''
  journal system fin 0 "$RUN_STATUS"
  write_state
  write_handoff
}

# ── ${t('local.script.agent-code')}
# $1 = step, $2 = iteration, $3 = code (AGENT_ARGS) | review (REVIEW_ARGS), $4 = prompt, $5 = file for its
# output ('' = the terminal), $6 = the agent session to resume ('' = a new one), $7 = the prompt to send
# instead when that session is not on this machine.
# THE ONLY PLACE THAT KNOWS THE AGENT'S CLI: its options are read from its --help, never assumed.
# Claude and Copilot take a session id chosen here (--session-id) and resume it (--resume); Copilot also
# writes the whole session to a file (--share). Another CLI is called as it is, without a session.
ask_agent() {
  local step=$1 it=$2 flavour=$3 prompt=$4 out=${D}{5:-} resume=${D}{6:-} fallback=${D}{7:-} kind=other sid args=() sargs=() tmp rc=0 raw n f share=''
  if [ "$flavour" = review ]; then expand_args ${D}{REVIEW_ARGS[@]+"${D}{REVIEW_ARGS[@]}"}; else expand_args ${D}{AGENT_ARGS[@]+"${D}{AGENT_ARGS[@]}"}; fi
  case $(basename "$AGENT_BIN") in *claude*) kind=claude ;; *copilot*) kind=copilot ;; esac
  if [ "$kind" != other ]; then
    [ -n "${D}{AGENT_HELP:-}" ] || AGENT_HELP=$("$AGENT_BIN" --help 2>&1 < /dev/null || true)
    case $AGENT_HELP in *--session-id*) ;; *) kind=other ;; esac
  fi
  tmp=$(mktemp -d)
  sid=''
  if [ -n "$resume" ] && [ "$kind" != other ]; then
    case $kind in
      claude) f=$(find "${D}{CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects" -name "$resume.jsonl" 2>/dev/null | head -n 1 || true) ;;
      copilot) f=$(find "${D}{COPILOT_HOME:-$HOME/.copilot}" -maxdepth 3 -name "$resume*" 2>/dev/null | head -n 1 || true) ;;
    esac
    if [ -n "$f" ]; then
      sid=$resume; say "$(printf ${sq(m('run-resume-native'))} "$sid")"
      if [ "$kind" = claude ]; then sargs=(--resume "$sid"); else sargs=("--resume=$sid"); fi
    fi
  fi
  if [ -z "$sid" ]; then
    if [ -n "$resume" ] && [ -n "$fallback" ]; then prompt=$fallback; say "$(printf ${sq(m('run-resume-new'))} "$resume")"; fi
    sid=$(new_uuid)
    case $kind in claude) sargs=(--session-id "$sid") ;; copilot) sargs=("--session-id=$sid") ;; esac
  fi
  if [ "$kind" = copilot ]; then case $AGENT_HELP in *--share*) share="$tmp/session.md"; sargs+=("--share=$share") ;; esac; fi
  [ "$step" != agent ] || say "${D}{C_DIM}$ $AGENT_BIN ${D}{args[*]+${D}{args[*]}} ${D}{AGENT_PROMPT_FORM[*]+${D}{AGENT_PROMPT_FORM[*]}} …${D}{C_OFF}"
  res session "$sid|$step|$it"
  res session_open "$sid"
  journal user "$step" "$it" "$prompt" "$sid"
  # Standard error shown as it comes and kept; standard output to the terminal (or the file) and kept.
  if [ -n "$out" ]; then
    { "$AGENT_BIN" ${D}{args[@]+"${D}{args[@]}"} ${D}{sargs[@]+"${D}{sargs[@]}"} ${D}{AGENT_PROMPT_FORM[@]+"${D}{AGENT_PROMPT_FORM[@]}"} "$prompt" < /dev/null 2>&1 1>&3 3>&- 9>&- | tee "$tmp/err" >&2 3>&-; } 3> "$tmp/out" || rc=$?
    cp "$tmp/out" "$out"
  else
    { "$AGENT_BIN" ${D}{args[@]+"${D}{args[@]}"} ${D}{sargs[@]+"${D}{sargs[@]}"} ${D}{AGENT_PROMPT_FORM[@]+"${D}{AGENT_PROMPT_FORM[@]}"} "$prompt" < /dev/null 2>&1 1>&3 3>&- 9>&- | tee "$tmp/err" >&2 3>&-; } 3>&1 | tee "$tmp/out" || rc=$?
  fi
  if [ -n "$RUN_DIR" ]; then
    n=$(( $(ls "$RUN_DIR/raw" | wc -l) + 1 ))
    raw="$RUN_DIR/raw/$(printf '%03d' "$n")-$step-$it.log"
    {
      printf '# %s · %s · %s #%s · session %s · code %s\n\n## stdout\n' "$(now_iso)" "$CUR_REPO" "$step" "$it" "$sid" "$rc"
      cat "$tmp/out"; printf '\n## stderr\n'; cat "$tmp/err"
      if [ -n "$share" ] && [ -f "$share" ]; then printf '\n## session\n'; cat "$share"; fi
      if [ "$kind" = claude ]; then
        f=$(find "${D}{CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects" -name "$sid.jsonl" 2>/dev/null | head -n 1 || true)
        if [ -n "$f" ]; then printf '\n## session\n'; cat "$f"; fi
      fi
    } | mask | clean_text > "$raw"
  fi
  journal agent "$step" "$it" "$(cat "$tmp/out")" "$sid"
  [ "$flavour" = review ] || [ -z "$RES_FILE" ] || mask < "$tmp/out" > "$REPLIES_DIR/$(basename "$RES_FILE")"
  [ "$rc" -ne 0 ] || res session_open ''
  rm -rf "$tmp"
  return "$rc"
}

# A fresh session taking over an interrupted one: the note, the last exchanges, and where the whole journal is — never the journal itself.
resume_context() {
  local h="$RUN_DIR/handoff.md" last=''
  if command -v jq >/dev/null 2>&1 && [ -s "$RUN_DIR/journal.jsonl" ]; then
    last=$(jq -rs --arg d "$CUR_REPO" '[.[] | select(.depot == $d and .role != "system")] | .[-6:] | .[]
      | "[\(.ts)] \(.role) · \(.etape) #\(.iteration)\n\(.contenu | if length > 3000 then .[0:3000] + " […]" else . end)\n"' "$RUN_DIR/journal.jsonl" 2>/dev/null || true)
  fi
  printf '\n\n%s\n' "$(printf ${sq(m('run-context'))} "$RUN_ID" "$RESUME_STEP")"
  if [ -f "$h" ]; then printf '\n%s\n\n%s\n' ${sq(m('run-context-handoff'))} "$(cat "$h")"; fi
  if [ -n "$last" ]; then printf '\n%s\n\n%s\n' ${sq(m('run-context-last'))} "$last"; fi
  printf '\n%s\n' "$(printf ${sq(m('run-context-journal'))} "$RUN_DIR/journal.jsonl")"
}

# handoff.md, written by the script from what the run already has — no extra call to the agent: per
# repository, what is done (commits, files, merge request, scores), the agent's last reply, what is
# left (the last review under the threshold, the step it stopped at) and what blocks.
write_handoff() {
  [ -n "$RUN_DIR" ] || return 0
  local n f dir st tgt v rev k c tip tmp="$RUN_DIR/.handoff.md.tmp"
  {
    printf '# %s\n\n' "$(printf ${sq(m('handoff-title'))} "$RUN_ID")"
    printf -- '- %s\n- %s\n' "$(printf ${sq(m('handoff-status'))} "$RUN_STATUS")" "$(printf ${sq(m('handoff-updated'))} "$(now_iso)")"
    for n in $(ls "$RESULTS_DIR" | sort -n); do
      f="$RESULTS_DIR/$n"; dir=$(res_get "$f" dir); st=$(res_get "$f" status); tgt=$(res_get "$f" target)
      printf '\n## %s\n\n' "$(res_get "$f" name)"
      printf -- '- %s\n' "$(printf ${sq(m('handoff-repo'))} "$(res_get "$f" repo)" "$(res_get "$f" branch)" "${D}{tgt:-—}")"
      printf -- '- %s\n' "$(printf ${sq(m('handoff-step'))} "$(res_get "$f" step)" "${D}{st:-en_cours}")"
      v=$(res_get "$f" mr); [ -z "$v" ] || printf -- '- MR : %s\n' "$v"
      v=$(res_all "$f" score | tr '\n' ' '); [ -z "${D}{v// /}" ] || printf -- '- %s\n' "$(printf ${sq(m('handoff-scores'))} "$v")"
      printf '\n### %s\n\n' ${sq(m('handoff-done'))}
      if [ -n "$tgt" ] && [ -d "$dir" ]; then
        v=$tgt; git -C "$dir" rev-parse -q --verify "$v^{commit}" >/dev/null 2>&1 || v="origin/$tgt"
        # The working branch, wherever the folder stands now (RESTORE_BRANCH takes it back to its own).
        tip=HEAD; git -C "$dir" rev-parse -q --verify "refs/heads/$(res_get "$f" branch)" >/dev/null 2>&1 && tip="refs/heads/$(res_get "$f" branch)"
        if git -C "$dir" rev-parse -q --verify "$v^{commit}" >/dev/null 2>&1; then
          git -C "$dir" log --format='- %h %s' "$v..$tip" 2>/dev/null | head -n 20
          printf '\n%s\n%s\n%s\n' "$FENCE" "$(git -C "$dir" diff --stat "$v...$tip" 2>/dev/null | tail -n 30)" "$FENCE"
        fi
      fi
      if [ -s "$REPLIES_DIR/$n" ]; then
        printf '\n### %s\n\n%s\n' ${sq(m('handoff-reply'))} "$(head -n 80 "$REPLIES_DIR/$n")"
      fi
      printf '\n### %s\n\n' ${sq(m('handoff-left'))}
      rev=''; k=-1
      for v in "$RUN_DIR/reviews/$(res_get "$f" name)"/review-*.md; do
        [ -f "$v" ] || continue
        c=${D}{v##*/review-}; c=${D}{c%.md}
        [ "$c" -le "$k" ] || { k=$c; rev=$v; }
      done
      case $st in
        ok|nothing|nobranch|uncommitted)
          if [ -n "$rev" ] && [ -n "${D}{THRESHOLD:-}" ] && v=$(score_of "$rev") && [ -n "$v" ] && ! at_least "$v" "$THRESHOLD"; then
            printf '%s\n\n%s\n' "$(printf ${sq(m('handoff-below'))} "$v" "$THRESHOLD" "reviews/$(res_get "$f" name)/$(basename "$rev")")" "$(head -n 80 "$rev")"
          else printf '%s\n' ${sq(m('handoff-nothing-left'))}; fi ;;
        *) printf '%s\n' "$(printf ${sq(m('handoff-resume'))} "$(res_get "$f" step)" "$RUN_ID")"
          if [ -n "$rev" ]; then printf '\n%s\n\n%s\n' "$(printf ${sq(m('handoff-last-review'))} "reviews/$(res_get "$f" name)/$(basename "$rev")")" "$(head -n 80 "$rev")"; fi ;;
      esac
      printf '\n### %s\n\n' ${sq(m('handoff-blocking'))}
      v=''
      case $st in
        interrupted) v=$(printf ${sq(m('handoff-interrupted'))} "$(res_get "$f" step)") ;;
        failed) v=$(printf ${sq(m('handoff-failed'))} "$(res_get "$f" step)") ;;
      esac
      [ -z "$v" ] || printf -- '- %s\n' "$v"
      while IFS= read -r v; do [ -z "$v" ] || printf -- '- %s\n' "$v"; done < <(res_all "$f" blocking)
      [ -n "$st" ] && [ "$st" != interrupted ] && [ "$st" != failed ] && [ -z "$(res_all "$f" blocking)" ] && printf '%s\n' ${sq(m('handoff-none'))} || true
    done
  } | mask > "$tmp" && mv -f "$tmp" "$RUN_DIR/handoff.md"
}

# --list, --show, --resume: a run by its folder name, a unique prefix of it, or its path.
need_jq() { command -v jq >/dev/null 2>&1 || fail ${sq(m('run-need-jq'))}; }
run_find() {
  local root c hits=() d
  if [ -f "$1/state.json" ]; then (cd "$1" && pwd); return 0; fi
  root=$(runs_root)
  [ ! -f "$root/$1/state.json" ] || { printf '%s' "$root/$1"; return 0; }
  for d in "$root"/*/; do
    d=${D}{d%/}; c=$(basename "$d")
    case $c in "$1"*|*"$1"*) [ ! -f "$d/state.json" ] || hits+=("$d") ;; esac
  done
  [ ${D}{#hits[@]} -gt 0 ] || fail "$(printf ${sq(m('run-not-found'))} "$1")"
  [ ${D}{#hits[@]} -eq 1 ] || fail "$(printf ${sq(m('run-ambiguous'))} "$1")"
  printf '%s' "${D}{hits[0]}"
}
runs_list() {
  local root d n=0
  need_jq
  root=$(runs_root)
  for d in "$root"/*/state.json; do
    [ -f "$d" ] || continue
    [ "$n" -gt 0 ] || printf '%-48s  %-10s  %-22s  %s\n' ${sq(m('run-col-id'))} ${sq(m('run-col-status'))} ${sq(m('run-col-step'))} MR
    n=$((n + 1))
    jq -r '(.depots | length) as $n | [.id, .statut, ([.depots[] | (if $n > 1 then .nom + ":" else "" end) + .etape] | join(" ")),
      ([.depots[].mr | select(. != null and . != "")] | join(" "))] | @tsv' "$d" 2>/dev/null |
      while IFS=$'\t' read -r a b c e; do printf '%-48s  %-10s  %-22s  %s\n' "$a" "$b" "${D}{c:--}" "${D}{e:--}"; done
  done
  [ "$n" -gt 0 ] || say "$(printf ${sq(m('run-none'))} "$root")"
}
runs_show() {
  local d
  need_jq
  d=$(run_find "$1")
  jq -r '"\(.id) — \(.statut) (\(.cree) → \(.maj))", (.depots[] | "  \(.nom) · \(.depot) · \(.branche) → \(.cible) · \(.etape)\(if .mr != "" then " · MR " + .mr else "" end)\(if (.notes | length) > 0 then " · " + (.notes | map(tostring) | join(" → ")) + "/10" else "" end)")' "$d/state.json"
  printf '\n'
  jq -r '"── \(.ts)  \(if .depot != "" then .depot + "  " else "" end)\(.etape) #\(.iteration)  \(.role)\(if .session != "" then "  [" + .session[0:8] + "]" else "" end)\(if .sha != "" then "  @" + .sha[0:8] else "" end)",
    (.contenu | split("\n") | map("   " + .) | join("\n")), ""' "$d/journal.jsonl"
}

# One setting of a run's state.json as one line of text; an array or an object reads as nothing.
run_field() {
  jq -r --arg k "$2" '.config[$k] | if type == "string" or type == "number" or type == "boolean" then tostring else "" end | gsub("[\r\n]"; " ")' "$1/state.json"
}

# --resume: the run's state read back — request, settings, repositories found again on this machine by
# their remote under WORKSPACE_DIR — and each folder's step, so the loop starts where it stopped.
resume_load() {
  local d n k nom key spec cand c br bs
  need_jq
  d=$(run_find "$1")
  if [ "$(jq -r .statut "$d/state.json")" = termine ]; then
    say "$(printf ${sq(m('run-finished'))} "$(basename "$d")")"
    jq -r '.depots[] | "  \(.nom) · \(.resultat) · \(.etape)\(if .mr != "" then " · MR " + .mr else "" end)"' "$d/state.json" >&2
    exit 0
  fi
  RUN_ID=$(basename "$d"); RESUME=1
  RUN_CREATED=$(jq -r '.cree // ""' "$d/state.json")
  PROMPT=$(cat "$d/prompt.md"); PROMPT_FILE=''
  # Never evaluated: a state.json may come from a shared repository. One line of text per field, the switches checked.
  COMMIT=$(run_field "$d" commit); PUSH=$(run_field "$d" push); CREATE_MR=$(run_field "$d" create_mr); RESTORE_BRANCH=$(run_field "$d" restore_branch)
  for k in "$COMMIT" "$PUSH" "$CREATE_MR" "$RESTORE_BRANCH"; do case $k in 0|1) ;; *) fail "$(printf ${sq(m('run-bad-state'))} "$d")" ;; esac; done
  COMMIT_MESSAGE=$(run_field "$d" commit_message); MR_TITLE=$(run_field "$d" mr_title); JIRA_TICKET=$(run_field "$d" jira_ticket)
${conv ? String.raw`  CONVERGE=$(run_field "$d" converge); THRESHOLD=$(run_field "$d" threshold); MAX_PASSES=$(run_field "$d" max_passes)
  case $CONVERGE in 0|1) ;; *) fail "$(printf ${sq(m('run-bad-state'))} "$d")" ;; esac
  case $THRESHOLD in ''|*[!0-9.]*) fail "$(printf ${sq(m('run-bad-state'))} "$d")" ;; esac
  case $MAX_PASSES in ''|*[!0-9]*) fail "$(printf ${sq(m('run-bad-state'))} "$d")" ;; esac
` : ''}  BRANCH=''; BASE_BRANCH=''; OPT_FOLDERS=()
  n=$(jq '.depots | length' "$d/state.json")
  for k in $(seq 0 $((n - 1))); do
    nom=$(jq -r ".depots[$k].nom" "$d/state.json"); key=$(jq -r ".depots[$k].depot" "$d/state.json")
    # A folder name from a shared state.json stays under WORKSPACE_DIR.
    case $nom in ''|/*|*..*|*$'\n'*) fail "$(printf ${sq(m('run-bad-state'))} "$d")" ;; esac
    br=$(jq -r ".depots[$k].branche" "$d/state.json"); bs=$(jq -r ".depots[$k].base" "$d/state.json")
    cand="${D}{WORKSPACE_DIR/#\~/$HOME}/$nom"
    if [ -n "$key" ] && [ "$(repo_key "$cand")" != "$key" ]; then
      for c in "${D}{WORKSPACE_DIR/#\~/$HOME}"/*/ "$PWD"/*/; do
        c=${D}{c%/}; [ "$(repo_key "$c" 2>/dev/null)" != "$key" ] || { cand=$c; break; }
      done
      [ "$(repo_key "$cand")" = "$key" ] || warn "$(printf ${sq(m('run-repo-missing'))} "$nom" "$key")"
    fi
    spec=$cand; [ -z "$br" ] || spec="$spec:$br"; [ -z "$bs" ] || spec="$spec<$bs"
    OPT_FOLDERS+=("$spec")
    jq -r ".depots[$k] | walk(if type == \"string\" then gsub(\"[\\r\\n]\"; \" \") else . end) | (\"name=\" + .nom), (\"repo=\" + .depot), (\"remote=\" + .remote), (\"branch=\" + .branche), (\"base=\" + .base),
      (\"target=\" + .cible), (\"origin_branch=\" + .branche_origine), (\"step=\" + .etape), (\"status=\" + .resultat),
      (\"iteration=\" + (.iteration | tostring)), (\"agent_start=\" + .agent_start), (\"mr=\" + .mr), (\"commits=\" + .commits),
      (.notes[] | \"score=\" + tostring), (.fait[] | \"done=\" + .), (.sessions[] | \"session=\" + .id + \"|\" + .etape + \"|\" + (.iteration | tostring)),
      (\"session_open=\" + .session_ouverte)" "$d/state.json" > "$RESULTS_DIR/$((k + 1))"
    jq -rs --arg d "$nom" '[.[] | select(.depot == $d and .role == "agent" and .etape != "review")] | last | .contenu // empty' "$d/journal.jsonl" \
      > "$REPLIES_DIR/$((k + 1))" 2>/dev/null || true
  done
  # Only now, everything read and checked: a refused resume leaves the run as it was.
  RUN_DIR=$d; RUN_STATUS=en_cours
}
# A folder of a resumed run: its earlier state comes back first (the results file is kept, not rewritten).
resume_folder() {
  RESUME_STEP=$(res_get "$RES_FILE" step); RESUME_OPEN=$(res_get "$RES_FILE" session_open)
}`;
}

module.exports = { runsBash };
