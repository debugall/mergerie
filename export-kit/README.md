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

- **Hardening beyond the spec** (security review): git runs with `core.hooksPath=<null device>`,
  `core.fsmonitor=false`, `protocol.ext.allow=never`, no signing program, a whitelisted environment; FORGE_TOKEN
  and the askpass reach only clone/fetch/push (with `credential.helper=` reset), JIRA_TOKEN never; before EVERY git command
  in a clone, `guardClone` refuses a `.git` that is not a real directory, a non-regular `.git/config`, a
  `commondir`, removes `config.worktree`, and rewrites `.git/config` to a neutral one (no filter, textconv, diff
  driver, include, insteadOf, worktreeConfig); `git diff` runs `--no-ext-diff --no-textconv`; the askpass prints
  the token only when git's prompt names the FORGE_URL host; push names `refs/heads/<branch>` without `-u`.
  Claude's FILE tools get `Read/Edit/Write(//<root>/.env)` and `(//<root>/etat/**)` denied — this does not bound
  Bash in coding, and copilot has no per-path rule: said plainly in the delivered README (separate account / OS
  sandbox). Agent text is masked before it is truncated.
- **Fail closed** (third review): every git command with a folder is pinned (`--git-dir=<clone>/.git
  --work-tree=<clone>`, `safe.bareRepository=explicit`) and refused when `.git` is missing — git never discovers
  a parent repository. Submodules are never entered (`submodule.recurse=false`, `diff.ignoreSubmodules=all`,
  `fetch/push` recursion off, `--ignore-submodules=all`); a nested `.git` left by an agent pass fails the step,
  named (`git.nested`), and `git clean -ffd` removes it at the next start. The askpass is a Node script
  (`askpass.js`) parsing git's prompt strictly: http(s) only, one `@` at most, host equal to FORGE_URL's. Every outgoing HTTP body is masked in `lib/http.js`, and
  `rapport` / `resume` are masked when produced. `GET /api/etat` needs the page token (constant-time compare).
- **`test/unitaires.test.js` runs in an export**, not in this folder: `lib/textes.json` is generated at export.

- **Fourth review**: the review diff shows gitlinks (`--submodule=short --ignore-submodules=dirty`) and a range
  holding one is refused; `commitAll` refuses any staged mode-160000 entry (naming-independent backstop) and
  discards; `isClean` uses `--ignore-submodules=dirty`; a failed agent pass always discards the clone's changes;
  the nested scan matches `.git` case-insensitively, with trailing dots/spaces, and `GIT~1`; the askpass is written
  fresh (exclusive creation, lstat-checked) in a new temporary folder for each network command and deleted after;
  the agent's process group is signalled when its pass ends.
- **Fifth review**: HEAD is recorded before the agent's passes; `commitAll` folds the agent's own commits back
  (`reset --soft <start>`) so every change goes through the gitlink check, and `push` checks the whole
  `origin/<base>...<branch>` range; a failed pass resets hard to the start then cleans (a `suite` codage first
  resets to the run's known `head_sha`), and a cleanup failure is logged (`code.cleanup-failed`); a review that
  moved HEAD is reset too. The group is killed on the agent's `exit`, so a background child holding its output
  no longer holds the pass open past the time limit.

## Residual risks (known, not addressed by code)

- **The agent runs as the user.** The file-tool deny rules do not bound Bash in coding; copilot has no per-path
  rule. The `.env`, `etat/`, the user's home and other clones are readable by the agent. Only a separate account or
  an OS sandbox closes this (said in the delivered README).
- **git's own parsing of the clone.** The guard rewrites `.git/config` and refuses `commondir`, a non-directory
  `.git`, a symlinked config; it does not audit every file under `.git/` (packed refs, `info/`, object files):
  a git vulnerability reachable through crafted repository content stays a git issue.
- **A process group is not a sandbox.** A child of the agent that calls `setsid` (or double-forks into a new
  session) leaves the group and outlives the pass. Real containment is a separate account or a container.
- **Windows.** The process-group kill, the askpass `.cmd` wrapper and the nested-name variants are proved on
  macOS/Linux only; the Windows paths are written but not exercised by the suite.
- **A time-of-check gap** remains between the guard and git's own reads if another process writes the clone
  concurrently; the agent's group is dead by then, so only an outside process could exploit it.

## What the tests do not prove

A real agent binary, a real GitLab / GitHub / Jira; that claude's path rules actually stop a read (only the
command line is checked). Try an export on a test repository before the first delivery.
