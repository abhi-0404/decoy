# Decoy

**Decoy works through your SonarQube backlog overnight, and secretly slips its own reviewer bad fixes, so in the morning you know how far to trust it.**

[![Quality gate](https://sonarcloud.io/api/project_badges/measure?project=abhi-0404_decoy&metric=alert_status)](https://sonarcloud.io/project/overview?id=abhi-0404_decoy) [![Coverage](https://sonarcloud.io/api/project_badges/measure?project=abhi-0404_decoy&metric=coverage)](https://sonarcloud.io/project/overview?id=abhi-0404_decoy) [![Security rating](https://sonarcloud.io/api/project_badges/measure?project=abhi-0404_decoy&metric=security_rating)](https://sonarcloud.io/project/overview?id=abhi-0404_decoy)

**[Morning report: can you spot the planted bug?](https://abhi-0404.github.io/decoy/runs/night-20261222231043-57dd/morning-report.html)** | [Video, 2:39](https://abhi-0404.github.io/decoy/docs/decoy-demo.mp4) | [For judges](JUDGES.md) | [Run log](runs/night-20261222231043-57dd/ledger.jsonl) | [Pull requests](https://github.com/abhi-0404/decoy-target/pulls?q=is%3Apr) | SonarQube: [Decoy](https://sonarcloud.io/project/overview?id=abhi-0404_decoy), [target app](https://sonarcloud.io/project/overview?id=abhi-0404_decoy-target)

[![The top of the morning report: 72 pull requests are ready. Read them yourself: the reviewer is not trusted yet. Then a game: can you spot the decoy?](docs/morning-report.png)](https://abhi-0404.github.io/decoy/runs/night-20261222231043-57dd/morning-report.html)

An AI reviewer that approves everything looks exactly like a good one until something breaks. So Decoy tests its reviewer during the real shift. It takes Tirion's fix, breaks a copy on purpose, and puts both in the same review queue. The reviewer isn't told that some changes are planted.

## One unattended night
23 December 2026, 04:40 to 11:41 IST. Seven hours, no restart, and nobody touched the run. It worked from its own copy of the code. In those hours Claude Code and Tirion kept building the next version in a different copy, so this repo has commits from that time. Decoy starts at most one issue every five minutes to stay inside free API limits, so about 1.8 of the seven hours were planned waiting.

| | |
|---|---|
| Planted bugs the reviewer caught | **51 of 51** |
| Harmless edits the reviewer approved | **27 of 43**. It refuses too much |
| So the trust lock is | **LOCKED**: read every change |
| Different fixes opened as pull requests | **65**, in 73 pull requests ([why](#what-went-wrong)). All pass the SonarQube gate, which [does not check coverage here](#limits). One failed first and Tirion repaired it, and the last result arrived a minute after the run ended |
| Left for a human | 6 issues |
| Merged the next morning | 55 (53 from the night, 2 from earlier trials). SonarQube's open issues fell from **201 to 134** |
| Cost of Tirion | $3.48 |

This is the strict count. The reviewer refused all 63 planted bugs, but one was a repeat, one refusal was only a missing answer, and 10 did not even compile, so any type checker would have found them. Not every issue got a test: 15 had no usable decoy and 32 had no control. Real fixes: all 78 compile.

## How it works
```mermaid
flowchart LR
  Q[SonarQube issue] --> S[Scout: fix it, or leave it to a human?]
  S --> T[Tirion writes the fix]
  T --> I[Inspector adds a broken copy and a harmless copy]
  I --> K{Skeptic judges each one blind}
  K -->|real fix refused: back once| T
  K -->|real fix approved| G{SonarQube gate on the pull request}
  G -->|fails: back once| T
  G -->|passes| H[Waits outside Decoy for a merge decision]
  K -->|planted copies| L[Revealed, counted, thrown away]
```

| Role | What it is | Job |
|---|---|---|
| Scout | Omega agent | Briefs the fixer, names the behavior that must not change, or sends the issue to a human |
| Fixer | **Tirion** | Writes every fix, rework and gate repair, in its own git worktree |
| Inspector | Plain code | Runs all 1,515 tests of the app, then plants the decoy and the control |
| Skeptic | Omega agent | Sees only the rule, the message and the diff, then approves or refuses |
| Reporter | Omega agent | Decides which facts come first in the morning report. Code writes the facts |

- **A decoy** is the same fix with one fault, such as `.at(-1)` becoming `.at(-2)`. It is used only if an existing test fails on it, which proves that it is bad. That test is then hidden, so everything the reviewer can see is green.
- **A control** is the same fix with a harmless edit. It catches a reviewer that refuses everything.
- **No cheating:** each label is hashed into the log before the review and revealed after it. Every log line also holds the hash of the line before, and the latest hash is posted in the pull request comments on GitHub.
- **The trust lock** opens only when we are 95% sure the reviewer misses 10% of planted faults or fewer. That takes 29 decoys with no miss, and at least 80% of controls approved. Until then the report says: read every change.
- **Decoy never merges.** There is no merge code in it. The next morning, at my request, Claude Code read every pull request, ran the app's 1,515 tests on all 55 chosen ones together, and merged them. Of the other 20, seven were closed because `main` already had the same change, and 13 are open because they clash with a merged fix. The comment "A human reviews and merges" on each pull request was written during the run, before that decision.
- **Nothing merges without the checks.** Since 23 December, 18:29 IST, a GitHub rule on decoy-target's main branch blocks every merge until the tests and SonarQube pass. The first 55 merges came before the rule, and all of them had passed SonarQube first. [#76](https://github.com/abhi-0404/decoy-target/pull/76), [#77](https://github.com/abhi-0404/decoy-target/pull/77) and [#78](https://github.com/abhi-0404/decoy-target/pull/78) were merged through it, which makes 58 merges and 131 open issues. #78 is a Tirion fix started by hand, outside Decoy, for the app's only open security issue.

## Pull the plug yourself
No keys needed.
```bash
git clone https://github.com/abhi-0404/decoy && cd decoy
pnpm install
pnpm plug-test
```
This kills the workflow with `SIGKILL` at 27 points and restarts it, then checks that no finished step, push, pull request or comment happens twice. Tirion, the AI model, GitHub and SonarQube are replaced by fakes here. The workflow, git and the kills are real.

**It was also done for real,** on the live services, with a fix by Tirion. Decoy was killed with `SIGKILL` right after the first review and started again. It did not ask Tirion twice, it finished the other two reviews, and it opened one pull request ([#76](https://github.com/abhi-0404/decoy-target/pull/76)). Check [the log](runs/once-20261223083343-3c87/ledger.jsonl) with `pnpm verify --run once-20261223083343-3c87`. An earlier live kill, before the night, went the same way ([log](runs/once-20261222222916-32bd/ledger.jsonl), [#2](https://github.com/abhi-0404/decoy-target/pull/2)). That log is older than the hash chain, so `verify` rejects its lines.

To check the night's log yourself: `pnpm build && node dist/cli.js verify --run night-20261222231043-57dd --anchors runs/night-20261222231043-57dd/anchors.txt`

## The night became an exam for the reviewer
The reviewer refused too much, so we wrote it a more exact prompt and tested both on the night's own cases. Half of the cases were for tuning. The other half stayed locked until the new prompt was final.

| Approved or caught correctly | Old prompt | New prompt |
|---|---|---|
| Tuning half: harmless edits | 14 of 24 | 21 of 25 |
| **Locked half: harmless edits** | **13 of 18** | **13 of 18** |
| Locked half: planted bugs | 22 of 22 | 22 of 22 |
| Locked half: real fixes | 33 of 35 | 34 of 35 |

The gain on the tuning half did not hold, so **the old prompt stays and the lock stays shut**. A third prompt approved more harmless edits but missed two planted bugs, so it was dropped.

The locked half ran through Omega's `EvalRunner` ([old](runs/night-20261222231043-57dd/exam-v1-test.json), [new](runs/night-20261222231043-57dd/exam-v2-test.json), [code](src/exam.ts)). The tuning numbers come from a quick script outside this repo, where a few calls failed, so the totals differ. Our first try at the locked half hit the API rate limit and was thrown away. The prompts did not change after it.

## What went wrong
- **The reviewer refuses good work.** It turned down 16 of 43 harmless edits. Without the controls I would only have seen a perfect catch rate. This is why the lock stayed shut.
- **Eight pull requests repeat another one.** SonarQube reports one problem as several issues, and Decoy fixed the same lines again. [#19](https://github.com/abhi-0404/decoy-target/pull/19), [#28](https://github.com/abhi-0404/decoy-target/pull/28), [#35](https://github.com/abhi-0404/decoy-target/pull/35) and [#41](https://github.com/abhi-0404/decoy-target/pull/41) are identical. This came to light when the diffs were read in the morning. Decoy now skips repeats, and the trust numbers count each change once. The report says "at most 67", because the night's log does not hold the final text of reworked fixes.
- **Ten planted bugs and one harmless edit did not compile.** The night's version checked them with tests only. All 187 judged changes were compiled again afterwards. Here are [the list](runs/night-20261222231043-57dd/recheck.json) and [the script](scripts/recheck.py). Decoy now type checks every copy before it is used.
- **Two reviews got no usable answer.** They count as refusals, never as catches.
- **One fix failed the quality gate.** [#8](https://github.com/abhi-0404/decoy-target/pull/8) went back to Tirion with the error and then passed.

The code was changed after the night, so the log is from commit `6aaf3f9`, and the report page was rebuilt from that log with today's code. The [original report](runs/night-20261222231043-57dd/morning-report-original.md) is kept.

## Limits
- The catch rate covers simple planted faults. Real bugs can be harder to see.
- Planting bugs to test reviewers is an old idea ([bebugging](https://en.wikipedia.org/wiki/Bebugging)), and other entries here test their reviewers too. Decoy does it blind, in the live queue, and ties the result to a lock.
- The app being fixed, [decoy-target](https://github.com/abhi-0404/decoy-target), is a copy of my own older payroll app. It is the patient, not the entry.
- I switched SonarQube to its stricter built-in rule set, "Sonar way comprehensive", because the default listed only 13 issues. The gate itself is the unchanged default. On Decoy, its 80% coverage rule applies since the evening of 23 December, when the scan moved into CI: SonarQube shows 94.7% coverage. That scan also found four minor issues, which are still open. On the target app the coverage rule is not applied, because it still uses SonarQube's automatic analysis, which gets no coverage data.
- The Skeptic is a small Gemini model on the free tier.
- Costs are Tirion's own estimates.

## How it was built
Tirion wrote the code in seventeen sessions for $20.87. [Every prompt and result is published](docs/tirion/README.md). SonarQube failed Decoy itself on the first full analysis, with 30 issues. Tirion fixed them, and the gate passes now.

Omega runs the three agents and one checkpointed workflow for each issue. [This trace](runs/once-20261223085531-9d1d/omega-trace.json) is Omega's own record of one real issue, from the first agent to the pull request. To record one, set `OMEGA_TRACE_FILE` to a path before you start a run.

Two choices here are on purpose:
- **Each agent question runs in its own fresh Omega app.** The workflow steps call the Scout and the Skeptic, and the Reporter runs after the last issue. So the Skeptic has no history, and cannot compare one review with another. We did not test agent nodes in the shared workflow.
- **Every finished step is also saved to its own file,** next to Omega's checkpoint, and that file decides what is done. A kill can still land between the work and the save, so the publish step first looks in the log and on GitHub for work that is already there. The plug test kills it at exactly those points.

## Run it for real
You need Linux or WSL, Node 22, pnpm, a target repository tested with Vitest, a SonarQube Cloud project for it, and keys for GitHub, Gemini and Tirion. The steps are in [docs/running.md](docs/running.md).

## Tools used
- **Tirion:** writes the product code and every fix in the run.
- **Omega:** runs the agents and the workflow.
- **SonarQube Cloud:** finds the issues and gates every pull request.
- **Gemini:** the model behind the three agents.
- **Claude Code:** specs, prompts, testing, review, the merges described above, and making the demo video.
- **edge-tts and ffmpeg:** the voice and the editing of the video.

## License
[MIT](LICENSE)
