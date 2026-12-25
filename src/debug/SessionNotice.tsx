import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Order from "effect/Order"

import { consumerLabel } from "@efftui/debugger/DebugAuthority.ts"
import type { DebuggerStatus } from "@efftui/debugger/DebugAuthority.ts"
import { shortLocationLabel } from "@efftui/editor/SourceLocation.ts"
import type { SourceLocation } from "@efftui/editor/SourceLocation.ts"
import { useCommandKeys } from "@efftui/keymap/hooks.ts"
import { CommandMap } from "@efftui/keymap/keybind.ts"
import type { Theme } from "@efftui/theme/palette.ts"
import { SafeSpan, SafeText } from "@efftui/ui/SafeText.tsx"
import { cellWidth, displayText, endEllipsis, labelText } from "@efftui/ui/display-text.ts"
import { useTheme } from "@efftui/ui/use-theme.ts"

import { PauseNotice } from "./pause.ts"
import { ForeignClaim } from "./session.ts"

type KeyHint = { readonly before: string; readonly keys: string; readonly after: string }

type NoticeForm = { readonly text: string; readonly hint: Option.Option<KeyHint> }

type Keys = { readonly pause: Option.Option<string>; readonly attach: Option.Option<string> }

const form = (text: string, hint: Option.Option<KeyHint> = Option.none()): NoticeForm => ({ text, hint })

const withKeys = (keys: Option.Option<string>, before: string, after: string) =>
  Option.map(keys, (bound) => ({ before, keys: bound, after }))

type Forms = Array.NonEmptyReadonlyArray<NoticeForm>

type Statements = Array.NonEmptyReadonlyArray<string>

const pausedForms = (keys: Keys, statements: Statements, extra: string): Forms => {
  const resume = withKeys(keys.pause, " Resume with ", ".")
  const short = withKeys(keys.pause, " Resume: ", "")

  return [
    form(`${Array.headNonEmpty(statements)}${extra}.`, resume),
    ...Array.flatMap(statements, (statement) => [
      form(`${statement}.`, resume),
      form(`${statement}.`, short),
      form(`${statement}.`),
    ]),
  ]
}

const pauseStatements = (reason: string, location: Option.Option<SourceLocation>, verdict: string): Statements =>
  Option.match(location, {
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

const defectStatements = (location: Option.Option<SourceLocation>): Statements =>
  Option.match(location, {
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
    Detached: ({ agentEnded }): Forms => {
      const attach = withKeys(keys.attach, " Attach with ", ".")
      const detached: Forms = [form("No debug session.", attach), form("No debug session.")]

      return Option.match(agentEnded, {
        onNone: () => detached,
        onSome: (why): Forms => [form(`${why}.`, attach), form(`${why}.`), ...detached],
      })
    },
    Attaching: ({ url }): Forms => [form(`Attaching to ${url}`), form("Attaching…")],
    Running: (): Forms => [
      form("Running.", withKeys(keys.pause, " Pause with ", ", or wait for a debugger statement.")),
      form("Running.", withKeys(keys.pause, " Pause with ", ".")),
      form("Running."),
    ],
    Reading: ({ reason }): Forms => [
      form(`Paused (${reason}). Reading the pause…`),
      form(`Paused (${reason}).`),
      form("Paused. Reading the pause…"),
    ],
    Defect: ({ location }) => pausedForms(keys, defectStatements(location), ""),
    Stopped: ({ reason, location, transpiled }) =>
      pausedForms(keys, pauseStatements(reason, location, ""), transpiled ? " (transpiled line)" : ""),
    Unchecked: ({ reason, location }) => pausedForms(keys, pauseStatements(reason, location, checkFailed), ""),
    Detaching: (): Forms => [form("Detaching…")],
    Failed: ({ problem }) =>
      Option.match(problem, {
        onNone: (): Forms => [form("The debug session failed.")],
        onSome: (reason): Forms => [form(`The debug session failed: ${reason}.`), form("The debug session failed.")],
      }),
  }),
)

const formCells = ({ text, hint }: NoticeForm) =>
  cellWidth(displayText(text)) +
  Option.match(hint, { onNone: () => 0, onSome: ({ before, keys, after }) => cellWidth(`${before}${keys}${after}`) })

export const fittedForm: {
  (columns: number): (forms: Forms) => NoticeForm
  (forms: Forms, columns: number): NoticeForm
} = Function.dual(2, (forms: Forms, columns: number): NoticeForm =>
  Option.getOrElse(
    Array.findFirst(forms, (candidate) => formCells(candidate) <= columns),
    () => Array.lastNonEmpty(forms),
  ),
)

const tone = (theme: Theme, notice: PauseNotice) =>
  PauseNotice.match(notice, {
    Detached: () => theme.text,
    Attaching: () => theme.info,
    Running: () => theme.success,
    Reading: () => theme.warning,
    Defect: () => theme.warning,
    Stopped: () => theme.warning,
    Unchecked: () => theme.error,
    Detaching: () => theme.textMuted,
    Failed: () => theme.error,
  })

const agentHolder = ({ controller }: DebuggerStatus) =>
  controller.pipe(
    Option.map(({ consumer }) => consumer),
    Option.filter(({ kind }) => kind === "agent"),
  )

const foreignLease = (claims: ReadonlyArray<ForeignClaim>) => Array.findFirst(claims, ForeignClaim.$is("Lease"))

const foreignSetter = (claims: ReadonlyArray<ForeignClaim>) => Array.findFirst(claims, ForeignClaim.$is("AgentControl"))

const unlessHeld = (held: boolean, keys: Option.Option<string>) => (held ? Option.none<string>() : keys)

export const SessionNotice = ({
  notice,
  held,
  columns,
}: {
  readonly notice: PauseNotice
  readonly held: boolean
  readonly columns: number
}) => {
  const theme = useTheme()

  const keys = {
    pause: unlessHeld(held, useCommandKeys(CommandMap.debug_pause_resume)),
    attach: unlessHeld(held, useCommandKeys(CommandMap.debug_attach)),
  }

  const { text, hint } = fittedForm(noticeForms(notice, keys), columns)

  return (
    <SafeText height={1} flexShrink={0} wrapMode="none" truncate fg={tone(theme, notice)}>
      {text}
      {Option.match(hint, {
        onNone: () => null,
        onSome: ({ before, keys: bound, after }) => (
          <>
            {before}
            <SafeSpan fg={theme.accent}>{bound}</SafeSpan>
            {after}
          </>
        ),
      })}
    </SafeText>
  )
}

const notThisTui = (ownLabel: boolean) => (ownLabel ? ", not this TUI" : "")

type Labelled = { readonly label: string; readonly text: (label: string) => string }

const labelled = (label: string, text: (label: string) => string): Labelled => ({ label: labelText(label), text })

const unlabelled = (text: string): Labelled => ({ label: "", text: () => text })

const READABLE_LABEL = 8

const SHORTEST_LABEL = 4

const whole =
  ({ label, text }: Labelled) =>
  (hint: Option.Option<KeyHint>) =>
    form(text(label), hint)

type Shortened = { readonly form: NoticeForm; readonly shown: number }

const shortened =
  (columns: number, shortest: number, entry: Labelled) =>
  (hint: Option.Option<KeyHint>): Option.Option<Shortened> => {
    const cells = columns - formCells(form(entry.text(""), hint))
    const shown = endEllipsis(entry.label, cells)

    return cells >= Number.min(cellWidth(entry.label), shortest)
      ? Option.some({ form: form(entry.text(shown), hint), shown: cellWidth(shown) })
      : Option.none()
  }

const mostShown = Order.flip(Order.mapInput(Number.Order, ({ shown }: Shortened) => shown))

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
  const setter = foreignSetter(claims)
  const notBySetter = `${setting}, not by this TUI.`

  return Option.match(holderOf(status, claims), {
    onNone: () =>
      Option.match(setter, {
        onNone: (): Array.NonEmptyReadonlyArray<Labelled> => [unlabelled(`${setting}.`)],
        onSome: ({ claimant, ownLabel }) => [
          labelled(consumerLabel(claimant), (label) => `${setting}, set by ${label}${notThisTui(ownLabel)}.`),
          unlabelled(notBySetter),
        ],
      }),
    onSome: ({ holder, ownLabel }) => {
      const held = (label: string) => `${label} holds the debugger${notThisTui(ownLabel)}.`
      const holding = (settled: string) => labelled(consumerLabel(holder), (label) => `${held(label)} ${settled}`)

      return Option.match(setter, {
        onNone: (): Array.NonEmptyReadonlyArray<Labelled> => [
          holding(`${setting}.`),
          labelled(consumerLabel(holder), held),
        ],
        onSome: (claim) => [
          holding(`${setting}, set by ${labelText(consumerLabel(claim.claimant))}${notThisTui(claim.ownLabel)}.`),
          holding(notBySetter),
        ],
      })
    },
  })
}

