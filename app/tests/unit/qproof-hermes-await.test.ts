import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { parse } from '@babel/parser';
import traverse from '@babel/traverse';

/**
 * Hermes (hermesc of React Native 0.85) miscompiles `cond ? { a, b: await c } : null` inside an async function: after the
 * await it continues with a new, empty object. The shared custody proof came out as "{}" that way. Node runs the
 * same line correctly, so no other unit test can catch it; this one keeps the pattern out of the app's source.
 */
const ROOT = join(__dirname, '../..');
const DIRS = ['blue_modules', 'class', 'components', 'hooks', 'navigation', 'screen'];

const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : sources(path);
    return /\.(tsx?|jsx?)$/.test(e.name) ? [path] : [];
  });

function awaitsInConditionalLiterals(code: string, jsx: boolean): number[] {
  const lines: number[] = [];
  const ast = parse(code, { sourceType: 'unambiguous', plugins: jsx ? ['typescript', 'jsx'] : ['typescript'] });
  traverse(ast, {
    AwaitExpression(path) {
      const literal = path.findParent(p => p.isFunction() || p.isObjectExpression() || p.isArrayExpression());
      if (!literal || literal.isFunction()) return;
      const branch = literal.findParent(p => p.isStatement() || p.isFunction() || p.isConditionalExpression() || p.isLogicalExpression());
      if (branch?.isExpression() && !branch.isFunction()) lines.push(path.node.loc?.start.line ?? 0);
    },
  });
  return lines;
}

test('the check finds the pattern', () => {
  expect(awaitsInConditionalLiterals('async () => { x = c ? { a, b: await d() } : null; }', false)).toEqual([1]);
  expect(awaitsInConditionalLiterals('async () => { const b = await d(); x = c ? { a, b } : null; }', false)).toEqual([]);
});

test('no conditional object or array literal in the app contains an await', () => {
  const found = DIRS.flatMap(d => sources(join(ROOT, d))).flatMap(f =>
    awaitsInConditionalLiterals(readFileSync(f, 'utf8'), !f.endsWith('.ts')).map(l => f.slice(ROOT.length + 1) + ':' + l),
  );
  expect(found).toEqual([]);
});
