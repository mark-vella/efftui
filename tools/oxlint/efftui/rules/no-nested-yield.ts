import { defineRule, type ESTree } from "@oxlint/plugins"

const functionBoundaries = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"])

const isInsideAnotherYield = (node: ESTree.YieldExpression): boolean => {
  let current: ESTree.Node | null | undefined = node.parent

  while (current !== null && current !== undefined && !functionBoundaries.has(current.type)) {
    if (current.type === "YieldExpression") return true

    current = current.parent
  }

  return false
}

export const noNestedYieldRule = defineRule({
  meta: {
    type: "suggestion",
    docs: {
      description: "Bind a yielded value to a const instead of yielding inside another yield's operand."
    },
    messages: {
      nested:
        "Bind this `yield*` to a const first (`const service = yield* Service`), then yield the effect built from it."
    }
  },
  createOnce(context) {
    return {
      YieldExpression(node) {
        if (isInsideAnotherYield(node)) context.report({ node, messageId: "nested" })
      }
    }
  }
})
