import { describe, expect, test } from "bun:test"
import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Option from "effect/Option"

import { cellWidth } from "@efftui/ui/display-text.ts"

import { fittedForm, noticeForms } from "./notice-forms.ts"
import { PauseNotice } from "./pause.ts"
import { labelCells, labelColumn } from "./tree-rows.ts"
import * as DebugTree from "./tree.ts"

const rowAt = (depth: number, label: string, expandable: boolean) => ({
  node: DebugTree.node({
    key: `row/${depth}`,
    label,
    detail: "detail",
    children: expandable
      ? DebugTree.nested([DebugTree.node({ key: "child", label: "child", detail: "" })])
      : DebugTree.leaf,
  }),
  depth,
  expandable,
  expanded: false,
})

const labels = ["a", "effect/References/CurrentStackFrame", "数据库查询😀", "x".repeat(200)]

describe("a debug tree row's label column", () => {
  test("is exactly the label cells wide at every depth, width and label, and keeps at least 8 cells of label", () => {
    const columnsShown = Array.flatMap([40, 78, 99, 160], (columns) =>
      Array.flatMap(Array.range(0, 30), (depth) =>
        Array.map(labels, (label) => {
          const cells = labelCells(columns)
          const shown = labelColumn(rowAt(depth, label, depth % 2 === 0), cells)
          const lead = shown.length - shown.trimStart().length

          return { columns, depth, label, shown, fits: cellWidth(shown) === cells && cells - lead >= 10 }
        }),
      ),
    )

    expect(Array.filter(columnsShown, (column) => !column.fits)).toEqual([])
  })

  test("indents two cells a level, marks expandable rows, and names the depth once indenting would crowd the label", () => {
    expect([
      labelColumn(rowAt(0, "demo/Inventory", true), 20),
      labelColumn(rowAt(2, "warehouse", false), 20),
      labelColumn(rowAt(9, "deep", true), 20),
    ]).toEqual(["▸ demo/Inventory    ", "      warehouse     ", "    ›9 ▸ deep       "])
  })
})

const keys = { pause: Option.some("ctrl+x d p"), attach: Option.some("ctrl+x d a") }

const longPath = `/app/${"long-source-file-name-".repeat(6)}.ts`

const longReason = "Break on a condition the inspector names at length ".repeat(3)

const notices = [
  PauseNotice.cases.Defect.make({ location: Option.some({ path: "/a/payment.ts", line: 84, column: 12 }) }),
  PauseNotice.cases.Defect.make({ location: Option.some({ path: longPath, line: 123, column: 45 }) }),
  PauseNotice.cases.Stopped.make({
    reason: "DebuggerStatement",
    location: Option.some({ path: "/a/debuggee.ts", line: 7, column: 3 }),
    transpiled: true,
  }),
  PauseNotice.cases.Stopped.make({
    reason: longReason,
    location: Option.some({ path: longPath, line: 7, column: 3 }),
    transpiled: true,
  }),
  PauseNotice.cases.Unchecked.make({
    reason: longReason,
    location: Option.some({ path: longPath, line: 7, column: 3 }),
    problem: Option.some("the Effect instrumentation failed in takePauseReveal: injected evaluate rejection"),
  }),
  PauseNotice.cases.Reading.make({ reason: longReason }),
  PauseNotice.cases.Attaching.make({ url: `ws://127.0.0.1:9229/${"a".repeat(200)}` }),
  PauseNotice.cases.Running.make({ dialect: Option.none() }),
  PauseNotice.cases.Detached.make({ agentEnded: Option.none() }),
  PauseNotice.cases.Failed.make({ problem: Option.some(longReason), remedy: "FreeDebuggee" }),
]

const cellsOf = (form: ReturnType<typeof fittedForm>) =>
  cellWidth(form.text) +
  Option.match(form.hint, { onNone: () => 0, onSome: (key) => cellWidth(`${key.before}${key.keys}${key.after}`) })

describe("the debug notice row", () => {
  test("always fits from 30 columns, so a cut never splits a location, a reason or a key", () => {
    const chosen = Array.flatMap(Array.range(30, 160), (columns) =>
      Array.map(notices, (notice) => ({
        columns,
        form: Function.pipe(notice, noticeForms(keys), fittedForm(columns)),
      })),
    )

    expect(Array.filter(chosen, (shown) => cellsOf(shown.form) > shown.columns)).toEqual([])
  })

  test("drops the transpiled note before the resume key, and the key before the reason", () => {
    const stopped = noticeForms(
      PauseNotice.cases.Stopped.make({
        reason: "DebuggerStatement",
        location: Option.some({ path: "/a/debuggee.ts", line: 7, column: 3 }),
        transpiled: true,
      }),
      keys,
    )

    expect(Array.map([90, 70, 66, 60], (columns) => Function.pipe(stopped, fittedForm(columns), cellsOf))).toEqual([
      88, 70, 65, 46,
    ])
  })

  test("shortens the wording, then leaves out a location too long to show whole", () => {
    const defect = noticeForms(
      PauseNotice.cases.Defect.make({
        location: Option.some({ path: "/a/long-payment-gateway.ts", line: 84, column: 12 }),
      }),
      keys,
    )

    expect(Array.map([60, 55, 40], (columns) => fittedForm(defect, columns).text)).toEqual([
      "Paused on a defect raised at long-payment-gateway.ts:84:12.",
      "Paused on a defect at long-payment-gateway.ts:84:12.",
      "Paused on a defect.",
    ])
  })
})
