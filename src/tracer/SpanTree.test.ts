import { describe, expect, test } from "bun:test"
import * as Array from "effect/Array"
import * as Duration from "effect/Duration"
import * as Exit from "effect/Exit"
import * as HashSet from "effect/HashSet"
import * as Option from "effect/Option"

import { ClientId } from "@efftui/devtools/domain.ts"

import * as SpanTree from "./SpanTree.ts"
import {
  externalSpanJson,
  failedBetween,
  ingestReported,
  someParent,
  span,
  spanEvent,
  spanJson,
  startedAt,
  succeededBetween,
} from "./fixtures.ts"

const build = (messages: ReadonlyArray<SpanTree.Telemetry>) => Array.reduce(messages, SpanTree.empty, ingestReported)

const outline = (tree: SpanTree.SpanTree, expanded: ReadonlyArray<string>) =>
  Array.map(
    SpanTree.visibleRows(tree, HashSet.fromIterable(expanded)),
    (row) => `${"  ".repeat(row.depth)}${SpanTree.label(row.node)}`,
  )

const nodeOf = (tree: SpanTree.SpanTree, spanId: string) => Option.getOrThrow(SpanTree.find(tree, spanId))

const isPlaceholder = (tree: SpanTree.SpanTree, spanId: string) =>
  SpanTree.SpanSource.$is("Placeholder")(nodeOf(tree, spanId).source)

const statusOf = (tree: SpanTree.SpanTree, spanId: string) =>
  SpanTree.SpanStatus.$match(SpanTree.status(nodeOf(tree, spanId)), {
    External: () => "external",
    Running: () => "running",
    LastSeen: ({ lastSeenAt }) => `last seen at ${lastSeenAt}`,
    Ended: ({ duration }) => Duration.toNanosUnsafe(duration),
  })

const failureOf = (tree: SpanTree.SpanTree, spanId: string) =>
  SpanTree.SpanStatus.$match(SpanTree.status(nodeOf(tree, spanId)), {
    External: () => Option.none(),
    Running: () => Option.none(),
    LastSeen: () => Option.none(),
    Ended: ({ exit }) => Exit.findErrorOption(exit),
  })

const rootJson = spanJson({ spanId: "root", name: "root" })

const childOfRoot = span({ spanId: "child", name: "child", parent: someParent(rootJson) })

