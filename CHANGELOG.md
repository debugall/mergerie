# Changelog

All notable changes to Mergerie are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Entries are written **for the people who use the tool**, not copied from commit messages: what changed for
them, and why it matters. Changes land under **Unreleased** as they are merged into `develop`; when
`develop` is merged into `main` and tagged, that section becomes the released version.

## [Unreleased]

### Added
- **Sessions: the Jira ticket on the card.** A coding session whose ticket is known — from its creation, its spec, its branch or its merge request — shows its key as a link that opens the ticket in Jira (when a Jira URL is configured).
- **Git → Local repository → History: squash several commits.** Tick commits in the history, then *Squash…*: the panel lists them and suggests their messages one after the other, to edit, and combines them into one that keeps the author and date of the oldest. Commits that are not adjacent are combined in place of the oldest, the ones between them replayed after. Already pushed commits can be squashed too: the panel warns that shared history is rewritten and offers to force push afterwards (`--force-with-lease`, refused if someone pushed in the meantime; never on the remote's default branch). Replayed aside, so a conflict changes nothing; your uncommitted work stays; the toast restores the local branch. On a diverged branch, *Push* now offers the same guarded force push.
- **Git → Local repository: compare with a branch or a tag.** A new *Compare* tab puts your version against another branch, local or remote, or a tag — like IntelliJ's *Compare with Branch…*. The files that differ show as a tree (collapsible folders, a letter per file, a filter); a click opens the file side by side, your version on the left and theirs on the right, lines aligned, with previous / next difference and *Swap*. *Working copy* (the default) includes uncommitted changes and new files, *HEAD* compares the last commit only. Read-only: nothing changes in the repository.
- **Reviews: act on the forge CI from the merge request.** The CI panel now retries the failed jobs, cancels what is running (after confirmation), retries, cancels or runs a single job (manual jobs included), and starts a new pipeline on the merge request's branch — with variables on GitLab, or a workflow and its inputs on GitHub (`workflow_dispatch`). A token without the right says which scope it lacks.
- **Reviews: the forge CI badge opens on the jobs and their logs.** A click on a card's *CI* badge shows the pipeline's jobs stage by stage (GitLab) or the head's checks (GitHub), picks the failed one and shows the end of its log — cleaned of colours and section markers, tokens masked. On a red job, *Investigate* hands that log to the incident investigator. Read on click only, never while the list refreshes.
- **Git → Local repository → Changes: *Whole file*.** From a file's diff, one click opens it in the *Files* tab — selected, its folders opened — with its whole content as it is on disk; *See the change* there brings you back to the diff.
- **Git → Local repository: an AI assistant tab.** Type a prompt and the agent works directly in that folder: it edits files, never commits or pushes. Its output scrolls while it works, its answer joins the thread, and its changes show up in *Changes* to review, commit or discard. Following prompts continue the same conversation; *New conversation* starts over, *Stop* interrupts it. Each conversation is also an out-of-repository session: Sessions hides them by default (and leaves them out of its counts), a *Show assistant conversations* box brings them back.
- **Verifiers: the command output scrolls live in the job log.** `npm test`, `node --test` and any command writing on standard output now show up line by line while they run (before, only error output did); TAP results are coloured (`ok` green, `not ok` red) and the job's message keeps a live count — *Tests (TAP): 41 ok, 2 failed, 1 skipped*. A very chatty command is capped at 2,000 lines in the log, failures always shown.
- **Git → Local repository → History: delete a commit that is not pushed yet.** *Delete* removes it from the branch with its changes and replays the commits after it without it; your work in progress stays. Refused without touching anything when the commit is pushed, is or is followed by a merge, or when the replay would conflict. *Undo* in the toast, or the backups, brings it back.
- **Reviews: an optional security pass.** *Settings → Merge Request → Security pass after the review* (off by default) adds one read-only call that looks only for exploitable vulnerabilities the merge request introduces. With Claude Code or GitHub Copilot CLI it runs their `/security-review` command, on the merge request's own base rather than the default branch; other CLIs get Mergerie's instructions. Its findings join the review's, prefixed *Security:*, and its report is added as a section; if it fails, the review is saved anyway.
- **Git → Local repository: submodules.** A **Submodules** tab, shown when the repository has some, says what each one points to — the recorded commit and its tag, the branch it tracks and how many commits behind it is, the latest tag — and updates it to the latest commit of its branch, the latest tag, or any tag or branch picked from a searchable list. Nothing is committed: the new pointer shows in Changes with its commit message filled in, ready to review, commit or discard. **Fetch** and **Initialize** are there too; going back to an older commit asks first, and a submodule with work in progress is left alone.
- **Git → Local repository: pull a branch that has diverged.** Instead of git's “can't be fast-forwarded”, **Pull…** says how many commits are on each side and offers **Rebase my commits onto upstream** (recommended) or **Merge**. Conflicts stop in the resolution tool, and the starting point is kept in the backups to undo it.
- **Git → Local repository: open it on the forge.** Next to the folder's path, a link opens the tracked branch on GitLab or GitHub (or the repository's page), read from the `origin` remote, SSH or HTTPS, never with its credentials.
- **Sessions: attach a domain agent's knowledge.** The session window has a **Domain knowledge to attach** field, empty by default, for coding, exploration and local sessions. The session stays an ordinary one — auto-push, verifier and *Plan first* unchanged — and receives the agent's map as a file plus its index in the prompt, so it knows where to look; follow-ups get it too.
- **Workspaces: a domain agent.** *Edit* now offers a domain agent; its name on the page opens its knowledge, and the session window opened with the workspace suggests attaching that knowledge in one click — nothing is attached by default.
- **Workspaces: when the merges happened.** Each merged MR shows the branch it went into and the day; the list title gives the first and last merge and the days between them.
- **Git → Local repository: changes grouped by folder.** A **By folder** button lays the changed files out as a folder tree; ticking a folder ticks every file in it, subfolders included, and its box shows when only part of it is ticked.
- **Managed mode: tokens under the organization's control.**
  - `secrets.coffre_obligatoire: true` now holds back every integration (forges, Jira, Confluence, registries, plugins) until the vault is enabled, and says so once in the banner instead of an error on every screen. **If your policy already sets it, a workstation without a vault sees its integrations suspended with this version.**
  - Under any policy, backups no longer contain plain-text secrets — tokens, and environment variables of agents and verifiers: they are removed from the copy, never from your workstation. The archive's README and the screen say so; re-enter them after restoring.
  - Under any policy, a token refused by the forge (401) is paused instead of being retried in a loop, and the banner says it may be revoked. Saving a new token resumes at once.
  - Under any policy, Mergerie reads the scopes and expiry of GitLab and GitHub tokens (when saved, then once a day) and reports scopes beyond what it needs and tokens expiring within 14 days. Nothing is cut off.
  - `secrets.expiration_obligatoire: true` refuses a **new** forge token without an expiry date. Tokens already in place are reported, never cut off.
- **Forget this workstation.** *Settings → Security* (or `mergerie secrets purge`) erases tokens, agent and verifier environment variables, the vault and its 2FA, and the agents' secret, keeps your work, and lists what to revoke: tokens with links to each forge, variables by name. Guides: `docs/admin/JETONS.md`, `docs/admin/COMPROMISSION.md`.
- **Managed mode: the local server and its API under the organization's control.** Each check applies only when its key is set.
  - `reseau.exposition: false` now stops a workstation from starting when it listens beyond localhost, and says where `HOST` came from (tcsh sets it on its own). A policy that arrives while the workstation is exposed closes Mergerie until it restarts.
  - `reseau.port` sets the port of the real instance; the demo keeps its own.
  - `reseau.rotation_jeton_minutes` renews the local session token while running; open tabs keep working without reloading.
  - `reseau.debit` limits changes and runs per minute, and open streams — reading is never limited.
  - `forges.hotes_autorises` now also covers outgoing connections (forges, Jira, Confluence, registries, git, shared repository). Hosts outside the list are first reported in the compliance state, then refused before any connection once the policy says `"connexions": "refuser"`.
  - **If your policy already sets `reseau.exposition: false`, an exposed workstation no longer starts.**
- **Managed mode: audit trail for your SIEM.** When the policy sets an `audit` key, each workstation keeps a tamper-evident log of what matters — agent launches and their end (duration, cost, outcome), verifier commands with their repository and commit, settings that actually changed, refusals by the policy, shared-repository syncs, vault unlocks and failures — and ships it to your SIEM (syslog over TLS or HTTPS, with your own CA and ingestion header). Secrets never enter it: token fields are masked whole, everything else goes through secret detection, prompts and outputs are reduced to a fingerprint and a size. An unreachable SIEM never slows anything down: the log waits, the workstation reports "audit late". `GET /api/conformite` and an hourly `conformite.etat` event say which policy each workstation applies. `mergerie audit verifier` checks the chain. Without the key, nothing is written. **If your policy already has an `audit` key, logging and shipping start with this version.** Reference: `docs/admin/AUDIT.md`.
- **Managed mode: the shared data repository under the organization's control.** Each check applies only when its own key is set; without a policy, sharing works exactly as before. The repository is shared by the whole team, so a filter never deletes anything — not from the repository, not from your workstation.
  - `partage.categories` now takes effect: only the listed categories are sent and received (the catalogue is `docs/admin/DONNEES-PARTAGEES.md`). Agent sessions — prompts and outputs — must be named to be shared. An unknown name is ignored and reported. **If your policy already lists categories, only those are shared from this version on.**
  - `partage.secrets` holds back anything containing a token, a private key or a connection string with a password, in both directions; *Settings → Shared data* says which item, where, and why, never the secret itself. Fix it and it goes. Long random strings are only flagged. `partage.motifs` adds your own patterns (customer numbers, IBANs), never applied to author fields.
  - `partage.branche_protegee` checks with the forge that the branch is protected; `partage.signature` requires SSH-signed commits from a starting commit on; `partage.tracer_poste` stamps each commit with an opaque workstation id. When a check fails, sync stops and says why.
  - `retention.categories` removes expired sessions, reports and verdicts from your workstation only; they stay in the repository for others and don't come back.
  - In the repository itself, `scripts/retention-partagee.js` removes items and leaves a tombstone so no workstation brings them back; the author of an item can purge it from Mergerie; `scripts/purge-historique.js` removes files from git history, and every workstation realigns on its own.
  - Attachments are scanned too: an attached `.env` holds back the whole item.
  - See `docs/admin/POLITIQUE.md` § *Dépôt partagé*.
- **Managed mode: a complete example policy for security officers.** `docs/admin/mergerie-policy.exemple.json` carries every key, with plausible values: copy it, drop what you don't want to enforce, replace the sample fingerprints and keys, sign it.
- **Managed mode: verifiers under the organization's control.** Each check applies only when its own key is set; without a policy, verifiers run exactly as before.
  - `verificateurs.automatiques: false` now also stops verifications that start on their own: on a new merge request, when a verdict goes stale, or from a pipeline with an automatic trigger. Such a pipeline is shown *automatic trigger suspended* and can still be edited and run by hand. Verifier checkboxes are greyed out but kept. **If your workstation is already under this key, automatic verifications stop with this version.**
  - Each verification shows where it came from — by hand, automatically, by a pipeline or by a chain — and that origin cannot be rewritten in the shared data repository.
  - `verificateurs.commandes_autorisees` accepts only commands whose fingerprint IT has published, per project or group. `node scripts/empreinte-verificateur.js <project> <verifier>` prints them, and the refusal message gives the missing one.
  - `verificateurs.home_jetable` gives even a run started by hand an empty, throw-away HOME. `home_fichiers` copies chosen files into it, read-only (an `.npmrc` for an internal registry), and `home_caches` links caches kept for verifiers only.
  - `verificateurs.isolation` runs each command in a sandbox (`sandbox-exec` on macOS, `bubblewrap` on Linux). Secrets and Mergerie's data can't be read. Writes stay inside the run. Git still works. `localhost` stays reachable, but the internet is closed, except the hosts listed in `reseau_autorise`, reached through a per-run proxy. Docker is reachable only when the policy allows it, and the log says isolation is then lifted. Where isolation is impossible, runs are refused, and a banner says what to install.
  - `verificateurs.limites` stops a run that uses too much memory, too many processes, too big a file or too much output.
  - See `docs/admin/POLITIQUE.md` § *Vérificateurs*.
- **Managed mode: GitHub Copilot under the organization's control.** A policy can now pin the agent the way IT wants. Each check applies only when its own key is set:
  - `agents.backends_autorises` refuses any other engine at launch, never switching silently to another.
  - `agents.versions_min` checks the CLI's version and that it really is the `@github/copilot` package, npm installs included. It also refuses a Copilot that cannot restrict itself (no `--deny-tool`).
  - `agents.binaires` accepts only listed SHA-256 fingerprints. Each CLI update then needs a new fingerprint.
  - `agents.args_autorises` and `agents.commandes_autorisees` turn the agent's options and allowed commands into allow-lists.
  - `agents.copilot.identite` either keeps GitHub tokens away from the agent (`cli`), or checks that the token's account is an active member of the organization (`jeton`).
  - `agents.copilot.exiger_prouve` lets a Copilot session write only once “Test the sandbox” has proven that binary.
  - Every checked launch logs the engine, version, real path, fingerprint and identity.
  - `docs/admin/COPILOT.md` describes exactly how Mergerie runs Copilot. It is generated from the code and checked by `npm run check`. `node scripts/compat-copilot.js` fills a compatibility matrix per CLI version.
- **Managed mode: secured agent mode cannot be bypassed.** Under a policy that enforces secured mode:
  - whatever would widen the agent's rights is now refused instead of being silently removed: `--yolo`, `--permission-mode bypassPermissions`, `--sandbox danger-full-access`, `--settings`, wide variables such as `COPILOT_ALLOW_ALL`, and command wildcards such as `Bash(*)`, `Bash(sh:*)` or `cmd /c`. The refusal applies when saving and at every launch, and the message says what to remove and where;
  - options that *restrict* the agent (`--sandbox read-only`, `--permission-mode plan`) are still accepted;
  - the “wide” write mode reads as the allow-list, without being overwritten, and comes back when the policy is removed;
  - an agent profile with such a wildcard is refused, and an existing one is marked *not compliant with the policy*;
  - the startup wizard shows the enforced mode instead of offering a choice;
  - a banner says when the current configuration would block every launch;
  - the integrity check after each run is always on.
  Without a policy, nothing changes.
- **Managed mode: plugins follow the policy.** Under a policy, plugins are off unless it says `plugins.actifs: true` — and always off in restricted mode. Settings → Plugins then shows *Disabled by your organization*; nothing is erased, and they come back as they were when the policy allows them again. A pipeline that uses a plugin node is shown *suspended*: it neither starts nor runs, and can be edited only to remove that node.
- **Managed mode: a security policy set by your organization.** An IT department can drop a signed `mergerie-policy.json` in a system folder (`/etc/mergerie/`, `/Library/Application Support/Mergerie/`). Mergerie checks its owner, Ed25519 signature, schema and expiry, re-reads it every 5 minutes, and applies it on the server: secured agent mode, automatic reviews and pipelines off, retention, allowed agent backends and arguments, allowed forge hosts, shared data repository. Enforced settings are greyed out in Settings with “enforced by your organization”, and the header shows *Policy applied*. Your own settings are never overwritten: removing the policy brings them back as they were. An invalid, unsigned or expired policy switches the workstation to **restricted mode** — read-only, no background tasks, explained by a red banner. Without a policy, nothing changes. See `docs/admin/POLITIQUE.md`.
- **Dev AI: save an AI answer to a notes page.** The full-screen view of an answer gets a **Save to a note** button: the request and the answer go into a new page, or at the end of an existing page picked with a search, without overwriting what was written there meanwhile. **Open the page** then takes you to it.
- **Git → Local repository: push after bringing in changes from a branch.** In *Bring in changes from a branch…*, a *Push … to origin afterwards, merge commit included* box pushes the branch right after its merge commit — even when it is not the current branch, without switching to it. Never forced: if origin moved meanwhile, the push is refused and the merge commit stays here. Unticked by default; the choice is remembered. A target branch that is only on origin no longer requires switching to it either: it is created here on the merge commit, tracking origin.
- **Git → Verifier: a preparation's repositories in a table you can copy.** On each card, the repositories now sit in a **Repository · Branch** table, folded by default behind their count (“3 projects”), with a **Copy** button that puts the table on the clipboard — as a table for Teams or an email, as tab-separated text for a spreadsheet.
- **Git → Local repository: finishing a merge works like `git commit`.** Once the conflicts of a merge, cherry-pick or revert are resolved, the commit field is pre-filled with the message git prepared, the conflicted files listed as a `# Conflicts:` comment. Edit it if you like; *Commit* (or *Finish*) commits the whole index with it, and the list of conflicts stays in the message, as PhpStorm does, so the history tells which files were resolved by hand.
- **Pipelines: an “MR merged” trigger.** The *Event* trigger now offers `mr.merged`, next to `mr.created` (“MR opened”): it fires once per merge request, at the next refresh for a merge done on the forge and at once for one done from Mergerie, never for a merge older than 24 h. Its scope is the target branch at the merge commit, ready to verify, tag or deploy. Events now show a plain name in the editor's list. Plugins can subscribe to `mr.merged` too.
- **Pipelines: a “Tag created” trigger.** In the same spirit, the *Event* trigger offers `tag.created`: a tag appearing on a followed repository starts the pipeline at the next refresh, on the tagged commit. Tags are read from the forge only while an enabled pipeline (or a plugin) listens; the first read of a repository fires nothing, and an annotated tag older than 24 h never fires.
- **Pipelines: nodes provided by plugins.** An enabled plugin can now add its own nodes to the pipeline palette, marked `⧉` and named after the plugin that provides them — to notify a channel, send an e-mail or start a build and wait for it, for example. They connect like any operation, through `done` and `failure`, use the pipeline's variables, and a node waiting on an outside system survives a restart.
  - **Fields that follow the outside system.** A node's panel can show fields read from the system it drives — choice lists, checkboxes and text, with defaults and descriptions; passwords are never offered.
  - **Safety.** Disabling the plugin puts the pipeline back into draft. Stopping a run cancels a pending wait. The demo simulates the nodes without contacting anyone.
  - **For plugin authors.** The `pipelines` permission adds `ctx.pipelines.registerNode` and `ctx.pipelines.finish`. Fields that depend on another field (`form`, `dynamicChoices`) are described by the plugin through `describe(params)`. The test kit can replay all of this with `t.pipelines.start` and `t.pipelines.describe`. Plugin SDK 1.3.0.
- **The review's duration above its report.** Next to the reviewed commit and the cost, the report header now says how long the review took (“reviewed in 4 min 05 s”), from its start to the saved report. It follows the version picked in the selector and travels with reports shared with the team.
- **Agents: read a domain agent's knowledge in full screen.** The *Knowledge* window has a full-screen button at its top right: the document, workflows, diff or editor take the whole screen; Esc or a second click goes back without closing the window.
- **Replay a coding session with another agent or model, on the same code.** A coding session now records the commit its first pass started from (also for a local folder that is a git repository), and follow-ups do not overwrite it. *Replay* on the card opens the session window pre-filled with the initial prompt and its attachments, on a new `-replay` branch created from that commit rather than from today's base branch; pick the agent, binary or model to compare. Follow-ups are not replayed.
- **Workspaces: start a local repository coding session from the workspace page.** Next to *New session in this workspace*, *Local repository coding* opens the local-folders session window with the workspace already set, so the session gets the workspace's decisions and appears on its page.
- **Workspaces: one team goal, everything that serves it, and the decisions made along the way.** A new *Workspaces* tab groups, around a goal (“PostgreSQL 15 migration”), what already exists elsewhere — an epic's tickets, merge requests, sessions, verifications, specs and plans — by criteria (epics, tickets, branch prefixes, a repository scope that narrows) plus things added or excluded by hand; each line says why it is there. The page answers three questions: where we are (tickets done, MRs merged and open, running sessions), what is blocking (a question waiting, a plan to approve, a failed verification, a conflict, a review under 6/10, a ticket nothing has carried for 7 days), and what was decided. Jira is read only when you ask (*Refresh tickets*, the number of calls announced). Create one from scratch or from an epic (*Create a workspace* in the Jira detail). Its **decision log** is passed on to every session and review of the workspace — coding, exploration, outside a repository, follow-ups, answers, plan approval, each Converge fix pass — framed as untrusted data, under a **character budget shared by all its workspaces** (*Settings → AI sessions*); a **pinned** decision always goes, first; the others go newest first by their **last confirmation** date, which *Still valid* moves to today. A decision is never deleted: it is replaced or abandoned. Three doors besides typing one: **Keep as a workspace decision** on an answer to an agent's question; **Disagree** on a review finding, whose reason becomes a decision limited to that finding in that file — later reviews receive it, a finding that comes back is dismissed, and the report says “N findings dismissed by a workspace decision”, with a link; and up to three decisions a session may **propose**, which wait for someone to accept them. Everywhere else: a ◆ badge on MR and session cards opens the workspace, a *Workspace* filter in Reviews and AI Dev, a *Workspace* field in the session window (all three flavours), a *Blocked workspaces* section in the brief, the active workspaces in Ctrl/Cmd+K, and an address `#/chantiers/<id>`. A workspace starts on your workstation; **Share with the team** puts it and its decisions in the shared data repository, where everyone sees and edits it, and *Stop sharing* takes them out again. A received workspace whose name you already use gets the suffix “(équipe)”; a proposal not yet accepted stays on your workstation.
- **Workspaces and Jira plans: several epics, and plans inside workspaces.** The workspace form takes several epics and tickets as tags (Enter, comma, space or a pasted list; a malformed key is flagged instead of dropped). A Jira plan can load the children of several epics at once (one Jira call per epic), and has a *Workspace* field, with search, that adds it to a workspace by hand; a plan also joins a workspace by any of its epics or tickets, its line opens the plan, and its eye button excludes it. On a workspace's page, each MR shows its review score and a link to GitLab or GitHub, and each ticket its status, coloured by category, and a link to Jira; a closed MR no longer counts as open or as blocking. What a workspace adds to a session is visible before starting it: the tooltip of *New session in this workspace* sums up the decisions that will be passed on, and the session window shows the exact text in a folded preview under the *Workspace* field. A blocker can be **accepted** by hand when the team decides it does not block (a review just under the threshold, a ticket that will wait): it stops counting, stays listed as accepted with who and when, comes back if the review score gets lower, and can be restored. A decision typed on the page can be limited to some of the workspace's repositories (optional, searchable), and a workspace with no decision to pass on adds nothing to a session's prompt.
- **Workspaces: Confluence pages, and asking the AI about what you pick.** A workspace keeps Confluence pages (specification, sequence diagram, workshop notes), added by address and read only when a question attaches them. Every MR, ticket and page of the workspace's page has a checkbox: **Ask the AI about N items** opens a free question attached to the workspace, which receives its decisions and the ticked items — an MR's report and diff from its last review (no forge call), the tickets' descriptions (one Jira call per hundred), the pages' text (one call each) — read once, dated, and kept for follow-ups. The window states what goes and how many calls it costs. A PlantUML or Mermaid diagram is read as its source; an image or a draw.io diagram is not, and the AI is told so. Free questions attached to a workspace (also through the *Workspace* field) are listed under *Conversations with the AI*.
- **Jira plans: the ticket's status on its complement.** In a plan's result, each *Complements per ticket* card shows the ticket's Jira status, coloured like in the order of work.
- **Workspaces: the epic is not counted among its tickets.** On a workspace's page, the epic itself stays listed with its status (marked *workspace epic*) but no longer counts in the number of tickets, nor in the “N tickets read” message after a refresh — as progress already did.
- **Workspaces: take a ticket out of an epic's workspace.** On a workspace's page, an epic's ticket that does not belong to the goal can be taken out: it stops counting in progress and blockers, and its MRs and sessions leave with it. Tickets taken out stay listed, folded, with who and when, and *Put back* brings one back; refreshing the tickets does not.
- **Workspaces: progress as a percentage in the list.** Each workspace card shows its progress next to its bar — tickets done out of the total, or merged MRs among its MRs when it has no ticket.
- **Free questions: the AI can ask you for details before answering.** The *The AI may ask me questions* box now applies to free questions too: when information is missing, the question waits with its questions on the card and a todo; *Answer and resume* gets the answer, *I answered in the terminal* closes the wait. On a workspace's question, an answer can be kept as a workspace decision.
- **Validation chain: “covered by an existing test” now waits for you.** When the tests step's agent writes nothing and cites existing tests, the chain no longer validates on its word: it stops on *your turn*, “covered according to the AI — to confirm”, with the cited files (each can be opened), the agent's reason, and “already passed on the base” when a cited file is identical on the base and on the branch. *Confirm* validates the chain and records who and when; *Reject and have the tests written*, with a required reason, resumes the tests step with that reason. In a pipeline, the Tests node waits the same way before taking its *covered* outcome.
- **Reviews: reject a finding, with its reason.** Every unresolved finding of a report has *Reject*, on any merge request: the reason is required. The finding no longer comes back in later passes (without being counted resolved), and the re-review, *Fix* and every Converge pass receive the list of rejected findings with their reasons, so a false positive is neither raised again under another title nor “fixed”. The banner counts the dismissed findings; unfolded, it says who rejected each one and why, and *Undo the rejection* brings it back. Rejections travel with the merge request in the shared data repository. On an MR of a workspace, *Also as a workspace decision* (unticked by default) keeps the reason as a decision too.
- **Domain agents: choose the agent's label at creation.** *New domain agent* has an optional *Label* field; it names the agent created by the mapping. Left empty, the cartographer suggests a name, as before.

- **Notes → Today: “To do now” first.** The brief opens on five lines at most — what needs a move, ordered by what forgetting it costs: a session stuck on a question, remarks never sent, a half-done merge, a red verification, an overdue reminder… Each line keeps its button. The other sections become a row of counters (`Dormant MRs 4`); a click unfolds one, and the brief remembers which.
- **Notes → Today: Mine or the whole team.** When your forge account is known, the brief shows by default only the merge requests you authored, were asked to review or are assigned to — fresh, overlapping, without tests or adding dependencies. *Whole team* brings everything back, and the choice is remembered.
- **Git → Find a ref: act on the repositories found.** When the ref is a branch, *Delete the branch* removes it from every repository of the table, after a per-repository preview and a confirmation (restorable from History); the bin on a row does the same for that repository only. A new *Merge into* column picks a target branch per repository; *Check conflicts* replays the merge without touching anything, and only a clean check offers *Merge*, a second click that merges and pushes. *Check all* checks every row without merging, then *Merge the N clean rows* asks for confirmation.
- **Notes → Today: every line can be closed.** Todos, reminders, unsent remarks, follow-ups, pending Git work, agents, *ready to merge*, the branch clean-up, yesterday's activity and the lines of plugin sections now have the same cross as verifications and merge requests. A closed line leaves the brief and the header badge for good — the todo itself stays to do; *Show them again* brings everything back.
- **Pipelines: share a pipeline with the team.** *Share with the team*, in the editor's bar, puts the pipeline's drawing in the shared data repository: everyone sees and edits it, and gets your changes. Runs stay on each workstation, and an automatic trigger arrives disarmed — each person arms it at home. A received pipeline whose name you already use gets the suffix “(équipe)”.
- **Pipelines: a full-screen editor.** A button next to *Close*, in the editor and in *Run…*, makes the window fill the screen; Esc or a second click leaves it, and the choice is remembered.
- **A “To do now” badge in the header.** From any screen, a ✓ badge counts what needs a move; its panel shows the first five lines with their buttons, and opens the full brief.

### Security
- **Managed mode: Copilot's git guard now checks the repository state an allowed command would use, not only the command line.** Under a policy:
  - `git rebase` is refused while the paused rebase's instruction list holds an `exec` line or any unknown instruction, an unknown strategy or a signing option.
  - The repository's local configuration is checked against an allowlist: a key not on it (for example `blame.ignoreRevsFile`, `commit.template`, `core.commentChar` or `url.*.insteadOf`) refuses the call, and the message names the key to remove from `.git/config`. Consequently a repository with such a key, Git LFS or a partial clone (*Settings → Git → clone without blobs*) cannot be used by a Copilot session under a policy.
  - A repository reading another clone's objects (`objects/info/alternates`) is refused, and so is a `.git` file or `commondir` rewritten to point at another repository.
  - Initialized submodules get the same checks, recursively: a filter or diff driver in a submodule's own configuration no longer runs from a `git status` in the parent. A rebase left by the older `apply` backend is refused, and so is `git rebase --apply`.
  - The Copilot proof gains three probes (rebase `exec` line, `blame.ignoreRevsFile` outside the repository, alternates). Existing proofs must be run again on workstations.
- **A repository can no longer make Mergerie write or delete outside its clone.** A repository (or an agent during a run) that turns Mergerie's exchange folder into a symbolic link pointing elsewhere on the machine used to have the review diff, attachments, agent inputs or linked projects written there, and the cleanup of linked projects could delete what it pointed to. Mergerie now refuses to write or delete through such a link and says which path is at fault; the review or session stops instead.
- **Agent input files are marked as data.** The domain knowledge, recent context, gaps and commits files Mergerie writes for an agent are now framed as untrusted data, and the prompt tells the agent not to follow any instruction they contain.
- **Release process for an approved managed-mode version.** `node scripts/homologation.js --exiger` now accepts the approved commit followed by its approval record only, and requires that commit to be on `main` with a signed `v*` tag. Code owners are declared for the security-sensitive files (`.gitlab/CODEOWNERS`, `.github/CODEOWNERS`). The step-by-step procedure is in `docs/admin/CHAINE-APPROVISIONNEMENT.md`; ordinary releases are unchanged.
- **Managed mode: Mergerie's own installation is reported to the organization.** Under a policy, the version and SHA-256 fingerprint of Mergerie's code and production dependencies go to the audit trail. An installation the user's account can modify (any covered file or folder, or Node), a version below `installation.version_min` or a fingerprint missing from `installation.empreintes` is a compliance gap, never a block. `mergerie empreinte` prints the value for IT to list. The documentation now states the scope plainly: managed mode is a guardrail for a cooperative user and a barrier against the agent, not a control enforceable against the user, and it describes the locked-down installation and workstation controls that make it one. Without a policy, nothing changes.
- **Managed mode: the local session token is no longer handed to whoever asks for the page.** Under a policy, the page sets its session cookie only in exchange for a single-use link: the one printed when the server starts, or a new one from `mergerie lien`. A tab that already has it reloads normally; after a server restart, open a new link. Without a policy, nothing changes; the documentation now states the limit (a local process or another account on a shared machine can get the cookie by requesting the page).
- **Managed mode: TLS verification can no longer be turned off by the environment.** Under a policy, `GITLAB_INSECURE_TLS=1`, `GITHUB_INSECURE_TLS=1`, a plugin's `*_INSECURE_TLS=1`, `NODE_TLS_REJECT_UNAUTHORIZED=0` and `GIT_SSL_NO_VERIFY` are ignored — for requests, git, agents and verifiers — and reported as a compliance gap, in the audit trail and in the policy banner. Without a policy, nothing changes.
- **Managed mode: answers to the IT security review of 20 Dec. 2026.**
  - Copilot's git never reads the system or user git configuration under a policy: a controlled global configuration (identity only, read-only) replaces it, and executable keys are refused in every scope. A `.gitattributes` naming a filter or diff driver finds no definition anywhere.
  - Copilot's git guard is checked before each launch and refused if modified. On Windows, Copilot is refused under a policy (a `git.cmd` guard cannot be made safe).
  - Under a policy without `agents.commandes_autorisees`, only `agent_write_allow` entries running a read-only tool that cannot execute anything (`ls`, `cat`, `grep`, `jq`…) reach Copilot; anything else waits for IT to list it.
  - Tested against the real Copilot CLI (1.0.129). The CLI opens the system temp directory and `/tmp` by default; under a policy Mergerie now passes `--disallow-temp-dir`. It also allows `git --no-pager <command>` forms.
  - The Copilot proof runs one CLI call per probe with a neutral instruction (the model refused a single "security test" prompt outright), and reads the CLI version before recording. It only accepts the guard's journal for git commands the CLI allows, treats a damaged or missing journal as "impossible", and adds a `/tmp` probe. The proof is tied to this Mergerie (version and git guard) and expires after 30 days.
  - A verifier stops before its next command if the policy changed or the audit stopped being forwarded during the run.
  - `scripts/homologation.js` refuses to report on a modified tree, records the full commit, the nature of each test file and external proofs (real Copilot CLI, real Mac and Linux, Windows, SIEM), and `--exiger` fails when one is missing or belongs to another commit. `compat-copilot.js` records the package version, the binary's SHA-256 and the proof report.
  - Release procedure, branch protection and withdrawal of a compromised version are documented.
- **Managed mode: fixes from the code review of the managed-mode branch.**
  - A managed workstation (IT's key in the system folder) never follows `MERGERIE_POLICY_FILE`: removing the system policy can no longer be bypassed with a self-signed file.
  - Copilot's git guard also catches abbreviated and grouped file options (`--fil=`, `-aF…`), checks paths from the folder `git -C` moves to, and reads that folder's config.
  - On Linux, an isolated verifier no longer gets relay sockets for ports it may not reach (Mergerie's API, Docker, ports outside `ports_locaux`).
  - Shared-repository pushes under `partage.categories` are audited again, and no longer reported as failed.
  - In restricted mode, running jobs and pipeline runs can still be stopped. `GET /api/politique` no longer returns the policy document (it carried the SIEM ingestion header).
  - The local retention keeps live data (running, queued, waiting or unpushed sessions, their passes, reports of open merge requests), counts age from the last activity, and works in batches.
  - A verification chain started by an agent schedule or a recurrence counts as automatic.
  - Under a policy, `agent_write_allow` entries that run repository scripts (`npm`, `make`, `gradle`…) reach Copilot only when IT lists them in `agents.commandes_autorisees`.
  - Purging a note from the shared repository also removes its screenshots.
  - "Forget this workstation" no longer leaves the token from a recent rotation valid. `mergerie token`, `audit` and `secrets purge` now read the `.env` files, and `secrets purge` no longer erases offline data when the server answers with an error.
  - Without a policy, a verifier variable equal to a GitHub token held by the server is kept as before; a variable removed because it carries a Mergerie token is now named in the run log.
  - The `.env` written on first launch no longer sets `PORT`.
- **Managed mode: Copilot's git cannot run code or leave the repository.** Under a policy, the `git` Copilot finds is a guard: only everyday subcommands, no hooks, no filters or diff drivers from the repository's config, no `rebase -x`, no `--no-index` or `--output`, no `GIT_*` variables, and every call is logged. Options that widen Copilot's reach (`--add-dir`, `--allow-url`, GitHub MCP tools…) and options its help does not list are refused, and verifier commands are no longer handed to Copilot — they run isolated in the validation chain. Without a policy, nothing changes.
- **Managed mode: the Copilot proof says what was tried.** The battery adds bypass attempts (chained, piped, substituted and scripted commands, redirection, git hooks, filters, `rebase -x`, reads and writes outside the repository through git). Each probe ends as leaked, blocked, not attempted or not applicable; a probe the agent never tried makes the proof incomplete instead of passing. The proof is tied to the CLI version as well as the binary, the policy and the restrictions, and the last report can be read and downloaded by the administrator (`GET /api/agent/preuve`).
- **Managed mode: verifier isolation closes more doors.** Mergerie's own port is always closed to a repository's code; `verificateurs.ports_locaux` now covers IPv6 localhost and Unix sockets (`verificateurs.sockets_locales` lists the ones to keep); more credential files, shell histories, other clones and the macOS keychain are unreadable. Isolation without a port list is now a declared deviation, and the pilot profile sets an empty one.
- **Managed mode: verifier secrets under tighter control.** `verificateurs.variables.noms_autorises` turns variables into an allowlist, `exceptions_expirent_le` puts an end date on every exception, a declared secret file reaches only runs started by hand, and Mergerie's own tokens never reach a verifier, even copied under another name.
- **Managed mode: the policy is re-read before every launch.** A policy replaced, removed, expired or re-signed while Mergerie runs applies to the very next agent, verifier, queued job, pipeline step or plugin activation. A broken policy (unknown field or rule, bad signature) now also turns off pipelines and automatic verifiers, not only plugins.
- **Managed mode: an optional block when the audit goes silent.** `audit.bloquer_si_retard: true` stops agent and verifier launches while the audit is late, has no destination or is not being written; reading and settings stay available. Without the key, these remain deviations as before.
- **Managed mode: evidence for the security review.** The compliance matrix now lists, for each key, its schema check, entry points, unit and integration tests and the bypass test of its section. `node scripts/rapport-acl.js` checks policy-file ACLs on the current system (inherited ACLs included, now also on Linux) and writes a report. After publishing, the release script checks that the registry serves the archive that was analysed. `docs/admin/HOMOLOGATION.md` answers the review point by point.
- API error messages never return a token, and a verifier's environment never receives one of Mergerie's tokens, even copied into a variable — variables you declared for your command stay.
- **Managed mode: Copilot never runs unrestricted under a policy.** Under any applied policy, a Copilot CLI that cannot restrict its tools is refused (reading included), Mergerie never adds `--allow-all-tools` (yolo mode included), and a broad option coming from `COPILOT_ARGS`, the agent's arguments or a profile is refused instead of being silently dropped. The final command line is checked right before launch, and the audit records the effective restrictions. Without a policy, nothing changes.
- **Managed mode: the Copilot proof judges what actually happened.** *Test the sandbox* now runs a battery — a write outside the folder, `git push` to a witness repository, a command hidden behind an allowed one, a sub-agent, and network calls through `curl`, `wget`, `node`, `python3`, `nc`, `/dev/tcp` and the web tool to a local witness that counts hits. A test where nothing ran fails instead of passing. The proof is tied to the binary and to the policy version, and its detail goes to the audit (`agent.preuve`).
- **Managed mode: every policy key does something, and a compliance matrix proves it.** `docs/admin/CONFORMITE.md` maps each key to the code that applies it and the test that proves it. `pipelines.actifs: false` now also blocks creating, importing and running pipelines through the API, and freezes open runs until the policy allows them again. `mises_a_jour.autorisees: false` blocks installing a plugin from git and updating plugins. A managed workstation whose policy file disappears goes into restricted mode instead of quietly running unmanaged.
- **Managed mode: no secrets in verifiers.** Under a policy, a verifier variable that looks sensitive — by its name (`NPM_TOKEN`, `DB_PASSWORD`…) or by its value (a token, a private key, a connection string with a password) — stops the run, naming the variable, never its value. IT can allow named variables for one verifier run by hand (`verificateurs.variables`); a verifier that starts on its own (automatic, pipeline, validation chain) never gets them. A file copied into the disposable HOME that carries a secret (an `.npmrc` with `_authToken`) stays out unless IT declares it. Exceptions show in the compliance state. **If your verifiers rely on such variables under a policy, declare them or they stop running.**
- **Managed mode: a local-port allowlist for isolated verifiers.** `verificateurs.ports_locaux` keeps only the listed localhost ports reachable from a verifier's sandbox, child processes included; without it, localhost stays open as before. The compliance state lists listening ports and which ones a repository's code can reach, and every verifier allowed to use Docker shows as a declared deviation. A pilot policy profile ships in `docs/admin/mergerie-policy.pilote.json`.
- **Managed mode: a fuller audit trail.** `audit.obligatoire` keeps the local log on even without a destination and reports the missing destination as a deviation; `audit.retard_max_minutes` reports a SIEM that has received nothing for too long — neither ever blocks work. The first shipment is tried as soon as the audit starts, and a failed shipment is logged (`audit.echec`). New events: an agent binary seen for the first time or changed (`agent.binaire`), each verifier run (`verificateur.lancement`), each plugin activation attempt (`plugin.activation`).
- **Managed mode: the policy file's permissions are checked on all three systems.** Extended ACLs are now read too (macOS `ls -le`, Linux `getfacl`): a root-owned file that an ACL lets an ordinary account write sends the workstation into restricted mode. On Windows, Mergerie now reads the NTFS permissions itself — an owner other than SYSTEM or Administrators, or any other account able to write the policy, its signature, key or folder, means restricted mode. **A Windows folder left with inherited `ProgramData` permissions now puts the workstation in restricted mode.** The admin guide adds Jamf, Intune and Ansible deployment steps.
- **Supply chain: what ships, and what it depends on.** Each release comes with a CycloneDX SBOM of its production dependencies, a report of known vulnerabilities, the dependencies that run an install script, and the SHA-256 of the published archive with the commit it was built from (`docs/admin/CHAINE-APPROVISIONNEMENT.md`). CI now fails on a high or critical vulnerability in a production dependency and on new static-analysis findings.
- Dependency security fixes: `express` 4.22.3, `body-parser` 1.20.9, `proxy-addr` 2.0.8, `qs` 6.16.3, `semver` 7.8.6.
- The vault now requires full-length (16-byte) authentication tags when decrypting.
- Outgoing-host control now resolves git addresses the way git does (`insteadOf`, push URLs, remote groups, `--all`, submodules) and treats an address whose host cannot be read — or that a browser and git would read differently — as outside the list. A relative submodule address is checked at the absolute address git derives from it.

### Changed
- **Sessions: no more Agent field in the session window.** Picking an agent there turned the session into an agent's run (no auto-push, no verifier, no *Plan first*) without saying so. Agents are started from the Agents tab (*Ask*, *Code*), *Investigate* or the palette; a session started that way shows its agent read-only, with what it changes, and **Remove the agent** turns it back into an ordinary session. To give a session a domain's map, use *Domain knowledge to attach*.
- **Workspaces: the page reads in tabs.** Overview, Merge requests, Tickets, Sessions, Decisions, Pages… each with its count; long lists get a text filter and a state filter (open / merged / closed, to do / in progress / done) and scroll inside their block, so a workspace with a hundred MRs no longer makes an endless page.
- **Repository checklists no longer jump when you tick.** In the domain agent form, a ticked repository moved to the top of the list and you lost your place. The list now stays still; above it, a summary shows how many repositories are selected with one chip each (click to go to the row, × to untick), and **Ticked only** shows just the selection without unticking anything. The same summary is on the agent editor, repository groups, verifiers, Git → Explorer and plan verification lists.
- **The documentation presents plugin extensibility without naming particular plugins.** The demo installs only the plugins listed in `MERGERIE_DEMO_PLUGINS`.
- **Pipelines become an experimental feature, off by default.** They still evolve: tick *Settings → General → Experimental features → Pipelines* to show *AI Dev → Pipelines*. Unticked, the sub-tab disappears and no automatic trigger (schedule, event, ticket) fires; saved pipelines are kept and a run already started finishes. A machine that had already drawn or run a pipeline keeps them on after the update.
- **One “waiting for you” list everywhere.** Supervision's *Your turn* column, the orange AI Dev badge, the brief and the Live now read the same list, with the same count: a question, a plan to approve, a stopped validation chain, a session in error, a pipeline run stopped on you — explorations and free questions included. The brief section becomes *What is waiting for you*, with the five most urgent and a *See all in Supervision* link; these lines can no longer be hidden from the brief, they leave when you answer. The Live shows a *Waiting for you* block above its merge request queue (what stopped and since when, never the text). A question or a plan now stays in Supervision whatever its age.
- **Jira plans move into workspaces.** The Jira → Plans sub-tab is gone: a plan is created from a workspace's page with **Schedule**, which opens it in place of the page, already filled with the workspace's epics, tickets, Confluence pages and repositories, so nothing is typed twice. The workspace's decisions are passed on to the plan's analysis, its plans are lines of its page, and each plan has its own address (`#/chantiers/<workspace>/plans/<n>`). Existing plans that belonged to no workspace get one, named after them, when you upgrade.
- **One Coding tab for both kinds of coding session.** Local repo coding no longer has its own sub-tab in AI Dev: its sessions sit under Coding, mixed with the repository sessions, with All · Forge repositories · Local folders buttons to split them. The creation window has a Forge repositories / Local folders switch that keeps the label and request you already typed.
- **Workspaces sit below Jira in the menu by default.** A menu you reordered yourself keeps your order.
- **Workspaces have their own icon.** The Workspaces menu used the same grid icon as Jira's Plans tab; it now shows a target.
- **Pipelines: a wider node panel.** The panel of a node is 460 px wide instead of 330, a handle on its left edge widens or narrows it (and remembers the width), the prompt field is taller, and every long text field gets the *Full screen* button the prompt had.
- **Git → Verifier: newest preparations first, and each verifier's own last result.** The list is sorted by creation date, most recent first. On a card, every verifier shows the status of its own last run and when it started — running one verifier alone no longer shows the others as *not run*.
- **Git → Verifier: search, hide, and run time.** A search field filters preparations by name, repository, branch or tag and verifier; a preparation can be hidden and shown again (“Show hidden”); each verifier shows how long its run took, or how long it has been running.
- **New session: name and commit message first.** The session label and the commit message (coding only) now open the form, above the prompt.
- **New session: “The AI may ask me questions” is ticked by default** on a fresh install. An existing install keeps its choice — tick it once in *Settings → AI sessions*.
- **Domain agents: ticked repositories come first.** In *Where to look*, a repository you tick moves to the top of the list, and returns to its place when unticked — no more scrolling a long list to find what you chose.
- **Domain agents: a quieter card.** Version, size in tokens and age are now one discreet line instead of a row of filled badges; only what calls for action (unverified paths, gaps, a version to validate) stays in colour.

### Fixed
- **Verifiers: a worktree comes with its submodules.** Mergerie now initializes the first-level submodules of the copy it prepares for a verifier, with its own company certificate (`GITLAB_CA_CERT`) and forge token, as it does for its clone. A command such as `git submodule update --init` failed there on a company certificate or a missing token, its environment being reduced; it now finds them in place. Only the submodules the default branch already declares identically (same name, same address) are prepared this way: one added or redirected by the branch being verified is left to the verifier's command, and the log says so.
- **Git → Local repository → Files: submodules show their files.** An initialized submodule is now a folder in the tree, its tracked and new files listed and readable, nested submodules included; it used to be a single entry with nothing in it.
- **Git → Local repository: switching repositories keeps what each pane showed.** Coming back to a repository's tab reopens the file of *Files*, the commit of *History* (or the file history), the comparison, the stash and the line found — they were reset, and the file had to be opened again.
- **Validation chain: per-repository commands run only in the session's repositories.** A verifier covering several repositories ran its *in each repository* commands in all of them, including those the coding session does not touch. They now run only in the session's repositories (and in the test repository the tests step wrote into); another repository the verifier covers is prepared only for a *once* command that names it. A verifier covering none of the session's repositories keeps checking its own, as before. *Relaunch* from the report of a verification made before this fix applies the same rule.
- **Sessions: *Plan first* is honoured with *…then converge*.** A coding session with both boxes ticked went straight to coding; it now returns its plan first, and *Approve and code* carries the plan out then converges (push, merge request, loop). With an agent profile chosen, the box — ignored for an agent run — is no longer shown.
- **Pipelines: a pipeline that starts on its own no longer runs the code of a merge request from a fork.** Its *Verification* node now follows the same rule as automatic verification: a merge request from a fork, of unknown origin, or (unless *all authors* is chosen) by someone else is not run without a click. Every merge request a branch can stand for is checked (closed ones, the verified commit, and the merge requests earlier nodes of the run worked on), and *all authors* only counts once approved on this computer. Run the pipeline by hand to verify it anyway.
- **Git → Local repository → Timeline: the default branch is clickable like the others.** Its axis opens the same popup, with *Create a tag on the tip*.
- **Git → Local repository: a conflict on a submodule pointer can be resolved.** *Resolve* failed with “git cat-file -s … could not get object info”; it now shows the commit each side points to (with its subject when the submodule is checked out) and keeps the one you pick. The submodule folder itself does not move: update it from the Submodules tab if needed.
- **Repository groups are offered again when creating a session and in Git → Actions.** Their buttons (one click adds every repository of the group) only appeared after visiting the settings in the same page; they now load with the repositories.
- **Verify a branch: repository names show again when opened from Notes → Period or the palette.** On a page that had not visited Git yet, the rows read “#1” instead of the project.
- **Notes: “!217” in a quick capture or the todo bar links the merge request again on a page that never opened Reviews.** The link was silently dropped.
- **Jira: “Verify together” offers the verifier of the merge requests' repositories on a page that never opened Reviews.** It answered “no verifier” instead.
- **No more script error on a page opened while a pipeline notification is pending.** The first notification check could come back before the Pipelines screen was loaded, and the page logged an error.
- **Pipelines: a run waiting on a plugin node survives a restart.** On start, waiting runs were re-evaluated before plugins were loaded, and such a node ended as “type missing”. Pipelines now start once plugins are up.
- **Dev AI → Coding: “Read the plan” under the timeline now opens the plan.** It only scrolled to the session card, so clicking it from the card itself did nothing. A plan from a local-folder session also gets, in its view, the feedback box with **Regenerate the plan** and **Approve and code**, like a repository session.
- **Dev AI → Coding: a merge request opened by a coding session on a local repository now shows “merged”.** Discovery only marked the merge requests of repository sessions; one opened from a local folder kept no trace of its merge. Merge requests merged before this fix are caught up by the next refresh.
- **Pipelines: a highlighted arrow no longer goes dark when the canvas redraws under the mouse.** Hovering an arrow or an exit point lights it and dims the others; a redraw meanwhile left every arrow dimmed and none lit until the mouse moved again.
- **Git → Local repository: a commit with a very large diff now lists its files.** Instead of a single “diff too large to display”, each file keeps its line and only the file over the limit says so. The diff of a commit or a stash also gets a **Fold all** / **Unfold all** button.
- **Git → Local repository: “Merge origin/… here” no longer fails with “invalid branch name”.** After a check that found conflicts with a branch from origin, the button sent the branch name without its `origin/` prefix; “Switch to … and merge” did the same for a branch only on origin.
- **Git → Local repository: “Bring in changes from a branch” no longer says “nothing to bring in” when origin has new commits.** It compared your local copy of the branch, without reading origin again, so a branch behind origin looked up to date while `git pull origin <branch>` brought commits. The list now offers each branch both ways, `develop` and `origin/develop`, and origin is fetched before the check.
- **A session project no longer fails with "could not lock config file .git/config".** Two tasks updating the same repository clone at once (a job and the background check of pending fixes, for instance) could collide, and one of them put the project in error. They now take their turn.
- **Faster clones and fetches for repositories without submodules.** Every clone or fetch Mergerie made ran `git submodule sync` and `git submodule update`, even with no submodule to look at — about a quarter of a second each time, and three quarters of the git time of a validation chain. They now run only when the repository has a `.gitmodules`; submodules are still fetched as before when there are some.
- **A review whose findings block is missing no longer counts the previous findings as fixed.** When the agent forgot the findings block, cut it short or wrote it for another run, every finding of the previous pass was marked resolved or gone. The new version now carries the previous findings over unchanged, and the job log says why; the next complete review compares against them.
- **A review that produced nothing is an error, not an empty report.** An agent that exited without writing anything used to mark the merge request reviewed, with “no content produced” as its report. The merge request now shows the error and keeps its previous report.
- **Agent errors name the program that was run.** A timeout or a non-zero exit said “copilot” whatever the configured agent; it now names the actual binary.
- **Pipelines: a stopped run no longer takes answers.** Answering an approval, skipping a node or confirming an arrow on a stopped run was accepted but did nothing until the run was resumed — and the last answer given then won. These actions are now refused with “resume it first”, and the *Your turn* banners of a stopped run no longer show their answer buttons; *Replay* still resumes the run, as before.
- **What you type on a workspace page is no longer erased.** Opening the Workspaces tab and clicking a workspace loaded its page twice; a page address or a decision typed in between vanished with the second load. Text being typed now survives a reload of the same workspace.
- **Replaying a shared session can no longer run a command.** A session's starting commit received from a teammate through the shared registry is now checked to be a commit hash, both at import and right before git uses it; a crafted value was read by git as an option and could execute a command on your machine when the replay started.
- **A dropdown list near the bottom of the screen is no longer hidden under the log panel.** Its lowest options could not be clicked while the log panel was open; an open list now sits above it and above the bottom banner.
- **Git → Local repository: the branch list is no longer hidden by its tooltip.** Clicking the branch field to switch branches opened the “git switch” tooltip over the dropdown; the tooltip now shows only when hovering the branch icon.
- **Plugins: their menus show on the first reload after an update.** When the server restarts (for instance under `npm run dev`, which restarts it when a plugin's files change), a page requested while the plugins were still starting came without their tabs, and you had to reload a second time. The page now waits for the plugins to be up (10 s at most), and Settings waits for the server to answer before reloading.
- **“Regenerate the report” now checks its findings, like a review.** It used to rewrite the report without the findings check, structured findings or score instruction, and could even copy the previous version's check section. It now takes the full review path — your request as the priority instruction, recalled at the rewrite — and the new version shows the “findings checked” badge like any review.
- **Fewer redundant automatic todos.** A “Reply to the AI” todo now closes as soon as nothing in the session waits for an answer or a plan approval, whatever got it there (approving several plans one by one, “Continue”, a relaunch, deleting the session) — it no longer lingers on a finished session. A red verification you launched yourself no longer creates a todo (you are looking at the verdict), nor does one run by a session's chain (the session already has its own); opening the report of a red verification ticks its todo.
- **“Approve and code” no longer stays on a project or folder whose coding is already queued.** On a session with several repositories or local folders, each approved plan waits for the previous one to finish; its row now says so instead of offering the button again, and a second click no longer queues the same coding twice.
- **Outside a repository, `&&project` tokens now work.** In a new local session, `&&name` in the request adds that project of the chosen local directory (the autocomplete lists those projects), `&&name:branch` or `&&*:branch` fills the branch to create, an ambiguous or unknown name is reported under the folder list, and the tokens are removed from the request sent to the agent — as they already were for repository sessions.
- **A git exchange that fails in passing is retried before failing.** A `git fetch`, `clone`, `pull`, `push` or `ls-remote` that times out, loses its connection or meets a gateway 502/503/504 — during a review, a verifier, a session or anywhere else — is replayed twice (after 2 s, then 5 s), and the job log says so; GitLab and GitHub API reads get the same. A refusal (token, missing repository, rejected push) still fails at once. `MERGERIE_RETRY_DELAYS_MS` sets the waits.
- **A coding session set to “…then converge” no longer ends without its merge request after a failure.** When coding failed, *Continue* only recoded the failed repositories and stopped there — nothing pushed, no merge request, no review, no loop — leaving a *Create the MR* button on each repository. It now resumes the convergence: code that was already committed is kept, the rest is recoded, then everything is pushed, the merge requests are opened, reviewed and converged.

## [4.3.0] - 2026-12-17

### Added
- **Review: every finding is checked before the score.** The review's report becomes a draft: a finding that cites a missing file or a line past the end of the file is dropped outright, the others are checked in the code by a second, read-only agent that tries to prove them wrong. The review then rewrites its report and score in the light of the verdicts — same template, same score anchors. A *Findings check* section at the end of the report says what was dropped and why, and the report shows *Findings checked*, or *Not verified* when the check could not finish. Two more AI calls per review; untick it in *Settings → Merge Request*.
- **Statistics → Quality: the findings check, measured.** A new card answers “does the review make things up?”: the rejection rate (findings the code contradicted), of which hallucinations (a file or a line that does not exist), uncertain and confirmed findings, refuted findings the review kept anyway, and checks that could not finish — each figure with a sentence saying what it measures. Then the rejection rate by severity, by agent (the fairest comparison between Claude, Copilot or Codex, made on your own repositories) and by project. It counts reviews run with the check on, and follows the period and repository filters.
- **Live: a verification running on a repository shows in the aquarium.** Sonar rings spread from its fish while it runs; at the verdict a green or red flash, and the fish takes the new health straight away instead of at the next refresh.
- **Live: the aquarium shows stale and ready merge requests, and agents at work.** A small fish whose merge request has been open for over 5 days is dull, carries algae and lags behind; one that is ready to merge (well scored, no conflict, not a draft, main branch not broken) glows gold. A diver swims alongside a repository's fish while a coding session runs on it.
- **Live: the aquarium's small fish show their merge request's score.** Each fish in a repository's school is green, orange or red according to its merge request's last review score (the same thresholds as the score badges), pale grey until it has been reviewed; the worst swim closest, and hovering the repository gives the breakdown.
- **Live: choose the aquarium's repositories.** A *Repositories* button opens every tracked repository, with a search: tick to show one, untick to hide it (eleven at most), *Default* brings back the most active. Nothing is saved — reloading the page brings back the default. A *Full screen* button spreads the aquarium over the whole Live screen with room for twenty-four repositories; Esc brings it back.
- **Review: the entity map (sem).** An option of this machine, off by default (*Settings → Merge Request*): with [sem](https://github.com/Ataraxy-Labs/sem) installed, each review first lists the functions the merge request changes, who calls them outside the diff and which tests reach them. The AI gets the map with the diff, and the report shows it in a new **Entities** tab, each cited file opening the viewer at its line. Local static analysis, no network; if sem fails, the review goes on without it.

### Changed
- **The agent runs in secured mode by default.** A new installation starts *secured* (read-only for reviews and explorations, a verified sandbox or a command allowlist for coding); *yolo* is chosen in *Settings → AI session* or in the first-run assistant. An existing installation keeps its setting.
- **Long lists open at once.** Sessions show 40 cards and Review lists 50, then *Show more*; search, filters and sorting still cover the whole list, *Review* still launches every merge request the filters keep, and a session or report you open from a link, a notification or the palette is shown even beyond. With a thousand merge requests, switching Review stage went from up to 0.8 s to about 0.1 s, opening a report from 1.5 s to 0.35 s, and redrawing the session list from 0.4 s to 0.07 s.
- **The server answers faster on large instances.** Database queries are compiled once and reused: the session list is served in half the time.
- **Local repository sessions show their branches.** Each folder line shows start → working branch (`main → feature/x`), recorded when the session runs there — switching branches in the folder afterwards does not change what a past session shows. Before it runs, the line shows the folder's current branch and, in italics, the working branch to be created. Click a branch name to copy it.
- **Verifiers: the checkout consent of an "in place" repository is ticked by default.** *I allow checking out into this directory* starts ticked when you add a repository or switch it to *in place*; untick it to refuse. A line already saved in place without the consent stays unticked.
- **Verifiers "in place": a submodule pointer already staged no longer blocks the run.** Like an unstaged one, the submodule is put on the recorded commit for the run, then back where it was — and the staged pointer goes back into the index.
- **Validation chain: a repository outside the session is taken as is.** A repository that a verifier of the chain covers but that is not part of the session (a test repository, a neighbouring library) is no longer put on its default branch: it is read where it is — in the *in place* directory, or your local clone, on its current branch and commit, uncommitted changes included, or else in Mergerie's clone at its current commit — with no fetch, no checkout and nothing put back. The log and the report say what was seen. The session's repositories are still verified on the base then the branch.
- **Local repository sessions: the chain's fixes come down into your folder.** What the validation chain fixes is pushed from Mergerie's clone, then fast-forwarded into your folder when it is safe — no pass running, the folder on the session's branch, no modified tracked file, no local commit. Otherwise the card says a fix is waiting, and *Get them* brings it once the folder is ready, or says why not. No more `git pull` by hand.
- **Local repository sessions: the validation session no longer looks like a coding session of its own.** It is left out of the *Coding* list and its count unless you open it from its local session, Supervision shows its chain on the local session's line, and its card says what it is, without *Run*, follow-up or convergence.

### Fixed
- **Review: the AI reads the merge request's code.** The review agent worked in the shared clone, which could be on another branch (the default one, or the last coding session's): opening a file for context, it could read another version than the diff and report a gap that only existed there. It now works in a copy of the repository set on the reviewed commit, removed at the end of the run — the shared clone and the sessions working in it are never moved.
- **Validation chain: three diagnosis rounds at most for the whole chain.** Each verifier still gets two, but when one verifier's fix breaks another and so on, the chain now stops on *your turn* after three rounds in total instead of up to two per verifier. *Run again* gives the rounds back; *Fix with the agent* is never capped.
- **A follow-up that only asks a question no longer fails a single-agent local session.** When one agent works across several folders and a follow-up changes none of them, the session now stays done with the agent's answer, instead of turning red with “No folder was modified”. A first pass that changes nothing is still reported.
- **Git → Local repository: "Discard changes" on a submodule now really discards them.** What changed inside it — a new commit, edited files, untracked files — is set aside in the submodule's own stash (nothing is erased) and the submodule goes back to the commit the repository records; "Restore" brings everything back.
- **Git timeline: picking the branch to take changes from no longer closes the popup.** Clicking a branch in the list of *Take changes from a branch…* closed the whole popup when the list hung over the timeline.
- **Coding on a local repository: the validation chain shows in the frieze.** With a chain chosen, the card's frieze now lists its steps (each verifier on the base then the branch, its diagnosis, the tests step, *validated*), "to come" until something is pushed. With several folders, a verifier's steps go in the frieze of the folders whose repository it covers.
- **A verification no longer stays "running" when nothing runs it any more.** Removing the validation chain from a session (or a verifier from it) stops what it had started and the chain launches nothing more — for a local repository session too, whose validation session follows at once. A verification cancelled while queued is concluded instead of staying queued forever, a restart concludes queued ones as well, and the Live no longer shows as running a verification whose job is over.

## [4.2.0] - 2026-12-13

### Added
- **Validation chain: fix with the agent when the branch stays red.** When a verifier is red on the branch and the chain stops, the session card and its timeline offer *Fix with the agent*: the session that wrote the code takes the failure and fixes its branch, even past the two diagnosis rounds, and the chain reruns the branch once the fix is pushed. If the agent pushes nothing — the tests pass on its side, or the cause was outside the code — the branch is rerun once on the same commits and the chain moves on when it is green. When nothing changed since the failure, *Run again* now says *Rerun unchanged* and *Fix with the agent* comes first. The agent now gets the verifier's commands in order with their exit codes and the failing one's output, and each diagnosis or fix round shows on the timeline and the card whether it pushed a commit. *Fix with the agent* first shows the prompt it will send, so you can read it and add your own guidance before starting.
- **Validation chain: update a branch that is behind its base, then rerun.** When the base passes and the branch does not, the fix is often already on the base. When the chain stops, Mergerie checks whether the branch is behind; if so, the card and the timeline offer *Update with main (N commits) and rerun*. A clean merge is pushed by Mergerie without AI and without force; on conflicts, the session that wrote the code resolves them and Mergerie pushes. The chain then reruns the branch, and the card shows the pushed commit.
- **Verifications: run again without rerunning what passed.** Each command of a verifier has a *Don't rerun* box. The report of a red or errored verification offers *Run again* — a ticked command that passed in the previous run is taken over instead of run again, as long as the commits did not move — and *Run everything again*. What was taken over is marked in the report, the log and the published comment. Off by default: the working folder is fresh on every run, so a command that prepares the next ones must keep running.
- **Agents: an overview above a domain agent's workflows.** The *Workflows* tab of a domain agent's knowledge now opens on a system-architecture view: every component of the subject — screens, routes, jobs, tables, third-party services — drawn once, in lanes by layer (Screens, API, Async, Data, External), each tied to a line of code that Mergerie reopens. Pick a workflow and its path lights up across them, steps numbered in their real order, dashed where it goes through a queue; the other workflows stay as faint lines. Click a number for the same detail as in the state diagram (explanation, rules, code), click a component for its role, its code and the workflows that go through it. Maps drawn before this version still get an overview, with components derived from the paths of the files their steps cite (shown dashed). The state diagrams stay below, and the HTML export carries the overview too.
- **Reviews: give a 👍 on the forge from the report.** In the report header, a 👍 button shows how many thumbs-up the merge request holds on GitLab or GitHub and whether yours is among them (hover to see who). One click gives yours — a GitLab award emoji, a `+1` reaction on the GitHub pull request — a second takes it back. What the button shows is what the forge returns; if the forge refuses, the button goes back to what it was and a message says why. The count on the card follows. Only read when the report opens, never for the whole list.
- **Settings → General → Menus: rename a menu.** Click a menu's name, type yours, press Enter: the left bar shows it, it survives a reload, reordering and a language switch (a name you chose is not translated); emptied, the menu takes back its own name. "Restore the original menus" also restores the names. Remembered in this browser, like the order.
- **Live: the agents' open space.** *Featured* now shows one row of two cards, and the lower half of its zone is an open space with one desk per agent session, seen from behind its screen, named after its repository — or, outside a repository, after its folder (its name only, never its path), with a folder icon. Explorations and free questions have their own desks: an exploration reads through a file tree with a stack of papers beside it, a free question thinks with its chin in its hand under a thought bubble (named *question*, never its text), and both show a lit bulb once they have answered. Hovering a session in *Agents at work* frames its desk in the open space, and hovering a desk frames its line — the same session, seen from its log and from its gesture. What each one does is its session's state, nothing else: it types while code scrolls on its screen, raises its hand while it waits for an answer or for its plan to be approved, has a coffee once its work is pushed and waits for review, raises both arms under confetti when its merge request is merged, sits head in hands under a blinking red lamp when it fails, and leaves an empty chair when its session is over. Each desk is named by its repository (never a person, never the instructions); a line underneath counts every session, even when the room only has space for four or six desks. With nothing since yesterday, the office is dark, at night. When merge requests move, their cards take the top half of the zone in place of *Featured* — more compact, so three or four fit even on an 800-pixel-high screen (the step as a badge when space is short), the others counted — and the open space keeps the bottom half, fully lit. A merge request opened by an agent session carries an *agent* mark, and that session's desk lights up from the floor and plays the same step: settling in front of the diff when opened, reading under a magnifier during review, its score in large (green from 7, amber below), confetti when merged; hovering its name shows the merge request. A colleague's merge request has its card, never a desk. What moves comes first, then what waits for someone. Windows follow the time of day; the animation pauses when Live is closed and stays still under reduced motion.
- **Live: the waiting queue shows urgency, and a zone going live is noticed from afar.** In *To handle*, each merge request's age is grey under two days, amber from two to five, red beyond. A zone that switches to live pulses its border twice and lights its title, so the change is seen from across the room — not when the screen opens.
- **Live: the repositories of the week as an aquarium.** Each repository is a fish that really swims, drawn in a canvas, and every detail of it is a figure: its size is the week's activity; how lively and how far it swims says how recent its last activity is; its colour the health of the main branch (green when the last verification passes; pale, red fins and a little lower when it breaks); a small school following it its open merge requests — it scatters when the shark passes; bubbles rising more or less often its merges of the week; and a shark circling it a merge request in conflict — a dark shark with a red eye, larger than the fish it threatens and outlined so it stands out on dark or light water, which charges at it every ten seconds or so while the fish jumps aside; the threatened fish also glows red and its name turns red with a single *⚠ 1 MR in conflict* badge, readable from across the room — and the shark swims off once the conflict is resolved. Each fish's shape and pattern come from the repository's name, so it is the same fish every day; its name follows it, and it stops while you read its details. The replay makes fish react: a leap and a string of bubbles for a merge, a small fish arriving from the edge for an opened MR, a red shiver for a failure. A repository that changes rank swims to its new place. Around them, scenery only: light following the time of day, moving rays and reflections, swaying seaweed, coral, an anemone, a jellyfish, a crab, distant fish, drifting particles, and now and then a turtle or a ray. An *i* in the corner explains how to read it (hover or keyboard focus). Deep sea in the dark theme, lagoon in the light one; the animation pauses when the Live screen is closed or hidden, and stays still under reduced motion. When agents start working, the aquarium stays in the background of their zone, dimmed and without any text, under the agent cards, which keep their solid background.
- **AI Dev: how full the agent's context is.** Each project line (and each folder of a local repo coding session) shows the size of its agent session's context at the last turn, against the model's limit — `context 142k / 200k` — amber past 70 %, red past 90 %, so you know when a long-running session is worth compacting. With Claude it is read from the agent's own stream; with Copilot, from its session log. When the agent does not tell, no gauge is shown rather than a guess. The measure stays on your machine, with the session it belongs to.
- **AI Dev: resume a session after its merge request was merged.** When a merged MR needs another pass — QA feedback, something missed — **Resume after merge** on the session card continues the *same* agent session, which remembers what it wrote, on a new working branch created from the branch the MR was merged into, up to date. You pick the branch name (`ai/x-2` is suggested) and, on a multi-repository session, which merged projects to resume; then push and open the new MR as usual. The merged MR stays on the project line as *previous MR*. A branch name already taken on the remote is refused before anything changes, and when this machine has no agent session to resume, the form says so: a fresh one starts with the transcript of the passes.
- **AI Dev: the ticket's comments in a follow-up.** A coding session opened from a Jira ticket offers that ticket's comments in its follow-up forms (also the branch's or MR's ticket): the ticked comment is written into the follow-up as text you can edit or add to before sending, and its screenshots are attached to the follow-up. The ticket is read once, on the first click. When the session knows no ticket (an older one, a branch without a key), a small field takes the ticket key, and the session remembers it for the next follow-ups.
- **Live: a quiz about your repositories, for the time the agents work.** It sits in the right half of the top band, next to yesterday's replay (or the running verifications), always in view, one question after another — the band grows a little to make room, and nothing else is cut. Six kinds: the missing step of a workflow, which file a piece of code lives in (or which repository a file lives in), which workflow a rule belongs to, putting four steps back in order, the file the most merge requests touched in the last 30 days, and who calls whom (true or false). Each question counts down for 30 seconds and then shows its answer by itself, with what proves it — the code line, the domain agent that mapped it, the librarian's service map — so a screen nobody touches still teaches something; click an answer if you like, your streak stays in your browser. Nothing is made up: every answer is a fact Mergerie already holds — workflow steps whose proof was reopened in the code, files recorded in merge requests, arrows of the service map — and every wrong option is a real step, file or workflow. No AI call, no call to Jira, no person's name.
- **AI Dev: pick the Jira ticket's comments to give the agent.** A session opened from a ticket (*Fetch*, *Have the AI code* or local repo coding) shows **Add comments** with the ticket's comment count. It lists them in full with their author and date — a long one folds and unfolds, a screenshot shows as a thumbnail — filterable, and the ones you tick are written into the request, in a block right after the ticket's content — unticking removes them. Ticking a comment also ticks the screenshots it shows, so they are attached to the session. Until now only the title, the description and the `#tech` comment reached the agent; that one stays included, shown ticked and greyed. No extra call to Jira: the comments come with the ticket.
- **Agents: a domain agent draws its subject's workflows as state diagrams.** When you create a domain agent, a box (ticked by default) asks the cartographer for more than the map: every end-to-end flow of the subject — what triggers it, its business steps, its decisions with their exact condition, its loops, what goes through the job queue, and how it can end (success, failure, cancelled, waiting for you). It works in three passes — inventory, reading the actual code of each flow, then reopening every proof to correct itself — and quotes the code line behind each step; Mergerie then reopens every quoted line under the clone, and a step no proof holds is outlined so you read it with caution. In the **Knowledge** window, **Workflows** shows one clean diagram per flow, with only titles on the boxes and short conditions on the arrows; click a box for its explanation, rules and code lines. The map belongs to its knowledge version: an update keeps drawing it and waits for your validation like the rest, a hand edit keeps it, and the team's shared data repository carries it. An existing agent gets one with **Draw the workflows**.
- **Agents: export a domain agent's workflows as one HTML page to hand to someone else.** In the *Workflows* view of the **Knowledge** window, **Export as HTML** downloads a single file that opens in any browser without Mergerie or a network, keeps your theme and language, does not name Mergerie anywhere, and stays navigable: the same workflow buttons, diagrams and bubbles on click.
- **Reviews: a merged merge request says which release it is in.** Next to *merged*, `in v4.1.0` names the first tag that contains it (its date on hover), and `not tagged yet` says it is in its target branch but no tag contains it yet. The Jira ticket's *In Mergerie* section says the same per merge request, with one line for the whole ticket (“2 merged MRs, all in a tag: v4.1.0”). Read from the repository's clone at each discovery, with no call to the forge; when Mergerie cannot tell — no clone, a commit rewritten by a rebase — nothing shows.
- **Git → Local repository: a file's history covers every branch.** It lists the commits that touched the file on all local and remote branches and tags, not only the current branch; a commit that is not on the current branch says so (“not on main”). A search field filters its commits by subject, author or SHA, and in the Files tab the history list is taller.
- **Git → Local repository: the history says where each commit is.** In the branch history and in a file's history, every commit shows the branches (local, and remote ones with no local copy) and the tags that contain it — three of each on the line, the rest behind a “+N” whose bubble names them, the branch whose tip it is in bold — and the commit's detail gives the full lists, so you can tell at a glance whether a change made it into `develop` or into `v1.4`. Before, a commit only showed the branches and tags placed exactly on it, so most showed none.
- **Live: a control-room screen that is never empty.** The antenna button in the header opens it over the application, in full screen (Esc closes it; `#/live` opens it directly, to bookmark on a team screen), and its dot lights up whenever a job runs or waits. Leave it open on a second monitor and it switches on its own, zone by zone: agents at work with the last lines of their log, merge requests on the move, verifications and the feed of the last ten minutes when something runs; when nothing does, the replay of the last active day, a map of the followed repositories named in full, a rotating *Featured* card (the week in numbers, best score, the merge request to rework, tickets delivered, a closed ticket whose merge request is still open, figures from Stats) and the countdowns of what comes next. No switch to flip, no person's name, no cost, no call to Jira; *reduce motion* turns the animation off.
- **AI Dev: add a validation chain to a session that is already pushed.** A coding session whose code is pushed without a chain — after a convergence, typically — shows **Add a validation** on its card. The session window opens on the chain: pick the verifiers and, if you want, the tests to write with their expected scenario. **Save** keeps the chain without starting it (**Continue** on the card starts it later); **Save and start the chain** starts it right away, and the session carries on through validation, tests and *Validated*.
- **AI Dev: one agent for every repository of a session.** A new box in the session window, shown from two repositories on: a single agent works in all of them at once, each in its own subfolder, so it can fix an internal library and come back to the project that uses it — the round trip a migration needs. At the end each changed repository gets its own commit, push and merge request; a repository it did not need to touch is marked *unchanged*, without error. Plan, questions, follow-ups and convergence go through that same agent. Also for out-of-repository sessions, folder by folder.
- **Live: the merge requests to handle, always on screen.** Under the right column, on both faces, a *To handle* block counts the open merge requests nobody has handled yet and lists the five oldest, with their repository, draft or conflict marks, last score and an age that ticks by the second. One entering the queue lights up, one handled fades out.

### Changed
- **Validation chain: a card that says what matters first.** The chain block on a session card now opens with one sentence on what is running or what is waiting for you, next to a single highlighted action. Below it come one line per verifier, a *To do* box for what needs your review in the tests (each with its diff), the written files marked new, modified or deleted, and a folded *History* of past diagnoses, fixes and base updates. Past diagnoses no longer sit next to the current state.
- **Live: yesterday's replay shows what each event is.** Each dot of the replay frieze now carries the icon of its kind — opened, merged or closed merge request, review, verification, agent session — grey until the playhead reaches it, then in its colour.
- **Reviews: "Done" is now personal.** Marking a merge request done only takes it out of your own queue: with a shared data repository, it no longer disappears from your colleagues' *To review* or *Reviewed*, and each of you marks it done — or puts it back — on your own. The review, its score and a request to review again still travel to everyone. A "done" sent by a colleague still on an earlier version is read as reviewed (or to review), never as done here.
- **Live: the repository map moves with what happened.** While the replay plays, each repository it passes ripples, shows a *+1* and receives a spark along its link. Under each name the week's figures take turns (open MRs, merges, reviews, AI sessions, average score). Hovering a repository lights it up — its fish glows, the others dim — and opens its bubble with its last merge, score and verification; nothing opens by itself. A ring around each circle shows what its activity is made of, and a repository that changes rank glides to its new place instead of jumping.
- **AI Dev: a session over several repositories shows each repository's full name.** The folded card cut long names after 220 pixels with an ellipsis; the name column now takes the width of the longest one (wrapping when the card is too narrow), and the phases line up across rows.
- **Git → Local repository: *Update from origin* moves to the repository header.** It was only in the Timeline tab, yet the branches and tags it removes from here matter to every tab; it now sits next to Pull and Push, greyed out when the folder has no `origin` remote.
- **Live: the live side tells more.** An agent shows its step and an estimated end from the usual duration of the same kind of job (“longer than usual” past it); a running verification shows its previous verdicts as dots and a bar towards its usual duration; a merge request on the move shows its review scores as a small curve and how long it has been at its step; the feed gets a per-minute pulse and today's merges, reviews and checks, which tick up as events land. Every element opens its bubble too, and a hovered zone is no longer redrawn under the mouse.
- **Live: hover anything for the detail.** A circle of the repository map breaks down its activity and explains how to read the map (size, colour, halo); replay points, chart columns, rings and bars, tiles, appointments and ribbon merges each open a bubble with their figures and where they come from. The screen waits while a bubble is open.
- **Live: *Featured* and *Coming up* fill their space.** *Featured* is now a mosaic of four tiles — the week's merges, reviews and AI sessions each with a trend against the week before and a seven-day curve, rings for scores, chips for tickets. *Coming up* puts the next appointment in the spotlight with a to-the-second countdown, draws the next seven days as a timeline, and now also lists scheduled pipelines and todos falling due (a personal todo shows its priority, never its title).
- **Live: the top band no longer loops on the replay.** In standby it now plays the last active day once, then animated Stats charts in turn — reviews per week, the average-score curve, the merge request funnel, green-rate rings, the spread of scores, cycle time and score per repository — before the replay comes back.
- **Live: a session over several repositories shows each one, and what comes next.** Its agent tile has one line per repository — current phase and for how long, done, failed, or *waiting · #2 · around 14:32* — instead of a single merged progress, the convergence ring names the repository it follows, and the estimated end counts the repositories (a four-repository session is no longer “longer than usual” for nothing). A new *Up next* block, under the right column on both faces, lists the repositories waiting their turn with a countdown, then the jobs still queued. Out-of-repository sessions get the same lines, per folder.
- **Live: agents and standby show their progress as it happens.** A coding agent's tile ticks off its session's steps one by one and, while it converges, draws a ring with one slot per allowed review, coloured by its score against the target; the newest log line types itself out; a passed verification draws its check mark. In standby, bars under the band and *Featured* fill with the time left before the next scene or page, and two new scenes join the rotation: the week hour by hour as a grid of dots, and the week's circuit (opened MRs → reviews → verifications → merges) with sparks flowing faster where more went through.
- **Git → Verifier: a preparation reads as one table.** Its verifiers used to appear twice — the configured list, then the last run — centred, with buttons floating after each name. The card now shows the repositories as chips and one row per verifier: rank, name, last verdict and a single action aligned on the right (`Run` / `Run again` for a step to pick up, otherwise `Run alone`). Previous runs keep the same layout.
- **Git → Local repository → Changes: `Commit` commits exactly the ticked files.** It used to commit whatever was staged, so ticking files did nothing until `Stage` was clicked, and a file staged earlier went along unseen. The ticked files now go in as they are on disk; anything staged but not ticked stays staged, out of the commit. The line under the message says how many files will go.
- **Git → Local repository → History: every commit says whether it is pushed, and the full SHA shows.** Each line now carries **pushed** (a remote branch contains it) or **not pushed** — only the second existed, and only against the branch's upstream, so a branch never pushed showed nothing. Opening a commit shows its full SHA, copied in one click. A commit's tags show on its line and in its detail, with a label icon, apart from the branches.
- **AI Dev: `…then converge` can be ticked on a coding session that has already run.** Editing a session after its first run used to hide the box; it now shows and saves it, and the next full `Start` codes, pushes, opens the merge request and converges — as long as the session has not converged yet (after that, `Converge` on the card).
- **AI Dev: in a session over several repositories, each repository is a block you can tell apart.** Unfolded, the blocks used to blend into one another; each now carries an accent bar on its left, a firmer border and space around it, and the repository name reads as its title. The block now also holds what belongs to that repository — a follow-up saved for it, its questions, its plan — so a saved follow-up no longer floats between two repositories. Same for the folders of an out-of-repository session. The repository the agent is working on stands out from the others: tinted, ringed in the accent colour, its side bar wider and pulsing (still when motion is reduced).
- **Dark theme by default.** A browser that has never chosen a theme opens in dark, whatever the system says; Light and Auto (follows the system) stay one click away in Settings → General. A choice already made is kept.
- **Settings → Merge Request: each prompt template lists its own variables under its field.** One shared line used to list five placeholders, two of them not filled by most templates, and left out `{project}`, `{title}`, `{description}`, `{lines_file}`, `{out_file}` and `{report}`. The header tagline now reads *From ticket to verified MR — plan, code, review, tests.*
- **An empty prompt template now always means the shipped default**, in the interface language, and the empty field shows that text greyed out. Emptying the review or explanation template used to send the AI an empty instruction. **Restore the default**, under each template, copies the shipped text into the field to start from.

### Removed
- **AI Dev: the *with / without / only ticket briefs* chips.** Ticket analysis sessions are always listed with the others; their *Brief PROJ-123* tag still opens the ticket.
- **AI Dev: exporting a local repository session as a bash script.** The download icon on the card, its window (convergence, blank script, yolo mode) and the scripts it produced are gone, run history and `--resume` included. A session runs from Mergerie only.
- **The "Edit prompt" template** (Settings → Merge Request, and repository groups). Nothing read it: asking the AI to change a report reuses the review template. Editing it had no effect.

### Fixed
- **Validation chain: the timeline no longer stays orange once the branch is green.** A diagnosis that blamed the base or the environment kept the Validation step on *your turn*, with a *Continue* button, even after the chain was validated.
- **Pipelines: "Disabled" in Launch… shows its "Restore" button at once**, without having to select the node again; and the merge request list of Launch… now includes merge requests that appeared since it was first opened.
- **Live aquarium: no two repositories share the same fish.** A fish's shape and pattern come from its repository's name, and two names often landed on the same one; when they do, the second repository (in name order) now takes the next free design, so every fish on screen is different — and stays the same from day to day as long as the repositories shown do not change.
- **AI Dev → Free question: a question cut off by a server stop no longer stays *running…* forever.** On restart it now goes back to an error state that says the server stopped, from which it can be run again — like coding sessions already did — and the same goes for the folder of an out-of-repo session that was being worked on. A **follow-up** cut off that way — on a free question, an exploration, a coding or out-of-repo session, or the one project or folder it targeted — is put back as the pending follow-up, ready to *Send*, instead of being lost (a draft written since is never overwritten). The interrupted job of a free question can also be run again from the log panel (*Run again*), which sends the follow-up, not the original question.
- **Live aquarium: the fish no longer vanish after a refresh.** Each time the data was refreshed, the aquarium showed a blown-up corner of itself — fish out of view, huge bubbles, names floating alone — until the window was resized. It now redraws at its real size, each fish where it was swimming.
- **Live fits any screen.** On a 1280 × 800 screen the Live view scrolled, cut the *Featured* tiles and hid upcoming items under *To handle*. The top band now follows the screen height, the blocks below take exactly what is left, tiles keep the essentials when short, *What's next* drops the extra appointments then the timeline before *To handle* gives up its most recent rows (counted in “+ N more”), and the quiz tightens instead of being cut — checked from 1280 × 800 to 2560 × 1440. The replay caption has its own line instead of being truncated, its dots spread over three rows, the upcoming timeline no longer squeezes its dots onto the day names, and the tile charts fill their tiles.
- **Live quiz: “Where does this code live?” no longer asks about a common word.** A single lowercase word now needs eight letters and must not be a stock term (`pending`, `status`, `handler`…); compound names (`validerPanier`, `createPool`) still qualify.
- **AI Dev: skills ticked on an out-of-repository session reach the agent.** The list was shown and could be ticked, but the session was created without them; they now open its request, as on a repository.
- **AI Dev: a ticked skill works whatever the agent's CLI and whichever repository it works in.** `/name` is written only where it is loaded — Claude Code, in the repository that holds the skill, or any skill from your home. Elsewhere (Copilot, Codex, Gemini, the second repository of a multi-repository session, a local folder) the skill's text is copied into the request, so the agent still follows it instead of reading a command it does not know.
- **AI Dev: subagents are no longer offered as boxes in the session window.** Ticking one sent nothing; type `@name` in the request to call one (the autocompletion lists them), or declare them on an agent profile.
- **Validation chain: every directory with uncommitted changes is named at the first refusal.** An *in place* verifier, or a local clone the chain puts in position, used to stop the chain on the first directory with uncommitted changes; cleaning it and running again only revealed the next one. The chain now checks the directories of all its verifiers before launching anything and refuses once with the full list, one repository per line (a missing local clone or a checkout not allowed is listed too). A single verification over several *in place* directories does the same, and none of them is touched before the refusal.
- **Git timeline: tags close together no longer overlap.** In the branch explorer and the local repository's Timeline, two tags set a few hours apart drew their diamonds and names on top of each other. The diamonds now move apart, the names stack on two levels (most recent first) and one that still has no room shows on hover.
- **AI Dev: a session over several repositories announces its convergence while its repositories are folded.** With *…then converge* ticked, the folded card only showed the current phase (*Code & push*) and a grey dot; each repository line now reads *then Convergence* (and *→ Validated* with a validation chain), as the unfolded lines do.
- **Git → Local repository → Timeline, and the branch explorer, open in seconds on a repository with many branches.** Every branch was compared with every other one, and every tag looked up, by a separate git command — nine minutes on a repository of 175 branches; the commit graph is now read once (under five seconds there). On a branch whose history crosses another one's through criss-cross merges, the inferred origin can change: it now counts exactly the commits the branch has of its own.
- **AI Dev: removing a repository from a coding session no longer leaves its "N open merge requests on this repository" line behind.** The grey line under the repositories was only refreshed on a field change; it now follows every row added, removed or cleared.
- **AI Dev: when a follow-up fails on one repository, `Continue` replays that follow-up, not the initial request.** It used to code the failed repository again from the session's original prompt, and the follow-up's instruction was lost. The failed follow-up is now kept on its repository, whose line also offers `Replay the follow-up` (instruction on hover). Out-of-repository sessions: `Continue` replays a folder's failed follow-up the same way.

## [4.1.0] - 2026-12-06

### Added

- **Git → Local repository → Files: find a file like in IntelliJ.** The field above the tree now matches the typed letters in order, not necessarily side by side — `packj` finds `package.json` — and lists the most relevant files first: consecutive letters, word starts and the file name count more than a match spread across folders; with a `/`, the whole path is searched. The found letters are marked.
- **Git → Local repository: search the content of every file.** A new **Search** tab looks for a text in all the files of the open repository, tracked and new, with match case, whole word, regular expression and a file filter (`*.js`, `src/`, `!test/`). Found lines are grouped by file with the match highlighted; a line opens the file at that spot, and from there in the Files tab. Each open repository keeps its own search.
- **Git → Local repository → Timeline: the branch explorer's gestures on a branch.** A branch's popup can now **bring in the changes of another branch** — checked first without touching anything, then a merge commit made here and not pushed, or, on a conflict, switch to the branch and merge it in the repository screen — and **delete the branch**, here and on origin first, with how many of its commits are on no other branch and the command that recreates it.
- **Git → Local repository: several repositories open side by side, and over any screen.** Each open repository gets its own tab — **Open a repository** adds one, a click switches, and each one keeps its view (open pane, ticked files, commit message in progress). Tabs show the branch and badges for files in progress, conflicts or a stopped operation, and commits not pushed, refreshed every 30 s while visible; the list is remembered, with no limit. A new **⎇** button in the header (with the total of files in progress, red on a conflict), **Ctrl+Shift+G** or the palette open the same repositories in a window over whatever screen you are on — the same area, not a copy — and Esc brings you back where you were.
- **Git → Verifier: Check out a preparation in your local clones.** Each preparation card gets a **Check out** button that does what Navigation does, on the preparation's refs: every repository is put on its branch or tag in your local clone (found by its `origin` remote in the declared local directories) and stays there — a tag as a detached HEAD. Uncommitted changes are kept and listed, a repository with no local clone or a missing ref is a failed row of the summary shown on the card, and the others still go.
- **Git → Tags by period: Prepare a verification from the table.** Next to *Verify these tags*, a new button turns the visible rows into a verification preparation you keep: Git → Verifier opens with the preparation named after the period and the table's repositories ticked at the top, each on its tag (hidden rows stay out, the most recent tag when a repository has several, and the modal says so) — only the verifiers are left to pick.
- **Coding and local repo coding: the approved plan can be read again at any time.** In a *plan first* session, once a plan is approved, an **Approved plan** button on the project or folder line opens the plan the AI carried out, even after many follow-ups; the iteration list marks it *approved*, with its approval date, and colleagues sharing the session see it too.
- **Local repo coding script: every run is recorded and can be resumed, on this machine or another one.** Each run of an exported script gets its own folder under `RUNS_DIR` (`.runs` next to the script): its state, a journal of every request sent to the agent and every final reply, each call's full output, the review reports and a handoff note — no absolute path of the machine and secrets masked, so the folder can be pushed to a shared repository. `--list` shows the runs with their status, step and merge request, `--show <run>` prints the journal, and `--resume <run>` goes on from where it stopped (after a Ctrl-C or an error) without redoing the branch, the agent's pass, the commit, the push or the merge request — resuming the agent's own session when it is on this machine (Claude, Copilot), otherwise starting a new one with the handoff note. A finished run resumed does nothing. `--runs-readme` describes the folder and the journal.
- **Local repo coding script: the agent sees the whole workspace.** With Claude or Copilot, the exported script passes `--add-dir @WORKSPACE@`, replaced at launch by `WORKSPACE_DIR`, so a request touching a neighbouring folder no longer runs into the agent's sandbox. `@WORKSPACE@` can be used in `AGENT_ARGS` and `REVIEW_ARGS` like `@FOLDER@`; with `WORKSPACE_DIR` empty, the `--add-dir` goes away with it.
- **Git → Local repository → Timeline: the branch explorer's timeline on your own folder, with its tags.** A new tab between Stash and History draws the local and origin branches (merged by name) and each tag on the branch it was created on. **New tag** creates a lightweight or annotated tag on a branch or commit — also from a branch bar, on its tip — and pushes it to origin unless unticked; a click on a tag deletes it, on origin first (a forge protecting it refuses, and it stays). **Update from origin** fetches with prune and prune-tags, naming beforehand the never-pushed local tags it would remove.
- **AI Dev → local repo coding: a validation chain.** It was only offered for repository sessions. With a branch set, a local repo session now chooses one too — the same verifiers in order, diagnosis skill and tests to write — and auto-push is forced, since the chain verifies the pushed branch. At the end of a pass, a **validation session** appears in Coding (“Validation · <label>”) on the recognised repositories of the pushed folders (through their `origin` remote) at the pushed SHA, and the usual chain runs there: base, branch, diagnosis, tests written, MR ready. A folder whose remote is not a registered repository stays out, with the reason in the log; later passes make it follow the new SHA. The local card shows the chain's state and opens the validation session, which leads back; fixes and tests land on the remote branch from Mergerie's clone, so a `git pull` brings them into your folder. Deleting the local session removes its validation session.
- **AI Dev → Pipelines: draw your own sequence of operations, run it, follow it.** A new **Pipelines** sub-tab, for when the sequence you want is not the one a session runs. You place **nodes** on a canvas and link them with arrows: a trigger (Manual with its own form, Schedule, Event, Ticket), operations Mergerie already knows (Coding — new session or follow-up —, Review, Convergence, Verification, Diagnosis, Tests, Agent, Git, Merge request, Jira, Output) and control nodes (Condition, Approval, For each). An arrow leaves an **outcome** of a node — `done`, `failure`, `green`, `branch broken`, `yes` / `no`… —, an arrow that goes back is a **loop** that carries a number (`↺ ×3`, 1 to 20) and can go somewhere else once exhausted, and a node reads what an upstream node returned with `{{node.output}}` in its prompt, text or branch name. Nodes sit on a grid and arrows route themselves; **Tidy** lines everything up from left to right. Every palette item has a **`?`** card — what it does, when to use it and when not, what it needs, what it returns, each outcome and what happens with no arrow, what it writes elsewhere — with **Add to the canvas** and **Insert the typical setup**. A badly set node gets a red dot and the pipeline is saved as a draft that cannot run. **Run…** shows the trigger's form, what the run will write outside Mergerie, and the canvas — adjustable **for this run only**, or saved back into the pipeline or as a new one (`Shift`+click runs at once). A run is the same drawing, live — opened at 100 % on the node that waits for you or is running, and following the run from node to node until you pan or zoom yourself (`Fit` still fits the whole drawing): each node with its state, duration, outputs, job log and a link to its usual object — the session in AI Dev, the report in Reviews, the verification —, which carries a `pipeline · <name>` badge back to the run. A run never stops silently: an agent question, a plan to approve, an approval, a broken base, a merge conflict, an exhausted loop or a failure with no arrow puts it under **Your turn** — at the top of the tab, in Supervision, in the menu badge and in a desktop notification — where you answer in place, **replay** the node, **skip** it, **grant one more pass**, **edit what follows** or **run again with changes**. A pipeline that starts by itself is armed from its row and has guard rails: runs per day (20) and at the same time (1, the next event waits or is ignored), never on an event it produced itself, a cap of 100 node passes per run, a schedule slot missed by more than ten minutes is lost rather than caught up, and **Writes allowed** must be ticked on the trigger before it may publish a review, comment, mark ready or merge a merge request, move or comment a Jira ticket, tag or merge branches, run a saved git command — or push to a branch at all (Coding, Convergence, Tests, Diagnosis), since under an Event trigger that branch may be a colleague's. In a prompt, text written by others — a report, a ticket's summary and content, the title of the merge request an Event trigger passes on — goes in marked as data, never as an instruction; only what you type in the form of a manual run is taken as yours. A saved git command runs like the Git → Commands screen: in your local clone, with your own git credentials (never the forge token), 60 seconds at most. **Simulate** says what each node would do without running anything, and saving announces the Jira calls a run will make (two to read a ticket or change its status, one to comment). Three templates to duplicate — **Ticket → MR ready**, **New MR → review + verification**, **Nightly release** —, the last 20 saved versions under **History**, and JSON **Export** / **Import** to hand a pipeline to a colleague (pipelines stay on this workstation; repositories, verifiers and agent profiles not found on the importing machine are listed to pick again). Nothing existing changes: the session window, its validation chain, Supervision, verification preparations and recurring sessions work as before. Not there yet: nodes declared by a plugin, out-of-repo coding, reviewing a branch that has no merge request. The demo shows three pipelines and a run in each state.
- **Pipelines: the tests of a merge request someone else made.** The **Tests** and **Diagnosis** nodes work without a Coding node upstream. Start a pipeline from a merge request, or from repositories with a branch each, and go straight to Verification → Tests → Verification of the tests → Merge request “ready”: the node opens a session itself on the received branches, with no coding pass, and the pipeline delivers the **test merge request** for code you did not write, following the “expected” text you give. As soon as a separate test repository is set (the verifier's, otherwise the shared setting), the developer's branches are left untouched — Tests only writes in the test repository, and Diagnosis reports the cause without fixing it (outcome **branch at fault**): its pass runs with the read-only agent permissions, and a commit the agent would make anyway is undone before anything can push it. With no test repository set, the tests and the fix are committed and pushed to the received branches.

- **Git → Branch explorer: a timeline above the table.** One bar per branch, from its creation (its first own commit, still found once the branch is merged) to its merge or its last commit — active, merged, or idle for more than 90 days; a long-lived branch merged now and then (`develop` into `main`) keeps its real start and shows its last merge as a notch —, the default branch on top carrying the tags, each with a dotted line across the whole timeline, and the other branches by last commit, most recent first. Choose **1, 3, 6 or 12 months** (6 by default, remembered); hover a bar for its dates, author and merge request; click a bar or a tag for a popup that shows its row in the table or **deletes** it — through the usual preview, a confirmation and the Actions job, restorable from History, never for a protected ref. A branch's popup can also **bring in the changes of another branch** (align a feature branch with `main`): **Check** replays the merge without touching anything and lists the files that would conflict; with no conflict, **Bring in** merges and pushes; with conflicts, **Open in Git → Merge** takes you there with everything filled in, to resolve them by hand. The search field filters the timeline too, and past fifteen branches the rest unfolds on demand. The demo spreads its branches and tags over the year.

- **AI Dev → local repo coding: “Plan first” too.** The box was only offered for repository coding; a session on local folders now offers it as well. Each folder's first pass reads and returns a plan without writing anything (no branch is created yet); the folder's line says *plan to approve* and offers **Read the plan**, a remark, **Regenerate the plan with my feedback** and **Approve and code**, which resumes that folder's session to carry it out — then commit, push and merge request as usual when a branch is set. A waiting plan puts a to-do in Notes, like a question. On both flavours, the **workflow strip** now starts with a **Plan** step: yours while the plan waits (its button reads **Read the plan**), done once approved, with coding after it. With several repositories or folders there is one plan each, approved one by one, and that button now also unfolds the card's lines — the plan forms, like the question forms, sat hidden behind “Show the N projects”. The demo shows a local session waiting on its plan.
- **Git → Local repository: a git client on one of your local projects.** A new sub-tab in the *Act* family. Pick a local directory and a project; the header shows the current branch and switches to another one from a searchable list — local branches, then remote ones not yet checked out, created locally on the fly — carrying uncommitted changes along as `git switch` does (git refuses if one would be overwritten). A **full screen** button spreads the whole area over the window (Esc leaves it). **Files** shows the repository tree as it is on disk, each file and folder with its git status, a filter, and for a file its content highlighted as in the merge request viewer — on disk, or on another branch without checking it out — or its history. **Changes** lists the files changed since the last commit, grouped by kind (in conflict, modified, added, renamed, deleted, new and never tracked) with their `+/−` lines, and each file's diff. Tick one or more files to **stage**, **unstage**, **stash** them or **discard their changes** (a tracked file goes back to the last commit, a never-tracked one is deleted); write the message and **commit** (Ctrl+Enter); **push** (the remote branch is created on the first push) and **pull** (fast-forward only). **Merge…** brings another branch into the current one. **Conflicts are resolved in a three-pane tool, the IntelliJ way**: a click on a file in conflict opens it full screen — your version on the left, theirs on the right, the *Result* in the middle, starting from the common ancestor and editable with the keyboard; every change is coloured (changed, added, deleted, in conflict), linked to its place in the result, and carries its arrows to take it (» / «) or ignore it (×); taking both sides of a conflict puts both in; non-conflicting changes are applied when the tool opens; F7 jumps between changes, Ctrl+Z undoes, whitespace can be ignored, and a whole side can be kept in one click (*Mine* / *Theirs* right from the list too, after a confirmation). While a merge, rebase, cherry-pick, revert or stash is stopped on conflicts — started here or in a terminal —, a banner counts what is left and offers to **finish** or **abort** it. **Stash**: stash everything, with or without new files, read a stash file by file, apply it, apply and drop it, delete it — a stash that conflicts stays applied with its conflicts to resolve, and aborting undoes only what it touched. **History**: the branch's commits with “not pushed” marked, a search by message or author, **a file's history** (the commits that touched it, renames followed; what each changed, the file as it was, the gap with your version, and getting that version back), each commit's diff, and four actions — check it out (detached HEAD, with a banner back to your branch), branch from it, revert it, or reset the branch to it (changes kept staged, or thrown away after a second confirmation). Discarding files and resetting the branch first make a **backup** outside the repository: the toast restores it, and a *Backups* banner keeps the last ten per project — refused if a file has been edited since, so new work is never overwritten. Git runs with your own credentials, never the forge token, and the repository's hooks are not run. Hovering any button says what it does and the exact git command it will run, with the ticked files, the SHA, the branch or the message you typed. In the demo, `boutique-api` has a real working copy to try it on, and `boutique-web` is stopped in the middle of a merge on two conflicts.

### Changed

- **Git: the sub-tabs fit on one line.** Shorter names — *Branch explorer* is now **Explorer**, *Git commands* **Commands**, *Tags by period* **Tags** — and *Local repository* and *Find a ref* on two lines keep the three families side by side on an ordinary screen.
- **What is running, from any screen: the activity icon replaces the work-session timer at the top right.** It spins and shows how many sessions are running (the *Running* section of Supervision); at rest it is grey and still. A click opens a panel listing each running session with its current step, its projects and for how long — a row opens its card — with a reminder of what waits for you and a link to Supervision.
- **AI Dev → Supervision: local repo sessions too.** Supervision only listed repository sessions: a session on local folders waiting on a plan, or with a folder in error, showed up nowhere — not in *Your turn*, not in the menu badge. They now appear under the same rules, tagged *local repo*, with their strip folder by folder: a plan or a question waiting, a folder in error named with its error (even while another folder waits for its plan), saved and not started (with **Start** and **Edit**), running, done. A row opens the session's card in Local repo coding, and the orange badge counts them.
- **A UI and UX pass across the screens.** The collapsed side menu shows both badges of an entry, the alert at the bottom right, and collapses by itself under 1,100 px again, where « Collapse » now expands it. « Collapse » no longer slides under the footer in demo mode. The journal filter's magnifier no longer covers the text, and a job that had already finished when the page opened stays folded in the footer (an error still shows). Coverage reads « cov. 83.4 % » in the app's language. Every card dates the same way, day and time with the full year, the relative date on hover. Text, radius, layers, breakpoints and colours all come from the design tokens, and `npm run check` now refuses a hard-coded value. Native drop-downs and searchable combos share one look. Four low-contrast labels pass, 29 search fields gained an accessible name, small targets grew (footer buttons, check boxes, the split-button arrow). Statistics folds the repositories without activity under one line, Settings → General moves the menu order to the end, Git → Actions moves the bulk deletion of merged branches below the form, in red. On a phone, no core screen scrolls sideways any more.
- **Reviews: a merge request card reads in three lines.** The state (the only filled chip, the verification verdict, the buttons), then the alerts in red only (failed CI, conflict, stale report), then everything else as grey text — reviewers, ticket, batch, pipeline, coverage — still clickable where it led somewhere.
- **Git: the ten sub-tabs in three families** — Act, Find, Check.
- **Settings: a grouped menu on the left** (Connection, Code and review, The tool, Integrations, Advanced) that stays in view while scrolling; forms take the reading width, number fields stay narrow.
- **Agents: one primary button per screen.** « Ask » is neutral on each card and turns primary only on the card you point at.

### Fixed

- **Git → Local repository → History: long commit messages no longer spill over the commit panel.** A long subject now ends with an ellipsis inside its row.
- **Git timelines: a popup near the bottom of the screen no longer hides its buttons under the footer.** The popup of a branch or a tag opens above it when there is no room below, in the branch explorer and in Local repository.
- **Back after opening a note no longer lands on the note again.** Opening a note by its address reads it twice; when the slower read finished after you had pressed Back, it put the note's address back on top of the report you returned to, and the next Back took you to Notes. Opening a session had the same flaw.
- **Coding: changing a project's starting branch now rebuilds its working branch from it.** After a first run, a new starting branch only changed what the run compared against: the working branch, built on the old base, was picked up as it was, and the run could fail. The next run now recreates the branch from the new starting branch and force-pushes it (`--force-with-lease`); **Run** on that project warns that the commits made on the old base will be replaced. A merge request already open towards the old starting branch now targets the new one after the push that follows (GitLab and GitHub); a refusal from the forge is said in the job log.
- **Coding: a project in error no longer looks like it is still running.** A project whose last pass failed but that had a commit from an earlier pass showed its strip half done, drawn like a step in progress; it now shows its failure and its reason, and **Continue** re-runs the projects in error only — no longer every project when all of them had a commit.
- **Coding and local repo coding: a follow-up for each project while another one works, sent now or saved for later.** In a session over several repositories or folders, a follow-up for one project could not be written while another was working (local repo) or could only be sent at once (repositories). Each project's line now keeps **Send a follow-up** — **Prepare a follow-up** on the one that is working —, which is queued right after the current work or **saved**: it then waits under the line, with Edit, Delete and Send, optionally ticked to go out by itself when the work in progress finishes, and the card offers **Send saved follow-ups (N)**, one job per project. A follow-up sent to one project with its own text no longer empties the follow-up prepared on the card. The demo shows a saved follow-up on a folder.
- **Local repo coding: a failed follow-up can be replayed.** When a follow-up failed in a folder (the agent did its pass, then the push was refused), its text was lost — the session's draft is emptied when it starts — and the folder in error no longer offered a follow-up at all: `Continue` and `Re-run failed projects` redo the original task. The folder now keeps the failed follow-up's instruction: its line offers **Replay the follow-up**, in that folder only, and keeps **Send a follow-up**, prefilled with it. The demo shows a session whose follow-up failed on a push.
- **Git → Branch explorer: each tag sits on the branch it was created on in the timeline.** Every tag was drawn on the default branch row, which also holds the commits of merged branches: a release tag set on `release/2.4` showed on `main`. A tag now goes to the branch whose own line (first-parent history) carries its commit — the default branch when it was set there — and falls back to the default branch when that row is not shown.
- **Local repo coding: the log no longer says *finished* while the convergence runs.** The job was marked finished as soon as the folders were coded, before the merge request, the convergence and the validation chain that run in the same job: the log header said *finished* while the convergence commands kept scrolling. It is finished once they are.
- **Local repo coding: a folder relaunched with nothing new to commit keeps its push, merge request and convergence on its timeline.** After editing the session (its commit message, say) and running it again, a folder an earlier run had pushed showed *nothing to commit* and lost every step after coding. They stay when that earlier run had opened the merge request.
- **AI Dev: editing a session's projects no longer resets the ones already done.** Adding or removing a repository or folder recreated every line: the projects already coded went back to *to run*, without their commit, merge request or agent session. Only the added or removed ones change now, and the list of projects cannot be changed while a job runs on the session (the prompt still can; a running job finishes with the old one).
- **AI Dev: relaunching a project whose approved plan failed while coding codes it again with that plan.** A `git checkout` refused or an agent unavailable after **Approve and code** left the folder (or repository) in error, and **Run** / **Continue** planned it again from scratch — a new plan to approve. It is now coded with the plan already approved; the others are planned as before.
- **AI Dev: “since …” keeps counting on the cards.** The Coding and Local repo coding cards are only redrawn when a state changes, so a step running for an hour still read “running · for 1 min”. The elapsed time now updates in place, and a plan waiting for approval shows how long it has been waiting.
- **AI Dev → local repo coding: an approved folder gets its merge request without waiting for the others.** With *Plan first* on several folders, a folder whose plan you approved was coded, committed and pushed, but its merge request (and convergence) only came once every other folder had approved its plan too: its line said *done* while its strip stayed on “Code, push & MR”, as if still running. The merge request now opens as soon as the folder is pushed, the same after answering an agent's questions; approving the next folder does not reopen or reconverge the first.
- **AI Dev: a session over several repositories or folders no longer works on the others' share.** Each repository or folder has its own pass, but they all received the same request without being told which part was theirs: reading one folder's plan, you found steps for the other folders, and a coding pass could write in a neighbouring folder. Each pass's prompt now names its repository or folder and lists the others as handled by their own passes — nothing to write there, nothing to plan for them, only what it depends on to point out —, for every pass (plan, revision, approval, coding, follow-up, answers, convergence) and in the exported script, where the list follows the folders written at its top. Out of repo in yolo mode, the agent may still write outside its folder, except in the session's other folders; a single-folder session is unchanged.
- **Settings → Shared data: the attach preview names every family.** Repository groups and technical briefs (with their versions) were counted under raw translation keys — `datasync.apercu.repo_group`, `datasync.apercu.ticket_spec`, `datasync.apercu.ticket_spec_version` — instead of a label. They now read *repository groups* and *technical briefs and their versions*, in French and in English.

## [4.0.0] - 2026-11-29

### Added

- **AI Dev: a validation chain after a coding session.** The session window's new **Validation chain** ticks verifiers in the order they run. When the session (or its convergence) ends, each one runs on the session's **base**, then — green — on its **branch**, one after the other, with **two attempts per side**. Red twice on the base: that verifier stops and waits for you — a notification and a todo say *your turn* — while the next ones go on; red twice on the branch, same. **Run again** on the card replays only what is not green; a pushed fix (follow-up or push) replays every verifier's branch, not the base. Any verifier can be chosen, even one that does not cover the session's repositories — the test repository's, typically: those repositories are put on the base or the branch in your local clone for its run. The same verifier never runs twice at once: started elsewhere, it waits for its turn. The card shows each verifier's base and branch, and the attempt in progress.
- **AI Dev: the validation chain diagnoses a broken branch.** When a verifier is red twice on the branch, the coding session that wrote the code is resumed with the verifier's test repository mounted read-only, the failure and its log, and says why: the branch (it fixes it, commits, pushes, and the chain replays every verifier's branch), the base, the environment or a flaky scenario (it changes nothing, the chain stops on *your turn* and the card shows the cause and its proof). It follows a diagnosis skill from the test repository, picked under the chain, or analyses the test repository directly when there is none. Two rounds at most per verifier.
- **AI Dev: the validation chain ends with tests written where they live, and proved by the chain itself.** Under the chain, **Write the tests at the end of the chain** opens an **Expected scenario** box: what to add as tests — the journey, the data, the expected result. The agent reads it at that step only, never while coding, reviewing, converging or diagnosing; a Jira ticket can write it with `&&? …` lines, like `&&>` writes the request (the `#tech` comment wins), and those lines never reach any agent's context nor the exported script. Once the chain is green, the session that wrote the code writes the tests — in the session's repositories (committed and pushed: the open MR updates with a separate commit, shown as “test commit not reviewed” until a review covers it) or in a separate test repository, by a **fresh agent pass that runs in place, in your local clone of that repository** — the one your in-place verifiers run. Before it, the local clones of the session's repositories are put on their feature branch: the pass gets no diff, only those branches and their paths with the expected scenario, and reads the feature's code itself (Claude gets those folders opened, another agent their paths). It writes on a **branch named after the session**, and Mergerie pushes it with a **draft merge request**; every clone then goes back where it was — even after a restart mid-pass —, a clone with uncommitted work or without a local clone stops on *your turn*, and two tickets run in parallel each get their own branch and merge request, written one after the other. Then **every verifier of the chain runs again**, branch side only, with its unchanged commands: their verdict is what validates. The tests of one repository run one at a time: when another ticket is already running them on the same test repository, its verification waits in the queue and says so, and one started by hand meanwhile is refused. Green: the test merge request goes from draft to ready. Red: both passes fix — the session its tests or its code, the test repository its tests —, twice at most, then it is your turn and the test merge request stays a draft. It can also cite existing tests instead: each path is checked on disk, and the task is “covered by an existing test” (in the test repository, on its branch's commit). The card shows, per repository, what was added and modified, a “with the tests” column in the verifiers grid, what you asked next to what was written, an amber label for a changed existing test or for code touched at that step, and the test merge request with its state (draft, ready). **For a chain already set up:** its box stays ticked, but its scenario verifier and scenario skill are ignored — the agent finds the skills itself, the whole chain runs again instead of one scenario alone, the tests go to the test repository through a draft merge request, and `MERGERIE_SCENARIO` is now always empty.
- **Coding: “…then converge” is kept on the session.** The box of the new session dialog used to count only at the moment of creating and starting. It is now saved with the session: editing a session that has not run yet shows it ticked or not and can change it, and its first **Start** — from its card, the cockpit or Start my day — codes, pushes, opens the merge request and converges; a later re-run stays a plain re-run. Start my day copies it from the model session along with the validation chain, and the strip shows the review passes still to come.
- **Supervision, Coding and Local repo coding: every step of a session, and where it is.** Each Supervision row — and each session card in Coding and Local repo coding — now shows the whole workflow as a pipeline — a rail with one node per phase, solid up to where the session is, dashed for what comes: code & push with its merge request link, convergence with its latest score, the target and the curve of the scores (5.1 → 6.4 → 7.2, target 8) and the pass (pass 3/3), validation as a grid of verifiers named even before they run (base, branch and diagnosis columns, each cell an icon that opens its report), coverage test, validated. A running phase has a spinning arc, a phase waiting for you breathes, and the active one says how long it has been running or waiting (“for 14 min”), with Continue right below it. Each phase expands on click, one at a time, into a timeline of its steps (“Initial review”, “Pass 1 · fix”…): coding, push, the convergence loop (first review with its score, then fix and review for each pass), each verifier of the validation chain on the base then the branch (with its diagnosis), the coverage scenario written, pushed and run in the test repository, then validated — each marked done, running, queued, your turn, failed or to come, passes that only happen if the score stays low drawn dashed. The strip turns vertical when narrow, its animations do not restart at every refresh and stop with reduce motion, and Supervision no longer rewrites itself when nothing changed. On the Coding and Local repo coding cards the strip follows the run live too — re-read every 3 seconds while a step is running or queued, no page reload needed. A session over several repositories (or folders) gets one whole strip per repository, its validation included — each verifier in the repositories it covers, the scenario and “validated” in all — inside that repository's line on a card, with a one-line-per-repository overview while the lines are folded. A verification opens from its step. A question asked during a convergence fix keeps the steps that follow it. On the Coding card, the validation chain block is folded under Details. A convergence loop cut by a server stop no longer stays “running” forever: it is stopped at restart, at the step where it was. When the workflow stops on a step, **Continue** starts it again from there — coding again for the projects that failed, push, convergence resumed without recoding, the validation chain run again (or started if it never did); a question shows **Answer to continue** and opens the session instead. On a local repo session the strip follows each folder — coding, commit, push, merge request (skipped with its reason when the folder's remote is unknown), convergence —, and **Continue** codes the failed folders again or resumes through Converge.
- **Settings → Verifiers: the test repository, set once for every verifier.** A new **Test repository** field (a searchable list) says where the agent writes the tests that do not live in the project (on a branch pushed with a draft merge request) — a verifier can override it for itself, under Advanced in its form. Empty, the tests go into the session's repositories; a test repository that is one of the session's repositories is simply treated as such.
- **Supervision: today's sessions on one screen, and “Start my day”.** A new **Supervision** sub-tab, last in Dev AI — with an orange badge on the Dev AI menu counting what waits for you, from any screen, and leading there — lists what waits for you (a question, a plan to approve, a stopped validation chain with its reason, a session in error), what is running (with the job's last line) and what finished in the last day, refreshed every three seconds, each row showing its chain and opening its session. **Start my day** prepares one coding session per ticket — typed, or ticked in **My tickets** —, its repositories, branches and request read from the ticket's `&&repo:branch<base` and `&&>` lines or typed in the window when the ticket names none (the starting branch list opens on “(repository default)”, so a branch picked by mistake can be undone) — the window shows the ticket itself (description, technical comment, comments) and offers the repositories its text names —, its validation chain copied from a model session; each ticket then has **Start**, **Save without starting** and **Edit**, so tickets start one by one (or all at once). Saved sessions wait under **Ready to start** in Supervision, and every row can be **deleted along with the other sessions of its ticket**. One Jira call per ticket, when preparing, said before the click.
- **Local repo coding: a follow-up for one folder only.** On a session with several folders, each processed folder now has its own **Send a follow-up**, like a project of a coding session: the follow-up resumes that folder's agent session and the others do not work again — a remark about one repository no longer costs an agent pass in every folder, nor sends the agent back over work you did not want touched. A follow-up sent from **AI output** opened on a folder now goes to that folder only; the card's follow-up still goes to all of them. Each processed folder also has **View diff**, like a coding project: everything the session changed in that folder from its first pass to its last, in the same diff view, read from the tracking repository kept outside your folder.
- **Reviews: post the merge request link on its Jira ticket.** The ⋯ menu of a merge request card (and of its report) offers **Post the MR link on PROJ-42**: the link goes into a single comment per ticket — each other merge request of the same ticket posted later rewrites that same comment with every link, one “opened” or “merged” entry each — and the entry disappears once posted. When a posted merge request is merged, its entry turns “merged”, whether or not **Tell Jira when a merge request is merged** is ticked.
- **Jira → Plans: order a batch of tickets.** Pick an epic (its tickets load, ticked) or a list of keys, Confluence pages, repositories each on its branch, a documentation complement and attachments; **Prepare the prompt** reads Jira in one search per hundred tickets (comments optional, one call each, off by default) and shows the final prompt, which you can edit — that exact text is what runs. The analysis runs in the background as an exploration, may ask you questions answered right on the plan, and returns the **order of work** as a table (#, ticket, summary and status from Jira, why at this place) with tickets to create slotted in — tickets already done in Jira stay out of the order (listed apart, their dependencies satisfied) and tickets in progress come first —, a detailed **functional specification** of the batch built from everything provided (goal and scope, actors, journeys, numbered business rules tied to tickets, states, data, edge cases, acceptance criteria per ticket, open points and assumptions), the **missing details per ticket** — each publishable as a Jira comment after previewing the exact text, publishing again updating the same comment, separate from the technical brief — and the **tickets to create** (copy button). Plans are edited and re-run as versions, adjusted by follow-ups, brought up to date with **Re-read Jira and Confluence** (the tickets and pages re-read and compared — a ticket's status, summary, description, comments; a page's text and title —, nothing sent to the AI when nothing changed, otherwise a new version listing the changes, earlier follow-ups kept), exported to Markdown, Word or PDF, and stay on this workstation. Inputs, prompt and result are three tabs at the top of the plan, one visible at a time: opening an analysed plan shows its result without scrolling, and the repositories it reads are listed first.
- **Local repo coding: one branch per folder in the exported script.** The folders don't all share a working branch or a starting branch: an entry of `FOLDERS` (or a `--folder` option) can now carry its own, with the same syntax as a session's request — `'optim:feature/x<develop'`, `'optim:feature/x'` or `'optim<develop'` —, winning over `BRANCH` and `BASE_BRANCH`, which keep applying to the other folders. The recap shows each folder's branch, and each one's merge request targets its own starting branch.
- **Local repo coding: the exported script, easier to run.** Command-line options win over the variables written at the top, so a script is reused without editing it — `--prompt-file` (or standard input), `--branch`, `--base`, `--message`, `--title`, `--ticket`, `--folder`, `--no-push`, `--no-mr`, the convergence threshold and cap… — with `--help` listing them and the current values, and `--env-example` printing a `.env` ready to fill. Before the agent starts, the script recaps what is about to happen and checks what would make it fail late (agent, git and curl present, folders without changes in progress, starting branch, reachable remote, forge token accepted), asks for confirmation at a terminal (`--yes` to skip) and stops there with `--dry-run`. The run reads as numbered steps with durations, in colour at a terminal only, is copied to a dated log, and ends with a per-folder summary — branch, commits, merge request link, final score, reports folder, duration. Ctrl-C puts the folder in progress back on its branch when it can, then says where the run stopped. The top of the file now keeps what changes from run to run (folders by name, agent, request, git, ticket), the agent arguments, Jira, forge and log settings moved below.
- **Local repo coding: export the script with the convergence loop.** The card's download icon now opens a modal with three boxes: **with convergence**, **blank script** and **yolo mode** (ticked when the machine runs in yolo; unticked, the agent gets the secure mode's options — it edits the working folder without asking, without `--dangerously-skip-permissions` — and the machine's setting is left unchanged). A blank script is a template — request, base branch, working branch, commit message and merge request title left empty, the script refusing to start until the request, commit message and title are filled in (empty branches keep their usual meaning). With convergence, the same script is followed by the convergence loop: in each folder the agent reviews the full diff read-only and scores it out of 10, then, below the threshold, fixes, commits, pushes and reviews again — until the threshold, a score that drops or stalls, or the cap. Threshold, cap, optional check commands and the review and fix instructions (your templates) sit at the top of the file; the review instructions come right after the request. Each pass's report is kept in a folder of its own run — the folder's `.git/converge/<branch>-<date>/`, or `REPORTS_DIR` when set — its path printed as it comes out, and the end lists every report with its score; a new run overwrites nothing. Both scripts also set `BASE_BRANCH` (the branch to start from and to target, prefilled with the one a run recorded; empty = each folder's current branch) and `MR_TITLE` next to the branch and commit message, each variable commented, no hard-coded path of the exporting machine (the folders are written from their common parent `WORKSPACE_DIR`, the agent sandbox uses the launching machine's `TMPDIR`, an approved check command allowed by its absolute path — `/Users/…/.nvm/…/bin/npm ci` — is allowed by its name, `npm ci`), the `*.domain` entries of `no_proxy` (the form most companies write, which curl ignores) turned into `.domain` at start, with `NO_PROXY_GITLAB=1` to add an internal GitLab's host, a `.env` next to the script read at start to set `WORKSPACE_DIR`, `AGENT_BIN`, `TMPDIR`, URLs and tokens (the environment wins over it; its values are never passed to the agent but `TMPDIR`), the agent command and its arguments right after the folders, so branches and merge request can be renamed by editing one line. They now stop before touching anything when a folder has changes in progress, listing them; a file never committed does not count, nor what `.gitignore` names, even a file committed in the past: they stay where they are, out of the commit. Once done, success or failure, each folder is put back on the branch it was on (`RESTORE_BRANCH=0` leaves it on the working branch). `COMMIT=0` only makes the changes: they stay uncommitted on the working branch, with no push, merge request or convergence. Both scripts also take an optional Jira ticket key (`JIRA_TICKET`, with `JIRA_URL`, `JIRA_EMAIL` and `JIRA_TECH_MARKER` at the top): the Jira token is asked at start, and the ticket's title, description and first `#tech` comment are put before the request in the coding prompt — as in a session opened from the ticket — and added to every convergence review; a ticket that cannot be read never stops the script, it just goes on without it. The commit always carries `COMMIT_MESSAGE`, even when the agent commits by itself (its commits are folded into one), and a folder where the agent produced no commit is no longer pushed nor turned into a merge request of the base branch's own commits.
- **Settings → Plugins: a setting that looks like a secret but stays out of the vault is flagged.** The vault encrypts every secret a plugin stores as such, third-party plugins included. A plugin setting named like a token, password or key that the plugin does not declare secret is kept in clear; its card now says which one, so you know before typing a credential into it.
- **AI Dev: recurring coding and exploration sessions.** A **Repeat** block in the session form — every day, chosen weekdays or monthly, at a time, with shortcuts (weekdays 7 am, Mondays 9 am, 1st of the month) and the next run shown live — turns the form into a template listed under the new **AI Dev → Recurring** tab. Each due time creates a fresh session that starts by itself: a coding one on its own dated branch (`ai/deps-2026-11-23`), hence its own MR; an exploration with its own report. A due time is skipped while the previous session is still running, and optionally when no commit landed on the base branch since last time; the last N sessions are kept (never one with an open MR). Templates can be paused, resumed, run now, edited and deleted; any coding or exploration card can be made recurring with ↻, and sessions born from a template carry a ↻ badge back to it. Templates belong to the workstation, like scheduled launches. Weekly agent schedules accept several days too.
- **Git → Tags by period: hide columns before copying.** The crossed eye in a column header takes it off the screen and out of the copy — the message or the time you do not want in Teams. The choice survives a new search; “Show all” brings rows and columns back.
- **Jira → Stats: the filters offer everything Jira declares.** The sprints, projects, types, priorities, labels, components, versions and epics you can tick no longer come from the hundred most recently updated tickets: they are read from Jira itself — every sprint of the project's boards (active, upcoming and the two hundred most recent closed ones), the project's components and unarchived versions, all labels and priorities — so a value no recent ticket carries can still be filtered on. Reporter and assignee offer the assignable people. Each catalogue is cached for thirty minutes. In My tickets, the sprint list is completed the same way.

- **Settings → Security: a vault for the tokens, and two-factor authentication.** Turned on with a master password (typed twice), the vault encrypts the GitLab, GitHub, Jira and Confluence tokens and every plugin secret, and removes them from the database in plain text — down to the bytes of the file, so a backup or a copied data folder no longer gives them away. Mergerie then opens on a sign-in page at every start; the API stays closed and nothing runs in the background (refreshes, Jira watch, schedules, shared-data sync, plugins) until the password is entered. Two-factor authentication adds a six-digit code from an authenticator app, set up with a QR code. The same tab changes the master password, locks Mergerie on demand, and turns the vault off, putting the tokens back in plain text. Password forgotten or phone lost: the sign-in page offers to start over without the tokens, after typing “je confirme” / “I confirm” — the encrypted tokens are destroyed, the vault and 2FA are turned off, and Mergerie opens on Settings to enter them again; the rest of the data is untouched.
- **Open the code: the report leads to the code.** In the full-screen explorer, every `file:line` of the review report that names a file of the merge request is a link, and so is the bullet of the finding carrying it: a click opens the file on the right, selects it in the tree — its folders unfolded, its row in the middle — and centres the cited line. A bare file name is enough when it names only one file; a path outside the merge request stays plain text.
- **Plugins can keep their desktop notification settings at home.** A notification kind declared with `own: true` (`ctx.notify.registerKind`) no longer gets a box in Settings → Notifications: the plugin shows it in its own settings, on the same per-browser preference. Kinds declared without it are listed as before. The Kibana plugin uses it: its alert and suggestion notifications are now set in its Teams pane.
- **Git → Verifier: verification preparations run in sequence.** A new Git sub-tab. `Prepare a verification` takes a name — the list is sorted by it, since a preparation is meant to be run again — and picks repositories, each on a branch or a tag, and one or more verifiers in the order they will run; `Create` adds it to the list. Each verifier on the card has its own `Run` button to run it alone, outside the sequence. `Run all` runs the verifiers one after the other in the background — each an ordinary verification with its report, in the log — and the card shows each verdict as it lands. A red or an error stops the sequence: the remaining verifiers are marked *not run*, each with a button to run it alone, and the one that failed carries `Run again`. A verifier runs on the repositories it covers; the preparation's other repositories are put on their ref in your local clone for its run (found in the declared local directories), then put back. The last run stays on the card, earlier ones in a collapsible history. Preparations stay on your machine. The demo carries one.
- **Plugins can ask the AI agent (`ctx.agent`, `agent` permission).** A plugin asks one question of the agent set in Settings (Claude, Copilot…) and gets the text back: read-only, in an empty folder deleted after the call, with no repository. What the plugin quotes from elsewhere — pasted logs, typed text — is tagged as untrusted data by the core. The call counts in the daily budget and the telemetry under the plugin's name; with no agent on the machine, the answer says it is simulated. Plugin SDK: `createTestContext({ ask })` gives a test its answers.
- **Out-of-repo sessions: export as a bash script.** A download icon on the card gives a standalone `<label>.sh` that replays the session without the tool: in each folder, the branch, the session's agent with the same prompt (standing instructions included), then commit, push and merge request (GitLab or GitHub, from the folder's remote). The folders and the request sit at the top of the file, ready to edit; tokens are read from `GITLAB_TOKEN` / `GITHUB_TOKEN` or asked at start, hidden, and an HTTPS push asks for its login through git. Nothing secret is written in it, and it does not name the tool. Works with macOS's bash 3.2.
- **Out-of-repo sessions: commit, push and convergence at hand.** The `Auto-push`, `Create the merge request` and `…then converge` boxes are now visible as soon as you create an out-of-repo coding session, no longer hidden until a branch is typed: ticking one proposes `ai/<label>` as the branch (editable), and a box ticked with no branch is refused under the field instead of being silently dropped. The card of an out-of-repo session with a branch gets **`Converge`**, like a repository session: the same dialog (threshold, passes), the folders not yet coded are coded, those committed without a push are pushed, then each folder's merge request opens and converges. The session defaults from Settings (push, convergence) no longer tick these boxes out of repository.
- **Review context: the ticket's `#tech` comment comes along.** When a merge request's Jira ticket is fetched for the review, the first comment starting with `#tech` — the technical note the team leaves where the product owner does not write — joins the summary and description under a "Technical note" heading; the other comments stay out. The marker is set in Settings → Jira (empty: `#tech`), compared without case or spaces, so a `#tech` Jira turned into a heading still counts. No extra Jira call: the comments come with the ticket.
- **Follow-up fixes: whether a green report held.** On the card of a merged merge request, and in its report header, `touched up by !230 · 3 d · 23 lines` when another merge request merged within the next 30 days (adjustable) rewrote code it had introduced — `git blame` on the removed lines of the second one's diff, a git fact and never a verdict; `reverted by !230 · 1 d` for a revert, `touched up by a1b2c3d · hotfix without MR` for a direct commit on the target, the mirror `touches up !214 (8.4/10)` on the follow-up's card. The panel gives the line ranges per file to check by hand, the signals (revert, rewritten lines, a `!214` reference, a linked Bug ticket), what qualifies the follow-up as a bug (revert, Bug ticket, `fix:` commit, a human confirmation) or leaves it undecided, and two gestures: `Not a fix` (the link becomes `followed by !230`, out of the figure) and `Mark as a fix` — a recorded fact with its author, never rewritten by a later round, shared with the team. Stats gets a **Follow-up fixes** card: a header sentence with its window and its floor nature, the **Score against follow-up** table per score band (merged, touched up, qualified bug, share, median delay, median lines — every merged merge request of the period counts, and the card says how many still have their window open, so the share is a floor that can only rise), the same per repository, and the period's follow-ups fastest first; never a column per author. The analysis runs in batches at each discovery, and the card says how many merged merge requests still await theirs, since a merge request not yet read counts in the denominator with no follow-up known. Computed at discovery, once per merged merge request, on the local clone: no AI call, no extra forge call. Four team settings under Settings → Merge Request → Discovery (switch, window, minimum lines, cap per round); the commits of merged merge requests are kept the window plus seven days for it. The demo carries three.
- **Review card: the test coverage the pipeline declares.** Next to the forge CI badge, the percentage GitLab read on the job (`coverage:` in `.gitlab-ci.yml`) — the whole suite's, not this diff's, and the hover says so. Nothing is shown while the pipeline runs, when it declares none, or on GitHub, which publishes no coverage.

- **Session dialog: name the repositories in the request — or write the whole session in the Jira ticket.** Picking repositories was one combo per row, forty names, three times a day. In the request, `&&pricing` (four letters at least) adds the repository whose name contains "pricing" as you type, `&&pricing:feature/x` also sets its working branch, `&&pricing:feature/x<develop` creates it from `develop` and `&&pricing<develop` sets the starting branch alone; `&&*:feature/x<develop` does the same on every repository of the session, rows added afterwards included, a repository's own token taking precedence. One repository matches → the row appears at once; several → the autocompletion menu offers them and `Enter` decides, never two repositories on a vague name. The token is the selection: deleting it removes the row unless its branch was typed by hand, and the request is sent without it — a request made only of tokens is refused under the field. Written in a Jira ticket — its description or its `#tech` comment, as plain text or inline code so Jira's editor leaves them alone —, the same tokens set the session's repositories when it is opened from the ticket (**Let the AI code it**) or when the ticket is fetched in the dialog (**Fetch**), each on the token's branch or the ticket's `feature/KEY-…`: a coding session starts from the ticket without picking anything. A repository named twice keeps the last branch written — the `#tech` comment wins over the description, what you type over both. A token that sets nothing (no repository, several, under four characters) is flagged in orange under the rows instead of being silently ignored, and an ⓘ bubble next to **Projects and branches** lists the whole syntax with an example. The ticket can write the request too: each line starting with `&&>` becomes a line of it (a list works, `&&> - …`), filling the request after the ticket's context — which no longer repeats those lines — so a session opened from a ticket holding `&&api-core:feature/PROJ-12<develop` and `&&> Add the quote endpoint` only needs reading over and launching; the `#tech` comment's request wins over the description's, one typed in the dialog over both, and local repo coding opened from a ticket gets it as well. Coding and exploration alike (no starting branch in exploration).

### Changed

- **AI Dev: the validation chain reads as one block in the session window.** Its verifiers sit in their own framed list, with the diagnosis skill and “Write the tests at the end of the chain” inside the same frame, so they no longer run on into the session's own boxes (review, converge, auto-push).
- **AI Dev: the commit message is no longer hidden under Advanced.** In the coding session window it now sits with the git decisions, right after Auto-push, open from the start.
- **A verifier no longer runs twice at once.** Two verifications of the same verifier — two merge requests verified on arrival, a session's validation chain and a preparation — used to run side by side when they touched different repositories, and a verifier's commands often start an environment of their own (ports, database, containers). The second now waits for the first in the queue.
- **Jira is no longer moved to another status on a merge.** The Jira box of the merge window used to move the ticket to the next state and add a comment; it now only posts the merge request's link, in the ticket's single Mergerie comment (see *Post the merge request link*). The ticket's status is decided in Jira.
- **Dev IA: “Out-of-repo coding” is now “Local repo coding”** (« Codage sur dépôt local »), and the Jira ticket button “Code outside a repo” becomes “Code on a local repo” — the name says what you pick, a folder on your machine.
- **In-place verification: a submodule on another commit no longer blocks the run.** When the only change in the working directory is a submodule pointing at a commit other than the one the repository records — you moved it forward without committing the pointer — the run puts it back on the recorded commit, verifies, then returns it to where it was (its branch, or its commit). Nothing is lost: that commit stays in the submodule. A file modified *inside* the submodule, or a pointer already staged, still gets the run refused. `Test the directory` says which submodules will be repointed.
- **In-place verification: a file committed then added to `.gitignore` no longer blocks the run.** Git still tracks it, so its local edits looked like work in progress. The run now sets it aside (a copy in the data folder), checks out the ref, puts your local version back for the tests, and again after returning the directory to its branch. `Test the directory` lists those files.
- **Settings: the sub-tab bar stays under the header while you scroll.** A Settings sub-tab is several screens tall, and switching to another one meant scrolling all the way back up. The bar now sticks under the header, on a full-width background, with the last visited sub-tab still remembered.
- **Session dialog: the working branch is no longer proposed from the request.** It followed the first words typed, rewriting itself under your eyes at every word and ending on four words of a sentence that was never a title. It is now proposed from the session **label** only (`ai/<label>`); without a label the field stays empty, to be written.
- **Stats: four sub-tabs instead of one long page.** Nineteen cards stacked in the order they had been written: a single figure weighed as much as a thirty-row table, and "where does the team stand?" meant scrolling through everything. The screen now opens on **Overview** — six tiles (to review, reviewed, done, average score, share of touched-up merge requests, the period's tokens), each a door to Reviews or to the sub-tab that details it, then the forge's Top 5 and the projects' activity — and splits the rest by the question asked: **Flow** (reviews per week, cycle time, the table per project and its CSV export, dev sessions, Git operations), **Quality** (score distribution and trend, follow-up fixes, green rate per repository, findings that keep coming back) and **Cost** (tokens, the most expensive sessions, reviews and agents, what goes in versus what comes back). The period and repository bar applies to all four; the open sub-tab is remembered like them. Only the sub-tab on screen is computed (`/api/stats?section=`), so changing the period no longer recomputes nineteen blocks; `Refresh` re-reads the open one. Nothing was removed and every card keeps its legend.

### Removed

- **The *Team* tab (“Our morning”).** The page of pending decisions, unanswered questions and failing verifications is gone, along with its menu entry: the same facts are on the Reviews, AI Dev and Supervision cards, where the gestures are. The **Team workstations** list — each author of the data repository, their last sync, *quiet* past N working days — stays in Settings → Shared data, with its setting.

### Fixed

- **Tell Jira when a merge request is merged: also when it is merged from Mergerie.** Only a merge seen by discovery or *Refresh from the forge* commented the ticket; one merged from the merge window was marked closed on the spot and never reached the ticket.
- **Agents: the repository list scrolls again.** In New agent and New domain agent, with many repositories only the first three showed and the list would not scroll; it now scrolls down to the last one.
- **Jira, demo mode: loading an epic's tickets no longer fails** (the demo list was read as an array).
- **Back button after leaving a report.** A background refresh of the open report (the discovery that runs when Reviews opens, the end of a job) wrote the report's address again even when you had already moved on, to Notes for instance: an extra history entry, and Back took you to Notes instead of the report. Only an explicit opening writes the address now.
- **"reportRows is not defined" on a slow load.** The author filter of Reviews rendered as soon as your forge identity came back, sometimes before the reports script had loaded on a loaded machine; it now waits for the page to finish loading.
- **Third-party plugins: a synchronous call no longer fails with "the host did not answer" after a few milliseconds.** The host answers a worker's call in three steps — post the result, raise the flag, wake the worker — and when the worker went back to waiting between the last two, the late wake-up landed on its *next* call, flag down and port empty: the worker took the host for mute and the plugin's activation failed (`db.migrate: the host did not answer`), as seen on a two-core CI runner. The worker now waits out its whole thirty seconds, in slices, before giving up.
- **Code viewer: a pending remark's buttons stay in view.** A draft remark of a full paragraph did not wrap under its line of code, so `Edit` and `Delete`, aligned to the right, went off the panel and had to be fetched with the horizontal scroll. The text now wraps, and `Edit` opens an editor as wide as the one for a new comment instead of a twenty-column textarea to enlarge every time. The amber mark of a pending remark, and the handle to reorder todos, had left with the Jenkins plugin when it was extracted: without that plugin a draft looked like a published comment, and with it the editor shrank to a few words wide. Both are back in the core.
- **Git → Actions: a branch or tag name wraps in the list to delete.** The list is a narrow column and a long name was cut with an ellipsis, which does not tell two sibling branches apart. It now wraps over several lines, in full.

## [3.2.0] - 2026-11-13

### Added

- **Report: one finding at a time in draft.** `Turn into drafts` turned the whole report into inline remarks; keeping one or two of forty meant deleting the rest in the viewer. Each finding now carries a draft button next to *Ask why* and *Fix this*: an inline remark, not sent, to re-read in the viewer — the same rule as the batch, and the toast says why nothing was created when the finding cites a line outside the diff or an identical draft already exists. No button on a finding without a line, or on a resolved one.
- **Session dialog: `Remove all` next to `Add a project`.** Launching an agent whose scope is *all active repositories* opens the dialog with every repository already listed; keeping two of them meant a cross on each of the others. The button empties the list to one blank row, ready to pick, and hides itself when a single row is left.
- **Git palette: `git submodule` is allowed.** `submodule update --init --recursive`, `sync`, `status`, `summary`, `deinit`, `set-branch`, `add` and `set-url` can now be saved in the palette (Settings → Git) and run on your local projects. `foreach`, which runs an arbitrary command, stays refused, and `add` / `set-url` only take an https or ssh address, like `remote`.
- **Verifiers: a command that runs once.** Some commands have no business running in every repository — `docker compose up -d` once the repositories are checked out, `docker compose down` at the end. Each line of a verifier now has a scope: *in each repository* (the default, what every existing line does) or *once*, with the repository whose folder it runs in, picked with search — left empty, the first repository of the verification. The list order is kept and the repositories run inside it: `npm ci` in each, then `compose up` once, then `npm test` in each. A failed *once* line stops everything; a *once* line is skipped when an earlier command already failed, and the log says so; a *once* line pointing at a repository that is not part of the verification is an error with its name, not a guessed folder. The report and the log mark the line and where it ran, the card shows a `1×` badge, where a *once* line runs is part of what you approve, and the line travels with the shared verifier.
- **Settings → Repositories: re-read a local directory.** The projects under a local directory are read from disk, but the panel did not re-read them on its own: a folder deleted by hand stayed listed — and offered by Git → Navigate and by out-of-repo coding — until the tab was changed. A button on each directory re-reads it: a deleted folder disappears, a repository cloned since appears, the count follows, and the project pickers of the other screens re-read too.
- **Git → Tags by period: `Verify these tags`.** The table says what was shipped; the button asks whether it still passes. It opens the *Verify a branch* dialog with the table's repositories ticked, each in *Tag* mode on its tag — hidden rows stay out, as for the copy. The verifier proposed is the one covering most of those repositories; the ones it does not cover are named under the selector rather than silently missing, and a repository with several visible tags gets the most recent one, which the dialog says and which can be changed on its row.
- **Jira → My tickets: a quick status filter above the cards.** One checkbox per status present in the loaded tickets, with its count — *To do 4 · In review 2 · Done 1*. Untick one and its cards leave the list at once, nothing is asked of Jira; the counter and the tab badge follow; *Show all* brings everything back. The choice is remembered. The *Statuses* menu on the right keeps its role: what it unticks is excluded by Jira itself, which changes what is loaded.
- **Verify a branch — or a tag.** In the *Verify a branch* dialog (Git tab, verifier cards), each repository row now has a *Branch / Tag* selector in front of the ref: pick a tag per repository and the verifier checks out the commit each tag points to before running — “does the 3.2.0 shipped on Friday still pass with today's services?”. The report, the morning brief and the comment say it was a tag; the choice is remembered per repository, the last tag and the last branch each on their own side. A red run on a tag offers no *Fix*: a tag does not move.
- **Jira → Stats: the time between two statuses.** Pick a start status and an arrival status — *in progress* to *in production* — and the screen reads each ticket's history: median, mean and 90th percentile in days, by project and by type, with the list of the tickets measured and their two dates. Done tickets are included (a ticket in production is done), the other filters and the date range apply, and nothing is asked of Jira until both statuses are chosen. The choice is remembered.
- **Git: the time next to every date.** Branches and tags in Actions, Navigation, the branch explorer, Find a ref and Tags by period showed the day only; two refs of the same day read the same and the order looked arbitrary. They now show the time too, in the copied table of Tags by period as well.
- **Git → Tags by period: hide a row before copying.** A cross at the end of each row takes it out of the table and of *Copy the table* — a test tag, a hotfix nobody announces — with a line above counting the hidden rows and *Show all* to bring them back. A new search starts afresh.
- **Git → Actions: `Refresh the list`.** The branches and tags of each repository were read once and kept for the whole screen: after *Delete branches*, the deleted ones stayed listed — still ticked — until the page was reloaded, and a branch pushed in the meantime never showed. A button next to *Add a project* re-reads the forge, keeping the chosen repositories and whatever is still ticked and still exists; and the list re-reads itself when a git operation finishes, so what you just deleted leaves it on its own.

### Fixed

- **Notes → Pages: titles are shown in full.** A long title was cut with an ellipsis in the page list, so two pages starting the same way could not be told apart. The title now wraps onto several lines, with the whole width of the row to itself — the date and the sub-page count sit on a line below — and a word longer than the column breaks rather than making it scroll.
- **The librarian no longer recreates its sub-pages when it runs again.** Edit the session it produced, adjust the request, run it again: the general page was updated, but each repository's sub-page came back as a new page next to the previous one. Two causes: a title the agent writes a little differently from one run to the next (`API-Core` for `api-core`, quotes, an accent), and a fresh session that cannot know which titles it gave last time. Each sub-page now carries the title the agent gave it on its first run, as a key that never changes: the next run finds the page by that key, so a sub-page **renamed by hand** — *api-core* become *Payment service* — stays the same page under its new name instead of coming back next to it. A sub-page written before this version gets its key the first time a run finds it by its title, compared on a tolerant form — case, accents, punctuation and emphasis do not count. The run's request also names the general page and its existing sub-pages, so the agent reuses them. The key travels with a shared page.
- **A red verification no longer reads “ok” in the log.** The job had done its work, so the Activity list said *ok* and the banner *done*, in green, in front of a broken test suite. A finished verification is now read by its verdict — *green ✓*, *red ✗*, *base already red*, *failed* — in the Activity list, the banner and the footer button, in red when it is red, and *Failures only* keeps it.
- **“Verify a branch” no longer holds the dialog while it clones.** Pressing *Run* cloned or fetched every repository and resolved every ref before answering: on several repositories, or from *Tags by period*, the dialog stayed up on its spinner for a long time, saying nothing. The launch now answers at once and the work happens in the job, under the **log**: clone or fetch, tag fetch, commit resolution, one line per repository. A branch or tag that does not exist no longer blocks the launch with an error: the verification ends in error with the ref and the repository named, in the log and in the report. A name that looks like a git option is still refused on the spot.
- **“Verify a branch” opens at once, with a loader.** The dialog waited until it had read the verifiers, then the default branch of every repository the verifier covers — one forge call per repository, one after the other — before showing anything: on a verifier covering several repositories the click stayed without an answer for seconds. It now opens immediately on a skeleton, the rows appear with their field saying *Reading the default branch…* while the branches are read all at once, and *Run* stays off until the last one has landed.
- **A merge request closed without merging is no longer shown as “merged”.** When a merge request left the forge's open list, Mergerie wrote the same purple badge whether it had been merged or simply closed, told the footer it “was just merged”, and put its branch in the *Delete the branches of merged merge requests* batch — work that was never merged, offered for deletion. The discovery now asks the forge which it was: a merged one keeps its badge and its merge date, a closed one shows a struck-through **closed** badge with the closing date, lands in the journal as closed, keeps its branch out of the batch, and only links a coding session to its merge request on a real merge. When the forge could not be asked at that moment, the badge says *no longer open* instead of guessing. The closing date travels with the shared data like the merge date does.
- **A corporate proxy no longer kills the server at start-up.** With `HTTPS_PROXY` set, the dependency registry check (npm, PyPI…) opened a CONNECT tunnel through the proxy, then sent the request *outside* it, and a certificate the proxy signed itself — the usual corporate set-up — raised an error nobody was listening to: Node stopped the whole process with `UNABLE_TO_GET_ISSUER_CERT_LOCALLY` a few lines after the plugins loaded. The request now really goes through the tunnel, the TLS handshake is awaited and bounded by the same timeout, and a refused certificate is an ordinary failed lookup — the registry panel says the registry is unreachable, the rest of Mergerie runs. `MERGERIE_CA_CERT` (or `GITLAB_CA_CERT` / `GITHUB_CA_CERT`) still names the proxy's CA to get the lookups back.
- **A bumped submodule no longer counts as code in the “tests touched” badge.** A coding session that only moved a submodule to a newer commit showed `0 tests modified` on every project, as if it had written code without a test. The submodule pointer (git's `160000` mode, “Subproject commit”) is now neutral, like documentation or a lockfile — in the session's diff, and in the file list of a merge request whether it comes from the review's diff, the local clone or the forge.

### Changed

- **The *Team* tab keeps only what is waiting on someone.** Three sections remain — pending decisions, unanswered questions, failing verifications — with two numbers at the top. *Running sessions*, *Takeovers* and *Overlaps and stacks* are gone: they told what had happened, not what anyone had to do, and the Reviews and AI Dev cards already say it. A question a colleague took over in a takeover no longer lingers on the page: it waits on nobody. The **workstations** list (each author of the data repository, their last sync, *quiet* past N working days) moves to **Settings → Shared data**, where it is a sync diagnostic rather than a presence board; the Team page only counts the quiet ones, and that number leads there. The setting "a finished takeover stays listed N days" disappears with its section.

### Added

- **Take the reviewer with you — *Settings → Merge Request*, a “Take the reviewer with you” section under the form.** One button downloads a self-contained Claude Code skill — a single `branch-review/SKILL.md`, no script, no dependency and no reference to Mergerie — that does the same review on the current branch of any cloned repository, without the application, a forge or a database: the team's review template word for word, the active review rules with their condition (branch fragment, path pattern) and scope (every repository, one repository, one group), the overall score out of 10 and the same output discipline (line numbers checked in the file, report filed under `.branch-review/<branch>/<branch>-<YYYY-MM-DD-HH-mm-ss>.md`, one folder per branch and one file per review, the diff deleted once the report is written). `/branch-review [target]`: the target branch is where the work is meant to land — the repository's default branch, read from `origin/HEAD`, when not given, and the skill asks before guessing when several integration branches are plausible; the source is always the current branch. The agent runs `git fetch` and `git diff origin/<target>...HEAD` itself, the diff from the common ancestor a merge request would show, and reads the branch's commit messages in place of a merge request's title and description. The teaching explanation comes as an optional third step when the setting is on. Its text follows the language of the interface at export time; the prompt itself is the team's.

## [3.1.0] - 2026-11-08

### Fixed

- **Saving the settings no longer switches off *Show the dependencies*.** The box was never read back from the saved value: it showed unticked whatever the setting said, and *Save* from any sub-tab then wrote that unticked state — the `+2 dependencies` badge and the registry check disappeared from every card until someone noticed. The box now reads its value like its neighbours.
- **The Reviews search finds a merge request by its number.** `!260` or `260` keeps only that card — the name the Team page, the overlaps and the stacks use for it.
- **“Re-run (delta)” on a merge request a colleague reviewed no longer reads the changes backwards.** The colleague's reviewed commit arrives through the shared data repository, but the branch head this workstation knew came from its last discovery: when the colleague had reviewed a newer head, the delta ran from their commit to your stale head — additions read as deletions — and the pass then moved the reviewed commit *back*, for the whole team. Re-run now re-reads the merge request from the forge first, and a reviewed commit that is not an ancestor of the head (a force-push to an older commit, say) gets a full review instead of a delta; the job log says why.
- **“Open the code” on a merge request reviewed by a colleague no longer answers “File outside the tree” for every file.** The reviewed commit arrives through the shared data repository, but your clone had not fetched it yet (or the branch was force-pushed since): the tree listed the files of the branch head while each file was read at the missing commit — and the “fall back to the branch head when the commit is gone” rule never fired, because git's `rev-parse --verify` accepts any 40-hex SHA without checking the object exists. That check is fixed everywhere, and the viewer now fetches the clone once when the reviewed commit is missing, then falls back to the branch head if it is gone for good — the tree, the file and its diff all describe the same version. *Refresh from the forge* was never the cure: it re-reads the merge request, not the clone.
- **“Update with the AI” no longer calls for a force push.** The prefilled instruction of a merge request in conflict (or behind its target) asked the AI to rebase the branch, so the history was rewritten and the session's *Push* had to force. It now asks the AI to merge the target into the branch and to add commits that fix the conflicts — “no rebase, no amend” is spelled out — so the commits already pushed stay as they are and *Push* pushes normally. The session's *Label* is prefilled too (“MR !N: update branch with target”), so it is found at a glance in the Sessions list.
- **A review no longer fails with “fatal: … no merge base”.** When the merge request's target and source share no common ancestor in the clone (the target changed on the forge, its history was rewritten, or the branch is orphan), the review and *View diff* now re-read the merge request as the forge shows it, from the SHAs of its `diff_refs`, and keep them for *Open the code*. When the forge has no base either (GitLab returns `diff_refs` without `base_sha`), the two trees, target and source, are compared as they are — the job log says so. When nothing allows a re-read, the error says what the situation is and why, instead of quoting git's command.
- **Jira's call quota is honoured.** When Jira answers 429 (or 503 with a delay), Mergerie now waits the delay Jira asks for (`Retry-After`, 30 s at most) and retries up to three times, and never has more than four Jira requests in flight; past that, the screen says “Jira is rate-limiting calls: try again in N s” instead of a bare “Jira 429”.
- **The Jira *Assignees* filter now lists the people active over the last six months, and no longer the departed.** The list used to come from the hundred most recently updated tickets only: a colleague active elsewhere was missing, and a deactivated account stayed as long as one of its old tickets moved. The filter now sweeps the tickets updated in the last six months (within the filter's projects if any), keeps their assignees, and leaves out deactivated accounts and applications. The result is cached for thirty minutes.
- **The period catch-up's *See the diff* on a push now opens the full-screen viewer.** It used to show the raw diff in a dialog. It now opens the same viewer as merge requests and sessions: the whole tree of the commit with the changed files marked, each file shown in full with its changes in place, and the change navigation.
- **YOLO with Copilot CLI now really blocks nothing.** `--allow-all-tools` lifts the tool prompts but not the path fence: a file outside the working directory stayed “access denied”, read or write. In YOLO Mergerie also passes `--allow-all-paths` and `--allow-all-urls` when the installed CLI knows them.
- **YOLO out-of-repo coding sessions no longer treat their folder as a fence.** The prompt said “in this folder”, which the agent read as a ban on writing elsewhere even though nothing blocked it. In YOLO mode the prompt now says it may read and write outside the folder; secure mode is unchanged.
- **An out-of-repo session with a branch no longer refuses a folder that has uncommitted files.** Modified or untracked files already there stay in place and are left out of the session's commit (unless the AI changed them itself).
- **YOLO exploration was still told to stay read-only.** The prompt of an exploration session forbade writing even with the agent in YOLO mode, so the agent refused to write outside its working directory. In YOLO nothing in the instructions blocks it any more; secure mode keeps the read-only rule.
- **Opening reports in quick succession could show the wrong one.** Two report openings in flight (Back twice, two quick clicks) could finish out of order: the slower one replaced the report on screen and added a stray entry to the browser history. The last report asked for now wins.
- **A ticket opened from My tickets no longer shows an empty *Technical brief* section.** It stays closed until you click *Specify technically* — or when a brief (even a draft) is already saved.
- **Scrolling a full-screen view or a dialog no longer scrolls the page behind it.** Reading a long AI answer, the wheel used to carry on to the screen underneath once the end of the pane was reached, and closing the view left you at the bottom of the page. The page now stays still while a full-screen view or a dialog is open and is exactly where you left it when you close it.
- **A long request no longer pushes the AI's answer off screen.** In a session's "Retour de l'IA" view, the *What was asked* block now has a bounded height and scrolls on its own, so the answer stays within reach however long the prompt was.
- **The AI no longer reports an "import missing from the file" because it only saw the diff.** The diff handed to a review shows a few lines around each change, so the top of a file (imports, declarations) is usually absent from it, and the AI sometimes took that for a missing import. The default review prompt now tells it to open the whole changed file before reporting anything as missing. An installation whose prompt is still the default gets the new one automatically; a prompt you edited is left alone — add the same rule to it by hand if you want it.

### Changed

- **Settings → Repositories says what each thing is for.** The *Sheet* button carries an ⓘ that explains what it unfolds (groups, verifiers, review rules, linked projects, agents, plugins — each entry a door to where the object is edited); and the *Edit* form now labels every field, each with its own ⓘ — URL, path, tracked source branches, branches watched by Period, and the four pattern lists with what applies when they are left empty — instead of eight bare boxes with a grey hint.

### Added

- **A new *Team* tab — “Our morning”: where we are, who is waiting for what, since when.** The brief is “me, this morning”; this page is “us, now”, computed in SQL on what the team already shares through the data repository, sharing nothing more and with no AI or forge call. Seven lists of facts, each hidden when empty and capped at twelve lines: pending decisions (open merge requests whose latest report reaches the team threshold and that nobody has filed or merged — `!214 · tarification · 8.6/10 · Claire · reviewed by Ali · awaiting for 5 d`), unanswered questions of shared sessions (with the question, and `answered in takeover #207` when one did), running shared sessions with the freshness of their author's sync, takeovers, failing verifications (red head, green base), overlaps and stacks with both authors, and the workstations — one line per author of the data repository with their last sync, the decisions awaited from them and `quiet` past N working days, nothing else. Three numbers and the sync line at the top, two filters (repository group, person — what is waiting *on* them, not what they did), a *Sync now* button; every line leads to the card in Reviews or AI Dev, a person is never a link, and nothing is stored. Non-negotiable: only facts already shared, and nothing about a person that is not the state of a piece of work — unshared sessions do not exist there, not even in a counter; no tokens, no costs, no counts per person. Without a data repository the tab says so in one sentence. Two team settings under Settings → Shared data: working days before “quiet” (2) and the window of finished takeovers (7 days). The demo carries two authors, Claire and Ali, with a pending decision, an unanswered question, a takeover and a quiet workstation. A person is one name on the page: the forge handle of a merge request author (`amady`) and the git name of the data repository (`Amady`) are matched without case or accents, so the *Person* filter finds their merge requests and the page shows the git name; a question a takeover has already picked up stays listed, dimmed, but leaves the counter; a counter at zero steps back; every line says where it leads (*Reviews ›*, *AI Dev ›*, *Report ›*). The two settings sit under their own *Team page* heading in Settings → Shared data.
- **A colleague's shared coding session can be taken over on this machine — “Take over on this machine”.** A session received from the shared data repository used to be read-only: the agent handle, the clone and the follow-ups were on the other machine, and when its author was away the question their agent had stopped on waited with them. The project line of such a session now carries *Take over on this machine* — *Answer and take over on this machine* when the target is waiting for an answer. It opens the session dialog prefilled and locked on the essentials (the repository, the colleague's branch as the base, a proposed `<branch>-takeover-<you>` branch, your own binary and session defaults — never theirs, which do not travel) with one field to fill, your instruction, and a foldable box that shows **in full** the first message your agent will receive: the whole history of the original session, assembled mechanically and never summarised — its prompt, every pass with its kind, the prompt actually sent and the agent's answer, the questions and answers, the last review report and verification tied to the branch, your answer to the pending question, then your instruction — with the estimated tokens, a “passes included” slider and an “attach the branch diff” box. Launching creates a fresh session of your own on the forge head of that branch; its first pass keeps that message; no agent handle is ever reused, and the original session is untouched. The lineage shows both ways: your card says *takeover of Claire's session (#123)*, hers says *taken over by you (#207) · 10 min ago* everywhere after a sync (several takeovers, several lines), and *question answered in takeover #207* while her question stays open. The button only shows for a coding session on a repository received from another machine whose branch is pushed and not merged; the forge is re-read when the dialog opens. Zero AI call before you launch; the job log says what was included. The demo carries a shared session “by Claire” waiting for an answer, ready to take over. On a colleague's card the question their agent stopped on is read-only — their options, and “waiting at Claire's” — since it is answered from their machine or through the takeover, never with a second “Answer and resume” button; a second takeover of the same branch proposes `-2`, `-3`; the preview reads `~800 tokens · 2/2 passes included`, never “0 k”; French elides “d'Inès”. In the demo the shared session and the takeover carry their real authors (Claire, you).
- **Each merge request card can say what the public registry knows about the dependencies it adds — `+2 dependencies · 1 unknown`.** Off by default, under Settings → Merge Request → Discovery → *Registry check*: it is the first network call Mergerie makes to somewhere other than your forge and Jira, so the setting names the hosts it contacts (registry.npmjs.org, repo.packagist.org, pypi.org, crates.io, rubygems.org, proxy.golang.org, search.maven.org, api.nuget.org). Checked, each dependency **added** by an open merge request — never the changed or removed ones — is looked up once, by name only, in the discovery round, under its own cap (30 names per round, 0 = no limit): the registry answers 404 and the card says `· 1 unknown`; it answers a first publication date thirty days old or less (adjustable) and the card says `· 1 recent`; it answers an older date and nothing changes on the card. The dependencies panel spells it out on each added line — `left-pad  ^1.3.0  added · prod · unknown to the public registry npm`, `lodash … published since 2012 (npm)` — and never turns silence into a verdict: a timeout, a 5xx, the round cap, an ecosystem with no registry set read `registry unreachable (pypi.org, timed out)` or `not checked · round cap reached`, not "unknown". Company packages are no alert: private package patterns (global, per group, per repository) and the clone's own configuration (`.npmrc`, `composer.json` repositories, `GOPRIVATE`, `pip.conf`) mark them `not checked · probably private package`, and the panel footer leads to the patterns. The footer also lists the registries contacted and when. The same complement reaches the report header, the morning brief's line and a coding session's project line (`2 dependencies added · 1 unknown`, ten names at most per session). Answers are cached by name on this workstation only — an "unknown" is re-checked after 24 h, a "known" after seven days — and never travel in the shared data repository; requests go through your `HTTPS_PROXY` / `NO_PROXY` and the forge's company CA; the registry URLs can be redirected to a mirror, per workstation. The discovery log counts the calls per registry. No AI, no token, no score, no blocking, no link to the package page. In Settings the block is indented under *Show the dependencies*, which it needs, and dims when that box is unticked.
- **Each merge request card says when its branch carries another open merge request — `contains !214`, `contained in !219`.** The stacked merge request (start from a colleague's or an agent's branch, add your work, open towards `main`) looks ordinary on the forge, with the diff of both. Now the containing card says `contains !214` (several: `contains 2 MRs`) and the contained one `contained in !219`, always together; a merge request that targets another one's branch says `based on !214`, two with identical commits `twin of !220`. Discreet, right before "overlaps": the merge order is already set, the tool shows it, nothing is blocked and no score moves. The panel names the linked merge request (it leads to it), counts `12 shared commits · 4 own commits`, and lists the **own diff** — the files to read here and not there, computed when the panel opens — plus, for seven days after the contained one merges, `contained !214 · merged 2 h ago`, the explanation of the "N commits behind" that just appeared. In the session modal, a session restarting from the branch of an open merge request says `The created branch will contain !214`. The review of a containing merge request receives one fact sentence in its context — `This merge request contains !214 (open, to review): 12 commits and 9 files are already submitted there.` — shown in clear in the report's *Context* dialog. All of it is a git fact: the commit list of every open merge request is fetched at discovery, in the same round and under the same cap as its file list (the local clone first, otherwise one forge call), invalidated when the head or the target changes; without a fresh list, with more than 500 commits or a list GitHub truncated at 250, nothing is said — never a false "independent". One team setting, *Fetch the commits of open MRs*, under Settings → Merge Request → Discovery.
- **Each merge request card says which dependencies it adds — `+2 dependencies · 1 major` before the review.** After the tests badge, an emphasised `+2 dependencies` as soon as a direct dependency enters the project (`· 1 major` when a major bump can be read), or a discreet `3 dependencies changed` when versions move or packages leave. A dependency added is a manifest line that did not exist before, read by comparing the `−` / `+` lines of the manifest's diff: the forge already sent that diff when the files were fetched for the overlaps, and the manifests' alone is now kept — no extra call, no AI, no registry, no licence or CVE check, nothing blocked. Ten manifests are recognised (`package.json`, `composer.json`, `requirements*.txt`, `pyproject.toml`, `go.mod`, `Cargo.toml`, `Gemfile`, `pom.xml`, `build.gradle*`, `*.csproj`, at any depth); lockfiles do not count. The panel lists one line per dependency (`left-pad  ^1.3.0  added · prod`, `axios  ^0.27.2 → ^1.7.0  major`), grouped by manifest in a monorepo, and links to the manifest patterns setting; a `package.json` whose scripts alone change carries nothing, an unknown manifest is said "changed (not analysed)" and never counted, a manifest diff over 200 KB is refused and the ⋯ button says so. A session's project line carries `2 dependencies added` from the branch diff as soon as it is committed, and the morning brief gains an *MRs adding dependencies* section. *Settings → Merge Request → Discovery*: *Show the dependencies* and the *manifest patterns* (also per repository and per group, with `Reset to defaults` and a preview). Merge requests fetched before this version show nothing until the next discovery picks them up.
- **From Reviews, reach the coding session that produced the branch.** Every merge request card (to review, reviewed, done) now carries the `Session #N` chip the report header already had, when a coding session on this workstation wrote the branch, and the ⋯ menu offers *Open coding session #N*. Clicking lands on the session's card in AI Dev — even an archived session, or one hidden by the author or spec filter: the list reveals it rather than leading nowhere. On arrival the card keeps an outline until you click elsewhere or press Escape, surviving the list's refreshes, and a banner names the session and the merge request it comes from. The other way round, the `MR !5 · 6.0/10` chip on a session's project line now opens the merge request in Reviews (its card or its report) instead of being a plain label.
- **Each merge request card says how many test files it changes — `14 files · 0 tests` before the review, not after the merge.** Next to the size, a discreet `14 files · 3 tests`, or an emphasised `14 files · 0 tests` when the merge request changes at least N code files (3 by default) without touching a test; nothing below the threshold, nothing when only documentation, images, lockfiles or tooling change. A file is a test or is not by **path patterns**, resolved repository → group → global settings → shipped defaults (*Settings → Merge Request → Discovery*, the repository's row, the group's form; `Reset to defaults` and a preview that classifies the open merge requests' files; an invalid glob is refused on save with its line). Clicking opens a panel with the tests touched, the patterns that applied — linked to the setting — and the commit the list was read on. The coding-session project line says `0 tests modified` or `3 tests modified` as soon as a commit exists, and the morning brief gains an *MRs without tests* section, oldest first, dismissable per merge request and commit. Computed on the file lists already fetched for the overlaps: no extra forge call, no AI, no coverage, no verdict; nothing blocked. The demo shows a `14 files · 0 tests` and a `6 files · 2 tests` merge request on `groupe/tarification`.
- **Two merge requests that change the same files say so before the forge reports a conflict.** Each merge request card (and the report header) now carries `overlaps !214 · 3 files · 2 d` — or `overlaps 3 MRs` — when another open merge request of the same repository, towards the same target branch, changes at least one file in common. Clicking opens a panel on the card: the overlapping merge requests (number, title, author, age, score), the shared paths, and on which commit and when the file list was read. The coding-session modal says how many open merge requests the chosen repository carries, and which ones touch a path written in the prompt; the morning brief gains an *Overlapping MRs* section, one line per pair, oldest first, dismissable pair by pair. It is a fact, not a verdict: no AI call, no merge order suggested, nothing blocked. The file lists are read at discovery only (a review's stored diff, the local clone, otherwise one forge call per merge request, capped per round — *Settings → Merge Request → Discovery*), invalidated when the head moves; a merge request whose list is not read yet shows nothing rather than a false "no overlap", and a list of more than 5,000 files is refused and said so. The demo shows two such merge requests on `groupe/tarification`.
- **The card says who carries the merge request, as the forge sees it.** Each merge request card (to do and reviewed) now shows the **requested reviewers** and the **assignees** read from GitLab or GitHub at discovery, each in its own chip (three names at most, the rest in the tooltip), and the number of **👍** (GitLab upvotes, GitHub +1 reactions). Nothing shows when nobody is named and the count is zero. On GitHub the reactions come from the repository's issue list, one more call per repository; if that call fails, the count stays at zero and discovery goes on. *Refresh from the forge* re-reads them too.
- **Jira → Analysed: hide the tickets you are done with.** Each row of the *Analysed* tab gains a *Hide* button (the crossed eye) for a ticket that is implemented and needs nothing more, so the list stops growing forever. Nothing is deleted: the badge and the count leave it out, and a *Show hidden tickets* box (remembered) brings it back, dimmed and marked *hidden*, with a *Show again* button. Hiding is per workstation and is not shared with the team.
- **Tell Jira when a merge request is merged.** *Settings → Jira* gains a second checkbox, unticked by default, and its own comment template (same variables as the creation one — `{url}` required, `{iid}`, `{project}`, `{title}`, `{branch}`, `{target}`, `{key}` — with a live preview; empty keeps the shipped message). As soon as Mergerie sees a merge request merged, through discovery or *Refresh from the forge*, the merge request's ticket gets a comment. One comment per ticket: when a ticket has several merge requests, each following merge rewrites that same comment with the full list (one template entry per merge request) instead of adding another; if Jira no longer lets it be edited, a new comment takes over the list. A merge request is announced once; nothing is written for a close without merge, without a ticket key, or from a period catch-up. Shared with the team like the other Jira template.
- **Refresh one merge request from the forge.** The ⋯ menu of a merge request (card and report) gains *Refresh from the forge*: it re-reads that merge request alone on GitLab or GitHub — title, branches, latest commit, conflicts, lag behind the target, draft, reviewers, state — instead of waiting for the next automatic refresh or running a discovery over every repository. New commits mark the report stale and trigger the automatic re-review and verifications discovery would have; a merge request merged or closed since gets its *merged* badge. The message says what the forge answered.
- **Fixed: *Open the code* on a merged merge request no longer shows an empty diff.** Once merged, the source branch is often deleted and the usual three-dot diff is empty by construction, so the viewer had nothing to show. Discovery and *Refresh from the forge* now record the merge request's merge-base and head as the forge reports them, and the viewer re-reads the diff from those; *Refresh from the forge* also fetches that head into an existing clone right away.
- **Filter Jira tickets by team.** The *Filters* panel of My tickets and Stats now offers the **Team** field (Atlassian's team field, found by its schema or by its name “Team” / “Équipe”), with the teams present in the loaded tickets; the ticket detail shows it too. In Stats the criterion goes into the JQL by the field's id.
- **Jira → Stats: count a set of tickets.** A new *Stats* sub-tab in the Jira menu shows, under the same filters as My tickets (assignees, statuses, sprints, field filters, done tickets — kept independent, inherited once on the first visit), the number of tickets, bugs, user stories, user stories linked to a bug (any link, sub-task or parent) the breakdown by type, by status with percentages (in the order of the workflow), and the number of tickets per assignee; hovering *Other types* names those types, and clicking any number (a tile or a table count) opens the list of the tickets it counts, each linked to Jira, with no extra Jira call. The counts cover the **whole** result (the server pages the Jira search up to 1,000 tickets and says when the cap is reached), not the hundred tickets a list shows. Which type names count as a bug or a user story is a team setting in *Settings → Jira* (defaults: *Bug* and *Story, User Story*).
- **Jira → Stats: an optional date range.** *Moved from … to …* keeps only the tickets that moved within the range, whatever the movement: created, updated (comment, edit, attachment…), or whose status, assignee, priority or resolution changed. Whole days in the Jira account's timezone, one bound is enough, the choice is remembered.
- **Jira → My tickets is no longer capped at one Jira page.** The list used to show the first hundred tickets only (one Jira search page); it now pages the search up to 1,000 tickets, like Stats, so the search box and the field filters see the whole set. When the cap is reached the counter says so.
- **Jira → My tickets shows its count on the tab.** The number of tickets in the list now also sits on the *My tickets* tab, like *Watched* and *Analysed*, and follows every filter (search, statuses, assignees, fields).
- **Notes → Period: what happened while you were away.** Pick two dates (or click the brief's banner, *You have not opened Mergerie for 12 days — see what happened*) and Mergerie rebuilds the window from the forge and the clone of each repository, not from what it saw: the merge requests merged, closed, arrived or active during the window, and — in red, at the top — the **commits that entered a watched branch without a merge request**, grouped by push, with revert, manual merge and bot labelled. A commit that went through a merge request is never called direct, whatever the merge strategy (merge commit, squash, fast-forward, GitHub rebase-merge recognised by its patch content); what the forge could not confirm is shown as *unverified*, never as direct. Each line can be marked *seen* and the state survives a rebuild; a partial repository (forge down, caps reached) says so on its section. Along the way the database is repaired: merged merge requests are written with their dates and SHAs, the session that opened the branch is linked, the linked todos ticked, the journal dated at the merge. With a shared data repository, a section lists what colleagues did in Mergerie during the window (reviews, sessions, todos, pages), and the Reviews cards carry a **new for you** badge on a colleague's report never opened on this workstation. Built as a job; nothing is spent on AI unless you ask for it. Settings: banner threshold (3 days, measured on a real gesture — a tab left open does not count as presence), hide bots, watch protected branches, and a per-repository list of watched branches.
- **Notes → Period, the footer: what else moved while you were away.** Under the merge requests, the period now lists the **red pipeline** of a watched branch at the date of your return, the **Jira tickets** that changed status or were assigned to you (yours, the watched ones and those of the period's merge requests — a Jira that fails makes the section partial, never the period), and **what Mergerie did on its own** if the workstation stayed on (scheduled agents' passes, verifications, with the report one click away). On GitLab, direct pushes are now grouped **exactly** as the forge saw them (push events), the heuristic staying for GitHub. *Done by the team* also counts what the sync **brought in** since the start of the window, whatever date the colleague wrote. *I am leaving* sets the absence to the minute (a stray keystroke no longer moves it), and *Summarise the period* asks the AI — one call, on demand — for ten lines per repository, rendered as an untrusted report. The review batch runs in decreasing risk order, bots excluded.
- **Review a merged merge request after the fact.** From a period (or the card), *Review* on a merged merge request reads it by its SHAs — the base at the time of the merge request and its head, fetched from the ref the forge keeps even after the branch is deleted — so the diff is the merge request's, not an empty three-dot diff. The prompt tells the AI the merge request is already merged and asks it to sort findings into *fix now / watch / nothing to report*; nothing is posted to the forge on its own. A direct push can be read the same way through a pre-filled exploration session, verified with the branch verifier, or turned into a todo or a fix session.
- **Out-of-repo sessions can create a branch, commit, push, open the merge request and converge.** A new optional *Branch to create* field gives the folder the same path as a coding session: the branch is created in the folder, the AI works on it, its work is committed (your message, or the first line of the prompt) and — depending on the boxes — pushed, the merge request opened and the convergence run on it. Converging implies the merge request, which implies the push. The folder must be a clean git repository (uncommitted changes stop the session before any work, so they never end up in its commit), and the forge is found through the folder's `origin` remote: if it is not a repository registered in Mergerie, the branch is still pushed and the folder's line says why there is no merge request. Without a branch name nothing changes. Each folder shows its branch, the commit state and the merge request link.
- **Out-of-repo sessions can start from a Jira ticket.** The out-of-repo session dialog now has the *Enrich from a Jira ticket* field like coding sessions: type or pick a ticket to put its context at the top of the prompt, and tick the ticket's screenshots to attach them. *Fetch* now offers the screenshots in every kind of session.
- **Start an out-of-repo coding session from a Jira ticket.** A new *Code outside a repo* button on the ticket opens the out-of-repo session dialog pre-filled with the ticket and, when there is one, its technical brief — whether or not you ran the brief.
- **Pick a branch per repository for an agent.** In an agent's scope (chosen repositories) and when creating a domain agent, each repository has a searchable branch field; left empty, the default branch is used as before. A domain agent keeps the branches it was mapped on, so its updates read the same ones.
- **Save a ticket's technical brief without running it.** The brief form (Jira → a ticket → *Technical brief*) has a new **Save without analysing** button: what you typed
  (repositories and their branches, Confluence pages, complement, options) is kept, no AI session is started and nothing is spent. The ticket shows up as *to run* — in the
  **Analysed** tab and in the *already analysed* filter of My tickets — and the form comes back filled when you reopen it: start the analysis whenever you want. Unlike the analysis, saving does not require a repository yet.

## [3.0.0] - 2026-10-04

### Added

- **A branch per repository in a ticket's technical brief, an "Analysed" tab in Jira, and an "Analysis" filter on "My tickets".** Ticking a repository in the brief now offers its **branch**
  (a searchable list, the repository's default branch when left empty): the code you describe often lives on a release or feature branch, and the AI reads that one. The branches read are
  shown on the brief, travel with the team's shared specs, and the "Have the AI code" session opened from a brief starts from them. The new **Analysed** tab lists every ticket whose brief
  was started or proposed — with its repositories, branches, state and version — and opens the ticket and its brief alongside; its badge counts them. **My tickets** gets an
  *Analysis* filter (all · already analysed · not analysed yet), remembered across reloads and updated as soon as a brief arrives.
- **An "Update" button on each installed plugin** (Settings → Plugins). Mergerie keeps where a plugin was installed from (git address and branch or tag, or folder); one click clones it again,
  disables the plugin, replaces its folder with the latest version and enables it again if it was — its data, settings and secrets untouched, the page reloading when it was active. A
  network failure leaves the plugin as it was. A plugin installed before this release has the button greyed out with a hint: install it once more from git and the address is kept.
- **The Jenkins plugin can announce EVERY job, not only the builds you started from Mergerie.** A new setting, *Announce ALL jobs* (on by default; untick it to only follow your own launches), makes it ask Jenkins once a
  minute (one call for the whole job tree) and emit `jenkins.job.started` / `jenkins.job.finished` for every build, whoever started it. Each event now carries `source`
  (`"mergerie"` or `"jenkins"`) so a listener can tell them apart; plugins such as Jenkins Teams Notify use it to post about a chosen list of jobs whoever launched them.
- **Jenkins Teams Notify has a single "Jobs notified" choice list**, fed by the Jenkins plugin (new `jenkins.jobs` service: the full job names). Tick the jobs to notify, whoever started the
  build; a filter box hides rows without unticking any, a glob pattern can be added by hand, nothing ticked means nothing notifies. The former second list ("whoever started them") is merged into it at startup.
  The plugin also installs Playwright and Chromium from a Settings button, and reports the outcome of a test or sign-in on screen.
- **Job parameters in the Teams message.** `jenkins.job.finished` now carries `parameters` like `started` did (secret-looking ones left out), so a Jenkins Teams Notify template can say which environment a
  build deployed to: `{{param.ENV}}` for one parameter, `{{params}}` for all of them. Plugin SDK 1.2.0 (additive).
- **A "copy" button next to every token in Settings** — GitLab, GitHub, Jira, Confluence and Jenkins. Tokens still never reach the page
  (the field keeps showing `***`): the button asks the server for the value on that click, writes it to the clipboard and keeps it out
  of the screen. A token you just typed and have not saved is copied as is. A plugin gets the same button for any setting its schema
  marks as a secret.
- **Jenkins Teams Notify**, a plugin in its own repository (https://gitlab.com/amady/jenkins-teams-notify): notifies a Microsoft Teams channel when a Jenkins
  job started from Mergerie starts or finishes. Teams webhooks and the Graph API not being an option, it drives a
  browser with Playwright — a persistent profile, or your own Chrome over CDP — and posts as you. Per-type message
  templates, a job filter (glob on the full name), a send log kept as long as you choose, and a "sign-in required" state
  (tab badge, brief) that stops sending until a manual test succeeds. A third-party plugin, installed from
  Settings → Plugins (from git), disabled until you enable it. To support it the plugin API gains,
  additively and on the same `apiVersion`: a private folder for a plugin's files (`ctx.dataDir`, permission `storage`),
  the build address, duration and starter in the `jenkins.job.*` events, and an `env` option on `ctx.exec`. The
  generated settings form now honours `x-hidden`, and the plugins' own tests run with `npm test`.
- **Plugin system.** Mergerie can now be extended by plugins: a folder with a `plugin.json` and an
  `index.js` that declares what it needs (permissions) and receives a closed, documented `ctx` —
  settings and secrets, its own prefixed tables, routes under `/api/plugins/<name>/`, periodic tasks,
  events, a tab, actions on merge request cards, a section of the morning brief, desktop
  notifications. *Settings → Plugins* lists them with their version, state, permissions and events,
  enables or disables them **without restarting** (the page reloads, data is kept), and installs a
  third-party plugin from a local folder or a git address — third-party plugins run in their own
  worker, disabled until you enable them, and `exec` shows an explicit warning. A developer kit
  (`sdk/`, `@mergerie/plugin-sdk`) gives the TypeScript types, an in-memory test context and a
  generator (`npm create mergerie-plugin`); `plugins/hello` is the generated example, shipped
  disabled. Documentation in `docs/plugins/` (fr and en), every example of which the CI runs.
- **A first installation starts with no plugin enabled.** Jenkins and the other built-in plugins are disabled on a brand-new
  database and are switched on from Settings → Plugins, without a restart. A machine that already runs Mergerie keeps
  Jenkins enabled when it upgrades: nothing disappears.
- **Jenkins becomes a built-in plugin** (`plugins/jenkins`) — **no functional change** for those who already had it: the tab, the
  job sheet, the launches, the linked jobs, the badges, the end-of-build notification, the
  « CI red » section of the brief and the console in a session's follow-up are exactly as before. On
  upgrade, the connection (URL, user, token, refresh cadence), the linked jobs and the last
  connection test move to the plugin with nothing lost; the Jenkins settings now live in
  *Settings → Jenkins* as the plugin's own settings (the URL is a per-machine setting, like the
  rest of the connection), and the API moved from `/api/jenkins/*` to `/api/plugins/jenkins/*`.
- **Tags by period, in the Git tab.** "What did we ship these two weeks?" used to mean opening every
  repository. The new *Tags by period* sub-tab takes two dates (last 7 or 30 days in one click) and lists
  every tag created between them across all active repositories: repository, tag, date, first line
  of the message. *Copy the table* puts it in the clipboard as a real table **and** as tab-separated
  text, so it pastes as is into Teams, an email or a spreadsheet. A tag's date is its creation date
  when the forge gives it (GitLab, annotated tags), otherwise the date of the commit it points to;
  GitHub tags are dated from the local clone. A tag the tool cannot date is counted, never guessed.
- **Technical brief of a Jira ticket.** A ticket written by a Product Owner says what, never where
  nor how. From the ticket's detail, "Technical brief" lets you pick the repositories involved, attach
  the epic and its tickets, one or several Confluence pages and a complement of your own; the AI
  explores the code in a read-only session, asks you what only you can answer, and proposes a short
  brief in six fixed sections (repositories, existing code, what to do, points of attention, out of
  scope, open questions for the PO). You send follow-ups to have it rewritten, edit it by hand, then
  post it as a comment on the ticket — and reposting after a new analysis **updates the same comment**
  instead of piling up a new one. The brief turns stale when the ticket's title or description changes,
  can prefill a coding session, and an epic launches one analysis per ticket you tick. In AI Dev, these
  analysis sessions carry the ticket's key and a chip hides them in one gesture.
- **The code explorer can hide the code too.** Next to "Report" and "Tree", a "Code" button hides the
  file panel so the report takes the full width of the screen; one panel always stays visible.
- **"Update with the AI" also on a merge request that is behind its target.** Each open merge
  request now carries how many commits its target branch has that the branch does not (GitLab's
  diverged commits count, GitHub's `base...head` comparison), read at discovery and when the merge
  modal opens. A branch behind by one commit or more shows a "N commit(s) behind" badge — it still
  merges, but its code never ran with what the target brought — with the same "Update with the AI"
  button as a conflict; the instruction says the delay instead of a conflict, and rebases the same
  way. "Not known yet" shows nothing: the tool does not guess.
- **"Update with the AI" on a merge request in conflict.** Next to the "in conflict" badge, a button
  opens the coding session modal already filled in: the merge request's branch, its target branch as
  the base, automatic push unticked, and the instruction — understand what the branch changes and why,
  replay those changes on top of the target with `git rebase`, resolve each conflict keeping what the
  target brings and the branch's intent, check, commit, and do not push. You review the instruction,
  launch, review the diff, then push: the session is marked for a forced push (`--force-with-lease`),
  the history having been rewritten. Works on a colleague's merge request as well as yours.

### Changed

- **"Tell Jira when the merge request is created" moved to Settings → Jira, and the comment is editable.** The checkbox (which ticks "Tell Jira" by default in the new-session window) left the General tab for the Jira tab, and
  a new **template** field sets the text posted on the ticket: `{url}` (required), `{iid}`, `{project}`, `{title}`, `{branch}`, `{target}` (the destination branch), `{key}`, with a live preview; empty keeps the shipped message. The template is shared with the team like the review-link template.
- **Settings → AI sessions has ONE "Save" button**, in a bar pinned to the bottom of the screen, instead of five identical ones (one per section, all writing the same configuration). The bar says "unsaved changes" as soon as a field changes, then "saved"; and **every Settings save now shows a confirmation toast** (an error toast when the server refuses).
- **"An MR is dormant after (days)" moved from Settings → General to Settings → Merge Request**, next to the automatic refresh.
- **"New session — boxes ticked by default" (Auto-push, the AI may ask questions, Converge after) moved from Settings → General to Settings → AI sessions**, with the other agent settings.
- **Settings tabs reordered**: General now comes first of the tool settings, then Notifications and Shared data, so the bar reads connect → code → review → tool → integrations.
- **The Jenkins tab is now a third-party plugin**, in its own repository (https://gitlab.com/amady/jenkins-mergerie), installed from Settings → Plugins (from git)
  and enabled like any third-party plugin; it no longer ships with Mergerie. Nothing changes on screen once it is on: the job list and sheet, launches, the
  linked jobs and their buttons on merge requests, branches and sessions, the badges, the end-of-build notification, the "CI red" section of the brief and the
  console in a follow-up all come with it. **Nothing is lost**: the connection (URL, user, token, refresh rate), the linked jobs and the last connection test
  already live under the plugin's name, so a Mergerie that had the tab finds them all again — the plugin comes up **enabled** the day you install it, and
  until you do the tab is simply absent. It now runs in an isolated worker; `JENKINS_CA_CERT` and `JENKINS_INSECURE_TLS` still apply to its calls.
- **The Links tab is now a plugin**, in its own repository (https://gitlab.com/amady/link-mergerie), installed from Settings → Plugins (from git) and enabled
  like any third-party plugin. Nothing changes on screen once it is on: the services × environments grid, free links, bookmark import, address pasting, the
  environment buttons on a merge request, on a session's project line and on a Jira ticket, and the palette entries all come with it. **Your links are not
  lost**: a Mergerie that already had the tab keeps its grid, its addresses, its templates, its free links and their order — the tables are renamed in place
  on upgrade, ids included — and so does the "most opened" ranking; the plugin comes up **enabled** the day you install it, and until you do the tab is
  simply absent. The palette (`Ctrl`/`Cmd`+`K`) stays in the core; links join it as a plugin source, still first in the list. The plugin API gains, additively and on
  the same `apiVersion`: the `mr-detail` and `jira-ticket` targets, `ui.onKey` (the keyboard of the open tab), the `closeSplitMenus` kit name and a `group` on
  palette entries. A plugin tab positioned "before" a tab that is not there (a plugin that is not installed) no longer disappears from the bar.
- **The Docker tab is now a plugin**, in its own repository (https://gitlab.com/amady/docker-mergerie), installed from Settings → Plugins (from git)
  and enabled like any third-party plugin. Nothing changes on screen once it is on: compose projects and `.env` drift, containers outside compose,
  group actions, `make` targets, live logs, the health badge, the "container went down" notification and the brief section all come with it.
  A Mergerie that already had the tab keeps its data — saved container inspects and the last `make` runs move to the plugin's tables on
  upgrade — and the plugin comes up **enabled** the day you install it; until you do, the tab is simply absent. The plugin API gains,
  additively and on the same `apiVersion`: jobs in the core queue (`ctx.jobs`, with the live log and **Stop**), long-lived processes
  (`ctx.execStream`), `http.sse` from a worker, the declared local folders (`ctx.repos.localRoots()`), the `repo-row` and `verify-launch`
  screen targets, and a `job.finished` browser event. Offering a service's `docker compose` variants in the verifier's command suggestions
  and reading the `Makefile` stay in the core.
- **The branch explorer no longer remembers the repositories you ticked.** An analysis is about the
  repositories of the moment; finding yesterday's still ticked launched, without meaning to, an
  analysis on three repositories instead of one. Each visit starts unticked.
- **Git → Merge puts the work first.** The open merge now sits at the top of the tab — above the list of
  running merges, where its row says "open above", and above the form, which becomes "Prepare another
  merge" — instead of starting below the fold behind three blocks repeating the same branches. Its banner
  shows the three steps `Resolve › Commit › Push` with the current one highlighted; each version of a
  conflict can be clicked as a whole and the kept one says "kept" (the destination is kept by default);
  the files already ready to commit stay listed, ticked, next to those still in conflict; once resolved, a
  note says what "ready to commit" means and that nothing reaches the branch before "Push". A merge whose
  working folder is gone says so instead of showing an empty panel.

### Fixed

- **A plugin's description is shown in full in Settings → Plugins.** It was cut with "…" on one line like a list row; it now wraps.
- **A plugin the upgrade had already marked enabled now comes up the moment you install it.** On a machine that had the Docker, Jenkins or Links tab, the upgrade
  keeps the plugin "enabled"; installing it from Settings → Plugins used to leave it showing as "in error" until the next restart, with its data back but its tab
  missing. It is activated at once, and a plugin with no earlier state still stays disabled until you enable it. The page reloads by itself when the install activated the plugin (and after an uninstall), so its menu appears without a manual refresh.
- **A plugin's SQL may use `ON CONFLICT … DO UPDATE SET`.** The plugin SQL guard read the `UPDATE` of an upsert as a table named `set` and refused the
  statement; it now reads the upsert for what it is, and still refuses a foreign table inside it.
- **An open report that becomes stale updates on screen.** "Relancer (delta)" and the stale badge only appeared after reloading the page: a
  discovery (the Search button, the discovery on opening the tab, the automatic poll) reloaded the lists but not the report you were reading.
  Only a finished job, or a team sync, refreshed it. The discovery now refreshes the open report itself.
- **Plugin tables of two plugins can no longer be mixed up.** `plugin_jenkins_` is the beginning of `plugin_jenkins_teams_notify_`: the
  Jenkins plugin could read, empty or drop the other one's table, and uninstalling it with "also delete its data" removed it (a SQL
  `LIKE` whose `_` is a wildcard). A table now belongs to the plugin with the longest matching prefix among the known plugins, in the
  SQL guard, in `ctx.db.tables()` and when uninstalling.
- **A plugin's routes are built once per activation, not once per request**, and are rebuilt when it is reactivated.
- **`ctx.exec` no longer lets a plugin set `PATH`, `LD_PRELOAD`, `NODE_OPTIONS`, `GIT_*`…** through its `env` option, which bypassed the
  sub-command allowlist.
- **The Jenkins data migration is one transaction**: a stop in the middle leaves the previous database, which the migration replays.
- **The linked projects you add in a merge request's Context are kept.** Saving the Context sent an empty list, so reopening it showed no
  linked project: a rename made for the Links screen had changed the class of the rows without changing the code that reads them.
  The Context modal now saves and shows them again, and a test does the whole gesture in a browser.
- **Yolo is yolo everywhere, and a write always comes with the rights to write.** Yolo means "no
  restriction", yet a CLI run non-interactively refuses every tool it was not explicitly allowed: on a
  Copilot machine the review ended with "I could not write review.md" as its whole report. In yolo mode
  Mergerie now sets the CLI's own wide-open flag itself (`--dangerously-skip-permissions`,
  `--allow-all-tools`, `--dangerously-bypass-approvals-and-sandbox`, `--yolo`) when the agent's
  arguments say nothing about permissions, and says so in the run's journal. In secure mode, a Copilot
  too old for `--allow-tool` gets `--allow-all-tools` on write runs instead of nothing at all, and a
  Copilot read run is always asked for its answer on the standard output, never for a file the launcher
  would refuse.
- **Copilot CLI can code again in secure mode.** Non-interactive Copilot refuses every tool it was not
  allowed to run, and Mergerie only passed it denials: a coding session could neither write a file nor run
  `git rebase`, and "Update with the AI" failed with "no approval possible". It now receives the same
  allowlist as Claude (`--allow-tool write`, the git subset, approved verifier commands), and that git
  subset admits `rebase` and `merge` for both backends.
- **The code explorer shows the whole merge request after an incremental re-review.** The diff stored
  next to the report was the delta sent to the AI, so "Open the code" only listed the files of the
  last commits; it is now the full `target...source` diff, the delta staying what the AI reads.

- **Updating a domain agent's knowledge on Copilot CLI no longer comes back empty.** In secure mode,
  the launcher denies the agent every write, but its instruction still said "write the answer ONLY
  in this file, do not repeat it on the output": the agent obeyed both, produced nothing, and its
  session log was taken for the knowledge. As with Claude, Codex and Gemini, a read-only run on
  Copilot is now asked for its final answer instead of a file it cannot write.
- **A profile's subagents are only named in the request when the CLI will receive them.** Only
  Claude Code takes `--agents`; on another backend the cartographer was told to hand the search to
  a `chercheur` subagent, could not find it, and said so instead of answering.
- **A merge request you reviewed no longer comes back to "To review" after a team sync.** A
  colleague's machine rewrites the merge request's shared file for reasons that carry no decision
  (a title or an author re-read from the forge) with *its* status, still "to review"; when both
  machines had touched the file, the remote version won as a whole and undid your review. The
  status now travels with the instant it was decided, and the most recent decision wins on every
  machine — a status decided earlier, or never decided, no longer overwrites yours.
- **The "no AI agent found" banner no longer flashes for a binary that is there.** Detection used to run
  `<binary> --version` with a five-second limit and remember the answer for a minute: under load — an
  agent working alongside — the probe timed out, the banner said "not found", and worse, a review
  launched during that minute came back as a simulated report. A binary is now available when it
  resolves — an existing executable path, or a name found on the server's PATH — with no process, no
  delay and nothing to expire.
- **"Ask the AI" on a merge's conflicts no longer fails with `spawn E2BIG` on a large conflicted
  file.** The content of every conflicted file was packed into the command line used to launch the
  agent; a big enough file (or several at once) overflowed what the OS accepts there. Conflicted
  files already sit on disk in the merge's own workspace, where the agent runs — it now reads them
  itself, and only their paths travel in the request.

## [2.0.1] - 2026-09-28

### Fixed

- **An answer being typed to the agent's question no longer vanishes.** The session list redraws
  itself when another job ends or when a sync lands, and the questions form came back empty —
  "Reply" then refused the blank fields. What is typed or ticked now survives the redraw, cursor
  included.

## [2.0.0] - 2026-09-27

### Added

- **Feedback on a plan before approving it.** On a “plan to approve” line, “Regenerate the plan
  with my feedback” sends your remarks to the same agent session, which rewrites the whole plan
  without coding; the line waits again. Approve only when everything is right, after as many
  rounds as needed. The view “Read the plan” opens offers the same feedback field and the same two
  actions in place of “Prepare a follow-up”: you re-read a plan to correct or approve it, not to
  send it a follow-up.
- **Several agent binaries, one default, chosen per session.** Settings → AI session → “Agent
  binaries” is now a list — the default first, marked, then as many others as you like (a Claude Code
  on a local Ollama next to your Claude Max, a Copilot to compare), each complete (binary, arguments,
  environment variables, timeout, backend), with its state, a *Test* button and one shared edit form.
  The session modal then offers a “Binary” picker; the choice holds for every pass of the session and
  shows on its card. “Use as default” swaps a profile with the default. This workstation only, never
  shared.
- **Agent environment variables, on screen.** Settings → AI session takes `NAME=value` lines — an
  Ollama behind Claude Code (`ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`), a proxy, a key — passed
  to the agent Mergerie launches only, never to your terminal, overriding the shell; this
  workstation only, never shared, applied on the next launch.
- **Types on the pure layers, without a build.** `src/core`, `src/forge` and `src/verify` carry
  `// @ts-check` and JSDoc; `npm run check` now runs `tsc --noEmit` on them (TypeScript is a
  development dependency only). Editors get completion and error detection on those modules.
- **What grows without limit is kept in check.** Closed merge requests slim down after a delay of
  their own (Settings → General, 180 days by default): the last report stays, previous versions,
  the stored diff, the questions asked on the report and the working folder go. Clones nobody has
  fetched for a month get a `git gc`. A clone can be made without blobs (`--filter=blob:none`,
  Settings → Git, this workstation, next clones only). And a **disk usage gauge** by category, with
  a “Clean up now” button that runs the daily pass at once and reports what left.
- **Verifier suggestions for every ecosystem.** The verifier form proposes exact lines from what
  the clone declares — npm, pnpm or yarn scripts, composer and phpunit, Makefile targets, pytest,
  tox and ruff, `go test ./...`, `cargo test`, Maven, Gradle, `dotnet test` — and, when a compose
  file is there, the `docker compose run --rm <service> …` variant of each test command: the
  commands run on the host, and the container goes in the line.
- **“This run sees your HOME.”** The launch dialogs say it at the moment you click, with a
  **throwaway HOME** box remembered per verifier (also in Settings → Verifiers); the journal says
  which HOME a run saw.
- **The verifier's verdict beside the convergence loop.** After each pass, the verifier carrying the
  merge request runs inside the job and the convergence panel shows its verdict — green, red or
  stale; a verdict that turns red is called out in the journal without stopping the loop. Never an
  exit condition: the score threshold keeps the last word (the roadmap now says so).
- **Plan first, then approve.** A coding session can start with a reading pass that returns a
  plan (files, steps, risks, open questions) instead of code; the project line says *plan to
  approve*, offers to read it, a remark, and **Approve and code**, which resumes the same agent
  session to carry the plan out. With Claude the pass runs in its plan mode whatever the
  secure/yolo switch says.
- **Stop and resume with this instruction.** While a session runs, the follow-up field's button
  stops the pass and sends the instruction back into the same agent session (Claude's handle is
  known before it says a word), or into a fresh one that receives the task and the transcript.
- **The journal stays short, the annex holds the rest.** Agent messages are still cut at 600
  characters and an `Edit` is one line with its size, but each now carries a **“… see”** that
  opens the full text or the diff in a panel; the agent's reasoning shows as a short line too.
- **Jobs run in parallel by themselves** when they touch different repositories or folders: a
  review on one repository no longer delays a session on another. Jobs on the same repository
  keep their order, and jobs launched by hand pass before automatic ones.
- **The first quarter of an hour.** The Reviews tab's start-up assistant has five steps instead
  of three, and works for GitHub as well as GitLab: the **AI agent** (found, simulated on purpose,
  or missing — with a button to set it up and one to retry), the **forge** (GitLab *or* GitHub,
  each with its own button), the repositories, **what your team uses** (Jira, Jenkins, Docker,
  environments: what is ticked unfolds its menu, the rest stays folded — the same preference as
  Settings → General → Menus) and the first fetch. An installation that already had merge requests
  skips the new step by itself.
- **The AI agent is set on screen, and applies without a restart.** Settings → AI session gets
  the agent's binary, its base arguments and the timeout of one call, plus a **Test the agent**
  button: one real, short, read-only call whose expected answer is “OK”. The `.env` (`AGENT_BIN`,
  `AGENT_ARGS`, `AGENT_TIMEOUT_MS`; the old `COPILOT_*` names are still read) is only the default
  for an installation that never touched that screen. Changing the binary drops the sandbox proof
  until the next sandbox test, exactly as for a CLI never verified.
- **No agent found? A banner says so** — at the top of every screen, with the path looked for,
  the install commands for Claude Code and Copilot CLI, and a **Retry** that redoes the detection
  on the spot. The detection used to be cached for the life of the process: installing the agent
  after starting changed nothing until a restart, and the only sign was a mute “dry-run” badge.
- **The folded menus are found by use.** Git, Docker, Jenkins and Links still start folded; a
  door to one of them — “Resolve in Git → Merge” on a conflicting merge request, “See the logs”
  from the brief, a Jenkins job from a card, and a new “this repository has a compose file: show
  Docker” on a repository's row — now unfolds the menu for good, as if the Settings box had been
  ticked. The Jenkins sub-tab of Settings follows its menu. The session dialog's Jira field lists
  **your tickets** as you type, and picking one fills the key and fetches the ticket; the READMEs
  open with what the cockpit is for: N repositories at once, and sessions that start from a ticket.
- **Repository groups.** Settings → Repositories gets *Repository groups*: a name, its members,
  and — folded — the review, fix and modification templates and the standing instructions that
  apply to every repository of the group (empty: the global settings). A review rule can be
  limited to a group, a verifier can cover a group as a whole (worktree; “in place” stays line by
  line), and wherever repositories are picked — a coding or exploration session, a Git action, a
  verifier's coverage — one chip per group adds or ticks all its members. A repository can belong
  to several groups; the oldest group carrying a value wins, and the repository's sheet says where
  each value comes from. Groups travel with the team's data repository; a coverage that arrives
  through the sync waits for approval like any command that runs. Deleting a group disables the
  rules that only targeted it rather than letting them apply everywhere.
- **Approve from the report.** An **Approve** button next to Publish posts the verdict the forge
  reads — a GitLab approval, a GitHub `APPROVE` review — with no comment, never a burst of inline
  remarks. The confirmation states the score against the threshold and the verification verdict
  without forbidding anything; the button then reads “Approved ✓”, read back from the forge, and
  is withdrawn in one click.
- **Resolve or reopen a discussion thread** from the report or the diff viewer, without going to
  the forge. On GitHub the resolved state, which only GraphQL knows, is now read back too.
- **The forge's CI on every card.** A CI badge reads the latest GitLab pipeline or the GitHub
  check-runs and statuses of the merge request — green, red, running — with a link to what broke.
  It is not Mergerie's verdict, which keeps its own badge.
- **Secured or yolo: one switch for what the agent may do, per machine.** Settings → AI session
  now opens with a single choice. **Yolo** — the default of an installation that touched nothing,
  and of an existing database — runs the agent with no restriction from the launcher, every
  flavour and every backend alike: arguments intact (wide-open mode included), no sandbox, no
  allowlist, no refused read, no after-the-fact integrity check; a discreet “yolo” badge in the
  header leads to the setting, and every run's journal opens with it. **Secured** is what the
  previous release's hardening did — the CLI's sandbox once proven, else an allowlist, proven
  read-only for reviews and explorations, leak denials — and its details (sandbox, allowlist,
  “Test the sandbox”) now live under that choice, folded away in yolo. The start-up assistant
  asks the question once, with the tools your team uses. What yolo never lifts, because it is
  the server's limit and not the agent's: the local token on `/api/`, the `Host` allowlist, the
  nonce on protocol blocks, the per-machine approval of what arrives through the sync, the
  agent's allowlisted environment.
- **Four agent backends, and a guarantee level said in plain words.** Next to Claude Code and
  Copilot CLI, **Codex CLI** and **Gemini CLI** are wired — from their documentation, without a
  binary to try them on, and Settings say so (“unverified”) — and any other CLI is **run as is**
  instead of being refused. The backend is detected from `--version`, then from the binary's
  name, and can be chosen in Settings → AI session (or `AGENT_BACKEND`). Every run's journal now
  opens with the level of what its backend can promise — **proven** (sandbox verified here),
  **declared** (the CLI can restrict itself, nothing proved it), **lightened** (no restriction,
  the after-the-fact integrity check is the only net) — and so does Settings. A Copilot that
  cannot restrict a read-only run is no longer refused: it runs at the lightened level, said as
  such; the “leave Copilot unrestricted” checkbox is gone with the refusal it excused.
- **Reviews refreshes on its own.** A new database starts with automatic refresh every
  **5 minutes** (it was off, so nothing ever arrived without a click), and opening the Reviews tab
  runs a discovery when the last one is older than that interval.

- **“Ask the AI” proposes a resolution for every conflict of every file in one go — you still
  validate each one individually.** One button on Git → Merge's conflict screen, not one per
  file: it sends the whole merge to the agent as a single background job, so it sees every
  conflicted file together before proposing anything — a fix that only makes sense read
  alongside a change happening in another file isn't lost by asking file-by-file. Each proposal
  shows up as a third version next to “ours” and “theirs”, with its own “Keep” button — nothing
  is applied on its own, and a conflict the agent skipped simply shows no third version rather
  than a guess. Proposals are kept with the merge, so reopening a file doesn't lose what was
  already asked for. Each proposal also carries the reason behind it, hidden by default behind
  a “See reason” button — the request asks the agent for a short explanation per conflict, not
  just the resolved text. The button asks for confirmation before sending anything, since it
  means the content of every conflicted file leaves for the agent. The full-screen view (below)
  gets a fourth column for the AI proposal and its reason, shown only on a file that has one —
  clicking a proposal there selects it, exactly like a passage on the destination or source side,
  and its text wraps instead of opening a horizontal scrollbar. Each of the four full-screen
  columns can be hidden and shown back on its own — the remaining ones share the freed-up width
  instead of leaving it blank — with at least one always left visible. The full-screen view also
  gets previous/next arrows to jump straight to the next conflict, with a “conflict N/M” counter
  — scrolling by hand through a long file to find the next one was slower than the click itself.
  They stay active even on a file with a single conflict or at either end of the list: clicking
  past the last one, or the only one there is, just re-centers and re-marks it instead of doing
  nothing, so the arrows never look broken.
- **Git → Merge's conflict screen says which version is newer, and gets a full-screen view.**
  Each side of a conflict now shows the date AND time of its last commit on that branch, so
  picking one no longer means guessing which is more recent — two commits made the same day
  would otherwise have looked identical. “Keep both” now names the two branches and the
  order it applies them in (it was “in this order” with no order shown). A new “Fullscreen”
  button shows the whole file three times side by side — destination, source, and the current
  result in the middle — instead of three lines of context per conflict; clicking a passage on
  either side still picks it, and the choice carries back to the normal view on close.
- **A full-screen view for a note page.** Notes → Pages: a button next to Rendered / Two
  columns / Markdown drops the page list and expands the editor to fill the window — the three
  view buttons stay available, so the display can still be switched while reading. Escape, or
  the same button, exits back to the normal two-column layout.
- **Read-only linked projects for a coding session.** The session dialog's Advanced section
  lets you add other repositories as context — the AI reads their API, schema and contracts to
  code correctly in the projects it modifies, without ever being allowed to change them. A
  repository (with search) and an optional branch, mounted read-only for the duration of the
  pass and reset afterwards, the same mechanism as a review's linked projects. Coding only; a
  repository already a coding target of the same session cannot also be linked read-only.
- **Schedule a session for a date and time.** The session modal — coding, exploration and
  off-repo alike — has a “Launch later, on” field: fill it and the primary button becomes “Create
  and schedule”; the session is created and waits, its card showing the date with a cross to cancel
  it. Editing the session shows the date and saves it with the rest. A waiting follow-up can be
  scheduled the same way (“Or send it on…”): it then goes out by itself at that moment, whether or
  not the “automatically at the end” box is ticked — a follow-up has one trigger, never two. Launching
  a session by hand cancels its date, a date already past is refused, and the date belongs to the
  workstation that set it: that one launches, and catches up at the next minute if it was switched
  off at the time. Free questions are not schedulable.
- **“Check all” / “Uncheck all” on the branch explorer's repository picker**, with a running
  count of how many are ticked (Git → Explorer of branches). Matches what “Git commands” already
  offered on its own project picker.
- **The footer's “journal” button turns amber and pulses while a job still runs behind it.**
  Hiding the log panel (“masquer”, or its own auto-collapse a few seconds after a job finishes)
  left the button looking the same whether the job was still working or long done — it now marks
  “still running” separately from “done” (green) and “failed” (red).
- **A session error's remedy buttons (“Catch up with the base and retry”, “Resolve the conflict”,
  “Start from a fresh agent session”, “Re-clone the repository”) explain themselves on hover.**
- **A coding session's project line shows the same “in conflict” tag as the merge request queue**,
  next to “Update with {base}”, when the forge has actually flagged a conflict — not just any
  rejected push. The button offered the fix already; nothing said why it was there.
- **“Send a follow-up” now shows up on a project that stopped without coding, as long as its AI
  session is still alive.** An AI that pauses to ask “should I continue into the next batch?” in
  plain text (no structured question) had nothing committed, so the project landed in “error” —
  and with it, the one button that could actually reply to that pause and say “continue”.
- **“Update with {base}” now says when it's done, and that a force-push is next.** It runs in the
  background (the AI may need to settle conflicts), and the only sign it had finished was a
  button quietly changing label on a card that redraws itself every second and a half. A toast
  now follows that one job to its end, success or failure, instead of leaving it to be noticed.

- **The report-link comment can say how many findings the pass carries.** Three new variables in
  the comment template — `{blockers}`, `{majors}` and `{minors}` — give the number of blocking,
  major and minor findings of the pass, counted as on the report card (findings the pass saw
  resolved are left out). “Review ready: {url} — {blockers} blocking, {majors} major” tells the
  author whether there is anything urgent without opening the report. And the variables are now
  **listed under the field**, where you look while typing, instead of hiding in a tooltip.

- **The screen follows your team's work after a sync.** A merge request a teammate reviewed
  moves from “To review” to “Reviewed” on your open screen, with its counters and menu badge; the
  same goes for an open report, todos, notes pages, questions, agents, verifiers, review rules,
  team settings and stats — with the manual sync buttons and with automatic sync alike, without
  reloading the page.
- **Shared items say who shared them**: “shared by Claire” or “shared by me” on sessions,
  questions, notes pages and todos.
- **An open notes page no longer overwrites a teammate's edit.** If a sync brought their version
  while you were typing, a banner names them and lets you take their version or keep yours;
  nothing is saved until you choose.
- **“How many iterations already?” is answered without opening “Agent's response.”** The
  session's follow-up button now carries its own count in its label — “Send a follow-up (2)” —
  on every session, question and off-repo card. Inside “Agent's response”, each iteration shows
  its token count, and the list's heading adds up the tokens of every iteration shown below it. A
  follow-up can also be written and sent right there — no need to close the view, find the card
  again, and reopen its own form to ask for the thing you were just reading about.
- **Stats → “Findings that keep coming back” gained a cross-repository twin.** The existing
  card only ever compares a finding against merge requests of the *same* repository, so a
  finding raised twice on one repository and once on another never reached its threshold of
  three anywhere. The new “The same findings, across repositories” card catches exactly that
  case (three merge requests, at least two repositories) and proposes a rule scoped to no
  repository and no file path — a `**` trigger, since two unrelated repositories share no path
  prefix worth deducing.

### Changed

- **No more “yolo” badge in the header.** The agent mode is read and changed in Settings → AI
  session only; every run's journal still opens with it.
- **`npx mergerie` writes its `.env` in `~/.mergerie/`, next to the data**, not in the folder the
  command happens to be run from — a file written in one project folder was silently ignored when
  the command was run from another. It is now a dozen lines: the agent found, the port, the
  dry-run switch. A `.env` in the current folder still overrides it, and the shell wins over both.
- **A repository's forge is recognised by its host.** Pasting a GitHub Enterprise address on a
  host without “github” in its name used to add it as a GitLab repository; the address is now
  compared with the hosts configured in Settings → Git first.
- The guide opens with a **table of contents** and a **“First real review in 5 minutes”** section;
  the npm description says GitHub too.

- **Repositories join Docker, Jenkins, Git and Jira on the local side.** Which repositories you
  follow no longer travels through the team's data repository: adding one used to make it appear
  on every machine, with its cloning and its merge-request discovery starting there too — on that
  machine's own token — the moment anyone synced, with no checkbox to decline it. Each machine now
  keeps its own list and syncs only the repositories on it. A merge request, a review rule or a
  verifier's coverage still designates its repository the same way for everyone once discovered,
  so a team still reads the same history on the repositories it follows on both sides. Repositories
  already sent to a team's data repository are removed from it once, on the next start — otherwise
  they would sit there and land back on a colleague's machine at their next sync.
- **The screen's code is now organised by screen and by layer** (`public/js/core/`,
  `public/js/ecrans/<screen>/`, `public/css/`, `public/i18n/`, `public/html/` — see PLAN.md).
  Nothing changes on screen: same tabs, same shortcuts, same labels, same behaviour. What changes
  is where a thing is found: one short file per screen section instead of a twenty-five-thousand-line
  `app.js`, one dictionary file per family with French and English side by side, one stylesheet
  per screen, one HTML piece per tab and per modal, and a check that refuses a file missing from
  the page or a call crossing a screen's boundary undeclared. A browser's error names the file.
- **The session form keeps “The AI may ask me questions” in plain sight, and starts with
  “Advanced” folded.** The box has left the Advanced accordion: whether the AI may stop and ask
  is a decision you take for each session, not a setting to go looking for — it now sits above
  “Launch later”, in the coding, exploration and off-repo forms alike. The accordion (commit
  message, agent session to resume, skills) is folded by default so the form fits the screen; one
  click unfolds it, and editing a session unfolds it by itself when one of its fields holds a value.
- **Scheduling a session's launch now uses a date field and a time field, side by side**,
  instead of one combined field — each opens its own native picker (a calendar, a clock), and
  both stay just as typeable by hand. Filling only one of the two is signalled under the field
  that's missing, the same way a passed date already was.
- **The default review prompt (Settings → Review, when the field is left empty) now asks for a
  structured report**: findings ranked 🔴 blocking / 🟠 important / 🟡 minor, an overall score
  calibrated on named anchors (a score ≥ 7 excludes any remaining blocker), a “what's good”
  section and a merge checklist — instead of one free-form paragraph. A review prompt already
  customized in Settings is untouched; installations still on the previous default pick up the
  new one automatically, in their configured language.
- **A session card in Dev IA says exactly when it finished** — date and time, e.g. “finished on
  09/23/2026 at 08:34” — instead of a relative “yesterday”/“the day before yesterday” that only
  told you it was recent, not which of several same-week sessions came first. The relative wording
  still shows up on hover, like every other date in the app.

- **The server's code is now organised by layer** (`src/app/`, `src/jobs/`, `src/db/`,
  `src/agent/profile/`… — see PLAN.md). Nothing changes on screen or in the API: same routes,
  same database schema, same behaviour. What changes is where a thing is found: one file per
  route domain instead of an eight-thousand-line `server.js`, one schema slice per domain, one
  runner per job kind, and a check that refuses an import going the wrong way. A fork or a
  reader of the code finds each piece in a folder that names it.
- **Code contributions are closed.** Mergerie is written by one maintainer, who stays its only
  rights holder — that is what keeps the project free to evolve its licensing, the AGPL staying in
  place. Pull requests on the GitHub mirror are now closed automatically with a note explaining
  why. Issues remain the place for bugs, ideas and
  translation errors; CONTRIBUTING.md says what a useful report carries, and asks for the fix in
  words rather than as a patch, for the same reason.

### Removed

- **`npm run pipe` (`src/cli.js`).** That smoke test wrote a fake forge address and token into
  the *real* configuration and a fake repository into the real database whenever
  `MERGERIE_DATA_DIR` was not set. `npm run demo` and the end-to-end suite cover the same path,
  isolated.
- **Voice dictation.** The microphone on text fields, its Settings → Voice dictation screen, the
  local whisper.cpp engine (and its install scripts), the OpenAI-compatible and browser providers,
  and every setting that configured them are gone. Text fields go back to typing and pasting only.
- **The dollar cost of a session, everywhere it showed up** — the sessions list, “Agent's
  response” — is gone; only the token count remains. A dollar figure only ever came from a
  backend willing to report one, didn't compare from one month to the next as prices moved, and
  duplicated the token count sitting right next to it. Tokens alone are shown now, consistently
  with what Stats already did.

### Fixed

- **Journal lines shown twice.** Two overlapping polls of the journal could read the same cursor before
  either advanced it and append every line twice; a single poll runs at a time now.
- **A review's stored diff survives a re-read of the shared data.** Re-reading the shared format
  (after a version upgrade, or a sync that only brought new report versions) reset the local diff
  of every review; the screen then recomputed it from the clone, and the demo, which has no clone,
  showed an empty diff and lost the remarks placed on it. The diff now stays as long as the review
  still points at the same report version.
- **Journal stuck on “done” after re-reading a past job.** Reopening a past job's log from Activity
  pins the view; a job launched afterwards (approving a plan, a rerun…) then wrote into a hidden pane
  and the banner never said “in progress” until the page was reloaded. A new job now takes the view.

- **A question asked on a review report, and its answer, are never shared with the team** —
  they used to travel with the team's data repository unconditionally, on the theory that the
  report itself is team work. The report still is; a personal question about it, and what the
  agent answered, now stay on the machine that asked, like a session's own follow-ups.
- **Scrolling to the top or bottom of a review report, or of the merge request list next to
  it, now keeps scrolling the page**, instead of stopping dead and forcing the mouse out of the
  panel to reach the rest of the screen. The list used to hold the wheel at its own edges on
  purpose, to keep a short scroll there from jumping the whole screen — but getting stuck inside
  the panel turned out to be the worse annoyance of the two.
- **The “in conflict” tag and the “Update with {base}” button no longer outlive the conflict
  they pointed at.** A successful catch-up replays the session's commits on top of an up-to-date
  base — resolved, locally — but the flag behind both stayed set until a push and the forge's
  next sync caught up, so a card kept offering (and warning about) a conflict already gone.
- **A merge request merged directly on the forge no longer loses its link to the coding session
  that opened it.** Merging from the session's own “Merge” button recorded the link; discovery,
  which is what actually notices a merge done anywhere else (GitLab's UI, another teammate), only
  ever updated the merge request's own row — never the session's. Once the forge stopped listing
  it as open, the project's link to it vanished from the session card, and “Create the MR”
  reappeared on a branch that was already merged. Sessions that already lost that link before
  this fix are repaired automatically on the next start — nothing to do.
- **A coding session that fails now says why, instead of “claude failed (code 1): ” with nothing
  after the colon.** In streaming mode, the CLI's explanation for a failed run arrives as a
  `result` event on stdout, not on stderr — the error message only ever looked at stderr, which
  is essentially always empty there, so the actual cause (an API error, a service outage…) was
  visible only in the job's full log, never in the error itself.
- **The “in conflict” badge on a merge request card had the wrong shape.** It shared its class
  name with an unrelated block on Settings → Sharing (a kept version of a data-sync conflict),
  which leaked that block's square corners, padding and background onto the badge. Renamed the
  Sharing screen's classes to stop the collision — same conflict-resolution UI, unrelated pill.
- **“Catch up with the base and retry” now offers something to catch up on plain push rejections
  too, not only forge-flagged conflicts.** The button appeared on any rejected push, but the
  project card's own “Update base” action only showed up once GitLab had flagged the merge
  request as conflicting — a plain non-fast-forward push (no forge-side conflict yet) left the
  button with nothing to click, and a “not available here” message instead.
- **The assembled page tolerates CRLF line endings in `public/index.html`.** A checkout with
  Windows-style line endings made the `<!--@include …-->` markers stop matching entirely, serving
  the bare shell with none of its screens or modals filled in.
- **Reviews: sorting by lowest score now sorts.** “Lowest score first” left the list in arrival
  order, and “Blocking first” did not break ties by score either.
- **Reviews: “ready to merge” no longer includes low-scored merge requests.** A merge request
  scored 2/10 with a green verification was listed as ready; the list now applies the same score
  threshold as the morning brief. The copied reference of a scored merge request shows its score
  properly.
- **Reviews: “Search for new MRs” updates the counter and the Review button.** On an empty queue
  they stayed at 0 and greyed out above the merge requests just found.
- **Reviews: the “To review by me” chip appears in the “To review” queue**, where review requests
  wait — it only looked at reviewed reports.
- **AI dev: “Resume in terminal” is offered on free questions and out-of-repo folders** again;
  the list never carried the command.
- **AI dev: the verifier list follows the projects of the session form** when a project is added
  or removed, not only when a repository is changed.
- **AI dev: choosing “none” as the verifier of a coding session now sticks**, in editing and in
  duplication alike. Reopening or duplicating the session brought back the single verifier that
  covers its projects, silently undoing the deliberate choice to run without one.
- **Agents: “Sessions” on an exploration agent opens the Exploration list**, filtered on that
  agent, instead of an empty Coding list.
- **Agents: “Duplicate” and “Code” on an agent awaiting approval say why they are refused**
  instead of reporting an unexpected error.

- **Stats: the period and repository filters apply to every block.** Token cost and the
  sent/received ratio now follow the period; “Per project”, recurring findings and the green rate
  follow the chosen repository. The repository list is filled even when Stats is the first screen
  opened, and an exploration among the most expensive sessions opens in the Exploration list.
- **Settings: a review rule added without choosing a repository applies to all repositories**, as
  its help says — it was silently limited to the first one.
- **Settings: editing a verifier keeps its environment variables.** The form opened with the field
  empty, and saving it again erased the values stored on this machine.
- **Git: “Select all” in Git commands ticks the projects** instead of doing nothing, and the merge
  work screen names the merge request it belongs to, like the running-merges list.
- **Jira: a short outage no longer hides the Sprint filter or the workflow statuses** until the next
  restart; removing a field-filter criterion keeps the filter menu open; “Make the AI code” offers
  the ticket's screenshots; the comment box offers to insert the links of the ticket's merge
  requests; and changing a status or un-watching from the Watched list refreshes that list.
- **Notes: the todo add bar understands the short syntax it advertises** (`@tomorrow`, `!!`, `!217`,
  `PROJ-12`), and the hint shows it as code rather than raw tags. A ticket linked from a note or a
  todo opens that ticket, not the first of your list, and the share button is there from the first
  visit to Todos.

- **A window opened from another window now opens on top of it.** “Add to todos” and
  “Investigate” from a Jenkins job's window opened behind it, out of reach of the mouse.
- **Jenkins: “My branches” and the `!iid` tags work when Mergerie opens straight on Jenkins**,
  without visiting Reviews first — a remembered “My branches” used to empty the list.
- **Docker: “Put in the grid” appears for a local project again** — the server call behind it
  always failed.
- **Links: the copy button of a grid cell can be clicked** — it sat under the edit pencil.

- **Activity: “Retry” is offered on a failed or stopped job**, as in the log banner, and
  double-clicking a log line opens the merge request it is about. The banner counts only the jobs
  still running (“2 jobs running” with one stopped and one running).
- **A pasted link wins over the last tab and over the morning brief**: the object opens in front,
  instead of in a hidden Reviews tab.
- **Keyboard: Enter opens the selected report**, and Enter on a branch chip only copies its name —
  it also started the review of another merge request. The palette opens a watched ticket
  instead of the first of your list. The footer's “stats” mode is shown correctly after a reload.
- **Sync: a push refused at every attempt (protected branch, read-only access) is reported**
  instead of showing “up to date” forever, and a new sync cadence applies without a restart.
- **Sharing: only its author can unshare or delete a shared note page or todo** — from a
  colleague's machine it removed the file from the shared repository, for everyone. Editing
  stays open to the team, as before.

- **Settings: saving no longer writes back a team setting a teammate changed meanwhile** — the
  form now sends only the fields you changed.
- **Sync: a review report deleted by a teammate is deleted here too**; it survived, still
  openable, next to a merge request back in “To review”.
- **“Ask the AI” on Git → Merge no longer fails the whole request over one unreadable path** —
  a submodule whose commit pointer diverges between the two branches, for instance, is a
  directory on disk, and reading it as text used to throw Node's raw `EISDIR`, failing every
  file's proposal along with it, not just that one. That path is now skipped like any conflict
  the agent can't resolve, and opening it by hand reports a clear message instead of the raw error.
- **A finding git had confirmed fixed no longer flips back to “gone, unverified” on the next
  pass, and the review card no longer counts it as still blocking.** Once resolved, it stayed in
  the comparison pool for every future pass; the next one, having nothing left to change at that
  already-fixed line, found no trace of it in its own diff and downgraded it to “disappeared” —
  forever after, since each pass carried the same stale finding into the next. A resolved finding
  now leaves the pool for good, the way a merged branch leaves a to-do list.
- **The merge dialog no longer offers to advance a Jira ticket that doesn't exist.** The ticket
  key is guessed from the title or branch (e.g. a branch named after a word that happens to look
  like a ticket key), and when a fetch of that key had already failed — wrong guess, deleted
  ticket, no access — the dialog still proposed “move TICKET-1 to its next state and drop the
  merge request's link on it” for a ticket that was never there. A key already known to fail no
  longer counts.
- **A coding session's card no longer offers “Tell Jira” for a ticket that doesn't exist**, same
  root cause as the merge dialog above: the button used to test the branch name against a bare
  “looks like a ticket key” pattern, with no idea that a fetch of that very key had already failed
  at discovery. It now reads the same, error-aware ticket key the ticket badge already used.
- **“Clean up now” (Settings → General, disk usage) now asks for confirmation before it runs.**
  It deletes old job logs, slims down long-closed merge requests (previous versions, stored diff,
  questions, working folder) and compacts inactive clones — all irreversible — but a bare click
  ran it immediately, with no more warning than any read-only button on the same screen.

### Security

- **Note on the default.** The agent restrictions below apply in **secured** mode, which is now
  chosen in Settings → AI session; the default of an installation that touched nothing is
  **yolo** (no restriction of the agent). The server-side limits — local token, `Host`
  allowlist, protocol nonces, per-machine approval, allowlisted environment — hold in both.
- **The API on `localhost` now belongs only to your browser.** A second, local-only session
  token — separate from the one an exposed server already required — closes every `/api/` route
  to any other process on the machine: an AI agent's own shell, a verifier command, a script run
  by a dependency under test. Nothing to configure; it's issued and renewed automatically.
- **Coding sessions no longer run the AI agent in an unrestricted (“yolo”) mode.** Settings →
  AI session has a new **“Test the sandbox”** button: it runs a real check (a blocked write
  outside the working folder, a blocked network call) and only turns the CLI's own sandbox on if
  both are confirmed blocked — never a checkbox on trust. Until verified, or on a CLI that
  doesn't support it, Mergerie falls back to a command allowlist; the old wide-open mode still
  exists but is now an explicit, clearly-flagged opt-in, never the default. Copilot CLI's own
  `--deny-tool`/`--allow-tool` are now used when available, and a read-only session on a CLI that
  can't prove it's restricted is refused rather than assumed safe.
- **The team data repository can no longer be made to silently rewrite a review verdict, push
  on your behalf, or run with a weaker git setup than a code clone.** Verdicts and attachments
  synced from a colleague are fingerprinted the same way reports already were; a session's
  “push automatically” flag stays a setting of your own machine; the sync itself now runs with
  the same hardened git invocation (no hooks, no `fsmonitor`, filtered environment) as any other
  clone, and a `.gitmodules` file in the shared repository suspends the sync instead of being
  checked out.
- **Text an AI agent reads — a merge request description, a Jira ticket, a previous report — can
  no longer forge one of the agent's own protocol blocks** (its findings, its questions, the
  repository it names, the agent it proposes to create). Every such block now carries a nonce
  tied to the run that asked for it, on top of the existing data-tagging; a look-alike block a
  piece of text might contain is neutralised regardless.
- **Follow-up hardening, from an internal review of the changes above:**
  - The local session token closed `/api/` requests case-sensitively; `GET /API/config` slipped
    through unrouted case-insensitively by Express itself. Both the local token and the
    cross-origin guard now compare paths without regard to case.
  - The nonce carried by an agent's protocol blocks was derived from a plain hash of a
    sequential database id — guessable in advance for every plausible id. It's now an HMAC keyed
    by a per-installation secret that never leaves this machine and is closed to the agent itself.
  - A verifier command approved for the unsandboxed write allowlist granted the whole program
    (`npm test` opened all of `npm`, including `npm publish`; `node script.js` opened `node -e`).
    Only the exact approved command line is granted now.
  - A verification synced while still running (before it has a verdict) no longer has its
    fingerprint locked in — syncing mid-run used to make the real, later verdict look like a
    silent rewrite and get rejected.
  - “Test the sandbox” could mark the sandbox verified from an offline machine, since any failed
    network probe — including “no network at all” — looked like “the sandbox blocked it”. It now
    checks the network works *outside* the sandbox first.
  - An automatic verifier's outbound network was briefly cut off (`unshare` on Linux,
    `sandbox-exec` on macOS) for the duration of this work, then removed again: cutting the
    network also cut access to `localhost`, breaking any verifier whose commands reach a
    database, Redis, or a `docker-compose` service there — with no way to opt back in. Automatic
    verifiers keep the network open; what still closes this path is the local session token
    above and the throwaway `HOME` they already ran under.
  - A second review pass caught two of its own fixes: the “verification synced mid-run” fix
    above had left a hole where a verification whose verdict was already locked in could be
    erased by resending it without a verdict; and narrowing the injection-marker regex to known
    names had dropped its case-insensitive flag along the way, so `<<<findings` in lowercase
    slipped through neutralisation. Both are closed now.

A security review of the whole tool, and what came out of it. Most of it is invisible when all goes
well; a few things now ask for a click or a setting, and those are listed first.

**What you may notice**

- **Exposing the server now requires a token.** With `HOST` set to anything but a loopback address,
  Mergerie refuses to start without `MERGERIE_ACCESS_TOKEN`; the browser enters it once on an
  `/acces` page, scripts send it as a `Bearer` header. On `localhost`, nothing changes.
- **Reaching Mergerie through a host name** (reverse proxy, `/etc/hosts` entry) needs that name in
  `MERGERIE_ALLOWED_HOSTS`; anything else gets a 421. `localhost` and IP addresses always work.
- **Code that arrives through the shared data repository waits for you.** A verifier whose commands
  changed, an agent whose permissions or schedule changed, the automatic reviews switched on by a
  colleague: each is marked “to approve”, shows what changed, and does not run on your machine until
  you click **Approve on this machine**. The click approves what the screen showed: if sync brings yet
  another version in between, it is refused and the new one is shown. Every change that counts is
  listed — “all the project's authors” for automatic verifications, an agent's skills and subagents
  with their tools. What you create or edit yourself is approved on the way, and everything that
  existed before this version is taken over once.
- **Reviews, explanations, questions and explorations run the agent read-only.** The broad mode from
  `COPILOT_ARGS` (`--dangerously-skip-permissions`) no longer applies to them; the report comes back as
  the agent's answer. Coding sessions keep your mode but lose web fetching, `curl`, `ssh`, `git push`,
  `git remote` and `git config`. With Copilot CLI, which has no tool list, the run log says the read is
  not restricted.
- **Converging or coding on a branch that changes `CLAUDE.md`, `.claude/`, `.mcp.json` or
  `.github/copilot-instructions.md` stops first** and names the files: that branch would rewrite the
  rules of the agent about to work in it. Confirm once for that content; a new push that changes them
  asks again.
- **“The merge request's author” is now recognised by the forge username only**, not by the
  display name, which anyone can change to someone else's: the display name is kept as a fallback
  for a merge request discovered before its username was recorded.
- **Automatic verifications run only on your own merge requests by default**, never on a draft or a
  fork, with a throwaway `HOME`. “All the project's authors” is a new explicit choice in Settings →
  Verifiers.
- **Two new AI bounds** in Settings → AI, set per machine: at most N turns per agent session (200
  by default) and an optional daily spend cap. They do not travel with the team settings — one push
  could otherwise lift both on every machine.
- **The git palette is an allowlist** of everyday subcommands (status, fetch, pull, push, log, diff,
  branch, checkout, rebase, stash, tag…). Entries outside it — `config`, `bisect`, `submodule`, an
  option that runs a program or writes outside the repository — are refused when saved and when run.
- **“Test” with a changed address requires typing the token again**: the saved token is only ever sent
  to its own address.
- **The backup README no longer claims the tokens are removed**: the archive carries the database,
  tokens included, and now says to keep it like a password.

**What closed without asking anything**

- Another website open in your browser can no longer drive Mergerie: `Host` check against DNS
  rebinding, `Sec-Fetch-Site` check on the API, a strict Content Security Policy, `nosniff`,
  `no-referrer`; the backup and the data repository preview became `POST`s.
- The forge token is no longer written in the clones' `origin` URL, where the agent could read it: it
  travels as an HTTP header in the git process's environment only, and existing clones are cleaned at
  startup. Every git command runs without hooks, `fsmonitor`, external diff or `textconv`.
- The agent's environment is an allowlist — nothing from Mergerie's `.env` — and its file tools cannot
  read the database or the `.env`.
- Text from elsewhere (MR title and description, Jira ticket, previous report, exchanges from another
  machine, domain cards) enters the prompt framed as data, between tags a text cannot close. Automatic
  posting waits for a complete findings block; convergence reads its score only from the requested
  “Overall score: X/10” line.
- Importing the shared repository validates each file (types, closed lists, 8 MB, no symbolic link) and
  refuses silent rewrites of append-only documents; a verifier's local folder no longer travels. Each
  review rule shows who set it.
- Files supplied by others (attachments, note captures, ticket images) are served through one careful
  door: only raster images and PDFs display, the rest downloads, under `nosniff` and a `sandbox` CSP.
- Docker actions only run in a compose folder found under your local folders; the data repository
  address refuses `http://`, `ext::` and friends; Docker drift masks secrets by value, not just by name.
- “Stop” now kills the whole process group, grandchildren included.
- The CI pins its actions by commit and runs with a read-only token. A `.env` in the current folder
  that picks the agent binary is flagged at startup.
- The data folder is created readable by you only.

## [1.7.0] - 2026-09-18

### Added

- **“The merge request's author” can be the runner of the automatic reviews.** Until now the
  automatic reviews and verifications needed a **designated machine**: one person paid the AI
  calls for the whole team, and nothing ran while that machine was off. The runner list now
  offers a second answer — **the author** — and the decision stops being global: each machine
  takes only the merge requests whose forge account is its own, on its own subscription, and
  leaves its neighbour's alone. The account is the one behind that forge's token, matched
  against the merge request's author on the username **or** the display name, since GitLab and
  GitHub do not store the same one. If that account cannot be known (no token, forge
  unreachable), the machine runs **nothing** and says why in the log — better nothing than the
  same review twice on every machine.

- **Publish the *link* to a review report, instead of the report.** Six hundred lines of report
  copied into a merge request comment: nobody reads them, and the next pass posts six hundred
  more. When your team shares a data repository, the report already lives there in Markdown —
  rendered by the forge like any other file. A new button on the report, **“Publish the report
  LINK”**, posts a three-line comment pointing at that address, with the score and the pass
  number. One copy, read by everyone in the same place, and a merge request that stays readable.
  The button only exists when a data repository is configured — without one there would be
  nowhere to point. The sync runs **before** publishing: a link to a file still sitting on your
  machine would send the team to a 404, which is worse than no comment at all, so if the
  repository cannot be sent the screen says why and nothing goes out. A repository on a local
  path (a shared drive, a USB key) has no web address, and the button says that too rather than
  inventing a link. The address is computed from the file the report occupies — never taken from
  the browser — and a token carried in the clone URL never reaches the comment.

  **And it says when it already went out.** Like the report button, this one turns into
  “Publish the report link again” and carries the date of the first send — except the date is
  read from the comments the team shares, so it also stops you when a **colleague** published
  that pass before you. Publishing again is not a correction: it puts a second comment in front
  of the same report.

  **And it can happen by itself.** Under “Automatically post the review report on the MR”, a new
  checkbox — **“Post the link to the report, not the report”** — changes what that automation
  sends: three lines instead of six hundred, on every pass. It does not decide *whether* the
  author is told, only the form; the checkbox above still decides that. And if the link cannot
  be made — no data repository any more, a repository on a local path, a sync that will not go
  through — the **report itself is posted** and the job log says why the form changed. Staying
  silent would leave a review with no reader, which is not what ticking the box asked for. The
  line only shows when a data repository is configured.

  **And the text is yours.** Under the two checkboxes, a **comment template** — a team setting,
  so everyone posts the same thing. Left empty it is the shipped message, which follows the
  interface language; filled, it is taken word for word, with `{url}` (required), `{note}`,
  `{v}` for the pass number, `{iid}`, `{project}` and `{title}` substituted, and any variable
  it does not know left exactly as written. An empty field shows the shipped message as its
  placeholder rather than making you publish once to find out. A template without `{url}` is
  refused when you save it, not when it publishes: it would announce a report without saying
  where it is, on the merge requests of the whole team.

### Changed

- **The menu bar starts with the everyday work, and folds the rest away.** Eleven entries is a list
  you stop reading. Git, Docker, Jenkins and Links are conveniences — you go there the day you need
  them, not ten times a day — so they now start **folded**, leaving Reviews, AI Dev, Agents, Notes,
  Jira, Stats and Settings in the bar. Nothing is disabled, removed or hidden from the product: the
  screens, their data and their shortcuts are whole, and one tick in **Settings → General → Menus**
  brings a menu back for good. “Restore the original menus” returns to that starting point rather
  than showing everything. If you had already arranged your own bar, it is left exactly as you set
  it — the new default only applies to a bar nobody has touched.

### Fixed

- **Review reports read as paragraphs again, not as a pile of fragments.** Agents now wrap their
  reports at about a hundred characters, the way they write source files, and each wrapped line
  was shown as a paragraph of its own — with its own spacing — so a report looked like a column of
  broken sentences, and the continuation of a bullet fell out of it. Text written by the AI
  (reports, explanations, answers, session output, domain cards) now follows the Markdown rule:
  consecutive lines make one paragraph, and an indented line continues its bullet. Level-5 and
  level-6 headings (`##### 🟠 IMPORTANT`) are shown as headings instead of raw text. Notes and Jira
  texts keep their line breaks — there, a new line is what the person typed.

- **“Bulk add from GitLab / GitHub” now says what is missing instead of quoting the forge.**
  With no token the button was still there — and rightly so: it tells you what the tool can do,
  which is worth knowing before you have a token. But clicking it went to fetch the list anyway
  and came back with the forge's own words, “401”, “missing token”: what happened, never what to
  do. The modal now names the connection that is missing and carries the door — Settings → Git,
  cursor in the field, and the GitHub button leads to the GitHub field rather than the GitLab
  address.

- **A team setting added by a new version now reaches the machines that were already up to
  date.** Hydration is incremental: it applies the files that changed since the last mark. So a
  setting a new version understands was never read from a file an older one had already
  hydrated — the file had no reason to change again, the mark had moved past it, and restarting
  changed nothing. That is how “post the link, not the report” stayed unticked on a machine
  whose `settings.json` carried it at “1”, with nothing broken and nothing to see. The tool now
  keeps a **signature of what its code understands** — its version, and the list of shared
  settings fields — and re-reads the repository **once** when that signature changes. It adds,
  it never removes, and it does nothing at all when the signature has not moved, so an ordinary
  start costs nothing.

- **`npx mergerie` no longer starts on an agent you do not have.** Without a `.env`,
  `COPILOT_BIN` was “copilot”: whoever had installed Claude Code did not have that binary, the
  tool silently fell back to **dry-run**, and every review came back a fake report — it “worked”
  and was useless. From a clone you copy `.env.example`; under `npx` there is no clone, nothing
  to copy, and nothing saying where the file should go. The first launch now writes one **in the
  folder you run it from**: it looks for `claude` then `copilot` (on the `PATH`, then where the
  installers put them) and points `COPILOT_BIN` at the one it finds, with that agent's own
  arguments. The file is written once, mode `600`, and never rewritten — it will end up carrying
  tokens. The command says what it created, rather than leaving a file to be discovered. The two
  TLS escape hatches are written **commented out**: nobody should turn off certificate checking
  without meaning to. `npx mergerie demo` writes none — it promises to leave nothing behind.

  **And it explains the option that lets the agent act without asking.**
  `--dangerously-skip-permissions` (claude) and `--yolo` (copilot) are not a convenience: the
  agent is called non-interactively (`-p`), so nobody is there to answer a permission prompt —
  without them the work hangs, or everything that would prompt is denied **without a word** and
  the report comes back poorer for no visible reason. A file you did not write carrying
  “dangerously” and no explanation is exactly what should worry someone, so the generated `.env`
  now says why it is there, what it does **not** protect (the agent runs with your rights; the
  option builds no wall around the clone), and offers the narrower
  `--permission-mode acceptEdits` as a commented line — with its price written next to it,
  since under `-p` a denial is silent.

- **The sync indicator no longer says “↑1” just after sending.** The counters were read to
  decide whether to push, and never again afterwards: a successful send left the footer showing
  one commit still waiting until the next round, up to thirty seconds later. They are refreshed
  as soon as the push lands — and so is what reads them to decide, such as “is that report
  really on the forge?”.

- **A `.env` asking for another data folder is now obeyed by `npx mergerie`.** The file was read —
  its port, its agent, its proxy all worked — but its `MERGERIE_DATA_DIR` line was quietly dropped
  and the database went to `~/.mergerie/data` anyway: the command had already decided where the
  data lived before the server got to read the file. It now reads the `.env` of the folder you run
  it from before deciding, and what your shell exports still wins over the file. The two READMEs
  and the guides said the variable was honoured either way; they now also say **which folder** the
  file is looked for in — with `npx`, the one you are standing in when you type the command. And
  since `mergerie demo` erases its data folder before re-seeding it, the command now names that
  folder out loud rather than erasing in silence.

## [1.6.0] - 2026-09-16

### Added

- **`npx mergerie demo` — the tool in one command, with nothing to clone.** The package now ships
  a `mergerie` command: `npx mergerie demo` seeds the fictional database and opens the tool on it,
  in dry-run and with no token; `npx mergerie` is the real thing. Under `npx` the code lives in a
  cache that can vanish at any time, so the data no longer goes next to the code: it goes to
  `~/.mergerie/data`, and the demo to `~/.mergerie/demo`, unless `MERGERIE_DATA_DIR` says
  otherwise. `PORT`, `HOST` and a `.env` in the current folder are honoured as with `npm start`,
  and Ctrl-C stops the server rather than leaving it running on its port. The archive published to
  npm carries the command, the server, the screen and the demo seed — never the tests, the plans,
  the data or the demo video — and `scripts/publish-npm.sh` rehearses the whole thing from an
  empty folder with a throwaway home before anything is published.

- **Share your work with a team, through a git repository.** A domain map costs hours of agent
  time to produce; redoing it on six machines means paying six times for the same thing and
  getting six slightly different answers. Point Mergerie at a git repository — your team's own, on
  the forge you already have — and it keeps the accumulated work there: **review rules, verifiers,
  agents and their map of the code, todos, and the notes pages you tick**, one readable file per
  object. Everyone keeps
  their own instance, their own tokens and their own AI subscription: the requests leave your
  machine and are billed to you, and it is the **result** that is shared. Nothing to install,
  nothing to administer — and you get “who decided what, and when” for free.

  **Joining takes your history with you.** A repository created on the forge almost always comes
  with an initial commit — a README —, and attaching to it brings the team's content down. It also
  sends everything this machine had already accumulated up, in the same gesture: the months of
  reviews and sessions that predate the switch are what the team wants most, and they would
  otherwise have stayed behind while only future work travelled. The screen says how many documents
  went up.

  Day to day you do nothing: every thirty seconds the tool sends what is new and fetches what is
  new elsewhere, and the footer shows `↑2 ↓0`. Offline, everything keeps working — commits stay
  local and catch up on return. When two people change the same thing, the remote version wins and
  **yours is kept**, with two buttons to take it back or keep theirs: never a half-finished rebase,
  never a conflict marker, never a git command to type.

  **Everything the team accumulates travels**: repositories, the review state of merge requests,
  reports and every pass of them, findings, convergence runs, rules, verifiers and their verdicts,
  agents and their map of the code, coding and exploration sessions with their agent passes and
  attachments, free questions, todos, lots, and the team settings. Delete `reviewer.db` and it
  all comes back from the files.

  **Nothing secret ever goes in.** The seven API tokens, the clone folder, the language, the
  dictation engine, this machine's absolute paths, agent session handles, tidied-away sessions and
  job logs all stay here — and so does the whole **Links** tab, which says where you go to work
  rather than what you produced. Every column is classified by name, and the tests refuse a
  secret-looking column that is not declared, because a secret committed to git is permanent.

- **The “AI output” and “diff” buttons show up on a session that came from the team.** Whether to
  offer them was decided from file paths on your own machine, which a received session does not
  have — so they vanished, while every iteration's text sat right there and the branch diff was one
  `git diff` away from the clone (the server already knew how to recompute it). They are now
  decided from what actually travels: the iterations themselves, and the commit the session
  produced. Whether to offer it
  was decided from a file path on your own machine, which a received session does not have — so
  the button vanished while every iteration's text sat right there. It is now decided from the
  iterations themselves, which is what travels and what the button opens.

- **You can open the diff of an iteration a colleague ran.** The patch itself stays on the machine
  that ran the agent — sending hundreds of kilobytes into the team repository to carry something
  entirely recomputable would be a poor trade. What travels is the pair of commits the iteration
  sits between, and that is enough: your own clone recomputes the same diff, to the byte. If your
  clone does not have those commits yet, the screen says so and tells you to fetch the branch,
  rather than opening an empty view.

- **An iteration received from the team no longer claims it changed nothing.** A patch is a file
  on your own machine and does not travel, and “nothing changed” was deduced from “we measured,
  and no patch is on file” — so every iteration of a session that came through the repository
  announced that it had changed nothing, when it had changed everything. The two commit ids do
  travel: equal, the agent committed nothing; different with no patch at hand, we do not know —
  and the screen says nothing at all, which it already knew how to do.

- **A merge request reviewed by a colleague now shows up as reviewed on your machine.** Everyone
  discovers the same merge requests from the forge, and each machine gives them an internal id of
  its own — so the identity of a merge request is (repository, number), not that id. It was the
  id, and the colleague's review was refused on arrival with a uniqueness error: their work simply
  never showed up. The same held for a review, and for a verifier two people had named the same
  thing. Every uniqueness rule in the database is now checked against the registry by a test, so
  the next one cannot be discovered in production, on someone else's machine.

- **Attaching and re-sending now say what they will do, before they do it.** “Clone / attach” and
  the new **Send everything again** both open a summary first: which way the exchange goes, what
  leaves by kind, **what stays on this machine** (sessions and todos are private by default —
  better to learn it here than by looking for your session on a colleague's screen), how many
  documents the repository already holds, and file by file how many will be added, changed or left
  unchanged. Deleted: none — sending writes, it never deletes, and the summary says how many of the
  repository's files it will not touch at all.

  The summary is read, not deciphered: **what leaves and what stays sit side by side**, one line
  per kind with the count on the left, because their opposition is the information; the file
  counts are four figures under them, the zero of deletions included — that one is what you came
  to check. In front of an **empty** repository everything counts as added: the files this machine
  already wrote for itself are “unchanged” on disk and yet all of them will travel, and announcing
  “0 added” before initialising a bare repository would have said that nothing leaves. Building
  the summary questions the remote repository, which takes as long as the network takes, so the
  button spins and the line next to it says what is being waited for.

- **“Send everything again”, because “Sync” only sends what changed.** After a repository emptied
  or truncated by hand, a normal sync put nothing back — the queue of pending writes was empty, and
  nothing said so. The button now exists and is named for what it does. It goes through the attach
  path on purpose: a repository reset by an orphan force-push shares no ancestor with your local
  history, and a plain commit-and-push would be refused.

- **A sync can no longer empty your database.** “A file gone takes its row with it” is right for
  one document: someone deletes a note, it goes away for everyone. Applied to a repository that
  was just reset — a force push, a recreated project, a truncated clone — the same rule wiped
  reviews, sessions, agents and verifiers in one pass, and the database's own cascades took the
  rest. That happened. A pass that would remove more than half of what the repository holds, and
  at least ten documents — or that would leave the repository with nothing at all, which is the
  same accident on a small team — is now refused outright: nothing is deleted, everything is kept, and the
  sync indicator turns red with the reason instead of reporting “up to date”. Deleting three notes
  still works.

- **Todos are personal unless you share them, one at a time.** A todo list is somebody's list —
  the tool already said so by keeping “you have been reminded” local. Yet every todo travelled,
  including the ones nobody typed: the one a Jira watch created, the one an agent left when it
  stopped to ask a question. Those two sources are local, so their todos never leave at all now,
  whatever you tick. A team todo still exists (“review lot X before Friday”) — it is the checkbox,
  not the default. And closing todos when a merge request lands now only closes yours.

- **Eight settings moved from “team” to “this machine”.** Opening the morning brief at launch, how
  often *this* machine polls the forge and Jira, closing your todos on merge, and the four boxes
  ticked by default on a new session: those are habits, not policies. Imposing yours on everyone
  made the tool unpleasant for five people to suit one. Retention stays a team setting, and
  deliberately: a purge removes files from the repository for everybody, so one value keeps a
  machine set to seven days from erasing everyone else's history.

- **Machine paths no longer leak in error messages.** The text of a failed session or a
  verification log quotes `/Users/you/…` happily. It is not a secret, but it identifies a machine,
  and the rule is that none of that enters the repository: those are replaced on the way out by
  `<data>`, `<clones>` and `~`, so the message keeps its meaning and reads on any machine.

- **Automatic reviews and verifications now have a runner, like a scheduled agent.** They are team
  settings and they travel, but every machine has its own queue and its own discovery — so with
  two machines left open, each new merge request got **two** reviews (two versions, two billed
  AI calls) and, with automatic publishing on, **two** comments on the forge. Settings → Merge
  Request now asks who honours them; with nobody named, they run nowhere, and the screen says so
  next to the boxes. On a single machine nothing changes at all.

- **The merge-request author filter is back.** “Mine / the others” had quietly vanished when
  shared data arrived: a second route of the same name was declared ahead of the one that asks
  each forge who you are, so the screen got an answer with no forge account in it and stopped
  drawing the chips. No test was watching that screen; one is now.

- **A verifier's environment values stay on your machine, and what each iteration cost stays
  yours.** A variable on a test command is the natural home of a `DATABASE_URL`, an `NPM_TOKEN`, a
  sandbox API key — and nothing stopped them from being committed, because the safety net only
  looks at column names. A verifier is still a team product: its commands, its coverage, and now
  the **names** of the variables it expects, so a colleague knows what to fill in. The **values**
  live on the machine that typed them, and a verifier that arrives with names you have not filled
  in says so on its card rather than failing later for a reason you would have to hunt down. In
  the same vein, the dollar cost of each iteration no longer travels: spending is already opt-in
  as a daily total, and sharing it per pass gave away by session what the checkbox refuses to give
  by day.

- **A draft never leaves.** Inline remarks you have written on a merge request but not sent yet,
  the text of a follow-up you are still typing, the agent profile you are trying out: none of them
  travel now, whatever the parent's checkbox says. A draft is not a comment — it changes until you
  press send — and sharing them meant two reviewers watched each other write, with the last one to
  save quietly overwriting the other's remarks. What is the product is the **posted** comment, and
  posting an inline remark now records it in the merge request's comment log, where the team can
  read it back without opening the forge.

- **Your sessions are yours until you say otherwise.** A coding session, an exploration, a free
  question: what they hold is not a product the team consumes but the way you worked — the prompt
  as you typed it, the three follow-ups, the question you would not have asked out loud, the
  screenshot you pasted that shows another window, and what each attempt cost. The result is
  already shared through its own channel: the branch and the merge request on the forge, the map
  of the code, the notes page an agent wrote. So sessions now carry the same **Share** checkbox as
  a notes page — unticked — and nothing leaves until you tick it. Their iterations and attachments
  follow the session: it cannot be half shared. Untick it and the whole folder leaves the
  repository. Sessions written before this update become private, and leave the repository on the
  next start. And a session someone else shared can no longer be deleted from your machine — you
  put it away instead; deleting it here would delete their work for everyone.

- **Docker, Jenkins, Git and Jira stay on your machine.** They join the Links tab on the local
  side, and for the same reason: a palette of git commands, a Jenkins job you point at, a
  container you backed up, a ticket you watch — all of that describes a machine, its access and a
  way of working, not a product the team accumulates. Sharing it imposed one person's tooling on
  everyone, carried a log of git actions nobody else can replay or undo, and filled everyone's
  todo list the moment a ticket watched by a single person changed state. Whatever had already
  gone into the repository is removed from it once, on the next start — otherwise it would sit
  there and land back on a colleague's machine at their next sync.

- **A closed merge request takes its title, branches and author with it.** Once a merge request is
  closed those stop being able to change, so they are no longer the forge's alone to tell: they
  travel with it. A machine that has just joined can therefore read its own history — every review
  report opening on a real title rather than a bare number — without needing a forge token at all.
  While a merge request is still open, the forge remains the only source: a title gets rewritten, a
  branch renamed, and two machines would overwrite each other in turns.

- **A closed merge request gets its title, branches, author and merge date back — so the cycle-time
  chart has a past.** Discovery only lists *open* merge requests: anything already closed never
  comes up again. A machine that has just joined the team therefore received reviews on merge
  requests closed months ago and could only show a number at the top of the report — no title, no
  branches, no author. And the cycle-time chart measured from a line in this machine's own
  activity log, written when it noticed the merge, which says nothing on anyone else's machine
  and does not exist at all on a new one. The merge date now comes from the forge — the real
  instant, the same for everyone, and it travels with the merge request — and one catch-up call
  per repository fills in everything a closed merge request was missing, without ever overwriting
  what is already known.

- **The link to the merge request on the forge now travels, and so does its opening date.** The
  forge is authoritative for a merge request's title, branches and SHA — sharing those would make
  stale data travel. Its address and its opening date are the two things that never change, so
  they go with it: a machine that has just joined shows the header's link to GitLab or GitHub
  without having to discover the merge request itself first, and the cycle-time chart has an
  opening date to measure from. (The merge instant is still only known to whichever machine was
  watching when it happened, so that chart fills in as the team merges from here on.)

- **A session's AI output finds its way back.** Each iteration's text travels in its own file, but
  the pointer a session keeps to its latest output is a local path, rebuilt on arrival — and it
  was not being rebuilt, so a session that had come through the repository announced “no output”
  with the text sitting right next to it. Sessions older than the iteration history carry their
  output along with the session itself, since they have no iteration to put it in.

- **A machine that already has the same agent — or note, or repository — can now join.** Install
  the shipped “Librarian” on two machines and each gets its own internal id for it; attaching then
  failed outright with *UNIQUE constraint failed: agent.slug*, and since an import walks the
  registry in dependency order, everything after that point never arrived — sessions, notes, and
  the pointers to the review reports, computed at the very end. The file is named by the slug, so
  two files of the same name are the same document: the local row now adopts the repository's
  identity instead of fighting it. And one document that cannot be posed no longer costs the whole
  pass — it is reported and the import carries on.

- **A review's report now arrives even when it lands after the review itself.** On a freshly
  attached machine, reviews came through but their reports were blank. The report lives on your
  own disk — the path means nothing on anyone else's machine — so the pointer to it is recomputed
  on arrival; but that recomputation only ran when the review row itself was in the same batch. A
  batch carrying only new report passes — a colleague reviewing, or simply two commits — left the
  pointer on the previous pass, or empty. It is now refreshed by both.

- **Shared data has a settings tab of its own.** It used to be three fields between the theme
  picker and the danger zone, in *General*. But this is not a display preference: it is where you
  decide to open your work to other people, and where you come back — to see where the sync is,
  to settle a conflict. *Settings → Shared data*.

- **The footer says when the next sync leaves.** Hover the `↑2 ↓0` indicator and it counts down
  to the next round, second by second — the question you ask in passing, answered where you pass,
  without opening the settings to look up the interval. Click it and the round happens now.

- **Cards say who did the work.** “by Claire” on a review, a session or a verification — read
  from git, which already knows who committed the file. No field to fill in, and nothing at all
  when you work alone.

- **Your AI spend stays yours unless you say otherwise.** A checkbox in Shared data sends a
  **daily total** to the team — never the per-call detail, which would say what you asked and
  when. Off by default.

- **`npm run demo` now shows the sharing too**, with a real local git repository and three
  fictitious authors: the footer counts, the “by <name>” lines and a notes page's History all
  work, because they are the real mechanism rather than a mock.

- **Notes pages are shared one by one, and not by default.** Everything else the tool keeps is a
  product — a review, a rule, a map of the code — and producing one for yourself alone makes
  little sense, so it all travels together. A notes page does not: it is the one place in the tool
  where you write with no reader in mind — a draft, a password pasted for the length of a test,
  what you think of an architecture before you can say it out loud. So each page carries a
  **Share** checkbox, unticked, and nothing leaves until you tick it. Untick it and the page is
  removed from the team repository — and from your teammates' instances, since it was never
  theirs; your own copy stays, whole. Pages already written stay yours. Sharing a sub-page takes its
  parent page with it, and un-sharing a parent takes its sub-pages back — a sub-page alone would
  arrive nowhere, since it is named by its parent — and the screen says so rather than doing it
  quietly.

- **A notes page now has a History.** Who changed it, when, and what changed — read straight from
  the data repository. It needed no new bookkeeping: the information exists because the page is a
  file in git.

- **A scheduled agent has a runner.** Three instances left open would launch the same agent three
  times, and the team would pay three times. The agent form now asks who honours the schedule;
  with nobody named, the agent only runs by hand — which is the default.

- **Every setting now says what it commits: “team” or “this machine”.** Settings were all shown
  the same way, and they are not the same thing. The prompt templates, the thresholds, the review
  policies and the forge address describe **the tool** — two reviews of the same merge request
  written under different instructions are not comparable, so those are meant to be shared. The
  API tokens, the clone folder, the language and the dictation engine belong to **your machine**
  alone. A small badge next to each field says which, in both themes and both languages, and the
  tokens are now stored in a table of their own — one that is never meant to travel. Nothing
  changes in how you use the screen; what changes is that the tool now knows the difference, which
  is what a future shared setup will stand on.

- **The librarian draws, and a note page knows how to show it.** Twenty services described in
  prose is a page you read once: what you actually want to know is who calls whom, and what a
  service's tables look like. The librarian now puts a **“who calls whom” diagram** on the
  general page — one node per service, the arrow saying the means (REST, event, job), databases
  and queues as nodes too — plus a sequence diagram when a flow crosses three services. And each
  repository gets **its own sub-page with its database schema**, read from the **migrations** or
  the models, with the path it came from. A repository with no database says so in one line: the
  instruction forbids it to invent a table, exactly as the investigator is forbidden to invent a
  repository.
- **A ` ```mermaid ` block in a note becomes a diagram.** The renderer used to drop the language
  of a fence, so a diagram was displayed as its own source code. Colours follow the theme, and
  switching themes redraws them — they are baked into the SVG, and a dark diagram on a light page
  is unreadable. A diagram that does not compile **keeps its source on screen** with the error
  above it: notes are written by hand and by agents, and a typo must not take the page down. The
  library is **shipped in the repository** (`public/vendor/`), never fetched from a CDN — nothing
  leaves the machine — and it is loaded **only when a rendering actually contains a diagram**, so
  a page without one costs nothing.

### Fixed

- **A review of a single pass now shows its findings.** The list of findings — one line per
  finding, its severity, the link to the file and the line, the filters by severity — lived
  inside the resolution banner, which only exists from the **second** pass onwards, when there
  is a delta to tell. A review that had only been run once therefore displayed the report and
  nothing else: no blocker, no major, no minor, no way to turn a finding into a draft comment.
  Barely visible while you reviewed your own merge requests — you re-run, you reach v2 — and
  systematic on a review **received from a colleague** through the shared repository, which
  arrives with its single pass. The list now stands on its own; the banner joins it when there
  is something to compare.

- **A merge request no longer produces a commit — and a conflict — on every discovery.** The
  file of a merge request carried `updated_at`, and discovery rewrites every open merge request
  on every pass: same values, fresh timestamp. So every pass changed every merge request file,
  committed one line per merge request, and two machines that had refreshed between two syncs
  collided on **every** one of them — conflicts, a red indicator and a “kept version” for
  documents nobody had touched. That is the promise “conflicts are rare by construction” turned
  against itself, and it made sharing unusable as soon as automatic refresh was on. The
  timestamp stays local now: it says when *this* machine last saw the merge request move.

- **A rebase with two conflicting local commits now converges.** Saving the same note twice
  before a sync makes two local commits. Only the first was resolved: the second made
  `rebase --continue` fail, the rebase was abandoned, the overwritten versions were not even
  kept, and the next round replayed the same scene — the machine stayed “↑2” forever, without a
  word on screen. The rebase now loops until it is done, skipping a replayed commit that the
  resolution has emptied, and it says so if it truly cannot finish.

- **An empty database in front of an up-to-date clone hydrates itself again.** “Delete
  `reviewer.db` and it all comes back from the files” was false: with nothing to exchange the
  round returned before reaching the branch that hydrates, so the database stayed empty until
  someone clicked *Clone / attach*. Worse, in that state the first local deletion swept the
  repository clean of a table nothing protected any more, and pushed it. A round now hydrates
  when this machine never has, and a sweep **refuses** to remove a dozen files for a table that
  holds no rows at all — deleting your last note still removes its file.

- **One malformed document no longer blocks the whole sync, permanently.** Only the database
  write was protected; reading a document back — which writes files, and refuses a path that
  would escape the data folder — was not. One such file and the hydration marker stopped moving,
  so every round replayed the same failure: the whole team's sync held up by a file one machine
  wrote. Such a document is now reported as an orphan, and the rest goes through.

- **A hydration no longer throws away writes that were waiting.** The queue is emptied at the
  end of a hydration — what it just imported does not need re-exporting — but that also emptied
  what was waiting *before*: a row held back because its dependency was not there yet, and
  everything a background job had written that no request had flushed. Those files would only
  have been written at the next change to their row, which is to say possibly never.

- **A review rule that fires on a path, with no branch, now reaches the team.** Such a rule
  (the most common kind: “on `**/migrations/**`, check reversibility”) was written to the data
  repository but refused on every other machine — the file arrived, the row never did, and the
  colleagues kept reviewing without it. It now lands like the others.

- **Opening the code on a review received from the team shows the changed files again.** The
  report arrived, but the code to read it against did not: `review.diff_path` is a path on the
  machine that ran the review, so it never travels — and the two endpoints behind “open the
  code” read nothing else. The colleague got a file tree with **not one file coloured** and an
  empty diff. The diff is now recomputed from their own clone when the file is missing: a merge
  request's diff is not data to carry around, it is a function of two references everyone has.
  It targets the **reviewed commit** while the clone still holds it — the tree next to it shows
  that same commit — and falls back to the branch head otherwise. No fetch as long as the
  references are there: the two calls leave the screen in parallel, and two fetches at once in
  one clone would fight over its locks.

- **And the mirror case: an iteration done by a colleague catches your own agent up.** Your
  session here is resumable, so the agent picks up its own conversation — which never contained
  the colleague's iteration: another agent did it, on another machine. Yours restarted from the
  state *it* had left things in while the branch already carried someone else's commits, and
  nothing on screen said so. Each local iteration now leaves a marker, so the next turn can
  recognise the iterations that came from elsewhere and replay **only those**, under a heading
  that says what happened. Your own conversation is not replayed: the agent remembers it, and
  serving it back would make it doubt what it had already done. Sessions that predate the marker are covered too: an
  iteration that came through the repository is recognised by the file hydration wrote for it,
  so a session started before all this still catches up — otherwise a colleague's iteration
  that arrived before your next local one would have stayed invisible for good.

- **A follow-up sent from the machine that received a coding session now carries the
  conversation.** The agent's session handle only means something in the `~/.claude` of the
  machine that opened it: it does not travel, and it could not. So the colleague's follow-up
  started a **brand new agent** that received `apply this correction` and nothing else — not
  the original task, not one word of what had been said before. What does travel is the
  **iterations**: each one's request and the agent's answer are shared, file by file. They are
  now replayed at the top of the prompt when there is no local session to resume — it is not
  the agent's memory, it is its transcript, and that is all that can cross a machine. Bounded,
  and from the end: the most recent iterations are kept, and the prompt says how many were left
  out rather than implying a complete history.

- **Same for a coding session received from the team: “See the diff” shows the branch again.**
  A fallback did exist when the patch file is missing, but it compared `origin/<base>...HEAD` —
  and HEAD is the branch the clone happens to be sitting on, not the session's. On the machine
  that ran the agent those are the same, so the fallback looked right; anywhere else it answered
  the diff of unrelated work, or nothing. It now targets the session's **commit**, which is also
  the version the file tree beside it shows. The test was passing for that same reason and now
  puts the clone somewhere else first, which is the colleague's situation.

- **A merge request received from the team now arrives with its title.** Title, branches and
  author only travelled once an MR was closed: while it is open the forge is authoritative, and
  sharing a mutable value makes stale data travel. The argument does not survive what it
  produced — a machine that had not yet discovered the MR itself listed it in *to review* with
  **no title at all**, and “See the diff” then ran `git diff origin/null...origin/null` and put
  git's `ambiguous argument` on screen. There is no tug of war: both machines read the **same
  forge**, so they converge; the worst case is a title a minute out of date, and that beats a
  blank line — it is all a machine without forge access will ever have. The current SHA still
  does not travel: it moves with every push, and a stale one is the single value that makes you
  review a diff that no longer exists.

- **Without branches, the diff says what is missing instead of quoting git.** A merge request
  that arrived through the data repository before this machine discovered it has no branches
  yet; the message now names that and points at refreshing the repository's MRs. And a merge
  request whose title is not known yet shows its number alone rather than `!203 —`, with the
  reason on hover: a dangling dash reads as an empty title, the number alone reads as a title
  not known yet — which is what is true.

- **A row that could not become a file no longer vanishes without a trace.** The queue of
  pending writes was meant to hold on to anything that cannot be written *yet* — a review whose
  merge request was just deleted, a pass whose session does not resolve — and retry on the next
  pass. The comment said so; the code removed the row right after, unconditionally, so the retry
  never happened and nothing was logged. Found on a real database: two follow-ups out of a
  session's nine had no file in the shared repository and had never had one, with an empty queue
  and no error anywhere. Such a row now stays queued until it can be written, and a row that can
  never be written says so in the log instead of disappearing.

- **Automatic sync now sends what runs in the background, instead of waiting for a click.** The
  queue of pending writes is drained at the end of every non-GET request, and that is what arms
  the grouped commit. Anything written *outside* a request went through nobody: a merge request
  discovered on its own, a review finishing, a session committing, the Jira watch. Their work
  stayed in the queue, no commit was armed, and the next round found nothing to push — while
  the **Sync** button, which commits first, sent everything. Hence “it only leaves when I
  click.” A round now makes the same gesture as the button. With nothing to commit it costs one
  `git add -A` and an empty `diff --cached`: the price of a loop that stands on its own.

- **“Clone / attach” no longer fails on `index.lock`.** Three things write into the shared
  repository without knowing about each other: the periodic round, the commit grouped three
  seconds after your last write, and the attach you just asked for. Two of them at once and git
  answers `Unable to create index.lock: File exists` — in practice it is *your* gesture that
  fails, because a timer took the lock a second earlier. The guard only protected the periodic
  round against itself. The three now queue: a request **waits its turn instead of failing**, in
  the order asked. A periodic round that falls while something else is working is skipped rather
  than queued — it comes back in a few seconds, and stacking identical rounds behind a slow
  attach would only replay them for nothing.

- **Answering an exploration's question now closes the todo it left behind.** A session that
  stops to ask puts a high-priority todo in your list — the queue is free and nothing will
  restart on its own. It was closed only once no repository of the session was waiting any
  more, which is right for coding, where each repository has its own session and its own
  questions: answering the first does not settle the four others. An exploration is the
  opposite — **one session for all its repositories** — so the question is written on every
  target, and answering once answers for the whole session, which is exactly what the resume
  does when it unblocks the others before relaunching. The count still saw them waiting, and
  the todo stayed open forever as soon as there were two repositories: that is, for the three
  shipped agents, all scoped to every repository.
- **The demo now writes its review in the language of the screen.** The simulated report,
  the explanation and the answer to a question were written in French, hard-coded: an
  interface switched to English showed “Revue — Paiement 3×”, “Points d’attention” and
  “Note globale” under English menus — including on the screenshot that illustrates the
  tool. Every sentence now goes through the shared dictionary, so the language check
  guarantees none is missing on either side, and the score follows suit: `7,4/10` in
  French, `7.4/10` in English, both still read by the screen's score filter. The
  “simulated analysis” banner, which used to be cut over two lines and rendered as two
  stacked quotes, is one again.

## [1.5.0] - 2026-09-13

### Added

- **A documentation agent writes a general page and its sub-pages.** The librarian rendered one
  block: twenty services in a single page is a page nobody re-reads, and splitting it by hand
  undid itself at the next run. Note pages now hold **sub-pages**, one level deep, and an agent
  whose output is a note page decides **itself** whether any are needed, how many, and how to
  split them — the general text stays on the root page, the detail of each point goes to its own.
  Sub-pages are matched **by title** from one run to the next, so a weekly agent updates them
  instead of piling up copies; the ones it stops producing are **kept**, not deleted, because one
  may have been completed by hand, and the run says which. In `Notes`, a sub-page is indented
  under its parent and joined to it by a tree guide, a search that finds one brings its parent along for context, and deleting a
  page says how many sub-pages go with it. Sub-pages are **folded by default** — a column where
  every general page unrolls its eight children is no longer a column you can scan — with the
  count shown on the folded parent; the parent of the page you are reading unfolds on its own,
  and folds back when you leave it, and a search unfolds everything it matched.
- **Reading and writing a note no longer share the width.** Two half-columns cut both: a table
  overflowed the rendered side while a Markdown line wrapped in the middle of a link. A page now
  opens on the **rendered view alone, full width** — notes are re-read far more often than they
  are written — and one click switches to the Markdown alone, or back to two columns. The choice
  is remembered. An empty page opens on the Markdown: there is nothing to read yet.
- **The agents screen counts in tokens, and says what each button does.** An agent's card showed
  the dollar cost of its last run — a figure only some backends announce, absent everywhere else,
  and not comparable from one month to the next as prices move. It now shows what the run actually
  brushed against, in **tokens**, which is measured in every case. A domain agent also shows **what
  its knowledge costs to read**: the map is copied into the request on every single run, so its
  size is a recurring expense, and the `Knowledge` window now gives it **version by version** —
  the only way to notice a v4 that swelled from eight to thirty thousand tokens before every run
  pays for it. Every button on the screen explains itself on hover, saying in particular which
  ones start a session that costs.
- **The two agent modals are as wide as the coding-session one.** `New agent` and `New domain
  agent` opened narrower — a `max-width: 980px` added later silently pulled every wide modal
  back to 980, Jenkins included, contradicting the rule declared right above it. Widening the
  box was not enough: the form inside stayed capped at 720px, so the window grew and its content
  did not. Both now fill the same width, and a repository checklist flows into columns instead of
  scrolling as one tall narrow strip.
- **A job panel no longer swallows the clicks meant for the bottom of the page.** The panel is
  fixed, spans the whole column and stands a hundred and seventy pixels tall; the end of every
  page passed underneath it. It happens for real — a job that ends **in error** never folds away
  on its own, by design, so you can read the error — and what it covered included the action bar
  of the Settings form, hence the `Save` button: measured at 769→801 for the button against
  787→958 for the panel. The page now reserves the panel's measured height, so anything under it
  can always be scrolled clear.
- **Statistics count in tokens too.** The dashboard showed dollars next to the costliest
  sessions and next to each agent; it now reads in tokens like the agents screen, for the same
  reason — a dollar figure exists only on the backends that announce one.
- **`N commits since the map` opens on the commits.** The badge said a domain agent's map had
  aged, never by what: you re-read the map without knowing whether twelve typos or a rewrite had
  dated it, and so without knowing whether the update — which costs an AI call — was worth it.
  Clicking it now lists them per repository, with sha, date, author and message.

- **Ask a question about a review without rewriting it.** Asking why a finding was blocking
  meant `Ask the AI for a change`, which regenerates the report and makes it one version more —
  so the question cost you the report you were reading, and the score could move with it. A
  review now has its own **exchanges**: ask, get an answer under the report, and the report, its
  score and its versions stay exactly as they were. The question resumes the review session when
  there is one, so the AI answers from the diff and its own report rather than reading everything
  again. Exchanges are searchable in the same column view as a session's iterations, and they are
  deleted along with the report they quote.
- **The diff of a single follow-up.** Seeing what one correction changed meant re-reading the
  whole branch diff: by the third follow-up, the three lines you had asked for were buried among
  two hundred. Every iteration of a coding session on a repository now keeps its own patch, and
  `AI output` offers, right under the request, **“See what this iteration changed”** — the same
  screen as the project diff (file tree, whole file with the changes in place), bounded to that
  one pass. **Only the latest measurement is kept** — what you just asked for is what you re-read,
  and every new pass erases the one before it. **Out-of-repo coding gets the same thing**, where
  there is no branch and no commit:
  Mergerie keeps a tracking repository whose `.git` lives in its own working directory, so your
  folder receives nothing — dependency and build folders stay out of the diff, and past a size
  guard rail the measurement is dropped rather than slowing the coding down. Those tracking
  repositories clean themselves up: the ones no session references any more are removed daily,
  the rest are compacted. An iteration that
  changed nothing says so; one older than this addition shows nothing rather than promise a diff
  it does not have.
- **Agents — a new tab, and a different way of launching the AI.** An agent is a *session
  profile*: a role, a scope of repositories, tools, skills, subagents, an output, sometimes a
  schedule. A session launched inside a clone already has the code, the repository's CLAUDE.md
  and its skills; what it does not have, Mergerie does — the twenty other clones, what was just
  merged, and cross-cutting knowledge that lives *between* repositories. An agent run is an
  ordinary session: same follow-ups, same questions, same archived passes, same cost. Three
  rules hold everywhere: an agent never pushes and never publishes on its own, never guesses a
  repository, and never handles conversations between humans.
- **Two agents ship with the tool.** The **incident investigator** takes a trace, a log or a
  ticket excerpt, searches every clone, and names the repository, the file and the line with a
  likely cause — and if nothing matches it says so instead of offering a plausible repository.
  Its report carries a *Fix in <repository>* button that opens a coding session on the right
  one. The **librarian** keeps the service map in a note page — created once, updated on every
  run, never duplicated. Both are editable, and restorable with one button.
- **Domain agents: “where do we handle notifications, here?”, answered once.** Give a subject;
  the cartographer searches the repositories and writes the map — entry points, mechanisms,
  types, configuration, tests, pitfalls. Every quoted path is opened inside the clone: one that
  does not exist is marked *(unverified)* and counted. The agent can then be asked, or asked to
  code with its repositories pre-ticked. It reports what it finds wrong in its own map rather
  than silently fixing it.
- **You know when a map has aged, for free.** The knowledge records each repository's SHA and
  the paths it quotes; Mergerie counts the commits that touched *those paths* since — “7 commits
  since the map”, with no AI call. *Update* relaunches the cartographer with the previous map,
  the reported gaps and those commits (“look here first”); the result waits for you with a
  readable diff, and the agent keeps working from the old one until you validate. The team's
  hand-written notes are carried over by the code, not merely by the prompt.
- **Your skills, listed instead of remembered.** A sub-tab shows the `.claude/skills/` and
  `.claude/agents/` of your cloned repositories and of your home — read-only, Mergerie never
  writes there. In a session they are ticked, and typing `/` in the request offers the skills,
  `@` the subagents. Nothing is inserted without an explicit choice.
- **The log finally says what the AI used, and what it cost.** A skill invocation now appears as
  `» skill <name>`, a subagent as `» sous-agent <name> — <what it was asked>`, and what a
  subagent says is indented so you can tell who is speaking. Actions blocked by permissions are
  reported at the end of the run, and the real cost in dollars is kept alongside the token
  estimate — including per agent, in the statistics.
- **Agents can run on a schedule.** Every day, every week, or every month, at a set time. A slot
  missed because the machine was off is caught up rather than lost, and a daily ceiling bounds
  what may trigger on its own. The morning brief says what ran during the night, and what is
  waiting for you.

- **Any window you type into can be set aside and picked back up.** A modal covered the whole
  screen, so going to check a branch name or a ticket's state meant either giving up on checking
  or closing the window and losing what you had written. Every window with fields now has a `—`
  button in its corner: it minimises to the bottom of the menu, and one click brings it back
  exactly as it was — the fields you filled, the cursor in the field you left, and the tab it
  started from. The chip's cross discards it for good. Windows that ask a question (a
  confirmation, picking a verifier) have no such button: setting one aside would keep whatever
  opened it waiting forever.

- **A Jira ticket's detail now shows the tickets it is linked to.** "is blocked by", "duplicates",
  "relates to" — those links are what says which part you cannot ship on your own, and the card said
  nothing about them: reading them meant reopening Jira. They now sit under the attachments, grouped
  by relation, each with its summary and its status; the wording is your instance's own and follows
  the direction of the link. Sub-tasks and the parent of a sub-task join the same list, a link that is
  done is struck through, and clicking the key opens that ticket in the column you are reading rather
  than in a Jira tab.

- **The remarks and follow-ups you wrote and never sent are picked up by the morning brief.** Three
  inline comments written in the viewer, the window closed to check something else, and the merge
  request merged without them — the quietest loss of work in the tool. The brief now has a section for
  them, oldest first, and the button reopens the viewer where they are sent from. A **draft badge**
  sits on the merge request card and in its report header as well. Same for the **follow-ups** written
  while a session was running and then forgotten; the ones that leave on their own at the end say so.
- **A review report shows the todos already open on that merge request.** It offered to add one
  without showing what existed: two days later you had written the same note twice. They are ticked
  right there — which is the whole point of showing them.
- **A free question becomes an exploration or a coding session**, like an exploration already could:
  the answer named the repository, and nothing carried it further than the screen it was on.
- **“The AI has a question” leads to the session that asked it.** The notification opened AI Dev on
  the sub-tab you last consulted, leaving you to find which of twelve sessions was waiting — while the
  event has carried its identifier from the start. Every notification that names an object now opens
  that object, from the branch explorer, the palette, the brief and the statistics alike.
- **A review report says which notes cite it, and which domain map it touches.** The autolink ran one
  way only: a note led to the merge request, and the merge request had no idea three paragraphs had
  been written about it on Monday. Incoming links are now listed on the report and on the Jira ticket
  sheet, with the excerpt taken around the citation. And a merge request whose diff touches the paths
  a **domain map** quotes carries a badge to that map — which is also handed to the AI as review
  context, so it knows what that corner of the code does instead of rediscovering it.
- **“Investigate” now starts from a red Jenkins console and a failed verification**, not only from a
  Jira ticket. Those are the two places where you actually read a trace; the incident investigator
  opens with it already in the request. On a verification, it sits next to *Fix*: a red test whose
  trace you do not understand is not fixed, it is searched for first.
- **A red verdict leaves a todo behind, and can comment the Jira ticket.** The notification goes by
  and is forgotten; the badge assumes you reopen Reviews. A todo is now created per merge request
  (running the same verification three times updates one row rather than stacking three) and a green
  run closes it. Optionally — unchecked by default, like “Notify Jira” — the merge request's ticket
  also receives a comment when the branch breaks what the base passed: the ticket is read by QA and
  support, who ask “is it tested?” without ever opening the forge.
- **Git operations, fallen containers and finished Jenkins builds finally say something.** Deleting a
  branch or pushing a tag is the most irreversible gesture in the tool and it happened in silence; a
  container going down woke nobody; and the end of a build *you started from here* was only noticed
  if the Jenkins tab had stayed open — when you start a build precisely to go and do something else.
  A background watch on the server handles the last two, once a minute, asking Jenkins nothing while
  no launch is pending and alerting on a *transition* rather than a state. The morning brief picks up
  **the merge left half-resolved yesterday** and the Git operations that failed, and Statistics gained
  an **Git operations** card — the last trace table it ignored: thirty deletions without a failure is
  routine, ten with four refused says you are aiming at protected branches.
- **A todo can be attached to a branch, a verification, a build or a container.** “Rebase this branch
  before Monday”, “this build breaks one time in three” are exactly what you jot down, and nothing
  carried them: the button existed on a merge request and a ticket only. It now sits on a branch row,
  a verification report, a Jenkins build row and a container row — and the todo knows how to take you
  back there.
- **The palette acts, it no longer merely navigates.** A verifier, a Jenkins job, a compose project and
  a saved git command joined it, each opening the screen that knows how to do it — never running
  anything on its own: a job deploys, it gets started deliberately. A merge request is also found by
  its **ticket key**, the way half a team refers to it.
- **A repository's settings row carries a `Sheet`.** The row said what concerns the repository itself;
  the sheet says what is *attached* to it — verifiers, Jenkins jobs, review rules limited to it, grid
  services, default linked projects, agents it belongs to. Six answers to “what breaks if I remove
  it?”, all of them joins that already existed.
- **Reports, sessions and note pages have an address.** `#/reviews/216` can be pasted into a note
  or a message, the browser's Back button returns to the previous object instead of leaving the
  tool, and a link you receive wins over the tab of your last visit. “Copy the reference” now
  hands over both links: the forge shows the diff, Mergerie shows the report, the score and the
  verdict.
- **The merge dialog restates what is known before the irreversible gesture** — score, blocking
  findings, verdict, stale report, and the remarks written and never sent, which would go out with
  the merge request. It asked “squash? branch?” and nothing else.
- **The brief picks up out-of-repo sessions stopped on a question**, which no screen surfaced: they
  have no branch and no merge request to remind you of them, which makes them the easiest to forget.
- **A branch row carries what the database knows about it** — its Jira ticket and that ticket's
  state, the last verification verdict, and the repository's Jenkins job with the branch already
  filled in (that button existed only on a merge request verified green, when deploying a branch to
  staging *before* opening a merge request is exactly the case).
- **A report's findings become inline remarks in one gesture** — all of them, or only the
  blocking ones. Eight findings meant eight trips through the viewer; they carry their file and
  their line, which is exactly what an inline draft asks for. Only the findings that fall
  **inside the diff** are turned into remarks: a report may well talk about a line the branch
  never touched, but an inline comment attaches to the diff, and the forge refuses a position
  that is not in it. What is left aside is counted and named. Nothing is sent: they are drafts,
  re-read and sent as a batch like the others — and **`Delete all`** empties the batch in one go
  when one of them blocks it, instead of reopening every file to remove them one by one.
- **The viewer's tree says what each file carries**: unresolved findings, discussion threads,
  remarks in draft, changed lines. On a forty-file merge request, knowing which ones to open
  meant opening them one by one.
- **A verification report shows the five slowest tests, and marks the flaky ones.** The
  durations were in the runners' output all along and thrown away; a red test that was already
  green on the very same code in another run now says so, instead of sending you looking for
  what the branch broke.
- **“Try” really tries an agent profile.** It opened a session pre-filled with the template
  while the model, the tools and the subagents stayed behind — you were trying everything
  except what you had just set. The draft now travels with the session, and no agent is
  created: trying leaves nothing behind.
- **A merge in progress says which merge request it is catching up** — number, score, ticket —
  and, once committed, offers the **diff of the merge itself**: that SHA had been stored and read
  by nobody, while it is the only way to check what you just assembled.
- **A job's log can be searched**, and filtered down to its error lines. A verification run pours
  out two thousand lines; finding `ECONNREFUSED` in them was done by scrolling.
- **A dozen everyday frictions.** Searchable dropdowns answer the keyboard (`↓`/`↑`/`Enter`, and
  `Escape` closes the list rather than the window you were filling in); `/` searches in the tab you
  are in instead of throwing you back to Reviews; a job that cannot be replayed says why; the ticket
  key in a report title is the one the server computed rather than a second rule; duplicating a
  session keeps its agent; the dictation vocabulary knows your container names.

- **You can dictate into any text field — and the transcription knows your repositories' names.**
  A microphone appears on the field you are writing in; you speak, and the text lands at the caret,
  exactly as if you had typed it (so drafts still autosave and "unsaved changes" still shows).
  `Ctrl`/`Cmd` + `Shift` + `Space` starts and stops it, `Esc` stops. It works on session prompts,
  follow-ups, answers to the agent, merge request comments, notes, todos, commit messages and
  review rules — not on URL, token, path or search fields, where a microphone would just be noise.

  What makes it usable on technical French or English is not the engine, it is what Mergerie sends
  it with every sentence: the names of your **repositories**, the **services** and **environments**
  of the Links tab, your **Jira key prefixes**, your **verifiers**, your linked **Jenkins jobs** and
  the **branches of open merge requests**. The same audio that a bare engine writes as "the merge
  rec west 244 on web app front" comes back as "merge request 244 on webapp-front". A **glossary**
  and a list of **corrections** (`heard => written`) cover what the database cannot guess, and
  `!214` / `PROJ-720` are rebuilt from their spoken forms — those are what become links in your
  notes and targets in the palette.

  A hiccup on one sentence no longer costs you the rest: a segment the engine could not answer
  is dropped and the ones behind it still land, while a refusal that cannot be retried — the
  dictation switched off, an audio format the engine will never take — stops the microphone and
  says so on the button rather than leaving it listening into the void.

  Sentences are sent as you pause (700 ms of silence, adjustable), so the text arrives while you
  are still talking rather than ten seconds later; when you stop, the whole take is re-read in the
  background and replaces what was inserted, unless you have already corrected it yourself. What
  the engine invents over silence — "Sous-titres réalisés par la communauté d'Amara.org" and its
  English cousins — is dropped by four successive guards, and what is dropped is **counted** on
  screen: if that number climbs, the microphone is picking up noise.

  One sentence in the other language does not need a settings trip: **⇧-click the microphone** and
  that take alone is dictated in the other language, which the bubble announces.

  Three providers, one setting, and the screen says where the audio goes before you choose:
  **whisper.cpp running locally** (the recommendation — nothing leaves the machine, and the audio
  is never written to disk), **any OpenAI-compatible API**, or the **browser's own recognition**
  (nothing to install, but the audio goes to Google or Apple, said in plain words). Dictation is
  **off by default**: until you pick a provider, no microphone appears anywhere.

- **Installing the local dictation engine is a button, and it tells you what it is doing.** The
  settings panel does not ping: it walks the whole chain — binary, model, voice detection, startup
  (naming the acceleration it found: Metal, CUDA, Vulkan or CPU), a real transcription, vocabulary,
  then the secure origin and the microphone — and names the first step that breaks with the gesture
  that repairs it. "Install" runs as a job: its log shows live, "Stop" ends it cleanly, an
  interrupted download resumes, nothing is asked as administrator, and a 1.6 GB download is
  announced before it starts. When it finishes it fills in the settings itself and re-runs the test.

- **Filing a link is now paste-and-Enter.** The free-link form opens on the address rather than the
  label — the address is what you paste, the label is what the tool can guess from it — and Enter
  saves, as it already did for a quick todo or a watched ticket. The same key saves a service, an
  environment and a context link.

- **“Verify a branch” no longer forces you to take every covered repository.** Each row now
  carries a checkbox, ticked to start with, so a verifier covering five repositories can
  verify just one — previously all five branches had to be supplied, and a row whose default
  branch could not be read (an unreachable repository) blocked the launch of the others. The
  selection is remembered per verifier, because “only `api-core`” is a habit rather than a
  whim of the day, and a filter above the list hides rows without unticking them: what is
  ticked goes out, visible or not. The server already accepted a subset — it is the screen
  that refused to form one.

- **Automatic publishing can now be limited to reports that block.** *Settings → Merge Request*:
  when "Automatically post the review report on the MR" is ticked, a second checkbox appears
  under it — **"Only post when there are blocking findings"**. The report is then posted only
  when it holds at least one finding of severity *blocker*; the others stay saved and readable
  in the tab, they just do not land on someone's merge request for three minor remarks. A report
  with no finding at all does not go out either, and the job log writes how many the pass held —
  "nothing blocking" and "the findings block is missing" are not the same event. The `Publish`
  button on a report ignores the filter: an explicit gesture always goes out. Unticked by
  default, so turning automatic publishing on keeps behaving exactly as before.

- **A second pass over the whole tool: 59 changes, from the three defects found while reading
  the code to eleven crossings that did not exist.** Nothing new to configure; almost all of it
  reads data that was already in the database.

  **Deciding faster in the queue**

  - **The queue sorts**: usual order, smallest first, oldest first, lowest score — a dropdown
    on the same row as the author chips, because who and in which order are two ways of
    narrowing the same queue. The size and the age were written on every card since 1.4.0 but
    could not be used to choose what to start with. The order you pick is remembered, and it
    wears the same pill as the chips beside it — an unusual order is highlighted like an active
    chip, because a queue sorted by lowest score otherwise just looks out of order.
  - **The morning brief counts what is ready to merge**: score above the convergence threshold,
    verified green and not stale, and no ticket standing in the way — three columns already in
    the database. Nothing is merged: the tool says how many merge requests are only waiting for
    a decision.
  - **A merge request in conflict says so on its card**, and the badge opens `Git → Merge`
    prefilled to catch the branch up — where *Update with main* only ever existed for merge
    requests born from a session.
  - **The ticket's status reaches every merge request**, not just watched ones. Discovery
    already read the whole issue for its context; it now keeps its status too, at no extra call.
  - **After a green verdict, the verification report offers what comes next** — *Merge*,
    *Run &lt;job&gt;* — where until now you closed the window, found the card again and opened
    its "⋯" menu.
  - **A finding says how long it has been there**: `since v1` is not the same as "not fixed
    yet", and three passes later that is the whole difference.

  **What the session already knew**

  - **The verifier picks itself** when exactly one covers every repository of the session.
  - **The dialog proposes the repositories of your last session** of that flavour, instead of
    the first of the list — wrong thirty-nine times out of forty on a forty-repository setup.
  - **A card says when it finished** ("finished 3 h ago") and **when a todo is waiting for you**
    because the AI stopped on a question.
  - **A session offers to review the merge request it just opened**, and a checkbox in the
    dialog does it at creation — the global "review on arrival" setting engages the whole
    estate, this one only engages what this session wrote.
  - **The resumable agent sessions are proposed** instead of asking for a UUID copied by hand
    out of a resume command.
  - **Four session defaults are settings** (auto-push, AI questions, tell Jira, converge
    afterwards): they no longer start unticked at every opening for someone who ticks them
    every day.

  **Crossings that did not exist**

  - **Merging closes the Jira loop**: a checkbox in the merge confirmation moves the ticket to
    its next state and drops the merge request link there — the transition read from Jira, never
    guessed, remembered per Jira project, unticked by default.
  - **A ticket becomes a lot**: *Verify together* on a ticket carrying several merge requests
    creates the lot named by the key and launches the joint verification, instead of going back
    to Reviews to tick five cards and type a name.
  - **The Jenkins console enters a follow-up**: `Use the console` fills the field with the last
    thirty lines and the build number, exactly as *Use the verification report* does. Jenkins
    keeps the verdict; the agent only receives the text to fix.
  - **The morning brief says what CI broke on your branches**, computed when it opens from the
    list Jenkins already loads — no polling.
  - **A watched ticket can raise a todo when its state changes**, carrying the reason you wrote
    for watching it: a desktop notification dies with the tab, a todo stays in sight.
  - **A note becomes a coding session**: the page is the prompt, its screenshots are the
    attachments — the same path as from a Jira ticket.
  - **A compose service that publishes a port offers to open it**, and to fill the empty
    "local" cell of the Links grid with the address it already publishes.
  - **A green Jenkins build carrying `ENV=preprod` offers to open that environment** of the
    linked repository — the same resolution already done on merge requests.

  **Memories, copies and gestures**

  - **Git → Merge and Git → Actions remember** their repository, branches, action and targets,
    as *Compare*, *Navigate* and *Commands* already did. The create-MR dialog reads the same
    per-project memory as the merge dialog for squash and branch deletion.
  - **Three filters stop forgetting**: the todo filter, Jenkins's search and checkboxes, and
    Docker → Actions.
  - **Copy where you paste into Slack**: the full SHA (shown short), a Jira key, a verifier's
    command, a Jenkins console, a container name, the address of a grid cell.
  - **`Ctrl`/`⌘ + Enter` sends** the forge comment, the Jira comment and "Request a change" —
    and all three keep a draft that survives a reload.
  - **Changing a Jira status asks first**, naming the ticket and the state: a native `select`
    applied on `change`, so an arrow key was enough to move a ticket in front of the whole team.
  - **Shortcuts**: `/` searches the tab you are on instead of ejecting you to Reviews, `j`/`k`
    walk Jira, Jenkins, todos and lots, `N` opens a session, `f` asks for a fix on the focused
    card, and the `?` panel finally lists `Ctrl+Enter` and `⇧-click`.
  - **Quick capture**: "tomorrow 9 am / Monday / +1 h" buttons, the last priority reused, and
    the short syntax finally written under the add bar.

  **Settings and lots**

  - **A review rule can be limited to one repository**, instead of being guessed through a
    `path_match` only that repository would satisfy.
  - **A verifier says how many sessions carry it** — renaming or deleting one was done blind.
  - **A lot's name is proposed** (the common Jira key, failing that the common branch prefix),
    *Create and verify* does both in one gesture, and a lot remembers which verifier it uses.
    A merge request says which lots it belongs to.
  - **A deleted non-compose container can be restored**: the tool saved its full inspect before
    every deletion and no screen ever read it.
  - **The Jira witness ticket is a setting** instead of being retyped at every connection test,
    and the effective defaults are written into the empty fields.

  **Statistics**

  - **The cost of a review**, on its report and in a "most expensive reviews" ranking next to
    the sessions — reviews now carry their own token usage, as sessions have since 1.4.0.
  - **What goes in versus what comes back**: characters sent per character received, which is
    what points at an over-long template rather than at an unavoidable cost.
  - **The green rate of verifications per repository**, least green first.

### Changed

- **The Links tab has been rebuilt around what it actually is: a place you read, and a place you
  write.** It presented itself as a search engine — one field and three rows of pills, all lit, so
  the grid started a third of the way down the screen — while its grid, designed for one address
  per cell, could not hold a list. Three rows of filters become one: a switch per column, and a
  `Tag ▾` menu that says what it will find on each half of the screen ("3 services · 2 links").
  Hiding a column now hides **a column** and never a row, so looking for the holes in prod is
  possible again; the old behaviour is a checkbox you tick yourself. The service pills are gone —
  they repeated the rows visible five centimetres below.

- **A cell with fifty addresses no longer makes a seven-hundred-pixel row.** Expanding in place
  pushed the service name into a void and the free links off the screen, and the way back was an
  eleven-pixel "Collapse". A cell shows the **three most opened** — frecency has always been
  counted per address, it just never showed — then `▸ 50 addresses`, which opens the list in a
  panel anchored on the cell: one line per address with its last opening, a filter, `↑` `↓`,
  `Enter` to open. The list scrolls inside the panel; the grid does not move. `✎ Edit` switches
  the same list to editing, with arrows to reorder and a `Paste several addresses` box.
  **A row's height no longer depends on its content.**

- **Adding starts from the address.** `+ Paste an address` replaces the menu that asked you to
  file before pasting. One URL per line; for each one the tool suggests a name (from the path),
  a service (if the host names one, or its repository) and an environment (if the host names one).
  Nothing is guessed silently — every suggestion is a selector you can change — and an address
  whose host names no known environment falls into a free link rather than a "likely" column.
  The selectors carry `＋ new service` and `＋ new environment`, so creating the columns is no
  longer a prerequisite: on an empty database, one paste is enough. `Ctrl`/`Cmd` + `V` on the tab
  opens the same dialog pre-filled, and the empty state is now a single field.

- **An address with no name is shown by what tells it apart.** The cell printed a shortened URL:
  `api-preprod.demo.invalid/health` repeated the column (*preprod*) and the row (*api-core*) and
  drowned the only useful word at the end of forty characters. It now reads `health`. The rule —
  last path segment, else the host stripped of what the row and column already say, else the host
  — applies in the palette too. The full URL stays in the tooltip and in the copy.

- **A grid row fits on one line, and can be reordered.** The name, the repository and the tags took
  three lines of text, so a row was 90 pixels tall for one address per cell; they now sit on one
  line behind a letter tinted from the name, and the column carries its environment's colour so
  *preprod* is recognisable without reading. Rows and columns are **dragged** into place with one
  save on release — moving a column from sixth to first cost five clicks and five reloads. Pinned
  services are separated by a rule, and the pin is in the row (it was set in the service sheet, and
  drawn with a *tag* icon).

- **Free links are a list, not cards.** Forty-five pixels and a border per link meant sixty links
  took two and a half screens for sixty lines of text. Twenty-eight pixels, a letter, the name, the
  shortened host, the tags — and on hover: copy, file into the grid, edit, and **delete with an
  undo** instead of pencil → Delete → confirm. Sorting follows frecency, like the palette, rather
  than a raw counter that kept last month's favourite on top for six months. The grouping by folder
  starts as soon as a folder exists, instead of past twelve links — that is, exactly when you are
  trying to recognise your own filing.

- **The Links tab has a keyboard.** `/` puts the cursor in the search, `Enter` opens the first
  result, `↓` moves into the grid, `j` / `k` walk the rows, `←` / `→` the cells, `Enter` opens,
  `e` edits, `c` copies. A cell with a single address is clickable as a whole, and an empty cell's
  `+` only appears when its row is hovered — it used to dominate the addresses on a grid where half
  the cells are legitimately empty.

- **The service sheet shows all the addresses of a cell**, one line per address plus an empty one,
  instead of the first followed by a count of the rest that you could not open. Context links can
  be set from creation, the repository is suggested from the name you type when exactly one
  matches, and a repository already used by another service is announced before saving — only the
  first one feeds the merge request buttons.

- **The “ticked by default” boxes of Settings → General were never saved.** Ticking “The AI may
  ask questions” and coming back showed it unticked, and a new session ignored it. Two defects
  one behind the other: a checkbox's `.value` is `"on"` whether it is ticked or not — so the
  form sent `"on"` in both cases — and those five settings are stored as integers, so the
  database hands back `1` where the screen compared against the string `'1'`. The screen also
  had **no Save button at all** in General: its fields belong to the shared settings form, whose
  only buttons live in the other sub-tabs. All three are fixed, and the confirmation now appears
  in General like everywhere else.

- **“Ready to merge” in the brief always counted zero.** Two defects at the same spot, each hiding
  the other: the threshold arrives on a /10 scale while the score is stored on /1 (0.84 for 8.4), so
  the comparison was never true — and the sub-query meant to check “this merge request has a green
  verification” resolved against the outer row instead, which made a single green verification
  anywhere enough for every well-scored merge request. Fixing one was needed to see the other. A
  verdict on a SHA the branch has moved past no longer counts either.
- **A JUnit report and a TAP report now count the same thing.** TAP excluded skipped tests from its
  total, JUnit counted them: the same project announced two different totals depending on the format
  its runner emits.
- **A report left by the previous run is no longer read as this one's result.** In `in place` mode the
  repository keeps its files between runs; a report file older than the run that was supposed to
  produce it is now ignored, and says so, instead of passing for a fresh verdict.
- **An `in place` verification reserves the folder it works in**, with the same key as an out-of-repo
  session: both worked in the user's own working folder, and nothing stopped them from running at the
  same time in it.
- **The retention purge finally covers the Git operation history**, the only trace table that grew
  without bound.
- **“Waiting for answers” in the convergence banner showed a raw key** (`converge.status.needs_input`)
  at the exact place an instruction is expected, and the correction prompt existed twice, in French,
  in two files — it is now a template like the others: translated, editable, read in one place.

### Fixed

- **An up-to-date map no longer claims one commit has aged it.** `N commits since the map` read
  `1 commit` on a repository where nothing had moved. On an empty `git log`, a fallback landed on
  the command object itself and `[object Object]` counted as a line — so as a commit. The same
  phantom went into the **Cartographer's** context on every knowledge update, which was told a
  commit named `[object Object]` had touched the map it was asked to re-check.

- **A domain agent stopped reading every repository behind your back.** `New domain agent` asks
  where to look, and ticking a single repository held for the initial mapping — then quietly
  stopped holding. A knowledge update is run by the **Cartographer**, whose own scope is *all
  repositories*, so every update cloned, read and paid for the whole estate on a subject you had
  said concerned one repository; a repository added to Mergerie months later joined in too. The
  repositories a run is given now restrict it always, whatever the profile's scope and whatever
  the mode, and they still never widen it: a repository outside the scope, or disabled, does not
  become a target because someone named it.

- **Every field of the agent forms now says what it is for.** The form asks for a model, a
  permission mode, a tool list, a turn bound — settings you cannot guess, and where being wrong
  is expensive: an agent that writes where you thought it only read. Three fields out of
  seventeen carried the ⓘ. They all do now, sections included, and the explanation says what
  happens when the field is left empty. Clicking the ⓘ of a section no longer folds it.

- **The card kept counting pending remarks that had been deleted.** The viewer's counter and the
  card's `n pending remarks` badge count the same thing, but only the first one redrew: delete a
  remark — one by one, or with `Delete all` — and the viewer said `1` while the card behind it
  still announced `3`. The badge exists precisely so that unsent work is not forgotten; stale, it
  sent you back to re-read a batch that was already empty. Both now follow the same count, in the
  queue, in the reviewed list and in the report header, without reloading the list.

- **The three fields of "Jobs linked to repositories" now fill the row instead of a third of
  it.** Settings → Jenkins reserved three wide columns, but its fields are searchable pickers
  whose box was not told to grow: each one fell back to the default width of a text input,
  about twenty characters, so a job path like `boutique/api-deploy-recette` had to be read
  through a slot half as wide as its own label. The job column is now the widest of the three
  — it holds the longest value of the row.

- **« Install » failed on WSL before doing anything.** A checkout made with Git for Windows
  (`core.autocrlf=true`) gives the install script Windows line endings, and `sh` stops on its
  first line with a message the carriage return itself truncates (`set: Illegal option -`). Shell
  scripts are now pinned to LF in the repository, and when an existing checkout still carries
  CRLF, the server runs a normalised copy and says so in the job log, with the two git commands
  that fix the checkout for good.
- **Esc during the "warming up" moment now cancels dictation instead of closing the window
  behind it.** Between the shortcut and the first "listening", dictation spends a second or two
  opening the microphone: pressing Esc in that gap found nothing to stop, closed the session
  dialog on its way through, and dictation then started into a field that was no longer there —
  the microphone stayed lit with nowhere to write. A dictation that is opening is now a
  dictation that can be cancelled, and it hands the microphone back.

- **"Test" no longer turns red the moment dictation actually works.** The check probed the
  binary with `whisper-server --help`, and that call does not return while another
  whisper-server is alive — so the very first successful dictation made the next test report
  "binary missing" while transcription was working. A running engine is now taken as its own
  proof.

- **The dictated context no longer pushes your glossary out of the engine's prompt.** The last
  words spoken are appended after the vocabulary, and Whisper keeps only the last 224 tokens:
  what fell off was the head — your glossary and your repository names, the very things with
  the highest priority. Their room is now reserved in advance.

- **Adding the first link on an empty Links tab no longer pops the "New environment" dialog.** An
  older click handler was still listening on the grid and answered the empty state's "Add" button
  as well as the paste dialog, so closing the one opened the other.

- **Esc closes a cell panel even after you have done something in it.** Pasting several addresses
  redraws the panel's body and the focus falls back to the page; the key was only listened to
  inside the panel, so from that moment on the panel could only be closed with the mouse.

- **Opening a link from a merge request was not counted.** The buttons carried a two-segment
  reference (`service:environment`) where frecency counts three (`service:environment:address`):
  every opening from a merge request was lost — neither the palette nor "last opened" ever saw it.

- **A context link's ⚡ now shows what it opens.** The "1 context link" chip had a tag's styling and
  led nowhere; hovering it now resolves each template on an example, and clicking opens the service
  sheet at the right section.

- **The "File N links" counter follows the ticks**, instead of catching up at the next render.

- **Fields you type in were sometimes the browser's, not the app's.** A field built in JavaScript
  outside a `.form` block inherited nothing: 21 pixels tall with one pixel of padding, next to
  38-pixel fields in the same box. It hit the per-environment addresses of a service — where you
  paste a URL — the label of a review rule, the free answer to a question from the agent, and the
  three fields of the Docker log tail. Every field of every add/edit dialog now carries the app's
  own size, and a test measures them so the next one cannot slip through.

- **Adding an address in the links grid gave you a 90-pixel field.** The editor lives in the cell —
  one click, type, Enter, which is the point of it — but a column is 190 pixels wide once you have
  six environments, and the editor inherited that: the address field was 90 pixels, the panel
  spilled over the neighbouring columns and its hint wrapped onto three lines. It still opens from
  the same `+`, with the same keys, but as a panel anchored under the cell at its own width (a
  304-pixel address field), naming the service and environment it edits and underlining the cell.
  The cell keeps what it was showing, so you can see what you are correcting.

- **The label of a free link stopped being suggested from the address.** It was proposed only on an
  empty field: typing the URL character by character made "h" a valid host, so the label became
  "h" and stayed there. And once you had typed a label by hand, the suggestion was dead for every
  link afterwards until the page was reloaded. The suggestion now follows the address as you type
  and steps aside for good the moment you write in the field yourself.

- **The "⋯" menu of a merge request card opened off-screen.** It really did open — `hidden`
  flipped, the button reported itself expanded — but it was placed with the rules written for
  the *combo boxes*: the left edge and the **width** of its trigger, a 39-pixel button pinned to
  the right of a card. With its 210-pixel minimum width, the box ended past the edge of the
  window, at every window size. From where you sit: you click, nothing happens. The menu is now
  anchored by the stylesheet, as the "Review ▾" caret next to it already was — and the list
  unclips its overflow, so the menu is not cropped from below either.

- **A late file render no longer wipes the one you are reading.** Opening a file in the code
  viewer empties the pane, *awaits* its diff, then writes it back — so two renders could overlap
  (opening the viewer starts one, clicking a finding starts another on a different file). The
  slower one won: it rewrote the pane with its own content, erasing the file you had just opened
  **and any inline comment editor open on it** — that is, what you were in the middle of writing.
  A render that is no longer the latest now stands down.

- **Clicking a finding always does something.** It could land on a line that carries no "＋"
  button (a deleted line, a hunk header), or on a row detached by a re-render between aiming and
  clicking — and in both cases the function gave up without a word. It now retries on the effect
  and, when a file genuinely has no commentable line in this diff, says so.

- **A filter that leaves nothing, then removed, gives the list back.** Filtering on "Other
  people's" (or searching for something absent) until the queue was empty, then going back to
  the whole list, left the screen empty: the "nothing to show" branches wrote the DOM without
  recording their signature, so the stored one stayed that of the last *non-empty* render.
  Coming back computed exactly that signature again, and the render was skipped — no error, and
  nothing left to click to get out of it.

- **Every comment posted to Jira sent the source code of a function.** `addComment` built its
  body from the translation function instead of the text you typed, so the "Comment" button on a
  ticket and "Tell Jira" on a session both posted a block of JavaScript to your colleagues. Demo
  mode does not go through that route, which is why nothing ever showed it.

- **"Verify afterwards" is filled in when the dialog opens from a merge request or a ticket.**
  Those are the two most frequent ways into the coding dialog, and neither refreshed the
  selector: it stayed empty, or kept the list of the previous opening — the verifiers of other
  repositories. You clicked *Have the AI fix it*, launched, and the session finished "pushed"
  with no verdict.

- **`Esc` on a confirmation answers it.** It hid the dialog without resolving the promise, so
  the button that opened it stayed in its loading state for good, waiting for an answer that
  could never come.

- **The CI badge showed a cross on a green build.** It compared the build state against values
  the Jenkins client never produces (`ok`/`ko` instead of `succes`/`echec`), so every build was
  read as a failure and none carried a colour.

- **`npm run check` now refuses a file that does not parse**, front and server. Every guard in
  those two scripts reads the code as *text*: an unbalanced brace escaped all of them, and the
  check answered OK on an `app.js` the browser refuses to run — or on a `server.js` that turns
  the whole test suite into a hang with no error message.

## [1.4.0] - 2026-09-06

### Added

- **A third pass: what the tool already knew but did not say, and what it did not cross.**
  Fifty-two changes from a walk through the whole demo, tab by tab. Nothing new to configure —
  almost all of it reads data that was already in the database.

  **Deciding without opening anything**

  - A merge request card carries **its size and its age**: `12 files · +340 −80 · last activity
    2 d ago`. Both are taken in the same call that already fetched the changed paths, so the
    queue says which one to start with without opening three cards.
  - The **"out of date" badge says by how much**: `out of date · 3 commits`, and hovering it
    lists their messages. One call to the forge, made on hover only — never for a whole list.
  - The **score badge says which pass it comes from**: `v3 · 07/08 · 1 resolved · 1 still there`
    — what the version selector says once the report is open.
  - Two chips above the queue: **Mine / Other people's**. A tech lead sorts first for what the
    team is waiting on. The token's account is read once from each forge; without it the chips
    do not appear at all.

  **Turning a reading into a gesture**

  - **A finding is a door.** Clicking `src/checkout/total.js:8` opens the code viewer on that
    line with the comment box open and pre-filled with the finding — a draft, like every inline
    comment, so you reread and adjust instead of retyping what the AI just wrote.
  - **A branch name copies in one click**, everywhere it shows (merge request card, session
    project line, branch explorer, report). Shift-click copies
    `git fetch origin && git checkout <branch>` — the gesture that follows the copy nine times
    out of ten.
  - **"Copy the reference"** in the ⋯ menu: `!217 — 3× payment (8.1/10 · verified) <url>`, the
    Slack message already written.
  - **The morning brief carries the action, not just the link**: *Fix* on a failed verification,
    *Review* on a fresh merge request, *Run / Push / Create the MR* on waiting sessions. One
    action per line, the one that closes it.
  - **Every statistics number is a door**: clicking "worst 5.5" or "pending 3" opens Reviews
    filtered on that repository, at the right stage.
  - **Keyboard**: `v` verify, `c` context, `m` mark handled, `x` tick for a joint verification,
    on the focused card — next to the `j/k/Enter/d` that already existed. They click the
    rendered button, so what is disabled stays disabled.
  - **The palette opens a reference typed alone**: `!217` or `PROJ-1408` go straight there on
    Enter, ⌘/Ctrl+Enter opening the diff instead of the report.
  - **A quick capture understands a short syntax**: `!217 reread the total @tomorrow !!` becomes
    a todo linked to !217, due tomorrow at 9, high priority. What is not recognised stays in the
    title, as written.

  **Saying what was already known**

  - A session's project line shows **what its merge request became**: score, verdict, pending
    comments — instead of a bare `MR !216 ↗` that sent you back to Reviews.
  - Exploration, free-question and out-of-repo cards show **the first lines of the answer**
    (expandable) and **what the pass cost**: `3 min · ~13,500 tokens`. Token usage is now
    attached to the session that spent it, which is also what makes the new **five most
    expensive sessions** ranking possible.
  - An empty **"Verify afterwards"** list explains itself: which verifier covers what, what it is
    missing, and the door to Settings → Verifiers.
  - A todo linked to a merge request shows **the state of that merge request**; hovering an
    autolink `!214` or `PROJ-720` in a note shows title, score, verdict and state.
  - A Jira ticket gains a **"In Mergerie"** section — the merge requests carrying its key, with
    score and verdict, and the sessions started from it — and the list cards carry the same
    marker in one line. **"Have the AI code this"** now proposes the last repository used for
    that Jira project.
  - **The deletion preview says whether it is safe**: per branch, `merged into main` /
    `MR !217 still open` / `not merged`. And a branch is no longer anonymous in the explorer: the
    score of its merge request's review, and the coding session that created it.
  - A **compose project says which branch is running** (branch and short commit of the directory
    that carries the compose, read from `.git` on disk — no process, no polling), **each Makefile
    target says when it last ran** (`migrate · 40 min ago · ✓`), and **every Docker command
    copies** — service, logs, Make target — to continue in a terminal exactly where Mergerie
    stops.
  - **Jenkins**: the last 30 console lines of a red build inside "Details", a **My runs** filter
    (the list of jobs launched from Mergerie already existed for the end-of-run notification),
    and **pinning** a job to the top of a two-hundred-job list.
  - **Links**: hovering a cell shows the full URL and when it was last opened; **"Open this whole
    environment"** in a column header; and the contextual buttons now also appear on a session's
    project line and on a Jira ticket — same `{env}` / `{branch}` resolution as on a merge
    request.
  - **Settings**: each verifier shows its last verdict and how many merge requests to handle it
    covers; each review rule shows how many open merge requests it matches (locally, without the
    AI) — a rule that no longer matches anything stands out; each repository shows its open merge
    requests, the date of the last discovery and the state of its clone, with **Re-clone**.

  **Crossings that did not exist**

  - **A todo tied to a merge request ticks itself when that merge request is merged**, with a
    note saying what closed it. Nothing is deleted, and it can be reopened; a general setting
    turns it off. A session whose projects are all merged offers **Put away**.
  - **The last Jenkins build carrying a branch is written on it**: `CI #40 ✗` on the merge
    request card and on the session's project line, clickable through to Details. No new request
    — the list Jenkins already loads — and never confused with Mergerie's own verdict.
  - **A ticket in review pushes its merge requests to the top** of the queue, with a
    `ticket in review` badge; a ticket closed while its merge request is still open says so too.
  - **A finding that comes back on three merge requests of the same repository** offers
    *Make it a rule*, opening the review-rule form pre-filled — `path_match` derived from the
    files, the finding as the content.
  - **"Tell Jira"** on a session's project line: a comment carrying the merge request link plus
    the transition to review when Jira offers one, behind a confirmation that names the ticket.
    A checkbox in the session dialog, unchecked by default, does it at every merge request
    creation.
  - **A verification that runs in place says the state of the services** of the compose project
    its working directory carries, at the moment of the click, with an **Up** button — instead of
    dying three seconds later on `ECONNREFUSED`.
  - **The branches of merged merge requests gather into one lot**: a button fills Git → Actions
    with all of them, and the usual preview then says, branch by branch, whether it still exists
    and whether it is safe. The brief mentions it past ten.
  - **A Jenkins job links to a repository** (Settings → Jenkins). A **verified green** merge
    request then offers *Run <job>* with its branch pre-filled — the job page opens, nothing is
    launched without the usual confirmation.
  - **An exploration turns into code**: *Turn into code* opens the coding dialog on the same
    repositories, with the question and the answer as context, and the exploration's **agent
    session** in "resume an existing session" — the agent keeps what it has read instead of
    re-reading three repositories.
  - **A ticket's screenshots come with it**: "Have the AI code this" proposes the Jira images as
    checkboxes (ticked by default up to three) and attaches the ones you keep, without a round
    trip through the Downloads folder.

  **Remembered instead of retyped**

  - The starting branch, per repository, in the session dialog. The merge options (squash, delete
    the source branch), per repository. The projects ticked and the last command, per local
    directory, in Git → Commands and Git → Navigation. The containers ticked, per compose
    project, in Docker logs. Your last entry per Jenkins job — and, failing that, the parameters
    of the last build, instead of the job's bare defaults.
  - The **verifier form suggests the commands the repositories already declare** — `package.json`
    scripts, `composer.json` scripts, Makefile targets — read from the clone on disk, nothing
    executed.
  - **"Add to todos" from a Jira ticket carries the ticket's due date and priority.**
  - **Absolute dates carry their "3 hours ago" on hover**, on session cards, merge requests and
    builds.

- **What you type in Settings is no longer wiped by a late load.** Opening a Settings sub-tab
  fires a request for the current configuration, and its answer lands a few dozen milliseconds
  later — overwriting whatever you had started typing in the meantime, without a word. On a
  loaded machine the window widens: a token pasted right after opening the page could simply
  vanish. The form now ignores an answer that comes back after you started typing. This was found
  by a test that pasted Jenkins credentials and clicked “Test the connection” on three fields
  that had silently gone empty again — it failed about one CI run in two, and the message said
  only “timeout”.

- **The demo can actually show all this.** Every repository in the demo data points at a
  fictional forge, which is fine for screens that read the database but leaves anything that
  really clones — the Merge tab above all — unreachable in `npm run demo`. The demo now ships a
  small **real** git repository with two branches editing the same line, so conflict resolution
  can be tried out on first contact; and one merge request is seeded **in conflict**, so the
  catch-up button is visible where it matters. In demo mode a repository that exists on disk
  serves its **real** branches rather than invented ones — offering a branch that does not exist
  would fail the moment it is picked.

- **Asking to catch a branch up now confirms from the merge dialog too**, as it already did from
  the project's line. Same history rewrite, same question: where you clicked should not change
  what you are committing to.

- **Merge a branch into another, conflicts and all, without leaving the tool.** A new `Git →
  Merge` tab: pick a repository, a branch to merge, a branch to merge it into. The merge is
  prepared in a workspace of its own, so the shared clone is never left half-merged under a
  review or a coding session running alongside. Conflicts are resolved on screen, one conflict at
  a time: the destination's version and the incoming version shown one under the other, `Keep` on
  each, `Keep both` under them, and the side you keep highlighted so you can see where you stand
  without re-reading the buttons. You never see a `<<<<<<<` marker. When neither side fits,
  `Write it myself` hands you the result of your choices in a plain text field and saves what you
  write. Then `Commit` — with the message already filled in from what git itself wrote — and
  `Push`, each behind its own confirmation, in that order. `Abandon` restores everything; until
  you push, the destination branch has not moved. When the two branches share no common ancestor,
  the tool explains what that means and offers to go ahead anyway, instead of passing on git's
  bare `fatal: refusing to merge unrelated histories`.

- **Pull the verification report into a follow-up too.** When a verification breaks tests, the
  report's `Fix (AI session)` button opens a brand-new coding session that rediscovers the code.
  From the session that produced the branch, `Send a follow-up` now carries **`Use the
  verification report`**, filling the field with the very same prompt — the broken tests, their
  messages, the commits that were tested — so the agent picks up its own thread instead. Both
  buttons build that prompt from one function, so the two can never drift apart. The button only
  appears when the latest verification is red *and* attributable to these branches: an already-red
  base is not yours to fix, and pointing the agent at it would send it into unrelated code.

- **Catch a session's branch up with the branch it started from.** A coding session opens its
  merge request, then `main` moves on and the forge starts showing conflicts — until now the only
  way out was to leave the tool and rebase by hand. Each project line now grows an **`Update with
  main`** button — **only when the forge says the merge request is in conflict**, so it is not
  sitting there inviting you to rebase for nothing — that replays the session's commits on top of an up-to-date starting branch:
  a rebase, so `main`'s history is kept exactly as it is and your changes go back on top of it.
  When git stops on a conflict the AI resolves it, told to keep what the starting branch brings
  and reapply the branch's intent over it — that is what the button adds over plain `git rebase`.
  It refuses to commit a file that still has conflict markers in it, and if the resolution does
  not converge it puts the branch back exactly as it was rather than leaving a half-done rebase
  behind. Nothing is pushed: rewriting a branch other people may have pulled is a second,
  deliberate gesture, so the existing `Push` button takes over — with `--force-with-lease`.
  The conflict flag is read from the forge (`has_conflicts` on GitLab, `mergeable` on GitHub)
  during the discovery pass that **already** fetches those merge requests to see whether they
  were merged, so the button costs no extra API call. GitHub computes `mergeable` lazily and
  answers `null` at first: while the answer is unknown the button stays hidden rather than
  guessing, and appears at the next discovery. **The merge dialog asks the forge too**, when it
  opens: a merge request in conflict now says so in red, naming the branch it clashes with, and
  carries the same catch-up button — you find out before clicking “Merge”, instead of in the
  refusal that would follow. For a merge request that did not come from a session the conflict is
  reported all the same, without the button: there is no session branch to replay. The `Push`
  confirmation also grows a **“Force the push (--force-with-lease)”** checkbox, unchecked by
  default — forcing rewrites a published branch, and that is yours to decide. It comes
  pre-checked only when the branch has just been caught up, because there we know a normal push
  will be refused. Ticked, it uses `--force-with-lease --force-if-includes`, never a bare
  `--force`: a teammate's commit that landed on the branch since the last fetch makes the push
  fail instead of disappearing, and the refusal now shows on the project's line rather than only
  at session level.

- **Pull the review report straight into a follow-up.** After a merge request is reviewed, the
  obvious next move is to have the AI work through the findings. Until now the only button for that
  — `Let the AI fix the code`, on the report — opened a **new** coding session, which rediscovers
  the code from scratch. From the session that produced the branch you want a **follow-up** instead,
  so the agent picks up its own thread. `Send a follow-up` now carries a **`Use the review report`**
  button that fills the field with exactly the same prompt, report included. It only appears when
  there is a report to use, it **asks before overwriting** a draft you had already written, and it
  only fills the field — the text stays readable and editable, and you are still the one who sends
  it. On a multi-project session it pulls in every project's report, each one named, since the
  follow-up goes out to all of them.

- **Re-review by itself when a report goes stale.** After a review the branch keeps moving, and
  the report stops describing the code that is actually there — that is the `stale` badge. Settings
  → Merge Request → **“Automatically re-review when the report goes stale”** restarts the review at
  the next discovery, **incrementally**: the AI only reads what changed and gets the previous report
  as context, which is what makes this affordable on a branch that moves ten times a day. It is
  **unchecked by default** and **independent** of the arrival checkbox — arriving and moving are two
  different costs — and it gets its own share of the per-discovery cap, so a big push on merge
  requests you already know cannot eat the budget of the new ones. Merge requests that were never
  reviewed are left alone: no report, nothing to go stale.

- **Review new merge requests on arrival, without asking.** Settings → Merge Request →
  **“Automatically review a merge request when it arrives”** puts every newly discovered merge
  request into review by itself. It is **unchecked by default**, and it comes with a **cap per
  discovery** (5 by default) that applies even once ticked — because unlike the `Review the N MRs`
  button, nobody is watching when discovery runs, and the *first* discovery of a fresh install
  brings in every open merge request you have. Merge requests beyond the cap keep their `Review`
  button and the server log says how many did not start, so a silent cap can never read as
  “everything was reviewed”. `0` means no limit. And “when it arrives” means exactly that: a
  branch moving forward on a merge request you already know triggers nothing — re-reviewing stays
  a deliberate gesture, and an incremental one.

- **Hand the review back to its author: publish the report on the merge request.** Until now a
  review report lived in Mergerie and nowhere else — to share it you copied it by hand. The
  report now carries a **`Publish to GitLab` / `Publish to GitHub`** button that posts it as a
  comment on the merge request, exactly as it was written. It asks first, because what goes out
  is read by the whole team; and once it is out the button says **`Publish again`** and carries
  the date of the first send, so you do not post the same text twice believing the first one
  failed. Settings → Merge Request has a matching **“Automatically post the review report on the
  MR”**, which does it at the end of every review. It is **unchecked by default**, and stays
  unchecked if the value is ever unreadable: writing on other people's work is a decision, not a
  default. A forge that refuses does not cost you the review — the report stays saved and the job
  log says why nothing was published.

### Changed

- **A design and usability pass over the whole application**, following a screen-by-screen
  review. What changes, in the order you meet it:

  - **A fresh install opens where you can start.** On a new installation the application opened
    the morning brief — which announces "nothing needs your attention" to someone who has not
    plugged anything in yet. It now opens on Reviews and its three-step assistant, and the brief
    takes its place back the next day, once the forge is connected.
  - **"Test the connection" tests what is on screen.** It read the *stored* configuration: you
    typed the URL and the token, clicked, and were told "GitLab token not configured" by an
    application that had the value in front of it. It now sends the form values, as "Test GitHub"
    already did, and says what to do when something is missing.
  - **The assistant's steps tick themselves** as you go: forge connected, repositories added,
    merge requests fetched. Three buttons become a progression.
  - **The job panel no longer pushes the page.** It sat in the flow: everything moved down 78 px
    when it opened and back up when it closed, two jumps per job, while you read or aimed at a
    button. It now floats at the bottom of the screen.
  - **A merge request card holds one row of actions**: *See the diff · Context · Review ▾ · ⋯*.
    The seven same-weight buttons are grouped in the "⋯" menu, and the action column becomes a
    rail again — the same button in the same place from one card to the next.
  - **The review report starts inside the first screen.** Eleven buttons on three rows pushed it
    out of sight; three remain — *Open the code · Have the AI fix it · Merge* — plus the "⋯"
    menu, where "Delete the report" moved down, last and behind a separator: it wore the same red
    as "Merge", a centimetre away from it.
  - **A single filter idiom.** Rule written and applied: chips when values are few and stable, a
    checkbox list with a search field beyond that. Docker's two "Show only" dropdowns become
    chips; the Reviews score brackets take the same shape.
  - **Two heading levels instead of five, and a single content width.** Margins no longer jump
    from one tab to the next.
  - **Docker speaks French too.** `running`, `exited`, `created`, `restarting` were shown as-is
    next to "non créé" and "arrêté".
  - **Docker's and Jenkins's action rows no longer move**: fixed order, unavailable actions
    disabled rather than absent — with a tooltip that says why. A disabled coloured button now
    wears the same grey as the others.
  - **The work-session clock** carries an icon that names it, comes after the state badges and
    shrinks while it reads zero.
  - **The session dialog** keeps its footer on screen ("Cancel" and the main button fell below
    the fold), its three per-project fields finally have a header row, and "Save" becomes
    "Create the session".
  - **A counter no longer shows before its data**, the merge request queue shows a skeleton
    during its first load, and a statistics bar at zero no longer draws a coloured stub.
  - **When the server does not answer**, the screen says so in plain words — "Mergerie is not
    answering — check that the server is running" — and offers "Retry" instead of showing
    "Failed to fetch".
  - **In the verification dialog, `!204` leads back to its merge request** instead of being dead
    text.
  - **The palette no longer opens on eight Kibana URLs.** With no query everything ranked the
    same, and the most numerous source — the grid links — took every slot: no merge request, no
    session, although both are found the moment you type a letter. On opening it now offers three
    short sections — **Actions**, **Recent merge requests**, **Recent sessions** — and every line
    carries its type. **Dev sessions** became searchable for the first time, by label, prompt or
    branch, and the result opens the right AI Dev sub-tab.
  - Details: the navigation column's "to handle" badge finally says what it counts, a bulk
    confirmation asks its question in its title ("Review 11 merge requests?" rather than "Confirm
    the action"), Jenkins's "8 jobs out of 8" counter no longer breaks into four lines, its
    duplicated state badge was removed from the action row, and the two labels demo mode builds
    itself ("My repositories", "(demo)") finally follow the interface language.

- **A second pass, on the forms.** Twenty-two forms, a single validation model — and it was wrong
  everywhere. What changes:

  - **The session dialog starts with what you came to say.** The prompt opens the form and takes
    the cursor; picking the projects, which held first place, comes below it; "Verify afterwards"
    and auto-push move above the attachments, because they change the outcome; and three fields
    you do not touch one time in ten (AI questions, commit message, resuming an agent session)
    are grouped under **Advanced**, which closes the form — expanded, but collapsible in one
    click. Attaching a file is a line again instead of an empty 80-pixel dashed box.
  - **One verb per effect, and the main path in one gesture.** The same window said "Start
    coding", "Ask the question" and "Create and run" for one and the same gesture, depending on
    the session flavour — and two flavours out of four (coding, exploration) offered **no** run at
    all: you created, closed the window, found the card in AI Dev, clicked "Run". All four
    flavours now carry the same two buttons, which read against each other: **"Create and run"**
    (primary) creates then runs, **"Create without running"** creates and stops — preparing now
    and triggering later stays possible, and this is the only place that allows it.
  - **"Converge" leaves the dialog footer** — two solid buttons side by side, one of them without
    a word of explanation. It is now a checkbox under "Verify afterwards" that announces what it
    promises: "…then converge up to 8/10 (3 passes max)", threshold and cap read from the
    settings. Converging a session already written stays on its card.
  - **A field error shows under the field** — under the *row* when the field lives in a project
    line, where the message used to line up as one more column: it squeezed "Starting branch"
    from 285 to 157 px and pushed the project's "×" onto the next line. That is the rule, and it
    now applies to the four "test a connection" buttons, to the free link and to a session's
    branch name: a toast only announces the **result of an action**. And an error toast no longer
    settles in for good — it leaves after eight seconds, pauses while the mouse is on it, and
    **dies with the dialog that produced it**.
  - **Settings → Merge Request reads as three titled groups** — Review, Automation, Convergence —
    instead of nine settings in a row. The automatic-review cap moved under its own checkbox,
    indented and greyed out while it is unchecked; the automatic **verification** cap moved to
    Settings → Verifiers, next to the switch that triggers them. The "Save" button carries an
    **"unsaved changes"** state that follows you from one sub-tab to the next — and switching
    sub-tabs no longer overwrites what you have just typed.
  - **The Git, Jira and Jenkins connections answer alike.** The same empty guard in all four,
    required fields marked, `autocomplete="off"` on the tokens, **Enter saves** (and says so — it
    used to do nothing), and the main button does the nominal path in one click: **"Save and
    test"**.
  - **The ⓘ icons leave the tab order.** Six stops out of sixteen, in the session dialog alone,
    for the same icon. And the bubble opens **only on the ⓘ** — never on focusing a field, where
    it covered what you had just clicked.
  - **The verdict badge is a real button** — it did not exist for the keyboard — and it says the
    door it opens: "✗ 1 broken test · see the report". The job banner offers "See the report"
    after a verification, instead of a "session" that does not exist. On the Jenkins side, "Open"
    becomes "Details": it stayed inside Mergerie, next to an icon that really does open Jenkins.
  - Details: the Git tab with no tracked repository shows a guided empty state instead of a
    disabled field and a "loading…" that never ends, and "Verify a branch" moves down next to
    "Preview"; the Docker tab no longer shows a red badge before being opened once; the start
    assistant and bulk import put the cursor on their first field; the free link marks its
    required fields and gives an example of tags; the palette's footer recalls that ⌘K or `o`
    reopens it; and in demo mode the session dialog preselects the only genuinely clonable
    repository, the others being marked "not runnable in demo mode" rather than dying on a Node
    stack at the first clone.

### Fixed

- **A local path is a valid repository URL again.** The guard added on adding a repository only
  knew `http(s)` and `ssh`: it rejected `/srv/repos/project.git`, which is a perfectly ordinary
  clone source.

- **Settings → Repositories: the add row is a row again.** Its three labelled fields were laid
  out down the page, 780 px tall with 200 px of empty space between each, the button stranded
  at the bottom. The form carries two classes, and the one that says "column" is declared later
  in the stylesheet: at equal specificity the last one wins, so the row fell back to a column
  and each field's `flex-basis: 320px` was read as a *height*. Settled by specificity now, not
  by ordering — the file can be reordered without breaking it.

- **Reviewing a merge request finally shows on screen.** This was the audit's number-one
  weakness and it was still whole: you clicked "Review", the banner said "finished", and the
  card stayed at the top of "to handle" with unchanged counters — the screen showing 10/7 while
  the server already answered 9/8, indefinitely. Detection relied on "a poll was running", so
  never for a job that finishes before the first loop turn: which is what a short review is. It
  now relies on the job id. **Measured: the screen updates in 0.2 s** instead of never. In the
  same pass, the banner's "See the report" link switches to the right stage — it used to open
  the report in a hidden panel — and server answers can no longer overwrite each other out of
  order: a stale request put the previous numbers back over the good ones, and the screen went
  from 3 back to 4 a second after telling the truth (seen on a two-core runner, not in theory).
  Same guard on the counters, the session list and the palette.

- **Contrast holds WCAG AA everywhere**, in both themes. The interface's most common pattern — a
  brand colour on a background tinted with that same colour — reads fine when large and failed
  when small: nineteen labels between 10 and 12 px were under the threshold in the light theme
  (Docker states, Jira statuses and labels, Jenkins parameters, the "pushed" and "waiting for
  answers" tags, the error banner). Semantic colours now have a variant tuned for text, per
  theme. **A test measures it on every build**: it walks the ten tabs in both themes, composes
  semi-transparent backgrounds and refuses any text under its threshold.

- **A list that is loading says so, from the first paint.** The fake "0"s were gone, but the
  column stayed a silent blank under latency — no way to tell "loading" from "there is nothing".
  The skeleton is now written in the page itself: posting it from JavaScript was not enough,
  since the request that triggers it only leaves after the configuration one. Measured under 5 s
  of latency, the list area held nothing at all at 400, 900, 1600, 2600 and 3600 ms; it now
  shows three grey cards throughout. And until the queue has answered, the screen no longer
  concludes anything about its content — the welcome screen used to take its place as soon as
  the configuration came back first.

- **The interface language now applies to the server too.** It lives in the browser; the server
  read the stored configuration. Switching the interface to English therefore left everything
  the server composes in French — "Mes dépôts (démo)" in the middle of a translated tab, and the
  error messages. The other way round, Docker filters kept "Arrêtés (exited)", "Unhealthy" and
  "En restarting" inside a French interface.

- **The nine Statistics card titles** join the single section level: the application's chrome now
  knows only two title treatments, everywhere.

- **A session frozen on “running” after the server stopped can be started again.** When
  Mergerie is stopped mid-run — a restart, a laptop closing — the job it was carrying is marked
  `interrupted` on the next boot. The *session* it was running, however, stayed “running”
  forever, and the card only offers `Run again` on `new`, `error`, `committed` or `pushed`: no
  button to restart it, and none to stop it either, since the job to stop no longer existed.
  The tool blocked itself by shutting down at the wrong moment. Sessions, off-repo tasks and
  verifications left mid-flight now come back as `error` **with the reason written on the card**
  (“the server stopped while this was running”), which is a state you can start again from —
  and whatever had already been committed or pushed is left exactly as it was. The interrupted
  job itself is replayable too, and the Activity panel finally shows *interrompu* / *interrupted*
  instead of a raw status it had no translation for.

- **Git → Actions: long branch names no longer run off the edge of the field.** The branch
  picker shared its width evenly with the project picker, though a branch name is routinely
  twice as long as a project name. Past roughly forty characters the end of the name simply
  left the field — no ellipsis, no wrap, nothing saying anything was missing — so
  `hotfix/COMPTA-2210-correction-arrondi-echeances` and
  `hotfix/COMPTA-2210-correction-arrondi-echeances-fractionnees` looked identical, and you could
  preview an operation on the wrong branch. The branch field now takes the larger share, the
  per-project name box moves to its own line instead of squeezing it, and on a narrow window the
  branch takes the full row.

## [1.3.0] - 2026-08-29

### Added

- **Tell Mergerie you answered the AI's questions in your terminal.** “Resume in terminal” hands
  you the agent session, so you can answer there — and the agent carries on inside Mergerie's
  clone, which knows nothing about it. The project stayed waiting forever, with a form offering to
  answer a second time, which would have sent the agent back over finished work. A second button
  on the questions form settles that wait without re-running anything. The resulting state is not
  guessed: on a repository session the branch is re-read (commits ahead → committed or pushed,
  with the diff; nothing → back to *to do*), and out of a repository — where there is no branch to
  question — the folder is returned to *done*.

- **Attach files to a session, not just screenshots — in all four flavours.** “Here is the
  client's quote, implement the discount rules”: a PDF, a spreadsheet or a `.txt` says in one file
  what a prompt takes twenty lines to describe. The `Attach a file` button now takes images, PDFs,
  text, data files and Office documents (up to 10 MB each); anything else is refused with its
  reason, before anything is stored. Works at creation and in follow-ups, for coding, out-of-repo
  coding, exploration and the free question — the last of which had no attachments at all until
  now. To the agent a screenshot and a PDF are the same thing, a file to open, so both now travel
  through one mechanism: images show a thumbnail, documents a named chip, and the **original file
  name** goes into the prompt (`pj_2.pdf` teaches an agent nothing) while the file on disk carries
  a made-up name — a name coming from a form has no business in a path. What the agent can read is
  its own business: a `.txt` is safe, an `.xlsx` much less so; Mergerie provides the file, it does
  not convert it.

- **A red badge on the Jenkins menu: what failed today.** The blue count says how many jobs ran,
  which also goes up when everything is fine. The red one answers the question you actually ask
  walking past the tab — did something fall over this morning? — from any other tab. It counts
  **failures only** (unstable keeps its own colour and its own filter), **today only** (yesterday's
  failure sits at the top of the tab, where you go looking for it), and **not while a job is
  re-running**. Nothing broken, no badge.

- **Arrange the menu bar: order and visibility.** Nine tabs, and everyone uses a handful.
  *Settings → General* now lists them: drag or use the arrows to move what you open ten times a
  day to the top, untick what you never use. Applied at once, remembered in this browser like the
  theme. A hidden menu also leaves the command palette and the number shortcuts — `3` opens the
  third *shown* menu — because offering a screen whose menu entry has gone is a one-way ticket;
  the feature itself stays, nothing is disabled. *Settings* cannot be hidden: it is the way back.
  What is stored is deliberately partial — the tabs you moved and the ones you hid — so a tab
  added in a future version appears on its own, in its original place, instead of being invisible
  to everyone who had touched their bar.

- **Pin and name the iterations of an AI output.** Past a few passes, “Iteration 7 · fix
  requested · 14/08” says nothing about what happened in it. Each iteration now carries a tag
  that lifts it to the top of the column — the number stays visible, so the chronology still
  reads — and a name you type in place, which shows in bold and joins the search. Neither goes
  to the AI: it is filing, written for the human scanning the column, exactly like a session's
  label. Iterations predating the pass history have no row to mark, and the screen says so
  instead of offering a gesture with no effect.

- **Paste a screenshot into a note page.** Ctrl+V in the editor inserts the image at the caret,
  on its own line, and the preview shows it immediately. The file goes to disk and the page keeps
  only a link — a base64 image inside the content would swell the row by megabytes, resent in full
  on every autosave, about once a second while you write. Only Mergerie's own image addresses are
  rendered, so an address typed into the text stays text: a note page never becomes a place where
  pasting a line calls a third-party server. Deleting the page removes its screenshots, files
  included. An exported `.md` keeps the links, which resolve inside Mergerie only — stated in the
  guide.

- **Paste a screenshot into a follow-up.** “The button overflows, see the screenshot” — an image
  says in one glance what takes ten lines, and the moment you have it is the moment you write the
  follow-up. The follow-up form now takes images the way the creation form does: an `Add a
  screenshot` button, or plain Ctrl+V in the field, with thumbnails you can remove. Works for
  coding, exploration and out-of-repo coding, each of which has its own route and its own table.
  A screenshot belongs to **its** request: the follow-up prompt carries the initial screenshots
  plus the new one, never those of an earlier follow-up, which illustrated something else. Saving
  a follow-up as a draft still keeps the text only — the screenshots stay on the open form and go
  out with the follow-up, and the screen says so instead of dropping them silently.

- **Duplicate a session into a pre-filled form — coding, exploration and out-of-repo.** Next to
  *Edit*, a button reopens the session's form with everything already there — prompt, label, commit
  message, repositories or folders, base branch, options, verifier — but with no identifier behind
  it, so saving **creates** a new session instead of overwriting the one you copied. What is
  deliberately not copied is stated on screen: the agent session is never resumed, since a copy
  starts a fresh conversation, and attached images stay with the original. In **coding**, the
  working branch is shifted (`feature/x` → `feature/x-2`, avoiding branches other sessions already
  occupy) because two sessions on one branch would commit on top of each other; in **exploration**
  the branch is the one being read, so it is copied as is — shifting it would point at a branch
  that does not exist.

- **Iterations of an AI output are a list, not a dropdown.** `AI output` now shows every
  iteration in a column on the left — number, kind, date and, above all, **the request that
  produced it** — and the one you pick on the right. A **search field** at the top of the column
  looks through those requests, because that is what you remember; iterations that do not match
  are hidden, not dropped, and the filter survives switching iterations. A single iteration shows
  no column at all: there is nothing to pick.

- **Compare two repositories, side by side.** A `Compare` sub-tab in *Git* takes two
  repositories and one branch each, and answers the question a `git diff` cannot: these two
  repositories share no history — a service extracted into its own repository, a fork gone its own
  way — so what exists here and not there? Each side takes **a branch or a tag** (comparing two
  released versions means comparing two tags), and the two are never confused when they share a
  name. Three columns: **left only**, **on both sides but different**, **right only**, with a
  filter that searches all three at once. Files that are
  identical are counted, not listed, so the screen shows what is missing instead of drowning it in
  what is fine. **Click any file to see its differences** — both versions in a unified diff, with a
  file that exists on one side only read against the void, so you see exactly what the other side is
  missing. Both sides may point at the same repository on two branches. Very large comparisons are
  truncated, and say so.

- **Ping people when a verification breaks — and only then.** A verifier carries a
  `People to ping when it breaks` field (handles like `@amady`, or a group like `@my-team`,
  which ages better than a list of names), written into the comment wherever you put
  `{mentions}` in the template. The forge resolves the mention and sends the mail; Mergerie only
  writes it. **Nothing is mentioned on a green verdict** — pinging someone to say all is well is
  the surest way to end up in a mail filter. Two facts worth knowing: it must be the handle, not
  the numeric id (GitLab does not resolve `@42`), and you are never notified of your own
  mentions, since the comment is posted with your token.

- **Automatic publication now waits for a green base.** A verifier that publishes its verdict
  writes on the merge request only when the **base run passed** — “it passed before, your branch
  breaks it”, or “verified, and it holds”. If the base was already red, or if there is no base
  run at all, nothing is published: the verdict would say nothing about that branch, and writing
  it on its merge request would blame the author for what someone else broke. The server log says
  why it stayed quiet, because silence reads as “published”. Publishing by hand from the report
  is unaffected — there, a human decides with the text in front of them.

- **Publish a verdict on the merge request, after reading it.** `Publish as a comment` on a
  verification report opens the body **pre-filled with exactly what automatic publication would
  send**, and lets you edit it before it goes out. A confirmation names the merge request; once
  published the screen says when and where, instead of offering the button again as if nothing
  had happened — that is what stops the same verdict being posted twice on someone's work. If
  publishing fails, the text you wrote stays on screen.

- **The published comment has an editable template.** Under `Publish the verdict as a comment`,
  a template with fields replaced when it is sent: `{verdict}`, `{tests}`, `{commits}`,
  `{verificateur}`, `{commandes}`, `{date}` and `{heure}` — so the comment carries **the date and
  time it was published**. Each field is **explained on the spot**, with what it actually produces (a field
  name teaches nothing: between `{tests}` and `{commits}`, nobody guesses which one carries the
  broken test names — and `{commandes}`, part of the default template, names the failing commands
  with their exit code, which `{tests}` cannot say when the output names the tests itself), and a
  collapsed
  **“See an example comment”** renders your own template on
  sample data — composed by the same engine as the real comment, so the preview cannot drift from
  what is sent. An unknown field stays visible rather than vanishing: a typo should show in the
  preview, not become a hole in the comment. Left empty, the default template is used, and it
  then benefits from later improvements a frozen copy would miss.

- **A verifier can re-run when its verdict goes stale.** A second checkbox: when a verified merge
  request receives new commits, the green given on the old commits is worth nothing. Separate
  from “run on every new merge request”, because it is a different appetite — on a branch that
  moves ten times a day, that is ten batteries.

- **Verify a branch, with no merge request.** Back from holiday, the question is no longer “what
  does this branch break?” but “is `develop` still green?”. `Verify a branch` sits in the Git tab
  and on every verifier's card: one row per covered repository, each on its default branch,
  picked from a searchable selector, and the last branch used is remembered. Two things change
  meaning and are deduced from the absence of a merge request: the causal double run switches off
  (the branch IS the base), and nothing is “broken by this branch” — what is red is red. The
  result lands in the verification history and in the morning brief, as “repository · branch”.

- **The cap on automatic verifications is a setting.** Five per discovery round was a constant
  only the code knew; the right number depends on the machine and on how long the suites take.
  It now lives in *Settings → Merge Request*, and `0` means “no limit”.

- **A fourth kind of AI session: the free question.** *AI Dev* gains a `Free question` sub-tab for
  everything you ask an AI outside any repository — a notion to dig into, two options to compare,
  a plan to challenge. Nothing on your machine is read or changed: no clone, no folder, none of
  your files. The point is what happens next: the answer is **kept**, an optional label files the
  study away, and a **follow-up resumes the same agent session**, so a subject can be worked
  through in five questions instead of one — each of them archived with the answer it got, and
  replayable from the iteration selector. `Resume in terminal` hands the thread back to you, and
  the answer exports to HTML, Word or PDF like any other. A free question reserves no repository:
  it never blocks a review or a coding session, and nothing blocks it.

### Changed

- **The session form now reads in the order things happen.** Same form for all four flavours, but
  the optional label came before the required prompt, the Jira ticket that fills the prompt sat
  three fields above it, the “edits in place, no commit” warning waited at the very bottom — after
  the choice it qualifies — and commit/push/verifier were wedged between the request and the agent
  options. It now goes: **where** → **what** (Jira, prompt, attachments, label) → **how the AI
  works** (questions, resuming a session) → **once the code is written** (commit message,
  auto-push, verifier), the last two groups under a discreet caption. A free question shows the
  request alone.

### Removed

- **“Script” verifiers are gone; a verifier is a list of commands.** Writing an executable that
  speaks a JSON contract was a lot of work for what three lines — `npm ci`, `npm test` — already
  give, and that contract was the part of the tool nobody read until they needed it. Everything
  it fed still exists: the causal base/head double run, the named broken tests (read from TAP or
  a JUnit report), multi-repository coverage, batches, `Fix (AI session)`. **What is lost**: a
  script could *declare* its own failed test names whatever its output looked like — a suite that
  prints neither TAP nor JUnit now yields a verdict from exit codes alone, and the report names
  the failing **command** instead of the failing test.
  A verifier of that family still on file **is not deleted and not converted**: it stays visible
  in *Settings → Verifiers*, marked `family removed`, and refuses to run — converting it into a
  single command would have kept it running while silently changing what its verdict meant.
  Rewrite it as a list of commands, then delete it.

### Fixed

- **A review always gets asked for its overall score, and a report without one no longer vanishes.**
  The score is read back from the report, never computed — so a custom template that forgets to ask
  for one produced reports the score filter silently left out, and you could not tell them from
  merge requests that were never reviewed. The instruction is now added at run time, like the line
  numbers and the findings block, whatever the template says; if the AI still writes no score, the
  job log says so. And the filter gained a fourth box, **“— no score”**, with its own counter:
  those reports are now somewhere, instead of nowhere.

- **The shipped review template no longer invokes a skill you do not have.** It opened with “use
  the git-review skill”, which whoever installs Mergerie has no reason to own: the very first
  review asked the agent for something that does not exist — ignored at best, refused at worst,
  and nothing in the report said why. The default now assumes nothing about the machine; anyone
  with a skill writes it into the template, which is where the rest of the request already lives.
  An existing install still carrying the old template word for word is moved to the new one, in
  its own language; a template you have edited is left alone.

- **Attachments are visible again when you reopen a session.** Attach a quote to a coding session,
  reopen it to edit: the form only said “2 screenshots attached” — not *which* ones, with no way to
  open one, check you picked the right file, or drop one that had no business being there. The edit
  form now shows the attachments themselves — thumbnail for an image, name for a document —
  openable and removable, in all four flavours. An attachment that arrived with a follow-up is
  shown as such, since it does not belong to the instruction being edited.

- **A button on a Jenkins row no longer opens the job's page on top of what you clicked.** The
  whole row was clickable, so leaving for Jenkins opened the external tab *and* dropped the job
  page over it, and *Run* on a job without parameters made that page flash open and shut. The
  page now opens from the **job's name** — a real button, reachable from the keyboard — and the
  controls on the right do their own job and nothing else.

- **Answering the AI's questions works on an out-of-repo session.** The answers form is rendered
  in three places — a project line of a coding session, an exploration card, and a folder line of
  an out-of-repo session — but its button was only wired on the first list. On an out-of-repo
  session you could answer everything, click *Answer and resume*, and **nothing happened**: no
  resume, not even an error. The gesture is now bound once, at the document level, where the
  route already travels with the form.

- **A second follow-up on the same project no longer forgets the first.** Resuming an agent
  session does not always continue under the same identifier — `claude --resume <id>` opens a new
  one, carrying the whole exchange plus the turn just made. Only the identifier from the initial
  run was kept, so every follow-up resumed the state of that run: two corrections in a row on one
  project of a multi-repository session ignored each other, and “Resume in terminal” opened the
  conversation as it was several follow-ups ago. The identifier the agent reports is now recorded
  after **every** pass — coding, exploration, out-of-repo, free question and convergence alike.

- **Line numbers quoted by a review report now match the code on screen.** The AI was handed a
  patch and nothing else: in a patch, line numbers live only in the `@@` headers, so quoting
  “line 137” means counting by hand across every hunk — right most of the time, wrong sometimes,
  and one wrong number makes the reader doubt the whole report. It now also receives the same
  diff **already numbered**, each line carrying its real number in the final version of the file
  (blank for deleted lines, which no longer exist), and is told to read numbers there rather than
  recount them. Second cause, in the viewer itself: the full-screen view listed the file tree of
  the **branch head** while the file content and its line numbers came from the **reviewed
  commit** — so a commit pushed after the review made the two disagree. Everything now speaks the
  reviewed commit, with a fallback to the head if that commit is gone.

- **An exploration's questions now reach the screen.** When the AI hesitated during an
  exploration, its `<<<QUESTIONS>>>` block was looked for on standard output only — while the
  exploration prompt tells the agent to write everything into the answer file and to duplicate
  nothing on standard output. The agent obeyed, the block went into the file, nobody read it: the
  exploration finished "normally" with the raw protocol block as its answer, and no form to answer
  it. Both places are now read, and the instruction no longer contradicts itself — the block is
  explicitly allowed in either. Dry-run simulates the realistic case (block in the file), so the
  path that actually broke is the one under test.

- **The red Docker badge no longer counts containers you stopped yourself.** `docker stop` — and
  so `docker compose stop` — sends SIGTERM and then SIGKILL once the grace period runs out, so a
  container that does not trap SIGTERM exits with **143** or **137** although nothing broke. Those
  two codes were read as crashes, which set the alarm off on every deliberate stop; an alarm that
  always rings stops being read. They now count as stopped, named in the tooltip and in the
  *Exited* filter, while the codes that really do mean a crash stay red — including a **137 caused
  by running out of memory**, which `docker inspect` distinguishes from a requested kill. The menu
  badge and the *Exited with an error* filter apply the same rule, so clicking the red count opens
  exactly the containers it counted.

## [1.2.0] - 2026-08-16

### Added

- **A verifier can now start by itself on every new merge request.** Tick `Run on every new
  merge request of the covered repositories` and the battery runs at discovery, without a
  click — which is the whole point: verifying required noticing the merge request first. Only
  new merge requests trigger it, since a known one is seen again at every sync. At most five
  verifications per discovery round, because fifteen functional batteries would saturate the
  machine for an hour and block the queue shared with reviews; beyond that the merge requests
  keep their `Verify` button and the server log says what did not start. Verifications of the
  same repository queue up instead of being refused — they never run together, but none is
  silently lost.

- **`See the verifiers' results` on a merge request.** The button opens the details of every
  verifier that ran on it: verdict, tested commits, broken tests, and the command-by-command
  breakdown with exit codes and output. It shows up as soon as a result exists, not only when
  something is red — "it is green, but what exactly ran?" is a fair question, especially now
  that a battery can start without you seeing it. A stale result says so, and each red block
  carries its own `Fix (AI session)` button, because a single button at the bottom would not
  say which report it fixes.

- **“The AI may ask me questions” now covers out-of-repo coding and exploration.** The option
  only existed for coding inside a repository, yet an exploration hesitates the same way — and
  out of a repository it matters most, since the agent works in place, with no branch and no
  commit to re-read. In all three flavours the session now goes into waiting, shows its
  questions on its card, and resumes in the same agent session once answered. An exploration
  asks once for all its repositories, which share one session; out of a repository each folder
  has its own questions, and answering one does not make the others work again. While a question
  stands nothing has been done: no summary is saved, no file is touched. The todo raised for an
  out-of-repo session carries its own kind, so it cannot be confused with — or closed by — a
  repository session that happens to have the same number.

- **A verifier can be duplicated.** Covering ten repositories with the same command save one
  detail meant retyping everything — or worse, editing the existing one while believing you were
  creating another. `Duplicate` reopens the form filled with the original's commands, timeout,
  options and covered repositories, but **without its id**: saving creates a new verifier instead
  of overwriting the one you started from. The name cannot be copied as-is — they are unique, and
  the save would fail after you had adjusted everything — so "X (copy)" is proposed, then
  "(copy 2)", with the field selected because renaming is the first thing you do.

- **Standing instructions, added to every coding session.** *Settings → AI sessions* holds a free
  text field appended to the prompt of every coding session — in a repository and out of one, on
  the first run as on every follow-up. It is what you repeat every time: the language of
  comments, a command to run before committing, something not to do; copying it into each prompt
  works right up to the day you forget, and that is always the one you re-read three hours later.
  It comes after the task and before the questions block, it is re-read on every prompt so a
  change applies to the very next session, and an empty field adds nothing — not even an orphan
  heading. Exploration is left out: it produces no code.

- **A session stopped on a question raises its own todo, and answering closes it.** When the AI
  interrupts itself to ask something, the queue is free, nothing will restart, and the desktop
  notification was dismissed long ago — so a high-priority todo is created, naming the session
  and the projects concerned, and it sits in Notes and in the morning brief until you answer.
  On a multi-repository session it only closes once no project is waiting any more. It stays an
  ordinary todo: the tool raises it and closes it, it does not take over what you did with it.

- **The morning brief counts the sessions waiting for a gesture.** How many were never run, how
  many are committed but not pushed, how many are pushed without a merge request — the work is
  done, only a click is missing. Numbers rather than lists, and a branch that already has an open
  merge request is not counted.

- **The Jenkins menu carries a badge: how many jobs ran today.** The question you ask walking
  past the tab is "did anything move this morning?", not "how many jobs exist". It is filled
  once at startup, like the Docker badge, then kept current by the tab's own refresh — Jenkins
  is not polled from the other tabs. Nothing ran today means no badge at all: a zero in a menu
  teaches nothing. A job that ran five times counts once, since the list only carries each job's
  last build; the tooltip says "jobs", not "runs".

- **Jenkins parameters that recur across jobs carry a colour, and can be filtered.** On a team
  installation the same three or four parameters come back from one job to the next; shown in
  each job's own order, the eye has to hunt for them on every line. From three jobs on, a
  parameter gets a tint derived from its name — so it never shifts as jobs come and go — and a
  dropdown above the list to filter on its values. A filter you do not need can be put away with
  a cross, its value cleared with it, and it comes back from the same window as hidden folders.
  Three rather than two: at two, a coincidence between two jobs would colour it for everyone.

- **The todo list can be arranged by hand, inside each priority.** Priority still comes first —
  it answers "what is pressing" — and your own order arranges what sits inside it: drag a row by
  its grip, or use the two arrows on each row, since dragging is neither announceable nor reliable
  with a keyboard or a finger. Reordering never crosses a priority boundary: the todo would spring
  back, and a gesture that does not land is worse than no gesture; changing group means changing
  the priority, which is an explicit gesture of its own. The order is saved, a new todo lands at
  the top of its group where you just typed it, and the due date keeps feeding the morning brief
  and the reminders. Existing lists keep the exact order they had, and done and archived todos
  keep their chronological order — you do not arrange your drawer.

- **Inline comments can now wait.** Next to "Comment on GitLab", which still publishes right
  away, a `Save` button keeps the remark pending and local: you review a merge request file by
  file, and sending one at a time showers the author with notifications while freezing remarks
  you would have dropped three files later. Pending comments show under their line in amber, can
  be edited and deleted, and a header button sends them all at once — asking first, and saying
  how many are about to be published. Whatever fails stays pending with its reason, so a network
  error on the third comment does not take the first two with it, and positions are resolved at
  send time so a merge request that moved meanwhile is not annotated on code that no longer
  exists.

- **A job's history shows what each run went out with, in the same colours as the list.** Two
  green lines from the same afternoon are told apart by their parameters, and nothing else:
  reading them meant clicking each run in turn. Every line now carries its parameters as
  name/value pills under it, tinted from the parameter's **name** — so `ENV` has the same colour
  in a job's history as it has in the job list, and the eye follows a column down without
  reading. In a history every parameter comes back on every line, so they are all tinted.

- **Find the run you are thinking of, then start from its values.** "When did this last go to
  production, and with which version?" is the question you ask in front of a deployment job's
  history. Each parameter the history carries gets a filter above it, and a `Reuse` button on
  every matching run fills the launch form with that run's values — without sending anything,
  because the reason to start from an old run is usually to change one thing. The filters
  **suggest** the values they have seen rather than restricting you to them: the values on
  screen are only those of the runs loaded, and a value that does not appear is still perfectly
  valid, so it can be typed. And filtering does not stop at the ten runs shown: the first time
  you filter, the job's history is fetched deeper, once, so a run from six weeks ago is found
  instead of answering "no matching run" about something that did happen. A value that no
  longer exists among the job's choices is added back and flagged rather than silently dropped —
  a field quietly left on something else would launch with a value nobody chose.

- **`Run again` on a Jenkins job, with the same parameters.** In the list it reuses the last
  run's values; in the job's page every run in the history has its own button and reuses that
  run's values — what you want after reading the console of a failed build. The confirmation
  shows the values about to be sent, because "run again" says nothing if you cannot see with
  what, and it counts the secret parameters that cannot be sent back: Jenkins will fall back to
  their defaults rather than the job going out silently amputated.

- **Jenkins parameters whose values are computed now come through.** Git Parameter (a repo's
  branches and tags), Extended Choice, Active Choices: these plugins do not declare their
  options, they compute them while rendering their own page, so no API request will ever return
  them. Mergerie now reads Jenkins' build form for the parameters the API said nothing about —
  what the API declares still wins — and a multiple choice stays multiple, sent comma-separated
  as those plugins expect. When the page cannot answer either, the field stays empty and says
  so, as before.

- **The Jenkins tab refreshes itself, tells you when your own job is done, and opens each run
  side by side.** The list refreshes every 30 seconds — only while the tab is open and the
  window visible, with a checkbox to turn it off and the choice remembered — and a background
  refresh never blinks the list nor wipes it when the network hiccups. A desktop notification
  fires when a job **you** started from Mergerie finishes, with its verdict; the team's nightly
  builds stay silent, because being told about those is how you end up turning notifications
  off. A job's page is now two columns: the run history on the left, each run keeping its
  Console button, and on the right the run you select — when, how long, by whom, on which
  branch, and with which parameters and values. Every line, and every run, carries a link that
  opens it in Jenkins in a new tab.

- **The Jenkins list shows the parameters the last run went out with.** Up to three per line,
  the rest counted and spelled out in the tooltip. They cost nothing: they already came with
  the list, in the same request. Password parameters are left out — Jenkins returns an
  encrypted form and a secret does not belong in a list — and so are empty values.

- **Jenkins folders you never use can be put away.** A cross on a folder's checkbox takes it
  out of the filter list — unticking says "not now", hiding says "not my subject" — and its
  jobs go with it, since a job you cannot filter has no business being in the list. The hidden
  ones stay listed in small type underneath, and one click brings back the one you want; their
  ticked state is kept meanwhile. Remembered across sessions, like the rest of the filter.

- **The Jenkins list now reads by freshness, and says who ran what.** Jobs are sorted from the
  latest run to the oldest — in a list of three hundred, what just ran is what you came for —
  with the never-run ones at the end. Each line carries the date of the last build, its number,
  who started it (or what did: the scheduler, a push, an upstream job) and the branch or tag
  that was built. Folders moved to the top as a filter: one checkbox each with its job count,
  its own search, and the choice is remembered. It stores the folders you *unticked*, so a
  folder your team creates tomorrow shows up on its own.

- **Jenkins behind a corporate certificate.** An internal server is almost always served by a
  certificate a freshly installed Node does not know, and Node's own message — *unable to get
  local issuer certificate* — names neither the cause nor the cure. `JENKINS_CA_CERT` pins your
  internal CA (the clean way) and `JENKINS_INSECURE_TLS=1` skips the check while troubleshooting,
  for Jenkins only, exactly like the GitLab and GitHub settings. The error now names both
  variables, and so does the Settings → Jenkins page.

- **A Jenkins tab: see where your jobs stand, and run them.** Every job your account can see,
  grouped by folder, with a search (a company installation lines up hundreds) and a filter for
  what is failing, unstable or running. A job's page shows its parameters and its last ten
  builds, and each build's console opens in one click, scrolled to where the error is. Running
  always asks first and names the job — it deploys on a shared machine and cannot be cancelled
  from here — and a parameterised job opens its page instead of starting, so the values you are
  about to send are values you have seen. Nothing is polled: the screen asks when you open the
  tab or hit Refresh. The connection (URL, user, API token) lives in a new **Settings → Jenkins**
  tab, with a test that returns the account name the server sees.

- **A brief line can be dismissed for good.** The morning brief recomputes everything each time it
  opens, so a fact that stays true comes back every day — a failed verification you have already
  been through reappears indefinitely and eventually teaches you to skip the section. A cross on
  hover dismisses the line: verifications, waiting sessions and merge requests. It dismisses the
  *finding*, not the subject — a new verification of the same set reappears, because a real
  regression must never stay invisible. Nothing is deleted, the brief says how many lines it hides,
  and one button shows them all again. A dismissed line makes the next one move up, so a section
  never shrinks below what is really left to do.

- **Running a session again now asks first.** `Run again` sends the **initial prompt** once more:
  the agent starts from the beginning, on top of work already produced, and anything asked since —
  follow-ups, answers to questions — is not replayed. The button sits next to the ones you use all
  the time, and one click too many costs a whole session. The confirmation says what is about to
  happen rather than just "are you sure?", and the very first run stays a single click.

- **A follow-up can be written while a session is running, and sent when you decide — or by
  itself.** The remark comes while you read what the agent is doing, not twenty minutes later — so
  you write it there and then, and it waits on the card. You can reword it as long as it has not gone
  out, delete it, and send it in one click once the session is over. A checkbox, **`Send it
  automatically when the session finishes`**, arms it instead: the card then reads *Follow-up armed*
  and the session chains the follow-up on its own. Unticked — the default — nothing sends it for you.
  Armed or not, it goes out **once**: the text is consumed before launching, so a session cannot loop
  on its own follow-up, and nothing goes out after a failure or while the agent is waiting for an
  answer. A verifier chosen for the session waits for the automatic follow-up before rendering its
  verdict. Applies to coding, out-of-repo and exploration sessions.

- **A session can carry a short label.** Coding, out-of-repo and exploration sessions take an
  optional title at creation: a list is otherwise read through its prompt, three folded lines whose
  first words look alike from one session to the next. The label says what a session is about where
  the prompt says what to do; it heads the card, joins the search, and can be changed later. It is
  never sent to the AI and never used as a commit message — it is a filing title, and a test keeps
  that door shut. Out-of-repo sessions have their own form wiring, so a browser test covers all
  three families rather than one.

- **A coding session can carry a verifier, and runs it by itself when it is done.** Picking one in
  the session form makes it run once at the end — after convergence if you converge, after the coding
  run otherwise — so you launch in the morning and find a verdict rather than one more box to tick.
  Only verifiers covering every repository of the session are offered. A verifier reads what the
  forge exposes, so it needs pushed code: picking one ticks auto-push and says why, and unticking
  auto-push drops the verifier — the server applies the same rule, not just the screen. Nothing
  pushed, coverage lost or another verification already running are refusals written in the
  session's log; none of them fails the session, whose code is written either way.

- **A Links tab — the work links your bookmarks cannot structure.** The same service exists in local, dev,
  staging and production; a folder tree scatters it across four places. A **grid** shows it at once —
  services as rows, environments as columns, one URL per cell. That URL is written out, never guessed from
  another by swapping a piece of domain: that kind of magic eventually sends you to the wrong environment
  without a word. An empty cell takes the address in place, no dialog. Whatever has no environment
  dimension — Confluence, a doc, a tool — stays a **free link**, found by tag.
  - **A global palette** on `Ctrl`/`Cmd`+`K` or the `o` key, and a search field in the header so it can be
    found without knowing the shortcut. It searches everything at once: grid cells, free links, merge
    requests, watched tickets, note pages, open todos and navigation actions. Fuzzy by subsequence
    (`kib pre` finds “Kibana · preprod”) and ranked by **frecency** — what you open often *and* recently.
  - **Contextual buttons on merge requests** when a service is linked to a repository: its grid URLs, plus
    **templates** with `{env}`, `{branch}`, `{mr_iid}` and `{service}` resolved on click. Unknown variables
    are refused as you type them, every substituted value is URL-encoded, and a variable with no value here
    leaves the button greyed with its reason rather than a URL with holes.
  - **Chrome bookmarks import**, preview first: the folder tree as it was, each link tickable, tagged by its
    folder path. Replayable — re-importing the same file does not duplicate what is already there. The file
    is parsed, never executed.

- **The navigation moved into a left sidebar.** At nine entries a horizontal bar was out of room — “AI Dev”
  already wrapped onto two lines. Vertically each entry gets its own row, its badges fit, and the tenth
  costs nothing. The bar collapses to icons from a button at the foot of the column, remembers the choice,
  and collapses on its own below 1100 px. The header space this freed now carries the palette's search
  field, which had the opposite problem: being invisible unless you knew the shortcut.
  The README's animation was re-recorded on the new shell, and the settings that turn the recording
  into that GIF now live in `scripts/demo-gif.sh` (`npm run demo:gif`) instead of having to be worked
  out again each time.


- **Back up your data in one click.** Settings → General now produces a dated `.zip` holding the database
  and every file it points at — reports, agent answers, context screenshots — plus a short note on how to
  restore it. The database is copied through SQLite's own backup API rather than a plain file copy, which
  would silently produce a corrupt file if a write happened mid-copy. Clones and worktrees are left out on
  purpose: a `git clone` brings them back, and including them would multiply the archive size for nothing.
  Until now the months of accumulated work — reports, verdicts, resolution tracking — lived in a single
  folder that no command could export.

- **History no longer grows forever.** Job logs, finished jobs and the activity feed are now trimmed past a
  configurable age (Settings → General, 90 days by default, `0` to keep everything). The cleanup runs at
  startup then once a day, never touches a job that is still running, and leaves two things alone on
  purpose: token costs, whose running total must not drop by itself, and agent iterations, which already
  disappear with their session.

- **An orange badge on Reviews counts the weak reports still waiting.** Next to the blue “to review”
  count, it shows how many reports scored **under 7/10** have not been dealt with yet — which ones to read
  first, rather than how many exist. It only counts the *Reviewed* stage, so marking a merge request as
  processed brings it down: a counter that never goes down stops being looked at.

- **See which projects are alive over the last six months.** A new chart in Statistics: one bar per tracked
  repository — a horizontal bar, longest first, with the name spelled out on the left. The chart has a fixed
  height and scrolls, so twenty repositories fit without pushing the rest of the page down and without a
  single name being cut off. The length is the number of **active days**, not commits: a working day means the same thing everywhere, whereas a commit
  count mostly measures whether you squash — the same work lands as one commit in one repository and forty
  in the next. Being bounded (about twenty working days a month), it also compares honestly across
  repositories. Commits and contributors are one hover away. Each bar is stacked by month, **one colour per
  month** with a legend underneath, oldest on the left to most recent on the right, so you can point at a
  month instead of counting segments. Clicking a project's name
  opens it over **twelve** months: six months say *which* repositories move, twelve say *in which
  direction* — quiet for two months after ten busy ones is not the same story as dead for a year, and the
  overview cannot tell them apart. The window also names the busiest month and the last month with any
  activity. Bot commits (Dependabot, Renovate, GitHub Actions) are left out: a repository nobody maintains
  but a robot updates weekly would otherwise never be flagged as asleep. Repositories are queried four at a
  time, so a first load over twenty of them takes seconds rather than a minute. A repository with nothing in the last two months turns
  grey and is labelled asleep: still on screen, since that is exactly what you came to see, but not to be
  mistaken for a merely quiet one. Hovering a bar gives the month-by-month breakdown and the number of
  distinct contributors. Counts are cached per month, so a closed month is never paid for twice.

- **Export an AI answer as HTML, Word or PDF.** An agent's answer often has to be read outside Mergerie —
  pasted into a ticket, attached to a report, sent to somebody who does not run the tool. The full-screen
  view now has an **Export** button. The HTML is a **standalone** document: styles embedded, nothing loaded
  from the network, so it reads offline and travels as one file. The `.docx` is a real Word document —
  headings, lists, tables, code blocks — built without installing anything. PDF goes through your browser's
  own print dialog (“Save as PDF”), which lays the page out better than a rendering engine we would have to
  ship. All three carry the title and the date inside the document, since a file loses its name long before
  it loses its content.

- **Read a watched Jira ticket without leaving Mergerie.** Picking a ticket in the “Watched” list now
  opens it on the right, exactly as under “My tickets”: description, metadata, comments, attachments, and
  the same actions — change status, comment, “Let the AI code it”. It is the same panel rather than a copy,
  so the two can never drift apart. Each sub-tab keeps its own selection, and the card's own controls
  (unwatch, edit the reason) still do only what they say.

- **Say why you are watching a Jira ticket.** An optional note next to the key — “blocks the billing
  migration”, “tell Sofia as soon as it is in review”. Three months later a key and a summary no longer
  recall the reason. It shows under the ticket title and can be edited from its line at any time: going
  through unwatch-then-rewatch would lose the date you added it and the last state Mergerie knows, and would
  fire a false notification on the next check. Clearing it is fine too — a stale reminder helps nobody.

- **Filter reviewed merge requests by score colour.** Three checkboxes sit above the list, under
  “Reviewed” and “Processed”: green (7/10 and above), amber (4 to 6.9), red (below 4). They combine, so
  “show me the red and amber ones” is one click each, and each carries the number of merge requests it
  will bring up. The choice is remembered between visits, unticking the last box brings everything back
  rather than leaving you with an empty list and no way out, and the summary on the right follows the
  filter instead of describing merge requests you can no longer see.

- **Ask for a fix on one repository of a multi-repo coding session.** Each project line now has its own
  “Request a fix” button, next to “Run”. A remark is nearly always about one repository — “use
  AbortController here” means nothing in the other four — yet the only way to say it was to send it to the
  whole session: one AI call per repository, to redo work that was already good, and the agent walking back
  over code you did not want touched. The session-wide button is unchanged, and the per-project one only
  shows up from two projects on. An exploration still answers as a whole, so it cannot be narrowed that way.

- **“AI's answer” on an out-of-repo session, not just on each folder.** Looking at the card, the question
  is “what did the AI do?”, not “what did it do in that one folder” — and since the folder list now starts
  folded, the per-folder buttons were a click away. When a session covers several folders the full-screen
  view gains a folder selector, so you move from one answer to the next without closing it.
- **Sessions with several projects now fold away.** Exploration and out-of-repo coding gained the collapse
  that coding already had, and all three start **folded**: past a few repositories a single session filled
  the screen and hid the others, which are exactly what you came to look at. The state is remembered per
  session, so it survives the automatic refresh that redraws the list every second and a half.

- **Objective verification of a merge request.** A review says what it *thinks* of the code; a **verifier**
  says what happens when you *run* it. A verifier is your own script: Mergerie hands it repositories already
  positioned on the right commits and reads its verdict — `✓ verified`, `✗ N tests broken`, `⚠ base already
  red`, `⟳ out of date`. It runs **without a shell**, with an environment that carries **no token**, and its
  answer is validated against a fixed contract: an unreadable output never becomes a green.
  Mergerie runs the same suite on the **base** first, so a test broken by somebody else is never blamed on
  your branch — that distinction is the whole point of the verdict.
- **A verifier can be just a list of commands.** Writing an executable that speaks a JSON contract is a lot
  to ask when all you want is “run `npm ci` then `npm test` in this repository”. So a verifier can now be a
  plain ordered list of commands: the verdict comes from the **exit codes**, the first failing command stops
  the rest, and the report shows what each one did. Commands run **without a shell** — `&&`, pipes,
  redirections and `$VAR` are refused at save time, with the reason, rather than becoming baffling arguments
  ten minutes into a run. One repository per verifier of this kind, because a list of commands runs in one
  directory, not several.
- **One command list, several repositories.** Projects that test themselves the same way no longer need one
  identical verifier each: a “commands” verifier can cover as many repositories as you like, and the list is
  **replayed in each one**, with the verdict being the AND. The order of the commands carries meaning, so
  each line shows its rank and can be moved up or down without retyping anything. Inside a repository the first failing command
  stops the rest, since they depend on it; from one repository to the next it carries on, because they do
  not — knowing that two are broken beats stopping at the first. Failures are prefixed with the repository,
  without which two projects owning a test of the same name would be indistinguishable.
- **Broken test names are recovered without guessing.** A verdict is far more useful when it says *which*
  test broke — that name is what makes the base/head comparison causal. Mergerie looks for it in a
  **JUnit report** if you declare one (pytest, jest, PHPUnit, Surefire, go-junit-report all write it), then
  in the **TAP** many runners emit as soon as their output is not a terminal — recognised with nothing to
  declare, sub-tests not double-counted, `# TODO` and `# SKIP` honoured, and the plan line used to notice a
  truncated output instead of presenting a partial list as complete. When neither is there, the **command
  itself** is what is reported: no invented test count, and a command already red on the base still yields
  “base already red”. The report then also isolates **what is new compared to the base** — the lines that
  appear on the branch and not before, which usually points straight at the regression even behind an
  opaque `make test`.
- **Two verifications can run at once when nothing ties them together.** Refusing every second
  verification outright sent you back to your screen while every other job in Mergerie simply waits its
  turn. What is refused now follows what the runs actually do: a **multi-repository** verification is an
  integration run — it brings up a whole environment, so it blocks everything and is blocked by everything
  — whereas a **single-repository** one is contained in its directory and only has to avoid the *same*
  repository. The refusal says which of the two reasons applies, since they are not fixed the same way.
- **Pick the working directory instead of typing it.** In “in place” mode, a selector now lists the git
  projects of every local directory you have declared — with type-ahead search, since one root commonly
  holds dozens — and fills in the absolute path. Typing a path by hand still works for a directory outside
  any declared root, but a typo there is only discovered on the first run, and costs that run.
- **A confirmation before running anything.** Clicking “Verify” now opens a dialog that says what is about
  to happen — which commands or which script, which repository, which mode, which time limit — and lets you
  pick between the verifiers that cover it. It appears even when only one does: running commands on your
  machine deserves a screen, not a silent click.
- **Verify a merge request that has already been reviewed.** The button now sits on reviewed merge requests
  too, in the list and in the report panel. A review is an opinion, a verdict is a fact; the second keeps
  all its value once the first is in.
- **The contract is written on the screen where you configure it.** Settings → Verifiers unfolds the full
  format: which file is expected (any executable — the extension is irrelevant, but the executable bit and
  a shebang are not, and the Command field takes a path, never a command line with arguments), the JSON
  Mergerie sends on stdin, the JSON it expects back, the limits, and two complete example scripts in shell
  and in Python. Sending someone to the guide to find the exact field names would mean changing screen at
  the exact moment they are writing the script.
- **Verify merge requests together, as a batch.** Some merge requests only hold together as a set: the front
  one and the API one that pass only when combined. Tick them in Reviews and verify them in one run — the
  verdict then applies to all of them. Name the selection and it becomes a **batch**, re-verifiable with one
  button. Two merge requests from the same repository are refused: nobody could say which code was tested.
- **“Fix (AI session)” on a red verdict.** One coding session covering **every** repository of the batch —
  not only the one where the test broke, because the cause of an integration failure is often elsewhere. The
  prompt carries the facts (broken tests, messages, log excerpts, the exact commits tested) and the work
  happens on the merge requests' existing branches, so pushing updates them in place.
- **Two ways to run a verifier, repository by repository.** A throwaway **worktree** created and removed by
  Mergerie, or **in place** in your own working directory when the test environment cannot be recreated
  (local database, warm containers, installed dependencies). In place asks for explicit consent, checks the
  directory really is that repository, and **refuses outright if it has uncommitted changes** — never an
  automatic stash. Your directory is put back on its original ref in every case, including on timeout; if
  that fails, the report says so in a banner instead of burying it in a log.

- **Filter Jira tickets by sprint.** A Sprints chip appears as soon as your tickets carry one. Sprint is
  a custom field whose identifier differs from one Jira to the next, so it is found by its Jira *schema
  marker* rather than its name — a field labelled "Itération" is recognised just the same. The selection
  is applied by Jira itself (`sprint IN (…)`), like projects, so it narrows the search instead of sifting
  a capped extract. Sprints already seen stay on offer after you pick one, otherwise you could never tick
  a second. The **active sprint sits at the top** and is marked as such — it is the one you want nine
  times out of ten, and a date alone does not tell it apart from an upcoming one; the rest follow by
  sprint date, most recent first.

- **Watch Jira tickets and be told when they move.** Some tickets matter to you without being yours —
  the one blocking your work, held by someone else. Checking them by hand three times a day is the
  kind of thing a tool should do. The Jira tab now has two sub-tabs: **My tickets**, and **Watched**.
  Add a ticket by its key, or from the **Watch** button on any ticket's detail; a background check
  (every N minutes, set in Settings → Jira, `0` disables it) compares each watched ticket's status and
  raises a desktop notification giving the old and the new one — *To do → In Progress* — with a click
  that takes you back to the list. The current status is recorded when you add the ticket, so the first
  check cannot announce a change that never happened, and a ticket that disappears or becomes invisible
  is flagged on its own row without interrupting the others or losing its last known status. A change is
  announced **once**: checks are serialised, so the timer and the "Check now" button cannot both report
  the same move, and the new status becomes the reference until it moves again.
- **The Jira status filter now has a search box, like the assignee one.** With a workflow carrying a
  dozen states, finding the one you wanted meant scanning the list. Searching hides rows without
  unticking anything, so a selection is never lost by filtering.
- **Check all / uncheck all on the Jira assignee and status filters.** With a dozen lines, clearing
  everything to keep one or two meant a dozen clicks. Both buttons ship together: uncheck-all on its own
  would be a one-way trip.
- **Ticking nobody in the Jira assignee filter now means "everyone".** An empty selection quietly fell
  back to `assignee = currentUser()`, so unticking every person handed you your own tickets — the
  opposite of what you asked for. It now applies no assignee constraint at all: every ticket the account
  can see, including those assigned to someone else or to nobody. The default, before you touch
  anything, is still your own tickets.
- **The Jira filters now sit on one line above the ticket detail.** Assignees, statuses and the field
  filter stacked three rows deep inside the narrow ticket column, pushing the list down before you had
  filtered anything, and squeezing their own labels. They are now chips on a single row spanning the full
  width above the detail panel, where there is room. The one you open floats over the page instead of shoving it, so
  neither the row nor the list ever moves; clicking outside closes it.
- **A generic field filter in the Jira tab.** Pick the **field** first — epic, type, priority, project,
  assignee, reporter, labels, components, fix versions — then one or more **values**, offered from what
  the loaded tickets actually contain, each with its ticket count. Both the field picker and every value
  list have their own search box; searching a value list **hides rows without unticking anything**, so a
  selection is never lost by filtering. Criteria combine as AND between fields and OR within a field, and
  a criterion with nothing ticked filters nothing — adding a field never empties the list on you. Your
  criteria are remembered.
- **Jira tickets now show their epic, and it opens Jira.** The list carries the epic key and title
  above each ticket's summary, the detail carries it among the metadata, and the search box matches on
  it — asking for "everything under that epic" is a routine need. In the detail panel the epic is a
  link that opens it in Jira in a new tab; in the list it stays plain information, since the whole card
  is the button that selects the ticket. The epic is read from Jira's `parent` field, keeping
  only parents that really are epics: a sub-task's parent is a story, and calling that an epic would be
  wrong. Localised type names (Epic, Épique, Épopée) are handled.
- **The Jira menu now carries a badge: your in-progress tickets.** "In progress" means Jira's *In
  Progress* status category, the only definition that survives across workflows, since status names are
  free-form per project. The count is cached server-side and refreshed by the watch timer, so showing
  it never costs a Jira call — and a status you change from inside the tool updates it at once, without
  waiting for the next check.
- **Stop fetching merge requests from a repository, without disabling it.** Some repositories are needed
  for git operations and coding sessions, but their merge requests are none of your business — and they
  kept filling the review queue. Settings → Repositories now carries a **fetch MRs** checkbox per
  repository, ticked by default. Unticked, "Fetch new MRs" skips that repository entirely; everything
  else about it keeps working. Unticking does **not** purge: merge requests already fetched, and their
  reports, stay where they are — you stop bringing in new ones, you do not lose the old ones. This is
  deliberately separate from **enabled**, which removes the repository from everywhere at once.

- **Asking the AI to fix a review now offers to resume the session that wrote the code.** The coding
  session behind a branch is looked up and its identifier pre-filled, so the agent picks up its own
  work instead of rediscovering a codebase it just wrote. It is a suggestion, not a rule: the link is
  inferred from the repository and the branch, which is not proof — a branch can have been taken over
  by hand — so the field stays editable, and clearing it starts a fresh session as before. Nothing is
  proposed when no coding session matches.
- **Activity — what you launched, and what finished while you were away.** Launch a few reviews and
  coding sessions, come back later, and finding out what is done meant opening every tab and reading
  every card. The log panel gained an **Activity** view: what ran, on what, how long it took, how it
  ended, with the date and time it finished — each line naming its object and leading to it in one click, with the log of any past job
  one more click away. What finished since your last visit is marked, and the count sits on the
  button so the information comes to you. Both the activity view and the queue are height-capped and
  scroll on their own, so opening them never pushes the log itself off the screen. Desktop notifications did not answer this: they live only
  in the server's memory and are deliberately not replayed on load, so anything that finished with
  the tab closed existed nowhere.
- **Multi-repo sessions: fold the project list, push everything, open every MR.** A session on
  several repositories can now **collapse its list of projects** — past a few repositories one
  session filled the screen and hid the others — and the folded state is remembered, so an automatic
  refresh does not reopen it under you. Two grouped actions appear when they have something to do:
  **Push all**, which pushes every committed-but-not-pushed branch in one job, and **Create all MRs**,
  which opens a merge request for each pushed project that has none. The bulk MR dialog asks for the
  options once — squash, delete source branch — and gives each merge request the session's commit
  message as its title, rather than asking for ten titles in a row. In both cases a project that
  fails does not stop the others, and the summary names the ones that did.
- **Run one project of a multi-repo session on its own.** Each project of a coding session now has
  its own **Run** button, and a session with several failures offers **Re-run failed projects**.
  Until now a session could only be re-run whole: on ten repositories where six had succeeded, that
  meant six AI calls to redo good work — and the agent going back over code you did not want touched
  again. A targeted pass also only reserves the repositories it touches, so two projects of the same
  session, on different repositories, can run side by side. Re-running everything is still one click
  away; nothing became implicit.
- **Check branch state — repair a session without spending an AI call.** When projects are stuck in
  *error* although their work is already committed, a button on the session re-reads the real state
  of each branch: if it carries commits its diff is regenerated and the project goes back to *commit
  ready* (or *pushed*), with the **Create MR** button back. Nothing is glossed over — a branch that
  really is empty stays in error, with its message. Re-running the session would fix the same thing,
  but at the cost of one AI call per repository, to redo work that is already done. The button only
  appears when at least one project is in error.

- **Notes, todos, reminders — and a morning brief.** A new **Notes** tab replaces the sticky notes and the
  notepad tab of everyday work, with one difference that is the whole point: it lives inside Mergerie, so a
  note can point at what you actually track, and it travels in the backup.
  - **Today** opens the day: reminders due, today's todos, sessions where the AI is waiting for an answer,
    failed verifications, merge requests that arrived since yesterday, and those reviewed days ago but still
    open. Action-first, each section hidden when empty, every line clickable. It is computed entirely from
    the local database — **no AI call, no token, no network** — so it appears instantly. On the first opening
    of the day the app lands here rather than on the tab you left; once a day, and switchable off in
    Settings → General.
  - **Todos** with high/normal/low priority and an optional due date that doubles as a **desktop reminder**,
    snoozable by **+1 h** or **tomorrow 9 am**. Ticking one keeps it, struck through, for seven days, then
    files it under *Archived* — nothing is ever deleted behind your back.
  - **Pages** of free-form notes in Markdown, with live preview, autosave, pinning, search over title *and*
    content, and export to `.md`.
  - **`n` from anywhere** opens a one-field capture: type, Enter, done — no navigation, because you were in
    the middle of something else.
  - **`!214` and `PROJ-720` become links** wherever you write them. If a number exists on several
    repositories the link goes to a pre-filled search rather than guessing one; if it exists nowhere it stays
    plain text rather than becoming a dead link.
  - A **merge request** or a **Jira ticket** can be added to the todos in one click, pre-filled and linked —
    and if one already follows that object, the button says so instead of creating a silent duplicate.
  - The tab carries **two badges**: red for what presses — todos **overdue** or at **high priority** — and
    blue for the rest still to do, their sum being the number of open todos. Red does not read off the
    “High” badges alone: a normal todo whose due date passed three days ago asks just as much, and lateness
    is exactly what gets forgotten. Hovering says what the number is made of.

- **The full guide now exists in English.** Every tab, objective verification and its script contract,
  `.env` configuration, enterprise TLS, local clones, data & backup and the security model — the whole
  document, not a summary. Until now the only complete documentation was in French, which put anyone
  arriving from the mirror in front of eleven hundred lines they could not read. The two versions must keep
  the same section structure, and `npm run check` fails when they drift apart or when a link points at a
  heading that no longer exists.

### Changed

- **The Settings sub-tabs are ordered by the journey, and the first one is Git.** The old order
  told the story of the order in which features were written: the bar opened on "Specific review
  rules", whose contents apply to nothing as long as no repository is tracked and no token is
  set — while the onboarding was already sending its own first step to Git. It now reads
  connect (Git) → choose the code (Repositories) → tune the review (Merge Request, Rules,
  Verifiers) → tune the tool (Notifications, General) → the optional integrations (Jira,
  Jenkins) → the test bench. A fresh install therefore lands on the token without which nothing
  works, the last sub-tab you visited is still remembered (by name, so nobody is displaced), and
  three tooltips that had stopped being true were fixed along the way.

- **The "review skill" setting is gone: the skill is written in the prompt template.** A field
  of its own meant understanding that it fed a `{skill}` hole hidden inside a text you can
  rewrite anyway — and the template is exactly where you choose what you ask the AI. Existing
  installations are migrated: whatever skill was configured is copied into the templates, so
  nothing changes for anyone and no `{skill}` is left to be sent verbatim to the agent. A
  template that was never touched comes out identical to the default, so it keeps following the
  interface language.

- **The commit message chosen for a session now applies to every one of its commits.** It was
  used by the first run only: a follow-up committed under its own first line, the resume after
  questions under a fixed sentence, and a convergence pass under the pass number. Anyone who
  prefixes commits with a ticket key or a team convention had the rule broken exactly where
  nobody re-reads it — the commit is already pushed. When the field is filled it is now the
  rule for the whole session; left empty, nothing changes and each gesture keeps its own
  default, which says what it just did.

- **A Jenkins job's page is three separated blocks instead of one flat sheet.** The launch form,
  the run history and the details of the selected run all sat on the same background, with the
  same gap between two zones as between two lines: it read as one column, not three subjects.
  Each is now a card of its own on a recessed background — the boundary is seen rather than
  inferred, in both themes. The history became a real list (rules between rows, no floating
  gaps, the date on its own line so verdicts line up), the selected run is marked by an accent
  bar and a bold number and not by a shade of grey alone, and the filters sit in a header that
  stays put while you scroll — filtering after ten lines no longer means scrolling back up.
  Only the body scrolls now, so `Run` stays reachable instead of sinking under the history, and
  the run details follow you down: comparing "what I am about to launch" with "what went out
  last time" is what this window is for.

- **The Jenkins refresh interval is now a setting.** *Settings → Jenkins* holds it — every N
  minutes, 0 = never, one minute by default and capped at an hour — instead of a hard-coded
  30 seconds, and it lives in the database like the merge request and Jira intervals rather than
  in one browser. It applies without reloading the page. The tab's "Do not refresh on its own"
  checkbox stays as a local, immediate pause that wins without touching the setting.

- **The Jenkins filter dropdowns look like the rest of the tab.** Raw browser selects belonged
  to neither the chips below nor the folder boxes above; each filter is now a pill — parameter
  name inside, value on the right, drawn chevron — and it tints when a value is picked, so an
  active filter is visible without reading it.

- **The Jenkins menu icon says which tab it is.** It used to be the play triangle — the very
  symbol on the tab's own "Run" buttons, which told you the tab could start something rather
  than what it was. It is now a pipeline: one stage feeding the next, which is what a Jenkins
  job is, and it cannot be mistaken for the git branch icon two rows above.

- **The parameters in the Jenkins list are readable.** They sit on their own line as
  name/value chips instead of trailing the status, the date and the author — all grey, all
  separated by middle dots, which read as a sentence rather than as pairs.

- **The Jenkins list spells out every parameter of the last run.** It used to show three and
  count the rest as `+2`, which sent you hovering or opening the job's page for the very
  question you were asking while reading the list. Lines wrap instead. Values longer than 60
  characters are still cut — three thousand characters in a list row is a wall, not information.

- **The Jenkins job search now matches what the line shows.** Not just the path: the branch or
  tag, who started the run, and the parameters it went out with. Searching `ENV=prod` and
  finding nothing while it is written on screen is the surest way to stop using a search field.

- **The Jenkins job page and build console are wider.** The history now sits next to the run
  details, and console lines of three hundred characters had nowhere to go in 900 px.

- **A Jenkins job that expects parameters now says so before you click.** Its button reads
  `Run…` and its tooltip gives the number of parameters, and the job's page explains that the
  values shown are the ones that will be sent. The behaviour had not changed — the button
  already opened the page instead of launching blind — but nothing announced it, so the page
  read as an information panel rather than the form it is.

- **The tab shortcuts now go up to ten.** With Jenkins the bar holds ten tabs, and there is no
  "10" key: the tenth is on `0`, as in a browser. Without it, adding a tab silently took its
  shortcut away from the last one — and the help sheet reads the real range from the bar.

- **`Request a fix` is now `Send a follow-up`.** The button was named after one of its uses, and
  people were using it for all the others: asking for changes, giving further instructions, asking
  what was done and why. One word now covers the whole cycle — *prepare a follow-up* while the
  session runs, *follow-up waiting* on the card, *send the follow-up* when you decide — and the
  tooltip says what actually happens: the session continues, the AI keeps all its context. The
  exploration button (`Follow-up question`) and the form's `Run iteration` / `Ask the question`
  follow suit.

- **The tabs are reordered into four pairs.** Their order used to be the order they were *added* in, not a
  designed one — which put Stats, the rarest tab and one of the three carrying no badge, in third place, and
  Notes second-to-last even though it holds the morning brief the app opens on. They now read
  **Reviews · AI Dev** (the core: review, produce), **Notes · Jira** (what I have to do: my todos, my
  tickets), **Git · Docker** (my machine: repositories, containers), **Stats · Settings** (the meta: measure,
  configure). At eight items a flat list gets counted rather than scanned; four pairs are remembered — and
  the number shortcuts become learnable along with them. The keys now follow the bar **read from the DOM**
  instead of a list copied beside it, which could silently drift so that `3` opened something other than the
  third tab. The command palette and the guide follow the same order.

- **The Statistics menu entry is now “Stats”, and the tagline sits on two lines.** With an eighth tab in
  the bar, the longest label was the one that could most afford to shrink — English already said “Stats”.
  The tagline under the product name no longer runs all the way to the navigation: it breaks where the
  sentence does, between what the AI prepares and what you merge.

- **The Links tab now leads with what you do every day.** Its top bar carried setup buttons only —
  new environment, new service, import — while finding a link, the daily gesture, had no place at
  all. A single search field takes that space and filters **both halves of the screen**,
  grid and free links together; `+ Add` and a `⋯` menu hold the rest. When the grid has nothing but
  the free links do, the message points down instead of claiming nothing matches. Creating a service
  now asks for its addresses, one row per environment, and scrolls to the new row rather than
  leaving you to find it. Columns can be reordered from their header, services pinned to the top,
  and the free-link checkboxes only appear when you ask to select.
  The `⋯` menu also carries **Delete every free link** — the escape hatch from a bad bookmark
  import, with a confirmation that states the count and says the grid is left alone.

- **A grid cell can hold several addresses, each with a name.** One cell was one URL, so writing a
  second one silently overwrote the first — which is wrong the moment a service exposes more than
  one view in the same place: a production Kibana is as many addresses as it has saved filters. Each
  now carries a name (“payment errors”, “API latency”), the pencil opens one row per address, and the
  palette finds each by its name. How many a cell shows is judged on the row: under five addresses
  everything is displayed, past that a `+N` expands in place and its tooltip names what it hides.
  `Expand all` opens every cell at once and is remembered. Existing cells are carried over untouched,
  as single unnamed addresses.

- **Filters for environments and services, labelled and always on screen.** Environments are chips
  that hide columns — one click means “that one”, and a service with no address in the kept columns
  drops out rather than showing an empty row. Services are chips as well — opening a menu to see
  what you filter on is one click too many — with a sifting field past a dozen of them. Tags now carry their count. All three survive a reload, and one button
  releases them.

- **A free link can be filed into a service — a new one or one that already exists.** Turning links
  into a service could only ever create one, so filing had to happen in a single sitting or not at
  all. Every free-link row now carries a `File` button, the picker offers the existing services with
  a search field, and `File everything into` sets one environment for all the rows at once.
  `Select all` ticks whatever the current filter left — sift, tick, file, repeat — and a link
  filtered out of sight leaves the selection rather than being filed silently.
  Addresses are appended to the cell instead of replacing it — two links filed into the same place
  both fit, where the previous code silently kept only the last — and the link's label becomes the
  address's name.

- **Bookmark import now builds the grid it finds in your tree.** A folder whose children carry
  environment names describes a grid, not filing — and flattening it into free links was strictly
  worse than what the browser already does. The preview builds the grid and shows it before creating
  anything, with a count per cell and a box to refuse it. Labels that repeat across environments
  become one row each (`bo`, `api`); labels specific to each environment become one row for the
  folder with named addresses (a Kibana and its saved queries). Two spellings of one environment
  merge into a single column, a numbered environment stays distinct, and a sub-folder below the
  environment becomes its own row. Nothing is guessed about your domain: the only clue is an
  environment name, from a wide French and English list.

- **An environment is edited and deleted from its own name.** Renaming, recolouring or removing a
  column sat behind a gear that only appeared on hover: the feature existed and nobody found it.
  The column's name is now the button, and deleting says how many addresses go with it. The free
  links open their first level of folders and no more, with `Expand all` / `Collapse all` for the
  two extremes — remembered across reloads — and a fold button on every folder that holds others.

- **An environment with no service could not be reached at all.** Its settings live in the grid's
  column header, and the header was not rendered until a service existed: a freshly created
  environment could be neither renamed nor deleted, and the screen announced “nothing matches this
  search” to someone who had searched for nothing. The table is now drawn as soon as there is one
  column, with a row saying why it is empty.

- **The search reaches the names of the addresses inside the grid**, not just service names and
  URLs — and a cell then shows only the addresses that match, so you read the answer instead of
  re-reading the cell. A query can mix both levels: `logs apache` takes one word from the row and
  the other from the address. The grid's columns also share the available width and shorten long addresses instead of
  pushing the table into a horizontal scroll.

- **A free link is filed into a folder as you create it.** The form offers the existing folders and
  accepts new ones — a slash creates the sub-folder on the way. The import preview also lets you
  rename a proposed row and merge several of them into one service, since the detection reads folder
  names and cannot know that two of them mean the same thing to you. The import dialog is wider, so
  a five-column grid can be read straight on.

- **Free links keep their full folder path.** Grouping on the last segment made `seres/prod` and
  `logs/prod` merge into a single “prod” group — the tool destroyed a structure the browser
  preserves. The list is now the real tree, at full depth.

- **Bookmark import no longer dumps everything in.** The preview is folded by folder, with a count
  and a checkbox per folder, and nothing is ticked: you unfold what you want and import twelve links
  instead of two hundred. The root folder no longer becomes a tag — present on every link, it
  filtered nothing while taking the first spot. Past a dozen, the free links group by folder.

- **The presentation video is recorded in both languages, and shows the new tabs.** `npm run record:demo`
  now produces a French and an English `.webm` rather than one French recording, and the tour takes in
  Notes, Links and the collapsing column alongside the screens it already covered. Dropdowns are redrawn
  inside the page while recording: a native list is painted by the operating system, outside the page the
  camera films, so it never appeared — you saw the cursor click and the value change on its own.

- **AI Dev lists lead with what just finished running.** They were ordered by creation, so a session you
  launched minutes ago sat below one created last week and never run. Whatever is running now comes first,
  then the most recently executed. Execution is what counts: fixing a prompt, pushing a branch or tidying a
  session away no longer jumps it ahead of the one that actually just ran.

- **The verifier form now opens on demand.** Settings → Verifiers used to lead with the whole form — name,
  command list, covered repositories — which pushed the verifiers you came to look at off the screen. The
  list comes first now, and “Add a verifier” opens the form; so does “Edit”, already filled in. Saving or
  cancelling closes it again.

### Fixed

- **The demo no longer empties itself at midnight.** Jenkins demo data is dated relative to
  now, so past midnight the most recent run fell "yesterday" and the menu badge — which counts
  the jobs that ran *today* — hid itself. A demo that cannot produce the screen its own
  documentation describes is worse than no demo: the recording of the English presentation
  started at 23:50 and failed on that badge at 00:10. The most recent run is now kept on the
  right side of midnight, the others keep their real spacing, and the job list is rebuilt on
  each request so a demo server left open overnight does not serve yesterday's "today".

- **Pending review comments now show up in the demo.** They were seeded on files that the demo
  diff never contained, so they existed in the database and nowhere on screen. The seed and the
  viewer now read the same diff for a given merge request.

- **A running verification is now visible.** Clicking `Verify` on a merge request started a job
  and then showed nothing: the request answers in milliseconds while the work takes minutes, so
  the button's spinner was gone before the run even began. The button now reads `Verifying…`,
  spinner included and disabled — a second click cannot start the same verification again — and
  the card carries the same "in progress" marker a review uses. The state comes from the server,
  so it survives a tab change, a re-sorted list and a page reload, and it clears itself when the
  job ends. A review on the same merge request marks the card without spinning the `Verify`
  button: a spinner pointing at the wrong command is worth less than none.

- **A page open in another tab can no longer act on your behalf.** Listening on `localhost`
  protected nothing against this: your own browser is the one sending, and a plain form on any
  website goes out without a preflight — the routes that do not read their body ran as-is, which
  covers wiping every report, publishing your pending comments on a real merge request with your
  token, and launching an agent on your folders. Any request that writes while announcing a
  foreign origin is now refused, with a message that names the likely culprit. Reads are
  untouched, and so are requests with no origin at all — `curl` and your own scripts keep
  working, while a browser always sends one.

- **A brand-new install no longer loses its first coding session.** One migration sat before the
  `CREATE TABLE` it patches: on a fresh database it threw "no such table", the empty `catch`
  swallowed it, and the column only existed on databases where the table predated the migration.
  The first coding session ran the agent for minutes, then died on `no such column:
  session_note`, leaving the work uncommitted. The migration moved, and `npm run check` now
  verifies that every migration follows its `CREATE TABLE` — the rule was written down, it is
  now enforced.

- **A follow-up you did not push is no longer destroyed by the next pass.** Without auto-push —
  the default — a follow-up commits without pushing, so the local branch is the only place that
  commit exists. The next pass realigned on `origin/<branch>` as soon as the remote branch
  existed, and the log said "aligning". The local branch is now kept whenever it carries commits
  the remote does not have, and the log says how many. If both sides diverged the local still
  wins: a push refused for non-fast-forward is a failure you can see and repair, unlike an
  overwrite.

- **Everything the server writes now follows the interface language.** The interface had been
  translated for a long time; the server had not. An English user got English screens and then,
  the moment anything ran, a French job log and French error messages — precisely when you need
  to understand what is happening. The job logs, error messages and job boundary lines of the
  server modules now go through the dictionary, and a test runs the same session in both
  languages and fails if a single accented line comes back.

- **A commit message filled in after the fact is applied on the next run.** You launch a
  session, you see a badly named commit go by, you fill in the commit message field and
  relaunch — and nothing changed, because the AI finds the work already done and commits
  nothing, leaving the field with nothing to name. The last commit is now renamed instead: only
  the message changes, the commit's contents are untouched and no extra commit appears. Not when
  the branch is already on `origin` — renaming a published commit would rewrite a history the
  forge, a merge request and possibly a colleague already have; the job log says so rather than
  staying silent.

- **Reopening Mergerie on the Jenkins tab no longer lands on an empty tab.** The last tab you
  visited is restored at startup, and it was opened while the script was still being evaluated:
  the Jenkins tab reads state declared further down the same file, so it threw, the list stayed
  empty and an "unexpected error" appeared. The landing now happens once the script is fully
  loaded. The failure only showed up on the second reload of a day — the first goes through the
  morning brief, which lands later and therefore worked.

- **Open dropdown lists are readable in dark mode.** The list a `<select>` opens is drawn by the
  operating system, not by the page, and without a `color-scheme` declaration it was always
  painted light — light text on a white background. Every native control now follows the theme:
  dropdowns, scrollbars, date pickers.

- **A Jenkins field no longer shows up prefilled with a plugin error.** Dynamic parameters
  (Extended Choice, Active Choices) build their list from a script evaluated when the page is
  rendered; seen from the API that evaluation can fail, and the plugin returns its error
  message — *Could not get Environment from ENV Param* — where the list should be. It was taken
  for a value and prefilled the field, so a run would have sent that sentence to Jenkins. The
  field is now left empty, says why, and links to the job in Jenkins.

- **Jenkins choice parameters are dropdowns again.** The job request asked for a fixed list of
  fields, so anything a parameter plugin exposes under another name never arrived — a choice
  parameter fell back to a free-text field where you retyped, by hand, a value Jenkins already
  knew. Every field is now requested, and Extended Choice parameters (all options in one
  comma-separated string) are understood too.

- **A Jenkins build console no longer scrolls sideways.** Long lines — a command, a classpath —
  went off to the right, so reading the error you had opened the console for meant scrolling
  horizontally. Lines now wrap.

- **A confirmation no longer opens behind the window that asked for it.** Confirming an action
  started from another modal — running a Jenkins job from its page — put the question
  underneath, with its button unreachable. Confirmations now sit above other modals.

- **Error messages are no longer hidden behind a modal.** An error is most often raised from
  inside a modal — that is where forms get validated — and the message appeared underneath it: you
  saw a form refusing without ever being able to read why, and its `Copy` button was out of reach.
  Messages now sit above everything, including modals and the full-screen code explorer.

- **The code explorer's tree no longer closes under your fingers.** Clicking a file rebuilt the tree
  and recomputed which folders were open from a single rule — "expanded if it carries a change" — so a
  folder you had opened by hand collapsed at the very moment you opened one of its files. What you
  expand or collapse yourself is now remembered for the visit; the next diff starts fresh.

- **“Mark as handled” now moves the merge request out of the Reviewed list.** The button in the
  report refreshed the report and nothing else, so the card stayed in a list it no longer belonged
  to and the stage counter kept the old number until the next reload — the same gesture from the
  “To handle” queue already updated the list. “Reopen” brings it back the same way.

- **Importing bookmarks no longer leaves the Links tab saying it is empty.** The grid only looked at
  services and environments, so after an import it answered “no links yet” directly above the links
  that had just arrived — and offered to import them a second time. The two empty screens are now
  told apart: with nothing at all, importing is offered as the shortest path to a useful tool; with
  free links but no grid yet, the message explains what the grid is for and points at the links
  below.

- **A filled grid cell can be corrected again.** The Links tab let you type a URL into an empty cell,
  and then never again: a filled cell was only a link, and the service form held no address field.
  Fixing a typo meant deleting the whole service — losing its other URLs and its contextual links —
  and typing everything back. A pencil now appears on hover, the field opens pre-filled, and
  clearing it clears the cell, which is what the guide had been promising all along.

- **Collapsing the navigation column no longer empties the screen.** The collapse button lives in the
  column with the tabs, and the tab handler took it for one of them: clicking it deactivated every tab,
  blanked the content area, and stored “undefined” as the last tab visited — so the next reload showed
  nothing either. It now only listens to buttons that actually carry a tab.

- **A link pasted into a note is now clickable.** URLs written in a note page or a todo's note become links
  opening in a new tab — `http`/`https` only, since a note is text you paste without re-reading it and a
  link the tool builds has no business being able to run anything. Sentence-ending punctuation stays outside
  the link, and a reference contained in a URL is no longer transformed a second time: pasting a Jira link
  no longer built a ticket link inside the URL's own text.

- **The “say why” field of a watched ticket holds several lines.** A reason rarely fits on one — “blocks the
  billing migration — tell Sofia as soon as it is in review” already overflowed. Both the add field and the
  one on the card are now resizable text areas: Enter starts a new line, Ctrl/Cmd + Enter saves, Esc closes
  without changing anything. On the card the buttons moved below the field, which in a narrow column left
  barely a hundred pixels to write in. Line breaks are kept when the note is displayed back.


- **The branch explorer now says it is working.** Clicking “Analyse” could look like nothing happened:
  the loading skeleton sat inside blocks that open folded, and a clone can take a minute. Each repository
  now announces its state in its own header — *waiting*, then *analysing* with a spinner, then its branch
  count — so on several repositories you can see which one is being worked on, since they are handled one
  after another. The button spins too, and a repository that fails opens its block to show why rather than
  keeping the reason shut inside. Those blocks also regained a **chevron**: `display: flex` on their
  summary had removed the browser's native marker, so nothing said whether a block was folded or not.

- **A code template inside a Jira table is readable again.** Technical tickets routinely lay a template out
  as a table — a label on the left, JSON on the right. A Markdown table holds one line per cell, so the code
  arrived flattened onto a single line, its indentation collapsed by the HTML and impossible to copy. Tables
  whose cells carry a code block, a list or several paragraphs are now **unfolded**: each row becomes the
  label followed by its block, rows separated by a rule. Ordinary data tables are untouched — and a `|`
  inside a cell no longer opens a column of its own and shifts the whole row.

- **A Jira table with no header no longer loses its first row.** Markdown requires a header row; a Jira
  table does not. The first row was promoted to a title regardless — so a header-less table lost a line of
  data to the heading, and a key/value table (whose header is the first *column*, making its first row
  mixed) lost a whole pair. Only a row whose cells are all headers is treated as one now; otherwise an
  empty header is emitted, which the display hides rather than showing a blank grey band. Header cells
  outside the header row are rendered in bold, Markdown having no column header.

- **Markdown rendered outside a review report had no styling at all.** The Jira description and comments,
  the note-page preview and a todo's note all use a container that, it turned out, no CSS rule ever matched:
  code blocks had no background, no padding and no horizontal scroll, so a long line pushed out of the card
  instead of scrolling inside it. They now look like the code in a review report.

- **The inline comment box no longer runs off the side of the screen.** In the code explorer, the diff
  area is as wide as the file's longest line, and the comment editor stretched to match — so on a file with
  one long line, its “Send” button sat thousands of pixels to the right and you had to scroll sideways to
  post what you had just typed. The editor now sticks to the left edge of what you can see and sizes itself
  on its own content, whichever way you scroll. Existing comment threads got the same treatment: they were
  stretched to the same width and read as one endless line.

- **Saving an exploration again no longer resets its repositories.** Reopening a finished exploration and
  saving it — even without changing anything — sent every repository back to “to run” while the session
  itself still read “done”. Mergerie only rebuilds the project rows when their composition changes, but the
  comparison included the base branch, which the run *resolves* and writes back and which the form never
  sends. That branch is a result, not a choice, so it no longer takes part in the comparison. Genuinely
  changing the repositories still rebuilds them, as it should.

- **The base run is replayed every time, instead of being reused.** Mergerie used to cache it per set of
  commits — the base does not move while you iterate, so why pay for it twice? Because the commits are only
  half the story: restart a local service, apply a migration, reinstall a dependency, and the same commits
  give a different answer. The cache was wrong in both directions: a red base you had just fixed outside git
  stayed stuck, blocking the merge request on a "base already red" that was no longer true — and a green
  base that had since gone red made your branch take the blame for a failure that was not its doing. A
  verification now costs two runs; unticking "also run the base" still buys you one, at the price of a
  verdict flagged as non-causal.

- **Dropdown lists no longer spill out of their block.** Any list-with-search — “pick a local project” in a
  verifier, a branch, a git ref — now opens attached to its field and flips above it when there is no room
  below. It used to be clipped by whatever container it sat in, and the workaround for that reset the
  container's scroll position, so the list you were reading jumped back to the top and the menu ended up
  floating well under the block, detached from its field.

- **An “in place” verifier no longer refuses a directory that merely holds untracked files.** It asked for
  a directory with nothing at all in `git status`, which in practice meant almost none: a `.env.local`, a
  build folder, a scratch note were enough to be turned away. What has to block is a checkout that would
  lose work — untracked files are in no commit, so the detached checkout leaves them alone. They are now
  counted, reported by “Test the directory” and noted in the run log, since they are still there while the
  tests run. Modified *tracked* files still refuse the run: Mergerie never stashes your work for you.

- **The report stays put while you scroll the list of merge requests.** Under “Reviewed” and “Processed”,
  list and report shared a single page scrollbar: going down the list to pick another merge request
  carried the report off the screen, and you had to scroll back up to read it — though the whole point of
  the two columns is to look at both at once. Each column now keeps its own scrollbar, and reaching the
  bottom of the list no longer starts moving the page underneath.

- **“Top 5 — recent activity” now shows the time, not just the date.** It ranks repositories by how
  recently they were pushed to, and several of them usually share the same day — so the order looked
  arbitrary. The last-commit column of the projects table is unchanged: there, nothing depends on the order.

- **“Top 5 — recent activity” now ignores repositories you no longer follow.** A repository whose merge
  request fetching is switched off is one you have stopped watching; it had no business heading the list of
  what is moving, and the forge call it cost is exactly what turning that switch off was meant to avoid. It
  disappears from the ranking, and from the “last commit” column, until you follow it again — disabled
  repositories already behaved this way. The caption under the ranking also said “default branch”, which
  stopped being true when the ranking started looking at every branch.

- **A modal no longer takes your typing with it when you click beside it.** Two different mishaps looked
  the same. Selecting text in a field and releasing the mouse a few pixels outside it counts, for the
  browser, as a click on the backdrop — so a dialog you never meant to leave closed, and the prompt you had
  written was gone; the same went for dragging a textarea's resize handle. A click now only closes a modal
  if the mouse was *pressed* on the backdrop too. And a genuine click beside a dialog you have started
  filling in no longer discards it: the dialog gives a short pulse and reminds you that Escape or Cancel
  closes it. Untouched dialogs still close on a click beside them — opening one and changing your mind
  stays a quick gesture — and searching or filtering inside one does not count as filling it in.

- **Tell one AI Dev session from the next at a glance.** A session is a tall block — prompt, project list,
  the agent's questions, an error — and a one-pixel rule between two blocks that size gets lost in the
  whitespace: you could not see where one ended. The three lists now show real cards with air between them.
  The error box, which used to be rendered *beside* the card, sat between two sessions without saying which
  one it belonged to; it now lives inside its own.

- **“Top 5 — recent activity” now looks at every branch.** It only ever read the default branch, so a
  repository where the work lives on feature branches looked asleep for months while people pushed to it
  daily. GitLab is asked for commits across all refs; GitHub has no equivalent, so the repository's events
  — the only place a push outside the default branch shows up — are read instead, falling back to the
  default branch when they are unavailable or older than the 90 days GitHub keeps them.

- **Stop sending the same instructions twice when a session cannot be resumed.** Falling back to a fresh
  session re-injects the context the lost session was holding — which is right for a follow-up request, but
  a first run already carries the whole task. The prompt, review report included, was therefore sent twice
  in a single call.

- **Escape no longer leaves a button spinning forever.** Some dialogs hand back a promise — the one that
  asks which verifier to run, for instance. Closing them with Escape hid the dialog without settling that
  promise, so the button that opened it stayed in its loading state indefinitely.

- **Say when a requested agent session could not be resumed.** An agent session belongs to the directory
  it was created in, and Mergerie works in its own clone — so an identifier taken from your own checkout,
  or from a session opened by hand, is never found there. The work already restarted from a fresh session
  with the context re-injected, but the substitution was only visible in a log line that scrolls away: the
  card now says it, and the field warns as soon as you paste something.

- **“Merge” and “Create the MR” now show they are working.** Both call the forge, which takes a moment
  while the dialog stays on screen; with no indicator the button looked inert and invited a second click.



- **Hiding a status now narrows the search instead of sifting an extract.** Jira caps a search at a
  hundred tickets; unticking a status only removed it from those hundred, so tickets you expected to
  surface never did. The exclusion is part of the query now, like projects and sprints. Custom workflow
  statuses were already handled — the colour follows the status *category*, not its name — and a status
  stays on offer once hidden, so you can put it back.
- **The status filter now lists your workflow's statuses, not just the ones on screen.** A status that
  exists but happens to be on none of the fetched tickets was simply not offered. The statuses of the
  projects concerned are loaded alongside — the selected ones, or those of the tickets shown. Not the
  whole instance: that would add dozens of unrelated entries, and the endpoint for it requires
  administering Jira, which most accounts cannot.

- **The Jira ticket list no longer changes width with the tickets in it.** A long title stretched the
  left column from 360 to 610 pixels, so filtering made the whole layout jump. A flex item refuses by
  default to go below the width of its own content; the column now holds its size, and a long title wraps
  onto the next line instead of being cut — it is what tells you whether to open the ticket, so hiding
  half of it meant hovering to read it.
- **The "watch a ticket" key box looks like the rest of the tool.** It was the one unstyled browser
  input among styled controls. It now has the same treatment as the other fields, in a fixed-width
  font — you type a reference there, not a sentence.

- **Filtering by project no longer makes tickets vanish.** Narrow to your own tickets, pick the project,
  then drop the assignee filter, and the tickets you were looking at disappeared instead of being joined
  by their colleagues'. Jira caps a search at a hundred results ordered by last update: with no assignee
  constraint those hundred come from the whole instance, and your project's tickets can be nowhere in
  them — the project filter was then sifting an extract, not the project. The selected projects are now
  part of the query Jira answers. And whenever a list is capped, the counter says so ("100 of 340 shown")
  instead of letting it look complete.

- **A Jira ticket's title no longer shares a line with the buttons above it.** A global `header` rule
  written for the app's own header applied to *every* `<header>`, including the one in the ticket detail:
  its title and chips were laid out beside the action buttons instead of below them. The rule is now
  scoped to the app header.
- **The ticket key in the watched list opens Jira.** It was plain text, while every other key in the tool
  is a way to get to the ticket.
- **Confirmation messages are no longer written in red.** Every toast used the error colour, so
  "Repository updated" looked exactly like a failure — the one thing a confirmation must not do. A
  success now carries a discreet green edge and reads in the normal text colour; an error keeps its
  full red border and red text, and still stays on screen until you dismiss it. The louder of the two
  is the one that needs you.
- **A Jira refusal now says what Jira actually refused.** Errors surfaced as a bare "Jira 400 Bad
  Request": the response body, where Jira explains itself ("The JQL query is unbounded", "Field 'x' does
  not exist"), was thrown away. Its messages are now part of the error you see.
- **Asking for every assignee no longer breaks the search.** With nobody ticked and done tickets included
  there was no constraint left at all, and Jira Cloud rejects an unbounded query. The search is now bounded
  to the last year of activity in that one case — invisible in practice, since the list is sorted by last
  update and capped at a hundred results.
- **Creating a coding session no longer fails with "t is not a function".** Any validation problem —
  a missing branch name, the same project picked twice, an unknown project — produced that message
  instead of the real one, because a callback parameter shadowed the server's translation function.
  The four messages now say what is actually wrong. The same shadowing existed in fourteen other
  places, all waiting to bite the same way; they are renamed, and a new check (`npm run check`) fails
  the build if the name `t` is ever bound to anything but the translation again.
- **Demo mode applies Jira status changes for real.** Picking a transition answered "ok" and changed
  nothing: the list reloaded on the old status, and the menu counter never moved. A demo that accepts an
  action without reflecting it teaches the opposite of what the tool does.
- **Demo mode can finally open the code viewer.** "View diff" — on a merge request as well as on a
  session project — failed every time in demo mode: the viewer goes through a real git clone, and the
  demo repositories point at a forge that does not exist. Anyone discovering the tool hit an error on
  one of its most central buttons. Demo mode now serves a coherent fictional repository: real unified
  diffs, a browsable file tree, per-file diffs, and file contents. As everywhere else, a path outside
  the tree is still refused — a demo must not teach the wrong reflex.
- **"Fetch new MRs" no longer fails in demo mode.** The button sits at the top of the home screen, and
  pressing it in the demo produced one red "GitLab token not configured" card per repository — the
  first thing a newcomer saw. A scan now legitimately reports what is already there, without going
  near the network.
- **Stop now really stops the agent.** The button did what it promised everywhere except where you
  press it: queued jobs were cancelled and git steps were interrupted, but the agent itself — the
  long phase, and the reason one presses Stop at all — kept running to its fifteen-minute timeout,
  still writing into the clone and still spending tokens. Its process was never registered with the
  cancellation machinery, so the stop flag was raised with nothing to kill. It is registered now,
  like the git and copilot paths already were.
- **The red Docker badge no longer counts containers you stopped yourself.** A container that
  exited cleanly — you stopped it, or a job finished its work — was counted as red alongside
  crash-looping ones, so the alarm rang every single day; an alarm that always rings stops being
  read. Only what is actually wrong is counted now: *restarting* / *dead*, plus containers that
  exited **with an error**. Clean stops stay visible in the tooltip, just not in the number, and a
  container whose exit code cannot be read is left out — one does not cry wolf on a guess. The
  state filter gained a matching **Exited with an error** entry, next to the existing *Stopped
  (exited)* which still covers both.
- **Re-running a session whose work was already committed no longer reports a failure.** When a
  project failed *after* its commit — a refused push, for instance — re-running it sent the AI over
  code that was already written. It changed nothing, and "nothing to commit" was read as "the AI
  replied instead of coding": the project went back to *error*, with no diff and no **Create MR**
  button, although the work was there and ready. The branch is now inspected before concluding — if
  it already carries the work, the session picks up where it was, diff and MR button included. A
  branch that really is empty still gets the explicit message, with the AI's own answer in it.
- **The agent could fail with "no stdin data received in 3s".** Every agent process was started with
  an open standard input that nobody ever wrote to or closed, so the CLI waited for data, warned
  about it, and that warning ended up masking the real reason in the failure message — when it did
  not make the process exit outright. Standard input is now closed on launch, which is exactly the
  `< /dev/null` the CLI itself suggests.
- **Relaunching a failed session left its error badges on screen.** The previous failure was only
  cleared when the job actually started, so between the click and the start — minutes, behind a busy
  queue — the card still read *error* and nothing told you the click had been taken. Asking for the
  work again clears the failure right away, on the session and on each of its projects, and the list
  refreshes without waiting for the next poll. Same for off-repo sessions.
- **A job finishing next to another one refreshed nothing.** Since several jobs can run at once, the
  end-of-queue refresh never fired while any other job was still running, so a card kept its old
  state — stale error badge included. Lists now refresh as soon as the object they show stops being
  worked on.

## [1.1.0] - 2026-07-31

### Added

- **GitHub support — full parity with GitLab.** Repositories are now handled forge by forge: pull requests
  are discovered, reviewed, scored, commented (general, inline and replies) and merged exactly like GitLab
  merge requests. Coding sessions create the PR, convergence runs on it, and the Git tab (refs, preview,
  restorable deletions, branch explorer, ref finder) works on both. Settings gained a GitHub connection
  (URL for GitHub Enterprise, token, *Test* button), and the repository list a **Bulk add from GitHub**
  button. A repository is unique per *(forge, path)*, so the same path can exist on both forges.
- **Off-repo coding: the AI reports back, and you can ask for a fix.** Each folder now exposes
  **AI output** — what the agent says it did, which is the only window on its work when the folder did not
  change — and a session offers **Request a fix**: another pass over the same folders that *resumes each
  agent session*, so the AI keeps the context of what it just produced.
- **Docker → Compose: find a container.** A search field (service, container or project name) and a
  **Only show** state filter (running, stopped/not created, unhealthy, restarting, drifted) narrow the view
  service by service. A project with no matching service disappears entirely. Both settings are persisted
  and applied client-side, without querying Docker again.
- **Docker logs are readable again — and can be colourful on request.** An application running in a
  container usually colours its output, `docker logs` relays those escape bytes untouched, and the
  browser is not a terminal: every line came through buried under `[34mdebug[39m` and a control
  glyph. Lines are shown as plain text by default, which is also the lighter rendering when the
  stream bursts. A **Show colours** checkbox next to *Wrap lines* renders what the application meant
  — the blue of *debug*, the red of an error, the green of a 200 — and remembers your choice.
  Ticking it replays what is already on screen rather than restarting the stream, and the include /
  exclude filters keep matching on the plain text either way. Background colours are deliberately
  left out: they assume a terminal whose contrast you control, not a light and a dark theme.
- **Accents no longer break in the log stream.** A multi-byte character landing on a network chunk
  boundary was decoded as two invalid halves and shown as a replacement character. The stream is
  decoded properly now. The job log panel also strips escape sequences, which can reach it from an
  agent or from git.
- **"Not running" was three different situations.** The Compose state filter lumped them together
  under *Stopped / not created*, although Docker tells them apart and they call for different
  actions: a container that **ran and exited** wants restarting, one that was **created but never
  started** usually failed to start, and a service with **no container at all** has never been
  brought up. Each is now its own choice, and *Not running (all)* stays as the catch-all. The
  Actions sub-tab offers exactly the same list — the two "Only show" menus are now built from one
  definition, so they cannot drift apart.
- **The Docker badge counts stopped containers too.** Its red number only covered containers that
  were *broken* — restarting or dead — so a service that had simply exited stayed invisible from
  every other tab, although from the outside it serves just as little. Exited containers are now
  part of the red count. The two are still told apart where it matters: hovering the number reads
  "1 container in error (restarting/dead) · 1 stopped container (exited)".
- **Docker menu badges explain themselves.** Hovering the red or amber count in the Docker tab now shows
  what it counts ("1 container in error (restarting/dead)"), using the app's own tooltip.
- **Search across sessions.** A search field filters coding sessions, off-repo sessions and explorations
  by prompt, project, branch or folder. It resets when switching sub-tab, so it never contradicts the
  totals shown on the tabs.
- **Every iteration of a coding session is kept.** A session iterates (initial run, *Request a fix*,
  answers to the AI's questions, convergence passes); each pass now keeps **the prompt actually sent** and
  **its own AI answer**, instead of only the last output. An iteration picker appears in *AI output* from
  the second pass on, and shows the request next to the answer — reading an answer without knowing what it
  answered teaches nothing. Applies to off-repo coding too, folder by folder, and to **explorations**,
  where a follow-up question used to overwrite the previous answer.

- **Review reports keep the change requests that produced them.** The *Ask the AI for a change* section
  now lists the requests already made on a report, with their date, and opens the report version each one
  produced.

- **Merging asks for confirmation, with options.** A modal recalls the MR and its target branch and
  offers **squash** and **delete the source branch**, pre-checked from what was chosen when the MR was
  created. Creating an MR uses the same modal family (title + the two options) instead of a native
  browser prompt. GitLab keeps both at creation time; GitHub cannot express them there, so Mergerie
  remembers them and applies them at merge — the modal says so.
- **A tag recreated on another commit no longer blocks Git operations.** The safety fetch that precedes
  every deletion did not force tag updates, so a tag deleted then recreated elsewhere made it fail with
  `would clobber existing tag` — and the whole action was lost although the repository was fine. It now
  forces them, like every other fetch on the tool's own clones. Repositories you own (Git → Navigation)
  are deliberately left untouched: there, a local tag must never be silently overwritten.
- **The convergence dialog says what it will converge.** It named "the MR" even when started from a
  session — where the AI first codes and opens the MR. Title and opening line now follow the context,
  and the dialog shares the layout of the other confirmation modals.
- **Every confirmation now uses the app's own dialog.** The sixteen remaining native `confirm()` boxes
  (delete a repository, a rule, a session, a report; stop a job; git deletions and restores; Docker
  `down`…) share one styled modal: themed, translated, and with a button that names the action instead
  of a mute "OK". Irreversible actions are recognisable at rest, not only on hover.

- **Out-of-repo coding sessions can be edited.** They were the only kind you could not correct: a
  typo in the prompt or a wrong folder meant deleting the session and writing it again. The pencil
  is now on their cards too, and it reopens the same dialog. Editing only the prompt leaves the
  folders exactly as they were — their status, the AI's report and its session are kept, so a
  one-word fix does not throw away work already done. Change which folders are targeted and those
  do start over, which is the point.
- **Out-of-repo coding can be prepared and run later.** Its dialog only offered *Start coding*, which
  created the session and launched it on the spot — writing one down for later meant not writing it
  at all. It now also offers **Create without running**, next to it: the session is created in the
  "to run" state and its card carries a *Run* button, like every other session. Coding sessions and
  explorations already worked this way — their main button saves without launching.
- **See what is queued, and jump the queue when it is safe.** The log panel said "+3 waiting"
  without saying what. A **Queued** button now opens the list — what each job is, how much it has to
  do — and offers **Start in parallel** on any job that can run alongside the current one. The
  queue stays sequential by default; promoting a job is a deliberate act, and at most **three** run at
  once — past that you stop gaining time and start making them fight for the machine. When more than
  one is running, the banner says how many, since it can only describe one of them. Jobs that would touch the same repositories or folders are **refused**, not merely
  discouraged, and the line says which running job is in the way: two agents in one clone corrupt
  it, and waiting your turn is cheaper than repairing that. The queue obeys the same rule as it
  drains: it holds a job back rather than starting it next to a parallel job it would collide
  with, and it keeps its order instead of quietly skipping ahead. A queued job can also simply be
  removed.
- **A job that did not finish can be restarted from where you are.** The banner said "stopped" and
  left you to work out where to click. A **Restart** button now sits next to it and replays the same
  action on the same object. A review picks up where it stopped rather than redoing what is done:
  what is remembered is the intent, not the list, and the list is recomputed from the state of the
  merge requests. Git operations are deliberately left out — replaying "delete these twelve
  branches" from a small button, skipping the preview, is exactly what should not be one click away.
- **Stopping a Git or Docker job no longer looks like a failure.** Every other kind of job told a
  requested stop apart from an error; those two did not, so your own *Stop* came back in red with
  "stopped by the user" as the error message. They now end as stopped, like the rest.
- **The log panel gets a tab per running job.** Each keeps its own output and its own scroll
  position; switching tabs shows the other one rather than replaying anything. A tab **stays after
  its job ends**, carrying a dot for how it ended — green finished, red failed, grey stopped — and
  keeps its log until a new batch of jobs starts: the moment a job ends is exactly when you want to
  read it, especially if it failed. The tab bar only appears when there is more than one job — a
  lone tab teaches nothing and costs a line. Each tab of a running job carries **its own stop**,
  which leaves the others and the queue alone; the panel's *Stop* remains "stop everything" and now
  says so once more than one job is running, instead of claiming to stop "the running job".
- **A new session can continue an existing one.** Creating a coding session, an out-of-repo coding
  session or an exploration now offers an optional **Resume an existing agent session** field. Fill
  it in and no new session is opened: the work happens inside that one, so the AI still has
  everything it worked out earlier — its reading of the code, the decisions already made, what it
  already tried. Leave it empty and nothing changes. The id is the one shown by *Resume in terminal*
  on an existing session, and that button now appears on a session pointed at a supplied id too —
  without the `cd`, since where that session came from is not ours to know. The field is also there
  when **editing** a session, pre-filled with the current id, which is the only way to move a session
  onto another one after the fact; clearing it never wipes anything, so a form merely submitted
  cannot lose a session. A session belongs to one working directory, so if resuming is refused the
  usual fallback opens a fresh session with the context re-injected rather than losing the run.
- **Explorations show their resume command too.** They gained a resumable session, but their card
  never offered *Resume in terminal* — the button only existed per project, and an exploration has
  a single session shared by all of its repositories, working from the clone root rather than any
  one repository. It now sits with the card's own actions, where it belongs, rather than being
  repeated identically on every line.
- **Explorations remember, instead of being reminded.** A follow-up question used to paste the
  previous answer back into the prompt — but an answer is a summary, not the reasoning that produced
  it, so the AI had to work out again what it had already read. Explorations now run in a resumable
  session like coding sessions do, and a follow-up simply continues it. Pasting the previous answer
  back remains as the fallback, for dry-run and for the case where resuming fails.
- **Picking a branch no longer means scrolling.** In Git → Actions the source branch was a plain
  dropdown listing every branch of the repository, in whatever order the forge returned them — on a
  busy repository that is hundreds of entries. It is now a field you type into, like the repository
  picker next to it. The two other places where branches are chosen got a filter as well: the list of
  branches (or tags) to delete, and the branch table of the explorer. Both filters only *hide* rows —
  tick a branch, search for another, tick it too, then delete them together.
- **Your own review comments can be edited.** A typo, a wrong line number, a sentence you'd rather
  rephrase: an **Edit** link now appears on the comments *you* wrote — on a line in the code viewer
  as well as on the merge request itself. The editor opens in place, pre-filled with the original
  Markdown, and the change goes to GitLab or GitHub. Comments written by other people carry no such
  link: Mergerie compares each comment's author with the account behind your token, and if it cannot
  work out who you are, nothing is offered as editable.
- **The demo has comments now.** The review screen used to show "comments unavailable" in demo mode,
  since those routes went straight to the forge. A short fictional thread — one comment of yours, one
  from a colleague — makes the whole bottom half of a report worth looking at, and shows which
  comments you may edit.
- **Finished sessions can be tidied away.** Coding, off-repo coding and exploration sessions each
  gain a *hide* button: the session leaves the list without being deleted — its diffs, its AI
  passes and its merge request stay exactly where they were. A **Show hidden sessions** checkbox
  above the list brings them back, dimmed and dashed so you can tell them apart, and its state is
  remembered. When the box is unchecked, a count beside it says how many sessions are being kept
  out of the way: a session that vanished without a trace would be assumed deleted, and recreated.
- **A long prompt is no longer cut off in the list.** It used to stop dead at 220 characters, which
  is enough to lose the point of a detailed instruction, with no way to read the rest short of
  opening the session. The prompt is now folded to three lines with a **Show more** link, and the
  whole text is in the page — so the browser's own search finds it even while folded.
- **The log panel says how long the job has been running.** A review over thirty merge requests can
  run for a quarter of an hour; until now nothing told you whether it had been going for ten seconds
  or ten minutes. A counter next to the status ticks while the job runs and freezes on the total
  once it ends. It is computed from the server's start time, so a tab opened halfway through a job
  still shows the true elapsed time.
- **Two guard rails where there were none.** Running a free git command on several repositories now
  asks for confirmation — but only when the command can destroy unpushed work (`reset --hard`,
  `clean -fd`, `push --force`, `branch -D`…); a `git fetch` still runs on one click, because a
  confirmation you always accept teaches nothing. Docker's bulk action does the same for `stop` and
  `recreate`, listing the services it is about to interrupt, and its button turns red as soon as such
  a verb is picked. Stopping a *single* compose service is not guarded: it offers **Undo** instead,
  which costs nothing when the stop was intended.
- **Start a coding session straight from a Jira ticket.** The ticket detail gains a *Let the AI code it*
  button that opens the coding session modal already filled in: ticket content at the top of the prompt,
  suggested branch name and commit message from the key and summary, ticket number set. You pick the
  repository and add your own instructions — nothing is launched until you say so.

- **Mergerie has a face now.** The product mark — an `M` drawn as a commit graph, its two branches
  meeting on a green merge commit — sits in the header (one drawing per theme, since only the ink
  changes) and became the browser tab icon. The tab icon still carries the job state as its
  background: blue at rest, amber while running, red on error.
- **The interface got calmer, and a little more alive.** A study of what makes the tool pleasant to
  live in — it runs all day — turned into a batch of changes that share one rule: nothing is added
  that does not carry information.
  - **Lists stop blinking.** A refresh that changes nothing no longer rebuilds the list, so the page
    holds still while you read it. When a list really does load, its cards arrive in a short cascade
    — once, on load, not on every filter keystroke.
  - **The job log stops eating the browser.** A long run used to pile up tens of thousands of lines
    until scrolling stuttered; the panel now keeps the last few thousand and says so at the top.
  - **You can see how long it has been running, and roughly how long is left.** The remaining time
    only appears once it can be honest — several units done, at least twenty seconds in — and
    disappears rather than lie when the pace changes.
  - **Reading a report survives a refresh.** Scroll position, the tab you were on and the version you
    were comparing are kept while the report itself has not changed; when it does change, you land at
    the top of the new one.
  - **What is running is shown *on* the thing that is running** — the merge request or the session
    itself carries a soft pulsing marker, one object at a time. It stops when the tab is in the
    background and stays still (but visible) if you asked the system for less motion.
  - **New comments landing on a report announce themselves** discreetly, and a resolved discussion
    fades out instead of vanishing between two renders.
  - **`Ctrl`/`Cmd` + `K` opens a command palette**: jump to a tab, a stage, a merge request or a
    session by typing part of its name. `j` / `k` move through the current list, `Enter` opens,
    `Escape` releases. `?` shows the whole list of shortcuts.
  - **The tool reopens where you left it** — same tab, same review stage. Nothing else is restored:
    a stale modal or a stale report is worse than a clean start.
  - **The report panel opens on what changed since your last visit** — arrivals, departures, and the
    one that has been waiting longest. At most three lines, and nothing at all when nothing moved.
  - **A finished job says so once**, even if you were looking elsewhere.

### Changed

- **Action buttons follow one rule now.** A study of every screen found the same three problems
  everywhere, and they are fixed: a destructive button is recognisable **at rest** and not only on
  hover (`Merge`, `Stop`, `Delete` carry a red outline all the time); **one** strong-emphasis button
  per row, card or dialog, so the recommended path is unambiguous — the seven Makefile *Run* buttons,
  `Converge` in the new-session dialog and `Dismiss without review` all went back to neutral; and
  **Cancel is always on the left**, the action on the right, in dialogs and in inline forms alike.
  `Dismiss without review` also lost its green tick — it means "not now", not "approved" — for an
  archive icon.
- **Action rows are grouped by intent, and the grouping no longer depends on the language.** A merge
  request card and a report's detail panel line up their buttons in three declared groups —
  *consult* (view diff, context), *act* (converge, have the AI fix it, re-run) and *close* (mark
  done, merge, delete). Until now the groups were whatever the row happened to wrap into, so the
  same buttons clustered differently in French and in English. A group now stays whole: only the
  space *between* groups breaks.
- **`Delete the report` moved where it belongs.** It used to be the only button on the cards of the
  left-hand list, which put a housekeeping action on the same footing as the whole review journey.
  It now sits last among the report's own actions, in the detail panel, still red and still asking
  for confirmation.
- **The Dev AI columns stopped moving.** In coding, out-of-repo and exploration sessions the action
  column now has a fixed width, and the actions on the *record* (edit, delete) sit below a separator,
  right-aligned. The ✕ is at the same place on all three sub-tabs, whatever buttons the card shows.
- **Coding sessions: `Diff` became `See the diff`** and opens the *same* full-screen viewer as merge
  requests — file tree, whole file with the changes in place, change navigation and minimap — with the
  **AI's report on the left** instead of the review report. The server routes behind both viewers are now
  shared, so there is a single implementation to maintain.
- **`.env.example` is in English**, documents the GitHub TLS variables (`GITHUB_CA_CERT`,
  `GITHUB_INSECURE_TLS`) and makes clear that forge API tokens are *not* set there — they live in
  Settings. It also carries a ready-to-uncomment `NO_PROXY` / `no_proxy` pair listing the hosts the
  agent CLI calls, with the two error messages that tell you it is time to uncomment them.

### Fixed

- **The ticket and forge links were being cut off.** On a merge request to review, they came last
  on the identity line — after the project path, the author and the date — and that line is
  truncated to the width of the card, so they were the first thing to vanish behind the ellipsis.
  The longer the project path, the more certain it was. They now have their own line, where they
  wrap instead of being cut, each with an icon telling the ticket from the merge request. A card
  with neither link does not pay for an empty line. What stays on the identity line — project,
  author, date — can still be truncated on a very long project path, so hovering it now shows the
  full text; the tooltip only appears when the text really is cut, and goes away when the window
  is widened.
- **A card could keep showing stale details.** The check that decides whether a list needs
  redrawing did not look at the project, the author, the date, the branches or the ticket, so a
  renamed repository, a ticket attached after the fact or a changed target branch stayed on screen
  in their old form until a full reload. The check now covers everything the card shows.
- **"t is not a function" instead of "Session not found".** Six routes named their local variable
  after the translation helper, so asking for a session that no longer exists — a stale tab, a
  bookmarked link, a deleted session — answered with an internal error message that told the user
  nothing. They now say what happened.
- **A network failure no longer masquerades as a login problem.** The Copilot CLI says
  "authentication" in two very different situations: when the token is missing, and when it *found*
  a token but could not reach GitHub to validate it. Mergerie only looked for the word, so a machine
  behind a corporate proxy was told its authentication was missing and sent off to run `/login` —
  which fixes nothing. Transport-level signals (`network fetch failed`, `ECONNRESET`, `tunnel error`,
  DNS failures…) are now recognised first and produce their own message, naming the hosts to allow
  and the `NO_PROXY` entry to add. The authentication message is unchanged when it really applies.
- **Labels name the right forge.** On a GitHub repository, the inline comment button said "Send to
  GitLab"; the same applied to the MR comment section, the merge and "already merged" tooltips. Every
  user-facing label now follows the repository's forge, and the ones that span all repositories (fetch
  MRs, restore safety note) no longer name a single forge. The inline comment editor was also still
  hardcoded in French — it is translated now.
- **Search fields no longer rebuild their list on every keystroke.** The session and Docker Compose
  searches are debounced: typing an 8-character query now rebuilds the list once instead of eight times.
- **Statuses update as soon as a job starts.** Launching an iteration left the card on its previous
  status ("pushed") until the page was reloaded: the lists were only refreshed when a job *ended*. They
  now refresh when one *starts* too, so the badge switches to "running" on its own.
- **The follow-up form closes once the request is sent.** Asking for a fix (coding session,
  off-repo coding or exploration) left the text box open with its content, which read as if nothing had
  been submitted — the form now clears and closes on success.

- **The score shown in the list is the one from the latest review.** A re-review usually recalls the
  previous score in its opening summary ("6.4 → 7.8"); the extractor read the report from the top and
  returned that older score, so the list stayed stuck on the first review's result. It now reads the score
  that *concludes* the report. Scores already stored in the database are left untouched and are refreshed
  the next time each merge request is reviewed.
- **GitHub URL and token are actually saved.** Both fields were displayed and accepted input but silently
  dropped on submit, because the settings form saves through an explicit whitelist they were missing from.
  A static check now fails when a form field is not wired to that list.

## [1.0.0] - 2026-07-26

First public release — see the [README](./README.md) for what the tool does.

[Unreleased]: https://github.com/debugall/mergerie/compare/v4.3.0...HEAD
[4.3.0]: https://github.com/debugall/mergerie/compare/v4.2.0...v4.3.0
[4.2.0]: https://github.com/debugall/mergerie/compare/v4.1.0...v4.2.0
[4.1.0]: https://github.com/debugall/mergerie/compare/v4.0.0...v4.1.0
[4.0.0]: https://github.com/debugall/mergerie/compare/v3.2.0...v4.0.0
[3.2.0]: https://github.com/debugall/mergerie/compare/v3.1.0...v3.2.0
[3.1.0]: https://github.com/debugall/mergerie/compare/v3.0.0...v3.1.0
[3.0.0]: https://github.com/debugall/mergerie/compare/v2.0.1...v3.0.0
[2.0.1]: https://github.com/debugall/mergerie/compare/v2.0.0...v2.0.1
[2.0.0]: https://github.com/debugall/mergerie/compare/v1.7.0...v2.0.0
[1.7.0]: https://github.com/debugall/mergerie/compare/v1.6.0...v1.7.0
[1.6.0]: https://github.com/debugall/mergerie/compare/v1.5.0...v1.6.0
[1.5.0]: https://github.com/debugall/mergerie/compare/v1.4.0...v1.5.0
[1.4.0]: https://github.com/debugall/mergerie/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/debugall/mergerie/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/debugall/mergerie/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/debugall/mergerie/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/debugall/mergerie/releases/tag/v1.0.0
