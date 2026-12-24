import * as Array from "effect/Array"
import * as BigInt from "effect/BigInt"
import * as Data from "effect/Data"
import * as Duration from "effect/Duration"
import * as Equal from "effect/Equal"
import * as Exit from "effect/Exit"
import * as Function from "effect/Function"
import * as HashMap from "effect/HashMap"
import * as HashSet from "effect/HashSet"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import * as SchemaGetter from "effect/SchemaGetter"
import * as DevToolsSchema from "effect/devtools/DevToolsSchema"

import { ClientId } from "@efftui/devtools/domain.ts"
import { SourceLocation } from "@efftui/editor/SourceLocation.ts"

export const maxRetainedRoots = 500

export const maxRetainedChildren = 1000

export const maxRetainedEvents = 1000

export type Telemetry = DevToolsSchema.Span | DevToolsSchema.SpanEvent

/**
 * `Reported` holds the latest snapshot the client sent for the span itself.
 * `Placeholder` holds the copy embedded as the `parent` of a child snapshot,
 * which is stale or external and yields to the first `Reported` snapshot.
 */
export type SpanSource = Data.TaggedEnum<{
  Reported: { readonly span: DevToolsSchema.Span }
  Placeholder: { readonly parent: DevToolsSchema.ParentSpan }
}>

export const SpanSource = Data.taggedEnum<SpanSource>()

export type Reporter = Data.TaggedEnum<{
  Connected: { readonly client: ClientId }
  Departed: { readonly client: ClientId; readonly at: bigint }
}>

export const Reporter = Data.taggedEnum<Reporter>()

export type SpanNode = {
  readonly spanId: string
  readonly source: SpanSource
  readonly reporter: Reporter
  /** Newest first, at most `maxRetainedChildren`. */
  readonly children: ReadonlyArray<string>
  /** Arrival order, at most the newest `maxRetainedEvents`. */
  readonly events: ReadonlyArray<DevToolsSchema.SpanEvent>
  /** How many changes reached a span below this one; it grows so that a changed subtree always gets a new node. */
  readonly changesBelow: number
}

/**
 * How many roots, children and events the caps dropped since the tree was last cleared. A dropped root or child takes
 * its subtree with it; only the dropped span itself is counted.
 */
export const Evictions = Schema.Struct({ roots: Schema.Int, children: Schema.Int, events: Schema.Int })

export type Evictions = typeof Evictions.Type

export type SpanTree = {
  readonly nodes: HashMap.HashMap<string, SpanNode>
  /** Newest first, at most `maxRetainedRoots`. */
  readonly roots: ReadonlyArray<string>
  /** How many times the tree was cleared; a tree with a different count shares no span history with this one. */
  readonly clears: number
  readonly departures: HashMap.HashMap<ClientId, bigint>
  readonly evicted: Evictions
}

const SpanReference = Data.taggedEnum<DevToolsSchema.ExternalSpan>()

const parentReference = Schema.toType(DevToolsSchema.ParentSpan).pipe(
  Schema.encodeTo(DevToolsSchema.ExternalSpan, {
    decode: SchemaGetter.transform((parent): DevToolsSchema.ParentSpan => parent),
    encode: SchemaGetter.transform(
      ({ spanId, traceId, sampled }: DevToolsSchema.ParentSpan): DevToolsSchema.ExternalSpan =>
        SpanReference.ExternalSpan({ spanId, traceId, sampled }),
    ),
  }),
)

const linkedSpan = Schema.Struct({
  _tag: Schema.tag("Span"),
  spanId: Schema.String,
  traceId: Schema.String,
  name: Schema.String,
  sampled: Schema.Boolean,
  attributes: Schema.ReadonlyMap(Schema.String, Schema.Any),
  status: DevToolsSchema.SpanStatus,
  parent: Schema.Option(parentReference),
})

export const SpanNodeSchema = Schema.Struct({
  spanId: Schema.String,
  source: Schema.Union([
    Schema.Struct({ _tag: Schema.tag("Reported"), span: linkedSpan }),
    Schema.Struct({ _tag: Schema.tag("Placeholder"), parent: Schema.Union([linkedSpan, DevToolsSchema.ExternalSpan]) }),
  ]),
  reporter: Schema.Union([
    Schema.Struct({ _tag: Schema.tag("Connected"), client: ClientId }),
    Schema.Struct({ _tag: Schema.tag("Departed"), client: ClientId, at: Schema.BigInt }),
  ]),
  children: Schema.Array(Schema.String),
  events: Schema.Array(DevToolsSchema.SpanEvent),
  changesBelow: Schema.Int,
})

