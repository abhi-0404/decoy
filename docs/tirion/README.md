# How Tirion built Decoy

Tirion wrote the code in `src/` and `tests/`, in seventeen headless sessions on 23 December 2026 (IST), the first twelve before the night ended. Sessions 3 and 4 ran side by side, and one merge conflict between them was settled by hand by keeping session 4's version of `src/verify.ts`. The overnight run started after session 8, so sessions 9 to 17 are not part of the code that ran.

As the hackathon rules ask, here are the other tools I used: Claude Code for drafting prompts, running every check again after each session, auditing the code, and the config and CI files.

Cost is Tirion's own estimate. What it read, changed and ran in each session is in [its activity logs](logs).

| # | What | Time | Files | Cost | Commit |
|---|---|---|---|---|---|
| [1](01-stage-a.md) | Ledger, inspector, reviewers, trust lock, report | 7m 07s | 31 | $1.07 | `79e5e0e` |
| [2](02-stage-b.md) | Crash-safe workflow, night mode, plug test | 23m 52s | 55 | $2.48 | `3ebf1b1` |
| [3](03-c2.md) | Scout, Skeptic and Reporter agents, rework, offline verify | 19m 33s | 45 | $2.58 | `25ae74e` |
| [4](04-c1.md) | Believable decoys, fair scoring, new report | 27m 08s | 21 | $2.06 | `a7ac34e` |
| [5](05-d1.md) | Joining the two halves, full lock rule | 3m 20s | 13 | $0.57 | `ee4aea5` |
| [6](06-d2.md) | Long-night hardening after the first real run | 11m 13s | 32 | $1.71 | `8698e76` |
| [7](07-d3.md) | 14 audit findings and 30 SonarQube findings | 19m 11s | 57 | $2.98 | `44ecfb9` |
| [8](08-d4.md) | Useful pull request text | 5m 08s | 20 | $0.76 | `6aaf3f9` |
| [9](09-d5.md) | 11 findings of the second audit | 8m 52s | 88 | $1.08 | `4396df3` |
| [10](10-d6.md) | 6 issues that failed our own quality gate | 3m 03s | 9 | $0.39 | `05136ec` |
| [11](11-d7.md) | Web morning report with the decoy game | 11m 32s | 14 | $1.15 | `89a4e95` |
| [12](12-d8.md) | Report polish after looking at it in a browser | 22m 43s | 27 | $1.66 | `3a21517` |
| [13](13-d9.md) | One pull request and one count per change | 9m 41s | 17 | $1.08 | `83ae5a7` |
| [14](14-d10.md) | 6 findings of the review of session 13 | 9m 33s | 15 | $0.65 | `99a7f5f` |
| [15](15-d11.md) | One SonarQube issue | 17s | 1 | $0.05 | `1717e71` |
| [16](16-d12.md) | Omega exam for the reviewer | 4m 29s | 9 | $0.46 | `20a34b6` |
| [17](17-d13.md) | Exam pacing bug | 1m 51s | 3 | $0.14 | `239392c` |
| | **Total** | | | **$20.87** | |

Later, one [extra session](18-gemini.md) on a free Gemini model fixed two small SonarQube issues. It is not in the total.

The command, with a different prompt each time:

```
tirion --prompt - -C . --build-provider-profile anthropic --build-base-model claude-sonnet-5-6 \
  --access auto --allow-network --timeout SECONDS --max-model-requests N --format result-json --result-file FILE
```
