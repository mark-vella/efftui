import * as Array from "effect/Array"
import * as Cause from "effect/Cause"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Inspectable from "effect/Inspectable"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import type * as DevToolsSchema from "effect/devtools/DevToolsSchema"
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder"
import * as HttpServerResponse from "effect/http/HttpServerResponse"

import {
  Api,
  Attribute as AttributeSchema,
  ConsumerHeader,
  CursorExpired,
  RootSummary,
  SpanError as SpanErrorSchema,
  SpanEventView as SpanEventSchema,
  SpanNotRetained,
  SpanState,
  SpanSummary,
} from "@efftui/server/Api.ts"
import type { Attribute, SpanError, SpanEventView, SpansCursor } from "@efftui/server/Api.ts"
import { clippedCount, clipText, encodedSize, fit, ResponseByteBudget } from "@efftui/server/budget.ts"
import type { Clipped } from "@efftui/server/budget.ts"
import { encodedSpanTreeSync, SpanTreeVersions } from "@efftui/server/span-sync.ts"
import { consumerLabel, unnamedAgent } from "@efftui/session/consumer.ts"
import { SpanStore } from "@efftui/tracer/SpanStore.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"

const DefaultRootsLimit = 50

const DefaultChildLimit = 50

const DefaultEventLimit = 50

const stateOf = SpanTree.SpanStatus.$match({
  External: (): SpanState => SpanState.cases.External.make({}),
  Running: ({ startTime }): SpanState => SpanState.cases.Running.make({ startTime }),
  LastSeen: ({ startTime, lastSeenAt }): SpanState => SpanState.cases.LastSeen.make({ startTime, lastSeenAt }),
  Ended: ({ startTime, duration, exit }): SpanState =>
    SpanState.cases.Ended.make({
      startTime,
      endTime: startTime + Duration.toNanosUnsafe(duration),
      failed: Exit.isFailure(exit),
    }),
})

const summaryOf = (node: SpanTree.SpanNode): Clipped<SpanSummary> => {
  const name = clipText(SpanTree.label(node))

  return {
    value: {
      spanId: node.spanId,
      traceId: SpanTree.snapshotOf(node.source).traceId,
      name: name.value,
      clientId: node.reporter.client,
      state: stateOf(SpanTree.status(node)),
      childCount: node.children.length,
      eventCount: node.events.length,
    },
    clipped: name.clipped,
  }
}

const rootSummaryOf =
  (tree: SpanTree.SpanTree) =>
  (node: SpanTree.SpanNode): Clipped<RootSummary> => {
    const { value, clipped } = summaryOf(node)
    const { reported, running, lastSeen, ended, failed } = SpanTree.traceSpanCounts(tree, node.spanId)

    return { value: { ...value, trace: { reported, running, lastSeen, ended, failed } }, clipped }
  }

const attributeOf = ([key, value]: readonly [string, unknown]): Clipped<Attribute> => {
  const clippedKey = clipText(key)
  const clippedValue = clipText(Inspectable.toStringUnknown(value, 0))

  return {
    value: { key: clippedKey.value, value: clippedValue.value },
    clipped: clippedKey.clipped + clippedValue.clipped,
  }
}

const errorsOf = (node: SpanTree.SpanNode): ReadonlyArray<Clipped<SpanError>> =>
  SpanTree.SpanStatus.$match(SpanTree.status(node), {
    External: () => [],
    Running: () => [],
    LastSeen: () => [],
    Ended: ({ exit }) =>
      Exit.match(exit, {
        onSuccess: () => [],
        onFailure: (cause) =>
          cause.pipe(
            Cause.prettyErrors,
            Array.map((error) => {
              const name = clipText(error.name)
              const message = clipText(error.message)

              return { value: { name: name.value, message: message.value }, clipped: name.clipped + message.clipped }
            }),
          ),
      }),
  })

const eventOf = (event: DevToolsSchema.SpanEvent): Clipped<SpanEventView> => {
  const name = clipText(event.name)
  const attributes = Array.map(Record.toEntries(event.attributes ?? {}), attributeOf)

  return {
    value: { name: name.value, startTime: event.startTime, attributes: Array.map(attributes, ({ value }) => value) },
    clipped: name.clipped + clippedCount(attributes),
  }
}

const rootSize = encodedSize(RootSummary)

const summarySize = encodedSize(SpanSummary)

const attributeSize = encodedSize(AttributeSchema)

const errorSize = encodedSize(SpanErrorSchema)

const eventSize = encodedSize(SpanEventSchema)

const cursorAfter = (tree: SpanTree.SpanTree, spanId: string): SpansCursor => ({
  treeRevision: tree.clears,
  after: spanId,
  remaining:
    tree.roots.length -
    1 -
    Option.getOrElse(
      Array.findFirstIndex(tree.roots, (id) => id === spanId),
      () => -1,
    ),
  evictedRoots: tree.evicted.roots,
})

