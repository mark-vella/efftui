import { defineRule, type ESTree } from "@oxlint/plugins"

const allowedFile = /(?:\/src\/testing\/|\.test\.tsx?$|\.d\.[cm]?ts$)/u
const timerModule = /^(?:node:)?timers(?:\/promises)?$/u
const timers = new Set(["setTimeout", "setInterval"])
const timerHolders = new Set(["globalThis", "global"])

const nameOf = (node: ESTree.Node) => {
  if (node.type === "Identifier") return node.name
  return node.type === "Literal" && typeof node.value === "string" ? node.value : undefined
}

const staticSource = (node: ESTree.Argument | undefined) => {
  if (node?.type === "Literal" && typeof node.value === "string") return node.value

  if (node?.type === "TemplateLiteral" && node.expressions.length === 0) return node.quasis[0]?.value.cooked

  return undefined
}

const isTimerModule = (source: string | null | undefined) =>
  source !== null && source !== undefined && timerModule.test(source)

const typePositions = new Set([
  "TSClassImplements",
  "TSInterfaceDeclaration",
  "TSTypeAliasDeclaration",
  "TSTypeAnnotation",
  "TSTypeLiteral",
  "TSTypeParameterDeclaration",
  "TSTypeParameterInstantiation",
  "TSTypeQuery"
])

const erased = (node: ESTree.Node | null): boolean =>
  node !== null &&
  (typePositions.has(node.type) ||
    ("importKind" in node && node.importKind === "type") ||
    ("exportKind" in node && node.exportKind === "type") ||
    ("declare" in node && node.declare === true) ||
    erased(node.parent))

const isRawTimer = (holder: string, member: string | undefined) =>
  member !== undefined && ((timerHolders.has(holder) && timers.has(member)) || (holder === "Bun" && member === "sleep"))

const membersRead = (identifier: ESTree.Node): ReadonlyArray<ESTree.Node> => {
  const parent = identifier.parent

  if (parent?.type === "MemberExpression" && parent.object === identifier) {
    return parent.computed && parent.property.type !== "Literal" ? [] : [parent.property]
  }

  if (parent?.type === "VariableDeclarator" && parent.init === identifier && parent.id.type === "ObjectPattern") {
    return parent.id.properties.flatMap((property) =>
      property.type === "Property" && !property.computed ? [property.key] : []
    )
  }

  return []
}

export const noRawTimersRule = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Schedule delays and polls through Effect's Clock, so TestClock and the perf gate see them." },
    messages: {
      raw: "{{timer}} schedules on the real clock and escapes TestClock, so the perf gate cannot see the delay or poll it makes. Use Effect.sleep, Effect.delay, Effect.repeat or Stream.tick with a Schedule."
    }
  },
  createOnce(context) {
    const report = (node: ESTree.Node, timer: string) => {
      if (!erased(node)) context.report({ node, messageId: "raw", data: { timer } })
    }

    const reportEach = (node: ESTree.ImportDeclaration | ESTree.ExportNamedDeclaration, timer: string) => {
      for (const target of node.specifiers.length === 0 ? [node] : node.specifiers) report(target, timer)
    }

    return {
      before: () => !allowedFile.test(context.filename.replaceAll("\\", "/")),

      Program(node) {
        const { scopes } = context.sourceCode.scopeManager
        const unbound = scopes
          .flatMap((scope) => scope.variables)
          .filter((variable) => variable.defs.every((definition) => erased(definition.name)))
        const globalReads = [
          ...context.sourceCode.getScope(node).through,
          ...unbound.flatMap((variable) => variable.references)
        ]

        for (const { identifier } of globalReads) {
          const name = identifier.name

          if (timers.has(name)) report(identifier, name)

          for (const member of membersRead(identifier)) {
            const memberName = nameOf(member)

            if (isRawTimer(name, memberName)) report(member, `${name}.${memberName}`)
          }
        }
      },

      ImportDeclaration(node) {
        const source = node.source.value

        if (isTimerModule(source)) reportEach(node, `An import of ${source}`)

        if (source === "bun") {
          for (const specifier of node.specifiers) {
            if (specifier.type === "ImportSpecifier" && nameOf(specifier.imported) === "sleep") {
              report(specifier, "sleep from bun")
            }
          }
        }
      },

      ImportExpression(node) {
        const source = staticSource(node.source)

        if (isTimerModule(source)) report(node, `An import of ${source}`)
      },

      ExportAllDeclaration(node) {
        const source = node.source.value

        if (isTimerModule(source)) report(node, `A re-export of ${source}`)
      },

      ExportNamedDeclaration(node) {
        const source = node.source?.value

        if (isTimerModule(source)) reportEach(node, `A re-export of ${source}`)
      }
    }
  }
})
