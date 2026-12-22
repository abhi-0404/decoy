import { extractionEdits } from "./extract.js";
import { renameEdits } from "./rename.js";
import { parse, type Edit } from "./syntax.js";

/** Edits that do not change behavior and read like something a developer would write. */
export function findHarmlessEdits(source: string, lines: ReadonlySet<number>, fileName: string): Edit[] {
  const file = parse(source, fileName);
  return [...renameEdits(file, lines), ...extractionEdits(file, lines)];
}
