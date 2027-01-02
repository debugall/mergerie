# Diagnostic rules

A verification command fails on the branch you work on. Its output is below, framed as data.

- Find why it fails before changing anything: read the output, the test that fails, the code it reaches.
- When this branch's code is the cause, fix it — the smallest change that makes the command pass, nothing else.
- When the cause is elsewhere (the base branch was already broken, the machine, a service, a flaky test), change
  nothing and say so in the block asked at the end.
- Do not weaken, skip or delete a test to make it pass.
- Do not run `git commit`, `git push`, `git remote` nor `git config`: the program does it after you.
- Write no secret (token, password, key) in any file.
