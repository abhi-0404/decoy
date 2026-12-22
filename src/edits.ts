import ts from "typescript";
import { changeRegex, changeString } from "./literals.js";
import { lineOf, nodeEdit, parse, spanEdit, walk, type Edit } from "./syntax.js";

export { applyEdit, hasSyntaxErrors, type Edit } from "./syntax.js";

export const FAULT_TYPES = [
  "arithmetic",
  "logical",
  "comparison",
  "negation",
  "index",
  "replace-count",
  "literal",
  "dropped-argument",
  "swapped-branches",
  "fallback",
  "boundary",
  "statement-removal",
] as const;

export type FaultType = (typeof FAULT_TYPES)[number];

export interface Fault extends Edit {
  readonly type: FaultType;
}

type Finder = (file: ts.SourceFile, node: ts.Node) => Fault[];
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

/** The opposite of each ordering operator. Equality is already flipped by the comparison swaps. */
const OPPOSITES = new Map<ts.SyntaxKind, string>([
  [K.LessThanToken, ">="],
  [K.LessThanEqualsToken, ">"],
  [K.GreaterThanToken, "<="],
  [K.GreaterThanEqualsToken, "<"],
]);

function fault(type: FaultType, change: Edit): Fault {
  return { type, ...change };
}

function isText(node: ts.Expression): boolean {
  if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) return true;
  return ts.isBinaryExpression(node) && node.operatorToken.kind === K.PlusToken && (isText(node.left) || isText(node.right));
}

const operatorFault: Finder = (file, node) => {
  if (!ts.isBinaryExpression(node)) return [];
  const swap = OPERATOR_SWAPS.get(node.operatorToken.kind);
  if (swap === undefined) return [];
  // Subtracting text is something no developer writes.
  if (swap[0] === "arithmetic" && (isText(node.left) || isText(node.right))) return [];
  return [fault(swap[0], nodeEdit(file, node.operatorToken, swap[1]))];
};

function isNot(node: ts.Node): node is ts.PrefixUnaryExpression {
  return ts.isPrefixUnaryExpression(node) && node.operator === K.ExclamationToken;
}

function conditionOf(node: ts.Node): ts.Expression | undefined {
  if (ts.isIfStatement(node) || ts.isWhileStatement(node)) return node.expression;
  return ts.isConditionalExpression(node) ? node.condition : undefined;
}

/** Drops a "!" where no redundant parentheses are left behind. */
const droppedNot: Finder = (file, node) => {
  if (!isNot(node)) return [];
  const { operand } = node;
  if (!ts.isParenthesizedExpression(operand)) return [fault("negation", nodeEdit(file, node, operand.getText(file)))];
  if (conditionOf(node.parent) !== node) return [];
  return [fault("negation", nodeEdit(file, node, operand.expression.getText(file)))];
};

function isSimple(node: ts.Expression): boolean {
  return (
    ts.isIdentifier(node) ||
    ts.isPropertyAccessExpression(node) ||
    ts.isElementAccessExpression(node) ||
    ts.isCallExpression(node)
  );
}

const negatedCondition: Finder = (file, node) => {
  const condition = conditionOf(node);
  if (condition === undefined) return [];
  if (ts.isBinaryExpression(condition)) {
    const opposite = OPPOSITES.get(condition.operatorToken.kind);
    return opposite === undefined ? [] : [fault("negation", nodeEdit(file, condition.operatorToken, opposite))];
  }
  const text = condition.getText(file);
  if (!isSimple(condition) || text.startsWith("(")) return [];
  return [fault("negation", nodeEdit(file, condition, `!${text}`))];
};

interface MethodCall {
  readonly target: ts.PropertyAccessExpression;
  readonly name: string;
  readonly args: ts.NodeArray<ts.Expression>;
}

function methodCall(node: ts.Node): MethodCall | undefined {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return undefined;
  return { target: node.expression, name: node.expression.name.text, args: node.arguments };
}

