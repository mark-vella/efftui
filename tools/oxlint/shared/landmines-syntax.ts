import type { ESTree, Scope, SourceCode, Variable } from "@oxlint/plugins";

export interface ImportReference {
  readonly from: string;
  readonly names: readonly string[];
}

export interface TestRunnerCall {
  readonly name: string;
  readonly members: readonly string[];
  readonly live: boolean;
}

export const vitest: readonly string[] = ["vitest", "@effect/vitest"];
export const vitestConfig: readonly string[] = ["vitest/config"];
export const testModules: readonly string[] = [...vitest, "bun:test", "node:test"];

export const hookNames: ReadonlySet<string> = new Set([
  "beforeEach",
  "afterEach",
  "beforeAll",
  "afterAll",
]);

const runnerNames: ReadonlySet<string> = new Set([
  "test",
  "it",
  "describe",
  "suite",
  ...hookNames,
]);

const effectVitestStandaloneRunners: ReadonlySet<string> = new Set([
  "effect",
  "live",
  "prop",
]);

const builders: ReadonlySet<string> = new Set([
  "each",
  "extend",
  "for",
  "layer",
  "runIf",
  "skipIf",
]);

function propertyName(key: ESTree.Node): string | undefined {
  if (key.type === "Identifier") {
    return key.name;
  }
  return key.type === "Literal" && typeof key.value === "string"
    ? key.value
    : undefined;
}

/** Resolve the static property name of a member expression (`a.b` or `a["b"]`). */
export function memberName(node: ESTree.MemberExpression): string | undefined {
  return node.computed && node.property.type !== "Literal"
    ? undefined
    : propertyName(node.property);
}

/** Resolve the static key name of an object property (`{ a: 1 }` or `{ ["a"]: 1 }`). */
export function keyName(node: ESTree.Node): string | undefined {
  if (node.type !== "Property") {
    return undefined;
  }
  return node.computed && node.key.type !== "Literal"
    ? undefined
    : propertyName(node.key);
}

/** Narrow a node to an arrow function or function expression with a body. */
export function isCallback(
  node: ESTree.Node | undefined | null,
): node is
  | ESTree.ArrowFunctionExpression
  | (ESTree.Function & {
      type: "FunctionExpression";
      body: ESTree.FunctionBody;
    }) {
  return (
    node?.type === "ArrowFunctionExpression" ||
    (node?.type === "FunctionExpression" && node.body !== null)
  );
}

function binding(
  source: SourceCode,
  identifier: ESTree.Node,
  name: string,
): Variable | undefined {
  let scope: Scope | null = source.getScope(identifier);
  while (scope !== null) {
    const variable = scope.set.get(name);
    if (variable !== undefined) {
      return variable;
    }
    scope = scope.upper;
  }
  return undefined;
}

function constInitializer(node: ESTree.Node): ESTree.Expression | null | undefined {
  return node.type === "VariableDeclarator" &&
    node.parent.type === "VariableDeclaration" &&
    node.parent.kind === "const"
    ? node.init
    : undefined;
}

/**
 * Resolve an identifier or member expression back to its module import path,
 * including `@effect/vitest`'s `layer(...)((it) => ...)`, `describeWrapped(..., (it) => ...)`,
 * and `const it = makeMethods(...)` bindings.
 */
export function imported(
  source: SourceCode,
  node: ESTree.Node,
): ImportReference | undefined {
  if (node.type === "MemberExpression") {
    const name = memberName(node);
    if (name === undefined) {
      return undefined;
    }
    const ref = imported(source, node.object);
    return ref === undefined ? undefined : { from: ref.from, names: [...ref.names, name] };
  }
  if (node.type !== "Identifier") {
    return undefined;
  }
  const variable = binding(source, node, node.name);
  const definition = variable?.defs[0];
  if (definition === undefined) {
    return undefined;
  }
  if (definition.type === "Variable") {
    const init = constInitializer(definition.node);
    if (
      init?.type === "CallExpression" &&
      matchesImport(imported(source, init.callee), ["@effect/vitest"], "makeMethods")
    ) {
      return { from: "@effect/vitest", names: ["it"] };
    }
    return undefined;
  }
  if (definition.type === "Parameter") {
    const { node: callback } = definition;
    const invocation = callback.parent;
    if (isCallback(callback) && callback.params[0] === definition.name && invocation?.type === "CallExpression") {
      if (invocation.callee.type === "CallExpression") {
        const layer = imported(source, invocation.callee.callee);
        if (
          matchesImport(layer, ["@effect/vitest"], "layer") ||
          matchesImport(layer, ["@effect/vitest"], "it.layer")
        ) {
          return { from: "@effect/vitest", names: ["it"] };
        }
      }
      if (matchesImport(imported(source, invocation.callee), ["@effect/vitest"], "describeWrapped")) {
        return { from: "@effect/vitest", names: ["it"] };
      }
    }
    return undefined;
  }
  const declaration = definition.parent;
  if (
    definition.type !== "ImportBinding" ||
    declaration?.type !== "ImportDeclaration" ||
    declaration.importKind === "type"
  ) {
    return undefined;
  }
  const specifier = definition.node;
  if (specifier.type === "ImportSpecifier" && specifier.importKind !== "type") {
    const name = propertyName(specifier.imported);
    return name === undefined
      ? undefined
      : { from: declaration.source.value, names: [name] };
  }
  if (specifier.type === "ImportNamespaceSpecifier") {
    return { from: declaration.source.value, names: [] };
  }
  return undefined;
}

