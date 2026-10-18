import { defineRule, type ESTree, type SourceCode } from "@oxlint/plugins"

import { resolveVariable } from "../../anti-slop/shared/scope.ts"

type EffectModule = "Schema" | "Data"

const nameOf = (node: ESTree.Node) => {
  if (node.type === "Identifier") return node.name

  if (node.type === "Literal" && typeof node.value === "string") return node.value

  return undefined
}

const definitionOf = (sourceCode: SourceCode, node: ESTree.Expression | ESTree.SpreadElement | ESTree.Super) =>
  node.type === "Identifier" ? resolveVariable(sourceCode, node)?.defs[0] : undefined

const importedModuleName = (specifier: ESTree.Node, source: string) => {
  if (specifier.type === "ImportSpecifier" && source === "effect") return nameOf(specifier.imported)

  if (specifier.type === "ImportNamespaceSpecifier" && source.startsWith("effect/")) {
    return source.slice("effect/".length)
  }

  return undefined
}

const importOf = (sourceCode: SourceCode, node: ESTree.Expression | ESTree.Super) => {
  const definition = definitionOf(sourceCode, node)

  return definition?.type === "ImportBinding" && definition.parent?.type === "ImportDeclaration"
    ? { specifier: definition.node, source: definition.parent.source.value }
    : undefined
}

const asEffectModule = (name: string | undefined): EffectModule | undefined =>
  name === "Schema" || name === "Data" ? name : undefined

/**
 * `Schema` or `Data` when `node` names that Effect module, as in `import { Schema as S } from "effect"` or
 * `import * as S from "effect/Schema"`.
 */
const effectModuleOf = (sourceCode: SourceCode, node: ESTree.Expression | ESTree.Super) => {
  const binding = importOf(sourceCode, node)

  return binding === undefined ? undefined : asEffectModule(importedModuleName(binding.specifier, binding.source))
}

const isMemberOf = (sourceCode: SourceCode, node: ESTree.Node, module: EffectModule, names: ReadonlyArray<string>) =>
  node.type === "MemberExpression" &&
  !node.computed &&
  effectModuleOf(sourceCode, node.object) === module &&
  names.includes(nameOf(node.property) ?? "")

const taggedErrorModuleOf = (sourceCode: SourceCode, callee: ESTree.Expression | ESTree.Super) => {
  if (callee.type === "MemberExpression") {
    return !callee.computed && nameOf(callee.property) === "TaggedError"
      ? effectModuleOf(sourceCode, callee.object)
      : undefined
  }

  const binding = importOf(sourceCode, callee)

  return binding?.specifier.type === "ImportSpecifier" &&
    nameOf(binding.specifier.imported) === "TaggedError" &&
    binding.source.startsWith("effect/")
    ? asEffectModule(binding.source.slice("effect/".length))
    : undefined
}

/** The fields object passed inline, or through a variable initialised with one. */
const fieldsObject = (
  sourceCode: SourceCode,
  fields: ESTree.Argument | undefined
): ESTree.ObjectExpression | undefined => {
  if (fields?.type === "ObjectExpression") return fields

  const definition = fields === undefined ? undefined : definitionOf(sourceCode, fields)

  return definition?.node.type === "VariableDeclarator" && definition.node.init?.type === "ObjectExpression"
    ? definition.node.init
    : undefined
}

const schemaFieldsHoldMessage = (sourceCode: SourceCode, fields: ESTree.Argument | undefined) =>
  fieldsObject(sourceCode, fields)?.properties.some(
    (property) =>
      property.type === "Property" &&
      nameOf(property.key) === "message" &&
      isMemberOf(sourceCode, property.value, "Schema", ["String", "NonEmptyString"])
  ) ?? false

const dataFieldsHoldMessage = (fields: ESTree.TSTypeParameterInstantiation | null | undefined) =>
  fields?.params[0]?.type === "TSTypeLiteral" &&
  fields.params[0].members.some(
    (member) =>
      member.type === "TSPropertySignature" &&
      !member.optional &&
      nameOf(member.key) === "message" &&
      member.typeAnnotation?.typeAnnotation.type === "TSStringKeyword"
  )

const isStringValue = (node: ESTree.Node | null) =>
  (node?.type === "Literal" && typeof node.value === "string") || node?.type === "TemplateLiteral"

const hasMessageMember = (body: ESTree.ClassBody) =>
  body.body.some(
    (member) =>
      (member.type === "MethodDefinition" &&
        !member.static &&
        member.kind === "get" &&
        nameOf(member.key) === "message") ||
      (member.type === "PropertyDefinition" &&
        !member.static &&
        nameOf(member.key) === "message" &&
        isStringValue(member.value))
  )

/**
 * Whether the class's fields declare a required string `message`, or undefined when it does not extend a tagged
 * error: `Schema.TaggedError<Self>()(tag, fields)` or `Data.TaggedError(tag)<fields>`.
 */
const fieldsHoldMessage = (sourceCode: SourceCode, node: ESTree.Class): boolean | undefined => {
  const superClass = node.superClass

  if (superClass?.type !== "CallExpression") return undefined

  if (taggedErrorModuleOf(sourceCode, superClass.callee) === "Data") {
    return dataFieldsHoldMessage(node.superTypeArguments)
  }

  if (
    superClass.callee.type === "CallExpression" &&
    taggedErrorModuleOf(sourceCode, superClass.callee.callee) === "Schema"
  ) {
    return schemaFieldsHoldMessage(sourceCode, superClass.arguments[1])
  }

  return undefined
}

export const taggedErrorMessageRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "Give every tagged error a string message, so a logged failure says more than its class name."
    },
    messages: {
      missing:
        "Give this tagged error a string `message`: a `message: Schema.String` field, or an `override get message()` built from its fields."
    }
  },
  createOnce(context) {
    const checkClass = (node: ESTree.Class) => {
      const hasMessageField = fieldsHoldMessage(context.sourceCode, node)

      if (hasMessageField === false && !hasMessageMember(node.body)) {
        context.report({ node: node.id ?? node, messageId: "missing" })
      }
    }

    return {
      ClassDeclaration: checkClass,
      ClassExpression: checkClass
    }
  }
})
