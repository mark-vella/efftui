import { defineRule } from "@oxlint/plugins";

import { hasImport, testModules } from "../shared/landmines-syntax.ts";
import { resolveVariable } from "../shared/scope.ts";
import {
  type Assertion,
  type StaticValue,
  assertionOf,
  constValue,
  dottedPath,
  moduleMember,
  staticValue,
  unwrap,
} from "../shared/test-assertions.ts";

import type { ESTree, SourceCode } from "@oxlint/plugins";

const equalityMethods: ReadonlySet<string> = new Set([
  "assertEquals",
  "deepEqual",
  "deepStrictEqual",
  "equal",
  "strictEqual",
  "toBe",
  "toEqual",
  "toStrictEqual",
]);

/** Matchers that take no expected value, and when each holds for a literal. */
const unaryMethods: ReadonlyMap<string, (value: StaticValue["value"]) => boolean> = new Map([
  ["assertFalse", (value) => value === false],
  ["assertTrue", (value) => value === true],
  ["isDefined", (value) => value !== undefined],
  ["isFalse", (value) => value === false],
  ["isNotNull", (value) => value !== null],
  ["isNull", (value) => value === null],
  ["isOk", Boolean],
  ["isTrue", (value) => value === true],
  ["isUndefined", (value) => value === undefined],
  ["ok", Boolean],
  ["toBeDefined", (value) => value !== undefined],
  ["toBeFalsy", (value) => !value],
  ["toBeNull", (value) => value === null],
  ["toBeTruthy", Boolean],
  ["toBeUndefined", (value) => value === undefined],
]);

/** The literal a `const` of this file holds, through `const` names. */
function constLiteral(source: SourceCode, node: ESTree.Node): StaticValue | undefined {
  const seen = new Set<ESTree.Node>();
  let current: ESTree.Node | undefined = unwrap(node);
  while (current !== undefined && !seen.has(current)) {
    seen.add(current);
    const literal = staticValue(source, current);
    if (literal !== undefined) {
      return literal;
    }
    const value = constValue(source, current);
    current = value === undefined ? undefined : unwrap(value);
  }
  return undefined;
}

/** Whether both sides read one binding, or one export of a namespace import. */
function sameBinding(source: SourceCode, left: ESTree.Node, right: ESTree.Node): boolean {
  const [first, second] = [unwrap(left), unwrap(right)];
  if (first.type === "Identifier" && second.type === "Identifier") {
    return (
      first.name === second.name &&
      resolveVariable(source, first) === resolveVariable(source, second)
    );
  }
  if (first.type !== "MemberExpression" || second.type !== "MemberExpression") {
    return false;
  }
  const path = dottedPath(first);
  const object = unwrap(first.object);
  return (
    path !== undefined &&
    path.join(".") === dottedPath(second)?.join(".") &&
    object.type === "Identifier" &&
    resolveVariable(source, object)?.defs[0]?.node.type === "ImportNamespaceSpecifier" &&
    moduleMember(source, second) !== undefined
  );
}

function isTautology(source: SourceCode, assertion: Assertion): boolean {
  const { subject, method } = assertion;
  if (subject === undefined || subject.type === "SpreadElement" || assertion.modifiers.length > 0) {
    return false;
  }
  const written = staticValue(source, subject);
  const holds = unaryMethods.get(method);
  if (holds !== undefined) {
    return written !== undefined && holds(written.value);
  }
  const [expected] = assertion.expected;
  if (!equalityMethods.has(method) || expected === undefined) {
    return false;
  }
  if (sameBinding(source, subject, expected)) {
    return true;
  }
  // One side is a literal as written. Two constants that agree are a claim about both, so they pass.
  if (written === undefined && staticValue(source, expected) === undefined) {
    return false;
  }
  const [actual, wanted] = [constLiteral(source, subject), constLiteral(source, expected)];
  return actual !== undefined && wanted !== undefined && Object.is(actual.value, wanted.value);
}

/**
 * Disallow an assertion that compares a constant with itself. No change to the code can fail it.
 *
 * Reported: equal primitive literals, one name on both sides, a `const` compared with the literal
 * this file gives it, and a literal under a matcher it always satisfies (`expect(true).toBeTruthy()`).
 *
 * Not reported, on purpose:
 * - an imported constant compared with its literal, since this file does not show the value;
 * - a field of a constant object (`LIMITS.max`), and objects or arrays compared by content, since a
 *   test of an equality function does that;
 * - the same call or getter on both sides (`expect(get()).toBe(get())`), which can test a cache;
 * - two different constants with one value, computed constants (`2 + 3`), and any `not`, `resolves`,
 *   or `rejects`;
 * - a literal that fails its matcher (`assert(false)`), which marks an unreachable branch.
 */
export const noTautologicalAssertionsRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow asserting a constant or literal against itself: `expect(1).toBe(1)`, `expect(LIMIT).toBe(LIMIT)`, or a `const` compared with the literal the same file gives it.",
    },
    messages: {
      tautology:
        "This assertion compares a constant with itself, so it cannot fail. Fix: call the code under test, and assert what it returns.",
    },
  },
  create(context) {
    const source = context.sourceCode;
    if (!hasImport(source, testModules)) {
      return {};
    }
    return {
      CallExpression(node) {
        const assertion = assertionOf(source, node);
        if (assertion !== undefined && isTautology(source, assertion)) {
          context.report({ node, messageId: "tautology" });
        }
      },
    };
  },
});
