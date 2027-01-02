# {{NOM}}

This folder is a standalone program: for a ticket, it chains the coding by an agent, the review, the feedback,
the merge request and the Jira ticket, on **{{FORGE}}**. It is yours: read it, change it.

## How it works

A run plays the steps of the exported graph, one by one:

- **`pipeline.js` chains, the steps do.** Each step (`etapes/`) returns an **outcome** (`fait`, `echec`, `vert`,
  `couvert`…) and outputs the next ones read; the arrow of that outcome names the next step. An outcome with no
  arrow ends the run, or stops it in error when it is a failure.
- **Two separate roles.** The agent (`claude` or `copilot`) reads and changes files in `travail/<repository>/`,
  nothing more. The program does everything else: clone, create the branch, commit, push, open the merge request
  and mark it ready, talk to Jira, run the verifications. The tokens never leave the program.
- **One coding pass**: the program updates its repository (`etat/depots/`), checks the branch out into
  `travail/<repository>/`, runs the agent with the rules of `regles/` and the step's prompt, then commits what the
  agent changed and pushes it. The review, the verification and the tests then work on those same branches.
- **Several repositories** (`DEPOT_1_URL`, `DEPOT_2_URL`…): each step handles them all; a failing repository does
  not stop the others, the step then fails with those that made it.
- **Everything is recorded** in `etat/<id>/` after each step: an interrupted run (Ctrl-C, machine off, question
  waiting) goes on with `--reprendre` without redoing what is done.
- **Questions and approvals** are answered in the terminal, on the `--ui` page (local, protected by the token in
  its address), or by file (exit code `3`, see "Resuming").

## Requirements

- **Node 22.9 or later** and **git**, nothing else: no library, no `npm install`.
- An **agent** installed and signed in on this machine: Claude Code (`claude`) or GitHub Copilot CLI (`copilot`).
- A forge token{{JIRA_PREREQUIS}}.

## Getting started

```sh
cp .env.example .env        # then fill in .env
./lancer.sh --verifier      # says exactly what is missing
./lancer.sh PROJ-123        # runs on a ticket
./lancer.sh --ui            # or: the local page (graph, progress, questions)
```

On Windows: `lancer.cmd` instead of `./lancer.sh`.

Other forms: `--entree field=value` (a field of the form, one option per field), `--reprendre <id or ticket>`,
`--aide`. A required field that is not given is asked in the terminal (or in the page).

## The variables

All are described in `.env.example`, with where to find each value and the rights each token needs. Secrets
live only in `.env`, nowhere else in this folder; the program masks their values (`***`) in everything it writes.

## What each step does

In the order of the graph (`pipeline.json`, drawn in `ui/graphe.svg`):

{{ETAPES}}

## Exit codes

| Code | Meaning |
|---|---|
| `0` | finished |
| `2` | a loop reached its bound without converging (a review threshold not reached, a branch still red): the merge requests stay as they are (a draft stays a draft) |
| `3` | answers expected: the agent asked questions, or an approval waits for a yes or a no |
| `1` | error (the message says which) |

## Resuming

Each run lives in `etat/<id>/`: `etat.json` (the state), `journal.log`, the review reports (`rapports/`) and the
raw output of each agent pass (`agent/`). `./lancer.sh --reprendre <id or ticket>` resumes where the run
stopped: finished steps are not played again, the current step starts over. A ticket designates its most
recent unfinished run. One run at a time in this folder (`etat/verrou`). The agent's work folders are in `travail/`; their git
repositories, apart, in `etat/depots/`.

When the agent asks questions: in a terminal, they are asked one by one; with `--ui`, the page shows them; with
neither, the program writes `etat/<id>/questions.json` and exits with code `3` — put your answers in
`etat/<id>/reponses.json`, with the `id` that `questions.json` carries —
`{ "id": "<id of questions.json>", "reponses": { "q1": "…" } }` — and run again with `--reprendre <id>`. An approval
works the same way, with `"reponses": { "decision": "oui" }` or `{ "decision": "non" }` (`yes` / `no` too); any
other answer is asked again. A `reponses.json` without the right `id` (left before the question, by the agent for
instance) is ignored and deleted.

## Verification

{{VERIFICATEURS}}

`verificateurs.json` holds the verifiers the verification steps run, with the commands of the machine the pipeline
was exported from: `nom`, `depots` (`["*"]`: every repository of the run, or `["DEPOT_1", …]`), `commandes` (run
in order through the shell, the first that fails makes the verifier red), `delai_s` (time budget of one attempt),
`rejouer_sur_base` (play the base branch first: a base already red says the branch is not the cause), `env`
(names of variables given back to its commands, below), and `essais` (attempts of a red side before it is believed). A step that names no verifier plays them all. Without the
file, with an empty list, or without a verifier a step names, the verification **fails** ("nothing to verify" is
never green): fill it. The file is read **once, at start**, before the agent works: changing it during a run
changes nothing, and `--reprendre` refuses a run whose file changed since it started.