/** `.at(-1)` reads one element further from the end, or the first element. */
const indexFault: Finder = (file, node) => {
  const call = methodCall(node);
  const arg = call?.args[0];
  if (call?.name !== "at" || call.args.length !== 1 || arg === undefined) return [];
  if (!ts.isPrefixUnaryExpression(arg) || arg.operator !== K.MinusToken || !ts.isNumericLiteral(arg.operand)) return [];
  const distance = Number(arg.operand.text);
  const others = [`-${distance + 1}`, ...(distance === 1 ? ["0"] : [])];
  return others.map((text) => fault("index", nodeEdit(file, arg, text)));
};

/** With a string pattern, `replace` changes only the first match. */
const replaceFault: Finder = (file, node) => {
  const call = methodCall(node);
  const pattern = call?.args[0];
  if (call?.name !== "replaceAll" || pattern === undefined || !ts.isStringLiteralLike(pattern)) return [];
  return [fault("replace-count", nodeEdit(file, call.target.name, "replace"))];
};

function isModuleLoad(node: ts.CallExpression): boolean {
  if (node.expression.kind === K.ImportKeyword) return true;
  return ts.isIdentifier(node.expression) && node.expression.text === "require";
}

function isArgument(node: ts.Expression): boolean {
  const { parent } = node;
  if (ts.isCallExpression(parent)) return !isModuleLoad(parent) && parent.arguments.includes(node);
  return ts.isNewExpression(parent) && (parent.arguments?.includes(node) ?? false);
}

function changedLiteral(file: ts.SourceFile, node: ts.Node): string | undefined {
  if (ts.isRegularExpressionLiteral(node)) return changeRegex(node.getText(file));
  return ts.isStringLiteral(node) && isArgument(node) ? changeString(node.getText(file)) : undefined;
}

const literalFault: Finder = (file, node) => {
  const text = changedLiteral(file, node);
  return text === undefined ? [] : [fault("literal", nodeEdit(file, node, text))];
};

/** The span to delete so that argument `index` goes away with its comma. */
function argumentSpan(file: ts.SourceFile, args: ts.NodeArray<ts.Expression>, index: number): Edit {
  const arg = args[index] as ts.Expression;
  const next = args[index + 1];
  const start = next === undefined ? (args[index - 1] as ts.Expression).getEnd() : arg.getStart(file);
  const end = next === undefined ? arg.getEnd() : next.getStart(file);
  return { start, end, text: "", line: lineOf(file, arg.getStart(file)) };
}

const droppedArgument: Finder = (file, node) => {
  const call = methodCall(node);
  if (call?.name !== "push" || call.args.length < 2) return [];
  return call.args.map((_, index) => fault("dropped-argument", argumentSpan(file, call.args, index)));
};

function branches(node: ts.Node): readonly [ts.Node, ts.Node] | undefined {
  if (ts.isConditionalExpression(node)) return [node.whenTrue, node.whenFalse];
  if (!ts.isIfStatement(node) || node.elseStatement === undefined) return undefined;
  return ts.isIfStatement(node.elseStatement) ? undefined : [node.thenStatement, node.elseStatement];
}

const swappedBranches: Finder = (file, node) => {
  const pair = branches(node);
  if (pair === undefined) return [];
  const [first, second] = pair;
  const one = first.getText(file);
  const two = second.getText(file);
  if (one === two) return [];
  const between = file.text.slice(first.getEnd(), second.getStart(file));
  const change = spanEdit(file, first.getStart(file), second.getEnd(), `${two}${between}${one}`);
  return [fault("swapped-branches", change)];
};

const optionalFault: Finder = (file, node) => {
  const isAccess = ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node) || ts.isCallExpression(node);
  if (!isAccess || node.questionDotToken === undefined) return [];
  const text = ts.isPropertyAccessExpression(node) ? "." : "";
  return [fault("fallback", nodeEdit(file, node.questionDotToken, text))];
};

function otherFallback(file: ts.SourceFile, value: ts.Expression): string | undefined {
  if (ts.isNumericLiteral(value)) return String(Number(value.text) + 1);
  if (value.kind === K.TrueKeyword) return "false";
  if (value.kind === K.FalseKeyword) return "true";
  return ts.isStringLiteral(value) ? changeString(value.getText(file)) : undefined;
}

