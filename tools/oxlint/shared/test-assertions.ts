/**
 * What a test asserts, for the rules that judge assertions.
 *
 * An assertion is read from its callee: `expect(subject).matcher(...)` with any
 * modifiers, a member of `assert`, or a helper from `@effect/vitest/utils`,
 * `node:assert`, or `chai`. A helper the file cannot show is told by its name
 * (`assertClosed`, `expectInvoice`) or by a rule's `additionalAssertFunctionNames`.
 */
import { childNodesAt, isAstNode } from "./effect-rules/_ast-children.ts";
import { type TestRunnerCall, isCallback, memberName, runner } from "./landmines-syntax.ts";
import { resolveVariable } from "./scope.ts";

import type { ESTree, SourceCode } from "@oxlint/plugins";

type Named = ESTree.Node & { readonly name: string };

/** One assertion call: what it checks, the matcher or `assert` method, and what it compares with. */
export interface Assertion {
  readonly api: "expect" | "assert";
  readonly node: ESTree.CallExpression;
  readonly subject: ESTree.Node | undefined;
  /** `not`, `resolves` and `rejects`, in source order. */
  readonly modifiers: ReadonlyArray<string>;
  /** The matcher or `assert` method. A direct `assert(value)` reads as `ok`. */
  readonly method: string;
  readonly expected: ReadonlyArray<ESTree.Node>;
}

/** A primitive a literal spells. */
export interface StaticValue {
  readonly value: string | number | bigint | boolean | null | undefined;
}

/** What the walk of a test found. `named` helpers are told by name alone. */
export interface TestEvidence {
  readonly assertions: ReadonlyArray<Assertion>;
  readonly named: boolean;
  /** `expect.assertions(n)` or `expect.hasAssertions()`. */
  readonly counted: boolean;
  /** A `throw`, or an imported `verifyX`, `checkX`, `ensureX`, or `validateX`, that may be a hand-written check. */
  readonly possible: boolean;
}

const effectUtils = "@effect/vitest/utils";
const expectModules: ReadonlySet<string> = new Set(["vitest", "@effect/vitest", "chai", "bun:test"]);
const assertModules: ReadonlySet<string> = new Set([
  "assert",
  "assert/strict",
  "node:assert",
  "node:assert/strict",
]);

const modifierNames: ReadonlySet<string> = new Set(["not", "resolves", "rejects"]);
const assertionName = /^(?:assert|expect)(?![a-z])/u;
const equalityHelpers: ReadonlySet<string> = new Set(["strictEqual", "deepStrictEqual"]);
const possibleCheckName = /^(?:verify|check|ensure|validate)(?![a-z])/u;

const isNode = (value: unknown): value is ESTree.Node => isAstNode(value);

/** The direct child nodes of `node`, in visitor-key order. */
export function childNodes(source: SourceCode, node: ESTree.Node): ReadonlyArray<ESTree.Node> {
  const keys: Readonly<Record<string, ReadonlyArray<string>>> = source.visitorKeys;
  return (keys[node.type] ?? []).flatMap((key) => childNodesAt(node, key, isNode));
}

/** Strip parentheses, optional chains, and type-only syntax. */
export function unwrap(node: ESTree.Node): ESTree.Node {
  let current = node;
  while (
    current.type === "ParenthesizedExpression" ||
    current.type === "ChainExpression" ||
    current.type === "TSAsExpression" ||
    current.type === "TSTypeAssertion" ||
    current.type === "TSNonNullExpression" ||
    current.type === "TSSatisfiesExpression"
  ) {
    current = current.expression;
  }
  return current;
}

/** Unwrap `await x` and `yield* x` as well as type-only syntax. */
export function settled(node: ESTree.Node): ESTree.Node {
  const current = unwrap(node);
  if (current.type === "AwaitExpression") {
    return settled(current.argument);
  }
  if (current.type === "YieldExpression" && current.argument) {
    return settled(current.argument);
  }
  return current;
}