export const SpanNodeEntry = Schema.Tuple([Schema.String, SpanNodeSchema])

export const SpanTreeSchema: Schema.Codec<SpanTree, unknown> = Schema.Struct({
  nodes: Schema.HashMap(Schema.String, SpanNodeSchema),
  roots: Schema.Array(Schema.String),
  clears: Schema.Int,
  departures: Schema.HashMap(ClientId, Schema.BigInt),
  evicted: Evictions,
})

/** Restores snapshot parent links from the merged tree, including parents absent from a Changed response. */
export const restoreParents = (tree: SpanTree): SpanTree => {
  let visiting = HashSet.empty<string>()

  const reparent = (span: DevToolsSchema.Span): DevToolsSchema.Span => {
    const parent = Option.map(span.parent, (parentSpan) =>
      Option.match(HashMap.get(tree.nodes, parentSpan.spanId), { onNone: () => parentSpan, onSome: snapshot }),
    )

    return Option.getOrUndefined(parent) === Option.getOrUndefined(span.parent) ? span : { ...span, parent }
  }

  const snapshot = Function.memoize((node: SpanNode): DevToolsSchema.ParentSpan => {
    const original = snapshotOf(node.source)

    if (HashSet.has(visiting, node.spanId)) {
      return original
    }

    visiting = HashSet.add(visiting, node.spanId)

    const restored = Match.valueTags(original, {
      ExternalSpan: (external) => external,
      Span: reparent,
    })

    visiting = HashSet.remove(visiting, node.spanId)

    return restored
  })

  return {
    ...tree,
    nodes: HashMap.map(tree.nodes, (node): SpanNode => {
      const source = SpanSource.$match(node.source, {
        Reported: ({ span }) => {
          const restored = reparent(span)

          return restored === span ? node.source : SpanSource.Reported({ span: restored })
        },
        Placeholder: ({ parent }) => {
          const restored = Match.valueTags(parent, { Span: reparent, ExternalSpan: Function.identity })

          return restored === parent ? node.source : SpanSource.Placeholder({ parent: restored })
        },
      })

      return source === node.source ? node : { ...node, source }
    }),
  }
}

const noEvictions: Evictions = { roots: 0, children: 0, events: 0 }

export const empty: SpanTree = {
  nodes: HashMap.empty(),
  roots: [],
  clears: 0,
  departures: HashMap.empty(),
  evicted: noEvictions,
}

export const cleared = (tree: SpanTree): SpanTree => ({
  ...empty,
  clears: tree.clears + 1,
  departures: tree.departures,
})

export type SpanStatus = Data.TaggedEnum<{
  External: {}
  Running: { readonly startTime: bigint }
  LastSeen: { readonly startTime: bigint; readonly lastSeenAt: bigint }
  Ended: {
    readonly startTime: bigint
    readonly duration: Duration.Duration
    readonly exit: Exit.Exit<unknown, unknown>
  }
}>

export const SpanStatus = Data.taggedEnum<SpanStatus>()

export type VisibleSpan = {
  readonly node: SpanNode
  readonly depth: number
  readonly hasChildren: boolean
  readonly isExpanded: boolean
}

export const snapshotOf = (source: SpanSource): DevToolsSchema.ParentSpan =>
  SpanSource.$match(source, {
    Reported: ({ span }) => span,
    Placeholder: ({ parent }) => parent,
  })

const parentOfSnapshot = Match.typeTags<DevToolsSchema.ParentSpan, Option.Option<DevToolsSchema.ParentSpan>>()({
  Span: (span) => span.parent,
  ExternalSpan: () => Option.none(),
})

const parentOf = (source: SpanSource): Option.Option<DevToolsSchema.ParentSpan> => parentOfSnapshot(snapshotOf(source))

const parentIdOf = (source: SpanSource): Option.Option<string> =>
  Option.map(parentOf(source), (parent) => parent.spanId)

const isSpanCopy = Match.typeTags<DevToolsSchema.ParentSpan, boolean>()({
  Span: () => true,
  ExternalSpan: () => false,
})

const supersedes = (incoming: SpanSource, existing: SpanSource): boolean =>
  SpanSource.$match(incoming, {
    Reported: () => true,
    Placeholder: ({ parent }) => isSpanCopy(parent) && SpanSource.$is("Placeholder")(existing),
  })

