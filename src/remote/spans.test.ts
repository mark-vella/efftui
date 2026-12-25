import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as HashMap from "effect/HashMap"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"

import { ClientId, Telemetry } from "@efftui/devtools/domain.ts"
import { SpanTreeSync, SpanTreeVersion } from "@efftui/server/Api.ts"
import { SessionEndpoint } from "@efftui/server/SessionEndpoint.ts"
import { encodedSpanTreeSync } from "@efftui/server/span-sync.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { InSession, remoteOverSession } from "@efftui/testing/remote-session.ts"
import { apiClient } from "@efftui/testing/session-api.ts"
import { SpanStore } from "@efftui/tracer/SpanStore.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import * as TracerFixtures from "@efftui/tracer/fixtures.ts"

const it = testEffect(remoteOverSession())

const encodeTree = Schema.encodeEffect(Schema.fromJsonString(Schema.toCodecJson(SpanTree.SpanTreeSchema)))

const encodeWhole = Schema.encodeEffect(Schema.fromJsonString(Schema.toCodecJson(SpanTreeSync)))

const root = (spanId: string) =>
  TracerFixtures.span({ spanId, traceId: spanId, name: spanId, status: TracerFixtures.startedAt("1") })

const child = (spanId: string, parentId: string) =>
  TracerFixtures.span({
    spanId,
    traceId: parentId,
    name: spanId,
    status: TracerFixtures.succeededBetween("2", "3"),
    parent: TracerFixtures.someParent(
      TracerFixtures.spanJson({
        spanId: parentId,
        traceId: parentId,
        name: parentId,
        status: TracerFixtures.startedAt("1"),
      }),
    ),
  })

const ingestAll = (messages: ReadonlyArray<SpanTree.Telemetry>) =>
  InSession.use((session) =>
    Effect.forEach(messages, (message) => session.spans.ingest(TracerFixtures.reported(message)), {
      concurrency: 1,
      discard: true,
    }),
  )

const spanIds = (tree: SpanTree.SpanTree) => {
  const ids = HashMap.keys(tree.nodes)

  return Array.sort(ids, Order.String)
}

const settled = Effect.gen(function* () {
  const { spans } = yield* InSession
  const sessionTree = yield* spans.tree
  const expected = yield* encodeTree(sessionTree)

  return yield* SpanStore.use((store) =>
    store.changes.pipe(
      Stream.filterEffect((tree) => encodeTree(tree).pipe(Effect.map((encoded) => encoded === expected))),
      Stream.runHead,
    ),
  )
})

const treeRoute = Effect.fnUntraced(
  function* (maybeSince: Option.Option<SpanTreeVersion>) {
    const client = yield* apiClient

    return yield* client.spans.tree({
      query: Option.match(maybeSince, { onNone: () => ({}), onSome: (version) => ({ since: version }) }),
    })
  },
  Effect.provideServiceEffect(
    SessionEndpoint,
    InSession.useSync((session) => session.endpoint),
  ),
)

describe("the remote span store", () => {
  it.live("reads the session's tree after each change", () =>
    Effect.gen(function* () {
      yield* ingestAll([root("a"), child("a1", "a")])
      const maybeSettledTree = yield* settled
      expect(Option.isSome(maybeSettledTree)).toBe(true)

      yield* ingestAll([root("b"), child("b1", "b"), TracerFixtures.spanEvent("a1", "retry", "4")])
      const maybeTree = yield* settled
      const held = yield* SpanStore.use((store) => store.tree)

      expect(Option.isSome(maybeTree)).toBe(true)
      expect(spanIds(held)).toEqual(["a", "a1", "b", "b1"])
    }),
  )

  it.live("follows a reset made through it", () =>
    Effect.gen(function* () {
      yield* ingestAll([root("a")])
      yield* settled

      yield* SpanStore.use((store) => store.reset)

      const tree = yield* SpanStore.use((store) => store.tree)

      expect(tree.roots).toEqual([])
      expect(tree.clears).toBe(1)
      const { clears } = yield* InSession.use((session) => session.spans.tree)
      expect(clears).toBe(1)
    }),
  )
})

