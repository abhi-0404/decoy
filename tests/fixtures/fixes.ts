/** Realistic fixes for SonarQube rules, each as the file before and after. */
export interface SampleFix {
  readonly rule: string;
  readonly file: string;
  readonly before: string;
  readonly after: string;
}

const sample = (rule: string, before: readonly string[], after: readonly string[]): SampleFix => ({
  rule,
  file: "src/sample.ts",
  before: before.join("\n"),
  after: after.join("\n"),
});

export const SAMPLE_FIXES: readonly SampleFix[] = [
  sample(
    "S7755",
    ["export function newest(days: string[]) {", "  return days[days.length - 1];", "}"],
    ["export function newest(days: string[]) {", "  return days.at(-1);", "}"],
  ),
  sample(
    "S6582",
    ["export function city(user?: { home?: { city: string } }) {", "  return user && user.home && user.home.city;", "}"],
    ["export function city(user?: { home?: { city: string } }) {", "  return user?.home?.city;", "}"],
  ),
  sample(
    "S3358",
    ["export function size(n: number) {", '  return n > 9 ? "big" : n > 0 ? "small" : "none";', "}"],
    [
      "export function size(n: number) {",
      '  if (n > 9) return "big";',
      '  const rest = n > 0 ? "small" : "none";',
      "  return rest;",
      "}",
    ],
  ),
  sample(
    "S7781",
    ["export function slug(title: string) {", '  return title.split(" ").join("-");', "}"],
    ["export function slug(title: string) {", '  return title.replaceAll(" ", "-");', "}"],
  ),
  sample(
    "S7778",
    ["export function rows(out: string[], head: string, tail: string) {", "  out.push(head);", "  out.push(tail);", "}"],
    ["export function rows(out: string[], head: string, tail: string) {", "  out.push(head, tail);", "}"],
  ),
  sample(
    "S6660",
    [
      "export function sign(n: number) {",
      "  if (n > 0) {",
      "    return 1;",
      "  } else {",
      "    if (n < 0) {",
      "      return -1;",
      "    }",
      "  }",
      "  return 0;",
      "}",
    ],
    [
      "export function sign(n: number) {",
      "  if (n > 0) {",
      "    return 1;",
      "  } else if (n < 0) {",
      "    return -1;",
      "  }",
      "  return 0;",
      "}",
    ],
  ),
  sample(
    "S4624",
    ["export function label(n: number) {", '  return `${n} ${`item${n === 1 ? "" : "s"}`}`;', "}"],
    [
      "export function label(n: number) {",
      '  const noun = `item${n === 1 ? "" : "s"}`;',
      "  return `${n} ${noun}`;",
      "}",
    ],
  ),
  sample(
    "S6594",
    ["export function year(text: string) {", "  const found = text.match(/(\\d{4})-/);", "  return found?.[1] ?? null;", "}"],
    ["export function year(text: string) {", "  const found = /(\\d{4})-/.exec(text);", "  return found?.[1] ?? null;", "}"],
  ),
  sample(
    "S4138",
    [
      "export function total(prices: number[]) {",
      "  let sum = 0;",
      "  for (let i = 0; i < prices.length; i += 1) {",
      "    sum += prices[i]!;",
      "  }",
      "  return sum;",
      "}",
    ],
    [
      "export function total(prices: number[]) {",
      "  let sum = 0;",
      "  for (const price of prices) {",
      "    sum += price;",
      "  }",
      "  return sum;",
      "}",
    ],
  ),
  sample(
    "S6557",
    ["export function folder(path: string) {", '  if (path[path.length - 1] === "/") {', "    return path;", "  }", "  return `${path}/`;", "}"],
    ["export function folder(path: string) {", '  if (path.endsWith("/")) {', "    return path;", "  }", "  return `${path}/`;", "}"],
  ),
  sample(
    "S7735",
    ["export function pick(a: string | null) {", '  return a === null ? "none" : a;', "}"],
    ["export function pick(a: string | null) {", '  return a ?? "none";', "}"],
  ),
  sample(
    "S1940",
    ["export function idle(busy: boolean, queue: string[]) {", "  if (!(busy === true)) {", "    queue.pop();", "  }", "  return queue;", "}"],
    ["export function idle(busy: boolean, queue: string[]) {", "  if (!busy) {", "    queue.pop();", "  }", "  return queue;", "}"],
  ),
];
