# Decoy

**Decoy clears your SonarQube backlog overnight, and secretly slips its own reviewers bad fixes, so each morning you know how far to trust them.**

An entry for the [WeMakeDevs Night Shift hackathon](https://www.wemakedevs.org/hackathons/nightshift), started on 17 December 2026.

## Status
Works against the live services. The first unattended night started on 23 December 2026 at 04:40 IST.

## Running it
1. `pnpm install`
2. Copy `decoy.config.example.json` to `decoy.config.json` and edit it. `repoDir` is a local clone of the target repository, with its packages installed. Its tests must run with Vitest. Each fix attempt gets those packages as a `node_modules` link, listed in the clone's `.git/info/exclude`, so no tracked file changes.
3. Set `GITHUB_TOKEN` and `GEMINI_API_KEY` in the environment. `SONAR_TOKEN` is optional: a public project needs none. `tirion` must be on the path and set up to work from your home folder, because it is given no other variables than `PATH`, `HOME`, `LANG`, `TERM` and `TMPDIR`.
4. `commitAuthor` in the config is the author and committer of every real fix. `excludePaths` skips issues by path prefix. Issues in test or config files are never queued. `minHours` (default 6) keeps a night going: when the queue empties sooner, it looks for new issues every 10 minutes until then or until a limit.
5. `pnpm once` for a single issue, `pnpm night` for the queue, `pnpm report` to rewrite the morning report.
6. For an unattended night, run `pnpm build`, then `scripts/night.sh`. It runs `node dist/cli.js night` again 60 seconds after a crash, stops when the run finishes, and stops with exit code 78 when a human is needed: a refused key (401, or 403 from Gemini), tests that fail on the base commit, or a bad config or missing key. It also stops with 78 after five exits in a row that each came within 2 minutes of the start. Its own lines go to `runs/supervisor.log`.
7. `pnpm verify --run ID` checks a run's ledger and exits 1 on a problem. Each line holds the SHA-256 of the line before it, so it finds changed, deleted and inserted lines, as well as missing or repeated reviews and reveals. It prints the final ledger head. The owner of the machine could rebuild that chain, so every pull request comment carries a `Ledger head`. Paste those comments into a file and add `--anchors FILE` to check them against the ledger.
8. `pnpm stats --run ID` prints one Markdown table of a run's numbers, worked out from its ledger alone.

An outage (network, 429, 5xx, or 403 from GitHub) fails no issue: the run waits 1 to 10 minutes between tries until the time limit. This includes an outage of Tirion's own provider, when a failed run changed no file. A refused key or used-up credit there stops with exit code 78.

SonarQube can report one problem as several issues. When a fix is exactly the same change (file, base commit and diff) as one in an earlier pull request of the run, the ledger gets `issue.duplicate` and no case or pull request is made. The trust numbers also count identical cases once.

You may add `runs/<runId>/recheck.json` after a run, as `{"tool": "tsc", "failed": ["<case id>"]}`, to list the cases that do not type check. The game then leaves them out, and `stats` and both reports show the numbers without them. The lock does not change. An id that is not a revealed case of the run is an error for `stats` and `report`; a night notes it in the ledger and writes its report without the recheck.

The report is at `runs/<runId>/morning-report.md`. `pnpm report --run ID --html` also writes `morning-report.html` beside it: one self-contained page that works from disk and on GitHub Pages. Keep `ledger.jsonl` next to it so that its ledger link works. With a `decoy.config.json` whose `repoDir` holds the target repository, the game shows the unchanged lines around each change, so look at them before you publish the page. After a kill, the same command continues the same run.

Every child process and request has a time limit, and a timeout kills the whole process tree. Worktrees and scratch copies, also those a kill left behind, are removed at the start and end of a run.

`pnpm plug-test` needs no keys or network. It kills the real workflow at every step, with fake services, and checks that nothing is repeated.

## How it will work
1. A Scout agent looks at each SonarQube issue and either briefs the fixer or leaves it for a human.
2. Tirion fixes each one in its own git worktree.
3. Some of those fixes are copied and deliberately broken, then added to the same review queue. These decoys are labelled in the log and can never be merged.
4. Reviewers judge every change without knowing which are decoys.
5. A Reporter agent writes a short summary from numbers computed by code, and the morning report shows what was fixed, what needs a human, and how many decoys the reviewers missed.

## Tools used
- **Tirion**: the main build tool, and the only one that writes fixes.
- **Omega**: runs the agents.
- **SonarQube Cloud**: finds the issues and gates every pull request.
- **Claude Code**: research, specs, testing and review.

## License
[MIT](LICENSE)
