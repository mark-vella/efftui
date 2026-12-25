import * as Array from "effect/Array"
import * as Data from "effect/Data"
import * as Duration from "effect/Duration"
import * as Function from "effect/Function"
import * as Inspectable from "effect/Inspectable"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Record from "effect/Record"
import type * as DevToolsSchema from "effect/devtools/DevToolsSchema"

import { locationLabel } from "@efftui/editor/SourceLocation.ts"
import { CommandMap } from "@efftui/keymap/keybind.ts"
import * as Details from "@efftui/ui/details.ts"
import { plural } from "@efftui/ui/display-text.ts"

import { Comparison, sameNameComparison } from "./Comparison.ts"
import * as SpanInfo from "./SpanInfo.ts"
import * as SpanTree from "./SpanTree.ts"
import { estimateNote, quantileFacts, quantileValue } from "./quantiles.ts"
import { durationText, formatDuration, formatNanos, outcomeOf } from "./span-text.ts"

const outcomeTone: Record<ReturnType<typeof outcomeOf>, Details.Tone> = {
  running: "info",
  lastSeen: "warning",
  succeeded: "success",
  failed: "error",
  external: "muted",
}

const outcomeWord: Record<ReturnType<typeof outcomeOf>, string> = {
  running: "RUNNING",
  lastSeen: "LAST SEEN",
  succeeded: "OK",
  failed: "FAILED",
  external: "EXTERNAL",
}

const errorName = (line: string) => line.split(": ")[0] ?? line

const errorsOf = (info: SpanInfo.SpanInfo) =>
  SpanInfo.SpanTiming.$match(info.timing, {
    External: () => [],
    Running: () => [],
    LastSeen: () => [],
    Ended: ({ outcome }) =>
      SpanInfo.SpanOutcome.$match(outcome, { Succeeded: () => [], Failed: ({ errors }) => errors }),
  })

const outcomeLine = (node: SpanTree.SpanNode, info: SpanInfo.SpanInfo, now: bigint) => {
  const status = SpanTree.status(node)
  const outcome = outcomeOf(status)

  return Details.text(
    Array.join(
      [
        outcomeWord[outcome],
        ...(outcome === "external" ? [] : [durationText(status, now)]),
        ...Array.match(Array.dedupe(Array.map(errorsOf(info), errorName)), {
          onEmpty: () => [],
          onNonEmpty: (names) => [Array.join(names, ", ")],
        }),
      ],
      " · ",
    ),
    outcomeTone[outcome],
  )
}

const outcomeLines = (info: SpanInfo.SpanInfo): ReadonlyArray<Details.DetailLine> =>
  SpanInfo.SpanTiming.$match(info.timing, {
    External: () => [Details.text("external span: outcome not sent", "muted")],
    Running: () => [Details.text("running, no outcome yet", "info")],
    LastSeen: () => [Details.text("its app left before it ended", "warning")],
    Ended: ({ outcome }) =>
      SpanInfo.SpanOutcome.$match(outcome, {
        Succeeded: () => [Details.text("succeeded", "success")],
        Failed: ({ errors }) =>
          Array.map(errors, (error) => Details.text(error, "error", Option.some({ name: "the error", text: error }))),
      }),
  })

const othersText = (comparison: Data.TaggedEnum.Value<Comparison, "Compared">) =>
  comparison.others === 0
    ? `the only ended ${comparison.name}`
    : `${comparison.faster} faster, ${comparison.tied} tied, ${comparison.slower} slower of ${plural(comparison.others, "other")}`

const othersLines = (comparison: Data.TaggedEnum.Value<Comparison, "Compared">) =>
  comparison.others === 0
    ? [Details.text(`the only ended ${comparison.name}`)]
    : [
        Details.text(`against ${plural(comparison.others, "other")}`),
        Details.fact("faster", `${comparison.faster}`),
        Details.fact("tied", `${comparison.tied}`),
        Details.fact("slower", `${comparison.slower}`),
      ]

const notCompared = (node: SpanTree.SpanNode) =>
  SpanTree.SpanStatus.$match(SpanTree.status(node), {
    External: () => "external, no comparison",
    Running: () => "running, no comparison yet",
    LastSeen: () => "never ended, no comparison",
    Ended: () => "no comparison",
  })

