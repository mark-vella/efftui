/**
 * Composable visitor construction for Effect-first oxlint rules.
 *
 * Visitors are maps from AST node type names to Effect-returning handlers.
 * `toOxlintVisitor` runs them at the oxlint boundary.
 *
 * @since 0.1.0
 */
import type { ESTree, Visitor as OxlintVisitor } from "@oxlint/plugins";
import * as Effect from "effect/Effect";
import * as R from "effect/Record";

import { RuleContext } from "./RuleContext.ts";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * An effectful visitor handler.
 *
 * Receives an AST node and returns an `Effect<void>` that may read/write
 * `Ref` state and report diagnostics via `RuleContext`.
 *
 * @since 0.1.0
 */
export type EffectHandler<N = ESTree.Node> = {
  bivarianceHack(node: N): Effect.Effect<void, never, RuleContext>;
}["bivarianceHack"];

/**
 * A map from AST node type names (and `"NodeType:exit"` variants) to
 * effectful handlers.
 *
 * This is the internal representation — handlers accept `ESTree.Node`.
 *
 * @since 0.1.0
 */
export type EffectVisitor = {
  readonly [key: string]: EffectHandler;
};

// ---------------------------------------------------------------------------
// Conversion (internal — used by Rule.define at the runtime boundary)
// ---------------------------------------------------------------------------

/**
 * Convert an `EffectVisitor` to a plain oxlint `Visitor` by wrapping
 * each handler with the provided runner function.
 *
 * This is the runtime boundary where Effects are executed. Called once
 * per file inside `Rule.define`'s `create`.
 *
 * @internal
 */
export const toOxlintVisitor = (
  effectVisitor: EffectVisitor,
  runHandler: (effect: Effect.Effect<void, never, RuleContext>) => void,
): OxlintVisitor =>
  R.map(effectVisitor, (handler) => (node: ESTree.Node) => runHandler(handler(node)));
