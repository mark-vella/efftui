import { defineRule } from "@oxlint/plugins";

import { hasImport } from "../shared/landmines-syntax.ts";
import {
  assertNamesSchema,
  readAssertNames,
  testCallback,
  testEvidence,
  testRunner,
} from "../shared/test-assertions.ts";

const effectVitest: readonly string[] = ["@effect/vitest"];

/**
 * Require an assertion in each `it.effect` and `it.live` test, including the ones on the `it` that
 * `layer(...)` and `it.layer(...)` pass in. `vitest/expect-expect` owns plain `it` and `test`; it
 * cannot see a `layer` callback's `it`, even with `additionalTestBlockFunctions`.
 *
 * An assertion counts when the test makes it, or when a function or value of the same file that the
 * test names makes it. An imported helper counts by its name: `assertX`, `expectX`, `strictEqual`,
 * `deepStrictEqual`, or an entry of `additionalAssertFunctionNames`. An entry is a dotted name with
 * optional `*`, and it adds to the built-in names. It reads through calls, so `*.emitted` covers
 * `story.send(a).emitted(b)`. It also covers a `const` that a listed call builds, so `Story.make`
 * covers `const story = Story.make(...)`.
 *
 * Not reported, on purpose:
 * - `it.effect.prop`, whose returned boolean can be the assertion, and `it.effect.fails`, which
 *   asserts the failure;
 * - a test function this file does not show, such as an imported one;
 * - whether an assertion is reached, or whether the Effect that holds it runs.
 */
export const requireEffectTestAssertionRule = defineRule({
  meta: {
    type: "problem",
    schema: [assertNamesSchema],
    defaultOptions: [{ additionalAssertFunctionNames: [] }],
    docs: {
      description:
        "Require an assertion in each `it.effect` and `it.live` test from `@effect/vitest`, including tests inside `layer` callbacks.",
    },
    messages: {
      missingAssertion:
        "This Effect test has no assertion, so it passes whenever the Effect succeeds. Fix: assert the result with `assert.*` or `expect`. If an imported helper asserts, add its name to `additionalAssertFunctionNames` for this rule.",
    },
  },
  create(context) {
    const source = context.sourceCode;
    if (!hasImport(source, effectVitest)) {
      return {};
    }
    const names = readAssertNames(context.options?.[0]);
    return {
      CallExpression(node) {
        const test = testRunner(source, node);
        if (test === undefined) {
          return;
        }
        const path = [test.name, ...test.members];
        if (
          !(path.includes("effect") || path.includes("live")) ||
          path.includes("prop") ||
          path.includes("fails")
        ) {
          return;
        }
        const callback = testCallback(source, node);
        if (callback === undefined) {
          return;
        }
        const evidence = testEvidence(source, callback, names);
        if (evidence.assertions.length === 0 && !evidence.named && !evidence.counted) {
          context.report({ node: node.callee, messageId: "missingAssertion" });
        }
      },
    };
  },
});
