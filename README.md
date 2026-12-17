# Decoy

**Decoy clears your SonarQube backlog overnight, and secretly slips its own reviewers bad fixes, so each morning you know how far to trust them.**

An entry for the [WeMakeDevs Night Shift hackathon](https://www.wemakedevs.org/hackathons/nightshift), started on 17 December 2026.

## Status
Design only. No product code exists yet. The first milestone is in [docs/spec-01-thin-slice.md](docs/spec-01-thin-slice.md).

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
