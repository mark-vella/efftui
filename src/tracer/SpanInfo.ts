import * as Array from "effect/Array"
import * as BigInt from "effect/BigInt"
import * as Cause from "effect/Cause"
import * as Data from "effect/Data"
import * as Duration from "effect/Duration"
import * as Exit from "effect/Exit"
import * as Inspectable from "effect/Inspectable"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import * as String from "effect/String"

import type { SourceLocation } from "@efftui/editor/SourceLocation.ts"

import * as SpanTree from "./SpanTree.ts"

export type Attribute = {
  readonly key: string
  readonly value: string
}

export type EventInfo = {
  readonly name: string
  readonly offset: Option.Option<Duration.Duration>
  readonly attributes: ReadonlyArray<Attribute>
}

/** `errors` holds one `name: message` line per error or defect of the failure. */
export type SpanOutcome = Data.TaggedEnum<{
  Succeeded: {}
  Failed: { readonly errors: ReadonlyArray<string> }
}>

export const SpanOutcome = Data.taggedEnum<SpanOutcome>()

export type SpanTiming = Data.TaggedEnum<{
  External: {}
  Running: { readonly startOffset: Duration.Duration; readonly elapsed: Duration.Duration }
  LastSeen: { readonly startOffset: Duration.Duration; readonly elapsed: Duration.Duration }
  Ended: {
    readonly startOffset: Duration.Duration
    readonly duration: Duration.Duration
    readonly outcome: SpanOutcome
  }
}>

export const SpanTiming = Data.taggedEnum<SpanTiming>()

export type SpanInfo = {
  readonly spanId: string
  readonly traceId: string
  readonly name: string
  readonly timing: SpanTiming
  readonly attributes: ReadonlyArray<Attribute>
  readonly events: ReadonlyArray<EventInfo>
  readonly location: Option.Option<SourceLocation>
}

const sinceNanos = (from: bigint, to: bigint): Duration.Duration => Duration.nanos(BigInt.max(0n, to - from))

const lineBreak = /(?<![\s\u0085])[\s\u0085]*[\n\v\f\r\u0085\u2028\u2029][\s\u0085]*/gu

const oneLine = String.replaceAll(lineBreak, " ")

const outcomeOf = (exit: Exit.Exit<unknown, unknown>): SpanOutcome =>
  Exit.match(exit, {
    onSuccess: () => SpanOutcome.Succeeded(),
    onFailure: (cause) =>
      SpanOutcome.Failed({
        errors: cause.pipe(
          Cause.prettyErrors,
          Array.map((error) => `${error.name}: ${oneLine(error.message)}`),
        ),
      }),
  })

const timingOf = (status: SpanTree.SpanStatus, origin: bigint, now: bigint): SpanTiming =>
  SpanTree.SpanStatus.$match(status, {
    External: () => SpanTiming.External(),
    Running: ({ startTime }) =>
      SpanTiming.Running({ startOffset: Duration.nanos(startTime - origin), elapsed: sinceNanos(startTime, now) }),
    LastSeen: ({ startTime, lastSeenAt }) =>
      SpanTiming.LastSeen({
        startOffset: Duration.nanos(startTime - origin),
        elapsed: sinceNanos(startTime, lastSeenAt),
      }),
    Ended: ({ startTime, duration, exit }) =>
      SpanTiming.Ended({ startOffset: Duration.nanos(startTime - origin), duration, outcome: outcomeOf(exit) }),
  })

const traceIdOf = (node: SpanTree.SpanNode): string =>
  SpanTree.SpanSource.$match(node.source, {
    Reported: ({ span }) => span.traceId,
    Placeholder: ({ parent }) => parent.traceId,
  })

/**
 * The info panel for one span; None when the tree no longer holds it.
 * The location is parsed from the `@effect/devtools/trace` attribute written
 * as `name (path:line:column)`.
 */
export const spanInfo = ({
  tree,
  spanId,
  origin,
  now,
}: {
  readonly tree: SpanTree.SpanTree
  readonly spanId: string
  readonly origin: bigint
  readonly now: bigint
}): Option.Option<SpanInfo> =>
  Option.map(SpanTree.find(tree, spanId), (node) => {
    const attributes = SpanTree.attributes(node)

    return {
      spanId,
      traceId: traceIdOf(node),
      name: SpanTree.label(node),
      timing: timingOf(SpanTree.status(node), origin, now),
      attributes: Array.map(Array.fromIterable(attributes), ([key, value]) => ({
        key,
        value: oneLine(Inspectable.toStringUnknown(value, 0)),
      })),
      events: Array.map(node.events, (event) => ({
        name: event.name,
        offset: SpanTree.eventOffset(node, event),
        attributes: Array.map(Record.toEntries(event.attributes ?? {}), ([key, value]) => ({
          key,
          value: oneLine(Inspectable.toStringUnknown(value, 0)),
        })),
      })),
      location: SpanTree.sourceLocation(node),
    }
  })
