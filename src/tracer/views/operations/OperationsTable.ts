import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Match from "effect/Match"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Schema from "effect/Schema"
import * as String from "effect/String"

import * as DurationBuckets from "@efftui/tracer/DurationBuckets.ts"
import * as OperationStats from "@efftui/tracer/OperationStats.ts"
import * as Bars from "@efftui/tracer/bars.ts"
import { estimateText, shortDuration } from "@efftui/tracer/span-text.ts"
import * as DisplayText from "@efftui/ui/display-text.ts"

export type Column = typeof Column.Type

export const Column = Schema.Literals(["name", "count", "errors", "p50", "p95", "total", "self", "max", "running"])

type NumberColumn = Exclude<Column, "name">

export type Direction = typeof Direction.Type

export const Direction = Schema.Literals(["ascending", "descending"])

export type Sort = typeof Sort.Type

export const Sort = Schema.Struct({ column: Column, direction: Direction })

export const defaultSort: Sort = { column: "total", direction: "descending" }

export type Ink = "text" | "muted" | "accent" | "error" | "running" | "bar" | "row"

export type Segment = {
  readonly text: DisplayText.DisplayText
  readonly fg: Ink
  readonly bg: Ink
}

export type TableLayout = {
  readonly nameWidth: number
  readonly columns: ReadonlyArray<NumberColumn>
  readonly barWidth: number
}

const titles: Record<Column, string> = {
  name: "name",
  count: "count",
  errors: "err%",
  p50: "p50",
  p95: "p95",
  total: "total",
  self: "self",
  max: "max",
  running: "running",
}

const widths: Record<NumberColumn, number> = {
  count: 5,
  errors: 4,
  p50: 7,
  p95: 7,
  total: 6,
  self: 6,
  max: 6,
  running: 7,
}

type Slot = NumberColumn | "bar"

const slotsInFitOrder: ReadonlyArray<Slot> = ["count", "errors", "p50", "p95", "total", "bar", "self", "max", "running"]

const gap = 1

const fewestNameCells = 13

const mostNameCells = 32

const fewestBarCells = 2

const mostBarCells = 40

const slotWidth = (slot: Slot) => gap + (slot === "bar" ? fewestBarCells : widths[slot])

const fittingSlots = (room: number) => {
  const runningTotals = Array.scan(slotsInFitOrder, 0, (sum, slot) => sum + slotWidth(slot))
  const used = Array.drop(runningTotals, 1)

  return Array.take(slotsInFitOrder, Array.filter(used, (width) => width <= room).length)
}

export const longestName: (operations: ReadonlyArray<OperationStats.Operation>) => number = Function.memoize(
  (operations) =>
    Array.reduce(operations, 0, (longest, operation) => Number.max(longest, DisplayText.cellWidth(operation.name))),
)

export const tableLayout = (room: { readonly width: number; readonly widestName: number }): TableLayout => {
  const slots = fittingSlots(room.width - fewestNameCells)
  const fixedCells = Function.pipe(slots, Array.map(slotWidth), Number.sumAll)
  const fittedName = Number.clamp(room.widestName + 1, { minimum: fewestNameCells, maximum: mostNameCells })
  const nameWidth = Number.min(fittedName, Number.max(room.width - fixedCells, 0))

  return {
    nameWidth,
    columns: Array.filter(slots, (slot): slot is NumberColumn => slot !== "bar"),
    barWidth: Array.contains(slots, "bar")
      ? Number.min(fewestBarCells + room.width - nameWidth - fixedCells, mostBarCells)
      : 0,
  }
}

const shortCount = (count: number) => {
  if (count < 100_000) {
    return `${count}`
  }

  return count < 1_000_000 ? `${Math.round(count / 1000)}k` : `${(count / 1_000_000).toFixed(1)}M`
}

export const shortRate = (rate: number) => {
  if (rate === 0) {
    return "0%"
  }

  return rate < 0.01 ? "<1%" : `${Math.round(rate * 100)}%`
}

const absent = "–"

const boundedTerm = "≤ bound"

const openTerm = "> open"

const exactTerm = "= max"

const estimateTerm = DurationBuckets.QuantileEstimate.$match({
  AtMost: () => boundedTerm,
  Above: () => openTerm,
  Longest: () => exactTerm,
})

const errorsNote = "err% of ended"