/** The initializer of the `const` an identifier names, when this file shows it. */
export function constValue(source: SourceCode, node: ESTree.Node): ESTree.Node | undefined {
  if (node.type !== "Identifier") {
    return undefined;
  }
  const definition = resolveVariable(source, node)?.defs[0]?.node;
  if (
    definition?.type !== "VariableDeclarator" ||
    definition.id.type !== "Identifier" ||
    definition.parent.type !== "VariableDeclaration" ||
    definition.parent.kind !== "const"
  ) {
    return undefined;
  }
  return definition.init ?? undefined;
}

/** Follow `const` names to the value they hold, through waits and type-only syntax. */
export function resolvedValue(source: SourceCode, node: ESTree.Node): ESTree.Node {
  const seen = new Set<ESTree.Node>();
  let current = settled(node);
  while (!seen.has(current)) {
    seen.add(current);
    const value = constValue(source, current);
    if (value === undefined) {
      break;
    }
    current = settled(value);
  }
  return current;
}

/** Whether `node` is the global `name`: written so, and bound nowhere in the file. */
export function isGlobalName(source: SourceCode, node: ESTree.Node, name: string): boolean {
  if (node.type !== "Identifier" || node.name !== name) {
    return false;
  }
  return (resolveVariable(source, node)?.defs.length ?? 0) === 0;
}

/** The primitive a node spells: a literal, a signed number, a template with no substitution, or `undefined`. */
export function staticValue(source: SourceCode, node: ESTree.Node): StaticValue | undefined {
  const current = unwrap(node);
  if (current.type === "Literal") {
    const { value } = current;
    return "regex" in current || (typeof value === "object" && value !== null)
      ? undefined
      : { value };
  }
  if (current.type === "TemplateLiteral" && current.expressions.length === 0) {
    return { value: current.quasis[0]?.value.cooked ?? undefined };
  }
  if (current.type === "UnaryExpression" && (current.operator === "-" || current.operator === "+")) {
    const operand = staticValue(source, current.argument);
    if (typeof operand?.value === "number") {
      return { value: current.operator === "-" ? -operand.value : operand.value };
    }
    return typeof operand?.value === "bigint" && current.operator === "-"
      ? { value: -operand.value }
      : undefined;
  }
  return isGlobalName(source, current, "undefined") ? { value: undefined } : undefined;
}

/** The names of `a.b.c`, or undefined when a part is not static. */
export function dottedPath(node: ESTree.Node): ReadonlyArray<string> | undefined {
  const current = unwrap(node);
  if (current.type === "Identifier") {
    return [current.name];
  }
  if (current.type !== "MemberExpression") {
    return undefined;
  }
  const object = dottedPath(current.object);
  const name = memberName(current);
  return object === undefined || name === undefined ? undefined : [...object, name];
}

/** The names a chain reads, through its calls: `story(x).send(y).emitted` is `story.send.emitted`. */
function chainPath(node: ESTree.Node): ReadonlyArray<string> {
  const current = unwrap(node);
  if (current.type === "Identifier") {
    return [current.name];
  }
  if (current.type === "CallExpression") {
    return chainPath(current.callee);
  }
  return current.type === "MemberExpression"
    ? [...chainPath(current.object), memberName(current) ?? "[]"]
    : [];
}

function rootIdentifier(node: ESTree.Node): Named | undefined {
  const current = unwrap(node);
  if (current.type === "Identifier") {
    return current;
  }
  return current.type === "MemberExpression" ? rootIdentifier(current.object) : undefined;
}

export interface ModuleMember {
  readonly from: string;
  readonly names: ReadonlyArray<string>;
}

/** The module and export path a dotted name reads. A default import and a namespace import both read as the module. */
export function moduleMember(source: SourceCode, node: ESTree.Node): ModuleMember | undefined {
  const root = rootIdentifier(node);
  const path = dottedPath(node);
  if (root === undefined || path === undefined) {
    return undefined;
  }
  const definition = resolveVariable(source, root)?.defs[0];
  if (definition?.type !== "ImportBinding" || definition.parent?.type !== "ImportDeclaration") {
    return undefined;
  }
  const from = String(definition.parent.source.value);
  const specifier = definition.node;
  if (specifier.type !== "ImportSpecifier") {
    return { from, names: path.slice(1) };
  }
  const { imported } = specifier;
  const name = imported.type === "Identifier" ? imported.name : String(imported.value);
  return { from, names: name === "default" ? path.slice(1) : [name, ...path.slice(1)] };
}

