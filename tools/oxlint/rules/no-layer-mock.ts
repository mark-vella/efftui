import { defineRule } from "@oxlint/plugins";

import { hasImport, layerMethod } from "../shared/landmines-syntax.ts";

const layerModules: readonly string[] = ["effect", "effect/Layer"];

/** Disallow partial Proxy mocks via `Layer.mock` in favor of complete fake implementations. */
export const noLayerMockRule = defineRule({
  meta: {
    type: "problem",
    schema: [],
    docs: {
      description:
        "Disallow Layer.mock in favor of complete fake implementations built with Layer.succeed or Layer.effect.",
    },
    messages: {
      layerMock:
        "This test uses `Layer.mock`. `Layer.mock` builds a partial `Proxy` that dies with `UnimplementedError` at runtime when an omitted service method is called. Fix: provide a complete fake implementation with `Layer.succeed` or `Layer.effect`. For a method this test must not call, use `Effect.die(\"MailerFake: flush is not supported\")`, not `Effect.void`, so a wrong call is loud.",
    },
  },
  create(context) {
    const source = context.sourceCode;
    if (!hasImport(source, layerModules)) {
      return {};
    }
    return {
      CallExpression(node) {
        if (layerMethod(source, node.callee, "mock")) {
          context.report({ node, messageId: "layerMock" });
        }
      },
    };
  },
});
