import { defineRule } from "@oxlint/plugins";

import { hasImport, isCallback, memberName, testModules } from "../shared/landmines-syntax.ts";
import {
  type Assertion,
  assertNamesSchema,
  mentions,
  readAssertNames,
  resolvedValue,
  staticValue,
  testCallback,
  testEvidence,
  testRunner,
  unwrap,
} from "../shared/test-assertions.ts";

import type { ESTree, SourceCode } from "@oxlint/plugins";

const equalityMatchers: ReadonlySet<string> = new Set(["toBe", "toEqual", "toStrictEqual"]);
const existenceMethods: ReadonlySet<string> = new Set([
  "assertDefined",
  "exists",
  "isDefined",
  "isNotNull",
]);
const inequalityMethods: ReadonlySet<string> = new Set([
  "notDeepEqual",
  "notDeepStrictEqual",
  "notEqual",
  "notStrictEqual",
]);
const truthyMethods: ReadonlySet<string> = new Set(["isOk", "ok"]);
const trueMethods: ReadonlySet<string> = new Set(["assertTrue", "isTrue"]);

/** A query whose result is what the page rendered, so finding it is the assertion. */
const renderQuery =
  /^(?:(?:get|query|find)(?:All)?By(?:Role|LabelText|PlaceholderText|Text|DisplayValue|AltText|Title|TestId)|querySelector|getElementById)$/u;

const booleanPrefixes: ReadonlySet<string> = new Set([
  "are",
  "can",
  "did",
  "does",
  "has",
  "is",
  "should",
  "was",
  "will",
]);
const booleanWords: ReadonlySet<string> = new Set([
  "active",
  "done",
  "empty",
  "equal",
  "equals",
  "every",
  "exists",
  "found",
  "includes",
  "match",
  "matches",
  "ok",
  "open",
  "ready",
  "some",
  "success",
  "test",
  "valid",
  "visible",
  "with",
]);

/** Whether a name reads as a boolean: `isOpen`, `result.ok`, `enabled`. A truthy check on one is a value check. */
function readsAsBoolean(name: string): boolean {
  const words = name.split(/(?=[A-Z])|_/u).map((word) => word.toLowerCase());
  const last = words.at(-1) ?? "";
  return booleanPrefixes.has(words[0] ?? "") || booleanWords.has(last) || last.endsWith("ed");
}

function lastName(node: ESTree.Node): string {
  if (node.type === "Identifier") {
    return node.name;
  }
  return node.type === "MemberExpression" ? (memberName(node) ?? "") : "";
}

function isNullish(source: SourceCode, node: ESTree.Node | undefined): boolean {
  const value = node === undefined ? undefined : staticValue(source, node);
  return value !== undefined && (value.value === null || value.value === undefined);
}

/** `x !== undefined` or `x != null`. */
function comparesWithNullish(source: SourceCode, node: ESTree.Node): boolean {
  const value = unwrap(node);
  return (
    value.type === "BinaryExpression" &&
    (value.operator === "!==" || value.operator === "!=") &&
    (isNullish(source, value.left) || isNullish(source, value.right))
  );
}

/** Whether a truthy check on `subject` shows only that a value is there. A subject that may be a boolean does not. */
function truthyShowsExistence(source: SourceCode, subject: ESTree.Node): boolean {
  if (comparesWithNullish(source, subject)) {
    return true;
  }
  const written = unwrap(subject);
  if (written.type !== "Identifier" && written.type !== "MemberExpression") {
    return false;
  }
  if (readsAsBoolean(lastName(written))) {
    return false;
  }
  const value = resolvedValue(source, written);
  if (value.type === "CallExpression") {
    return !readsAsBoolean(lastName(unwrap(value.callee)));
  }
  return (
    value.type === "Identifier" ||
    value.type === "MemberExpression" ||
    value.type === "NewExpression" ||
    value.type === "ObjectExpression" ||
    value.type === "ArrayExpression"
  );
}

/** Whether a value is there only when something specific held: a render query, a `find` that matched, or an Effect that failed. */
function provesMoreThanExistence(source: SourceCode, subject: ESTree.Node): boolean {
  const value = resolvedValue(source, subject);
  if (value.type !== "CallExpression") {
    return false;
  }
  const name = lastName(unwrap(value.callee));
  return (
    name === "flip" ||
    ((name === "find" || name === "findLast") &&
      value.arguments.some((argument) => isCallback(argument))) ||
    (name === "pipe" && value.arguments.some((step) => lastName(unwrap(step)) === "flip")) ||
    mentions(source, value, (node) => renderQuery.test(lastName(node)))
  );
}

