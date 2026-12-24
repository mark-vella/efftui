import { defineRule } from "@oxlint/plugins"

const serviceConstructorName = /^make[A-Z]/u

const testFile = /\.(?:test|spec)\.[cm]?[jt]sx?$/u

/** Extends `effectrc/no-service-constructor-imports`, which reads only `./` and `../`, to the `@efftui/*` alias. */
export const noAliasedServiceConstructorImportsRule = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Disallow @efftui/ make<CapabilityName> imports outside test files." },
    messages: {
      serviceConstructorImport:
        'Do not import Effect service constructor "{{name}}" into runtime code. Import the owning Layer, yield the contextual service, and allow its requirements to propagate to the composition root.'
    }
  },
  create(context) {
    const isTestFile = testFile.test(context.filename.replaceAll("\\", "/"))

    return {
      ImportDeclaration(node) {
        if (isTestFile || !node.source.value.startsWith("@efftui/")) {
          return
        }

        for (const specifier of node.specifiers) {
          if (specifier.type !== "ImportSpecifier") {
            continue
          }

          const name = specifier.imported.type === "Identifier" ? specifier.imported.name : specifier.imported.value

          if (serviceConstructorName.test(name)) {
            context.report({ node: specifier, messageId: "serviceConstructorImport", data: { name } })
          }
        }
      }
    }
  }
})
