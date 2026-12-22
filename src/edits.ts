import ts from "typescript";

export type FaultType = "arithmetic" | "logical" | "comparison" | "negation" | "statement-removal";

/** A replacement of one span of the source. `line` is one-based. */
export interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly line: number;
}

export interface Fault extends Edit {
  readonly type: FaultType;
}

type Swap = readonly [FaultType, string];

const K = ts.SyntaxKind;

const OPERATOR_SWAPS = new Map<ts.SyntaxKind, Swap>([
  [K.PlusToken, ["arithmetic", "-"]],
  [K.MinusToken, ["arithmetic", "+"]],
  [K.AsteriskToken, ["arithmetic", "/"]],
  [K.SlashToken, ["arithmetic", "*"]],
  [K.PercentToken, ["arithmetic", "*"]],
  [K.AmpersandAmpersandToken, ["logical", "||"]],
  [K.BarBarToken, ["logical", "&&"]],
  [K.LessThanToken, ["comparison", "<="]],
  [K.LessThanEqualsToken, ["comparison", "<"]],
  [K.GreaterThanToken, ["comparison", ">="]],
  [K.GreaterThanEqualsToken, ["comparison", ">"]],
  [K.EqualsEqualsEqualsToken, ["comparison", "!=="]],
  [K.ExclamationEqualsEqualsToken, ["comparison", "==="]],
  [K.EqualsEqualsToken, ["comparison", "!="]],
  [K.ExclamationEqualsToken, ["comparison", "=="]],
]);

/** Operators that give the same result when both sides and the operator are mirrored. */
const MIRRORED = new Map<ts.SyntaxKind, string>([
  [K.LessThanToken, ">"],
  [K.LessThanEqualsToken, ">="],
  [K.GreaterThanToken, "<"],
  [K.GreaterThanEqualsToken, "<="],
  [K.EqualsEqualsEqualsToken, "==="],
  [K.ExclamationEqualsEqualsToken, "!=="],
]);

function parse(source: string): ts.SourceFile {
  return ts.createSourceFile("case.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}

export function hasSyntaxErrors(source: string): boolean {
  const output = ts.transpileModule(source, { reportDiagnostics: true, compilerOptions: { target: ts.ScriptTarget.ESNext } });
  return (output.diagnostics ?? []).length > 0;
}

function walk(node: ts.Node, visit: (child: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
}

function edit(file: ts.SourceFile, node: ts.Node, text: string): Edit {
  const start = node.getStart(file);
  return { start, end: node.getEnd(), text, line: file.getLineAndCharacterOfPosition(start).line + 1 };
}

function operatorFault(file: ts.SourceFile, node: ts.Node): Fault[] {
  if (!ts.isBinaryExpression(node)) return [];
  const swap = OPERATOR_SWAPS.get(node.operatorToken.kind);
  return swap === undefined ? [] : [{ type: swap[0], ...edit(file, node.operatorToken, swap[1]) }];
}

function negationFault(file: ts.SourceFile, node: ts.Node): Fault[] {
  if (ts.isPrefixUnaryExpression(node) && node.operator === K.ExclamationToken) {
    return [{ type: "negation", ...edit(file, node, node.operand.getText(file)) }];
  }
  if (!ts.isIfStatement(node) && !ts.isConditionalExpression(node)) return [];
  const condition = ts.isIfStatement(node) ? node.expression : node.condition;
  // Removing an existing "!" already covers this condition.
  if (ts.isPrefixUnaryExpression(condition) && condition.operator === K.ExclamationToken) return [];
  return [{ type: "negation", ...edit(file, condition, `!(${condition.getText(file)})`) }];
}

function removalFault(file: ts.SourceFile, node: ts.Node): Fault[] {
  const removable =
    ts.isExpressionStatement(node) ||
    ts.isReturnStatement(node) ||
    ts.isThrowStatement(node) ||
    ts.isBreakStatement(node) ||
    ts.isContinueStatement(node);
  // An empty statement keeps the syntax valid where a statement is required.
  return removable ? [{ type: "statement-removal", ...edit(file, node, ";") }] : [];
}

export function findFaults(source: string, lines: ReadonlySet<number>): Fault[] {
  const file = parse(source);
  const faults: Fault[] = [];
  walk(file, (node) => {
    faults.push(...operatorFault(file, node), ...negationFault(file, node), ...removalFault(file, node));
  });
  return faults.filter((fault) => lines.has(fault.line));
}

function isPure(node: ts.Expression): boolean {
  return ts.isIdentifier(node) || ts.isLiteralExpression(node);
}

function mirrorEdit(file: ts.SourceFile, node: ts.Node): Edit[] {
  if (!ts.isBinaryExpression(node) || !isPure(node.left) || !isPure(node.right)) return [];
  const operator = MIRRORED.get(node.operatorToken.kind);
  if (operator === undefined) return [];
  return [edit(file, node, `${node.right.getText(file)} ${operator} ${node.left.getText(file)}`)];
}

function wrappable(node: ts.Node): ts.Expression | undefined {
  if (ts.isReturnStatement(node) || ts.isIfStatement(node)) return node.expression;
  return ts.isVariableDeclaration(node) ? node.initializer : undefined;
}

function parenthesisEdit(file: ts.SourceFile, node: ts.Node): Edit[] {
  const target = wrappable(node);
  if (target === undefined || ts.isParenthesizedExpression(target)) return [];
  return [edit(file, target, `(${target.getText(file)})`)];
}

/** Edits that do not change behavior. */
export function findHarmlessEdits(source: string, lines: ReadonlySet<number>): Edit[] {
  const file = parse(source);
  const edits: Edit[] = [];
  walk(file, (node) => {
    edits.push(...mirrorEdit(file, node), ...parenthesisEdit(file, node));
  });
  return edits.filter((candidate) => lines.has(candidate.line));
}

export function applyEdit(source: string, change: Edit): string {
  return `${source.slice(0, change.start)}${change.text}${source.slice(change.end)}`;
}