function expectChecksExistence(
  source: SourceCode,
  assertion: Assertion,
  subject: ESTree.Node,
): boolean {
  const { method, modifiers } = assertion;
  if (modifiers.includes("rejects")) {
    return false;
  }
  const [expected] = assertion.expected;
  if (modifiers.includes("not")) {
    return (
      method === "toBeNull" ||
      method === "toBeUndefined" ||
      method === "toBeNullable" ||
      (equalityMatchers.has(method) && expected !== undefined && isNullish(source, expected))
    );
  }
  if (method === "toBeDefined") {
    return true;
  }
  if (method === "toBeTruthy") {
    return truthyShowsExistence(source, subject);
  }
  return (
    equalityMatchers.has(method) &&
    expected !== undefined &&
    staticValue(source, expected)?.value === true &&
    comparesWithNullish(source, subject)
  );
}

function assertChecksExistence(
  source: SourceCode,
  assertion: Assertion,
  subject: ESTree.Node,
): boolean {
  const { method } = assertion;
  const [expected] = assertion.expected;
  return (
    existenceMethods.has(method) ||
    (inequalityMethods.has(method) && expected !== undefined && isNullish(source, expected)) ||
    (truthyMethods.has(method) && truthyShowsExistence(source, subject)) ||
    (trueMethods.has(method) && comparesWithNullish(source, subject))
  );
}

function checksExistence(source: SourceCode, assertion: Assertion): boolean {
  const { subject } = assertion;
  if (subject === undefined || provesMoreThanExistence(source, subject)) {
    return false;
  }
  return assertion.api === "expect"
    ? expectChecksExistence(source, assertion, subject)
    : assertChecksExistence(source, assertion, subject);
}

/**
 * Disallow a test whose every assertion only checks that a value exists. A wrong value passes it.
 *
 * One other assertion anywhere in the test, or in a function of the same file that it calls, is
 * enough to pass. When it is unclear whether a check is one of existence, the test passes.
 *
 * Not reported, on purpose:
 * - a truthy check on something that may be a boolean: a call (`expect(isOpen(shop)).toBeTruthy()`,
 *   `expect(create()).toBeTruthy()`), a comparison, or a name that reads as one (`result.ok`);
 * - a value that is there only when something specific held: a DOM or Testing Library query, also
 *   through a helper of this file, a `find` with a callback, or the error from `Effect.flip`;
 * - a check that a value is absent (`toBeUndefined`, `toBeNull`, `not.toBeDefined`);
 * - an existence matcher on a type or a key (`toBeTypeOf`, `toBeInstanceOf`, `toHaveProperty`),
 *   and `rejects.toBeDefined()`;
 * - a test that throws by hand, or calls a helper named `assertX`, `expectX`, or an imported
 *   `verifyX`, `checkX`, `ensureX`, or `validateX`;
 * - a runner that is not imported in the file, such as Vitest globals or `test.extend`.
 */
export const noExistenceOnlyTestsRule = defineRule({
  meta: {
    type: "problem",
    schema: [assertNamesSchema],
    defaultOptions: [{ additionalAssertFunctionNames: [] }],
    docs: {
      description:
        "Disallow a test whose only assertions are existence checks (`toBeDefined`, `toBeTruthy`, `not.toBeNull`, `not.toBeUndefined`, and the `assert.*` equivalents).",
    },
    messages: {
      existenceOnly:
        "This test only checks that a value exists, so a wrong value passes. Fix: assert the value itself, such as `toEqual(...)`, `toBe(true)`, or `assert.deepStrictEqual(...)`.",
    },
  },
  create(context) {
    const source = context.sourceCode;
    if (!hasImport(source, testModules)) {
      return {};
    }
    const names = readAssertNames(context.options?.[0]);
    return {
      CallExpression(node) {
        const test = testRunner(source, node);
        const callback = test === undefined ? undefined : testCallback(source, node);
        if (callback === undefined) {
          return;
        }
        const evidence = testEvidence(source, callback, names);
        if (evidence.named || evidence.possible || evidence.assertions.length === 0) {
          return;
        }
        if (evidence.assertions.every((assertion) => checksExistence(source, assertion))) {
          context.report({ node: node.callee, messageId: "existenceOnly" });
        }
      },
    };
  },
});
