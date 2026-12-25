import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Order from "effect/Order"

import { consumerLabel } from "@efftui/debugger/DebugAuthority.ts"
import type { DebuggerStatus } from "@efftui/debugger/DebugAuthority.ts"
import { shortLocationLabel } from "@efftui/editor/SourceLocation.ts"
import type { SourceLocation } from "@efftui/editor/SourceLocation.ts"
import * as DisplayText from "@efftui/ui/display-text.ts"

import { PauseNotice } from "./pause.ts"
import { ForeignClaim } from "./session.ts"

type KeyHint = { readonly before: string; readonly keys: string; readonly after: string }

type NoticeForm = { readonly text: string; readonly hint: Option.Option<KeyHint> }

type Keys = { readonly pause: Option.Option<string>; readonly attach: Option.Option<string> }

const form = (text: string, maybeHint: Option.Option<KeyHint> = Option.none()): NoticeForm => ({
  text,
  hint: maybeHint,
})

const withKeys = (maybeKeys: Option.Option<string>, before: string, after: string) =>
  Option.map(maybeKeys, (bound) => ({ before, keys: bound, after }))

type Forms = Array.NonEmptyReadonlyArray<NoticeForm>

type Statements = Array.NonEmptyReadonlyArray<string>

const pausedForms = (keys: Keys, statements: Statements, extra: string): Forms => {
  const maybeResume = withKeys(keys.pause, " Resume with ", ".")
  const maybeShort = withKeys(keys.pause, " Resume: ", "")

  return [
    form(`${Array.headNonEmpty(statements)}${extra}.`, maybeResume),
    ...Array.flatMap(statements, (statement) => [
      form(`${statement}.`, maybeResume),
      form(`${statement}.`, maybeShort),
      form(`${statement}.`),
    ]),
  ]
}

const pauseStatements = (reason: string, maybeLocation: Option.Option<SourceLocation>, verdict: string): Statements =>
  Option.match(maybeLocation, {
    onNone: (): Statements => [`Paused (${reason})${verdict}`, `Paused${verdict}`],
    onSome: (where) => {
      const at = ` at ${shortLocationLabel(where)}`

      return [
        `Paused (${reason})${at}${verdict}`,
        `Paused${at}${verdict}`,
        `Paused (${reason})${verdict}`,
        `Paused${verdict}`,
      ]
    },
  })

const defectStatements = (maybeLocation: Option.Option<SourceLocation>): Statements =>
  Option.match(maybeLocation, {
    onNone: (): Statements => ["Paused on a defect"],
    onSome: (where) => [
      `Paused on a defect raised at ${shortLocationLabel(where)}`,
      `Paused on a defect at ${shortLocationLabel(where)}`,
      "Paused on a defect",
    ],
  })

const checkFailed = "; defect check failed"

export const noticeForms: {
  (keys: Keys): (notice: PauseNotice) => Forms
  (notice: PauseNotice, keys: Keys): Forms
} = Function.dual(2, (notice: PauseNotice, keys: Keys): Forms =>
  PauseNotice.match(notice, {
    Detached: (ended): Forms => {
      const maybeAttach = withKeys(keys.attach, " Attach with ", ".")
      const detached: Forms = [form("No debug session.", maybeAttach), form("No debug session.")]

      return Option.match(ended.agentEnded, {
        onNone: () => detached,
        onSome: (why): Forms => [form(`${why}.`, maybeAttach), form(`${why}.`), ...detached],
      })
    },
    Attaching: (attaching): Forms => [form(`Attaching to ${attaching.url}`), form("Attaching…")],
    Running: (): Forms => [
      form("Running.", withKeys(keys.pause, " Pause with ", ", or wait for a debugger statement.")),
      form("Running.", withKeys(keys.pause, " Pause with ", ".")),
      form("Running."),
    ],
    Reading: (reading): Forms => [
      form(`Paused (${reading.reason}). Reading the pause…`),
      form(`Paused (${reading.reason}).`),
      form("Paused. Reading the pause…"),
    ],
    Defect: (defect) => pausedForms(keys, defectStatements(defect.location), ""),
    Stopped: (stopped) =>
      pausedForms(
        keys,
        pauseStatements(stopped.reason, stopped.location, ""),
        stopped.transpiled ? " (transpiled line)" : "",
      ),
    Unchecked: (unchecked) => pausedForms(keys, pauseStatements(unchecked.reason, unchecked.location, checkFailed), ""),
    Detaching: (): Forms => [form("Detaching…")],
    Failed: (failed) =>
      Option.match(failed.problem, {
        onNone: (): Forms => [form("The debug session failed.")],
        onSome: (reason): Forms => [form(`The debug session failed: ${reason}.`), form("The debug session failed.")],
      }),
  }),
)

const formCells = (candidate: NoticeForm) =>
  DisplayText.cellWidth(DisplayText.displayText(candidate.text)) +
  Option.match(candidate.hint, {
    onNone: () => 0,
    onSome: (hint) => DisplayText.cellWidth(`${hint.before}${hint.keys}${hint.after}`),
  })

export const fittedForm: {
  (columns: number): (forms: Forms) => NoticeForm
  (forms: Forms, columns: number): NoticeForm
} = Function.dual(2, (forms: Forms, columns: number): NoticeForm =>
  Option.getOrElse(
    Array.findFirst(forms, (candidate) => formCells(candidate) <= columns),
    () => Array.lastNonEmpty(forms),
  ),
)

