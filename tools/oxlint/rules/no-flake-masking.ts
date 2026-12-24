import { defineRule } from "@oxlint/plugins";

import {
  hasImport,
  hookNames,
  imported,
  inlineValue,
  isCallback,
  keyName,
  matchesImport,
  returnExpressions,
  runner,
  testModules,
  vitest,
  vitestConfig,
} from "../shared/landmines-syntax.ts";

import type { ESTree } from "@oxlint/plugins";

type FlakeMaskingCheck = "both" | "retry" | "timeout";

const configTimeouts: ReadonlySet<string> = new Set(["testTimeout", "hookTimeout"]);
const testTimeouts: ReadonlySet<string> = new Set(["timeout"]);

function readCheckOption(option: unknown): FlakeMaskingCheck {
  if (typeof option !== "object" || option === null || !("check" in option)) {
    return "both";
  }
  const { check } = option;
  if (check === "both" || check === "retry" || check === "timeout") {
    return check;
  }
  return "both";
}

function objectFields(node: ESTree.Node | undefined | null): readonly ESTree.ObjectProperty[] {
  if (node?.type !== "ObjectExpression") {
    return [];
  }
  return node.properties.filter(
    (property): property is ESTree.ObjectProperty => property.type === "Property",
  );
}

function fieldValue(node: ESTree.Node | undefined, name: string): ESTree.Node | undefined {
  return objectFields(node).find((property) => keyName(property) === name)?.value;
}

function isUndefinedIdentifier(node: ESTree.Node | undefined): boolean {
  return node?.type === "Identifier" && node.name === "undefined";
}

/** Disallow test retries, `flakyTest`, and explicit test/hook timeout overrides that mask flakiness. */
export const noFlakeMaskingRule = defineRule({
  meta: {
    type: "problem",
    schema: [
      {
        type: "object",
        properties: {
          check: { enum: ["both", "retry", "timeout"] },
        },
        additionalProperties: false,
      },
    ],
    defaultOptions: [{ check: "both" }],
    docs: {
      description:
        "Disallow test retries, @effect/vitest flakyTest, and explicit test or hook timeout overrides.",
    },
    messages: {
      retry:
        "This test or config reruns after a failure. Reruns mask flaky tests by turning intermittent failures into green runs. Fix: use `retry: 0`, remove `flakyTest`, or await the missing completion signal.",
      timeout:
        "This test, hook, or config sets an explicit timeout. A larger deadline hides slow or hung work that never receives its completion signal. Fix: await the completion signal, move setup into a shared `Layer`, or add a scoped override in `oxlint.config.ts` if a genuine slow integration test needs a longer timeout.",
    },
  },
  create(context) {
    const check = readCheckOption(context.options?.[0]);
    const checkRetry = check === "both" || check === "retry";
    const checkTimeout = check === "both" || check === "timeout";
    const source = context.sourceCode;
    if (!hasImport(source, [...testModules, ...vitestConfig])) {
      return {};
    }

    function isZero(node: ESTree.Node): boolean {
      const value = inlineValue(source, node);
      return value?.type === "Literal" && value.value === 0;
    }

    function inspect(
      node: ESTree.Node | undefined,
      keys: ReadonlySet<string>,
      supportsRetry = true,
    ): void {
      for (const property of objectFields(inlineValue(source, node))) {
        const key = keyName(property);
        if (checkRetry && supportsRetry && key === "retry" && !isZero(property.value)) {
          context.report({ node: property, messageId: "retry" });
        } else if (checkTimeout && key !== undefined && keys.has(key)) {
          context.report({ node: property, messageId: "timeout" });
        }
      }
    }

    function configOptions(node: ESTree.Node | undefined): void {
      inspect(node, configTimeouts);
      const projects = fieldValue(inlineValue(source, node), "projects");
      if (projects?.type !== "ArrayExpression") {
        return;
      }
      for (const project of projects.elements) {
        const resolved = inlineValue(source, project ?? undefined);
        const test = fieldValue(resolved, "test");
        configOptions(test);
      }
    }

    return {
      CallExpression(node) {
        const ref = imported(source, node.callee);
        if (
          matchesImport(ref, ["@effect/vitest"], "flakyTest") ||
          matchesImport(ref, ["@effect/vitest"], "it.flakyTest")
        ) {
          if (checkRetry) {
            context.report({ node, messageId: "retry" });
          }
          return;
        }
        if (
          matchesImport(ref, ["@effect/vitest"], "layer") ||
          matchesImport(ref, ["@effect/vitest"], "it.layer")
        ) {
          inspect(node.arguments[1], testTimeouts, false);
          return;
        }
        if (matchesImport(ref, vitest, "vi.setConfig")) {
          configOptions(node.arguments[0]);
          return;
        }
        if (
          matchesImport(ref, vitestConfig, "defineConfig") ||
          matchesImport(ref, vitestConfig, "defineProject") ||
          matchesImport(ref, vitestConfig, "mergeConfig")
        ) {
          for (const argument of node.arguments) {
            for (const config of returnExpressions(argument)) {
              configOptions(fieldValue(inlineValue(source, config), "test"));
            }
          }
          return;
        }
        const test = runner(source, node);
        if (test === undefined || test.members.includes("layer")) {
          return;
        }
        const [, second, third, fourth] = node.arguments;
        if (hookNames.has(test.name)) {
          if (second === undefined) {
            return;
          }
          const actual = inlineValue(source, second);
          if (actual?.type === "ObjectExpression") {
            inspect(second, testTimeouts, false);
          } else if (
            checkTimeout &&
            actual !== undefined &&
            actual.type !== "SpreadElement" &&
            !isCallback(actual) &&
            !isUndefinedIdentifier(actual)
          ) {
            context.report({ node: second, messageId: "timeout" });
          }
          return;
        }
        const propertyTest = test.name === "prop" || test.members.includes("prop");
        const trailing = propertyTest ? fourth : third;
        if (!propertyTest && inlineValue(source, second)?.type === "ObjectExpression") {
          inspect(second, testTimeouts);
        } else if (trailing !== undefined) {
          inspect(trailing, testTimeouts);
          const actual = inlineValue(source, trailing);
          if (
            checkTimeout &&
            actual !== undefined &&
            actual.type !== "ObjectExpression" &&
            actual.type !== "SpreadElement" &&
            !isCallback(actual) &&
            !isUndefinedIdentifier(actual)
          ) {
            context.report({ node: trailing, messageId: "timeout" });
          }
        }
      },
    };
  },
});
