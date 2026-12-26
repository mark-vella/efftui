import { defineRule } from "@oxlint/plugins";

import { resolveVariable } from "../shared/scope.ts";
import { hasImport, memberName, testModules } from "../shared/landmines-syntax.ts";
import {
  assertionOf,
  constValue,
  dottedPath,
  isGlobalName,
  moduleMember,
  settled,
  staticValue,
  unwrap,
} from "../shared/test-assertions.ts";

import type { ESTree, SourceCode, Variable } from "@oxlint/plugins";

const nodeFs: ReadonlySet<string> = new Set(["fs", "fs/promises", "node:fs", "node:fs/promises"]);
const nodeReads: ReadonlySet<string> = new Set([
  "promises.readFile",
  "readFile",
  "readFileSync",
]);

const sourceFile = /\.[cm]?[jt]sx?$/u;
/** Output of a tool, by its file name. */
const generatedFile = /\.(?:gen|generated|d)\.[cm]?[jt]sx?$/u;
/** Directories that hold test data or a tool's output, not the code under test. */
const dataDirectory =
  /^(?:_*(?:fixtures?|testdata|test-data|samples?|examples?|goldens?|expected|snapshots?|generated)_*|\.?(?:dist|build|out|output|coverage|tmp|temp|node_modules))$/iu;

/** String methods whose result still speaks about the text. */
const textMethods: ReadonlySet<string> = new Set([
  "at",
  "endsWith",
  "includes",
  "indexOf",
  "lastIndexOf",
  "match",
  "matchAll",
  "replace",
  "replaceAll",
  "search",
  "slice",
  "split",
  "startsWith",
  "substring",
  "toLowerCase",
  "toString",
  "toUpperCase",
  "trim",
]);

/** Pipeline steps that leave the text a read returns unchanged. */
const neutralSteps: ReadonlySet<string> = new Set(["orDie", "provide", "provideService", "scoped"]);

const pathBuilders: ReadonlySet<string> = new Set([
  "fileURLToPath",
  "fromFileUrl",
  "join",
  "normalize",
  "resolve",
]);

interface StaticPath {
  readonly text: string;
  /** Starts at this module or the working directory, not at a bare relative string. */
  readonly anchored: boolean;
  /** The string literals and `const` names that spell the path. */
  readonly literals: ReadonlyArray<ESTree.Node>;
  readonly variables: ReadonlyArray<Variable>;
}

interface SourceRead {
  readonly call: ESTree.CallExpression;
  readonly path: StaticPath;
}

const anchor: StaticPath = { text: ".", anchored: true, literals: [], variables: [] };

function joinPaths(
  parts: ReadonlyArray<StaticPath | undefined>,
  separator: string,
): StaticPath | undefined {
  const known = parts.filter((part) => part !== undefined);
  if (known.length === 0 || known.length !== parts.length) {
    return undefined;
  }
  return {
    text: known.map((part) => part.text).join(separator),
    anchored: known.some((part) => part.anchored),
    literals: known.flatMap((part) => part.literals),
    variables: known.flatMap((part) => part.variables),
  };
}