const agentHolder = (status: DebuggerStatus) =>
  status.controller.pipe(
    Option.map((controller) => controller.consumer),
    Option.filter((consumer) => consumer.kind === "agent"),
  )

const foreignLease = (claims: ReadonlyArray<ForeignClaim>) => Array.findFirst(claims, ForeignClaim.guards.Lease)

const foreignSetter = (claims: ReadonlyArray<ForeignClaim>) => Array.findFirst(claims, ForeignClaim.guards.AgentControl)

const notThisTui = (ownLabel: boolean) => (ownLabel ? ", not this TUI" : "")

type Labelled = { readonly label: string; readonly text: (label: string) => string }

const labelled = (label: string, text: (label: string) => string): Labelled => ({
  label: DisplayText.labelText(label),
  text,
})

const unlabelled = (text: string): Labelled => ({ label: "", text: () => text })

const READABLE_LABEL = 8

const SHORTEST_LABEL = 4

const whole = (entry: Labelled) => (maybeHint: Option.Option<KeyHint>) => form(entry.text(entry.label), maybeHint)

type Shortened = { readonly form: NoticeForm; readonly shown: number }

const shortened =
  (columns: number, shortest: number, entry: Labelled) =>
  (maybeHint: Option.Option<KeyHint>): Option.Option<Shortened> => {
    const cells = columns - formCells(form(entry.text(""), maybeHint))
    const shown = DisplayText.endEllipsis(entry.label, cells)

    return cells >= Number.min(DisplayText.cellWidth(entry.label), shortest)
      ? Option.some({ form: form(entry.text(shown), maybeHint), shown: DisplayText.cellWidth(shown) })
      : Option.none()
  }

const mostShown = Order.flip(Order.mapInput(Number.Order, (entry: Shortened) => entry.shown))

const shortenedForms =
  (columns: number, shortest: number, hints: ReadonlyArray<Option.Option<KeyHint>>) => (entry: Labelled) =>
    Array.map(
      Array.sort(Array.getSomes(Array.map(hints, shortened(columns, shortest, entry))), mostShown),
      (shortenedForm) => shortenedForm.form,
    )

const controlTexts = (
  status: DebuggerStatus,
  claims: ReadonlyArray<ForeignClaim>,
): Array.NonEmptyReadonlyArray<Labelled> => {
  const setting = `Agent control ${status.agentControl ? "on" : "off"}`
  const maybeSetter = foreignSetter(claims)
  const notBySetter = `${setting}, not by this TUI.`

  return Option.match(holderOf(status, claims), {
    onNone: () =>
      Option.match(maybeSetter, {
        onNone: (): Array.NonEmptyReadonlyArray<Labelled> => [unlabelled(`${setting}.`)],
        onSome: (claim) => [
          labelled(
            consumerLabel(claim.claimant),
            (label) => `${setting}, set by ${label}${notThisTui(claim.ownLabel)}.`,
          ),
          unlabelled(notBySetter),
        ],
      }),
    onSome: (controller) => {
      const held = (label: string) => `${label} holds the debugger${notThisTui(controller.ownLabel)}.`
      const holding = (settled: string) =>
        labelled(consumerLabel(controller.holder), (label) => `${held(label)} ${settled}`)

      return Option.match(maybeSetter, {
        onNone: (): Array.NonEmptyReadonlyArray<Labelled> => [
          holding(`${setting}.`),
          labelled(consumerLabel(controller.holder), held),
        ],
        onSome: (claim) => [
          holding(
            `${setting}, set by ${DisplayText.labelText(consumerLabel(claim.claimant))}${notThisTui(claim.ownLabel)}.`,
          ),
          holding(notBySetter),
        ],
      })
    },
  })
}

const holderOf = (status: DebuggerStatus, claims: ReadonlyArray<ForeignClaim>) =>
  agentHolder(status).pipe(
    Option.map((holder) => ({ holder, ownLabel: false })),
    Option.orElse(() =>
      Option.map(foreignLease(claims), (claim) => ({ holder: claim.claimant, ownLabel: claim.ownLabel })),
    ),
  )

export const controlForms = (control: {
  readonly status: DebuggerStatus
  readonly claims: ReadonlyArray<ForeignClaim>
  readonly key: Option.Option<string>
  readonly columns: number
}): Forms => {
  const verb = control.status.agentControl ? "Block" : "Allow"
  const hints = [withKeys(control.key, ` ${verb} with `, "."), withKeys(control.key, ` ${verb}: `, "")]
  const maybeUnhinted = Option.none<KeyHint>()
  const texts = controlTexts(control.status, control.claims)
  const last = Array.lastNonEmpty(texts)

  return Array.append(
    [
      ...Array.flatMap(texts, (text) => Array.map(hints, whole(text))),
      ...Array.flatMap(texts, shortenedForms(control.columns, READABLE_LABEL, hints)),
      ...Array.map(texts, (text) => whole(text)(maybeUnhinted)),
      ...Array.flatMap(texts, shortenedForms(control.columns, SHORTEST_LABEL, hints)),
      ...Array.flatMap(texts, shortenedForms(control.columns, SHORTEST_LABEL, [maybeUnhinted])),
    ],
    form(last.text(DisplayText.endEllipsis(last.label, SHORTEST_LABEL))),
  )
}
