import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Logger from "effect/Logger"
import * as Option from "effect/Option"
import * as Stream from "effect/Stream"
import * as TestHost from "effect/ui/testing/TestHost"

import { CommandRequest, CommandRequests, commandRequestsLayer } from "@efftui/commands/CommandRequests.ts"
import { DebugControl } from "@efftui/debug/control.ts"
import { Debuggee } from "@efftui/debug/debuggee.ts"
import { phaseOf } from "@efftui/debug/panel.ts"
import type { PanelModel } from "@efftui/debug/panel.ts"
import { visibleRows } from "@efftui/debug/tree.ts"
import { AttachmentGeneration, DebugAuthority, PauseGeneration } from "@efftui/debugger/DebugAuthority.ts"
import { DebuggeeState, RemoteObjectId, RemoteValue } from "@efftui/debugger/EffectDebugger.ts"
import type { DebugSession, Variable } from "@efftui/debugger/EffectDebugger.ts"
import { componentHost, press, reach } from "@efftui/testing/component.ts"
import { belowSession } from "@efftui/testing/debug-panes.ts"
import {
  attachedTo as attachedThrough,
  checkoutSession,
  checkoutUrl,
  debugOver as debugOverThrough,
  gatewayValue,
  debugLayers,
} from "@efftui/testing/debug-session.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"

import { ContextMessage, ContextPane } from "./ContextPane.ts"

const it = testEffect(Layer.mergeAll(commandRequestsLayer, componentHost, Logger.layer([])))

const mountPane = TestHost.mount(ContextPane.pipe(belowSession), { focus: "main", active: true })

const primitive = (name: string, display: string): Variable => ({ name, value: RemoteValue.Primitive({ display }) })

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
  Array.map(
    visibleRows(model.tree),
    ({ node, depth }) => `${"  ".repeat(depth)}${node.label}${node.detail === "" ? "" : `: ${node.detail}`}`,
  )

const keysOf = (model: PanelModel) => Array.dedupe(Array.map(visibleRows(model.tree), ({ node }) => node.key))

const copiedAfter = Effect.fnUntraced(function* (moves: number) {
  yield* Effect.replicateEffect(press("tree.down"), moves, { discard: true })
  yield* press("selection.copy")

  const request = yield* CommandRequests.use((requests) => requests.next)

  return CommandRequest.guards.Copy(request) ? Option.flatMap(request.selected, ({ copy }) => copy) : Option.none()
})

for (const { where, through } of debugLayers) {
  const attachedTo = (
    session: Parameters<typeof attachedThrough>[0],
    debugging?: Parameters<typeof attachedThrough>[1],
  ) => attachedThrough(session, debugging, through)

  const debugOver = (session: Parameters<typeof debugOverThrough>[0]) => debugOverThrough(session, through)

  const pausedOn = (session: DebugSession) => attachedTo(session)

  describe(where, () => {
    describe("Effect Context with names the inspector allows", () => {
      it.effect("captures every service under its whole name and copies the one under the cursor", () =>
        Effect.gen(function* () {
          const pane = yield* mountPane

          const captured = yield* reach(pane, (model) => model.stage === "captured" || model.stage === "unavailable")

          expect({ phase: phaseOf(captured.stage), rows: rowsOf(captured), keys: keysOf(captured).length }).toEqual({
            phase: "captured",
            rows: shown,
            keys: 9,
          })
          const high = yield* copiedAfter(0)
          expect(high).toEqual(Option.some({ name: "\ud800", text: "high" }))
          const second = yield* copiedAfter(7)
          expect(second).toEqual(Option.some({ name: "a", text: "second a" }))
        }).pipe(Effect.provide(pausedOn({ ...checkoutSession, context: Effect.succeed(hostile) }))),
      )

      it.effect("expands a service whose properties have those names", () =>
        Effect.gen(function* () {
          const pane = yield* mountPane

          yield* reach(pane, (model) => model.stage === "captured")
          yield* press("tree.toggle")

          const expanded = yield* reach(
            pane,
            (model) =>
              model.stage === "captured" && (visibleRows(model.tree).length > 2 || Option.isSome(model.problem)),
          )

          expect({ rows: rowsOf(expanded), keys: keysOf(expanded).length, problem: expanded.problem }).toEqual({
            rows: ["Gateway: Gateway {}", ...Array.map(shown, (row) => `  ${row}`), 'effect/MinimumLogLevel: "Info"'],
            keys: 11,
            problem: Option.none(),
          })
          const high = yield* copiedAfter(1)
          expect(high).toEqual(Option.some({ name: "\ud800", text: "high" }))
          const first = yield* copiedAfter(6)
          expect(first).toEqual(Option.some({ name: "a", text: "first a" }))
        }).pipe(
          Effect.provide(
            pausedOn({
              ...checkoutSession,
              context: Effect.succeed([
                {
                  name: "Gateway",
                  value: RemoteValue.Reference({ display: "Gateway {}", objectId: RemoteObjectId.make("gateway") }),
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
          yield* DebugControl.use((control) => control.attach(checkoutUrl))
          yield* DebugAuthority.use((authority) =>
            authority.changes.pipe(
              Stream.filter(({ status }) => status.pauseGeneration === PauseGeneration.make(2)),
              Stream.runHead,
            ),
          )

          const pane = yield* mountPane
          yield* reach(pane, (model) => model.stage === "captured")

          pane.send(
            ContextMessage.ChangedDebuggee({
              debuggee: Debuggee.cases.Paused.make({
                pause: { attachmentGeneration: AttachmentGeneration.make(1), pauseGeneration: PauseGeneration.make(1) },
              }),
            }),
          )
          yield* reach(pane, (model) => model.stage === "captured")
          yield* press("tree.toggle")

          const expanded = yield* reach(
            pane,
            (model) =>
              model.stage === "captured" && (visibleRows(model.tree).length > 2 || Option.isSome(model.problem)),
          )

          expect({ rows: rowsOf(expanded), problem: expanded.problem }).toEqual({
            rows: [
              `app/PaymentGateway: ${gatewayValue}`,
              '  baseUrl: "https://pay.example.test"',
              "  timeout: 5000",
              'effect/MinimumLogLevel: "Info"',
            ],
            problem: Option.none(),
          })
        }).pipe(
          Effect.provide(
            debugOver({
              ...checkoutSession,
              state: Stream.make(
                DebuggeeState.Paused({ reason: "other", location: Option.none() }),
                DebuggeeState.Running(),
                DebuggeeState.Paused({ reason: "other", location: Option.none() }),
              ).pipe(Stream.concat(Stream.never)),
            }),
          ),
        ),
      )
    })
  })
}