/** The path an expression spells, when every part of it is fixed in this file. */
function staticPath(
  source: SourceCode,
  node: ESTree.Node,
  seen: ReadonlySet<ESTree.Node> = new Set(),
): StaticPath | undefined {
  const current = settled(node);
  if (seen.has(current)) {
    return undefined;
  }
  const next = new Set([...seen, current]);
  const read = (part: ESTree.Node) => staticPath(source, part, next);
  const literal = staticValue(source, current);
  if (typeof literal?.value === "string") {
    return { text: literal.value, anchored: false, literals: [current], variables: [] };
  }
  if (
    current.type === "MemberExpression" &&
    unwrap(current.object).type === "MetaProperty" &&
    ["dir", "dirname", "filename", "url"].includes(memberName(current) ?? "")
  ) {
    return anchor;
  }
  if (current.type === "Identifier") {
    if (isGlobalName(source, current, "__dirname")) {
      return anchor;
    }
    const value = constValue(source, current);
    const path = value === undefined ? undefined : read(value);
    const variable = resolveVariable(source, current);
    if (path === undefined || variable === null) {
      return undefined;
    }
    return sourceFile.test(path.text)
      ? { ...path, variables: [...path.variables, variable] }
      : path;
  }
  if (current.type === "BinaryExpression" && current.operator === "+") {
    return joinPaths([read(current.left), read(current.right)], "");
  }
  if (current.type === "TemplateLiteral") {
    const parts = current.quasis.flatMap((quasi, index) => {
      const text: StaticPath = {
        text: quasi.value.cooked ?? "",
        anchored: false,
        literals: [],
        variables: [],
      };
      const expression = current.expressions[index];
      return expression === undefined ? [text] : [text, read(expression)];
    });
    return joinPaths(parts, "");
  }
  if (current.type === "NewExpression" && isGlobalName(source, current.callee, "URL")) {
    return joinPaths(current.arguments.map(read).toReversed(), "/");
  }
  if (current.type !== "CallExpression") {
    return undefined;
  }
  const callee = dottedPath(current.callee);
  if (callee?.join(".") === "process.cwd") {
    return anchor;
  }
  return pathBuilders.has(callee?.at(-1) ?? "")
    ? joinPaths(current.arguments.map(read), "/")
    : undefined;
}

function isSourcePath(path: StaticPath): boolean {
  return (
    sourceFile.test(path.text) &&
    !generatedFile.test(path.text) &&
    !path.text.split(/[/\\]/u).some((part) => dataDirectory.test(part))
  );
}

/** Whether a call reads a file's text, and through which API. */
function readKind(source: SourceCode, call: ESTree.CallExpression): "node" | "effect" | undefined {
  const member = moduleMember(source, call.callee);
  if (member !== undefined) {
    return nodeFs.has(member.from) && nodeReads.has(member.names.join(".")) ? "node" : undefined;
  }
  const callee = unwrap(call.callee);
  return callee.type === "MemberExpression" && memberName(callee) === "readFileString"
    ? "effect"
    : undefined;
}

/** Whether `node` sits inside an argument of a file read. */
function isInsideRead(source: SourceCode, node: ESTree.Node): boolean {
  let current: ESTree.Node | null = node.parent;
  while (current !== null) {
    if (current.type === "CallExpression" && readKind(source, current) !== undefined) {
      return true;
    }
    current = current.parent;
  }
  return false;
}

/**
 * Disallow asserting on the text of a source file. Such a test fails on a rename and passes on a
 * bug, because it checks how the code is written and not what it does.
 *
 * Reported: an `expect` or `assert.*` whose subject is the text of a `.ts` or `.js` family file, or
 * a string method or regex test on that text. The read is `readFile` or `readFileSync` from
 * `node:fs`, or `readFileString` from Effect's `FileSystem`. This file must spell out the whole
 * path, from this module, the working directory, or a relative string. For `readFileString`, a
 * plain relative string counts only when the file imports an `@effect/platform-*` package, since
 * the file system may otherwise be a fake one.
 *
 * Not reported, on purpose:
 * - a path with an unknown part, such as a temporary directory the code under test wrote to, or a
 *   loop over a directory listing;
 * - a path under a fixture, snapshot, example, generated, or build directory, and `*.gen.*`,
 *   `*.generated.*`, or `*.d.ts` files;
 * - a path that the file also uses outside a read, since that code may write the file;
 * - text passed to a function first (`parse(text)`, `lint(text)`), and text used as the expected
 *   value of an assertion;
 * - other files (`.json`, `.md`, `.css`, `.sql`), `?raw` imports, `Bun.file`, `child_process`, text
 *   kept in a `let` or read by a local helper, and bytes decoded by hand.
 */