/** Check whether a resolved import matches one of `from` and dotted export path `name`. */
export function matchesImport(
  ref: ImportReference | undefined,
  from: readonly string[],
  name: string,
): boolean {
  return ref !== undefined && from.includes(ref.from) && ref.names.join(".") === name;
}

function runnerCallee(node: ESTree.Node): ESTree.Node {
  if (node.type === "TaggedTemplateExpression") {
    return runnerCallee(node.tag);
  }
  if (node.type === "CallExpression") {
    return runnerCallee(node.callee);
  }
  return node;
}

/** Recognize a test, suite, or lifecycle hook invocation from a supported test runner import. */
export function runner(
  source: SourceCode,
  call: ESTree.CallExpression,
): TestRunnerCall | undefined {
  const callee = runnerCallee(call.callee);
  const last = callee.type === "MemberExpression" ? memberName(callee) : undefined;
  if (call.callee === callee && last !== undefined && builders.has(last)) {
    return undefined;
  }
  const ref = imported(source, callee);
  if (ref === undefined) {
    return undefined;
  }
  const [name, ...members] = ref.names;
  if (name === undefined) {
    return undefined;
  }
  if (ref.from === "@effect/vitest" && effectVitestStandaloneRunners.has(name)) {
    return {
      name,
      members,
      live: name === "live" || members.includes("live"),
    };
  }
  if (!runnerNames.has(name)) {
    return undefined;
  }
  if (
    vitest.includes(ref.from) ||
    ref.from === "bun:test" ||
    ref.from === "node:test"
  ) {
    return {
      name,
      members,
      live: ref.from === "@effect/vitest" && members.includes("live"),
    };
  }
  return undefined;
}

/** Fast top-level check for whether a file has a value import from any of `modules`. */
export function hasImport(source: SourceCode, modules: readonly string[]): boolean {
  return source.ast.body.some(
    (node) =>
      node.type === "ImportDeclaration" &&
      node.importKind !== "type" &&
      modules.includes(node.source.value),
  );
}

/** Match an Effect static method imported from `effect/Effect` or `effect`. */
export function effectMethod(
  source: SourceCode,
  node: ESTree.Node,
  name: string,
): boolean {
  const ref = imported(source, node);
  return (
    matchesImport(ref, ["effect/Effect"], name) ||
    matchesImport(ref, ["effect"], `Effect.${name}`)
  );
}

/** Match a Layer static method imported from `effect/Layer` or `effect`. */
export function layerMethod(
  source: SourceCode,
  node: ESTree.Node,
  name: string,
): boolean {
  const ref = imported(source, node);
  return (
    matchesImport(ref, ["effect/Layer"], name) ||
    matchesImport(ref, ["effect"], `Layer.${name}`)
  );
}

/** Format an AST expression concisely for diagnostic labels. */
export function expressionLabel(source: SourceCode, node: ESTree.Node): string {
  if (
    node.type === "Literal" &&
    (typeof node.value === "string" || typeof node.value === "number")
  ) {
    return String(node.value);
  }
  return source
    .getTokens(node)
    .map((token) => source.getText(token))
    .join(" ");
}

/** Follow local `const` initializers and unwrap TypeScript assertion/parenthesis wrappers. */
export function inlineValue(
  source: SourceCode,
  node: ESTree.Node | undefined,
): ESTree.Node | undefined {
  let current = node;
  const seen = new Set<ESTree.Node>();
  while (current !== undefined && !seen.has(current)) {
    seen.add(current);
    if (current.type === "Identifier") {
      const definition = binding(source, current, current.name)?.defs[0];
      if (
        definition?.node.type === "VariableDeclarator" &&
        definition.node.id.type === "Identifier"
      ) {
        const init = constInitializer(definition.node);
        if (init !== null && init !== undefined) {
          current = init;
          continue;
        }
      }
      break;
    }
    if (
      current.type === "TSAsExpression" ||
      current.type === "TSSatisfiesExpression" ||
      current.type === "ParenthesizedExpression"
    ) {
      current = current.expression;
      continue;
    }
    break;
  }
  return current;
}

/** Collect the enclosing suite and test titles for a test call expression. */
export function testOwner(source: SourceCode, call: ESTree.CallExpression): string[] {
  const owners: string[] = [];
  let current: ESTree.Node | null = call;
  while (current !== null) {
    if (current.type === "CallExpression") {
      const title = current.arguments[0];
      const test = runner(source, current);
      if (
        title !== undefined &&
        test !== undefined &&
        (current === call ||
          test.name === "describe" ||
          test.name === "suite" ||
          test.members.includes("layer")) &&
        !isCallback(title)
      ) {
        owners.unshift(expressionLabel(source, title));
      }
    }
    current = current.parent;
  }
  return owners;
}

/** Extract returned expressions from a callback or return the expression itself. */
export function returnExpressions(node: ESTree.Node | undefined): ESTree.Node[] {
  if (node === undefined) {
    return [];
  }
  if (!isCallback(node)) {
    return [node];
  }
  if (node.body.type !== "BlockStatement") {
    return [node.body];
  }
  return node.body.body.flatMap((statement) =>
    statement.type === "ReturnStatement" && statement.argument !== null
      ? [statement.argument]
      : [],
  );
}