const startAfter = (tree: SpanTree.SpanTree, cursor: Option.Option<SpansCursor>) =>
  Option.match(cursor, {
    onNone: () => Effect.succeed(0),
    onSome: ({ treeRevision, after, remaining, evictedRoots }) => {
      if (treeRevision !== tree.clears) {
        return Effect.fail(CursorExpired.make({ treeRevision: tree.clears, reason: "TreeCleared" }))
      }

      const behind = remaining - (tree.evicted.roots - evictedRoots)

      const index = Option.filter(
        Array.findFirstIndex(tree.roots, (id) => id === after),
        (at) => tree.roots.length - 1 - at === behind,
      )

      return Option.match(index, {
        onNone: () => Effect.fail(CursorExpired.make({ treeRevision: tree.clears, reason: "RootsChanged" })),
        onSome: (at) => Effect.succeed(at + 1),
      })
    },
  })

export const SpansHandlers = HttpApiBuilder.group(
  Api,
  "spans",
  Effect.fn(function* (handlers) {
    const store = yield* SpanStore
    const versions = yield* SpanTreeVersions

    return handlers
      .handle(
        "list",
        Effect.fnUntraced(function* ({ query }) {
          const tree = yield* store.tree
          const start = yield* startAfter(tree, Option.fromUndefinedOr(query.cursor))

          const fromClient = (node: SpanTree.SpanNode) =>
            query.clientId === undefined || node.reporter.client === query.clientId

          const roots = Array.filter(SpanTree.nodes(tree, Array.drop(tree.roots, start)), fromClient)

          const fitted = fit({
            items: Array.map(roots, rootSummaryOf(tree)),
            limit: query.limit ?? DefaultRootsLimit,
            budget: ResponseByteBudget,
            size: rootSize,
          })

          const nextCursor = fitted.meta.truncated
            ? Option.map(Array.last(fitted.items), (last) => cursorAfter(tree, last.spanId))
            : Option.none()

          return {
            roots: fitted.items,
            meta: {
              ...fitted.meta,
              total: Array.filter(SpanTree.nodes(tree, tree.roots), fromClient).length,
              treeRevision: tree.clears,
              evicted: tree.evicted,
              nextCursor,
            },
          }
        }),
      )
      .handle(
        "get",
        Effect.fnUntraced(function* ({ params, query }) {
          const tree = yield* store.tree

          const node = yield* Effect.fromOption(SpanTree.find(tree, params.spanId), () =>
            SpanNotRetained.make({ spanId: params.spanId, treeRevision: tree.clears }),
          )

          const summary = summaryOf(node)
          const attributeItems = Array.map(Array.fromIterable(SpanTree.attributes(node)), attributeOf)

          const attributes = fit({
            items: attributeItems,
            limit: attributeItems.length,
            budget: ResponseByteBudget,
            size: attributeSize,
          })

          const errorItems = errorsOf(node)

          const errors = fit({
            items: errorItems,
            limit: errorItems.length,
            budget: ResponseByteBudget - attributes.bytes,
            size: errorSize,
          })

          const children = fit({
            items: Array.map(SpanTree.nodes(tree, node.children), summaryOf),
            limit: query.childLimit ?? DefaultChildLimit,
            budget: ResponseByteBudget - attributes.bytes - errors.bytes,
            size: summarySize,
          })

          const newestEvents = fit({
            items: Array.reverse(Array.map(node.events, eventOf)),
            limit: query.eventLimit ?? DefaultEventLimit,
            budget: ResponseByteBudget - attributes.bytes - errors.bytes - children.bytes,
            size: eventSize,
          })

          return {
            span: { ...summary.value, parentId: SpanTree.parentId(node) },
            attributes: { items: attributes.items, meta: attributes.meta },
            errors: { items: errors.items, meta: errors.meta },
            children: { items: children.items, meta: children.meta },
            events: { items: Array.reverse(newestEvents.items), meta: newestEvents.meta },
            meta: { treeRevision: tree.clears, evicted: tree.evicted, clippedValues: summary.clipped },
          }
        }),
      )
      .handle("tree", ({ query }) =>
        versions
          .since(Option.fromUndefinedOr(query.since))
          .pipe(
            Effect.map((sync) =>
              HttpServerResponse.text(encodedSpanTreeSync(sync), { contentType: "application/json" }),
            ),
          ),
      )
      .handle(
        "reset",
        Effect.fnUntraced(function* ({ headers }) {
          yield* store.reset
          yield* Effect.logInfo("Span tree reset").pipe(
            Effect.annotateLogs({ "session.consumer": consumerLabel(headers[ConsumerHeader] ?? unnamedAgent) }),
          )

          const tree = yield* store.tree

          return { treeRevision: tree.clears, evicted: tree.evicted }
        }),
      )
  }),
)