const nullishFault: Finder = (file, node) => {
  if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== K.QuestionQuestionToken) return [];
  const swapped = fault("fallback", nodeEdit(file, node.operatorToken, "||"));
  const other = otherFallback(file, node.right);
  return other === undefined ? [swapped] : [swapped, fault("fallback", nodeEdit(file, node.right, other))];
};

/** The list a loop walks, also through `list.entries()`. */
function walkedList(node: ts.Expression): ts.Expression | undefined {
  const call = methodCall(node);
  const list = call?.name === "entries" && call.args.length === 0 ? call.target.expression : node;
  return ts.isIdentifier(list) || ts.isPropertyAccessExpression(list) ? list : undefined;
}

const iterationFault: Finder = (file, node) => {
  if (!ts.isForOfStatement(node) || node.awaitModifier !== undefined) return [];
  const list = walkedList(node.expression);
  if (list === undefined) return [];
  return [fault("boundary", nodeEdit(file, list, `${list.getText(file)}.slice(1)`))];
};

const startFault: Finder = (file, node) => {
  if (!ts.isForStatement(node) || node.initializer === undefined) return [];
  if (!ts.isVariableDeclarationList(node.initializer)) return [];
  return node.initializer.declarations.flatMap(({ initializer }) =>
    initializer !== undefined && ts.isNumericLiteral(initializer) && initializer.text === "0"
      ? [fault("boundary", nodeEdit(file, initializer, "1"))]
      : [],
  );
};

function isRemovable(node: ts.Node): node is ts.Statement {
  return (
    ts.isExpressionStatement(node) ||
    ts.isReturnStatement(node) ||
    ts.isThrowStatement(node) ||
    ts.isBreakStatement(node) ||
    ts.isContinueStatement(node)
  );
}

function siblings(node: ts.Node): number {
  const { parent } = node;
  const isList = ts.isBlock(parent) || ts.isSourceFile(parent) || ts.isCaseOrDefaultClause(parent);
  return isList ? parent.statements.length : 0;
}

/** The whole lines of a statement, or undefined when it shares a line with other code. */
function wholeLines(file: ts.SourceFile, node: ts.Statement): { start: number; end: number } | undefined {
  const { text } = file;
  const start = text.lastIndexOf("\n", node.getStart(file) - 1) + 1;
  const newline = text.indexOf("\n", node.getEnd());
  const lineEnd = newline === -1 ? text.length : newline;
  const before = text.slice(start, node.getStart(file)).trim();
  const after = text.slice(node.getEnd(), lineEnd).trim();
  if (before !== "" || (after !== "" && !after.startsWith("//"))) return undefined;
  if (newline !== -1) return { start, end: newline + 1 };
  return { start: Math.max(0, start - 1), end: text.length };
}

const removalFault: Finder = (file, node) => {
  if (!isRemovable(node) || siblings(node) < 2) return [];
  // A comment above the statement would be left describing nothing.
  if (ts.getLeadingCommentRanges(file.text, node.getFullStart()) !== undefined) return [];
  const span = wholeLines(file, node);
  if (span === undefined) return [];
  return [{ type: "statement-removal", ...span, text: "", line: lineOf(file, node.getStart(file)) }];
};

const FINDERS: readonly Finder[] = [
  operatorFault,
  droppedNot,
  negatedCondition,
  indexFault,
  replaceFault,
  literalFault,
  droppedArgument,
  swappedBranches,
  optionalFault,
  nullishFault,
  iterationFault,
  startFault,
  removalFault,
];

export function findFaults(source: string, lines: ReadonlySet<number>, fileName: string): Fault[] {
  const file = parse(source, fileName);
  const faults: Fault[] = [];
  walk(file, (node) => {
    for (const find of FINDERS) faults.push(...find(file, node));
  });
  return faults.filter((found) => lines.has(found.line));
}
