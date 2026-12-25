import * as Array from "effect/Array"
import * as BigInt from "effect/BigInt"
import * as Combiner from "effect/Combiner"
import * as Duration from "effect/Duration"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"
import * as String from "effect/String"
import * as Struct from "effect/Struct"

import * as DurationBuckets from "@efftui/tracer/DurationBuckets.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"

/** `end` is in nanoseconds, like the span's start time. */
export type EndedSpan = {
  readonly name: string
  readonly end: bigint
  readonly bucket: DurationBuckets.Bucket
}

const endedSpanOf = (node: SpanTree.SpanNode): ReadonlyArray<EndedSpan> =>
  SpanTree.SpanStatus.$match(SpanTree.status(node), {
    External: () => [],
    Running: () => [],
    LastSeen: () => [],
    Ended: (ended) => {
      const nanos = Duration.toNanosUnsafe(ended.duration)

      return [
        {
          name: SpanTree.label(node),
          end: ended.startTime + nanos,
          bucket: DurationBuckets.bucketOf(Number.Number(nanos)),
        },
      ]
    },
  })

const endedSpansBySubtree = new WeakMap<SpanTree.SpanNode, ReadonlyArray<EndedSpan>>()

const endedSpansIn = (tree: SpanTree.SpanTree, node: SpanTree.SpanNode): ReadonlyArray<EndedSpan> => {
  const known = endedSpansBySubtree.get(node)

  if (known !== undefined) {
    return known
  }

  const spans = Array.appendAll(
    endedSpanOf(node),
    Array.flatMap(SpanTree.nodes(tree, node.children), (child) => endedSpansIn(tree, child)),
  )

  endedSpansBySubtree.set(node, spans)

  return spans
}

export const endedSpans: (tree: SpanTree.SpanTree) => ReadonlyArray<EndedSpan> = Function.memoize((tree) =>
  Array.flatMap(SpanTree.nodes(tree, tree.roots), (root) => endedSpansIn(tree, root)),
)

export type NameFilter = typeof NameFilter.Type

export const NameFilter = Schema.TaggedUnion({
  AllNames: {},
  OneName: { name: Schema.String },
})

export const allNames: NameFilter = NameFilter.cases.AllNames.make({})

const passes = (filter: NameFilter): ((span: EndedSpan) => boolean) =>
  NameFilter.match(filter, {
    AllNames: () => () => true,
    OneName: (oneName) => (span: EndedSpan) => span.name === oneName.name,
  })

export type NameCount = {
  readonly name: string
  readonly count: number
}

const byCount = Order.combine(
  Order.flip(Order.mapInput(Number.Order, (named: NameCount) => named.count)),
  Order.mapInput(String.Order, (named: NameCount) => named.name),
)

const countNames = (spans: ReadonlyArray<EndedSpan>): ReadonlyArray<NameCount> =>
  Array.sort(
    Function.pipe(
      spans,
      Array.groupBy((endedSpan) => endedSpan.name),
      Record.toEntries,
      Array.map(([name, named]) => ({
        name,
        count: named.length,
      })),
    ),
    byCount,
  )

const namesByCount: (spans: ReadonlyArray<EndedSpan>) => ReadonlyArray<NameCount> = Function.memoize(countNames)

/** `filter`, or all names once no span of `spans` has the name it picks. */
export const shownFilter: {
  (filter: NameFilter): (spans: ReadonlyArray<EndedSpan>) => NameFilter
  (spans: ReadonlyArray<EndedSpan>, filter: NameFilter): NameFilter
} = Function.dual(2, (spans: ReadonlyArray<EndedSpan>, filter: NameFilter): NameFilter =>
  NameFilter.match(filter, {
    AllNames: () => filter,
    OneName: (oneName) => (Array.some(namesByCount(spans), (named) => named.name === oneName.name) ? filter : allNames),
  }),
)

const positionOf = (names: ReadonlyArray<NameCount>, filter: NameFilter): Option.Option<number> =>
  NameFilter.match(filter, {
    AllNames: () => Option.some(0),
    OneName: (oneName) =>
      Function.pipe(
        names,
        Array.findFirstIndex((named) => named.name === oneName.name),
        Option.map((index) => index + 1),
      ),
  })

const filterAt = (names: ReadonlyArray<NameCount>, position: number): NameFilter =>
  Function.pipe(
    names,
    Array.get(position - 1),
    Option.match({
      onNone: () => allNames,
      onSome: (nameCount) => NameFilter.cases.OneName.make({ name: nameCount.name }),
    }),
  )

