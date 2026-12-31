# Security Policy

## At a glance (for IT and security teams)

| Topic | Default behaviour | What stays your responsibility |
|---|---|---|
| **Deployment** | A local tool, run by one user on their own machine, with their own credentials. No Mergerie cloud, no account, no telemetry. | Treat it like any developer tool running under the user's account. |
| **Network exposure** | Listens on `127.0.0.1` only. Exposing it (`HOST=0.0.0.0`) is refused without an access token (`MERGERIE_ACCESS_TOKEN`). | Keep an exposed instance on a trusted network. |
| **Outgoing traffic** | Only to the services the user configures: GitLab/GitHub, Jira, the agent CLI, the team's data repository, and the services an installed plugin is configured to call. One opt-in exception, off by default: sending the **names** of added packages to public registries. | The AI agent CLI talks to its own provider: its data policy is the provider's (Anthropic, GitHub, OpenAI, Google…). |
| **API access** | Refuses other sites (`Host` allowlist against DNS rebinding, `Sec-Fetch-Site`, strict CSP). On `localhost`, a per-start local token closes the API to processes that hold neither the browser's cookie nor the token file. | Without a policy, `GET /` hands that cookie to any local client that asks: it stops a process that only sends requests, not one that loads the page first, nor another account of a shared machine. Under a policy, the cookie is only given in exchange for a single-use link (`mergerie lien`). |
| **AI agent rights** | **Secured mode by default** on a new installation: read-only for reviews and explorations, and coding under the CLI's sandbox (proven by a real test call) or else a command allowlist (no `curl`, `ssh`, `git push`…). Allowlisted environment, forge token never in the clone. | **Yolo** mode (no restriction from the launcher) is a per-machine choice in Settings → AI session; an existing installation keeps its setting. An agent writing code can still write code that leaks. |
| **Prompt injection** | Text from elsewhere (merge request, ticket) is framed as data behind a random nonce; every block the agent emits must carry its run's nonce; changes to a branch's agent configuration (`CLAUDE.md`, `.claude/`, `.agents/`, `.codex/`, `.gemini/`, `.github/skills/`, `.mcp.json`…) stop the run until approved. | Reduced, not eliminated: see the agent rights above. |
| **Running repository code** | Verifier commands come from approved configuration, never from the repository, and run without a shell. Automatic runs skip drafts and forks, cover only the user's own merge requests by default, and get a throwaway `HOME`. | A hand-launched run sees the real `HOME` unless "throwaway HOME" is ticked, and the screen says so. |
| **Team-shared configuration** | Anything that runs code and arrives through the shared data repository (verifier commands, agent permissions, automatic reviews) **waits for approval on each machine**. Imports are validated (size, types, no symlinks, no submodules). | Protect the data repository's branch: write access and signed commits on the forge. |
| **Secrets** | Stored locally only, in a machine-only table (data folder `0700`), never returned to the browser. Optional **vault**: AES-256-GCM under a scrypt-derived key held in memory only, with optional TOTP 2FA. | Backups contain the tokens: keep them like a password. The vault protects copies (backups, stolen disk), not a session already compromised under the same account. |
| **Command execution** | `spawn` with argument arrays, never a shell. git runs without hooks, `fsmonitor`, external diff or `ext::`. The git palette is an allowlist. | — |
| **Destructive operations** | Preview before multi-repository git operations, restorable branch and tag deletions, **never an automatic merge**. | — |
| **Plugins** | Each plugin gets a closed context limited to the permissions in its manifest, shown before activation (`exec` is flagged). Third-party plugins run in a separate worker. | A plugin is code you install, and the worker is not a sandbox: install only plugins you trust. |
| **Enterprise TLS** | Internal CAs are supported (`GITLAB_CA_CERT`, `GITHUB_CA_CERT`); a plugin may define its own CA variables, see its documentation. | `*_INSECURE_TLS=1` disables certificate checks for that service: reserve it for a trusted network. Under a policy, these variables, `NODE_TLS_REJECT_UNAUTHORIZED=0` and `GIT_SSL_NO_VERIFY` are removed (compliance gap, audited). |
| **Managed mode (organization policy)** | A signed policy dropped by IT pins the agent, verifiers, shared data, network and audit (`docs/admin/POLITIQUE.md`). Under it, the version and SHA-256 fingerprint of Mergerie's own code go to the audit trail, and an installation the user can modify, an older version or an unlisted fingerprint is a compliance gap. | Mergerie runs under the user's account: a copy they install or modify themselves can ignore the policy. Managed mode is a guardrail for a cooperative user and a barrier against the agent, **not a control enforceable against the user**. Making it one needs IT-installed, read-only code and Node, plus application control (AppLocker/WDAC, Santa, fapolicyd or an EDR) and minimal-scope forge tokens. |
| **Reporting** | Private email to `security@mergerie.dev`, acknowledged within about 72 hours. | Never open a public issue for a vulnerability. |

