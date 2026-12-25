import * as Array from "effect/Array"
import * as Context from "effect/Context"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as HashMap from "effect/HashMap"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"

import { SpanStore, throttledTrees } from "@efftui/tracer/SpanStore.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"

import { SpanTreeSync, SpanTreeVersion } from "./Api.ts"

/** How many served trees the session keeps for readers asking what changed since one of them. */
export const RetainedSpanTrees = Context.Reference<number>("efftui/server/RetainedSpanTrees", {
  defaultValue: () => 64,
})

const Sync = Data.taggedEnum<SpanTreeSync>()

type Served = { readonly version: SpanTreeVersion; readonly tree: SpanTree.SpanTree }

const changedSince = (base: SpanTree.SpanTree, tree: SpanTree.SpanTree) => ({
  nodes: HashMap.filter(tree.nodes, (node, spanId) => {
    const maybeBefore = HashMap.get(base.nodes, spanId)

    return Option.isNone(maybeBefore) || maybeBefore.value !== node
  }),
  removed: base.nodes.pipe(
    HashMap.keys,
    Array.fromIterable,
    Array.filter((spanId) => !HashMap.has(tree.nodes, spanId)),
  ),
})

const encodeEntry = Schema.encodeResult(Schema.fromJsonString(Schema.toCodecJson(SpanTree.SpanNodeEntry)))

const encodeSync = Schema.encodeResult(Schema.fromJsonString(Schema.toCodecJson(SpanTreeSync)))

const encodedEntry = Function.memoize((node: SpanTree.SpanNode) =>
  encodeEntry([node.spanId, node]).pipe(Result.getOrThrow),
)

/** `sync` as the JSON its schema encodes it to. */
export const encodedSpanTreeSync = (sync: SpanTreeSync) => {
  const envelope = encodeSync({ ...sync, tree: { ...sync.tree, nodes: HashMap.empty() } }).pipe(Result.getOrThrow)

  const entries = sync.tree.nodes.pipe(
    HashMap.toEntries,
    Array.map(([, node]) => encodedEntry(node)),
    Array.join(","),
  )

  return envelope.replace(`"nodes":[]`, () => `"nodes":[${entries}]`)
}

/**
 * The span tree as `GET /api/span-tree` serves it. Each distinct tree it serves gets the next version, and the last
 * `RetainedSpanTrees` of them stay retained. A reader that names a retained version of the same tree revision gets only
 * what changed since; any other reader gets the whole tree.
 */
export class SpanTreeVersions extends Context.Service<
  SpanTreeVersions,
  { readonly since: (maybeVersion: Option.Option<SpanTreeVersion>) => Effect.Effect<SpanTreeSync> }
>()("@markvella/efftui/server/span-sync/SpanTreeVersions") {}

export const spanTreeVersionsLayer = Layer.effect(
  SpanTreeVersions,
  Effect.gen(function* () {
    const store = yield* SpanStore
    const retained = yield* RetainedSpanTrees
    const served = yield* Ref.make<ReadonlyArray<Served>>([])

    yield* throttledTrees(store.changes).pipe(
      Stream.runForEach((tree) => Effect.sync(() => HashMap.forEach(tree.nodes, encodedEntry))),
      Effect.forkScoped,
    )

    const serve = (tree: SpanTree.SpanTree) =>
      Ref.modify(served, (trees) => {
        const maybeLatest = Array.last(trees)

        if (Option.isSome(maybeLatest) && maybeLatest.value.tree === tree) {
          return [{ current: maybeLatest.value, trees }, trees]
        }

        const current = {
          version: SpanTreeVersion.make(
            Option.match(maybeLatest, { onNone: () => 1, onSome: (last) => last.version + 1 }),
          ),
          tree,
        }

        const next = Function.pipe(trees, Array.append(current), Array.takeRight(retained))

        return [{ current, trees: next }, next]
      })

    const since = Effect.fn("SpanTreeVersions.since")(function* (maybeVersion: Option.Option<SpanTreeVersion>) {
      const tree = yield* store.tree
      const { current, trees } = yield* serve(tree)

      const maybeBase = Option.flatMap(maybeVersion, (wanted) =>
        Array.findFirst(
          trees,
          (candidate) => candidate.version === wanted && candidate.tree.clears === current.tree.clears,
        ),
      )

      yield* Effect.annotateCurrentSpan({ version: current.version, since: Option.getOrNull(maybeVersion) })

      return Option.match(maybeBase, {
        onNone: (): SpanTreeSync => Sync.Full({ version: current.version, tree: current.tree }),
        onSome: (from): SpanTreeSync => {
          const { nodes, removed } = changedSince(from.tree, current.tree)

          return Sync.Changed({
            since: from.version,
            version: current.version,
            tree: { ...current.tree, nodes },
            removed,
          })
        },
      })
    })

    return SpanTreeVersions.of({ since })
  }),
)