const stepFilter = (spans: ReadonlyArray<EndedSpan>, filter: NameFilter, step: number): NameFilter => {
  const names = namesByCount(spans)
  const positions = names.length + 1

  return Option.match(positionOf(names, filter), {
    onNone: () => allNames,
    onSome: (position) => filterAt(names, (position + step + positions) % positions),
  })
}

/** All names, then each name of `spans` from the most frequent, then all names again. A name no span has goes to all. */
export const nextFilter: {
  (filter: NameFilter): (spans: ReadonlyArray<EndedSpan>) => NameFilter
  (spans: ReadonlyArray<EndedSpan>, filter: NameFilter): NameFilter
} = Function.dual(2, (spans: ReadonlyArray<EndedSpan>, filter: NameFilter): NameFilter => stepFilter(spans, filter, 1))

/** `nextFilter` in reverse. */
export const previousFilter: {
  (filter: NameFilter): (spans: ReadonlyArray<EndedSpan>) => NameFilter
  (spans: ReadonlyArray<EndedSpan>, filter: NameFilter): NameFilter
} = Function.dual(2, (spans: ReadonlyArray<EndedSpan>, filter: NameFilter): NameFilter => stepFilter(spans, filter, -1))

export type GridSize = {
  readonly columns: number
  readonly rows: number
}

/** Column `c` of `columns` holds the spans that ended from `end - (columns - c) * step` up to the next column. */
export type TimeAxis = {
  readonly end: bigint
  readonly newest: bigint
  readonly step: bigint
  readonly columns: number
}

/** The duration buckets `first` to `last`, both included. */
export type Band = {
  readonly first: DurationBuckets.Bucket
  readonly last: DurationBuckets.Bucket
}

export type Cell = {
  readonly column: number
  readonly band: number
}

const spansByCell: unique symbol = Symbol("spansByCell")

export type Grid = {
  readonly time: TimeAxis
  readonly bandSize: number
  /** The fastest band first. */
  readonly bands: Array.NonEmptyReadonlyArray<Band>
  readonly busiest: Cell
  readonly mostSpans: number
  readonly counted: number
  readonly total: number
  readonly [spansByCell]: ReadonlyMap<number, ReadonlyArray<EndedSpan>>
}

type Extent = {
  readonly firstEnd: bigint
  readonly lastEnd: bigint
  readonly fastest: DurationBuckets.Bucket
  readonly slowest: DurationBuckets.Bucket
}

const ExtentCombiner = Struct.makeCombiner<Extent>({
  firstEnd: Combiner.min(BigInt.Order),
  lastEnd: Combiner.max(BigInt.Order),
  fastest: Combiner.min(Number.Order),
  slowest: Combiner.max(Number.Order),
})

const extentOfSpan = (endedSpan: EndedSpan): Extent => ({
  firstEnd: endedSpan.end,
  lastEnd: endedSpan.end,
  fastest: endedSpan.bucket,
  slowest: endedSpan.bucket,
})

const extentOf = (spans: ReadonlyArray<EndedSpan>): Option.Option<Extent> =>
  Function.pipe(
    spans,
    Array.head,
    Option.map((first) =>
      Array.reduce(spans, extentOfSpan(first), (extent, span) => ExtentCombiner.combine(extent, extentOfSpan(span))),
    ),
  )

const stepsBetween = (steps: { readonly first: bigint; readonly last: bigint; readonly step: bigint }) =>
  steps.last / steps.step - steps.first / steps.step + 1n

const tidyMultiples = [10n, 12n, 15n, 20n, 25n, 30n, 40n, 50n, 60n, 80n]

const columnSteps = Array.flatMap(Array.range(0, 15), (power) =>
  Array.map(tidyMultiples, (multiple) => multiple * 10n ** BigInt.BigInt(power)),
)

const timeAxis = (extent: Extent, columns: number): TimeAxis => {
  const step = Function.pipe(
    columnSteps,
    Array.findFirst(
      (candidate) =>
        stepsBetween({ first: extent.firstEnd, last: extent.lastEnd, step: candidate }) <= BigInt.BigInt(columns),
    ),
    Option.getOrElse(() => extent.lastEnd - extent.firstEnd + 1n),
  )

  return { end: (extent.lastEnd / step + 1n) * step, newest: extent.lastEnd, step, columns }
}

const columnOf = (time: TimeAxis, end: bigint) =>
  Number.max(time.columns - 1 - Number.Number((time.end - 1n - end) / time.step), 0)

const bucketsPerDecade = DurationBuckets.bucketOf(10) - DurationBuckets.bucketOf(1)

const decadeShares: Array.NonEmptyReadonlyArray<number> = [0.025, 0.05, 0.1, 0.2, 0.5, 1, 2, 3, 6]