## In more detail

Mergerie is a **local** tool: it runs on your own machine, with your own credentials. By default the server
listens **only on `localhost`** (`127.0.0.1`); exposing it (`HOST=0.0.0.0`) **requires an access token**.
Requests from another site are refused (`Host` allowlist against DNS rebinding, `Sec-Fetch-Site`, CSP —
`src/app/middleware/origine.js` and `entetes.js`, mounted first by `src/server.js`). On `localhost`, a
second, purely local token (`src/app/middleware/jeton-local.js`, mounted right after) closes the same API
to a process that only sends API requests — an agent's own shell, a verifier command, a script run by a
dependency under test. **Limit, without a policy:** the page sets that token as a cookie on any `GET /`, so
a local process that requests the page first, or another account on a shared machine (VDI, jump host), gets
it too. **Under a policy**, the page hands the cookie out only in exchange for a single-use link: the one
printed when the server starts, or a new one from `mergerie lien` (which reads the token file, readable by
this account only). A client with neither cookie nor link never receives it.
Anything that **runs code** and arrives through the shared data repository — verifier commands, agent
permissions, automatic reviews — **waits for approval on each machine**; the sync itself runs with the same
hardened git calls as a code clone.

The agent's rights are **one switch per machine** (Settings → AI session), and a new installation starts
**secured**. In secured mode the AI agent runs **read-only** for reviews and explorations (or is refused
outright rather than assumed restricted, on a backend that cannot prove it), and when it codes runs under a
CLI-level sandbox — verified by a real test call before it is ever relied on, never a checkbox — or else a
command allowlist. In **yolo** mode, chosen explicitly, the launcher adds no restriction to the agent. In
both modes the agent's environment is an allowlist and it never sees the forge token. Text from elsewhere
reaches it framed as data, and every protocol block the agent emits (findings, questions, the repository it
names, the agent it proposes) carries the nonce of the run that asked for it, so a crafted piece of text
can't forge one. Yolo never lifts the server's own limits: the local token, the `Host` allowlist, the nonce
and the per-machine approval.

Tokens are stored on the machine only and never returned to the browser; with the optional **vault**
(Settings → Security) they are encrypted by a master password — AES-256-GCM, scrypt-derived key kept in
memory only — with optional TOTP two-factor authentication, and Mergerie serves nothing but a sign-in page
until it is entered. It protects copies of the data folder (backups, stolen disk), not a session already
compromised under the same account.

**Releases are signed and attested.** From version 4.5.1, each release tag is signed with the
maintainer's SSH key, and so are the commits; the public key is in the repository
(`.github/allowed_signers`), so anyone can check a version offline, without trusting a forge:
`git -c gpg.ssh.allowedSignersFile=.github/allowed_signers verify-tag vX.Y.Z`. The npm package is published
from CI with a provenance attestation tying it to that tagged commit (`npm audit signatures`); the publish
job refuses a tag that is not signed by that key. Tags up to `v4.5.0` and earlier commits are not signed.

The full trust model — access, approval, agent permissions and their limits, prompt injection, verifiers,
secrets, no-shell execution, targeted guards, served files, destructive operations — is documented in the
**[security section of the guide](./docs/guide.en.md#security)** (also
**[in French](./docs/guide.fr.md#sécurité)**).

## Reporting a vulnerability

**Please do not open a public issue for security vulnerabilities.** Public disclosure before a fix puts every
user at risk.

Instead, report it **privately** by email to **`security@mergerie.dev`**. Include, if you can:

- a description of the vulnerability and its impact;
- the steps to reproduce it (a minimal proof of concept helps);
- the affected version or commit.

We aim to acknowledge your report within **72 hours** (indicative, not contractual) and will keep you posted
as we investigate and prepare a fix. Once a fix is available, we're happy to credit you in the release notes
unless you prefer to stay anonymous.

Thank you for helping keep Mergerie and its users safe.
