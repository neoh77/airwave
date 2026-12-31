# Airwave phase workflow

- Follow the branch and pull request workflow in `ROADMAP.md` for each new phase.
- Create one branch from the latest `main` when starting a phase. Never commit
  phase work directly to `main`.
- At phase completion, test, commit and push the branch. Delegate independent
  review and PR creation to `airwave-pr` with the branch, SHA, scope, test
  evidence, outstanding checks and deployment notes. If the named profile is
  unavailable, use a separate general subagent following
  `.opencode/agents/airwave-pr.md`. The PR agent must not delegate again.
- Resolve blockers and request another review. Share the PR link and wait
  for the user's explicit approval before merging.