const bandSizes = Function.pipe(
  decadeShares,
  Array.map((share) => Number.max(Math.round(share * bucketsPerDecade), 1)),
  Array.append(DurationBuckets.lastBucket),
  Array.dedupe,
)

const groupOf = (bucket: DurationBuckets.Bucket, size: number) => Math.ceil(bucket / size)

const groupsBetween = (groups: {
  readonly fastest: DurationBuckets.Bucket
  readonly slowest: DurationBuckets.Bucket
  readonly size: number
}) => groupOf(groups.slowest, groups.size) - groupOf(groups.fastest, groups.size) + 1

const bandHeight = (rows: number, bands: number) =>
  Math.floor(rows / Number.clamp(bands, { minimum: 1, maximum: rows }))

const durationAxis = (extent: Extent, rows: number) => {
  const size = Function.pipe(
    bandSizes,
    Array.findFirst(
      (candidate) => groupsBetween({ fastest: extent.fastest, slowest: extent.slowest, size: candidate }) <= rows,
    ),
    Option.getOrElse(() => Array.lastNonEmpty(bandSizes)),
  )

  const lowest = groupOf(extent.fastest, size)
  const spanned = groupsBetween({ fastest: extent.fastest, slowest: extent.slowest, size })
  const roomAbove = groupOf(DurationBuckets.lastBucket, size) - groupOf(extent.slowest, size)

  const height = Number.max(bandHeight(rows, spanned + 2), Number.min(bandHeight(rows, spanned), 2))
  const count = Number.clamp(Math.floor(rows / height), { minimum: 1, maximum: lowest + spanned + roomAbove })
  const extra = Number.max(count - spanned, 0)
  const below = Number.clamp(Math.ceil(extra / 2), { minimum: extra - roomAbove, maximum: lowest })

  const bands = Array.makeBy(count, (index) => ({
    first: Number.max((lowest - below + index - 1) * size + 1, 0),
    last: Number.min((lowest - below + index) * size, DurationBuckets.lastBucket),
  }))

  return { size, bands }
}

const bandOf = (grid: Pick<Grid, "bands" | "bandSize">, bucket: DurationBuckets.Bucket) =>
  Number.clamp(groupOf(bucket, grid.bandSize) - groupOf(Array.headNonEmpty(grid.bands).last, grid.bandSize), {
    minimum: 0,
    maximum: grid.bands.length - 1,
  })

const cellOf = (grid: Pick<Grid, "time" | "bands" | "bandSize">, span: EndedSpan): Cell => ({
  column: columnOf(grid.time, span.end),
  band: bandOf(grid, span.bucket),
})

const indexOf = (columns: number, cell: Cell) => cell.band * columns + cell.column

const cellAt = (columns: number, index: number): Cell => ({
  column: index % columns,
  band: Math.floor(index / columns),
})

const byBusiest = Order.combine(
  Order.mapInput(Number.Order, (busy: { readonly count: number; readonly cell: Cell }) => busy.count),
  Order.combine(
    Order.mapInput(Number.Order, (busy: { readonly cell: Cell }) => busy.cell.column),
    Order.mapInput(Number.Order, (busy: { readonly cell: Cell }) => busy.cell.band),
  ),
)

const busiestOf = (cells: ReadonlyMap<number, ReadonlyArray<EndedSpan>>, columns: number) =>
  Array.reduce(
    Array.fromIterable(cells),
    { cell: { column: columns - 1, band: 0 }, count: 0 },
    (busiest, [index, spans]) => Order.max(byBusiest)(busiest, { cell: cellAt(columns, index), count: spans.length }),
  )

/**
 * `spans` counted in a grid `size` wide and high: time steps of a tidy length across the columns, ending just after
 * the newest span, and bands of whole duration buckets, merged to fit the rows. Every band takes the same number of
 * rows: as many as fit with an empty band below the fastest span and one above the slowest, but at least two where
 * the bands with spans alone fit two rows each. The rows left over go to empty bands below and above, then to blank
 * rows. The axes span every span; the counts only those `filter` passes. None without spans or room.
 */
