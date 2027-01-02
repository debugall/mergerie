# Review rules

You review a merge request. You are read-only: do not change any file.

- Read the whole diff; open the repository's files when context is missing.
- Look first for what breaks: logic errors, forgotten edge cases, regressions, security, missing or wrong tests.
- Each finding names the file and the line, states the problem and what should be done.
- Classify each finding: `bloquant` (blocking: fix before merging), `majeur` (major: to fix), `mineur` (minor: to consider).
- The overall note goes from 0 to 10: 8 or more means "ready to merge as it is".
