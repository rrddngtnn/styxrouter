import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

test('page toasts and button labels do not bypass translation', () => {
  const pages = join(import.meta.dir, '../src/pages');
  const violations: string[] = [];
  for (const path of new Bun.Glob('**/*.tsx').scanSync(pages)) {
    const file = ts.createSourceFile(path, readFileSync(join(pages, path), 'utf8'), ts.ScriptTarget.Latest, true);
    function check(node: ts.Node | undefined) {
      if (!node) return;
      if (ts.isConditionalExpression(node)) {
        check(node.whenTrue);
        check(node.whenFalse);
      } else if (ts.isJsxExpression(node)) check(node.expression);
      else if (ts.isJsxElement(node) || ts.isJsxFragment(node)) node.children.forEach(check);
      else if (ts.isTemplateExpression(node)) {
        check(node.head);
        node.templateSpans.forEach(span => check(span.literal));
      } else if ((ts.isJsxText(node) || ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) && /[a-z]/i.test(node.text)) {
        const { line } = file.getLineAndCharacterOfPosition(node.getStart());
        violations.push(`${path}:${line + 1} ${node.getText().trim()}`);
      }
    }
    function visit(node: ts.Node) {
      if (ts.isCallExpression(node) && node.expression.getText().startsWith('toast.')) check(node.arguments[0]);
      if (ts.isJsxElement(node) && node.openingElement.tagName.getText() === 'button') check(node);
      ts.forEachChild(node, visit);
    }
    visit(file);
  }
  expect(violations).toEqual([]);
});
