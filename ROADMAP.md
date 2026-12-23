# Roadmap

Where Mergerie is heading. This list is about **direction, not dates** — items are roughly ordered by
priority, and priorities shift with feedback. Ideas and feedback on any of these are welcome in the
[issues](https://github.com/debugall/mergerie/issues); the code itself is written by the maintainer — see
[CONTRIBUTING.md](./CONTRIBUTING.md).

## Forge support

- ✅ **GitHub support** — done. The full workflow (review, comments, merge, coding sessions, convergence,
  Git tab) works on GitHub pull requests, and GitLab and GitHub repositories can be used side by side.
- **Bitbucket support** — same workflow for Bitbucket pull requests, so a mixed-forge organization can use a
  single cockpit. The forge dispatcher (`src/forge/index.js`, `clientFor(repo)`) is the extension point.

## Orchestrated multi-repo releases

Drive a release across several repositories from a single Jira ticket: **tag** each repo, generate a
**changelog** from the ticket, open the release **MR**, and attach the **review note** — one coordinated
operation instead of a manual repo-by-repo chore.

## Deployment piloting and observability

- 🟡 **Trigger and watch CI pipelines** — done **for Jenkins** (1.2.0): a tab listing every job the account
  sees, its latest verdict, its run history parameter by parameter, and the run button. **GitLab CI and
  GitHub Actions are underway**: a merge request's CI badge already opens on the pipeline's jobs and the
  log of the one that broke, with *Investigate*; re-running, cancelling and starting a pipeline on its branch
  work from the same panel. A session that repairs a red pipeline by itself is what remains. Since 1.4.0 a job can be
  **linked to a repository**: a verified-green merge request then offers to run it with its branch already
  filled in, and the last build carrying a branch is written on the merge request card and on a coding
  session's project line — the CI verdict meets the review without leaving the tool.
- **See what version runs where** — a clear view of which build is deployed on each environment, so "is my
  fix live?" is answered at a glance.
- **CI diagnosis** — when a pipeline goes red, hand the failing job's log to the incident investigator
  (Agents, since 1.5.0): it already knows how to find, across every clone, which repository and
  which file the trace names. ✅ Done for GitLab CI and GitHub Actions: the CI badge opens the failed
  job's log and *Investigate* hands it to the incident investigator.

## Objective convergence anchors

~~Make the autonomous convergence loop exit on **objective signals**, not only the AI's own score.~~
**Decided otherwise.** The verifier's verdict is shown **beside** the loop, never used as an exit
condition: green tests do not mean the change is right, and the score threshold keeps the last word.
What ships instead: after every pass, the verifier that carries the merge request (the session's, or
one set to re-run when its verdict goes stale) runs inside the convergence job, its verdict is written in
the journal and on the convergence panel (green, red, stale), and a verdict that turns red is called out
without stopping the loop.

The ground covered so far: **verifiers** run the project's own commands and give a verdict that owes
nothing to the model, a coding session can carry one and run it when it is done, and a verifier can fire
by itself on every new merge request (1.2.0). Since 1.3.0 that verdict also **leaves the tool**: it
publishes as a comment on the merge request, mentions the people who need to know when it breaks, re-runs
when it goes stale, and can be asked of a **branch with no merge request at all**. Since 2.0.0 it runs
**inside the convergence job** after every pass — beside the loop, as decided above. Since 4.0.0 a coding session can end with a
**validation chain**: its verifiers run on the base then on the branch, a branch broken twice is diagnosed by
the session that wrote it, and the chain can end with the missing tests written in the test repository and
proved by the verifiers themselves.

## Replay to evaluate a model, a skill or a prompt

Changing the model, a skill or a predefined prompt is judged by feel today: a handful of merge requests
look better, and a regression on the others goes unnoticed. Mergerie already holds what a fair comparison
needs — past reviews with their findings and scores, the fix commits that followed a finding (or did not),
what git said afterwards about code rewritten soon after a merge, verifier verdicts and convergence scores.
Replaying a fixed set against two configurations turns the change into figures.

- **Replay reviews first.** Pick a reference set of already-reviewed merge requests (10 to 30), then run
  configuration A and configuration B on exactly the same input: the diff at the SHA of the time, the same
  rules. Side by side: findings found or missed against those that led to a fix, new findings to sort by
  hand, score gap, tokens, duration. The input is frozen and the output comparable, so the signal is cheap
  and clear.
- **Then replay coding sessions, judged by the verifiers.** First step shipped: *Replay* reruns a session's initial prompt with another agent or model on a
  `-replay` branch from the same commit; the side-by-side judged by the verifiers remains. Recreate the repository at the session's base
  SHA (a worktree), run the same brief with each configuration, and let the validation chain decide:
  green or red, plus duration and cost. Limited to tickets that carry a chain — without an objective judge,
  two diffs cannot be ranked honestly.

Ground rules for both: **two or three runs per configuration** (a model never answers twice the same, one
run compares noise), the **budget shown before launching** (tokens and calls, as for Jira requests), and
**metrics defined before the code** — a "good finding" is one a fix commit followed, otherwise the screen
produces tables nobody can read.