describe("SpanTree.ingest", () => {
  test("a child arriving before its parent registers the embedded parent as a placeholder root", () => {
    const tree = build([childOfRoot])

    expect(tree.roots).toEqual(["root"])
    expect(isPlaceholder(tree, "root")).toBe(true)
    expect(outline(tree, ["root"])).toEqual(["root", "  child"])
  })

  test("the real parent replaces its placeholder and keeps the children linked", () => {
    const tree = build([
      childOfRoot,
      span({ spanId: "root", name: "root", status: succeededBetween("1000", "3500000") }),
    ])

    expect(tree.roots).toEqual(["root"])
    expect(isPlaceholder(tree, "root")).toBe(false)
    expect(statusOf(tree, "root")).toBe(3_499_000n)
    expect(outline(tree, ["root"])).toEqual(["root", "  child"])
  })

  test("a stale parent copy embedded in a later child does not regress the reported parent", () => {
    const tree = build([span({ spanId: "root", name: "root", status: succeededBetween("1000", "2000") }), childOfRoot])

    expect(isPlaceholder(tree, "root")).toBe(false)
    expect(statusOf(tree, "root")).toBe(1000n)
  })

  test("a placeholder takes the newer copy embedded by a later child while its own snapshot never arrives", () => {
    const tree = build([
      span({ spanId: "a", name: "a", parent: someParent(spanJson({ spanId: "parent", name: "parent" })) }),
      span({
        spanId: "b",
        name: "b",
        parent: someParent(spanJson({ spanId: "parent", name: "parent", status: succeededBetween("1000", "5000") })),
      }),
    ])

    expect(isPlaceholder(tree, "parent")).toBe(true)
    expect(statusOf(tree, "parent")).toBe(4000n)
    expect(outline(tree, ["parent"])).toEqual(["parent", "  b", "  a"])
  })

  test("a placeholder takes the newer copy embedded by a known child's later snapshot", () => {
    const tree = build([
      span({ spanId: "a", name: "a", parent: someParent(spanJson({ spanId: "parent", name: "parent" })) }),
      span({
        spanId: "a",
        name: "a",
        status: succeededBetween("1000", "2000"),
        parent: someParent(spanJson({ spanId: "parent", name: "parent", status: succeededBetween("1000", "1500") })),
      }),
    ])

    expect(isPlaceholder(tree, "parent")).toBe(true)
    expect(statusOf(tree, "parent")).toBe(500n)
    expect(outline(tree, ["parent"])).toEqual(["parent", "  a"])
  })

  test("an external copy of a span does not replace its span placeholder", () => {
    const external = someParent(externalSpanJson("x"))

    const tree = build([
      span({ spanId: "r", name: "r" }),
      span({ spanId: "b1", name: "b1", parent: external }),
      span({
        spanId: "a1",
        name: "a1",
        parent: someParent(
          spanJson({ spanId: "x", name: "x", parent: someParent(spanJson({ spanId: "r", name: "r" })) }),
        ),
      }),
      span({ spanId: "b1", name: "b1", status: succeededBetween("1000", "2000"), parent: external }),
    ])

    expect(tree.roots).toEqual(["r"])
    expect(outline(tree, ["r", "x"])).toEqual(["r", "  x", "    a1", "    b1"])
  })

  test("an external parent becomes an External Span root without a status", () => {
    const tree = build([span({ spanId: "child", name: "child", parent: someParent(externalSpanJson("remote")) })])

    expect(outline(tree, ["remote"])).toEqual(["External Span", "  child"])
    expect(statusOf(tree, "remote")).toBe("external")
  })

  test("an external root reported later with a parent moves under that parent", () => {
    const tree = build([
      span({ spanId: "child", name: "child", parent: someParent(externalSpanJson("remote")) }),
      span({ spanId: "remote", name: "remote", parent: someParent(rootJson) }),
    ])

    expect(tree.roots).toEqual(["root"])
    expect(outline(tree, ["root", "remote"])).toEqual(["root", "  remote", "    child"])
  })

  test("the Ended snapshot replaces the attributes and status of the Started snapshot", () => {
    const tree = build([
      span({ spanId: "root", name: "root", attributes: `[["phase","start"]]` }),
      span({
        spanId: "root",
        name: "root",
        attributes: `[["k",1]]`,
        status: failedBetween("1000", "1000000000", "boom"),
      }),
    ])

    expect(SpanTree.attributes(nodeOf(tree, "root"))).toEqual(new Map([["k", 1]]))
    expect(statusOf(tree, "root")).toBe(999_999_000n)
    expect(failureOf(tree, "root")).toEqual(Option.some("boom"))
  })

  test("a started span reports Running", () => {
    const tree = build([span({ spanId: "root", name: "root", status: startedAt("1000") })])

    expect(statusOf(tree, "root")).toBe("running")
  })

  test("span events attach to their span in arrival order with offsets from the span start", () => {
    const tree = build([
      span({ spanId: "root", name: "root" }),
      spanEvent("root", "first", "1500"),
      spanEvent("root", "second", "2001000"),
    ])

    const node = nodeOf(tree, "root")

    expect(Array.map(node.events, (event) => event.name)).toEqual(["first", "second"])
    expect(
      Array.map(node.events, (event) => Option.map(SpanTree.eventOffset(node, event), Duration.toNanosUnsafe)),
    ).toEqual([Option.some(500n), Option.some(2_000_000n)])
  })

  test("an event for an unknown span is dropped", () => {
    const tree = build([span({ spanId: "root", name: "root" }), spanEvent("missing", "lost", "1500")])

    expect(SpanTree.find(tree, "missing")).toEqual(Option.none())
    expect(nodeOf(tree, "root").events).toEqual([])
  })

  test("an event beyond the per-span limit drops the oldest event", () => {
    const tree = build([
      span({ spanId: "root", name: "root" }),
      ...Array.makeBy(1001, (index) => spanEvent("root", `event-${index}`, `${2000 + index}`)),
    ])

    const events = nodeOf(tree, "root").events

    expect(events.length).toBe(1000)
    expect([events[0]?.name, events[999]?.name]).toEqual(["event-1", "event-1000"])
    expect(tree.evicted).toEqual({ roots: 0, children: 0, events: 1 })
  })

  test("a child beyond the per-span limit evicts the oldest child with its subtree", () => {
    const rootParent = someParent(rootJson)

    const tree = build([
      span({ spanId: "root", name: "root" }),
      ...Array.makeBy(1001, (index) => span({ spanId: `child-${index}`, name: `child-${index}`, parent: rootParent })),
      span({
        spanId: "grandchild",
        name: "grandchild",
        parent: someParent(spanJson({ spanId: "child-1", name: "child-1", parent: rootParent })),
      }),
      span({ spanId: "child-1001", name: "child-1001", parent: rootParent }),
    ])

    const children = nodeOf(tree, "root").children

    expect(children.length).toBe(1000)
    expect([children[0], children[999]]).toEqual(["child-1001", "child-2"])
    expect(SpanTree.find(tree, "child-0")).toEqual(Option.none())
    expect(SpanTree.find(tree, "child-1")).toEqual(Option.none())
    expect(SpanTree.find(tree, "grandchild")).toEqual(Option.none())
    expect(tree.evicted).toEqual({ roots: 0, children: 2, events: 0 })
  })

  test("roots are newest first and a root beyond the limit evicts the oldest root with its subtree", () => {
    const rootIds = Array.makeBy(SpanTree.maxRetainedRoots + 1, (index) => `root-${index}`)

    const tree = build(
      Array.flatMap(rootIds, (spanId) => [
        span({ spanId, name: spanId }),
        span({ spanId: `${spanId}-child`, name: "child", parent: someParent(spanJson({ spanId, name: spanId })) }),
      ]),
    )

    expect(tree.roots.length).toBe(500)
    expect(tree.roots[0]).toBe("root-500")
    expect(tree.roots[499]).toBe("root-1")
    expect(SpanTree.find(tree, "root-0")).toEqual(Option.none())
    expect(SpanTree.find(tree, "root-0-child")).toEqual(Option.none())
    expect(outline(tree, ["root-1"]).slice(-2)).toEqual(["root-1", "  child"])
    expect(tree.evicted).toEqual({ roots: 1, children: 0, events: 0 })
  })

  test("clearing the tree starts a new revision with no evictions", () => {
    const full = build(
      Array.makeBy(SpanTree.maxRetainedRoots + 3, (index) => span({ spanId: `root-${index}`, name: "root" })),
    )

    const cleared = SpanTree.cleared(full)

    expect([full.clears, full.evicted]).toEqual([0, { roots: 3, children: 0, events: 0 }])
    expect([cleared.clears, cleared.evicted]).toEqual([1, { roots: 0, children: 0, events: 0 }])
  })
})