export const columnNotes: (operations: ReadonlyArray<OperationStats.Operation>) => string = Function.memoize(
  (operations) => {
    const shown = Function.pipe(
      operations,
      Array.map((operation) => operation.latency),
      Array.getSomes,
      Array.flatMap((latency) => [estimateTerm(latency.p50), estimateTerm(latency.p95)]),
    )

    const terms = Array.filter([boundedTerm, openTerm, exactTerm], (term) => Array.contains(shown, term))

    return Array.isReadonlyArrayNonEmpty(terms) ? `p50/p95 ${Array.join(terms, ", ")}, ${errorsNote}` : errorsNote
  },
)

const latencyText = (operation: OperationStats.Operation, format: (latency: OperationStats.Latency) => string) =>
  Option.match(operation.latency, { onNone: () => absent, onSome: format })

const valueText = (operation: OperationStats.Operation, column: NumberColumn) =>
  Match.value(column).pipe(
    Match.when("count", () => shortCount(operation.count)),
    Match.when("errors", () =>
      Option.match(OperationStats.errorRate(operation), { onNone: () => absent, onSome: shortRate }),
    ),
    Match.when("p50", () => latencyText(operation, (latency) => estimateText(latency.p50))),
    Match.when("p95", () => latencyText(operation, (latency) => estimateText(latency.p95))),
    Match.when("total", () => latencyText(operation, (latency) => shortDuration(latency.total))),
    Match.when("self", () => latencyText(operation, (latency) => shortDuration(latency.self))),
    Match.when("max", () => latencyText(operation, (latency) => shortDuration(latency.max))),
    Match.when("running", () => `${operation.running}`),
    Match.exhaustive,
  )

const valueInk = (operation: OperationStats.Operation, column: NumberColumn) =>
  Match.value(column).pipe(
    Match.withReturnType<Ink>(),
    Match.when("errors", () => (operation.failed > 0 ? "error" : "text")),
    Match.when("running", () => (operation.running > 0 ? "running" : "muted")),
    Match.orElse(() => "text"),
  )

const latencyValue = (operation: OperationStats.Operation, value: (latency: OperationStats.Latency) => number) =>
  Option.map(operation.latency, value)

const sortValue = (operation: OperationStats.Operation, column: NumberColumn) =>
  Match.value(column).pipe(
    Match.when("count", () => Option.some(operation.count)),
    Match.when("errors", () => OperationStats.errorRate(operation)),
    Match.when("p50", () => latencyValue(operation, (latency) => DurationBuckets.estimateNanos(latency.p50))),
    Match.when("p95", () => latencyValue(operation, (latency) => DurationBuckets.estimateNanos(latency.p95))),
    Match.when("total", () => latencyValue(operation, (latency) => latency.total)),
    Match.when("self", () => latencyValue(operation, (latency) => latency.self)),
    Match.when("max", () => latencyValue(operation, (latency) => latency.max)),
    Match.when("running", () => Option.some(operation.running)),
    Match.exhaustive,
  )

const bySortValue = Option.makeOrder(Number.Order)

const byName = Order.mapInput(String.Order, (operation: OperationStats.Operation) => operation.name)

const orderBy = (column: Column): Order.Order<OperationStats.Operation> =>
  column === "name"
    ? byName
    : Order.mapInput(bySortValue, (operation: OperationStats.Operation) => sortValue(operation, column))

const orderOf = (sort: Sort) => {
  const primary = orderBy(sort.column)

  return Order.combine(sort.direction === "ascending" ? primary : Order.flip(primary), byName)
}

/** `operations` in `sort`'s order, ties by name; the same operations and sort return the same array. */
export const sorted: (
  operations: ReadonlyArray<OperationStats.Operation>,
) => (sort: Sort) => ReadonlyArray<OperationStats.Operation> = Function.memoize((operations) =>
  Function.memoize((sort) => Array.sort(operations, orderOf(sort))),
)

const defaultDirection = (column: Column): Direction => (column === "name" ? "ascending" : "descending")

export const nextSort: {
  (layout: TableLayout): (sort: Sort) => Sort
  (sort: Sort, layout: TableLayout): Sort
} = Function.dual(2, (sort: Sort, layout: TableLayout): Sort => {
  const shownColumns: Array.NonEmptyReadonlyArray<Column> = ["name", ...layout.columns]

  const next = Array.findFirstIndex(shownColumns, (column) => column === sort.column).pipe(
    Option.flatMap((index) => Array.get(shownColumns, index + 1)),
    Option.getOrElse(() => Array.headNonEmpty(shownColumns)),
  )

  return { column: next, direction: defaultDirection(next) }
})

export const reversed = (sort: Sort): Sort => ({
  column: sort.column,
  direction: sort.direction === "ascending" ? "descending" : "ascending",
})

const segment = (text: string, fg: Ink): Segment => ({ text: DisplayText.displayText(text), fg, bg: "row" })

