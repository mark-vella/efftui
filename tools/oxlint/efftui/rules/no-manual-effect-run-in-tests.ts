import { defineRule, type ESTree, type SourceCode } from "@oxlint/plugins"

import { resolveVariable } from "../../anti-slop/shared/scope.ts"

type Runner = "Effect" | "ManagedRuntime"

const testFile = /\.test\.tsx?$/u

const runnerMembers: Readonly<Record<Runner, ReadonlyArray<string>>> = {
  Effect: ["runCallback", "runCallbackWith", "runFork", "runForkWith", "runPromise", "runPromiseExit"]
    .concat(["runPromiseExitWith", "runPromiseWith", "runSync", "runSyncExit", "runSyncExitWith", "runSyncWith"]),
  ManagedRuntime: ["make"]
}

const nameOf = (node: ESTree.Node) => {
  if (node.type === "Identifier") return node.name
  return node.type === "Literal" && typeof node.value === "string" ? node.value : undefined
}

const asRunner = (name: string | undefined): Runner | undefined =>
  name === "Effect" || name === "ManagedRuntime" ? name : undefined

const runnerOfSource = (source: string) =>
  source.startsWith("effect/") ? asRunner(source.slice("effect/".length)) : undefined

const runnerModuleOf = (sourceCode: SourceCode, node: ESTree.Expression | ESTree.Super) => {
  const definition = node.type === "Identifier" ? resolveVariable(sourceCode, node)?.defs[0] : undefined

  if (definition?.type !== "ImportBinding" || definition.parent?.type !== "ImportDeclaration") return undefined
  const source = definition.parent.source.value
  if (definition.node.type === "ImportSpecifier" && source === "effect") return asRunner(nameOf(definition.node.imported))

  return definition.node.type === "ImportNamespaceSpecifier" ? runnerOfSource(source) : undefined
}

const isRunner = (module: Runner | undefined, member: string | undefined): module is Runner =>
  module !== undefined && member !== undefined && runnerMembers[module].includes(member)

export const noManualEffectRunInTestsRule = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Run Effects in tests through it.effect, it.live or testEffect, not by hand." },
    messages: {
      manual:
        "Do not run an Effect by hand with {{runner}} in a test. Write it as it.effect, it.live or testEffect(layer) from src/testing/effect-test.ts: the runner scopes the Effect, interrupts it at the test's timeout and prints its Cause, so a hang cannot leak into the next test. A render test reaches Effects through a src/testing helper."
    }
  },
  createOnce(context) {
    const check = (node: ESTree.Node, module: Runner | undefined, member: string | undefined) => {
      if (isRunner(module, member)) context.report({ node, messageId: "manual", data: { runner: `${module}.${member}` } })
    }

    return {
      before: () => testFile.test(context.filename.replaceAll("\\", "/")),

      MemberExpression(node) {
        const member = node.computed && node.property.type !== "Literal" ? undefined : nameOf(node.property)
        check(node, runnerModuleOf(context.sourceCode, node.object), member)
      },

      ImportSpecifier(node) {
        if (node.parent?.type === "ImportDeclaration") {
          check(node, runnerOfSource(node.parent.source.value), nameOf(node.imported))
        }
      },

      VariableDeclarator(node) {
        if (node.id.type !== "ObjectPattern" || node.init === null) return
        const module = runnerModuleOf(context.sourceCode, node.init)
        for (const property of node.id.properties) {
          if (property.type === "Property" && !property.computed) check(property, module, nameOf(property.key))
        }
      }
    }
  }
})
