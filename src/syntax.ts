import ts from "typescript";

/** A replacement of one span of the source. `line` is one-based. */
export interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly line: number;
}

interface Language {
  readonly name: string;
  readonly kind: ts.ScriptKind;
}

/** The parser settings of the real file, so JSX is read as JSX only where the file allows it. */
function language(fileName: string): Language {
  if (/\.tsx$/i.test(fileName)) return { name: "case.tsx", kind: ts.ScriptKind.TSX };
  if (/\.jsx$/i.test(fileName)) return { name: "case.jsx", kind: ts.ScriptKind.JSX };
  if (/\.[cm]?js$/i.test(fileName)) return { name: "case.js", kind: ts.ScriptKind.JS };
  return { name: "case.ts", kind: ts.ScriptKind.TS };
}

export function parse(source: string, fileName: string): ts.SourceFile {
  const { name, kind } = language(fileName);
  return ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, kind);
}

export function hasSyntaxErrors(source: string, fileName: string): boolean {
  const output = ts.transpileModule(source, {
    fileName: language(fileName).name,
    reportDiagnostics: true,
    compilerOptions: { target: ts.ScriptTarget.ESNext, jsx: ts.JsxEmit.Preserve, allowJs: true },
  });
  return (output.diagnostics ?? []).length > 0;
}

export function walk(node: ts.Node, visit: (child: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
}

export function lineOf(file: ts.SourceFile, position: number): number {
  return file.getLineAndCharacterOfPosition(position).line + 1;
}

export function spanEdit(file: ts.SourceFile, start: number, end: number, text: string): Edit {
  return { start, end, text, line: lineOf(file, start) };
}

export function nodeEdit(file: ts.SourceFile, node: ts.Node, text: string): Edit {
  return spanEdit(file, node.getStart(file), node.getEnd(), text);
}

export function applyEdit(source: string, change: Edit): string {
  return `${source.slice(0, change.start)}${change.text}${source.slice(change.end)}`;
}