describe("GET /api/span-tree", () => {
  it.live("sends the JSON its schema encodes, from nodes it encoded once", () =>
    Effect.gen(function* () {
      yield* ingestAll([root("a"), child("a1", "a"), TracerFixtures.spanEvent("a1", "retry", "4"), root("b")])

      const tree = yield* InSession.use((session) => session.spans.tree)
      const full = SpanTreeSync.cases.Full.make({ version: SpanTreeVersion.make(1), tree })

      const changed = SpanTreeSync.cases.Changed.make({
        since: SpanTreeVersion.make(1),
        version: SpanTreeVersion.make(2),
        tree,
        removed: ["gone"],
      })

      for (const sync of [full, changed]) {
        const whole = yield* encodeWhole(sync)

        expect(encodedSpanTreeSync(sync)).toBe(whole)
      }
    }),
  )

  it.live("sends only the spans that changed since a tree the reader holds", () =>
    Effect.gen(function* () {
      yield* ingestAll([root("a"), root("b"), child("b1", "b")])
      const first = yield* treeRoute(Option.none())

      yield* ingestAll([child("a1", "a")])
      const next = yield* treeRoute(Option.some(first.version))

      expect(SpanTreeSync.guards.Full(first)).toBe(true)
      expect(SpanTreeSync.guards.Changed(next)).toBe(true)
      expect(spanIds(next.tree)).toEqual(["a", "a1"])
      expect(next.tree.roots).toEqual(["b", "a"])
    }),
  )

  it.live("names the spans the root cap evicted", () =>
    Effect.gen(function* () {
      yield* ingestAll(Array.map(Array.range(1, SpanTree.maxRetainedRoots), (n) => root(`r${n}`)))
      const full = yield* treeRoute(Option.none())

      yield* ingestAll([root("newest")])
      const next = yield* treeRoute(Option.some(full.version))

      expect(SpanTreeSync.guards.Changed(next) ? next.removed : []).toEqual(["r1"])
      expect(spanIds(next.tree)).toEqual(["newest"])
    }),
  )

  it.live("sends the whole tree after a reset, and to a reader naming a tree it never served", () =>
    Effect.gen(function* () {
      yield* ingestAll([root("a")])
      const before = yield* treeRoute(Option.none())

      yield* InSession.use((session) => session.spans.reset)
      yield* ingestAll([root("b")])

      const afterReset = yield* treeRoute(Option.some(before.version))
      const unknown = yield* treeRoute(Option.some(SpanTreeVersion.make(9999)))

      expect(SpanTreeSync.guards.Full(afterReset)).toBe(true)
      expect(afterReset.tree.roots).toEqual(["b"])
      expect(SpanTreeSync.guards.Full(unknown)).toBe(true)
    }),
  )
})

it.live("lean entries encode escaped and Unicode values exactly and restore parents after deltas", () =>
  Effect.gen(function* () {
    const text = '雪😀\n"\\\tend'
    const parent = { ...root("parent"), name: text, attributes: new Map([["escaped", text]]) }
    const descendant = { ...child("child", "parent"), name: text, parent: Option.some(parent) }

    const orphan = TracerFixtures.span({
      spanId: "orphan",
      name: "orphan",
      parent: TracerFixtures.someParent(TracerFixtures.spanJson({ spanId: "missing", name: "missing" })),
    })

    const external = TracerFixtures.span({
      spanId: "external-child",
      name: "external-child",
      parent: TracerFixtures.someParent(TracerFixtures.externalSpanJson("external")),
    })

    yield* ingestAll([
      parent,
      descendant,
      orphan,
      external,
      { ...TracerFixtures.spanEvent("child", "event", "4"), name: text },
    ])
    yield* InSession.use((session) =>
      session.spans.ingest(TracerFixtures.reported({ ...root("departed"), spanId: text }, ClientId.make(2))),
    )
    yield* InSession.use((session) => session.spans.ingest(Telemetry.Departed({ clientId: ClientId.make(2), at: 99n })))

    const tree = yield* InSession.use((session) => session.spans.tree)
    expect(Option.exists(SpanTree.find(tree, text), (node) => SpanTree.Reporter.$is("Departed")(node.reporter))).toBe(
      true,
    )
    const full = SpanTreeSync.cases.Full.make({ version: SpanTreeVersion.make(1), tree })

    const changed = SpanTreeSync.cases.Changed.make({
      since: SpanTreeVersion.make(1),
      version: SpanTreeVersion.make(2),
      tree,
      removed: [text],
    })

    for (const sync of [full, changed]) {
      const whole = yield* encodeWhole(sync)

      expect(encodedSpanTreeSync(sync)).toBe(whole)
    }

    const route = yield* treeRoute(Option.none())
    const leanChild = yield* Effect.fromOption(SpanTree.find(route.tree, "child"))
    expect(
      SpanTree.SpanSource.$match(leanChild.source, {
        Reported: (source) =>
          Option.map(source.span.parent, (parentSpan) =>
            Match.valueTags(parentSpan, { Span: () => "full", ExternalSpan: () => "reference" }),
          ),
        Placeholder: () => Option.none(),
      }),
    ).toEqual(Option.some("reference"))
    yield* settled
    const held = yield* SpanStore.use((store) => store.tree)
    const rebuilt = yield* Effect.fromOption(SpanTree.find(held, "child"))
    expect(
      SpanTree.SpanSource.$match(rebuilt.source, {
        Reported: (source) =>
          Option.map(source.span.parent, (parentSpan) =>
            Match.valueTags(parentSpan, { Span: (sent) => sent.name, ExternalSpan: () => "external" }),
          ),
        Placeholder: () => Option.none(),
      }),
    ).toEqual(Option.some(text))

    yield* ingestAll([{ ...parent, name: "updated parent" }])
    yield* settled
    const updatedTree = yield* SpanStore.use((store) => store.tree)
    const updated = yield* Effect.fromOption(SpanTree.find(updatedTree, "child"))
    expect(
      SpanTree.SpanSource.$match(updated.source, {
        Reported: (source) =>
          Option.map(source.span.parent, (parentSpan) =>
            Match.valueTags(parentSpan, { Span: (sent) => sent.name, ExternalSpan: () => "external" }),
          ),
        Placeholder: () => Option.none(),
      }),
    ).toEqual(Option.some("updated parent"))
  }),
)