const fitted = (text: string, width: number) =>
  Function.pipe(text, DisplayText.endEllipsis(width), DisplayText.padEndToCells(width))

const rightAligned = (text: string, column: NumberColumn) => ` ${Function.pipe(text, String.padStart(widths[column]))}`

const sortArrow = (direction: Direction) => (direction === "ascending" ? "▲" : "▼")

export const headerRow: {
  (sort: Sort): (layout: TableLayout) => ReadonlyArray<Segment>
  (layout: TableLayout, sort: Sort): ReadonlyArray<Segment>
} = Function.dual(2, (layout: TableLayout, sort: Sort): ReadonlyArray<Segment> => {
  const inkOf = (column: Column): Ink => (column === sort.column ? "accent" : "muted")

  return [
    segment(fitted(titles.name, layout.nameWidth), inkOf("name")),
    ...Array.map(layout.columns, (column) => segment(rightAligned(titles[column], column), inkOf(column))),
    ...(layout.barWidth > 0 ? [segment(" ".repeat(gap + layout.barWidth), "muted")] : []),
  ]
})

export const sortLabel = (sort: Sort) => `by ${titles[sort.column]} ${sortArrow(sort.direction)}`

const eighthsPerCell = 8

const barRuns = (
  maybeTotal: Option.Option<number>,
  scale: { readonly longest: number; readonly width: number },
): ReadonlyArray<Segment> => {
  const eighths = Option.match(maybeTotal, {
    onNone: () => 0,
    onSome: (nanos) =>
      nanos > 0 && scale.longest > 0
        ? Number.max(Math.round((nanos / scale.longest) * scale.width * eighthsPerCell), 1)
        : 0,
  })

  if (eighths === 0) {
    return [segment(" ".repeat(gap + scale.width), "row")]
  }

  const runs = Bars.paint(
    {
      start: { cell: 0, eighths: 0 },
      end: { cell: Math.floor(eighths / eighthsPerCell), eighths: eighths % eighthsPerCell },
    },
    Bars.cells(scale.width),
  )

  return [
    segment(" ".repeat(gap), "row"),
    ...Array.map(runs, (run) => ({ ...run, text: DisplayText.displayText(run.text) })),
  ]
}

const drawnTotal = (operation: OperationStats.Operation) =>
  latencyValue(operation, (latency) => latency.total).pipe(Option.filter(globalThis.Number.isFinite))

export const longestTotal: (operations: ReadonlyArray<OperationStats.Operation>) => number = Function.memoize(
  (operations) =>
    Array.reduce(operations, 0, (longest, operation) =>
      Number.max(longest, drawnTotal(operation).pipe(Option.getOrElse(() => 0))),
    ),
)

export const spanCount: (operations: ReadonlyArray<OperationStats.Operation>) => number = Function.memoize(
  (operations) => Number.sumAll(Array.map(operations, (operation) => operation.count)),
)

export const tableRow: {
  (layout: TableLayout, longest: number): (operation: OperationStats.Operation) => ReadonlyArray<Segment>
  (operation: OperationStats.Operation, layout: TableLayout, longest: number): ReadonlyArray<Segment>
} = Function.dual(
  3,
  (operation: OperationStats.Operation, layout: TableLayout, longest: number): ReadonlyArray<Segment> => [
    segment(fitted(operation.name, layout.nameWidth), "text"),
    ...Array.map(layout.columns, (column) =>
      segment(rightAligned(valueText(operation, column), column), valueInk(operation, column)),
    ),
    ...(layout.barWidth > 0 ? barRuns(drawnTotal(operation), { longest, width: layout.barWidth }) : []),
  ],
)

const field = (title: string, text: string) => `${title} ${text}`

export const rowText = (operation: OperationStats.Operation) =>
  Array.join(
    [
      operation.name,
      field("count", valueText(operation, "count")),
      field(
        "ended",
        latencyText(operation, (latency) => `${latency.ended}`),
      ),
      field("failed", `${operation.failed}`),
      field("err%", valueText(operation, "errors")),
      field("p50", valueText(operation, "p50")),
      field("p95", valueText(operation, "p95")),
      field(
        "p99",
        latencyText(operation, (latency) => estimateText(latency.p99)),
      ),
      field(
        "min",
        latencyText(operation, (latency) => shortDuration(latency.min)),
      ),
      field("max", valueText(operation, "max")),
      field("total", valueText(operation, "total")),
      field("self", valueText(operation, "self")),
      field("running", valueText(operation, "running")),
    ],
    "  ",
  )