The commands run in the repository's folder `travail/<folder>`, checked out at the commit under test, with
`VERIF_COTE=base` or `VERIF_COTE=branche`, and **with the program's environment minus the program's secrets**: no
`FORGE_TOKEN`, `JIRA_TOKEN`, `JIRA_EMAIL`, `NOTIF_WEBHOOK`, no agent keys (`ANTHROPIC_*`, `OPENAI_*`, `COPILOT_*`,
`GH_TOKEN`, `GITHUB_TOKEN`…), and no variable named like a secret (`TOKEN`, `SECRET`, `PASSWORD`, `KEY`,
`WEBHOOK`…). They run the code the agent wrote (its tests, its build scripts): a test must not read the tokens the
agent is denied. A command that needs a variable gets it by name: `"env": ["NPM_TOKEN"]` in its verifier (the
value in `.env` or the terminal) — the branch's code can then read it, choose accordingly. What stays closed: the
folder has no git repository (the program's is in `etat/depots/`), the folder is reset and cleaned after each
attempt, the process group of a command is killed when it ends or times out, and its output is masked before it is
cut, saved (`etat/<id>/verifications/`) or given to an agent.

## What the agent may do

By default the agent is limited to the repository's clone, and it receives **neither** `FORGE_TOKEN` **nor**
`JIRA_TOKEN`: its environment is a white list (`PATH`, `HOME`, the language, the terminal, and the agent's own
variables: `ANTHROPIC_*`, `CLAUDE_*`, `AWS_*`, `VERTEX_*` for Claude, `COPILOT_*`, `GH_*`, `GITHUB_*` for Copilot).
The program, never the agent, commits, pushes and opens the merge request.

| | `claude` | `copilot` |
|---|---|---|
| review (read) | `--permission-mode default --allowedTools Read,Glob,Grep --disallowedTools Bash,Edit,Write,MultiEdit,WebFetch,WebSearch` | `--deny-tool write --deny-tool shell(*)` |
| coding (write) | `--permission-mode acceptEdits --allowedTools Read,Edit,Write,MultiEdit,Glob,Grep,Bash --disallowedTools WebFetch,WebSearch,Bash(git push:*),Bash(git remote:*),Bash(git config:*),Bash(curl:*),Bash(wget:*)` | `--allow-tool write --allow-tool shell(*) --deny-tool shell(git push*) --deny-tool shell(git remote*) --deny-tool shell(git config*) --deny-tool shell(curl*) --deny-tool shell(wget*)` |

**`AGENT_ARGS`** is appended at the end of that command line: that is where you widen (one more tool, one more
folder, an MCP server). What you put there applies to every pass, read and write alike; a refusal of the table
stays a refusal unless `AGENT_ARGS` gives a mode that lifts them all.

With `claude`, the line also denies this folder's `.env` and `etat/` to the file tools
(`Read(//<folder>/.env)`, `Read(//<folder>/etat/**)`, `Read(//<folder>/verificateurs.json)`, and likewise
`Edit`, which covers every file-editing tool). **These rules do not bound
the shell**: in coding, `Bash` is allowed, and a `cat .env` goes through. `copilot` has no per-path rule at all.
In other words, **the agent can read what the account running it can read**; what really protects the `.env` and
`etat/` is running the agent under another account or in an OS sandbox (container, VM), not the command line.
**The agent never sees a repository**: its folder `travail/<folder>` holds files only; the git repository the
program uses is in `etat/depots/`, and every git command names it explicitly. A `.git` the agent would create in
its folder (hooks, config, branches, its own commits) is ignored then deleted; a nested repository further down
fails the step, named. The program commits and pushes the exact commit it just made. When a pass ends,
the program kills the agent's process group; that is not
a sandbox: a process that leaves the group (`setsid`) outlives it. Real containment is a separate account or a
container.

A review that writes in the clone it should only read: its changes are thrown away, never committed. Text coming
from Jira or the forge (ticket, diff, report) enters the prompt **framed as data**, never as an instruction; that
lowers the risk of a ticket dictating the agent's behaviour without removing it — what bounds the damage is the
rights above.

## Removed at export

{{RETIRES}}

## Paths not proved by the tests

{{NON_PROUVES}}

## The tests

```sh
node --test "test/*.test.js"
```

They play the program end to end against a fake forge, a fake Jira and a fake agent (`test/`), with no network
and no real agent: every outcome of every step of the graph is taken by at least one test (`test/chemins.test.js`,
generated from the graph), and `test/couverture.test.js` fails when one is not. They do not prove the behaviour
with a real agent binary nor with your real forge: try it on a test repository before the first use.

## Where to change what

- `pipeline.js`: the chaining of the steps (generated once, yours afterwards), and the constants at its top.
- `regles/`: the instructions given to the agent (`codage.md`, `review.md`, `retours.md`, `diagnostic.md`, `tests.md`).
- `verificateurs.json`: the verification commands, their time limit, the attempts.
- `etapes/`: the behaviour of each step; `lib/`: the forge, Jira, git, the agent, the state.
- `lib/textes.json`: everything the program says.
