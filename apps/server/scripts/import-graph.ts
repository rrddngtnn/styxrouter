// Parse without executing project code. One process handles the full graph.
import ts from "typescript";
import { readFileSync } from "node:fs";

const graph: Record<string, [string, boolean][]> = {};
for (const path of JSON.parse(readFileSync(0, "utf8")) as string[]) {
  const file = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest);
  const edges: [string, boolean][] = [];
  const roots = new Map<string, string>();
  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const spec = node.moduleSpecifier;
      const clause = ts.isImportDeclaration(node) ? node.importClause : node;
      const bindings = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : node.exportClause;
      const onlyTypes = bindings && (ts.isNamedImports(bindings) || ts.isNamedExports(bindings)) &&
        bindings.elements.length > 0 && bindings.elements.every(e => e.isTypeOnly) &&
        !(ts.isImportDeclaration(node) && node.importClause?.name);
      if (spec && ts.isStringLiteral(spec)) edges.push([spec.text, !!(clause?.isTypeOnly || onlyTypes)]);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      edges.push([node.argument.literal.text, true]);
    } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer &&
               ts.isStringLiteral(node.initializer) && path === "server/oauth.ts") {
      roots.set(node.name.text, node.initializer.text);
    } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
               (ts.isIdentifier(node.expression) && node.expression.text === "require"))) {
      const arg = node.arguments[0];
      if (arg && ts.isStringLiteralLike(arg)) edges.push([arg.text, false]);
      if (arg && ts.isTemplateExpression(arg) && !arg.head.text && arg.templateSpans.length === 1) {
        const span = arg.templateSpans[0];
        const root = ts.isIdentifier(span.expression) && roots.get(span.expression.text);
        if (root) edges.push([root + span.literal.text, false]);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  graph[path] = edges;
}
process.stdout.write(JSON.stringify(graph));
