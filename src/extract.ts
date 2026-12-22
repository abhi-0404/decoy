import ts from "typescript";
import { capitalize, firstFresh, functionNouns, usedNames } from "./names.js";
import { lineOf, walk, type Edit } from "./syntax.js";

const K = ts.SyntaxKind;

const LOGICAL = new Set([K.AmpersandAmpersandToken, K.BarBarToken, K.QuestionQuestionToken]);

function isAssignment(kind: ts.SyntaxKind): boolean {
  return kind >= K.FirstAssignment && kind <= K.LastAssignment;
}

function unwrap(node: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(node) ? unwrap(node.expression) : node;
}

function isConstant(node: ts.Expression): boolean {
  if (ts.isIdentifier(node) || ts.isNumericLiteral(node) || ts.isStringLiteralLike(node)) return true;
  return [K.TrueKeyword, K.FalseKeyword, K.NullKeyword, K.ThisKeyword].includes(node.kind);
}

/** The operands of an expression that has no side effects of its own, or undefined for any other. */
function operands(node: ts.Expression): readonly ts.Expression[] | undefined {
  if (ts.isParenthesizedExpression(node)) return [node.expression];
  if (ts.isPropertyAccessExpression(node)) return ts.isOptionalChain(node) ? undefined : [node.expression];
  if (ts.isElementAccessExpression(node)) {
    return ts.isOptionalChain(node) ? undefined : [node.expression, node.argumentExpression];
  }
  if (ts.isTemplateExpression(node)) return node.templateSpans.map((span) => span.expression);
  if (ts.isPrefixUnaryExpression(node)) {
    return node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken ? undefined : [node.operand];
  }
  if (!ts.isBinaryExpression(node)) return undefined;
  const { kind } = node.operatorToken;
  return isAssignment(kind) || kind === K.CommaToken ? undefined : [node.left, node.right];
}

function isPure(node: ts.Expression): boolean {
  return isConstant(node) || (operands(node)?.every(isPure) ?? false);
}

/** A calculation or a built string is worth a name; a plain read or a logical chain is not. */
function isWorthNaming(node: ts.Expression): boolean {
  const inner = unwrap(node);
  if (ts.isTemplateExpression(inner)) return true;
  return ts.isBinaryExpression(inner) && !LOGICAL.has(inner.operatorToken.kind);
}

function runsOnlySometimes(parent: ts.Node, child: ts.Node): boolean {
  if (ts.isFunctionLike(parent)) return true;
  if (ts.isBinaryExpression(parent)) return LOGICAL.has(parent.operatorToken.kind) && parent.right === child;
  if (ts.isConditionalExpression(parent)) return parent.condition !== child;
  return ts.isExpression(parent) && ts.isOptionalChain(parent) && child !== parent.getChildAt(0);
}

function alwaysRuns(node: ts.Node, statement: ts.Statement): boolean {
  if (node === statement) return true;
  return !runsOnlySometimes(node.parent, node) && alwaysRuns(node.parent, statement);
}

function hasEffect(node: ts.Node): boolean {
  if (ts.isCallLikeExpression(node) || ts.isAwaitExpression(node) || ts.isYieldExpression(node)) return true;
  if (ts.isDeleteExpression(node) || ts.isPostfixUnaryExpression(node)) return true;
  if (ts.isPrefixUnaryExpression(node)) {
    return node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken;
  }
  return ts.isBinaryExpression(node) && isAssignment(node.operatorToken.kind);
}

/** Nothing in the statement that could change a value finishes before `node` starts. */
function runsFirst(file: ts.SourceFile, node: ts.Expression, statement: ts.Statement): boolean {
  const start = node.getStart(file);
  let first = true;
  walk(statement, (other) => {
    if (other.getEnd() <= start && hasEffect(other)) first = false;
  });
  return first;
}

function usesOwnDeclaration(node: ts.Expression, statement: ts.Statement): boolean {
  if (!ts.isVariableStatement(statement)) return false;
  const declared = new Set(statement.declarationList.declarations.map((item) => item.name.getText()));
  let used = false;
  walk(node, (child) => {
    if (ts.isIdentifier(child) && declared.has(child.text)) used = true;
  });
  return used;
}

/** The expression a statement evaluates before anything else, so hoisting all of it is always safe. */
function leading(statement: ts.Statement): ts.Expression | undefined {
  if (ts.isReturnStatement(statement) || ts.isIfStatement(statement)) return statement.expression;
  if (!ts.isForOfStatement(statement) || statement.awaitModifier !== undefined) return undefined;
  return statement.expression;
}

function isComputed(node: ts.Expression): boolean {
  const inner = unwrap(node);
  if (ts.isCallExpression(inner) || ts.isNewExpression(inner) || ts.isAwaitExpression(inner)) return true;
  if (ts.isConditionalExpression(inner) || ts.isTemplateExpression(inner) || ts.isBinaryExpression(inner)) return true;
  return ts.isOptionalChain(inner) || ts.isPrefixUnaryExpression(inner) && inner.operator === K.ExclamationToken;
}

function isMovableSubExpression(file: ts.SourceFile, node: ts.Expression, statement: ts.Statement): boolean {
  if (!isWorthNaming(node) || !isPure(node) || ts.isParenthesizedExpression(node.parent)) return false;
  return alwaysRuns(node, statement) && runsFirst(file, node, statement) && !usesOwnDeclaration(node, statement);
}

