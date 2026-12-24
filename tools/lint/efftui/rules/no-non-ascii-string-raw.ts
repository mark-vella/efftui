import { defineRule, type ESTree } from "@oxlint/plugins"

const isNamed = (node: ESTree.Node, name: string): boolean => node.type === "Identifier" && node.name === name

const isProperty = (node: ESTree.Node, property: string): node is ESTree.MemberExpression =>
  node.type === "MemberExpression" && !node.computed && isNamed(node.property, property)

const isStringRaw = (tag: ESTree.Node): boolean =>
  isProperty(tag, "raw") &&
  (isNamed(tag.object, "String") || (isProperty(tag.object, "String") && isNamed(tag.object.object, "globalThis")))

export const noNonAsciiStringRawRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "Keep non-ASCII text out of String.raw templates, which Bun rewrites."
    },
    messages: {
      nonAscii:
        "Bun escapes non-ASCII text inside a String.raw template (`·` reads `\\u00B7`), so this string differs from its source. Write a plain string literal with its backslashes escaped, and add the file to the unicorn/prefer-string-raw entry in oxlint.config.ts."
    }
  },
  createOnce(context) {
    return {
      TaggedTemplateExpression(node) {
        if (!isStringRaw(node.tag)) return

        if (node.quasi.quasis.some((quasi) => /[^\u0000-\u007F]/u.test(quasi.value.raw))) {
          context.report({ node, messageId: "nonAscii" })
        }
      }
    }
  }
})
