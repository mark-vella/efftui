import { defineRule, type ESTree } from "@oxlint/plugins"

const allowedFile = /\/src\/ui\/text\.ts$/u

/** The elements of `@effect/ui-opentui` that write strings to the terminal as they are given. */
const textElements = new Set(["text", "span", "b", "i", "u", "a", "code", "markdown", "diff", "asciiFont"])

const isViewHelper = (node: ESTree.Node | null) => node?.type === "Identifier" && node.name === "h"

const keyOf = (key: ESTree.Node, computed: boolean) => {
  if (key.type === "Identifier" && !computed) return key.name
  return key.type === "Literal" && typeof key.value === "string" ? key.value : undefined
}

export const noRawTextElementsRule = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Write every string an Effect UI view shows through src/ui/text.ts." },
    messages: {
      rawText:
        "Use safeText or textLine from src/ui/text.ts instead of h.{{element}}: they write every string through displayText, so app text cannot put control characters on the terminal."
    }
  },
  createOnce(context) {
    const check = (node: ESTree.Node, element: string | undefined) => {
      if (element !== undefined && textElements.has(element)) {
        context.report({ node, messageId: "rawText", data: { element } })
      }
    }

    return {
      before: () => !allowedFile.test(context.filename.replaceAll("\\", "/")),

      MemberExpression(node) {
        if (isViewHelper(node.object)) check(node.property, keyOf(node.property, node.computed))
      },

      VariableDeclarator(node) {
        if (node.id.type !== "ObjectPattern" || !isViewHelper(node.init)) return

        for (const property of node.id.properties) {
          if (property.type === "Property") check(property, keyOf(property.key, property.computed))
        }
      }
    }
  }
})
