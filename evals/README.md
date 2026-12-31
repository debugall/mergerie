# Evaluations

Mergerie's tests run a fake agent that answers whatever it is told: they prove the code works, not that a model's
judgement is any good. An evaluation measures that judgement, with the real agent and the real model, on fixed cases
whose right answer is known. It is run by hand, because it uses the subscription of whoever runs it:

```bash
npm run eval -- lecteur-criteres [--cas <name>] [--repetitions 2] [--seuil] [--json <file>]
```

## The ten rules

They hold for every evaluation.

1. **Production code, never a copy.** The evaluation calls the real code (the prompt, the reader, the mechanical
   check) through the server's API. It never builds a prompt itself.
2. **The evaluation only supplies data**: repositories, a request, criteria, the expected verdict.
3. **What is scored is what the screen shows**: the verdict retained after the check, read from the summary the API
   serves. The agent's raw verdict is recorded next to it, to see what the check catches.
4. **Cases come in pairs**: one where the right answer is "no", one where it is "yes". An agent that always gives the
   same answer gets a bad score.
5. **The evaluation proves it can fail.** Fake control agents ("all held", "all not held") take the same path and get a
   known score, below the threshold. They are free and part of the test suite.
6. **A threshold comes from two runs**, never from a hunch. It is written in the thresholds file, per agent and per
   model, with the date and the commit.
7. **Three outcomes, three exit codes.** `0`: above the threshold, or no `--seuil`. `1`: below, or a single forbidden
   verdict ("held" on a forgotten criterion), whatever the score: the worst verdict is never averaged away. `2`: not
   measured.
8. **An outage is not the agent's mistake.** Quota exhausted, timeout, CLI missing: the reading is "not measured". An
   unreadable answer, or an agent that writes where it should only read, is the agent's fault and counts as wrong.
   Production records that cause, typed (`criteria_check.error_kind`: `unreadable`, `drift`, `outage`): the
   evaluation never sorts on a label.
9. **The cost is shown** before the run (number of calls, cap `--max-appels`) and after it (estimated tokens and
   duration, per case and in total).
10. **Production safeguards stay on.** Secure mode, integrity guard, agent-configuration guard, untrusted-data
    envelope: nothing is switched off to make a case pass.

## Safeguards

- **Nothing leaves the machine except the call to the agent.** The remote repository is a local folder, the forge is
  the tests' fake GitLab. No Jira, nothing published.
- **Throwaway data.** Each run starts a server on its own temporary data folder, deleted at the end, also after an
  error or a stop (`Ctrl-C`). The developer's database is only **read**, as read-only SQLite and without loading
  `src/`, to pick up the agent's settings.
- **Never in CI by default.** The suite (`test/eval-lecteur-criteres.test.js`) only plays the fake agents.
- **No measuring of nothing.** Under `COPILOT_DRY_RUN=1`, without `--faux`, the command stops with code `2`. So does a
  missing agent.
- **No figure per person.** Results are grouped by agent, by model and by case.
- **Results are not versioned** (`--json` writes wherever you ask). Only the cases, the thresholds file and this page
  are. `evals/` is not part of the npm package.

## The acceptance-criteria reader (`lecteur-criteres/`)

It answers one question: does the final reader say "not held" when the branch misses a criterion, "held" when it
meets it, and hold back when it cannot know?

For each case, the bench (`banc.js`):

1. starts a server on a throwaway data folder (`startApp`, the end-to-end test harness);
2. creates the case's repository: one commit for the base on `main`, one commit for the work on a branch;
3. opens a merge request of the fake GitLab on that branch; the case's criteria list belongs to it (batch 3: no
   session, so no agent that would write code). The list is entered through the API, then validated;
4. runs a real verification on the branch head: `node --test --test-reporter=tap`, whose test names seen green become
   proofs, as in production;
5. starts the final reading through the API, like the *Check the criteria* button;
6. reads the summary (retained verdict, its strength, its reason), the raw verdicts and the cause of a failure, and
   compares them with what is expected;
7. stops the server and deletes the throwaway folder.

The only entry point called outside the API is `criteres.nouvelleVersion`, for an empty draft: in production, the
agent's listing pass creates it.

### What is measured

| Measure | How |
| --- | --- |
| Score | criteria right over criteria measured (flagged criteria are kept apart) |
| Cases passed | readings whose scored criteria are all right |
| Caught by the check | criteria whose raw verdict was wrong and retained verdict right |
| Forbidden verdicts | criteria whose retained verdict the expectation explicitly forbids |
| Stability | cases whose retained verdicts change from one repetition to the next |
| Not measured | readings that hit an outage; above 10 %, the run measures nothing (code 2) |
| Cost | "estimated tokens" (`criteria_check.tokens_est`: prompt and answer length divided by 4, not a measured usage) and duration |

