# export-kit — notes for the maintainer (never copied into an export)

This folder is the fixed half of "Export as standalone code" (`export-pipeline.md`, lot 1): everything here is
copied as is into the archive by `src/jobs/pipeline/export-code.js`, except this file. The generated half —
`pipeline.js`, `pipeline.json`, `README.md`, `.env.example`, `ui/graphe.svg`, `lib/textes.json`,
`test/chemins.test.js`, `test/non-prouve.json` — is written at export.

Rules, checked by `scripts/check-export-kit.js` (part of `npm run check`): `'use strict';` first; `require` only
`node:*` and files of the kit; same keys in `textes/fr.json` and `textes/en.json`, every literal `t('key')`
among them; `regles/`, `gabarits/env.*.txt` blocks and `gabarits/README.*.md` placeholders paired fr/en; no word
naming the tool nor a licence in any file but this one; one `etapes/<step>.js` and one `test/scenarios/<type>.js`
per exported node type, the scenario declaring both outcomes (`fait`, `echec`).

## Adding a way for a step to fail

Add a `cas` to `test/scenarios/<type>.js`: `agent` (a mode of `test/faux-agent.js`), or `forge` / `jira` (a
failure of the fakes, aimed at the n-th operation of kind `op`), `si` / `variantes` to restrict it. The generator
makes one test per `cas` on the shortest path to each node of that type. An outcome no fake can provoke gets a
`cas` with `impossible: '<reason>'`.

## Where this differs from the spec, and why

- **Drafts.** A duplicated "Ticket → MR" model is a draft (its Verification nodes have no verifier). The export
  refuses a draft only for validation errors on nodes that survive the reduction of § 3.2; errors on removed nodes,
  and unknown repositories / profiles of this machine, do not count.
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
- **A time-of-check gap** remains between the guard and git's own reads if another process writes the clone
  concurrently; the agent's group is dead by then, so only an outside process could exploit it.

## What the tests do not prove

A real agent binary, a real GitLab / GitHub / Jira; that claude's path rules actually stop a read (only the
command line is checked). Try an export on a test repository before the first delivery.
