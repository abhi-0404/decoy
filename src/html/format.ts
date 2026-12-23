/** How the page writes money, times and gate results. */
import { field, type CaseRecord } from "../report-cases.js";
import { ist } from "../report-totals.js";

/** Two decimals, and four only below one cent, so that a small cost does not read as nothing. */
export function money(value: number | null): string {
  if (value === null) return "unknown";
  return `$${value.toFixed(value > 0 && value < 0.01 ? 4 : 2)}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "23 Dec 2026" and "04:40", in IST. */
function dayAndClock(time: number): { day: string; clock: string } {
  const [date = "", clock = ""] = ist(time).split(" ");
  const [year = "", month = "", day = ""] = date.split("-");
  return { day: `${Number(day)} ${MONTHS[Number(month) - 1] ?? month} ${year}`, clock };
}

/** "23 Dec 2026, 04:40 to 11:40 IST", naming the second day only when it differs. */
export function nightTime(first: number, last: number): string {
  const start = dayAndClock(first);
  const end = dayAndClock(last);
  const until = start.day === end.day ? end.clock : `${end.day}, ${end.clock}`;
  return `${start.day}, ${start.clock} to ${until} IST`;
}

const GATE_WORDS = new Map([
  ["OK", "passed"],
  ["ERROR", "failed"],
  ["NONE", "no result"],
]);

export function gateWords(record: CaseRecord): string {
  const steps = ["case.gate", "case.regate"].filter((step) => record.steps.has(step));
  const words = steps.map((step) => GATE_WORDS.get(String(field(record, step, "status"))) ?? "unknown");
  return words.length === 0 ? "no result" : words.join(", then ");
}