const keptNodes = (before: SpanTree.SpanTree, after: SpanTree.SpanTree) =>
  Array.filter(["root", "branch", "sibling", "other"], (spanId) => nodeOf(before, spanId) === nodeOf(after, spanId))

describe("SpanTree node identity", () => {
  const branchJson = spanJson({ spanId: "branch", name: "branch", parent: someParent(rootJson) })

  const twoTraces = build([
    span({ spanId: "root", name: "root" }),
    span({ spanId: "branch", name: "branch", parent: someParent(rootJson) }),
    span({ spanId: "sibling", name: "sibling", parent: someParent(rootJson) }),
    span({ spanId: "other", name: "other" }),
  ])

  test("a span arriving deep in a trace replaces the node of each ancestor and keeps every node outside its path", () => {
    const after = ingestReported(twoTraces, span({ spanId: "leaf", name: "leaf", parent: someParent(branchJson) }))

    expect(keptNodes(twoTraces, after)).toEqual(["sibling", "other"])
  })

  test("an event on a span replaces the node of each ancestor", () => {
    const after = ingestReported(twoTraces, spanEvent("branch", "retry", "2000"))

    expect(keptNodes(twoTraces, after)).toEqual(["sibling", "other"])
  })

  test("a span that moves to another parent replaces the nodes above its old parent too", () => {
    const before = ingestReported(twoTraces, span({ spanId: "leaf", name: "leaf", parent: someParent(branchJson) }))

    const after = ingestReported(
      before,
      span({ spanId: "leaf", name: "leaf", parent: someParent(spanJson({ spanId: "other", name: "other" })) }),
    )

    expect(keptNodes(before, after)).toEqual(["sibling"])
    expect(outline(after, ["root", "branch", "other"])).toEqual(["other", "  leaf", "root", "  sibling", "  branch"])
  })

  test("two spans that name each other as parents still take an event", () => {
    const aJson = spanJson({ spanId: "a", name: "a", parent: someParent(spanJson({ spanId: "b", name: "b" })) })

    const looped = build([
      span({ spanId: "a", name: "a", parent: someParent(spanJson({ spanId: "b", name: "b" })) }),
      span({ spanId: "b", name: "b", parent: someParent(aJson) }),
      spanEvent("a", "tick", "2000"),
    ])

    expect(Array.map(nodeOf(looped, "a").events, (event) => event.name)).toEqual(["tick"])
  })
})

