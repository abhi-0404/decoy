import { byCodeUnit } from "./order.js";
import type { SonarIssue } from "./sonar.js";
import { isTestOrConfig } from "./tirion.js";

function inOrder(issues: readonly SonarIssue[], rules: readonly string[]): SonarIssue[] {
  return [...issues].sort(
    (a, b) =>
      rules.indexOf(a.rule) - rules.indexOf(b.rule) ||
      byCodeUnit(a.file, b.file) ||
      (a.line ?? 0) - (b.line ?? 0) ||
      byCodeUnit(a.key, b.key),
  );
}

function count(turns: ReadonlyMap<string, number>, name: string): number {
  return turns.get(name) ?? 0;
}

/**
 * Rules and files take turns: next comes the issue whose rule, then whose file, has had the fewest turns, with
 * ties in rule order, file, line and key. The same list always gives the same order. Issues in test or config
 * files are left out, because no fix of one could be accepted.
 */
export function selectIssues(
  issues: readonly SonarIssue[],
  rules: readonly string[],
  excludePaths: readonly string[] = [],
): SonarIssue[] {
  const wanted = (issue: SonarIssue): boolean =>
    !isTestOrConfig(issue.file) && !excludePaths.some((prefix) => issue.file.startsWith(prefix));
  const waiting = inOrder(issues.filter(wanted), rules);
  const byRule = new Map<string, number>();
  const byFile = new Map<string, number>();
  const sooner = (a: SonarIssue, b: SonarIssue): number =>
    count(byRule, a.rule) - count(byRule, b.rule) || count(byFile, a.file) - count(byFile, b.file);
  const picked: SonarIssue[] = [];
  const soonest = (): SonarIssue | undefined => {
    const [first, ...rest] = waiting;
    return first === undefined ? undefined : rest.reduce((best, issue) => (sooner(issue, best) < 0 ? issue : best), first);
  };
  for (let next = soonest(); next !== undefined; next = soonest()) {
    waiting.splice(waiting.indexOf(next), 1);
    byRule.set(next.rule, count(byRule, next.rule) + 1);
    byFile.set(next.file, count(byFile, next.file) + 1);
    picked.push(next);
  }
  return picked;
}
