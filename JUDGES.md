# Judges: start here

**In one sentence:** Decoy fixes SonarQube issues overnight and tests its own AI reviewer blind while it works, so the morning report can say how far to trust it.

## Check it in five minutes, no keys
```bash
git clone https://github.com/abhi-0404/decoy && cd decoy
pnpm install && pnpm build
pnpm plug-test                                   # kills the workflow at 27 points and restarts it
node dist/cli.js verify --run night-20261222231043-57dd --anchors runs/night-20261222231043-57dd/anchors.txt   # checks every line of the night's log
```
Expected: `27 of 27 kill points passed` and `No problems found.`

A kill on the live services is in [this log](runs/once-20261223083343-3c87/ledger.jsonl): `node dist/cli.js verify --run once-20261223083343-3c87`.

Then open the [morning report](https://abhi-0404.github.io/decoy/runs/night-20261222231043-57dd/morning-report.html) and try to spot the planted bug yourself.

## Where to find the proof
| Points | Criterion | Proof |
|---|---|---|
| 25 | Tirion and SonarQube | [Every Tirion build session](docs/tirion/README.md), with prompts, costs, commits and [Tirion's activity logs](docs/tirion/logs). SonarQube failed our own code twice and Tirion repaired it (sessions 7 and 10). After the merges, open issues in the target app fell from 201 to 134. |
| 25 | Omega | Three Omega agents, one checkpointed workflow per issue and Omega's tool journal: [`src/workflow.ts`](src/workflow.ts), [`src/agents/`](src/agents). [7.0 hours unattended](runs/night-20261222231043-57dd/ledger.jsonl), longest gap between heartbeats 5.2 minutes, longest time without a logged step of work 8 minutes. Omega's `EvalRunner` then [re-examined the reviewer](README.md#the-night-became-an-exam-for-the-reviewer) on the night's own cases, and showed that our "better" prompt was no better. [Omega's trace of one real issue](runs/once-20261223085531-9d1d/omega-trace.json) |
| 20 | Both tools together | Every code change goes to Tirion. A failed gate goes back to it: [pull request #8](https://github.com/abhi-0404/decoy-target/pull/8) failed, was repaired and then passed. 55 pull requests were merged the next morning, outside Decoy, by Claude Code at my request. Since 23 December, 18:29 IST, a GitHub rule on decoy-target's main branch blocks every merge until the tests and SonarQube pass. The first 55 merges came before the rule, and all of them had passed SonarQube first. [#76](https://github.com/abhi-0404/decoy-target/pull/76), [#77](https://github.com/abhi-0404/decoy-target/pull/77) and [#78](https://github.com/abhi-0404/decoy-target/pull/78) were merged through it, which makes 58 merges and 131 open issues. #78 is a Tirion fix started by hand, outside Decoy, for the app's only open security issue. |
| 20 | Would a real team leave it running? | It never merges, it stops at a time and a money limit, it waits out outages, and it says when not to trust it |
| 10 | Video | [Demo video, 1:53](https://abhi-0404.github.io/decoy/docs/decoy-demo.mp4), AI voice. A planted bug, the blind test of the reviewer, Tirion fixing SonarQube findings, and a live kill and restart |

## What to be skeptical about
- The trust lock: it is locked, because the reviewer approved only 27 of 43 harmless edits and 80% are needed. It caught 51 of 51 planted bugs that compile.
- 73 pull requests hold 65 different changes. [Why](README.md#what-went-wrong).
- The code was changed after the night. The night ran commit `6aaf3f9`; the report page was rebuilt from it with the current code.
- SonarQube's 80% coverage rule applies to Decoy (94.7%), but not to the target app, whose automatic analysis gets no coverage data. None of the night's pull requests were checked for coverage.
- Planted bugs are simple ones. A good catch rate does not prove that real bugs get caught.
- The log is written on my own computer. Its hashes are also posted in GitHub comments during the night, so you can compare the times. `--anchors` in the command above checks them for you.
