import ts from "typescript";
import { capitalize, firstFresh, functionNouns, synonym, usedNames } from "./names.js";
import { lineOf, walk, type Edit } from "./syntax.js";

/** A checker over this one file, to resolve each identifier to its declaration. */
function checkerFor(file: ts.SourceFile): ts.TypeChecker {
  const host: ts.CompilerHost = {
    getSourceFile: (name) => (name === file.fileName ? file : undefined),
    getDefaultLibFileName: () => "lib.d.ts",
    writeFile: () => undefined,
    getCurrentDirectory: () => "",
    getCanonicalFileName: (name) => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    fileExists: (name) => name === file.fileName,
    readFile: () => undefined,
  };
  const options: ts.CompilerOptions = {
    noLib: true,
    noResolve: true,
    allowJs: true,
    jsx: ts.JsxEmit.Preserve,
    target: ts.ScriptTarget.Latest,
  };
  return ts.createProgram([file.fileName], options, host).getTypeChecker();
}

type Declaration = (ts.VariableDeclaration | ts.ParameterDeclaration | ts.BindingElement) & { name: ts.Identifier };

function isLocalKind(node: ts.Node): boolean {
  if (ts.isParameter(node)) return ts.getModifiers(node) === undefined && "body" in node.parent;
  if (ts.isBindingElement(node)) return ts.isArrayBindingPattern(node.parent);
  if (!ts.isVariableDeclaration(node)) return false;
  return (ts.getCombinedNodeFlags(node) & ts.NodeFlags.BlockScoped) !== 0 || ts.isCatchClause(node.parent);
}

/** Only names inside a function, which nothing outside the file can see. */
function isLocal(node: ts.Node): node is Declaration {
  if (!isLocalKind(node)) return false;
  const { name } = node as ts.VariableDeclaration;
  return ts.isIdentifier(name) && ts.findAncestor(node.parent, ts.isFunctionLike) !== undefined;
}

function symbolOf(checker: ts.TypeChecker, node: ts.Identifier): ts.Symbol | undefined {
  const { parent } = node;
  if (ts.isShorthandPropertyAssignment(parent)) return checker.getShorthandAssignmentValueSymbol(parent);
  return checker.getSymbolAtLocation(node);
}

/** Positions where renaming would also rename a property, an export or a tag. */
function isShared(node: ts.Identifier): boolean {
  const { parent } = node;
  if (ts.isShorthandPropertyAssignment(parent) || ts.isExportSpecifier(parent)) return true;
  if (ts.isJsxOpeningElement(parent) || ts.isJsxSelfClosingElement(parent)) return parent.tagName === node;
  return ts.isJsxClosingElement(parent);
}

function isMemberName(node: ts.Identifier): boolean {
  const { parent } = node;
  if (ts.isPropertyAccessExpression(parent)) return parent.name === node;
  return ts.isQualifiedName(parent) && parent.right === node;
}

/** Every identifier bound to the declaration, or undefined when one of them cannot be renamed safely. */
function references(file: ts.SourceFile, checker: ts.TypeChecker, target: Declaration): ts.Identifier[] | undefined {
  const symbol = checker.getSymbolAtLocation(target.name);
  const found: ts.Identifier[] = [];
  let safe = symbol !== undefined;
  walk(file, (node) => {
    if (!ts.isIdentifier(node) || node.text !== target.name.text) return;
    const own = symbolOf(checker, node);
    if (own === undefined && !isMemberName(node)) safe = false;
    if (own !== symbol || own === undefined) return;
    if (isShared(node)) safe = false;
    else found.push(node);
  });
  return safe ? found : undefined;
}

function isCallee(node: ts.Identifier): boolean {
  return ts.isCallExpression(node.parent) && node.parent.expression === node;
}

function sourceName(declaration: Declaration): string | undefined {
  const { initializer } = declaration;
  if (initializer === undefined) return undefined;
  let found: string | undefined;
  walk(initializer, (node) => {
    if (ts.isIdentifier(node) && !isMemberName(node) && !isCallee(node) && node.text.length > 2) found ??= node.text;
  });
  return found;
}

function newName(declaration: Declaration, used: ReadonlySet<string>): string | undefined {
  const old = declaration.name.text;
  const compound = (start: string | undefined): string | undefined =>
    start === undefined || old.length < 3 || start.toLowerCase().includes(old.toLowerCase())
      ? undefined
      : `${start}${capitalize(old)}`;
  const noun = functionNouns(declaration.name)[0];
  return firstFresh([synonym(old), compound(sourceName(declaration)), compound(noun)], used);
}

/** One edit from the first use to the last, with every use renamed. */
function renamed(file: ts.SourceFile, uses: readonly ts.Identifier[], name: string, line: number): Edit {
  const spans = uses.map((use) => ({ start: use.getStart(file), end: use.getEnd() }));
  const start = spans[0]?.start ?? 0;
  const end = spans.at(-1)?.end ?? 0;
  let text = "";
  let done = start;
  for (const span of spans) {
    text += `${file.text.slice(done, span.start)}${name}`;
    done = span.end;
  }
  return { start, end, text, line };
}

/** `eval` reads names at run time, and a documented parameter would be left wrong. */
function isOpaque(file: ts.SourceFile, name: string): boolean {
  const escaped = name.replaceAll("$", String.raw`\$`);
  const documented = new RegExp(String.raw`@param\s+(\{[^}]*\}\s+)?\[?${escaped}\b`);
  return /\beval\b/.test(file.text) || documented.test(file.text);
}

/** Renames of locals and parameters that are declared on one of `lines`. */
export function renameEdits(file: ts.SourceFile, lines: ReadonlySet<number>): Edit[] {
  const declarations: Declaration[] = [];
  walk(file, (node) => {
    if (isLocal(node) && lines.has(lineOf(file, node.name.getStart(file)))) declarations.push(node);
  });
  if (declarations.length === 0) return [];
  const checker = checkerFor(file);
  const used = usedNames(file);
  return declarations.flatMap((declaration) => {
    const name = isOpaque(file, declaration.name.text) ? undefined : newName(declaration, used);
    const uses = name === undefined ? undefined : references(file, checker, declaration);
    if (name === undefined || uses === undefined) return [];
    return [renamed(file, uses, name, lineOf(file, declaration.name.getStart(file)))];
  });
}