const comparisonLines = (node: SpanTree.SpanNode, comparison: Comparison) =>
  Comparison.$match(comparison, {
    NotEnded: () => [Details.text(notCompared(node), "muted")],
    Compared: (compared) => [
      Details.text(`${compared.latency.ended} ended, all retained traces`, "muted"),
      ...quantileFacts(compared.latency),
      Details.text(`this span ${formatNanos(Number(compared.nanos))}`),
      ...othersLines(compared),
      ...Array.map(estimateNote(compared.latency), (note) => Details.text(note, "muted")),
    ],
  })

const comparisonSummary = (node: SpanTree.SpanNode, comparison: Comparison) =>
  Comparison.$match(comparison, {
    NotEnded: () => notCompared(node),
    Compared: (compared) => `${othersText(compared)} · p50 ${quantileValue(0.5, compared.latency.p50)}`,
  })

const copied = (name: string, text: string) => Option.some({ name, text })

const locationText = (info: SpanInfo.SpanInfo) =>
  Option.match(info.location, { onNone: () => "not sent", onSome: locationLabel })

const identityLines = (node: SpanTree.SpanNode, info: SpanInfo.SpanInfo) => [
  Details.fact("location", locationText(info)),
  Details.fact("trace", info.traceId, copied(`the trace ID of ${info.name}`, info.traceId)),
  Details.fact("span", info.spanId, copied(`the span ID of ${info.name}`, info.spanId)),
  Option.match(SpanTree.parentId(node), {
    onNone: () => Details.fact("parent", "none, a root span"),
    onSome: (parent) => Details.fact("parent", parent, copied(`the parent span ID of ${info.name}`, parent)),
  }),
]

const shownAttributes = (info: SpanInfo.SpanInfo) =>
  Array.filter(info.attributes, ({ key }) => key !== SpanTree.locationAttribute)

const attributeLines = (node: SpanTree.SpanNode, info: SpanInfo.SpanInfo) =>
  Array.map(shownAttributes(info), ({ key, value }) =>
    Details.fact(key, value, copied(key, Inspectable.toStringUnknown(SpanTree.attributes(node).get(key), 0))),
  )

type EventText = Pick<SpanInfo.EventInfo, "name" | "attributes">

const eventNote = (event: EventText) =>
  Array.join(
    Array.map(event.attributes, ({ key, value }) => `${key}=${value}`),
    ", ",
  )

const eventText = (event: EventText) =>
  Array.join(
    Array.filter([event.name, eventNote(event)], (part) => part !== ""),
    "  ",
  )

const offsetText = (offset: Option.Option<Duration.Duration>) =>
  Option.match(offset, { onNone: () => "", onSome: (duration) => `+${formatDuration(duration)}` })

const rawAttributes = (event: DevToolsSchema.SpanEvent) =>
  Array.map(Record.toEntries(event.attributes ?? {}), ([key, value]) => ({
    key,
    value: Inspectable.toStringUnknown(value, 0),
  }))

const rawEventText = (event: DevToolsSchema.SpanEvent) =>
  eventText({ name: event.name, attributes: rawAttributes(event) })

const attributeLine = (raw: SpanInfo.Attribute, shown: SpanInfo.Attribute) =>
  Details.fact(raw.key, shown.value, copied(raw.key, raw.value))

const linesOfEvent = (raw: DevToolsSchema.SpanEvent, shown: SpanInfo.EventInfo) => [
  Details.fact(offsetText(shown.offset), shown.name, copied(`the event ${shown.name}`, rawEventText(raw))),
  ...Array.zipWith(rawAttributes(raw), shown.attributes, attributeLine),
]

const eventLines = (node: SpanTree.SpanNode, info: SpanInfo.SpanInfo) =>
  Array.flatten(Array.zipWith(node.events, info.events, linesOfEvent))

