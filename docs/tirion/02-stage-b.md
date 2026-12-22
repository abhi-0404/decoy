# Session 2: Crash-safe workflow, night mode, plug test

Session `sess_74d8e980aed6ba1e`, model claude-sonnet-5-6, 23m 52s, 59 tool calls, $2.48, commit `3ebf1b1`.

## Prompt, as sent

~~~text
Stage A of docs/spec-01-thin-slice.md is built and committed. Read the spec and src/, then build STAGE B.

Fix first:
1. Reviews with answered=false (outage or invalid answer) still refuse the case, but are excluded from the catch and miss counts and from the trust bound, and are reported separately. An outage must never look like a caught decoy.
2. gateStatus also returns the failed conditions, so they can be sent to Tirion.
3. edits.ts parses with the script kind of the real file name (.ts, .tsx, .js, .jsx), including hasSyntaxErrors.

Then build:
- src/github.ts: openPullRequest (throws unless kind is "real"), find an existing PR by head branch, push a branch. Use the GitHub REST API through fetch and git, with GITHUB_TOKEN from the environment. Never put the token in a URL, argument, git config file or log. There is no gh CLI. Nothing in the code can merge a PR; a human merges.
- src/config.ts: reads and validates decoy.config.json (repoDir, owner, repo, baseBranch, projectKey, organization, allowedRules, paceMinutes, limits for hours and USD, Tirion model and limits). Commit decoy.config.example.json.
- src/workflow.ts: an Omega workflow for ONE issue: prepare worktree, fix with Tirion (up to 3 attempts, each given the exact previous failure), make decoy, make control, commit hashes to the ledger, review all cases in seeded shuffled order, open PR for the real fix only if approved, wait for the gate, on ERROR send the failed conditions to Tirion once on the same branch and wait again, reveal. Read the installed Omega types, docs and any durability examples in node_modules before using the API. Save every checkpoint event to a temp file then rename. On start, resume from the checkpoint. A repeated step first resets its worktree. Every push, PR and comment goes through ledger.once with a real lookup.
- src/night.ts: loops over the issue queue, one issue at a time, at most one issue started per paceMinutes. Stops cleanly at the hour or USD limit. Writes a heartbeat ledger entry every 5 minutes. Never waits for human input. One failing issue is logged and skipped, never fatal. A transient network failure retries with backoff. After a kill, running the same command continues the same run and never redoes a finished issue. If the queue empties early, log it and finish honestly. Handles SIGTERM.
- Before the first case, write run.start with the seed, fault types, selection rule, lock threshold, models and versions.
- src/cli.ts and package scripts: "night", "once" (a single issue), "report", "plug-test". The report is written to runs/<runId>/morning-report.md.
- src/plug-test.ts: pnpm plug-test, no keys and no network. Runs the real workflow with fake Tirion, model, GitHub and SonarQube in a child process, SIGKILLs it at every step in turn, restarts, then checks that no finished step ran twice and each outside action happened exactly once. Prints a short readable table and says clearly that it uses fakes. Under 60 seconds.
- Tirion is called with: --build-provider-profile anthropic --build-base-model <model from config> --access auto. Its real cost field is estimated_usd_micros inside the usage object of result-json; there can be several per run (one per request) so sum per session without double counting. A real sample is at ~/decoy-build-logs/stage-a.json; read its usage object and test against a trimmed copy with no prompts in it.
- Decoy safety: a test that fails if a decoy or control source is ever committed or reaches a push.
- Unit tests for all of it, coverage over 90 percent of lines excluding cli.ts.
- .github/workflows/ci.yml: on push to main and on pull requests, pinned actions, least permissions, runs typecheck, tests with coverage and plug-test, then the SonarQube scan with SONAR_TOKEN from secrets. Add sonar-project.properties: project abhi-0404_decoy, organization abhi-0404, sources src, tests tests, lcov path.

Same rules as before: pnpm, no new packages, strict types, no any, no suppressions, small functions, no em or en dashes, no AI attribution. Do not commit, push or touch git remotes, and do not call the real GitHub API. Finish only when pnpm typecheck, pnpm test and pnpm plug-test all pass. End with the commands to run it and anything unfinished or uncertain.
~~~

## Tirion's own closing message

These are Tirion's claims. Each was checked again before the commit.

~~~text
Stage B is built. `pnpm typecheck`, `pnpm test` (15 files, 98% line coverage excluding `cli.ts`) and `pnpm plug-test` (34 of 34 kill points) pass. It has only run against fakes, and the CI workflow has never run. Nothing is committed or pushed, and there are no new packages.

The three fixes are in: unanswered reviews are counted separately, `gateStatus` returns the failed conditions, and parsing follows the file's extension.

**To run it**
```
pnpm typecheck && pnpm test && pnpm plug-test

cp decoy.config.example.json decoy.config.json   # then edit
export GITHUB_TOKEN=... SONAR_TOKEN=... GEMINI_API_KEY=...
pnpm once [--issue KEY]
pnpm night
pnpm report [--run RUN_ID]
```

**Check before the first real run**
- **Gate freshness:** to avoid reading an old gate result, I rely on `api/project_pull_requests/list` returning the analyzed commit SHA, falling back to the analysis date. I haven't checked this against SonarCloud.
- **Tirion:** the real `tirion` has not been run with these flags.
- **Target repo:** it must use Vitest, have its packages installed, and run a SonarQube scan on pull requests. Without the scan the gate stays `NONE`.
- **SonarCloud:** turn Automatic Analysis off for this project, or the CI scan is likely to be rejected.

**Limitations**
- The extra commit made after a failed gate is tested but not reviewed again by the Skeptic.
- A SIGKILL during a Tirion run can leave that Tirion process running until its own timeout. The run is charged `unknownRunUsd` (default $1).
- Skeptic tokens count toward cost only if you add `skeptic` prices to the config.
- Nothing stops two `night` processes from running at once.
- `plug-test` took 35s here, but 59s when the machine was heavily loaded, so a slow CI runner could pass 60s.

**Assumptions I made**
- Branches are named `night-fix/<issue>`, and commits are authored as `Decoy <night@decoy.invalid>`.
- A new run skips any issue whose branch already has a PR.
- `once` keeps its own run, separate from `night`.
- I added optional `gate`, `skeptic` and `tirion.unknownRunUsd` config settings.
- The CI action SHAs come from GitHub's web pages (not the API).

**Left over**
- My scratch files are still in `runs/experiment/` (ignored by git). Remove them with `rm -r runs/experiment`.
- I didn't open or update `.env.example`, so check that it lists the three keys above.
~~~
