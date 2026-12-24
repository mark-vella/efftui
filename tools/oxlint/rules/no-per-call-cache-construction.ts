/** Construct shared caches in their owning layer, not on every operation call. */
import type { ESTree } from "@oxlint/plugins";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as Diagnostic from "../shared/effect-oxlint/Diagnostic.ts";
import * as Rule from "../shared/effect-oxlint/Rule.ts";
import { RuleContext } from "../shared/effect-oxlint/RuleContext.ts";
import { enclosingEffectProgram } from "../shared/effect-rules/_effect-context.ts";
import { importedNamespaces, isStaticMember, visibleNamespaces } from "../shared/effect-rules/_effect-namespaces.ts";

const cachedEffectOperations = new Set(["cached", "cachedInvalidateWithTTL", "cachedWithTTL"]);
const cacheConstructors = new Set(["make", "makeWith"]);

const isOperation = (
  node: ESTree.Expression,
  namespaces: ReadonlySet<string>,
  operations: ReadonlySet<string>,
): boolean => {
  for (const operation of operations) {
    if (isStaticMember(node, namespaces, operation)) return true;
  }
  return false;
};

export const noPerCallCacheConstructionRule = Rule.define({
  name: "no-per-call-cache-construction",
  meta: Rule.meta({
    type: "suggestion",
    description: "Construct shared caches once in their owning layer.",
  }),
  create: function* () {
    const ctx = yield* RuleContext;
    const effectNamespaces = new Set(["Effect"]);
    const cacheNamespaces = new Set(["Cache"]);

    return {
      ImportDeclaration: (node) => {
        if (node.type !== "ImportDeclaration") return Effect.void;
        for (const name of importedNamespaces(node, "Effect", "effect/Effect")) {
          effectNamespaces.add(name);
        }
        for (const name of importedNamespaces(node, "Cache", "effect/Cache")) {
          cacheNamespaces.add(name);
        }
        return Effect.void;
      },
      CallExpression: (node) => {
        if (node.type !== "CallExpression" || node.callee.type === "Super") return Effect.void;
        const effects = visibleNamespaces(ctx, node, effectNamespaces);
        const insideOperation = Option.exists(
          enclosingEffectProgram(node, effects),
          ([, kind]) => kind !== "gen",
        );
        if (!insideOperation) return Effect.void;
        const caches = visibleNamespaces(ctx, node, cacheNamespaces);
        const constructsCache =
          isOperation(node.callee, effects, cachedEffectOperations) ||
          isOperation(node.callee, caches, cacheConstructors);
        if (!constructsCache) return Effect.void;
        return ctx.report(
          Diagnostic.make({
            node,
            message:
              "Construct this cache once in its owning layer. Creating it inside an Effect operation creates new cache state on every call.",
          }),
        );
      },
    };
  },
});