/** The assertion API a callee reads, and the members after it: `expect.soft` is `expect` and `["soft"]`. */
function assertionApi(
  source: SourceCode,
  callee: ESTree.Node,
): { readonly api: "expect" | "assert"; readonly names: ReadonlyArray<string> } | undefined {
  const path = dottedPath(callee);
  const root = rootIdentifier(callee);
  if (path === undefined || root === undefined) {
    return undefined;
  }
  const member = moduleMember(source, callee);
  if (member !== undefined && (assertModules.has(member.from) || member.from === effectUtils)) {
    const names = member.names[0] === "strict" ? member.names.slice(1) : member.names;
    return { api: "assert", names };
  }
  if (member !== undefined && !expectModules.has(member.from)) {
    return undefined;
  }
  if (member === undefined && resolveVariable(source, root)?.defs[0]?.type === "Variable") {
    return undefined;
  }
  // `expect`, `V.expect` from a namespace import, or `t.expect` from the test context.
  const names = member?.names ?? path;
  const at = names.slice(0, 2).findIndex((name) => name === "expect" || name === "assert");
  const api = names[at];
  return api === "expect" || api === "assert" ? { api, names: names.slice(at + 1) } : undefined;
}

/** Read a call as one assertion. `expect(x)` with no matcher is not one. */
export function assertionOf(
  source: SourceCode,
  node: ESTree.CallExpression,
): Assertion | undefined {
  const called = assertionApi(source, node.callee);
  if (called?.api === "assert") {
    const [subject, ...expected] = node.arguments;
    const method = called.names[0] ?? "ok";
    return { api: "assert", node, subject, modifiers: [], method, expected };
  }
  const names: Array<string> = [];
  let current = unwrap(node.callee);
  while (current.type === "MemberExpression") {
    names.unshift(memberName(current) ?? "");
    current = unwrap(current.object);
  }
  const method = names.pop();
  if (current.type !== "CallExpression" || method === undefined) {
    return undefined;
  }
  if (assertionApi(source, current.callee)?.api !== "expect") {
    return undefined;
  }
  return {
    api: "expect",
    node,
    subject: current.arguments[0],
    modifiers: names.filter((name) => modifierNames.has(name)),
    method,
    expected: node.arguments,
  };
}

/** The test function a runner call registers: written in place, wrapped in `Effect.fn`, or named in this file. */
export function testCallback(
  source: SourceCode,
  call: ESTree.CallExpression,
): ESTree.Node | undefined {
  for (const argument of call.arguments.slice(1)) {
    const value = resolvedValue(source, argument);
    if (isCallback(value)) {
      return value;
    }
    if (value.type === "CallExpression" && value.arguments.some((part) => isCallback(part))) {
      return value;
    }
    if (value.type === "Identifier") {
      const definition = resolveVariable(source, value)?.defs[0];
      if (definition?.type === "FunctionName") {
        return definition.node;
      }
    }
  }
  return undefined;
}

/** The runner of one test, or undefined for a suite, a hook, a `layer`, or any other call. */
export function testRunner(
  source: SourceCode,
  call: ESTree.CallExpression,
): TestRunnerCall | undefined {
  const test = runner(source, call);
  if (test === undefined || test.members.includes("layer") || test.members.includes("flakyTest")) {
    return undefined;
  }
  return ["it", "test", "effect", "live", "prop"].includes(test.name) ? test : undefined;
}

/** Read `additionalAssertFunctionNames` from a rule's first option. */
export function readAssertNames(option: unknown): ReadonlyArray<string> {
  if (
    typeof option !== "object" ||
    option === null ||
    !("additionalAssertFunctionNames" in option) ||
    !Array.isArray(option.additionalAssertFunctionNames)
  ) {
    return [];
  }
  return option.additionalAssertFunctionNames.filter(
    (name): name is string => typeof name === "string",
  );
}

/** The options schema of every rule that takes `additionalAssertFunctionNames`. */
export const assertNamesSchema = {
  type: "object",
  properties: {
    additionalAssertFunctionNames: {
      type: "array",
      items: { type: "string", minLength: 1 },
      uniqueItems: true,
    },
  },
  additionalProperties: false,
} as const;