function subExpressions(file: ts.SourceFile, statement: ts.Statement): ts.Expression[] {
  const simple =
    ts.isReturnStatement(statement) ||
    ts.isIfStatement(statement) ||
    ts.isVariableStatement(statement) ||
    ts.isExpressionStatement(statement) ||
    ts.isThrowStatement(statement);
  if (!simple) return [];
  const found: ts.Expression[] = [];
  const skipped = leading(statement);
  walk(statement, (node) => {
    // The whole initializer of a declaration already has a name.
    const named = ts.isVariableDeclaration(node.parent) && node.parent.initializer === node;
    if (ts.isExpression(node) && node !== skipped && !named && isMovableSubExpression(file, node, statement)) {
      found.push(node);
    }
  });
  return found;
}

function lastName(node: ts.Expression): string | undefined {
  const inner = unwrap(node);
  if (ts.isIdentifier(inner)) return inner.text;
  if (ts.isPropertyAccessExpression(inner)) return inner.name.text;
  return ts.isCallExpression(inner) ? lastName(inner.expression) : undefined;
}

const COMPARISON_PREFIXES = new Map([
  [K.LessThanToken, "isBelow"],
  [K.LessThanEqualsToken, "isWithin"],
  [K.GreaterThanToken, "exceeds"],
  [K.GreaterThanEqualsToken, "reaches"],
  [K.EqualsEqualsEqualsToken, "matches"],
  [K.ExclamationEqualsEqualsToken, "differsFrom"],
]);

const CALL_QUESTIONS = new Map([
  ["endsWith", "hasSuffix"],
  ["startsWith", "hasPrefix"],
  ["includes", "isIncluded"],
  ["has", "isKnown"],
  ["test", "isMatch"],
]);

const RESULT_WORDS = new Map([
  [K.PlusToken, "sum"],
  [K.MinusToken, "difference"],
  [K.AsteriskToken, "product"],
  [K.SlashToken, "ratio"],
  [K.PercentToken, "remainder"],
]);

function comparisonName(node: ts.BinaryExpression): string | undefined {
  const prefix = COMPARISON_PREFIXES.get(node.operatorToken.kind);
  const other = lastName(node.right) ?? lastName(node.left);
  return prefix === undefined || other === undefined ? undefined : `${prefix}${capitalize(other)}`;
}

function questionName(node: ts.Expression): string | undefined {
  if (ts.isBinaryExpression(node)) return comparisonName(node);
  if (ts.isCallExpression(node)) return CALL_QUESTIONS.get(lastName(node) ?? "");
  if (!ts.isPrefixUnaryExpression(node)) return undefined;
  const subject = lastName(node.operand);
  return subject === undefined ? undefined : `not${capitalize(subject)}`;
}

function valueNames(node: ts.Expression): (string | undefined)[] {
  if (ts.isTemplateExpression(node)) return ["text", "message"];
  if (!ts.isBinaryExpression(node)) return [];
  const isLastIndex = node.operatorToken.kind === K.MinusToken && lastName(node.left) === "length";
  const property = ts.isPropertyAssignment(node.parent) ? node.parent.name.getText() : undefined;
  return [property, isLastIndex ? "lastIndex" : undefined, RESULT_WORDS.get(node.operatorToken.kind), comparisonName(node)];
}

function nameFor(node: ts.Expression, statement: ts.Statement, used: ReadonlySet<string>): string | undefined {
  const inner = unwrap(node);
  const whole = leading(statement) === node;
  if (whole && ts.isIfStatement(statement)) return firstFresh([questionName(inner), "condition"], used);
  if (whole && ts.isForOfStatement(statement)) {
    const item = ts.isVariableDeclarationList(statement.initializer)
      ? statement.initializer.declarations[0]?.name.getText()
      : undefined;
    return firstFresh([lastName(inner), item === undefined ? undefined : `${item}List`], used);
  }
  if (whole) return firstFresh([...functionNouns(statement), "result"], used);
  return firstFresh(valueNames(inner), used);
}

/** `const name = expression;` on the line above, and the name where the expression was. */
function extraction(file: ts.SourceFile, node: ts.Expression, statement: ts.Statement, name: string): Edit[] {
  const start = statement.getStart(file);
  const indent = file.text.slice(file.text.lastIndexOf("\n", start - 1) + 1, start);
  if (indent.trim() !== "") return [];
  const head = file.text.slice(start, node.getStart(file));
  const text = `const ${name} = ${unwrap(node).getText(file)};\n${indent}${head}${name}`;
  return [{ start, end: node.getEnd(), text, line: lineOf(file, node.getStart(file)) }];
}

function statementEdits(file: ts.SourceFile, statement: ts.Statement, used: ReadonlySet<string>): Edit[] {
  const whole = leading(statement);
  const targets = subExpressions(file, statement);
  if (whole !== undefined && isComputed(whole)) targets.push(whole);
  return targets.flatMap((node) => {
    const name = nameFor(node, statement, used);
    return name === undefined ? [] : extraction(file, node, statement, name);
  });
}

/** Moves an expression into a named const where that cannot change the order of anything observable. */
export function extractionEdits(file: ts.SourceFile, lines: ReadonlySet<number>): Edit[] {
  const used = usedNames(file);
  const edits: Edit[] = [];
  walk(file, (node) => {
    if (!ts.isBlock(node) && !ts.isSourceFile(node)) return;
    for (const statement of node.statements) edits.push(...statementEdits(file, statement, used));
  });
  return edits.filter((edit) => lines.has(edit.line));
}
