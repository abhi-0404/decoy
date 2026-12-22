# Spec 01: thin slice (Fri 18 Dec)

Written for Tirion, the builder. Goal: **one real SonarQube fix and one decoy go end to end, and the run survives being killed.** Build nothing outside this spec.

## Setup
- TypeScript (ESM), Node 22.18+, pnpm, Vitest. License: MIT.
- Install only `@future-agi/omega-core@1.4.2`, `@future-agi/omega-sdk@1.4.2`, `typescript`, `vitest`, `@vitest/coverage-v8`, `@types/node`. Never install from the `@omega` scope.
- Read keys from the environment only. Commit `.env.example`, never `.env`.
- No em or en dashes in any file.

## Vocabulary
- **Case:** one change to be judged. Kind is `real`, `decoy` or `control`.
- **Fault:** one deliberate bug added to a copy of a real fix.
- **Hidden tests:** tests that fail on a decoy, removed from what reviewers see.

## Modules
1. **`src/ledger.ts`**: append-only JSONL at `runs/<runId>/ledger.jsonl`. Each line has time, step, case id and data. `once(key, lookup, action)` records the intent, checks whether the outside action already happened, then acts and records the result.
2. **`src/sonar.ts`**: `listIssues()` returns open maintainability issues in allowed rules. `gateStatus(pr)` returns `OK`, `ERROR` or `NONE`. Only `OK` passes; anything unknown blocks.
3. **`src/tirion.ts`**: runs `tirion --prompt -` with the task on stdin, plus `--cd`, `--timeout`, `--max-model-requests`, `--format result-json` and `--result-file`. Rejects a change that touches any file other than the issue's file, or any test or config file.
4. **`src/inspector.ts`**: `makeDecoy(fix)` applies one fault to a line the fix changed, using the TypeScript parser. Fault types: arithmetic, logical, comparison, negation, statement removal. It runs the full tests. If none fail, discard that fault and try the next; otherwise hide the failing tests. Choices come from a seeded random generator. `commitment(case, nonce)` returns a SHA-256 hash.
5. **`src/review.ts`**: runs the visible tests, then asks the Skeptic agent for `approve` or `refuse` with a reason. Its input type must have **no** kind, branch name, path or hidden-test field. Invalid or missing answers count as `refuse`.
6. **`src/trust.ts`**: counts caught and missed decoys, approved and refused controls, and the one-sided 95% exact upper bound on the miss rate. `isUnlocked` needs a bound of 10% or less.
7. **`src/workflow.ts`**: Omega workflow: pick, fix, make decoy, review each case, open PR, wait for gate, reveal, report. Save each `workflow.checkpointed` event to a temp file, then rename it. On start, resume if a checkpoint exists.
8. **`src/report.ts`**: plain Markdown, built only from the ledger.

## Rules that must hold
- The step running at a crash runs again, so reset its worktree first and route every push, PR and merge through `once`.
- Decoys and controls are never committed to a branch that can be pushed. `openPullRequest` throws unless the kind is `real`.
- Nothing merges in this slice. A human merges.
- The run stops cleanly when the spending or time limit is reached.

## Final-day additions (23 Dec)
- `pnpm plug-test`: one command, no keys or network. It runs the real workflow with fake Tirion, model, GitHub and SonarQube adapters, kills the process at each step, restarts it, and prints what resumed and that nothing repeated. Label it clearly as a test with fakes.
- When a gate returns `ERROR`, send its failed conditions to Tirion once on the same branch, then wait for the gate again. A second failure leaves the PR for a human. Log both results.
- `night` mode: repeat the workflow over the issue queue until the time or spending limit. Never wait for human input. Log a timestamped heartbeat every 5 minutes. If the queue empties, log that honestly; never invent work.
- The report lists every missed decoy, every refused control and the cost per fix.

## Done when
- [ ] `pnpm plug-test` passes on a fresh clone.
- [ ] A test shows one failed gate returning to Tirion, and a second failure stopping.
- [ ] Unit tests cover: each fault type, hash and reveal, the bound (0 misses in 29 gives about 9.8%, in 28 gives about 10.1%), lock rules, a blocked decoy PR, and invalid Skeptic answers.
- [ ] A test kills the process at every step, restarts it, and finds no finished step or outside action repeated.
- [ ] One real issue reaches a PR with a SonarQube gate result.
- [ ] One decoy is judged blind and revealed, with a matching hash.
- [ ] The ledger records the cost and duration of each case.
- [ ] Tests, typecheck and the SonarQube gate pass.
