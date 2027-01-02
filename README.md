<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/images/wordmark-dark.svg" />
    <img src="public/images/wordmark.svg" alt="Mergerie" width="320" />
  </picture>
</h1>

[![CI](https://github.com/debugall/mergerie/actions/workflows/ci.yml/badge.svg)](https://github.com/debugall/mergerie/actions/workflows/ci.yml)
[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL--3.0-blue.svg)](./LICENSE)

**A personal AI software factory — from ticket to ready merge request, on your own machine. For GitLab and GitHub.**

*Mergerie* turns the AI agent CLI you already pay for into a software factory
that runs on your workstation: tickets and requests go in, merge requests come out — planned, coded,
reviewed and fixed until they reach your score, verified by your own commands, their tests written —
across all your repositories at once. You supervise the line, you approve the plans, **you merge**.

**Every developer runs their own factory**, and through a git repository the team owns — with no server in
between — **the factories share their methods**: review rules, verifiers, repository groups, team settings,
agents and their map of the code, technical briefs, reviews, sessions and notes. A colleague's session can be
resumed where it stopped.

Everything runs **on your machine** — a Node + SQLite server and a web UI, nothing sent anywhere except the
services **you** configure. It drives your **existing Claude or Copilot subscription** through their own CLI
(`claude` / `copilot`) — Codex CLI too, Gemini CLI is wired from its documentation, and any
other CLI runs as is, with the guarantee level said in plain words — so there are no extra API
keys or tokens to buy.

<p align="center"><img src="docs/team-flow.svg" alt="Three developers' machines, each with its own factory, share their methods through a team git repository: a recurring finding becomes a rule for everyone, a session is discussed before it starts, a session paused on one machine is resumed on another" width="100%" /></p>

<p align="center"><em>Claude Code, Copilot, Codex, Gemini or a local model: everyone keeps their own.</em></p>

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

Each station is a choice on the session — *Criteria first* (acceptance criteria you validate before the code, then a
verdict per criterion from an agent that did not code — also from any merge request), *Plan first*, *then converge*, a validation chain, the tests to
write — and one session covers **N repositories or local folders**, each in its own pass, told which share is
its own. When the line you need is not that one, **draw it** in **Pipelines**: nodes linked by arrows,
started by hand, on a schedule, on an event or from a ticket, with approvals and bounded loops — and export one
as a standalone Node.js program, with its tests and its verifications, that runs without Mergerie.
**Supervision** is the control room: what waits for you (a plan, a question, a red verification, an error),
what runs, what finished. **Start my day** opens one session per ticket assigned to you.

![demo](docs/demo.gif)

What stays on each machine: the agent and its subscription, the tokens, the paths, and the decisions —
launching, approving a plan, merging. Code that arrives through the shared repository waits for your approval
before it runs here. There is no central queue dispatching work: it is a **fleet of factories sharing their
methods**, not a server.

> Throughout the docs, **"MR"** means either a GitLab *merge request* or a GitHub *pull request* — the
> screens and actions are identical.

## Quick start

Requires **Node 22.9+** and `git`.

```bash
npx mergerie demo --lang en   # see it live in 30 seconds — nothing to clone, no config, no token
npx mergerie         # the real thing: http://localhost:4319, your data in ~/.mergerie/data
```

From a clone, the same two things are `npm install` then `npm run demo` or `npm start`, with the
data next to the code (`data-demo/`, `data/`).

The demo data set is written in French unless asked otherwise: `--lang en` (or `MERGERIE_DEMO_LANG=en`
before `npm run demo`) seeds it in English.

On its **first launch**, `npx mergerie` looks for `claude` then `copilot` on the machine and writes a
short `.env` in `~/.mergerie/` pointing `AGENT_BIN` at the one it finds. **The agent is then set on
screen** — Settings → AI session: a list of **binaries** (binary, arguments, timeout, environment
variables, a *Test* button each), one being the default, as many others as you like (a Claude Code on
a local Ollama next to your Claude Max), and a session picks its own — with no restart. If no agent is found, a banner says so, with the install commands; reports are **simulated**
and say so until it is fixed.

The **Reviews** tab opens on **one field**: paste the address of a **merge request**, a **ticket** or a
**repository**. Mergerie recognises it, asks only for what is missing (a token, checked before it is saved, with the
link to create it) and starts a first result on your code — a **review**, a session that returns its **plan** first,
or an **exploration** on your question.

Below it, to set everything up at your own pace, a five-step assistant: the agent, the forge (GitLab **or** GitHub — once it is connected, the assistant offers to encrypt your tokens with a master password), your
repositories, what your team uses (Jira, and the plugins you install — ticked menus unfold, the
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
their editable subject and versioned knowledge (mapped at creation or later, with the repositories kept and left out, one branch set on all of them at once, and an export as a skill for developers without Mergerie) — one version awaiting validation, one unverified path, one reported gap — and a
run triggered by a **schedule** that rewrote a note page. One coding session carries **three iterations, the
last one with its diff**, and the local repo session likewise, so the per-follow-up diff is
visible on both sides without an agent. A second local repo session shows the optional git flow — its
branch, pushed commit and open merge request on the folder's line.

```bash
MERGERIE_DEMO_LANG=en npm run demo       # http://localhost:4319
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

An agent makes one developer faster. A team without a shared frame loses that time again: everyone
re-explains their rules to the agent, reviewing gets heavier, and nobody knows what the generated reviews
and code are really worth. Mergerie is the frame.

**From ticket to verified merge request**

- **Ticket to code** — your Jira tickets and epics, a technical brief written by the AI, and a coding
  session opened from the ticket: a plan you approve, code, commit, push, merge request — on one
  repository or several at once.
- **Reviews you can trust** — every GitLab merge request and GitHub pull request reviewed and scored, each
  finding **checked in the code by a second agent before the score**, earlier findings it no longer reports re-read too; an optional security pass; fix and
  re-review until the score you set — and a fix that rewrites a comment or a test instead of the code is noticed
  and sent back to the review.
- **Objective verification** — your own commands (tests, build) run before and after the change: a
  verdict, not an opinion. Several repositories verified together. **Probe the verifier** breaks a few changed
  lines on purpose and tells you which ones no named test notices — information, never a verdict.
- **A decision, with its proof** — each merge request opens on whether it can be merged (ready, blocked, to
  decide, unknown), what blocks it and where the proof is; the score stays what it is, a rating of the code.
- **Supervising the agents** — what is running, what waits for a human decision, what is done; custom
  pipelines with approvals and guardrails when the standard sequence is not yours.
- **From one person to a team** — invite a teammate with one line to paste, send a review to its author as a
  ready-made message, and read the team’s week by repository, never by person.
- **Slow spots, measured** — the ten longest waits of the week and the gestures you repeat most, recorded on your
  machine only (Settings → General), to fix what actually gets in the way.
- **A brief that opens the day** — what happened to your merge requests since you last looked (comments,
  approvals, a failing CI, a merge by a teammate), who is waiting for your review, what needs a gesture, and the
  defects found by the review and resolved before this week's merges.
- **Knowing the code** — an agent maps a subject across repositories, draws how it works, and finds where
  an incident comes from.
- **Git across repositories** — branches, tags, versions and merges on twenty repositories in one
  gesture, with on-screen conflict resolution.

**What the team gains**

- **One way of working.** Review rules, verification commands, prompt templates and instructions are
  written once and applied by everyone, on every repository — by repository group for micro-services.
- **What one workstation learns, the whole team has.** A finding that keeps coming back becomes a rule in
  one click; the map of the code an agent drew is paid for once and reused by all.
- **Work is shared and picked up.** Sessions, review reports, notes and decisions travel between
  colleagues; a session one person started continues at another's desk.
- **Nobody works twice on the same thing.** Before a session starts, Mergerie says that a teammate already has
  one on that ticket; a session is **discussed with the team** before it starts — a thread on its card, “Fine by me” from each — and
  an opinion can be **asked to someone by name**, landing in their “To do”, or **to the AI**, whose answer joins the thread.
- **A common goal stays readable.** A *workspace* links the tickets, merge requests, sessions and
  decisions of one subject, and says what is blocking. Its ticket plan gives the order as a graph — what can
  run in parallel — and is validated point by point: a validated point no longer moves. It holds its files (mock-up, PDF — shared one by
  one) and names its local repositories.
- **Everyone keeps the wheel.** Each developer launches, approves and merges themselves, with their own
  agent and their own subscription.

**What you can measure**

- **Quality** — average score per project, share of review findings refuted by the code, merge requests
  touched up after merge, green verification rate, recurring findings — including those worded differently each time, grouped by the AI
  on request and turned into a suggested rule —, refuted findings by pattern.
- **Flow** — reviews per week, cycle time, time spent between two Jira statuses.
- **Cost** — tokens per session, per review and per agent.
- **Agents compared** — the same check applied to Claude and to Copilot, on your own code.

**In control**

- **Nothing is centralised.** The tool runs on each developer's machine; the team shares only a git
  repository. No server to host, no new data processor.
- **Humans decide.** An agent never merges; plans, publications and sensitive writes go through an
  approval.
- **An organisation frame.** A signed policy can restrict what the tool and the agents may do; an audit
  trail records the actions.
- **Open and extensible.** Open source, GitLab and GitHub (self-hosted included), extended by plugins
  (CI, messaging, monitoring).

Neither a code editor nor one more agent: Mergerie builds on the agents your team already uses and adds
what they lack — the shared frame, the verification and the measure. Every tab in detail is in the
**[full guide](./docs/guide.en.md)**.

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
  allowlist; the default) or **yolo** (no restriction of the agent) — with, either way, a filtered
  environment, the forge token out of the clone, and every agent output block tied to the nonce of its
  own run. Organizations can enforce settings with a signed security policy
  ([managed mode](./docs/admin/POLITIQUE.md)), and ship a tamper-evident audit trail to their SIEM
  ([audit](./docs/admin/AUDIT.md)); each policy key is mapped to the code that applies it and the test that
  proves it ([compliance matrix](./docs/admin/CONFORMITE.md)), and each release ships with its SBOM and archive
  checksum ([supply chain](./docs/admin/CHAINE-APPROVISIONNEMENT.md)); the security review is answered point by point,
  with the tests that prove each answer ([homologation](./docs/admin/HOMOLOGATION.md)). A lost workstation is handled in one gesture — *Forget this workstation*
  erases its tokens and lists those to revoke ([compromise guide](./docs/admin/COMPROMISSION.md)).
- 🤝 **[Contributing](./CONTRIBUTING.md)** — how to report a bug or an idea, how to run it in dev, and why
  **pull requests are not accepted**: Mergerie is written by one maintainer, who stays its only rights holder.
- 🦊 **Development happens on [GitLab](https://gitlab.com/amady/mergerie)** — merge requests are opened there
  and **reviewed by Mergerie itself**. This GitHub repository is a synchronized mirror; **issues are welcome
  here**, pull requests are closed automatically.

## License

**GNU AGPL-3.0-only** — see [LICENSE](./LICENSE). You may use, modify and redistribute the code, but any
modified version **made available over a network** (SaaS included) must publish its source under the same
license.
