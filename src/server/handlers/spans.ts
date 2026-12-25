import * as Array from "effect/Array"
import * as Cause from "effect/Cause"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Function from "effect/Function"
import * as Inspectable from "effect/Inspectable"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import type * as DevToolsSchema from "effect/devtools/DevToolsSchema"
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder"
import * as HttpServerResponse from "effect/http/HttpServerResponse"

import * as Api from "@efftui/server/Api.ts"
import * as Budget from "@efftui/server/budget.ts"
import { encodedSpanTreeSync, SpanTreeVersions } from "@efftui/server/span-sync.ts"
import { consumerLabel, unnamedAgent } from "@efftui/session/consumer.ts"
import { SpanStore } from "@efftui/tracer/SpanStore.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"

const DefaultRootsLimit = 50

const DefaultChildLimit = 50

const DefaultEventLimit = 50

const stateOf = SpanTree.SpanStatus.$match({
  External: () => Api.SpanState.cases.External.make({}),
  Running: (running) => Api.SpanState.cases.Running.make({ startTime: running.startTime }),
  LastSeen: (lastSeen) =>
    Api.SpanState.cases.LastSeen.make({ startTime: lastSeen.startTime, lastSeenAt: lastSeen.lastSeenAt }),
  Ended: (ended) =>
    Api.SpanState.cases.Ended.make({
      startTime: ended.startTime,
      endTime: ended.startTime + Duration.toNanosUnsafe(ended.duration),
      failed: Exit.isFailure(ended.exit),
    }),
})

const summaryOf = (node: SpanTree.SpanNode): Budget.Clipped<Api.SpanSummary> => {
  const name = Function.pipe(node, SpanTree.label, Budget.clipText)

  return {
    value: {
      spanId: node.spanId,
      traceId: SpanTree.snapshotOf(node.source).traceId,
      name: name.value,
      clientId: node.reporter.client,
      state: Function.pipe(node, SpanTree.status, stateOf),
      childCount: node.children.length,
      eventCount: node.events.length,
    },
    clipped: name.clipped,
  }
}

const rootSummaryOf =
  (tree: SpanTree.SpanTree) =>
  (node: SpanTree.SpanNode): Budget.Clipped<Api.RootSummary> => {
    const { value, clipped } = summaryOf(node)
    const { reported, running, lastSeen, ended, failed } = SpanTree.traceSpanCounts(tree, node.spanId)

    return { value: { ...value, trace: { reported, running, lastSeen, ended, failed } }, clipped }
  }

const attributeOf = ([key, value]: readonly [string, unknown]): Budget.Clipped<Api.Attribute> => {
  const clippedKey = Budget.clipText(key)
  const clippedValue = Budget.clipText(Inspectable.toStringUnknown(value, 0))

  return {
    value: { key: clippedKey.value, value: clippedValue.value },
    clipped: clippedKey.clipped + clippedValue.clipped,
  }
}

const errorsOf = (node: SpanTree.SpanNode): ReadonlyArray<Budget.Clipped<Api.SpanError>> =>
  SpanTree.SpanStatus.$match(SpanTree.status(node), {
    External: () => [],
    Running: () => [],
    LastSeen: () => [],
    Ended: (ended) =>
      Exit.match(ended.exit, {
        onSuccess: () => [],
        onFailure: (cause) =>
          cause.pipe(
            Cause.prettyErrors,
            Array.map((error) => {
              const name = Budget.clipText(error.name)
              const message = Budget.clipText(error.message)

              return { value: { name: name.value, message: message.value }, clipped: name.clipped + message.clipped }
            }),
          ),
      }),
  })

const eventOf = (event: DevToolsSchema.SpanEvent): Budget.Clipped<Api.SpanEventView> => {
  const name = Budget.clipText(event.name)
  const attributes = Function.pipe(event.attributes ?? {}, Record.toEntries, Array.map(attributeOf))

  return {
    value: {
      name: name.value,
      startTime: event.startTime,
      attributes: Array.map(attributes, (attribute) => attribute.value),
    },
    clipped: name.clipped + Budget.clippedCount(attributes),
  }
}

const rootSize = Budget.encodedSize(Api.RootSummary)

const summarySize = Budget.encodedSize(Api.SpanSummary)

const attributeSize = Budget.encodedSize(Api.Attribute)

const errorSize = Budget.encodedSize(Api.SpanError)

const eventSize = Budget.encodedSize(Api.SpanEventView)

const cursorAfter = (tree: SpanTree.SpanTree, spanId: string): Api.SpansCursor => ({
  treeRevision: tree.clears,
  after: spanId,
  remaining:
    tree.roots.length - 1 - Array.findFirstIndex(tree.roots, (id) => id === spanId).pipe(Option.getOrElse(() => -1)),
  evictedRoots: tree.evicted.roots,
})

