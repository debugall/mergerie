# export-kit — notes for the maintainer (never copied into an export)

This folder is the fixed half of "Export as standalone code" (`export-pipeline.md`, lots 1 and 2): everything here is
copied as is into the archive by `src/jobs/pipeline/export-code.js`, except this file. The generated half —
`pipeline.js`, `pipeline.json`, `README.md`, `.env.example`, `ui/graphe.svg`, `lib/textes.json`,
`test/chemins.test.js`, `test/non-prouve.json`, `verificateurs.json` — is written at export.

Rules, checked by `scripts/check-export-kit.js` (part of `npm run check`): `'use strict';` first; `require` only
`node:*` and files of the kit; same keys in `textes/fr.json` and `textes/en.json`, every literal `t('key')`
among them; `regles/`, `gabarits/env.*.txt` blocks and `gabarits/README.*.md` placeholders paired fr/en; no word
naming the tool nor a licence in any file but this one; one `etapes/<step>.js` and one `test/scenarios/<type>.js`
per exported node type, the scenario declaring a `cas` for every outcome of the type in the catalogue (read behind
a throwaway `MERGERIE_DATA_DIR`), each one but the default provoking something (`agent`, `forge`, `jira`, `verif`,
`reponse`) or `impossible` with its reason.

## Adding a way for a step to fail

Add a `cas` to `test/scenarios/<type>.js`: `agent` (a mode of `test/faux-agent.js`, per genre: code, review,
tests, diag), `verif` (`{ base | branche: mode }` of `test/faux-verificateur.js`: ok, ko, delai, supprime — the red
side, tried `essais` times), `reponse` (an approval's `oui` / `non`), or `forge` / `jira` (a failure of the fakes,
aimed at the n-th operation of kind `op`); `si` / `variantes` / `quand` to restrict it. The first `cas` of an
outcome provokes it in the enumeration (a node with several handled outcomes is a decision point, like a
condition); every other non-default `cas` gets its own test on the shortest path to each node of that type. An
outcome no fake can provoke gets a `cas` with `impossible: '<reason>'` (`quand: { param: value }`: only there).

## Where this differs from the spec, and why

- **Drafts.** A duplicated "Ticket → MR" model is a draft (its Verification nodes have no verifier). Lot 2 reduces
  nothing any more but disabled (and then unreachable) nodes; the export refuses a draft only for validation errors
  on nodes that survive; errors on removed nodes, unknown repositories / profiles of this machine, and a
  Verification without verifier (it plays every verifier of `verificateurs.json`) do not count.
- **Parallel branches and tangled loops** (several arrows from one outcome, two back edges on one node, loops
  that overlap without nesting) are refused: the generated code is sequential.
- **Paths.** `test/chemins.test.js` runs its paths when it is the main module (`node --test`); required by
  `test/couverture.test.js`, it only exports them. The net is static: the expected traces of the paths must cover
  every (node, outcome) — and each path, when it runs, asserts its real trace is the expected one.
  Questions are only proven for a coding node with `questions: true` (the "Ticket → MR" model has none).
- **Resuming a coding step** whose branch already exists on the forge starts from `origin/<branch>` instead of
  the base branch, so a resumed run does not push a diverging history.
- **GitHub comment update** uses `PATCH /repos/:owner/:repo/issues/comments/:id` (the real API), where the spec's
  table was imprecise.
- **Tests command.** `node --test test/` does not take a folder on Node 22: the README says
  `node --test "test/*.test.js"` (Node expands the pattern itself, on Windows too).
- **Webhook.** One message per Notify step, plus one summary at the end of the run.
- **Agent command lines** (§ 5.4.1) were checked against the installed `claude` 2.1.358 (`-p`, `--allowedTools`,
  `--disallowedTools`, `--permission-mode`) and `copilot` 1.0.129 (`-p`, `--allow-tool`, `--deny-tool`,
  `shell(git push*)` patterns): kept as specified. Only fakes prove them here; a real binary is not exercised.