const putNode = (tree: SpanTree, node: SpanNode): SpanTree => ({
  ...tree,
  nodes: HashMap.set(tree.nodes, node.spanId, node),
})

const withoutSubtree = (nodes: HashMap.HashMap<string, SpanNode>, spanId: string): HashMap.HashMap<string, SpanNode> =>
  Option.match(HashMap.get(nodes, spanId), {
    onNone: () => nodes,
    onSome: (node) => Array.reduce(node.children, HashMap.remove(nodes, spanId), withoutSubtree),
  })

const prependRoot = (tree: SpanTree, spanId: string): SpanTree => {
  const [retained, evicted] = Array.splitAt(Array.prepend(tree.roots, spanId), maxRetainedRoots)

  return {
    ...tree,
    nodes: Array.reduce(evicted, tree.nodes, withoutSubtree),
    roots: retained,
    evicted: { ...tree.evicted, roots: tree.evicted.roots + evicted.length },
  }
}

const addChild = (tree: SpanTree, parentId: string, childId: string): SpanTree =>
  Option.match(HashMap.get(tree.nodes, parentId), {
    onNone: () => tree,
    onSome: (parent) => {
      const [retained, evicted] = Array.splitAt(Array.prepend(parent.children, childId), maxRetainedChildren)
      const nodes = HashMap.set(tree.nodes, parentId, { ...parent, children: retained })

      return {
        ...tree,
        nodes: Array.reduce(evicted, nodes, withoutSubtree),
        evicted: { ...tree.evicted, children: tree.evicted.children + evicted.length },
      }
    },
  })

const renewAncestors = (tree: SpanTree, spanId: string, visited = HashSet.make(spanId)): SpanTree =>
  Option.match(
    Option.flatMap(find(tree, spanId), (node) => parentIdOf(node.source)),
    {
      onNone: () => tree,
      onSome: (parentId) =>
        Option.match(HashSet.has(visited, parentId) ? Option.none() : find(tree, parentId), {
          onNone: () => tree,
          onSome: (parent) =>
            renewAncestors(
              putNode(tree, { ...parent, changesBelow: parent.changesBelow + 1 }),
              parentId,
              HashSet.add(visited, parentId),
            ),
        }),
    },
  )

const detach = (tree: SpanTree, spanId: string, parentId: Option.Option<string>): SpanTree =>
  Option.match(parentId, {
    onNone: () => ({ ...tree, roots: Array.filter(tree.roots, (id) => id !== spanId) }),
    onSome: (attachedTo) =>
      renewAncestors(
        {
          ...tree,
          nodes: HashMap.modify(tree.nodes, attachedTo, (parent) => ({
            ...parent,
            children: Array.filter(parent.children, (id) => id !== spanId),
          })),
        },
        attachedTo,
      ),
  })

const attach = (
  tree: SpanTree,
  spanId: string,
  parent: Option.Option<DevToolsSchema.ParentSpan>,
  reporter: Reporter,
): SpanTree =>
  Option.match(parent, {
    onNone: () => prependRoot(tree, spanId),
    onSome: (parentSpan) =>
      addChild(record(tree, SpanSource.Placeholder({ parent: parentSpan }), reporter), parentSpan.spanId, spanId),
  })

const record = (tree: SpanTree, source: SpanSource, reporter: Reporter): SpanTree => {
  const spanId = snapshotOf(source).spanId

  return Option.match(HashMap.get(tree.nodes, spanId), {
    onNone: () =>
      attach(
        putNode(tree, { spanId, source, reporter, children: [], events: [], changesBelow: 0 }),
        spanId,
        parentOf(source),
        reporter,
      ),
    onSome: (node) => {
      if (!supersedes(source, node.source)) {
        return tree
      }

      const updated = putNode(tree, { ...node, source, reporter })
      const previousParentId = parentIdOf(node.source)

      if (Equal.equals(previousParentId, parentIdOf(source))) {
        return Option.match(parentOf(source), {
          onNone: () => updated,
          onSome: (parent) => record(updated, SpanSource.Placeholder({ parent }), reporter),
        })
      }

      return attach(detach(updated, spanId, previousParentId), spanId, parentOf(source), reporter)
    },
  })
}

