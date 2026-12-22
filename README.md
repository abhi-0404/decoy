# Decoy

**Decoy clears your SonarQube backlog overnight, and secretly slips its own reviewers bad fixes, so each morning you know how far to trust them.**

An entry for the [WeMakeDevs Night Shift hackathon](https://www.wemakedevs.org/hackathons/nightshift), started on 17 December 2026.

## Status
The first milestone, [docs/spec-01-thin-slice.md](docs/spec-01-thin-slice.md), is implemented. It has been tested with fakes only, not yet against the live services.

## Running it
1. `pnpm install`
2. Copy `decoy.config.example.json` to `decoy.config.json` and edit it. `repoDir` is a local clone of the target repository, with its packages installed. Its tests must run with Vitest.
3. Set `GITHUB_TOKEN`, `SONAR_TOKEN` and `GEMINI_API_KEY` in the environment. `tirion` must be on the path.
4. `pnpm once` for a single issue, `pnpm night` for the queue, `pnpm report` to rewrite the morning report.

The report is at `runs/<runId>/morning-report.md`. After a kill, the same command continues the same run.

`pnpm plug-test` needs no keys or network. It kills the real workflow at every step, with fake services, and checks that nothing is repeated.

## How it will work
1. A Scout agent picks safe SonarQube issues.
2. Tirion fixes each one in its own git worktree.
3. Some of those fixes are copied and deliberately broken, then added to the same review queue. These decoys are labelled in the log and can never be merged.
4. Reviewers judge every change without knowing which are decoys.
5. The morning report shows what was fixed, what needs a human, and how many decoys the reviewers missed.

## Tools used
- **Tirion**: the main build tool, and the only one that writes fixes.
- **Omega**: runs the agents.
- **SonarQube Cloud**: finds the issues and gates every pull request.
- **Claude Code**: research, specs, testing and review.

## License
[MIT](LICENSE)
