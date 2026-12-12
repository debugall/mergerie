<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/images/wordmark-dark.svg" />
    <img src="public/images/wordmark.svg" alt="Mergerie" width="320" />
  </picture>
</h1>

[![CI](https://github.com/debugall/mergerie/actions/workflows/ci.yml/badge.svg)](https://github.com/debugall/mergerie/actions/workflows/ci.yml)
[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL--3.0-blue.svg)](./LICENSE)

**A personal AI software factory — from ticket to ready merge request, on your own machine. For GitLab and GitHub.**

*Mergerie* (pronounced *mer-zhuh-REE*) turns the AI agent CLI you already pay for into a software factory
that runs on your workstation: tickets and requests go in, merge requests come out — planned, coded,
reviewed and fixed until they reach your score, verified by your own commands, their tests written —
across all your repositories at once. You supervise the line, you approve the plans, **you merge**.

**Every developer runs their own factory**, and through a git repository the team owns — with no server in
between — **the factories share their methods**: review rules, verifiers, repository groups, team settings,
agents and their map of the code, technical briefs, reviews, sessions and notes. A colleague's session can be
resumed where it stopped.

Everything runs **on your machine** — a Node + SQLite server and a web UI, nothing sent anywhere except the
services **you** configure. It drives your **existing Claude or Copilot subscription** through their own CLI
(`claude` / `copilot`) — Codex CLI and Gemini CLI are wired from their documentation, and any
other CLI runs as is, with the guarantee level said in plain words — so there are no extra API
keys or tokens to buy.

![demo](docs/demo.gif)

## How the factory works

```mermaid
flowchart LR
  T["Jira ticket<br/>or request"] --> P["Plan<br/>you approve it"]
  P --> C["Code<br/>commit · push · MR"]
  C --> R["Review ⇄ fix<br/>until your score"]
  R --> V["Verification<br/>your commands, base vs branch"]
  V --> X["Tests written<br/>replayed green"]
  X --> M["MR ready"]
  M --> Y(("You merge"))
```

Each station is a choice on the session — *Plan first*, *then converge*, a validation chain, the tests to
write — and one session covers **N repositories or local folders**, each in its own pass, told which share is
its own. When the line you need is not that one, **draw it** in **Pipelines**: nodes linked by arrows,
started by hand, on a schedule, on an event or from a ticket, with approvals and bounded loops.
**Supervision** is the control room: what waits for you (a plan, a question, a red verification, an error),
what runs, what finished. **Start my day** opens one session per ticket assigned to you.

```mermaid
flowchart TB
  subgraph M1["Your machine"]
    F1["Factory<br/>your agent · your tokens"]
  end
  subgraph M2["A teammate's machine"]
    F2["Factory<br/>their agent · their tokens"]
  end
  subgraph M3["Another teammate's machine"]
    F3["Factory<br/>their agent · their tokens"]
  end
  G[("Team git repository<br/>rules · verifiers · repository groups<br/>agents' knowledge · sessions · notes")]
  F1 <--> G
  F2 <--> G
  F3 <--> G
```

What stays on each machine: the agent and its subscription, the tokens, the paths, and the decisions —
launching, approving a plan, merging. Code that arrives through the shared repository waits for your approval
before it runs here. There is no central queue dispatching work: it is a **fleet of factories sharing their
methods**, not a server.

> Throughout the docs, **"MR"** means either a GitLab *merge request* or a GitHub *pull request* — the
> screens and actions are identical.

## Quick start

Requires **Node 22.9+** and `git`.

```bash
npx mergerie demo    # see it live in 30 seconds — nothing to clone, no config, no token
npx mergerie         # the real thing: http://localhost:4319, your data in ~/.mergerie/data
```

From a clone, the same two things are `npm install` then `npm run demo` or `npm start`, with the
data next to the code (`data-demo/`, `data/`).

On its **first launch**, `npx mergerie` looks for `claude` then `copilot` on the machine and writes a
short `.env` in `~/.mergerie/` pointing `AGENT_BIN` at the one it finds. **The agent is then set on
screen** — Settings → AI session: a list of **binaries** (binary, arguments, timeout, environment
variables, a *Test* button each), one being the default, as many others as you like (a Claude Code on
a local Ollama next to your Claude Max), and a session picks its own — with no restart. If no agent is found, a banner says so, with the install commands; reports are **simulated**
and say so until it is fixed.

The **Reviews** tab opens on a five-step assistant: the agent, the forge (GitLab **or** GitHub), your
repositories, what your team uses (Jira, Jenkins, Docker, environments — ticked menus unfold, the
others stay folded), and the first fetch of merge requests, which then refreshes every 5 minutes by
default. **[First real review in 5 minutes](./docs/guide.en.md#first-real-review-in-5-minutes)** in
the guide walks through it.

`PORT`, `HOST`, `MERGERIE_DATA_DIR` and the settings of [`.env.example`](./.env.example) are
honoured either way. A `.env` **in the folder the command is run from** overrides `~/.mergerie/.env`,
and what the shell exports wins over both, as everywhere with Node.

**`npm run demo` — see it live in 30 seconds, no config, no tokens.** It seeds a realistic fake database
(reviews, scores, resolution tracking, token cost, AI sessions, and a browsable fictional repository behind
"View diff") into an isolated `data-demo/`, then launches the tool on it in dry-run — no forge connection,
no token required. On the **Agents** side it carries the three shipped agents, two **domain agents** with
their versioned knowledge — one version awaiting validation, one unverified path, one reported gap — and a
run triggered by a **schedule** that rewrote a note page. One coding session carries **three iterations, the
last one with its diff**, and the local repo session likewise, so the per-follow-up diff is
visible on both sides without an agent. A second local repo session shows the optional git flow — its
branch, pushed commit and open merge request on the folder's line.

```bash
npm run demo       # http://localhost:4319
```

## Built for N repositories

What no editor assistant does: **twenty repositories at once**. One Git action on every repository
of a group in one gesture; the logs of ten containers without opening ten terminals; a batch of
merge requests from several micro-services **verified together**, and a coding session that fixes
the three repositories in one go; an agent that **maps a subject** across repositories; **repository
groups** that carry once the rules, verifiers and templates twenty micro-services share. **Most
coding sessions start from a ticket**: the Jira tab lists yours, and “Have the AI code” opens the
session already filled in. And `Ctrl`/`Cmd` + `K` finds **a deployment address in two keystrokes**,
where browser bookmarks make you walk through folders.

## What it does

Nine tabs in a left sidebar, each one line — plus the objective verification, which lives inside Reviews
and Settings, and whatever your installed plugins add (Jenkins, Docker and Links ship as plugins — see
below). **Git starts folded away**, and so does an installed Jenkins, Docker or Links tab, the same way:
they are conveniences, and the bar carries the everyday work first — one tick in Settings → General → Menus
brings any of them back for good, and **so does a contextual door**: “Resolve in Git → Merge” on a
conflicting merge request, “See the logs” from the morning brief, “this repository has a compose file: show
Docker” on a repository's row (once the Docker plugin is installed) — a menu opened that way stays in the bar.

- **Reviews** — AI-scored, versioned reviews of GitLab merge requests **and GitHub pull requests**; incremental re-reviews; an autonomous **convergence loop** (review → fix → re-review until the score threshold) Convergence works on the *review*; the **objective verification** comes after, on the merge request itself — see the guide. A question can be asked **about** a report — why is this finding blocking, does it hold for the other caller — and the answer lands under it without touching the report or its score. Each finding carries its own actions: ask why, have it fixed, or **put it in draft** on its own — an inline remark, not sent, to re-read in the viewer — where `Turn into drafts` posts them all. A report stays with you unless you decide otherwise: one button **publishes it as a comment on the merge request**, and a setting does it automatically at the end of every review — unchecked by default, because writing on other people's work is a decision. When your team shares a data repository, a second button posts the **link** to the report instead of its six hundred lines — one copy, read by everyone in the same place — and that comment can count the pass's findings (`{blockers}`, `{majors}`, `{minors}`). **Post the MR link on PROJ-42** (card ⋯ menu) puts the merge request's link in **one comment per ticket**, rewritten as the ticket's other merge requests are posted or merged — never a status change. And the verdict the forge itself reads: an **Approve** button (GitLab approval, GitHub `APPROVE` review — never a burst of inline comments), **Resolve / Reopen** on any discussion thread, and the **forge CI** (GitLab pipeline with the test coverage it declares, GitHub checks) as a badge on every card, next to the **requested reviewers**, the **assignees** and the **👍** the forge holds. A merge request **in conflict**, or simply **behind its target** (the card says by how many commits), carries `Update with the AI`: a prefilled coding session merges the target into the branch, resolves the conflicts and commits them — added commits, no rewritten history, so no force push — without pushing: you review, then you push. The morning brief counts what is **ready to merge** — score above the threshold, verified green, no ticket in the way. Nothing is merged: the tool says how many are only waiting for a decision. Two open merge requests of the same repository that change the **same files** say so on their cards — `overlaps !214 · 3 files · 2 d`, with the shared paths in a panel — before the forge reports a conflict: a fact computed from the file lists read at discovery, no AI, no verdict; the morning brief lists the pairs. And each card counts the **test files** the merge request changes — `14 files · 0 tests`, emphasised when code changes without a test, by path patterns, no coverage claimed — and the **dependencies** it adds — `+2 dependencies · 1 major`, read from the diff of its manifests (`package.json`, `go.mod`, `pom.xml`…) kept when the files are fetched, no verdict — and, when you turn the **registry check** on (off by default; it is the only call that leaves for somewhere other than your forge and Jira), `· 1 unknown` when the public registry has no such name. A merge request whose branch carries the commits of another open one says `contains !214` — and the other `contained in !219` — with the own diff in a panel: the merge order, read on the card, from git facts alone. And it tells you, a month later, whether a green report held: `touched up by !230 · 3 d · 23 lines` on the card of a merged merge request whose code another one rewrote within the window — `git blame` on the removed lines, a fact, never a verdict —, requalifiable by hand, and in Stats the **Score against follow-up** table, per score band, never per person. A merged merge request also says which release it is in — `in v4.1.0`, the first tag containing it, or `not tagged yet` — read in the clone, on its card and on its Jira ticket.
- **Supervision** (last sub-tab of Dev AI, an orange menu badge counting what waits for you) — the view you leave open in the morning: what waits for you (questions, plans, stopped validation chains with their reason, errors), what is running, what finished, each session drawn as a **pipeline** — a rail with one node per phase: code & push with its merge request, convergence with its latest score and the curve toward the target, a grid of verifiers on base, branch and diagnosis, the coverage test, validated — the active one spinning or breathing with how long it has been running or waiting, each phase expanding into its steps, one whole pipeline per repository (validation included), with **Continue** when it stops on a step (a session already pushed gets its validation chain and expected scenario afterwards, saved alone or started right away); the same strip is on every Coding and Local repo coding card — and **Start my day**, one coding session per Jira ticket ticked, its repositories and request read from the ticket or typed in the window next to the ticket's content and the repositories it names, started or saved one by one, deletable with the ticket's other sessions, its validation chain copied from a model session.
- **AI Dev** — automated coding sessions (the AI codes, commits, pushes, opens the MR, and — at the end of an all-green validation chain — writes the tests you described where they live: in the MR, or in your test repository through a draft merge request, by a fresh pass that runs in your local clone and reads the feature on its branches, in place; then every verifier runs again, one at a time per repository, proves them and makes that merge request ready), local repo coding (with the AI's report back and follow-ups that continue the session, and optionally commit, push, merge request, **convergence** — at creation or later from the card — and a **validation chain** on the pushed branch, run by a validation session on the folder's recognised repository), read-only code exploration, and **free questions** asked with no repository at all (kept, labelled and resumable); a session's repositories are **named in the request** (`&&pricing:feature/x` adds the repository and its branch as you type, `&&pricing:feature/x<develop` creates it from `develop`, `&&*:feature/x` sets the same branch on all of them, the tokens leave before sending — written in a Jira ticket's description or `#tech` comment, they set the repositories of the session opened from it, and its `&&> …` lines write the request; **Add comments** lists the ticket's comments to tick, and the ticked ones join the request) — *from prompt to converged MR* in one click. On a multi-repo session each project runs, and takes a follow-up fix, on its own — and so does each folder of a local repo coding session, which also shows its own whole-session diff. The latest iteration keeps **the diff of what it changed** — local repo coding included, where a tracking repository kept outside your folder stands in for the missing branch — so re-reading your last follow-up no longer means re-reading everything. A follow-up can be **written while a session is still running** and waits on the card until you send it — or goes out by itself at the end of the session if you tick the box. A session — coding, exploration or local repo — can also be **scheduled for a date and time** from the same modal (“Create and schedule”), and so can a waiting follow-up (“Or send it on…”): the card shows the date with a cross to cancel it, launching by hand cancels it too, and the date belongs to *your* workstation — it is the one that launches, and catches up if it was off at that time. A coding or exploration session can also **repeat** (“Repeat”: every day, on chosen weekdays, or monthly, with shortcuts and the next run shown live): it becomes a template in **AI Dev → Recurring**, and each due time creates a fresh session — its own dated branch, its MR, its report — that starts by itself; a due time is skipped while the previous one is still running, and optionally when no commit landed since; the last N sessions are kept, and any session card can be **made recurring** with ↻. **“One agent for every repository”**: a single agent works in all the repositories of a session at once, each in its own subfolder — it can fix an internal library and come back to the project — and each changed repository still gets its own commit, push and MR (an untouched one is marked *unchanged*); also for local folders. Finished sessions can be tidied away without being deleted. **“Plan first”** — on a repository or on local folders, folder by folder — with a **Plan** step on the workflow strip: the first pass reads and returns a plan, you read it, send feedback that regenerates it in the same session (from the card or from the plan view itself), and **“Approve and code”** resumes that session to carry it out. While a session runs, the follow-up field offers **“Stop and resume with this instruction”** — the pass stops, the instruction goes back to the same session. The job journal keeps its short lines, and each truncated agent message or `Edit` carries a **“… see”** that opens the full text or the diff. Jobs that touch different repositories **run in parallel by themselves**, hand-launched ones first. **Read-only linked projects** give a coding session the context of other repositories — the AI reads their API, schema and contracts — without ever being allowed to change them. A colleague's **shared coding session** can be **taken over on this machine**: a fresh session of yours, on the forge head of their branch, whose agent receives the whole history of theirs — never summarised — then your instruction; their session is untouched and both cards show the lineage. When a merged MR needs another pass, **Resume after merge** continues the same agent session on a new working branch created from the branch it was merged into, to push and open a new MR — the merged one stays on the line as *previous MR*. Each project line shows how full its agent session's context is (`context 142k / 200k`, amber past 70 %), read from Claude's stream or Copilot's session log. A session opened from a Jira ticket offers the ticket's comments in its follow-ups too: the ticked one lands in the follow-up as text you can edit, its screenshots attached (no known ticket: type its key once).
- **Pipelines** (a sub-tab of AI Dev, with a menu badge counting what waits for you) — when the sequence you want is not the one a session runs, **draw it**: nodes placed on a canvas and linked by arrows, each node an operation Mergerie already knows — Coding, Review, Convergence, Verification, Diagnosis, Tests, Agent, Git, Merge request, Jira, Output — plus Condition, Approval and For each, behind a trigger (Manual, Schedule, Event, Ticket). An arrow leaves an **outcome** (`done`, `failure`, `green`, `branch broken`…); an arrow that goes back is a **loop**, bounded by a number (`↺ ×3`); a node reads what an upstream node returned through `{{node.output}}`. Every palette item carries a `?` saying what it is for, when not to use it and what it writes elsewhere. **Run…** shows the trigger's form and the canvas, adjustable for that run only; the run is the same drawing, live, each node opening its usual object (the session in AI Dev, the report in Reviews, the verification). It never stops silently: an agent question, a broken base, a merge conflict or an approval puts it on **Your turn**, answered in place — replay a node, skip it, grant a loop one more pass, edit what follows, run again with changes. A pipeline that starts by itself has caps, never fires on its own events, and must have **Writes allowed** ticked before it may comment, merge, tag, move a ticket — or push to a branch at all (Coding, Convergence, Tests, Diagnosis, a git command): under an Event trigger, that branch may be a colleague's. Three templates to duplicate (**Ticket → MR ready**, **New MR → review + verification**, **Nightly release**); JSON export / import to hand one to a colleague. No Coding node is needed to **write the tests of a merge request someone else made**: start from the merge request (or from repositories with a branch each), Verification → Tests, and the pipeline delivers the test merge request without touching the developer's branch. It adds to the session window, Supervision and recurring sessions — it replaces none of them. See the [guide](./docs/guide.en.md#pipelines).
- **Agents** — **session profiles**: a role, a scope, tools, skills, an output, sometimes a schedule. Two shipped examples — the **incident investigator**, which finds which repository and which file holds the code named by a trace, and the **librarian**, which keeps the service map in a note page — with a “who calls whom” diagram and, for each repository, its database schema read from the migrations. And **domain agents**: give a subject, the cartographer writes the map of that subject across the repositories — every path verified one by one, the map's age counted without AI, updates reviewed and validated — and, on request, its **workflows drawn as state diagrams** (trigger, steps, decisions, ends), each step tied to a code line that Mergerie reopens, and exportable as a single HTML page to share. An agent never pushes and never publishes on its own.
- **Objective verification** — a plain list of commands (`npm ci`, `npm test`) gives a merge request a verdict that isn't an opinion: `✓ verified`, `✗ 2 tests broken`, `⚠ base already red`. Broken test names are read straight from TAP or JUnit output when there is any. Merge requests from different repositories that only hold together as a set are **verified together**, and one click opens a fixing session covering all of them. A verifier can also **start by itself on every new merge request** of the repositories it covers, and the verdict then waits on the card: `See the verifiers' results` opens what ran, on which commits, and what the commands returned. The commands run **on the host**: whoever wants a container writes `docker compose run --rm app npm test` in the line itself — and a line marked *once* (`docker compose up -d`) runs a single time, in the repository you pick, instead of in each one —, and the form **suggests exact lines** from what the clone declares — npm, pnpm or yarn scripts, composer, Makefile targets, pytest and tox, `go test ./...`, `cargo test`, Maven, Gradle, `dotnet test` — with their `docker compose run` variant when a compose file is there. A hand-launched run sees your `HOME` **and says so** at the moment you click, with a **throwaway HOME** box remembered per verifier. After a coding session, a **validation chain** runs the verifiers you ticked one after the other, each on the base then on the branch, two attempts per side — a broken base or branch stops that verifier and says *your turn*, **Run again** replays only what is not green, a branch red twice is **diagnosed by the session that wrote it** — the test repository mounted read-only, its diagnosis skill followed if you picked one — which fixes it when the cause is the branch (two rounds at most); once all green, the session either names the existing scenario that covers its code or **writes one**, which Mergerie pushes to the test repository — set once for every verifier in Settings — and runs alone (`MERGERIE_SCENARIO`) — green, the task is **validated**; a pushed fix replays the branches; a verifier that does not cover the session's repositories (the test repository's) finds them on the right ref in your local clone. During a convergence loop the verifier runs after each pass and its verdict shows on the panel — information beside the score, never an exit condition. See the guide.
- **Jenkins** *(a plugin: [jenkins-mergerie](https://gitlab.com/amady/jenkins-mergerie), installed from Settings → Plugins — an existing install finds its URL, its token and its linked jobs again once it is installed)* — see where your CI jobs stand and run them, without leaving the tool: every job your account sees, grouped by folder, with a search (a company installation has hundreds) and a filter for what is not fine. Running always asks first and names the job; a parameterised job opens its page instead, so you see what you are about to send. Nothing is polled — the screen asks when you open the tab.
- **Plugins** — extend Mergerie without touching its core: a plugin is a folder with a manifest and an `activate(ctx)`, where `ctx` is a closed, documented API (settings, secrets, its own tables, routes, tasks, events, a tab, actions on merge requests, a brief section, notifications). *Settings → Plugins* enables or disables them without restarting and installs third-party ones from a folder or a git address, in their own worker. Docker, Jenkins and Links are third-party plugins in their own repositories; `plugins/hello` is the minimal example. Write your own with the SDK: [docs/plugins/en/README.md](docs/plugins/en/README.md).
- **Notes** — the sticky notes of everyday work, kept inside the tool: note pages in Markdown — with **sub-pages**, one level deep, so a general page can carry the detail of each of its points, and **Mermaid diagrams** rendered in place, the library shipped in the repository and loaded only when a page holds one, a **full-screen** view that drops the page list to read one without distraction while Rendered / Two columns / Markdown stay one click away — a prioritised todo list with due dates that double as **desktop reminders**, and a **morning brief** that opens the day — reminders, sessions waiting for an answer, failed verifications, fresh and dormant MRs, all computed locally with **no AI call**. `!214` and `PROJ-720` written in a note become links, and a merge request or a ticket can be added to the todos in one click. A fourth sub-tab, **Period**, rebuilds a window of dates from the forge and the clones — what was merged, what arrived, and above all the commits that entered a branch **without a merge request** — so a return from leave is a list to empty, not a mass to sift; a merged merge request can be reviewed after the fact, by its SHAs. In the footer: the red pipeline of a watched branch, the Jira tickets that moved, what Mergerie did on its own meanwhile, and an optional AI summary (one call).
- **Jira** — your assigned tickets fetched automatically, a quick status filter above the cards (one checkbox per status present, no Jira call), full detail with attachments, linked tickets (grouped by relation, opened without leaving the tab), status changes and comments; **watched tickets** (assigned to you or not) with a desktop notification on every status change, and a menu badge counting your in-progress tickets. **Technical brief**: for a ticket the PO wrote without the where or the how, the AI reads the ticket, its epic, Confluence pages and the code of the repositories you pick (each on the branch you choose), asks you what only you know, and proposes a six-section brief you adjust (follow-up or by hand) and post as a comment — reposting updates the same comment; an epic briefs every ticket you tick, and a validated brief prefills a coding session. The form can be **saved without analysing** (nothing runs) and started later. An **Analysed** tab lists the tickets already briefed, and “My tickets” can be filtered on them. A **Stats** sub-tab counts a set of tickets under the same filters as My tickets (kept apart): bugs, user stories, user stories linked to a bug, and the share of each status — over the whole set (the server pages the search), not the first hundred; what counts as a bug or a user story is a team setting. It also measures the **time between two statuses** you pick — *in progress* to *in production* — from each ticket's history: median, mean, 90th percentile, by project and by type, with the tickets behind them. A **plan** orders a **batch of tickets** (an epic or a list): with Confluence pages, repositories read each on its branch, a complement and attachments, the AI returns the **order of work** (key, summary and status from Jira; a done ticket leaves it, one in progress comes first), a detailed **functional specification** of the batch (journeys, business rules, acceptance criteria, open points), what each ticket is **missing** — publishable as a comment after a preview, publishing again updates the same one — and the **tickets to create**; the **final prompt** is re-read and edited before it goes, the analysis runs in the background with its questions, replays as versions, updates in one click when the tickets or pages move (“Re-read Jira and Confluence”, no AI call when nothing changed), and exports to Markdown, Word or PDF.
- **Git** — multi-repo branch/tag/command operations across both forges, a **branch merge with on-screen conflict resolution** (both versions side by side, each dated to the minute, keep one, keep both, write your own — or **ask the AI** for a proposal on every conflict of every file in one job, with its reason, which you validate one by one; a **full-screen** view puts the versions side by side and jumps from conflict to conflict; then commit and push, each behind its own confirmation), branch explorer with a **timeline** of branches and tags over 1, 3, 6 or 12 months (click a branch to bring `main` into it when there is no conflict, or to delete it), ref finder, **tags by period** (every tag created between two dates across all repositories, copied as a table ready for Teams, or sent as is to a verifier — each repository on its tag —, or turned into a verification preparation), **verification preparations** (repositories on a branch or a tag, verifiers run one after the other in the background, stopping at the first red, each verdict on the card, and “Check out” to put your local clones on those refs) and a **two-repository compare** (no common history required), **restorable** deletions, always with a preview; and a **git client on your local projects** (*Local repository*, several open side by side in tabs, also in a window over any screen — header button or Ctrl+Shift+G): switch branch, files in progress and their diff, discard one or several files, stage, commit, push, stash, a **timeline** of branches and tags (create, delete and push a tag, bring a branch into another, delete a branch), update from origin with prune from the header, **a search in the content of every file** (match case, whole word, regular expression, path filter), history — the branches and tags that contain each commit, check out a commit, branch from it, revert, reset —, a **repository tree** (each file's status, its highlighted content on disk or on another branch, its history), **a file's history** (renames followed, the branches and tags that contain each version, get a version back), **merge a branch** and **resolve conflicts in an IntelliJ-style three-pane tool** (your version, the editable result, theirs; arrows per change, “both”, non-conflicting changes applied up front), then finish or abort the merge, rebase or stash; every action that throws work away being backed up first and restorable.
- **Docker** *(a plugin: [docker-mergerie](https://gitlab.com/amady/docker-mergerie), installed from Settings → Plugins)* — compose project health and `.env` drift, batch actions, live multi-container logs, error badges in the menu.
- **Links** *(a plugin: [link-mergerie](https://gitlab.com/amady/link-mergerie), installed from Settings → Plugins — an existing install finds its grid, its free links and their order again once it is installed)* — the work links your bookmarks cannot structure: a **services × environments grid** (addresses written out — no guessing one from another), where a cell shows its three most opened and opens the rest in a panel anchored on it, so a row's height never depends on its content. You add by **pasting**: one URL per line, and the tool suggests the name, the service and the environment — never silently, and never a "likely" column. Free links are a compact list found by tag, and the **global palette** (`Ctrl`/`Cmd`+`K`, a core feature) searches links, MRs, tickets, notes and todos at once, ranked by frecency. A service linked to a repository puts buttons straight on its merge requests, including **templated** ones (`{env}`, `{branch}`, `{mr_iid}`) resolved on click. Chrome bookmarks import with a preview.
- **Live** — opened from the header button (or `#/live`) over the application: a control-room screen to leave open on a second monitor, switching on its own zone by zone: agents at work with their log and an estimated end — one line per repository for a multi-repository session, with the next ones announced under *Up next* — merge requests on the move with their score curve, verifications with their previous verdicts, and the last ten minutes with a per-minute pulse when something runs, with the queue of merge requests to handle always in view, coloured by age; when nothing does, the replay of the last active day, the repositories as a living aquarium — one swimming fish per repository, its size, swimming, colour, school, bubbles and a circling shark each telling a figure of the week, reacting to the replay (an *i* gives the legend; it stays dimmed behind the agents at work) — moving to the replay's beat with a spotlight going from one to the next, a rotating *Featured* card and the countdowns of what comes next — and, in the right half of the top band, a running quiz about the repositories (the missing step of a workflow, where a piece of code lives, which workflow a rule belongs to, steps to put back in order, the hot file of the month, who calls whom), answered by itself after 15 seconds with the code line or map that proves it. It fits the screen from 1280 × 800 up, without scrolling. No switch, no names, no costs, no call to Jira.
- **Stats** — four sub-tabs, one question each: **Overview** (a strip of six tiles and the repositories' activity), **Flow** (reviews per week, cycle time, the table per project), **Quality** (scores, follow-up fixes, green rate, **the findings that keep coming back** — the same finding raised on three merge requests of one repository — or, in a second card, **across repositories** — turns into a review rule in one click) and **Cost** (tokens, **the five most expensive sessions**, reviews and agents). Every number is a door: it opens Reviews filtered on that repository, at the right stage.
- **Settings** — GitLab / GitHub / Jira connections, repositories (each one can opt out of MR fetching while staying usable for git and coding sessions), review rules, automatic review of merge requests on arrival and automatic re-review when a report goes stale (both capped, both off by default), automatic publishing of review reports on the MR, prompt templates, theme and language, review rules that can be limited to one repository, and the default boxes of a new session. Every field carries a **“team” / “this machine”** badge: prompt templates, thresholds and policies describe the tool, while API tokens, the clone folder and the language belong to your machine alone — and are stored apart. Point it at a git repository and a **team shares the accumulated work** — review rules, verifiers, agents and their map of the code, and the notes pages, sessions and todos you tick — while everyone keeps their own instance, tokens and AI subscription. The screen **follows the team's work** after a sync — a merge request a teammate reviewed changes stage before your eyes — and every shared item says **“shared by Claire”**. What you write without a reader in mind (a session, a question, a draft) stays yours until you say otherwise. **Repository groups**: twenty micro-services that share the same review rules, verifiers, prompt templates and standing instructions carry them once, on a group that travels with the team — and one chip per group fills a session, a Git action or a verifier's coverage with all its members.

Everywhere: `Ctrl`/`Cmd` + `K` opens a command palette (jump to a tab, a merge request, a session by
name — `!217` or `PROJ-1408` typed alone go straight there), `j` / `k` walk the current list,
`v` / `c` / `m` / `x` act on the focused card, `?` lists every shortcut. **What grows without limit is kept in check.** Job journals beyond the retention you set are purged; a merge request merged or closed for longer than a second delay keeps its last report and loses the previous versions, the stored diff and its working folder; clones nobody has fetched for a month get a `git gc`; a clone can be made **without blobs** (`--filter=blob:none`) for the next repositories; and Settings → General shows **what the data weighs, by category**, with a “Clean up now” button.

**Any window you type into
minimises** to the bottom of the menu with a `—`, so you can go and check a branch name or a ticket
without losing what you had written, and come back to it — fields, cursor and tab included. The
tool reopens on the tab and review stage you left, and the report panel opens on what changed since
your last visit.

**The tabs talk to each other.** A todo tied to a merge request ticks itself when that merge request
is merged; the last Jenkins build carrying a branch is written on its merge request card; a ticket
moved to review pushes its merge requests to the top; an exploration turns into a coding session
**in the same agent session**; the branches of merged merge requests gather into one lot; and a
verification that runs in place says the state of the Docker services before it starts (with the Docker plugin).
A review report says **which notes cite it** and **which domain map it touches** — and hands that map
to the AI as review context; a red verdict leaves a todo behind and, if you ask, a comment on the
Jira ticket; a failed Jenkins console and a red verification open the **incident investigator** with
the trace already in the request; and the morning brief picks up **the merge left half-resolved
yesterday**, the Git operations that failed and the containers that went down — the last of these
watched by the server itself, like the end of a Jenkins build you started from here, so it reaches
you with the tab closed.

## Learn more

- 🗺️ **[Roadmap](./ROADMAP.md)** — what's next (Bitbucket support, orchestrated releases, deployment piloting).
- 📖 **[Full guide](./docs/guide.en.md)** — every tab in detail, objective verification, `.env`, enterprise TLS, data & backup, security model. Also in **[🇫🇷 French](./docs/guide.fr.md)**.
- 🧭 **Architecture** — modules, data model, pipelines: **[PLAN.md (🇫🇷 French)](./PLAN.md)**.
- 🇫🇷 **Version française :** **[README.fr.md](./README.fr.md)**.
- 📜 **[Changelog](./CHANGELOG.md)** — what changed, release by release.
- 🔒 **[Security](./SECURITY.md)** — trust model and how to report a vulnerability. In short: localhost by
  default, a token when exposed, and a second local-only token closing the API to any process on the
  machine that isn't your browser; code that arrives through the shared repository waits for your approval
  on this machine; tokens optionally encrypted in a vault by a master password, with two-factor
  authentication (Settings → Security), plugin secrets included, a plugin setting named like a secret but not declared one being flagged; one switch per machine for the agent itself — **secured** (reviews and explorations
  run it read-only, coding runs it under a CLI sandbox verified by a real test call, or a command
  allowlist) or **yolo** (no restriction of the agent, the default) — with, either way, a filtered
  environment, the forge token out of the clone, and every agent output block tied to the nonce of its
  own run.
- 🤝 **[Contributing](./CONTRIBUTING.md)** — how to report a bug or an idea, how to run it in dev, and why
  **pull requests are not accepted**: Mergerie is written by one maintainer, who stays its only rights holder.
- 🦊 **Development happens on [GitLab](https://gitlab.com/amady/mergerie)** — merge requests are opened there
  and **reviewed by Mergerie itself**. This GitHub repository is a synchronized mirror; **issues are welcome
  here**, pull requests are closed automatically.

## License

**GNU AGPL-3.0-only** — see [LICENSE](./LICENSE). You may use, modify and redistribute the code, but any
modified version **made available over a network** (SaaS included) must publish its source under the same
license.
