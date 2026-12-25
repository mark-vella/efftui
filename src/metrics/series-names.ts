import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Record from "effect/Record"

import { cellWidth, displayText, endEllipsis } from "@efftui/ui/display-text.ts"

import { rowText, run } from "./Run.ts"
import type { Row } from "./Run.ts"
import type { MetricRow, MetricView } from "./metric-view.ts"
import { tagText } from "./text.ts"

export type SharedIdNames = Record.ReadonlyRecord<string, Row>

const gap = "  "

const fewestNameCells = 6

const tagsRun = (texts: ReadonlyArray<string>) => `${gap}${displayText(Array.join(texts, " "))}`

const tagValue = (view: MetricView, label: string) =>
  Option.map(
    Array.findFirst(view.tags, (tag) => tag.label === label),
    (tag) => tag.value,
  )

const distinguishingOf = (group: ReadonlyArray<MetricView>) =>
  Array.filter(
    Array.dedupe(Array.flatMap(group, (view) => Array.map(view.tags, (tag) => tag.label))),
    (label) => Array.dedupe(Array.map(group, (view) => tagValue(view, label))).length > 1,
  )

export const plainName: {
  (room: number): (view: MetricView) => Row
  (view: MetricView, room: number): Row
} = Function.dual(2, (view: MetricView, room: number): Row => {
  const id = displayText(view.id)
  const tags = tagsRun(Array.map(view.tags, tagText))

  return Array.isReadonlyArrayNonEmpty(view.tags) && cellWidth(id) + cellWidth(tags) <= room
    ? [run(id, "text"), run(tags, "muted")]
    : [run(endEllipsis(id, room), "text")]
})

const memberName = (
  view: MetricView,
  room: number,
  distinguishing: ReadonlyArray<string>,
  ordinal: Option.Option<number>,
): Row => {
  const id = displayText(view.id)
  const all = tagsRun(Array.map(view.tags, tagText))

  if (Option.isNone(ordinal) && cellWidth(id) + cellWidth(all) <= room) {
    return Array.isReadonlyArrayNonEmpty(view.tags) ? [run(id, "text"), run(all, "muted")] : [run(id, "text")]
  }

  const distinguishes = (tag: MetricRow) => Array.contains(distinguishing, tag.label)

  const texts = [
    ...ordinal.pipe(
      Option.map((index) => `#${index}`),
      Option.toArray,
    ),
    ...Array.map(Array.filter(view.tags, distinguishes), tagText),
    ...Array.map(
      Array.filter(view.tags, (tag) => !distinguishes(tag)),
      tagText,
    ),
  ]

  if (Array.isReadonlyArrayEmpty(texts)) {
    return [run(endEllipsis(id, room), "text")]
  }

  const tags = tagsRun(texts)
  const shown = endEllipsis(tags, Number.min(cellWidth(tags), Number.max(room - fewestNameCells, 0)))

  return [run(endEllipsis(id, room - cellWidth(shown)), "text"), run(shown, "muted")]
}

const shownName = (name: Row) => rowText(name).trimEnd()

const groupNames = (group: ReadonlyArray<MetricView>, roomOf: (view: MetricView) => number) => {
  const distinguishing = distinguishingOf(group)
  const named = Array.map(group, (view) => memberName(view, roomOf(view), distinguishing, Option.none()))
  const apart = Array.dedupe(Array.map(named, shownName)).length === named.length

  const names = apart
    ? named
    : Array.map(group, (view, index) => memberName(view, roomOf(view), distinguishing, Option.some(index + 1)))

  return Array.zip(
    Array.map(group, (view) => view.key),
    names,
  )
}

export const sharedIdNames: {
  (
    shown: ReadonlyArray<MetricView>,
    roomOf: (view: MetricView) => number,
  ): (views: ReadonlyArray<MetricView>) => SharedIdNames
  (
    views: ReadonlyArray<MetricView>,
    shown: ReadonlyArray<MetricView>,
    roomOf: (view: MetricView) => number,
  ): SharedIdNames
} = Function.dual(
  3,
  (
    views: ReadonlyArray<MetricView>,
    shown: ReadonlyArray<MetricView>,
    roomOf: (view: MetricView) => number,
  ): SharedIdNames => {
    const groups = Record.filter(
      Array.groupBy(views, (view) => displayText(view.id)),
      (group) => group.length > 1,
    )

    return Record.fromEntries(
      Array.flatMap(Array.dedupe(Array.map(shown, (view) => displayText(view.id))), (id) =>
        Option.match(Record.get(groups, id), {
          onNone: () => [],
          onSome: (group) => groupNames(group, roomOf),
        }),
      ),
    )
  },
)