const holderOf = (status: DebuggerStatus, claims: ReadonlyArray<ForeignClaim>) =>
  agentHolder(status).pipe(
    Option.map((holder) => ({ holder, ownLabel: false })),
    Option.orElse(() => Option.map(foreignLease(claims), ({ claimant, ownLabel }) => ({ holder: claimant, ownLabel }))),
  )

export const controlForms = ({
  status,
  claims,
  key,
  columns,
}: {
  readonly status: DebuggerStatus
  readonly claims: ReadonlyArray<ForeignClaim>
  readonly key: Option.Option<string>
  readonly columns: number
}): Forms => {
  const verb = status.agentControl ? "Block" : "Allow"
  const hints = [withKeys(key, ` ${verb} with `, "."), withKeys(key, ` ${verb}: `, "")]
  const unhinted = Option.none<KeyHint>()
  const texts = controlTexts(status, claims)
  const last = Array.lastNonEmpty(texts)

  return Array.append(
    [
      ...Array.flatMap(texts, (text) => Array.map(hints, whole(text))),
      ...Array.flatMap(texts, shortenedForms(columns, READABLE_LABEL, hints)),
      ...Array.map(texts, (text) => whole(text)(unhinted)),
      ...Array.flatMap(texts, shortenedForms(columns, SHORTEST_LABEL, hints)),
      ...Array.flatMap(texts, shortenedForms(columns, SHORTEST_LABEL, [unhinted])),
    ],
    form(last.text(endEllipsis(last.label, SHORTEST_LABEL))),
  )
}

export const ControlNotice = ({
  status,
  claims,
  columns,
}: {
  readonly status: DebuggerStatus
  readonly claims: ReadonlyArray<ForeignClaim>
  readonly columns: number
}) => {
  const theme = useTheme()
  const key = useCommandKeys(CommandMap.debug_agent_control)
  const { text, hint } = fittedForm(controlForms({ status, claims, key, columns }), columns)

  return (
    <SafeText
      height={1}
      flexShrink={0}
      wrapMode="none"
      truncate
      fg={Option.isSome(agentHolder(status)) || claims.length > 0 ? theme.warning : theme.textMuted}
    >
      {text}
      {Option.match(hint, {
        onNone: () => null,
        onSome: ({ before, keys: bound, after }) => (
          <>
            {before}
            <SafeSpan fg={theme.accent}>{bound}</SafeSpan>
            {after}
          </>
        ),
      })}
    </SafeText>
  )
}