export const noSourceTextAssertionsRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow tests that read a source file through `node:fs` or Effect's `FileSystem` and assert on its text.",
    },
    messages: {
      sourceText:
        "This test asserts on the text of a source file, so it checks how the code is written and not what it does. Fix: import the code, run it, and assert the result. For a ban on a code pattern, add a lint rule.",
    },
  },
  create(context) {
    const source = context.sourceCode;
    if (!hasImport(source, testModules)) {
      return {};
    }
    const hasPlatform = source.ast.body.some(
      (node) =>
        node.type === "ImportDeclaration" &&
        String(node.source.value).startsWith("@effect/platform-"),
    );
    const candidates: Array<{ readonly node: ESTree.Node; readonly read: SourceRead }> = [];
    /** String literals outside a read or an import, by value. */
    const otherTexts = new Set<string>();

    function sourceRead(
      node: ESTree.Node,
      seen: ReadonlySet<ESTree.Node> = new Set(),
    ): SourceRead | undefined {
      const current = settled(node);
      if (seen.has(current)) {
        return undefined;
      }
      const next = new Set([...seen, current]);
      const follow = (part: ESTree.Node | undefined) =>
        part === undefined ? undefined : sourceRead(part, next);
      if (current.type === "Identifier") {
        return follow(constValue(source, current));
      }
      if (current.type === "UnaryExpression") {
        return follow(current.argument);
      }
      if (current.type === "BinaryExpression" || current.type === "LogicalExpression") {
        return follow(current.left) ?? follow(current.right);
      }
      if (current.type === "MemberExpression") {
        return current.computed || memberName(current) === "length"
          ? follow(current.object)
          : undefined;
      }
      if (current.type !== "CallExpression") {
        return undefined;
      }
      const kind = readKind(source, current);
      const [argument] = current.arguments;
      if (kind !== undefined && argument !== undefined) {
        const path = staticPath(source, argument);
        const known = path?.anchored === true || kind === "node" || hasPlatform;
        return path !== undefined && known && isSourcePath(path)
          ? { call: current, path }
          : undefined;
      }
      const callee = unwrap(current.callee);
      if (callee.type !== "MemberExpression") {
        return undefined;
      }
      const method = memberName(callee) ?? "";
      if (method === "test" || method === "exec") {
        return follow(argument);
      }
      if (method === "pipe") {
        const neutral = current.arguments.every((step) => {
          const called = step.type === "CallExpression" ? step.callee : step;
          return neutralSteps.has(dottedPath(called)?.at(-1) ?? "");
        });
        return neutral ? follow(callee.object) : undefined;
      }
      return textMethods.has(method) ? follow(callee.object) : undefined;
    }

    /** Whether the file also uses the path where it does not read it, so the test may write it. */
    function isUsedElsewhere({ path }: SourceRead): boolean {
      return (
        path.literals.some((literal) => {
          const text = staticValue(source, literal)?.value;
          return typeof text === "string" && sourceFile.test(text) && otherTexts.has(text);
        }) ||
        path.variables.some((variable) =>
          variable.references.some(({ identifier, init }) => {
            const parent = identifier.parent;
            return init !== true && !isInsideRead(source, identifier) && parent?.type !== "VariableDeclarator";
          }),
        )
      );
    }

    return {
      Literal(node) {
        if (typeof node.value !== "string" || !sourceFile.test(node.value)) {
          return;
        }
        let owner: ESTree.Node | null = node.parent;
        while (
          owner !== null &&
          (owner.type === "CallExpression" || owner.type === "NewExpression") &&
          readKindOrPath(owner)
        ) {
          owner = owner.parent;
        }
        const isPath =
          isInsideRead(source, node) ||
          owner?.type === "VariableDeclarator" ||
          owner?.type === "YieldExpression" ||
          owner?.type.startsWith("Import") === true ||
          owner?.type.startsWith("Export") === true;
        if (!isPath) {
          otherTexts.add(node.value);
        }
      },
      CallExpression(node) {
        const assertion = assertionOf(source, node);
        const read = assertion?.subject === undefined ? undefined : sourceRead(assertion.subject);
        if (read !== undefined) {
          candidates.push({ node, read });
        }
      },
      "Program:exit"() {
        for (const { node, read } of candidates) {
          if (!isUsedElsewhere(read)) {
            context.report({ node, messageId: "sourceText" });
          }
        }
      },
    };

    /** Whether a call or `new` only builds a path. */
    function readKindOrPath(node: ESTree.CallExpression | ESTree.NewExpression): boolean {
      if (node.type === "NewExpression") {
        return isGlobalName(source, node.callee, "URL");
      }
      return pathBuilders.has(dottedPath(node.callee)?.at(-1) ?? "");
    }
  },
});
