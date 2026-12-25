import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Match from "effect/Match"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Order from "effect/Order"

import { consumerLabel } from "@efftui/debugger/DebugAuthority.ts"
import type { DebuggerStatus } from "@efftui/debugger/DebugAuthority.ts"
import { shortLocationLabel } from "@efftui/editor/SourceLocation.ts"
import type { SourceLocation } from "@efftui/editor/SourceLocation.ts"
import * as DisplayText from "@efftui/ui/display-text.ts"

import type { PauseNotice } from "./pause.ts"
import { ForeignClaim } from "./session.ts"

type KeyHint = { readonly before: string; readonly keys: string; readonly after: string }

type NoticeForm = { readonly text: string; readonly hint: Option.Option<KeyHint> }

type Keys = { readonly pause: Option.Option<string>; readonly attach: Option.Option<string> }

const form = (text: string, maybeHint: Option.Option<KeyHint> = Option.none()): NoticeForm => ({
  text,
  hint: maybeHint,
})

const withKeys = (maybeKeys: Option.Option<string>, around: Omit<KeyHint, "keys">) =>
  Option.map(maybeKeys, (keys) => ({ ...around, keys }))

type Forms = Array.NonEmptyReadonlyArray<NoticeForm>

type Statements = Array.NonEmptyReadonlyArray<string>

const pausedForms = (keys: Keys, statements: Statements, extra: string): Forms => {
  const maybeResume = withKeys(keys.pause, { before: " Resume with ", after: "." })
  const maybeShort = withKeys(keys.pause, { before: " Resume: ", after: "" })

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
    onNone: () => [`Paused (${reason})${verdict}`, `Paused${verdict}`],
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
    onNone: () => ["Paused on a defect"],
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
  Match.value(notice).pipe(
    Match.withReturnType<Forms>(),
    Match.tagsExhaustive({
      Detached: (ended) => {
        const maybeAttach = withKeys(keys.attach, { before: " Attach with ", after: "." })
        const detached: Forms = [form("No debug session.", maybeAttach), form("No debug session.")]

        return Option.match(ended.agentEnded, {
          onNone: () => detached,
          onSome: (why) => [form(`${why}.`, maybeAttach), form(`${why}.`), ...detached],
        })
      },
      Attaching: (attaching) => [form(`Attaching to ${attaching.url}`), form("Attaching…")],
      Running: () => [
        form(
          "Running.",
          withKeys(keys.pause, { before: " Pause with ", after: ", or wait for a debugger statement." }),
        ),
        form("Running.", withKeys(keys.pause, { before: " Pause with ", after: "." })),
        form("Running."),
      ],
      Reading: (reading) => [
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
      Unchecked: (unchecked) =>
        pausedForms(keys, pauseStatements(unchecked.reason, unchecked.location, checkFailed), ""),
      Detaching: () => [form("Detaching…")],
      Failed: (failed) =>
        Option.match(failed.problem, {
          onNone: () => [form("The debug session failed.")],
          onSome: (reason) => [form(`The debug session failed: ${reason}.`), form("The debug session failed.")],
        }),
    }),
  ),
)

const formCells = (candidate: NoticeForm) =>
  Function.pipe(candidate.text, DisplayText.displayText, DisplayText.cellWidth) +
  Option.match(candidate.hint, {
    onNone: () => 0,
    onSome: (hint) => DisplayText.cellWidth(`${hint.before}${hint.keys}${hint.after}`),
  })

export const fittedForm: {
  (columns: number): (forms: Forms) => NoticeForm
  (forms: Forms, columns: number): NoticeForm
} = Function.dual(2, (forms: Forms, columns: number): NoticeForm =>
  Function.pipe(
    forms,
    Array.findFirst((candidate) => formCells(candidate) <= columns),
    Option.getOrElse(() => Array.lastNonEmpty(forms)),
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

type Room = { readonly columns: number; readonly shortest: number }

const shortened =
  (entry: Labelled, room: Room) =>
  (maybeHint: Option.Option<KeyHint>): Option.Option<Shortened> => {
    const cells = room.columns - formCells(form(entry.text(""), maybeHint))
    const shown = DisplayText.endEllipsis(entry.label, cells)

    return cells >= Number.min(DisplayText.cellWidth(entry.label), room.shortest)
      ? Option.some({ form: form(entry.text(shown), maybeHint), shown: DisplayText.cellWidth(shown) })
      : Option.none()
  }

const mostShown = Order.flip(Order.mapInput(Number.Order, (entry: Shortened) => entry.shown))

const shortenedForms = (hints: ReadonlyArray<Option.Option<KeyHint>>, room: Room) => (entry: Labelled) =>
  Function.pipe(
    hints,
    Array.map(shortened(entry, room)),
    Array.getSomes,
    Array.sortBy(mostShown),
    Array.map((shortenedForm) => shortenedForm.form),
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
        onNone: () => [unlabelled(`${setting}.`)],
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
        onNone: () => [holding(`${setting}.`), labelled(consumerLabel(controller.holder), held)],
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
      foreignLease(claims).pipe(Option.map((claim) => ({ holder: claim.claimant, ownLabel: claim.ownLabel }))),
    ),
  )

export const controlForms = (control: {
  readonly status: DebuggerStatus
  readonly claims: ReadonlyArray<ForeignClaim>
  readonly key: Option.Option<string>
  readonly columns: number
}): Forms => {
  const verb = control.status.agentControl ? "Block" : "Allow"

  const hints = [
    withKeys(control.key, { before: ` ${verb} with `, after: "." }),
    withKeys(control.key, { before: ` ${verb}: `, after: "" }),
  ]

  const readable = { columns: control.columns, shortest: READABLE_LABEL }
  const shortest = { columns: control.columns, shortest: SHORTEST_LABEL }
  const texts = controlTexts(control.status, control.claims)
  const last = Array.lastNonEmpty(texts)

  return Array.append(
    [
      ...Array.flatMap(texts, (text) => Array.map(hints, whole(text))),
      ...Array.flatMap(texts, shortenedForms(hints, readable)),
      ...Array.map(texts, (text) => form(text.text(text.label))),
      ...Array.flatMap(texts, shortenedForms(hints, shortest)),
      ...Array.flatMap(texts, shortenedForms([Option.none()], shortest)),
    ],
    form(last.text(DisplayText.endEllipsis(last.label, SHORTEST_LABEL))),
  )
}
