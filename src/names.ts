import ts from "typescript";
import { walk } from "./syntax.js";

const RESERVED = new Set(
  "arguments await break case catch class const continue debugger default delete do else enum eval export extends false finally for function if implements import in instanceof interface let new null package private protected public return static super switch this throw true try type typeof undefined var void while with yield".split(
    " ",
  ),
);

/** Words a developer might use instead of each other. */
const SYNONYMS = new Map(
  Object.entries({
    result: "outcome",
    value: "entry",
    values: "entries",
    item: "entry",
    items: "entries",
    entry: "item",
    entries: "items",
    match: "found",
    found: "match",
    index: "position",
    count: "total",
    total: "sum",
    sum: "total",
    name: "label",
    text: "content",
    list: "items",
    line: "row",
    key: "id",
    path: "filePath",
    response: "reply",
    data: "payload",
    options: "settings",
    rest: "remainder",
    url: "address",
    error: "failure",
    n: "count",
    s: "text",
    m: "match",
    last: "latest",
    prev: "previous",
    cur: "current",
    neg: "negative",
    set: "group",
  }),
);

/** Every identifier in the file. A name outside this set can neither capture nor shadow anything. */
export function usedNames(file: ts.SourceFile): Set<string> {
  const names = new Set<string>(RESERVED);
  walk(file, (node) => {
    if (ts.isIdentifier(node)) names.add(node.text);
  });
  return names;
}

export function capitalize(word: string): string {
  return `${word.charAt(0).toUpperCase()}${word.slice(1)}`;
}

export function firstFresh(candidates: readonly (string | undefined)[], used: ReadonlySet<string>): string | undefined {
  return candidates.find((name) => name !== undefined && /^[A-Za-z_]\w*$/.test(name) && !used.has(name));
}

function declaredName(node: ts.Node): string | undefined {
  if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) return node.name?.getText();
  const holder = node.parent;
  if (ts.isVariableDeclaration(holder) && ts.isIdentifier(holder.name)) return holder.name.text;
  return undefined;
}

/** What the enclosing function is about: `getTotalPrice` gives `totalPrice`, then `price`. */
export function functionNouns(node: ts.Node): string[] {
  const owner = ts.findAncestor(node.parent, ts.isFunctionLike);
  const name = owner === undefined ? undefined : declaredName(owner);
  if (name === undefined) return [];
  const bare = name.replace(/^(get|find|make|build|create|compute|calculate|format|read|load|to)(?=[A-Z])/, "");
  const last = /[A-Z][a-z0-9]*$/.exec(bare)?.[0] ?? bare;
  return [bare, last].map((word) => `${word.charAt(0).toLowerCase()}${word.slice(1)}`);
}

export function synonym(word: string): string | undefined {
  return SYNONYMS.get(word);
}
