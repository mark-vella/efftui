import { defineRule, type ESTree } from "@oxlint/plugins"
import { Array, Predicate, String } from "effect"

type Place =
  | { readonly kind: "view"; readonly section: string; readonly view: string }
  | { readonly kind: "wiring"; readonly section: string }
  | { readonly kind: "domain" }
  | { readonly kind: "free" }

const testFile = /\.test\.tsx?$/u

const wiringFile = /^wiring(?:\.(?:[jt]sx?|[cm][jt]s))?$/u

const freeDirectories = new Set(["app", "testing"])

const fromSrc = (filename: string) => {
  const normalized = String.replaceAll(filename, "\\", "/")
  const at = normalized.lastIndexOf("/src/")

  return at === -1 ? undefined : normalized.slice(at + "/src/".length)
}

const normalize = (segments: ReadonlyArray<string>) =>
  Array.reduce(segments, [], (resolved: ReadonlyArray<string> | undefined, segment) => {
    if (resolved === undefined || segment === "." || segment === "") return resolved

    if (segment === "..") return resolved.length === 0 ? undefined : Array.dropRight(resolved, 1)

    return Array.append(resolved, segment)
  })

const resolve = (importer: string, specifier: string) => {
  if (specifier.startsWith("@efftui/")) return normalize(String.split(specifier.slice("@efftui/".length), "/"))

  if (specifier.startsWith("./")) {
    return normalize([...Array.dropRight(String.split(importer, "/"), 1), ...String.split(specifier, "/")])
  }

  return undefined
}

const placeOf = (segments: ReadonlyArray<string>): Place => {
  const [section, second, view] = segments

  if (section === undefined || second === undefined) return { kind: "free" }

  if (second === "views" && view !== undefined) return { kind: "view", section, view }

  if (segments.length === 2 && wiringFile.test(second)) return { kind: "wiring", section }

  return { kind: "domain" }
}

const importerPlace = (path: string): Place => {
  const segments = String.split(path, "/")
  const place = placeOf(segments)

  if (place.kind === "view") return place

  if (testFile.test(path) || freeDirectories.has(segments[0] ?? "")) return { kind: "free" }

  return segments[0] === "ui" ? { kind: "domain" } : place
}

const violation = (importer: Place, target: Place) => {
  if (importer.kind === "view") {
    if (target.kind === "view" && (target.section !== importer.section || target.view !== importer.view)) {
      return "otherView"
    }

    return target.kind === "wiring" ? "wiringFromView" : undefined
  }

  if (target.kind !== "view") return undefined

  if (importer.kind === "domain") return "viewFromDomain"

  return importer.kind === "wiring" && target.section !== importer.section ? "foreignViews" : undefined
}

const staticSource = (node: ESTree.Argument | ESTree.Expression | undefined) => {
  if (node?.type === "Literal" && Predicate.isString(node.value)) return node.value

  if (node?.type === "TemplateLiteral" && node.expressions.length === 0) return node.quasis[0]?.value.cooked

  return undefined
}

export const viewBoundariesRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Keep views apart: a view imports no other view and no wiring.ts, and only its section's wiring.ts and the app root import views."
    },
    messages: {
      otherView:
        "A view gets another view's fact as a prop from the component above it, in `<section>/wiring.ts` or `src/app`. Importing another view folder couples two views' state.",
      wiringFromView:
        "Every `<section>/wiring.ts` imports its section's views, so a view importing one forms a cycle or reaches another view. Take the fact as a prop, or emit it.",
      viewFromDomain:
        "Only `<section>/wiring.ts` and `src/app` import views. Move the shared code to the section root, or connect it in wiring.",
      foreignViews: "A section's wiring connects its own views only."
    }
  },
  createOnce(context) {
    let importerPath = ""
    let importer: Place = { kind: "free" }

    const check = (node: ESTree.Node, specifier: string | null | undefined) => {
      if (specifier === null || specifier === undefined) return

      const target = resolve(importerPath, specifier)

      if (target === undefined) return

      const messageId = violation(importer, placeOf(target))

      if (messageId !== undefined) context.report({ node, messageId })
    }

    return {
      before: () => {
        const path = fromSrc(context.filename)

        if (path === undefined) return false

        importerPath = path
        importer = importerPlace(path)

        return importer.kind !== "free"
      },

      ImportDeclaration(node) {
        check(node, node.source.value)
      },

      ExportNamedDeclaration(node) {
        check(node, node.source?.value)
      },

      ExportAllDeclaration(node) {
        check(node, node.source.value)
      },

      ImportExpression(node) {
        check(node, staticSource(node.source))
      },

      CallExpression(node) {
        if (node.callee.type === "Identifier" && node.callee.name === "require") {
          check(node, staticSource(node.arguments[0]))
        }
      }
    }
  }
})
