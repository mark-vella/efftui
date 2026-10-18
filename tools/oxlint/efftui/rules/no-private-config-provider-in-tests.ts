import { defineRule, type ESTree, type SourceCode } from "@oxlint/plugins"

import { resolveVariable } from "../../anti-slop/shared/scope.ts"

type EffectModule = "Layer" | "ConfigProvider"

const testFile = /\.test\.tsx?$/u

const memberOf: Readonly<Record<EffectModule, string>> = { Layer: "provide", ConfigProvider: "layer" }

const nameOf = (node: ESTree.Node) => {
  if (node.type === "Identifier") return node.name

  return node.type === "Literal" && typeof node.value === "string" ? node.value : undefined
}

const definitionOf = (sourceCode: SourceCode, node: ESTree.Expression | ESTree.Super) =>
  node.type === "Identifier" ? resolveVariable(sourceCode, node)?.defs[0] : undefined

const importOf = (sourceCode: SourceCode, node: ESTree.Expression | ESTree.Super) => {
  const definition = definitionOf(sourceCode, node)

  return definition?.type === "ImportBinding" && definition.parent?.type === "ImportDeclaration"
    ? { specifier: definition.node, source: definition.parent.source.value }
    : undefined
}

const namesModule = (sourceCode: SourceCode, node: ESTree.Expression | ESTree.Super, module: EffectModule) => {
  const binding = importOf(sourceCode, node)

  if (binding?.specifier.type === "ImportSpecifier") {
    return binding.source === "effect" && nameOf(binding.specifier.imported) === module
  }

  return binding?.specifier.type === "ImportNamespaceSpecifier" && binding.source === `effect/${module}`
}

const namesMember = (sourceCode: SourceCode, node: ESTree.Expression | ESTree.Super, module: EffectModule) => {
  if (node.type === "MemberExpression") {
    const member = node.computed && node.property.type !== "Literal" ? undefined : nameOf(node.property)

    return member === memberOf[module] && namesModule(sourceCode, node.object, module)
  }

  const binding = importOf(sourceCode, node)

  return (
    binding?.specifier.type === "ImportSpecifier" &&
    binding.source === `effect/${module}` &&
    nameOf(binding.specifier.imported) === memberOf[module]
  )
}

const isConfigLayerCall = (sourceCode: SourceCode, node: ESTree.Expression) =>
  node.type === "CallExpression" && namesMember(sourceCode, node.callee, "ConfigProvider")

const isConfigLayer = (sourceCode: SourceCode, node: ESTree.Expression) => {
  if (isConfigLayerCall(sourceCode, node)) return true

  const definition = definitionOf(sourceCode, node)

  return (
    definition?.type === "Variable" &&
    definition.parent?.type === "VariableDeclaration" &&
    definition.parent.kind === "const" &&
    definition.node.type === "VariableDeclarator" &&
    definition.node.id.type === "Identifier" &&
    definition.node.init !== null &&
    isConfigLayerCall(sourceCode, definition.node.init)
  )
}

const providedLayers = (call: ESTree.CallExpression) => {
  const that = call.arguments.length <= 2 ? call.arguments.at(-1) : undefined

  if (that === undefined || that.type === "SpreadElement") return []

  if (that.type !== "ArrayExpression") return [that]

  return that.elements.flatMap((element) => (element === null || element.type === "SpreadElement" ? [] : [element]))
}

export const noPrivateConfigProviderInTestsRule = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Give a test ConfigProvider with Layer.provideMerge, not Layer.provide." },
    messages: {
      private:
        "Give a test ConfigProvider with Layer.provideMerge, not Layer.provide. Layer.provide keeps the provider private to the layer it builds, so config that the Effect under test reads at run time falls back to the real environment."
    }
  },
  createOnce(context) {
    return {
      before: () => testFile.test(context.filename.replaceAll("\\", "/")),

      CallExpression(node) {
        if (!namesMember(context.sourceCode, node.callee, "Layer")) return

        for (const layer of providedLayers(node)) {
          if (isConfigLayer(context.sourceCode, layer)) context.report({ node: layer, messageId: "private" })
        }
      }
    }
  }
})