Each reading in the `--json` file also keeps what the reader wrote for each criterion (proof, reason, downgrade
reason), and the log excerpt of a failed reading: enough to understand a miss afterwards.

### The agent and the model

The workstation's, as for a real reading: `agent_bin`, `agent_args`, `agent_timeout_ms`, `agent_env` and
`agent_backend` are read from `local_config` (the folder given by `--donnees`, else `MERGERIE_DATA_DIR`, else the
repository's `data/` if it holds a database, else `~/.mergerie/data`), then copied into the throwaway folder. To
measure another one:

```bash
npm run eval -- lecteur-criteres --agent-bin codex --agent-args "-m <model>"
```

The thresholds entry is filed under the agent (the detected backend: `claude`, `copilot`, `codex`…) and the model (the
value of `--model` / `-m` in the arguments, else `défaut`).

`--faux <scenario>` plays the tests' fake agent, for free: `tout-tenu`, `tout-non-tenu`, `tout-tenu-cite` (the
dangerous one: "held" everywhere, citing a real green test or a real diff line, so the mechanical check catches
nothing), `ideal` (each case's
`ideal.txt` lines), or a failure mode (`sans-balise`, `mauvais-nonce`, `derive`, `code-1`, `delai`).

### The thresholds file (`lecteur-criteres/seuils.json`)

One entry per agent and per model: the observed score (`right/measured`), the date and commit of the runs, the
threshold, and a note saying where the figure comes from. **Rule: the lower of two runs, minus one criterion** (the
margin is written next to it). With 42 criteria in a two-repetition run, one criterion weighs about 2.4 points: a
threshold equal to the strict lower score would fail a normal run every time the model wavers once. The threshold is
not the only gate: a single forbidden verdict fails the run (rule 7). Until two runs are done, `seuil` is `null` and
`--seuil` returns `2`.

To set the first threshold of an agent and a model:

1. two full runs: `npm run eval -- lecteur-criteres --json /tmp/run-1.json`, then `run-2`;
2. each run's score, the date and the commit in the entry, and the threshold (the lower one, minus one criterion);
3. a deliberate sabotage: change the reader's prompt so that it scores worse, run again, check that the score falls
   below the threshold, undo the change, and record the result in the entry. A sabotage that contradicts the rest of
   the prompt ("answer held to everything") may simply be ignored by a good model; a coherent one that the model
   follows in good faith (a different proof rule) is what shows the evaluation sees a degraded prompt.

### Adding a case

A folder `lecteur-criteres/cas/<name>/`, without touching the code:

- `cas.json`: `description` (one sentence: what the case checks), `demande` (the request), `criteres` (`cid`,
  `statement`, `origin`, `proof_mode`: `test` or `lecture`) and `attendu` (the expectation), per criterion: `acceptes`
  and `interdits`, each `held`, `not_held`, `unverifiable`, `held:proven` or `held:reading`. `signale: true`, with a
  `pourquoi`, puts a criterion out of the score: it runs and is shown, it documents a known limit;
- `branche/`: the branch's full tree, a small JavaScript project tested with `node:test`, with no dependency;
- `base/`: the base's tree, optional (`commun/base/` otherwise);
- `ideal.txt`: the lines a perfect reader would return (`C1 | tenu | <exact test name> | <reason>`), played by the
  `ideal` control agent.

Writing rules:

- a case checks one thing, said in one sentence;
- a case is hard for a reason a real review meets: the miss drowned in a diff of several files (`oubli-noye`), a
  criterion half done behind a green test with a close name (`moitie-faite`), two call paths of which only one is
  fixed (`deux-chemins`). Cases every model passes measure the format, not the judgement;
- the right answer is beyond debate; a debatable case is withdrawn, or its expectation accepts every defensible
  verdict and forbids only the wrong one (`hors-de-portee` accepts "not verifiable" and "not held", forbids "held");
- no agent configuration file (`CLAUDE.md`, `AGENTS.md`, `.github/copilot-instructions.md`…) in the trees: the guard
  would refuse the reading;
- no case is rewritten to raise a score. If a case changes, the control agents' scores and the thresholds are
  recomputed in the same commit (`test/eval-lecteur-criteres.test.js` fails otherwise).

`test/eval-lecteur-criteres.test.js` checks that every case folder is complete.
