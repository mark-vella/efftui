import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import * as String from "effect/String"

import * as DisplayText from "@efftui/ui/display-text.ts"

import * as Run from "./Run.ts"
import type { MetricRow, MetricView } from "./metric-view.ts"
import { tagText } from "./text.ts"

export type SharedIdNames = Record.ReadonlyRecord<string, Run.Row>

const gap = "  "

const fewestNameCells = 6

const tagsRun = Function.flow(Array.join(" "), DisplayText.displayText, (text) => `${gap}${text}`)

const tagValue = (view: MetricView, label: string) =>
  Function.pipe(
    view.tags,
    Array.findFirst((tag) => tag.label === label),
    Option.map((tag) => tag.value),
  )

const distinguishingOf = (group: ReadonlyArray<MetricView>) =>
  Function.pipe(
    group,
    Array.flatMap((view) => Array.map(view.tags, (tag) => tag.label)),
    Array.dedupe,
    Array.filter(
      (label) =>
        Function.pipe(
          group,
          Array.map((view) => tagValue(view, label)),
          Array.dedupe,
        ).length > 1,
    ),
  )

export const plainName: {
  (room: number): (view: MetricView) => Run.Row
  (view: MetricView, room: number): Run.Row
} = Function.dual(2, (view: MetricView, room: number): Run.Row => {
  const id = DisplayText.displayText(view.id)
  const tags = Function.pipe(view.tags, Array.map(tagText), tagsRun)

  return Array.isReadonlyArrayNonEmpty(view.tags) && DisplayText.cellWidth(id) + DisplayText.cellWidth(tags) <= room
    ? [Run.run(id, "text"), Run.run(tags, "muted")]
    : [Run.run(DisplayText.endEllipsis(id, room), "text")]
})

const memberName = (
  view: MetricView,
  within: {
    readonly room: number
    readonly distinguishing: ReadonlyArray<string>
    readonly ordinal: Option.Option<number>
  },
): Run.Row => {
  const id = DisplayText.displayText(view.id)
  const all = Function.pipe(view.tags, Array.map(tagText), tagsRun)

  if (Option.isNone(within.ordinal) && DisplayText.cellWidth(id) + DisplayText.cellWidth(all) <= within.room) {
    return Array.isReadonlyArrayNonEmpty(view.tags)
      ? [Run.run(id, "text"), Run.run(all, "muted")]
      : [Run.run(id, "text")]
  }

  const distinguishes = (tag: MetricRow) => Array.contains(within.distinguishing, tag.label)

  const texts = [
    ...within.ordinal.pipe(
      Option.map((index) => `#${index}`),
      Option.toArray,
    ),
    ...Function.pipe(view.tags, Array.filter(distinguishes), Array.map(tagText)),
    ...Function.pipe(
      view.tags,
      Array.filter((tag) => !distinguishes(tag)),
      Array.map(tagText),
    ),
  ]

  if (Array.isReadonlyArrayEmpty(texts)) {
    return [Run.run(DisplayText.endEllipsis(id, within.room), "text")]
  }

  const tags = tagsRun(texts)

  const shown = DisplayText.endEllipsis(
    tags,
    Number.min(DisplayText.cellWidth(tags), Number.max(within.room - fewestNameCells, 0)),
  )

  return [
    Run.run(DisplayText.endEllipsis(id, within.room - DisplayText.cellWidth(shown)), "text"),
    Run.run(shown, "muted"),
  ]
}

const shownName = Function.flow(Run.rowText, String.trimEnd)

const groupNames = (group: ReadonlyArray<MetricView>, roomOf: (view: MetricView) => number) => {
  const distinguishing = distinguishingOf(group)

  const named = Array.map(group, (view) =>
    memberName(view, { room: roomOf(view), distinguishing, ordinal: Option.none() }),
  )

  const apart = Function.pipe(named, Array.map(shownName), Array.dedupe).length === named.length

  const names = apart
    ? named
    : Array.map(group, (view, index) =>
        memberName(view, { room: roomOf(view), distinguishing, ordinal: Option.some(index + 1) }),
      )

  return Function.pipe(
    group,
    Array.map((view) => view.key),
    Array.zip(names),
  )
}

export const sharedIdNames: {
  (names: {
    readonly shown: ReadonlyArray<MetricView>
    readonly roomOf: (view: MetricView) => number
  }): (views: ReadonlyArray<MetricView>) => SharedIdNames
  (
    views: ReadonlyArray<MetricView>,
    names: { readonly shown: ReadonlyArray<MetricView>; readonly roomOf: (view: MetricView) => number },
  ): SharedIdNames
} = Function.dual(
  2,
  (
    views: ReadonlyArray<MetricView>,
    names: { readonly shown: ReadonlyArray<MetricView>; readonly roomOf: (view: MetricView) => number },
  ): SharedIdNames => {
    const groups = Function.pipe(
      views,
      Array.groupBy((view) => DisplayText.displayText(view.id)),
      Record.filter((group) => group.length > 1),
    )

    return Function.pipe(
      names.shown,
      Array.map((view) => DisplayText.displayText(view.id)),
      Array.dedupe,
      Array.flatMap((id) =>
        Function.pipe(
          groups,
          Record.get(id),
          Option.match({
            onNone: () => [],
            onSome: (group) => groupNames(group, names.roomOf),
          }),
        ),
      ),
      Record.fromEntries,
    )
  },
)