- **Repository layout (beyond the spec, from six security reviews).** The agent never works in a repository: the
  work tree `travail/<dir>` holds files only, and its git metadata is a program-owned repository in
  `etat/depots/<name>-<hash>.git` (cloned with `--separate-git-dir`, the pointer file deleted). Every git command
  runs `--git-dir=<that> --work-tree=<dir>`; a `.git` at the work tree's root is deleted before each command, a
  nested one fails the step (`git.nested`). This closes the whole class the earlier patches chased one by one
  (planted hooks, config, filters, refs, index flags, `info/*`, replace objects, the agent's own commits). What
  stays as defence in depth: hooks/fsmonitor/`ext::`/signing/submodule recursion off, `GIT_NO_REPLACE_OBJECTS=1`,
  a neutral config rewritten on the program repo, whitelisted env (FORGE_TOKEN only for clone/fetch/push, never
  JIRA_TOKEN), an askpass written fresh per network command (exclusive creation, strict prompt parsing, exact
  FORGE_URL host), gitlink (160000) checks on the index and on `start..sha`, push of the exact sha
  (`<sha>:refs/heads/<branch>`), `diff --no-ext-diff --no-textconv --submodule=short`. A failed pass resets the
  work tree to the recorded sha and `clean -ffdx`; a cleanup failure is raised with the error, never swallowed (a
  `suite` codage starts from the last head the run pushed, `run.depots`). The agent's pass settles on its `exit`
  (group SIGKILL, 500 ms grace, pipes destroyed), so a background child holding its output cannot hold it open.
  The program repo refuses a `commondir` (dangling link included) and `objects/info/alternates`, and drops
  `config.worktree` and `info/attributes`; the work tree must be a real directory whose realpath is its expected
  place under `realpath(<program folder>)/travail` (the program folder resolved once at start; a `travail` that
  is a symlink is refused), checked before anything is deleted or run (in `ensureClone` too). The agent
  runs with `GIT_CEILING_DIRECTORIES` = the real parent of its folder: its own git never reaches an enclosing
  repository.
  Claude's file tools are denied `//<root>/.env` and `//<root>/etat/**` (does not bound Bash). Outgoing HTTP bodies
  are masked in `lib/http.js`; agent text is masked before truncation; `GET /api/etat` needs the page token.
- **Lot 2, where § 10 is only a frame** (the closest faithful option each time):
  - *Outcomes the kit emits.* Verification: `vert`, `base_cassee`, `branche_cassee`, `echec` (unreadable file, no
    file, an empty one, a named verifier missing from it, no verifier covering a repository of the run, a work tree
    gone — `verify.none` / `verify.missing` / `verify.nothing-ran`: never a skipped green). Diagnostic: `corrige` or `echec` — the cause it reads
    (`base`, `environnement`, `instable`, `inconnu`, or `branche` without a fix) goes in the reason of `echec`; those
    catalogue outcomes are declared `impossible`. Tests: `ecrits`, `couvert`, `echec` (`rien` folded into `echec`).
    Approval: `continuer` (yes), `refuser` (no). An arrow on an outcome the kit never emits is allowed (dead code).
  - *An outcome without an arrow.* `sansFleche: 'fin'` ones (`vert`, `couvert`, `continuer`, `refuser`…) end the
    run `fini`; the engine's `a_toi` ones (`base_cassee`, `branche_cassee`, `echec`…) stop it in error (exit 1,
    the reason logged) — a resume replays the step either way, so waiting for a human (exit 3) would ask nothing.
  - *`verificateurs.json`.* Shipped whenever the graph has a Verification, with the verifiers the nodes NAME (their
    `verifier_command` in order, `timeout_s` → `delai_s`, `run_base` → `rejouer_sur_base`, the NAMES of `env_keys` →
    `env`, never their values); a node naming none plays them all; none named anywhere → an empty list, and every
    verification fails until it is filled (Mergerie itself refuses a Verification without verifier:
    `pl.err.aucun-verificateur`). `depots` is always `["*"]`: here a verifier runs on the whole perimeter. A
    `global` command becomes an ordinary one (run in each repository). `essais` = the largest `essais` of the
    Verification nodes (2 by default, 1–5). A verifier unknown to this machine, or without command, refuses the
    export. The file is read and validated ONCE in `start` (`pipeline.js` passes `verifiers: true` when the graph
    has a Verification), before any agent runs, and frozen for the run (`ctx.verifiers`); its sha-256 is kept in
    `etat.json` (`verificateurs_sha`) and `--reprendre` refuses a run whose file changed (`verify.changed`). It is
    on claude's deny list with `.env` and `etat/**`.
  - *Verification.* `delai_s` is the budget of one attempt of one side (all its commands, all its repositories); a
    red side is retried up to `essais` times; the first red verifier stops the step unless `tout_derouler`;
    `branche_cassee` wins over `base_cassee`. The base side runs when the node plays both sides AND the verifier has
    `rejouer_sur_base`. The work tree is checked out detached (base: `origin/<base>` after a fetch; branch: the last
    head this run pushed, `run.depots`), reset and `clean -ffdx` after each attempt, then the branch is checked out
    again. `home_jetable` gives the commands an empty HOME per attempt. Outputs: `verdict`, `casses` (always empty:
    the kit does not parse test reports), `extrait_log` (masked tail), `perimetre` (perimeter ∪ `perimetre_tests`).
  - *Diagnostic and tests* reuse the coding pass (`coder.workOnBranches`): same whitelist, same commit/push by the
    program, a failed repository does not stop the others. Their `session` field is ignored (the kit has no
    session: it works on the perimeter's branches); the failure they read is the red verification that leads to them
    (or `params.verification`). `methode: 'skill'` refuses the export. The tests step does not run verifiers itself
    (its `verificateurs` field is ignored): the arrow `ecrits → verification` does. A COUVERT path must be relative,
    without `..` nor `.git`, and exist in the branch's last commit (`git cat-file -e` in the program repository).
  - *Answers carry an id.* Each question set (agent questions, approval, missing fields) draws a random id, kept in
    the run state (`attente_reponses`) and written in `questions.json`; `reponses.json` is
    `{ "id", "reponses": { … } }` and is taken only with that id (the page's POST sends it too, or gets 400). The
    first ask deletes any `reponses.json` lying there; a file with another id is ignored and deleted
    (`ask.wrong-id`). Reason: the agent has Bash and could plant an answer to approve itself.
  - *Approval.* One question `decision` (oui / non), the node's `texte` as the question, `a_relire` as context;
    `yes`/`no`/`o`/`y`/`n` accepted in the file; anything else is asked again (terminal), waited for again (page,
    which answers 400), or stops the run again with exit 3 (file). Output `commentaire`: masked, 2 000 characters.
  - *Simulator.* A node with several handled outcomes is enumerated like a condition (breadth first, bounded); the
    harness answers approvals after each exit 3 (or on the page) and writes a `verificateurs.json` calling the fake
    verifier, which always prints the tokens it sees and writes them in its folder: every path proves the masking of
    saved outputs and the cleanup of `travail/`.
  - *Exit code 2* now says "a loop reached its bound" (review, diagnostic or tests), not only the review threshold.
- **`test/unitaires.test.js` runs in an export**, not in this folder: `lib/textes.json` is generated at export.

## Residual risks (known, not addressed by code)

- **The agent runs as the user.** The file-tool deny rules do not bound Bash in coding; copilot has no per-path
  rule. The `.env`, `etat/`, the user's home and other clones are readable by the agent. Only a separate account or
  an OS sandbox closes this (said in the delivered README).
- **The program repository is reachable by the agent's user.** It is in `etat/depots/`, never pointed at, denied
  to claude's file tools, but a shell running as the same user can write it. Only a separate account closes this.
- **git itself.** A git vulnerability reachable through crafted work-tree content stays a git issue.
- **A process group is not a sandbox.** A child of the agent that calls `setsid` (or double-forks into a new
  session) leaves the group and outlives the pass. Real containment is a separate account or a container.
- **Windows.** The process-group kill, the askpass `.cmd` wrapper and the nested-name variants are proved on
  macOS/Linux only; the Windows paths are written but not exercised by the suite.
- **Verifier commands: a deviation from § 10.** The spec gives them the whole environment. They run code the agent
  wrote (the branch's tests), so that would hand the agent, through a test, the tokens its whitelist denies it.
  `lib/commandes.js` gives them the program's environment MINUS its secrets (`FORGE_TOKEN`, `JIRA_TOKEN`,
  `JIRA_EMAIL`, `NOTIF_WEBHOOK`, `GH_TOKEN`, `GITHUB_TOKEN`, askpass and `KIT_GIT_*`, the agents' prefixes
  `ANTHROPIC_` `OPENAI_` `COPILOT_` `CLAUDE_` `AWS_` `VERTEX_`…, and any name matching TOKEN / SECRET / PASSWORD /
  KEY / WEBHOOK / CREDENTIAL); a verifier gives one back by name (`env`). Said in both READMEs. What remains: a
  variable given back, or a secret not named like one (`DATABASE_URL` with a password inside), is readable by the
  branch's code; a network call from a test is not stopped. Values of variables named like secrets (8 characters
  at least) are masked everywhere, like the two tokens.
- **An answer id is not a secret from the account.** `questions.json` shows the id; only a process alive while a
  question waits can use it — every agent pass is over (its group killed) by then, so only a detached grandchild
  (`setsid`) or another process of the user could answer in its place.
- **Verifier commands write where the account writes.** Their folder is cleaned after each attempt, but a test
  can write anywhere the user can — the program's own `etapes/`, `etat/depots/`, the home folder — and persist
  across runs. Same boundary as the agent: a separate account or a container.
- **Commands are exported verbatim.** A secret written inline in a verifier command of this machine leaves in
  `verificateurs.json`; the modal lists the exported commands before the download, and the intro says they leave
  as they are.
- **A command's detached grandchild** (`setsid`, double fork) outlives the kill of its process group, as for the
  agent.
- **A time-of-check gap** remains between the guard and git's own reads if another process writes the clone
  concurrently; the agent's group is dead by then, so only an outside process could exploit it.

## What the tests do not prove

A real agent binary, a real GitLab / GitHub / Jira; that claude's path rules actually stop a read (only the
command line is checked); a real test suite as a verifier (only the fake verifier command runs); a verifier named
with restricted `depots` (`DEPOT_n`) on several repositories, and the verification of several repositories at once
(the paths use one; the two-repository test stops before any verification); Windows (commands run through
`cmd.exe`, no process group). Try an export on a test repository before the first delivery.
