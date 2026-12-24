import { defineRule } from "@oxlint/plugins";

import { fromOxlintContext } from "../shared/effect-oxlint/RuleContext.ts";
import { isTestModule } from "../shared/effect-rules/_test-files.ts";
import { dottedPath, isGlobalName, resolvedValue, unwrap } from "../shared/test-assertions.ts";

import type { ESTree, SourceCode } from "@oxlint/plugins";

const globalObjects: ReadonlyArray<string> = ["globalThis", "global", "window", "self"];

/** Calls that write to their first argument. */
const writers: ReadonlySet<string> = new Set([
  "Object.assign",
  "Object.defineProperty",
  "Object.defineProperties",
  "Reflect.set",
  "Reflect.defineProperty",
  "Reflect.deleteProperty",
]);

/** Whether `node` is the global object, named directly, through a cast, or through a `const`. */
function isGlobalObject(source: SourceCode, node: ESTree.Node): boolean {
  const value = resolvedValue(source, node);
  return globalObjects.some((name) => isGlobalName(source, value, name));
}

function isGlobalMember(source: SourceCode, node: ESTree.Node): boolean {
  const target = unwrap(node);
  return target.type === "MemberExpression" && isGlobalObject(source, target.object);
}

/**
 * Disallow writes to the global object in test modules. A write outlives its test, so another test
 * reads it.
 *
 * Reported: assignment, update, or `delete` of a direct member of `globalThis`, `global`, `window`,
 * or `self`, and a call in `writers` on that object. A cast or a `const` alias does not hide it.
 *
 * Not reported, on purpose:
 * - a write below a global's member (`window.location.hash = "#a"`, `globalThis.console.log = f`),
 *   since a browser test drives the page that way;
 * - `process.env.NAME = ...`, `vi.stubGlobal`, `vi.stubEnv`, and `vi.spyOn(globalThis, "fetch")`;
 * - a destructuring target (`[globalThis.fetch] = [f]`), or a write in an imported helper;
 * - a file that is not `*.test.*` or `*.spec.*` and is not listed in `settings.effect.testFiles`.
 */
export const noGlobalWritesInTestsRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow writing to `globalThis`, `global`, `window`, or `self` in tests, by assignment, `delete`, `Object.assign`, or `Object.defineProperty`.",
    },
    messages: {
      globalWrite:
        "This test writes to a global object. The write outlives the test and changes what other tests read. Fix: pass the dependency in, and provide a fake through a `Layer` or a parameter.",
    },
  },
  create(context) {
    if (!isTestModule(fromOxlintContext(context))) {
      return {};
    }
    const source = context.sourceCode;

    function check(node: ESTree.Node, target: ESTree.Node): void {
      if (isGlobalMember(source, target)) {
        context.report({ node, messageId: "globalWrite" });
      }
    }

    return {
      AssignmentExpression(node) {
        check(node, node.left);
      },
      UpdateExpression(node) {
        check(node, node.argument);
      },
      UnaryExpression(node) {
        if (node.operator === "delete") {
          check(node, node.argument);
        }
      },
      CallExpression(node) {
        const [target] = node.arguments;
        const path = dottedPath(node.callee);
        if (target === undefined || path === undefined || !writers.has(path.join("."))) {
          return;
        }
        if (isGlobalObject(source, target)) {
          context.report({ node, messageId: "globalWrite" });
        }
      },
    };
  },
});
