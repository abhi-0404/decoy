# Extra session: two small SonarQube issues, on a free Gemini model

Model gemini-3.5-flash, 3m 31s, 4 tool calls, free tier ($0.05 at list prices), commit `3bdb009`. Tirion made both edits and ran the type check and tests, then hit the daily limit of the free tier before it could report the result. Claude Code ran every check again before the commit.

## Prompt, as sent

~~~text
SonarQube reports two minor issues in this repo. Fix both with the smallest change and touch nothing else.
1. src/agents/skeptic.ts, isPromptVersion (rule S7765): use .includes() instead of .some() when checking that a value exists. Keep the type guard and keep it type-safe without `any`: `(PROMPT_VERSIONS as readonly unknown[]).includes(value)`.
2. src/exam.ts around line 155 (rule S7780): use String.raw to avoid escaping the backslash. The resulting string must stay exactly the same.
Then run `pnpm typecheck && pnpm test` and stop. Do not commit. Do not add dependencies.
~~~
