import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Logger from "effect/Logger"
import * as Option from "effect/Option"
import * as Stream from "effect/Stream"
import * as TestHost from "effect/ui/testing/TestHost"

import * as CommandRequests from "@efftui/commands/CommandRequests.ts"
import { DebugControl } from "@efftui/debug/control.ts"
import { Debuggee } from "@efftui/debug/debuggee.ts"
import { phaseOf } from "@efftui/debug/panel.ts"
import type { PanelModel } from "@efftui/debug/panel.ts"
import { visibleRows } from "@efftui/debug/tree.ts"
import * as DebugAuthority from "@efftui/debugger/DebugAuthority.ts"
import * as EffectDebugger from "@efftui/debugger/EffectDebugger.ts"
import * as TestComponent from "@efftui/testing/component.ts"
import { belowSession } from "@efftui/testing/debug-panes.ts"
import * as DebugSessions from "@efftui/testing/debug-session.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"

import { ContextMessage, ContextPane } from "./ContextPane.ts"

const it = testEffect(
  Layer.mergeAll(CommandRequests.commandRequestsLayer, TestComponent.componentHost, Logger.layer([])),
)

const mountPane = TestHost.mount(ContextPane.pipe(belowSession), { focus: "main", active: true })

const primitive = (name: string, display: string): EffectDebugger.Variable => ({
  name,
  value: EffectDebugger.RemoteValue.Primitive({ display }),
})

const hostile = [
  primitive("\ud800", "high"),
  primitive("\udc00", "low"),
  primitive("😀", "astral"),
  primitive("�", "replacement"),
  primitive("a/b", "slash"),
  primitive("a#2", "hash"),
  primitive("a", "first a"),
  primitive("a", "second a"),
  primitive("b", "plain"),
]

const shown = [
  "\ud800: high",
  "\udc00: low",
  "😀: astral",
  "�: replacement",
  "a/b: slash",
  "a#2: hash",
  "a: first a",
  "a: second a",
  "b: plain",
]

const rowsOf = (model: PanelModel) =>
  Function.pipe(
    model.tree,
    visibleRows,
    Array.map(
      (row) => `${"  ".repeat(row.depth)}${row.node.label}${row.node.detail === "" ? "" : `: ${row.node.detail}`}`,
    ),
  )

const keysOf = (model: PanelModel) =>
  Function.pipe(
    model.tree,
    visibleRows,
    Array.map((row) => row.node.key),
    Array.dedupe,
  )

const copiedAfter = Effect.fnUntraced(function* (moves: number) {
  yield* Effect.replicateEffect(TestComponent.press("tree.down"), moves, { discard: true })
  yield* TestComponent.press("selection.copy")

  const request = yield* CommandRequests.CommandRequests.use((requests) => requests.next)

  return CommandRequests.CommandRequest.guards.Copy(request)
    ? Option.flatMap(request.selected, (selected) => selected.copy)
    : Option.none()
})