describe("SpanTree.visibleRows", () => {
  const nested = build([
    span({ spanId: "a", name: "a" }),
    span({ spanId: "b", name: "b", parent: someParent(spanJson({ spanId: "a", name: "a" })) }),
    span({
      spanId: "c",
      name: "c",
      parent: someParent(
        spanJson({ spanId: "b", name: "b", parent: someParent(spanJson({ spanId: "a", name: "a" })) }),
      ),
    }),
    span({ spanId: "d", name: "d", parent: someParent(spanJson({ spanId: "a", name: "a" })) }),
    span({ spanId: "e", name: "e" }),
  ])

  test("collapsed roots show only the roots, newest first", () => {
    expect(outline(nested, [])).toEqual(["e", "a"])
  })

  test("expanding a span shows its children newest first one level deeper", () => {
    expect(outline(nested, ["a"])).toEqual(["e", "a", "  d", "  b"])
    expect(outline(nested, ["a", "b"])).toEqual(["e", "a", "  d", "  b", "    c"])
  })

  test("an expanded span under a collapsed ancestor stays hidden", () => {
    expect(outline(nested, ["b"])).toEqual(["e", "a"])
  })

  test("rows report whether the span has children and is expanded", () => {
    const rows = SpanTree.visibleRows(nested, HashSet.make("a"))

    expect(
      Array.map(rows, ({ node, depth, hasChildren, isExpanded }) => [node.spanId, depth, hasChildren, isExpanded]),
    ).toEqual([
      ["e", 0, false, false],
      ["a", 0, true, true],
      ["d", 1, false, false],
      ["b", 1, true, false],
    ])
  })
})

const fromClients = (messages: ReadonlyArray<readonly [ClientId, SpanTree.Telemetry]>) =>
  Array.reduce(messages, SpanTree.empty, (tree, [client, message]) => SpanTree.ingest(tree, message, client))