const startAfter = (tree: SpanTree.SpanTree, maybeCursor: Option.Option<Api.SpansCursor>) =>
  Option.match(maybeCursor, {
    onNone: () => Effect.succeed(0),
    onSome: (resumed) => {
      if (resumed.treeRevision !== tree.clears) {
        return Api.CursorExpired.make({ treeRevision: tree.clears, reason: "TreeCleared" })
      }

      const behind = resumed.remaining - (tree.evicted.roots - resumed.evictedRoots)

      return Array.findFirstIndex(tree.roots, (id) => id === resumed.after).pipe(
        Option.filter((at) => tree.roots.length - 1 - at === behind),
        Option.map((at) => at + 1),
        Effect.fromOption(() => Api.CursorExpired.make({ treeRevision: tree.clears, reason: "RootsChanged" })),
      )
    },
  })

export const SpansHandlers = HttpApiBuilder.group(
  Api.Api,
  "spans",
  Effect.fn(function* (handlers) {
    const store = yield* SpanStore
    const versions = yield* SpanTreeVersions

    return handlers
      .handle(
        "list",
        Effect.fnUntraced(function* (request) {
          const tree = yield* store.tree
          const start = yield* startAfter(tree, Option.fromUndefinedOr(request.query.cursor))

          const fromClient = (node: SpanTree.SpanNode) =>
            request.query.clientId === undefined || node.reporter.client === request.query.clientId

          const roots = Function.pipe(
            tree.roots,
            Array.drop(start),
            (spanIds) => SpanTree.nodes(tree, spanIds),
            Array.filter(fromClient),
          )

          const fitted = Budget.fit({
            items: Array.map(roots, rootSummaryOf(tree)),
            limit: request.query.limit ?? DefaultRootsLimit,
            budget: Budget.ResponseByteBudget,
            size: rootSize,
          })

          const maybeNextCursor = fitted.meta.truncated
            ? Array.last(fitted.items).pipe(Option.map((last) => cursorAfter(tree, last.spanId)))
            : Option.none()

          return {
            roots: fitted.items,
            meta: {
              ...fitted.meta,
              total: Array.filter(SpanTree.nodes(tree, tree.roots), fromClient).length,
              treeRevision: tree.clears,
              evicted: tree.evicted,
              nextCursor: maybeNextCursor,
            },
          }
        }),
      )
      .handle(
        "get",
        Effect.fnUntraced(function* (request) {
          const tree = yield* store.tree

          const node = yield* Effect.fromOption(SpanTree.find(tree, request.params.spanId), () =>
            Api.SpanNotRetained.make({ spanId: request.params.spanId, treeRevision: tree.clears }),
          )

          const summary = summaryOf(node)
          const attributeItems = Function.pipe(SpanTree.attributes(node), Array.fromIterable, Array.map(attributeOf))

          const attributes = Budget.fit({
            items: attributeItems,
            limit: attributeItems.length,
            budget: Budget.ResponseByteBudget,
            size: attributeSize,
          })

          const errorItems = errorsOf(node)

          const errors = Budget.fit({
            items: errorItems,
            limit: errorItems.length,
            budget: Budget.ResponseByteBudget - attributes.bytes,
            size: errorSize,
          })

          const children = Budget.fit({
            items: Array.map(SpanTree.nodes(tree, node.children), summaryOf),
            limit: request.query.childLimit ?? DefaultChildLimit,
            budget: Budget.ResponseByteBudget - attributes.bytes - errors.bytes,
            size: summarySize,
          })

          const newestEvents = Budget.fit({
            items: Function.pipe(node.events, Array.map(eventOf), Array.reverse),
            limit: request.query.eventLimit ?? DefaultEventLimit,
            budget: Budget.ResponseByteBudget - attributes.bytes - errors.bytes - children.bytes,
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
      .handle("tree", (request) =>
        versions
          .since(Option.fromUndefinedOr(request.query.since))
          .pipe(
            Effect.map((sync) =>
              HttpServerResponse.text(encodedSpanTreeSync(sync), { contentType: "application/json" }),
            ),
          ),
      )
      .handle(
        "reset",
        Effect.fnUntraced(function* (request) {
          yield* store.reset
          yield* Effect.logInfo("Span tree reset").pipe(
            Effect.annotateLogs({
              "session.consumer": consumerLabel(request.headers[Api.ConsumerHeader] ?? unnamedAgent),
            }),
          )

          return yield* store.tree.pipe(Effect.map((tree) => ({ treeRevision: tree.clears, evicted: tree.evicted })))
        }),
      )
  }),
)