for (const { where, through } of DebugSessions.debugLayers) {
  const attachedTo = (
    session: Parameters<typeof DebugSessions.attachedTo>[0],
    debugging?: Parameters<typeof DebugSessions.attachedTo>[1],
  ) => DebugSessions.attachedTo(session, debugging, through)

  const debugOver = (session: Parameters<typeof DebugSessions.debugOver>[0]) =>
    DebugSessions.debugOver(session, through)

  const pausedOn = (session: EffectDebugger.DebugSession) => attachedTo(session)

  describe(where, () => {
    describe("Effect Context with names the inspector allows", () => {
      it.effect("captures every service under its whole name and copies the one under the cursor", () =>
        Effect.gen(function* () {
          const pane = yield* mountPane

          const captured = yield* TestComponent.reach(
            pane,
            (model) => model.stage === "captured" || model.stage === "unavailable",
          )

          expect({ phase: phaseOf(captured.stage), rows: rowsOf(captured), keys: keysOf(captured).length }).toEqual({
            phase: "captured",
            rows: shown,
            keys: 9,
          })
          const maybeHigh = yield* copiedAfter(0)
          expect(maybeHigh).toEqual(Option.some({ name: "\ud800", text: "high" }))
          const maybeSecond = yield* copiedAfter(7)
          expect(maybeSecond).toEqual(Option.some({ name: "a", text: "second a" }))
        }).pipe(Effect.provide(pausedOn({ ...DebugSessions.checkoutSession, context: Effect.succeed(hostile) }))),
      )

      it.effect("expands a service whose properties have those names", () =>
        Effect.gen(function* () {
          const pane = yield* mountPane

          yield* TestComponent.reach(pane, (model) => model.stage === "captured")
          yield* TestComponent.press("tree.toggle")

          const expanded = yield* TestComponent.reach(
            pane,
            (model) =>
              model.stage === "captured" && (visibleRows(model.tree).length > 2 || Option.isSome(model.problem)),
          )

          expect({ rows: rowsOf(expanded), keys: keysOf(expanded).length, problem: expanded.problem }).toEqual({
            rows: ["Gateway: Gateway {}", ...Array.map(shown, (row) => `  ${row}`), 'effect/MinimumLogLevel: "Info"'],
            keys: 11,
            problem: Option.none(),
          })
          const maybeHigh = yield* copiedAfter(1)
          expect(maybeHigh).toEqual(Option.some({ name: "\ud800", text: "high" }))
          const maybeFirst = yield* copiedAfter(6)
          expect(maybeFirst).toEqual(Option.some({ name: "a", text: "first a" }))
        }).pipe(
          Effect.provide(
            pausedOn({
              ...DebugSessions.checkoutSession,
              context: Effect.succeed([
                {
                  name: "Gateway",
                  value: EffectDebugger.RemoteValue.Reference({
                    display: "Gateway {}",
                    objectId: EffectDebugger.RemoteObjectId.make("gateway"),
                  }),
                },
                primitive("effect/MinimumLogLevel", '"Info"'),
              ]),
              children: () => Effect.succeed(hostile),
            }),
          ),
        ),
      )
    })

    describe("Effect Context read after the debuggee paused again", () => {
      it.effect("expands a service under the pause its values were read from, not the pause it was told of", () =>
        Effect.gen(function* () {
          yield* DebugControl.use((control) => control.attach(DebugSessions.checkoutUrl))
          yield* DebugAuthority.DebugAuthority.use((authority) =>
            authority.changes.pipe(
              Stream.filter((update) => update.status.pauseGeneration === DebugAuthority.PauseGeneration.make(2)),
              Stream.runHead,
            ),
          )

          const pane = yield* mountPane
          yield* TestComponent.reach(pane, (model) => model.stage === "captured")

          pane.send(
            ContextMessage.ChangedDebuggee({
              debuggee: Debuggee.cases.Paused.make({
                pause: {
                  attachmentGeneration: DebugAuthority.AttachmentGeneration.make(1),
                  pauseGeneration: DebugAuthority.PauseGeneration.make(1),
                },
              }),
            }),
          )
          yield* TestComponent.reach(pane, (model) => model.stage === "captured")
          yield* TestComponent.press("tree.toggle")

          const expanded = yield* TestComponent.reach(
            pane,
            (model) =>
              model.stage === "captured" && (visibleRows(model.tree).length > 2 || Option.isSome(model.problem)),
          )

          expect({ rows: rowsOf(expanded), problem: expanded.problem }).toEqual({
            rows: [
              `app/PaymentGateway: ${DebugSessions.gatewayValue}`,
              '  baseUrl: "https://pay.example.test"',
              "  timeout: 5000",
              'effect/MinimumLogLevel: "Info"',
            ],
            problem: Option.none(),
          })
        }).pipe(
          Effect.provide(
            debugOver({
              ...DebugSessions.checkoutSession,
              state: Stream.make(
                EffectDebugger.DebuggeeState.Paused({ reason: "other", location: Option.none() }),
                EffectDebugger.DebuggeeState.Running(),
                EffectDebugger.DebuggeeState.Paused({ reason: "other", location: Option.none() }),
              ).pipe(Stream.concat(Stream.never)),
            }),
          ),
        ),
      )
    })
  })
}