/** Whether `matches` holds for a node under `root`, or under a function or value of this file it names. */
export function mentions(
  source: SourceCode,
  root: ESTree.Node,
  matches: (node: ESTree.Node) => boolean,
): boolean {
  const seen = new Set<ESTree.Node>();
  function visit(node: ESTree.Node): boolean {
    if (seen.has(node)) {
      return false;
    }
    seen.add(node);
    if (matches(node)) {
      return true;
    }
    if (node.type === "Identifier") {
      const definition = resolveVariable(source, node)?.defs[0];
      const value =
        definition?.type === "FunctionName" ? definition.node : constValue(source, node);
      return value !== undefined && visit(value);
    }
    return childNodes(source, node).some(visit);
  }
  return visit(root);
}

/** Match dotted names. `*` stands for any text, as in `vitest/expect-expect`. */
function nameMatcher(patterns: ReadonlyArray<string>): (path: ReadonlyArray<string>) => boolean {
  const compiled = patterns.map(
    (pattern) =>
      new RegExp(
        `^${pattern
          .split("*")
          .map((part) => part.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"))
          .join(".*")}$`,
        "u",
      ),
  );
  return (path) => compiled.some((pattern) => pattern.test(path.join(".")));
}

/** Walk a test, and every function and value of this file it names, for what it asserts. */
export function testEvidence(
  source: SourceCode,
  test: ESTree.Node,
  additionalNames: ReadonlyArray<string>,
): TestEvidence {
  const matchesOption = nameMatcher(additionalNames);
  const seen = new Set<ESTree.Node>();
  const assertions: Array<Assertion> = [];
  let named = false;
  let counted = false;
  let possible = false;

  /** `const story = Story.make(...)`: a function that a listed call builds. */
  function builtByListedCall(node: ESTree.Node): boolean {
    const value = constValue(source, node);
    const built = value === undefined ? undefined : settled(value);
    if (built?.type !== "CallExpression") {
      return false;
    }
    return matchesOption(chainPath(built.callee));
  }

  function readName(node: ESTree.Node): void {
    const path = chainPath(node);
    const last = path.at(-1) ?? "";
    if (matchesOption(path) || assertionName.test(last) || equalityHelpers.has(last)) {
      named = true;
    }
  }

  function readIdentifier(node: Named): void {
    readName(node);
    const definition = resolveVariable(source, node)?.defs[0];
    if (definition?.type === "ImportBinding" && possibleCheckName.test(node.name)) {
      possible = true;
    }
    if (definition?.type === "FunctionName") {
      visit(definition.node);
    }
    if (definition?.type === "Variable" && definition.node.type === "VariableDeclarator") {
      named ||= builtByListedCall(node);
      if (definition.node.init) {
        visit(definition.node.init);
      }
    }
  }

  function readCall(node: ESTree.CallExpression): boolean {
    const api = assertionApi(source, node.callee);
    if (api?.api === "expect" && /^(?:assertions|hasAssertions)$/u.test(api.names[0] ?? "")) {
      counted = true;
      return true;
    }
    const assertion = assertionOf(source, node);
    if (assertion === undefined) {
      return false;
    }
    assertions.push(assertion);
    if (assertion.subject !== undefined) {
      visit(assertion.subject);
    }
    for (const argument of node.arguments) {
      visit(argument);
    }
    return true;
  }

  function visit(node: ESTree.Node): void {
    if (seen.has(node)) {
      return;
    }
    seen.add(node);
    if (node.type === "CallExpression" && readCall(node)) {
      return;
    }
    if (node.type === "ThrowStatement") {
      possible = true;
    }
    if (node.type === "Identifier") {
      readIdentifier(node);
      return;
    }
    if (node.type === "MemberExpression") {
      readName(node);
      visit(node.object);
      if (node.computed) {
        visit(node.property);
      }
      return;
    }
    if (node.type === "Property" && !node.computed) {
      visit(node.value);
      return;
    }
    for (const child of childNodes(source, node)) {
      visit(child);
    }
  }

  visit(test);
  return { assertions, named, counted, possible };
}