describe("SpanTree.departed", () => {
  const gone = ClientId.make(7)
  const staying = ClientId.make(8)

  const parentJson = spanJson({ spanId: "parent", name: "parent", status: startedAt("100") })

  const mixed = fromClients([
    [gone, span({ spanId: "parent", name: "parent", status: startedAt("100") })],
    [gone, span({ spanId: "child", name: "child", status: startedAt("200"), parent: someParent(parentJson) })],
    [gone, span({ spanId: "done", traceId: "trace-2", name: "done", status: succeededBetween("100", "400") })],
    [staying, span({ spanId: "other", traceId: "trace-3", name: "other", status: startedAt("100") })],
    [gone, span({ spanId: "late", traceId: "trace-4", name: "late", status: startedAt("9000") })],
  ])

  test("turns the departed client's running spans into last seen at the departure, and leaves every other span as it was", () => {
    const after = SpanTree.departed(mixed, gone, 5000n)

    expect(Array.map(["parent", "child", "done", "other", "late"], (spanId) => statusOf(after, spanId))).toEqual([
      "last seen at 5000",
      "last seen at 5000",
      300n,
      "running",
      "last seen at 9000",
    ])
    expect(SpanTree.spanCounts(after)).toEqual({
      traces: 4,
      reported: 5,
      running: 1,
      lastSeen: 3,
      ended: 1,
      failed: 0,
    })
  })

  test("gives each changed span's ancestors a new node, keeps the nodes when nothing ran, and takes a client's first departure only", () => {
    const after = SpanTree.departed(mixed, gone, 5000n)
    const ended = fromClients([[gone, span({ spanId: "done", name: "done", status: succeededBetween("1", "2") })]])

    expect(nodeOf(after, "parent")).not.toBe(nodeOf(mixed, "parent"))
    expect(nodeOf(after, "other")).toBe(nodeOf(mixed, "other"))
    expect(SpanTree.departed(ended, gone, 5000n).nodes).toBe(ended.nodes)
    expect(SpanTree.departed(after, gone, 6000n)).toBe(after)
  })

  test("a span its client reported before leaving, but that arrives after the departure, stops at the departure too", () => {
    const reports: ReadonlyArray<readonly [ClientId, SpanTree.Telemetry]> = [
      [gone, span({ spanId: "parent", name: "parent", status: startedAt("100") })],
      [gone, span({ spanId: "child", name: "child", status: startedAt("200"), parent: someParent(parentJson) })],
      [gone, span({ spanId: "done", traceId: "trace-2", name: "done", status: succeededBetween("100", "400") })],
      [staying, span({ spanId: "other", traceId: "trace-3", name: "other", status: startedAt("100") })],
    ]

    const departedFirst = Array.reduce(
      reports,
      SpanTree.departed(SpanTree.empty, gone, 5000n),
      (tree, [client, message]) => SpanTree.ingest(tree, message, client),
    )

    const departedLast = SpanTree.departed(fromClients(reports), gone, 5000n)
    const spanIds = ["parent", "child", "done", "other"]

    expect(Array.map(spanIds, (spanId) => statusOf(departedFirst, spanId))).toEqual([
      "last seen at 5000",
      "last seen at 5000",
      300n,
      "running",
    ])
    expect(Array.map(spanIds, (spanId) => statusOf(departedLast, spanId))).toEqual(
      Array.map(spanIds, (spanId) => statusOf(departedFirst, spanId)),
    )
  })

  test("a client that left before the spans were cleared still stops the spans it reported after the clear", () => {
    const cleared = SpanTree.cleared(SpanTree.departed(mixed, gone, 5000n))
    const after = SpanTree.ingest(cleared, span({ spanId: "late", name: "late", status: startedAt("100") }), gone)

    expect(statusOf(after, "late")).toBe("last seen at 5000")
  })

  test("a span another client reports again after its first client left runs again", () => {
    const after = SpanTree.ingest(
      SpanTree.departed(mixed, gone, 5000n),
      span({ spanId: "parent", name: "parent", status: startedAt("100") }),
      staying,
    )

    expect([statusOf(after, "parent"), statusOf(after, "child")]).toEqual(["running", "last seen at 5000"])
  })
})

describe("SpanTree.spanCounts", () => {
  test("counts reported spans by state and retained traces, leaving out parents known only from a child", () => {
    const tree = build([
      span({ spanId: "done", name: "done", status: succeededBetween("0", "10") }),
      span({ spanId: "broken", traceId: "trace-2", name: "broken", status: failedBetween("0", "10", "boom") }),
      span({ spanId: "busy", traceId: "trace-3", name: "busy", status: startedAt("0") }),
      span({ spanId: "orphan", traceId: "trace-4", name: "orphan", parent: someParent(externalSpanJson("remote")) }),
      childOfRoot,
    ])

    expect(SpanTree.spanCounts(tree)).toEqual({ traces: 5, reported: 5, running: 3, lastSeen: 0, ended: 2, failed: 1 })
    expect(SpanTree.spanCounts(tree)).toBe(SpanTree.spanCounts(tree))
  })

  test("a span names its parent's id, and a root names none", () => {
    const tree = build([childOfRoot])

    expect([SpanTree.parentId(nodeOf(tree, "child")), SpanTree.parentId(nodeOf(tree, "root"))]).toEqual([
      Option.some("root"),
      Option.none(),
    ])
  })
})