export const grid: {
  (size: GridSize, filter: NameFilter): (spans: ReadonlyArray<EndedSpan>) => Option.Option<Grid>
  (spans: ReadonlyArray<EndedSpan>, size: GridSize, filter: NameFilter): Option.Option<Grid>
} = Function.dual(3, (spans: ReadonlyArray<EndedSpan>, size: GridSize, filter: NameFilter): Option.Option<Grid> =>
  extentOf(spans).pipe(
    Option.filter(() => size.columns >= 1 && size.rows >= 1),
    Option.map((extent) => {
      const time = timeAxis(extent, size.columns)
      const { size: bandSize, bands } = durationAxis(extent, size.rows)
      const cells = new Map<number, Array<EndedSpan>>()
      const counted = Array.filter(spans, passes(filter))

      for (const span of counted) {
        const index = indexOf(size.columns, cellOf({ time, bands, bandSize }, span))
        const inCell = cells.get(index)

        if (inCell === undefined) {
          cells.set(index, [span])
        } else {
          inCell.push(span)
        }
      }

      const busiest = busiestOf(cells, size.columns)

      return {
        time,
        bandSize,
        bands,
        busiest: busiest.cell,
        mostSpans: busiest.count,
        counted: counted.length,
        total: spans.length,
        [spansByCell]: cells,
      }
    }),
  ),
)

const spansAt = (latencyGrid: Grid, cell: Cell) =>
  latencyGrid[spansByCell].get(indexOf(latencyGrid.time.columns, cell)) ?? []

export const countAt: {
  (cell: Cell): (latencyGrid: Grid) => number
  (latencyGrid: Grid, cell: Cell): number
} = Function.dual(2, (latencyGrid: Grid, cell: Cell): number => spansAt(latencyGrid, cell).length)

export const clampedCell: {
  (cell: Cell): (latencyGrid: Grid) => Cell
  (latencyGrid: Grid, cell: Cell): Cell
} = Function.dual(2, (latencyGrid: Grid, cell: Cell): Cell => ({
  column: Number.clamp(cell.column, { minimum: 0, maximum: latencyGrid.time.columns - 1 }),
  band: Number.clamp(cell.band, { minimum: 0, maximum: latencyGrid.bands.length - 1 }),
}))

export type Point = {
  readonly end: bigint
  readonly bucket: DurationBuckets.Bucket
}

const columnStart = (time: TimeAxis, column: number) => time.end - BigInt.BigInt(time.columns - column) * time.step

export const pointOfCell: {
  (cell: Cell): (latencyGrid: Grid) => Point
  (latencyGrid: Grid, cell: Cell): Point
} = Function.dual(2, (latencyGrid: Grid, cell: Cell): Point => {
  const inGrid = clampedCell(latencyGrid, cell)

  return {
    end: columnStart(latencyGrid.time, inGrid.column) + latencyGrid.time.step / 2n,
    bucket: Array.getUnsafe(latencyGrid.bands, inGrid.band).last,
  }
})

export const holdsPoint: {
  (point: Point): (latencyGrid: Grid) => boolean
  (latencyGrid: Grid, point: Point): boolean
} = Function.dual(
  2,
  (latencyGrid: Grid, point: Point): boolean =>
    point.end >= columnStart(latencyGrid.time, 0) &&
    point.end < latencyGrid.time.end &&
    point.bucket >= Array.headNonEmpty(latencyGrid.bands).first &&
    point.bucket <= Array.lastNonEmpty(latencyGrid.bands).last,
)

export const cellOfPoint: {
  (point: Point): (latencyGrid: Grid) => Cell
  (latencyGrid: Grid, point: Point): Cell
} = Function.dual(2, (latencyGrid: Grid, point: Point): Cell =>
  clampedCell(latencyGrid, { column: columnOf(latencyGrid.time, point.end), band: bandOf(latencyGrid, point.bucket) }),
)

type TimeRange = {
  readonly from: bigint
  readonly to: bigint
}

const nanosBeforeNewest = (time: TimeAxis, column: number): TimeRange => {
  const from = columnStart(time, column)

  return { from: time.newest - from, to: BigInt.max(time.newest - from - time.step, 0n) }
}

export type CellSummary = {
  readonly band: Band
  readonly nanosBeforeNewest: TimeRange
  /** In nanoseconds since the epoch, like the spans' times. */
  readonly endedBetween: TimeRange
  readonly count: number
  readonly names: ReadonlyArray<NameCount>
}

export const summary: {
  (cell: Cell): (latencyGrid: Grid) => CellSummary
  (latencyGrid: Grid, cell: Cell): CellSummary
} = Function.dual(2, (latencyGrid: Grid, cell: Cell): CellSummary => {
  const inGrid = clampedCell(latencyGrid, cell)
  const inCell = spansAt(latencyGrid, inGrid)
  const from = columnStart(latencyGrid.time, inGrid.column)

  return {
    band: Array.getUnsafe(latencyGrid.bands, inGrid.band),
    nanosBeforeNewest: nanosBeforeNewest(latencyGrid.time, inGrid.column),
    endedBetween: { from, to: from + latencyGrid.time.step },
    count: inCell.length,
    names: countNames(inCell),
  }
})
