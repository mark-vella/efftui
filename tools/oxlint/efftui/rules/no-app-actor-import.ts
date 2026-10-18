import { defineRule, type ESTree } from "@oxlint/plugins"

const atomsModule = /(?:^|\/)atoms(?:\.[jt]s)?$/u
const allowedFile = /(?:\/src\/app\/mount\.tsx|\.test\.tsx?)$/u

const nameOf = (node: ESTree.ModuleExportName) => (node.type === "Literal" ? node.value : node.name)

const staticSource = (node: ESTree.Argument | undefined) => {
  if (node?.type === "Literal" && typeof node.value === "string") return node.value

  if (node?.type === "TemplateLiteral" && node.expressions.length === 0) return node.quasis[0]?.value.cooked

  return undefined
}

const isAtomsModule = (source: string | null | undefined) =>
  source !== null && source !== undefined && atomsModule.test(source)

const reachesAppActor = (specifier: ESTree.ImportDeclarationSpecifier) =>
  specifier.type === "ImportNamespaceSpecifier" ||
  (specifier.type === "ImportSpecifier" && nameOf(specifier.imported) === "appActor")

export const noAppActorImportRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Keep the app actor in src/app/mount.tsx and tests, so the keymap stays the only sender of app events."
    },
    messages: {
      appActor:
        "Send app events from a keybinding in src/keymap/register.ts: the keymap applies each one to its copy of the app's focus, mode and surface, so an event sent to the app actor anywhere else leaves the keymap on a stale pane. Read app state through focusAtom, surfaceAtom and modeAtom, imported by name."
    }
  },
  createOnce(context) {
    return {
      before: () => !allowedFile.test(context.filename.replaceAll("\\", "/")),

      ImportDeclaration(node) {
        if (isAtomsModule(node.source.value) && node.specifiers.some(reachesAppActor)) {
          context.report({ node, messageId: "appActor" })
        }
      },

      ExportNamedDeclaration(node) {
        if (
          isAtomsModule(node.source?.value) &&
          node.specifiers.some((specifier) => nameOf(specifier.local) === "appActor")
        ) {
          context.report({ node, messageId: "appActor" })
        }
      },

      ExportAllDeclaration(node) {
        if (isAtomsModule(node.source.value)) context.report({ node, messageId: "appActor" })
      },

      ImportExpression(node) {
        if (isAtomsModule(staticSource(node.source))) context.report({ node, messageId: "appActor" })
      },

      CallExpression(node) {
        if (
          node.callee.type === "Identifier" &&
          node.callee.name === "require" &&
          isAtomsModule(staticSource(node.arguments[0]))
        ) {
          context.report({ node, messageId: "appActor" })
        }
      }
    }
  }
})
