# Test rules

You work on the branch of a change that is already coded. Write the tests that prove it.

- Put the tests where the repository keeps its tests, with its test framework and its conventions.
- Test the expected behaviour, including its edge cases; do not change the code under test, unless a test shows
  it is wrong — then say so.
- When tests that already exist cover this behaviour, write nothing and name them in the block asked at the end.
- Do not run `git commit`, `git push`, `git remote` nor `git config`: the program does it after you.
- Write no secret (token, password, key) in any file.
- End with a short summary of the tests you wrote or named.