const recordEvent = (tree: SpanTree, event: DevToolsSchema.SpanEvent): SpanTree =>
  Option.match(HashMap.get(tree.nodes, event.spanId), {
    onNone: () => tree,
    onSome: (node) => {
      const events = Array.append(node.events, event)
      const [evicted, retained] = Array.splitAt(events, events.length - maxRetainedEvents)

      return {
        ...putNode(tree, { ...node, events: retained }),
        evicted: { ...tree.evicted, events: tree.evicted.events + evicted.length },
      }
    },
  })

const reporterOf = (tree: SpanTree, client: ClientId): Reporter =>
  Option.match(HashMap.get(tree.departures, client), {
    onNone: () => Reporter.Connected({ client }),
    onSome: (at) => Reporter.Departed({ client, at }),
  })

const ingestInto = (message: Telemetry, client: ClientId) =>
  Match.valueTags(message, {
    Span: (span) => (tree: SpanTree) => record(tree, SpanSource.Reported({ span }), reporterOf(tree, client)),
    SpanEvent: (event) => (tree: SpanTree) => recordEvent(tree, event),
  })

export const ingest = (tree: SpanTree, message: Telemetry, client: ClientId): SpanTree => {
  const next = ingestInto(message, client)(tree)

  return next === tree ? tree : renewAncestors(next, message.spanId)
}

const reportedRunningBy = (client: ClientId) => (node: SpanNode) =>
  Reporter.$match(node.reporter, {
    Connected: (connected) => connected.client === client && SpanStatus.$is("Running")(status(node)),
    Departed: () => false,
  })

export const departed = (tree: SpanTree, client: ClientId, at: bigint): SpanTree =>
  HashMap.has(tree.departures, client)
    ? tree
    : Array.reduce(
        Array.filter(Array.fromIterable(HashMap.values(tree.nodes)), reportedRunningBy(client)),
        { ...tree, departures: HashMap.set(tree.departures, client, at) },
        (current, node) =>
          renewAncestors(putNode(current, { ...node, reporter: Reporter.Departed({ client, at }) }), node.spanId),
      )

export const find = (tree: SpanTree, spanId: string): Option.Option<SpanNode> => HashMap.get(tree.nodes, spanId)

export const nodes = (tree: SpanTree, spanIds: ReadonlyArray<string>): ReadonlyArray<SpanNode> =>
  Array.getSomes(Array.map(spanIds, (spanId) => find(tree, spanId)))

const labelOfSnapshot = Match.typeTags<DevToolsSchema.ParentSpan, string>()({
  Span: (span) => span.name,
  ExternalSpan: () => "External Span",
})

export const label = (node: SpanNode): string => labelOfSnapshot(snapshotOf(node.source))

export const parentId = (node: SpanNode): Option.Option<string> => parentIdOf(node.source)

const statusOfSpan = Match.typeTags<DevToolsSchema.SpanStatus, SpanStatus>()({
  Started: ({ startTime }) => SpanStatus.Running({ startTime }),
  Ended: ({ startTime, endTime, exit }) =>
    SpanStatus.Ended({ startTime, duration: Duration.nanos(endTime - startTime), exit }),
})

const statusOfSnapshot = Match.typeTags<DevToolsSchema.ParentSpan, SpanStatus>()({
  ExternalSpan: () => SpanStatus.External(),
  Span: (span) => statusOfSpan(span.status),
})

const lastSeen = (reported: SpanStatus, reporter: Reporter): SpanStatus =>
  SpanStatus.$is("Running")(reported) && Reporter.$is("Departed")(reporter)
    ? SpanStatus.LastSeen({ startTime: reported.startTime, lastSeenAt: BigInt.max(reporter.at, reported.startTime) })
    : reported

export const status = (node: SpanNode): SpanStatus => lastSeen(statusOfSnapshot(snapshotOf(node.source)), node.reporter)

const attributesOfSnapshot = Match.typeTags<DevToolsSchema.ParentSpan, ReadonlyMap<string, unknown>>()({
  Span: (span) => span.attributes,
  ExternalSpan: () => new Map(),
})

export const attributes = (node: SpanNode): ReadonlyMap<string, unknown> =>
  attributesOfSnapshot(snapshotOf(node.source))

/** The span attribute the extension reads a span's source location from, as `name (path:line:column)`. */
export const locationAttribute = "@effect/devtools/trace"

const TraceLocation = Schema.TemplateLiteralParser([
  Schema.NonEmptyString,
  " (",
  Schema.NonEmptyString,
  ":",
  Schema.FiniteFromString,
  ":",
  Schema.FiniteFromString,
  ")",
]).pipe(
  Schema.decodeTo(SourceLocation, {
    decode: SchemaGetter.transform(([, , path, , line, , column]) => ({ path, line, column })),
    encode: SchemaGetter.forbiddenEncoding,
  }),
)