const summaryLines = (node: SpanTree.SpanNode, info: SpanInfo.SpanInfo, comparison: Comparison, now: bigint) => [
  { line: Details.title(info.name), rank: 0 },
  { line: outcomeLine(node, info, now), rank: 1 },
  { line: Details.text(comparisonSummary(node, comparison), "muted"), rank: 3 },
  {
    line: Details.text(`location ${locationText(info)} · trace ${info.traceId} · span ${info.spanId}`, "muted"),
    rank: 4,
  },
  ...Array.last(info.events).pipe(
    Option.map((event) => ({
      line: Details.text(`event ${eventText(event)}`, "muted"),
      rank: 5,
    })),
    Option.toArray,
  ),
  {
    line: Details.DetailLine.Hint({
      text: `${plural(shownAttributes(info).length, "attribute")} · ${plural(info.events.length, "event")}`,
      command: CommandMap.pane_next,
      action: "details",
    }),
    rank: 2,
  },
]

export type Origin = Data.TaggedEnum<{
  TraceRoot: { readonly at: bigint }
  FirstTimedSpan: { readonly at: bigint }
  FirstSpan: { readonly at: bigint }
}>

export const Origin = Data.taggedEnum<Origin>()

const originName = Origin.$match({
  TraceRoot: () => "trace root",
  FirstTimedSpan: () => "first timed span",
  FirstSpan: () => "first span",
})

const signed = (offset: Duration.Duration) =>
  Duration.isNegative(offset) ? `-${offset.pipe(Duration.abs, formatDuration)}` : `+${formatDuration(offset)}`

const offsetFrom = (offset: Duration.Duration, origin: Origin) => `${signed(offset)} from ${originName(origin)}`

const timingLines = (timing: SpanInfo.SpanTiming, origin: Origin) =>
  SpanInfo.SpanTiming.$match(timing, {
    External: () => [],
    Running: ({ startOffset }) => [
      Details.fact("start", offsetFrom(startOffset, origin)),
      Details.fact("end", "still running"),
    ],
    LastSeen: ({ startOffset, elapsed }) => [
      Details.fact("start", offsetFrom(startOffset, origin)),
      Details.fact("last seen", offsetFrom(Duration.sum(startOffset, elapsed), origin)),
    ],
    Ended: ({ startOffset, duration }) => [
      Details.fact("start", offsetFrom(startOffset, origin)),
      Details.fact("end", offsetFrom(Duration.sum(startOffset, duration), origin)),
    ],
  })

export const spanDetails: {
  (
    spanId: string,
    now: bigint,
    origin?: Option.Option<Origin>,
  ): (tree: SpanTree.SpanTree) => Option.Option<Details.DetailsView>
  (
    tree: SpanTree.SpanTree,
    spanId: string,
    now: bigint,
    origin?: Option.Option<Origin>,
  ): Option.Option<Details.DetailsView>
} = Function.dual(
  (args) => Predicate.isObject(args[0]),
  (
    tree: SpanTree.SpanTree,
    spanId: string,
    now: bigint,
    origin: Option.Option<Origin> = Option.none(),
  ): Option.Option<Details.DetailsView> =>
    Option.flatMap(SpanTree.find(tree, spanId), (node) =>
      Option.map(
        Option.all({
          info: SpanInfo.spanInfo({
            tree,
            spanId,
            origin: Option.match(origin, { onNone: () => now, onSome: ({ at }) => at }),
            now,
          }),
          comparison: sameNameComparison(tree, spanId),
        }),
        ({ info, comparison }) => ({
          title: "Selected span",
          full: [
            Details.title(info.name),
            outcomeLine(node, info, now),
            ...Details.group("Outcome", outcomeLines(info)),
            ...Option.match(origin, {
              onNone: () => [],
              onSome: (from) => Details.group("Timing", timingLines(info.timing, from)),
            }),
            ...Details.group("Compared with the same name", comparisonLines(node, comparison)),
            ...Details.group("Identity", identityLines(node, info)),
            ...Details.group(`Attributes · ${shownAttributes(info).length}`, attributeLines(node, info)),
            ...Details.group(`Events · ${info.events.length}`, eventLines(node, info)),
          ],
          summary: summaryLines(node, info, comparison, now),
        }),
      ),
    ),
)

export const noSpanDetails: Details.DetailsView = {
  title: "Selected span",
  full: [Details.text("No span selected.", "muted")],
  summary: [{ line: Details.text("No span selected.", "muted"), rank: 0 }],
}