const decodeTraceLocation = Schema.decodeUnknownOption(TraceLocation)

export const sourceLocation = (node: SpanNode): Option.Option<SourceLocation> =>
  decodeTraceLocation(attributes(node).get(locationAttribute))

/** The span's source location for reveal, or why it has none. */
export const revealedLocation = (node: SpanNode): Result.Result<SourceLocation, string> =>
  Result.fromOption(
    sourceLocation(node),
    () => `${label(node)} has no usable source location in its reported attributes`,
  )

export const eventOffset = (node: SpanNode, event: DevToolsSchema.SpanEvent): Option.Option<Duration.Duration> =>
  SpanStatus.$match(status(node), {
    External: () => Option.none(),
    Running: ({ startTime }) => Option.some(Duration.nanos(event.startTime - startTime)),
    LastSeen: ({ startTime }) => Option.some(Duration.nanos(event.startTime - startTime)),
    Ended: ({ startTime }) => Option.some(Duration.nanos(event.startTime - startTime)),
  })

const visibleFrom = (
  tree: SpanTree,
  expanded: HashSet.HashSet<string>,
  spanIds: ReadonlyArray<string>,
  depth: number,
): ReadonlyArray<VisibleSpan> =>
  Array.flatMap(spanIds, (spanId) =>
    Option.match(find(tree, spanId), {
      onNone: () => [],
      onSome: (node) => {
        const isExpanded = HashSet.has(expanded, spanId)
        const row: VisibleSpan = { node, depth, hasChildren: Array.isReadonlyArrayNonEmpty(node.children), isExpanded }

        return isExpanded ? [row, ...visibleFrom(tree, expanded, node.children, depth + 1)] : [row]
      },
    }),
  )

/**
 * Depth-first rows from the roots; the children of a span appear only while
 * its id is in `expanded`.
 */
export const visibleRows = (tree: SpanTree, expanded: HashSet.HashSet<string>): ReadonlyArray<VisibleSpan> =>
  visibleFrom(tree, expanded, tree.roots, 0)

/** Every span of `tree`, depth first from the newest root, each before its children. */
export const allSpans = (tree: SpanTree): ReadonlyArray<SpanNode> =>
  Array.map(visibleRows(tree, HashSet.fromIterable(HashMap.keys(tree.nodes))), (row) => row.node)

export type SpanCounts = {
  readonly traces: number
  readonly reported: number
  readonly running: number
  readonly lastSeen: number
  readonly ended: number
  readonly failed: number
}

const noSpans = (traces: number): SpanCounts => ({ traces, reported: 0, running: 0, lastSeen: 0, ended: 0, failed: 0 })

const countsOf = (counts: SpanCounts, node: SpanNode): SpanCounts =>
  SpanSource.$match(node.source, {
    Placeholder: () => counts,
    Reported: () =>
      SpanStatus.$match(status(node), {
        External: () => counts,
        Running: () => ({ ...counts, reported: counts.reported + 1, running: counts.running + 1 }),
        LastSeen: () => ({ ...counts, reported: counts.reported + 1, lastSeen: counts.lastSeen + 1 }),
        Ended: ({ exit }) => ({
          ...counts,
          reported: counts.reported + 1,
          ended: counts.ended + 1,
          failed: counts.failed + (Exit.isFailure(exit) ? 1 : 0),
        }),
      }),
  })

export const spanCounts: (tree: SpanTree) => SpanCounts = Function.memoize((tree) =>
  Array.reduce(Array.fromIterable(HashMap.values(tree.nodes)), noSpans(tree.roots.length), countsOf),
)

const subtreeNodes = (tree: SpanTree, node: SpanNode): ReadonlyArray<SpanNode> => [
  node,
  ...Array.flatMap(nodes(tree, node.children), (child) => subtreeNodes(tree, child)),
]

const traceCountsIn = Function.memoize((tree: SpanTree) =>
  Function.memoize((root: SpanNode) => Array.reduce(subtreeNodes(tree, root), noSpans(1), countsOf)),
)

export const traceSpanCounts = (tree: SpanTree, rootId: string): SpanCounts =>
  Option.match(find(tree, rootId), { onNone: () => noSpans(0), onSome: traceCountsIn(tree) })
