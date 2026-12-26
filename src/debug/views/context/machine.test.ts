import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Logger from "effect/Logger"
import * as Option from "effect/Option"
import * as Stream from "effect/Stream"
import type { AnyActorRef, SnapshotFrom } from "xstate"

import { CommandRequest, CommandRequests, commandRequestsLayer } from "@efftui/commands/CommandRequests.ts"
import { DebugControl } from "@efftui/debug/control.ts"
import { phaseOf } from "@efftui/debug/panel.ts"
import { visibleRows } from "@efftui/debug/tree.ts"
import { AttachmentGeneration, DebugAuthority, PauseGeneration } from "@efftui/debugger/DebugAuthority.ts"
import { DebuggeeState, RemoteObjectId, RemoteValue } from "@efftui/debugger/EffectDebugger.ts"
import type { DebugSession, Variable } from "@efftui/debugger/EffectDebugger.ts"
import {
  attachedTo as attachedThrough,
  checkoutSession,
  checkoutUrl,
  debugOver as debugOverThrough,
  gatewayValue,
  debugLayers,
} from "@efftui/testing/debug-session.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { createEffectActor, send, waitFor } from "@xstate/effect"

import { contextPanelMachine } from "./machine.ts"

const it = testEffect(Layer.mergeAll(commandRequestsLayer, Logger.layer([])))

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

const rowsOf = (snapshot: SnapshotFrom<typeof contextPanelMachine>) =>
  Array.map(
    visibleRows(snapshot.context.tree),
    ({ node, depth }) => `${"  ".repeat(depth)}${node.label}${node.detail === "" ? "" : `: ${node.detail}`}`,
  )

const keysOf = (snapshot: SnapshotFrom<typeof contextPanelMachine>) =>
  Array.dedupe(Array.map(visibleRows(snapshot.context.tree), ({ node }) => node.key))

const copiedAfter = Effect.fnUntraced(function* (actor: AnyActorRef, moves: number) {
  yield* Effect.replicateEffect(send(actor, { type: "CURSOR.NEXT" }), moves, { discard: true })
  yield* send(actor, { type: "VALUE.COPY" })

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
          const actor = yield* createEffectActor(contextPanelMachine)

          const captured = yield* waitFor(
            actor,
            (snapshot) => snapshot.matches("captured") || snapshot.matches("unavailable"),
          )

          expect({ phase: phaseOf(captured.value), rows: rowsOf(captured), keys: keysOf(captured).length }).toEqual({
            phase: "captured",
            rows: shown,
            keys: 9,
          })
          const high = yield* copiedAfter(actor, 0)
          expect(high).toEqual(Option.some({ name: "\ud800", text: "high" }))
          const second = yield* copiedAfter(actor, 7)
          expect(second).toEqual(Option.some({ name: "a", text: "second a" }))
        }).pipe(Effect.provide(pausedOn({ ...checkoutSession, context: Effect.succeed(hostile) }))),
      )

      it.effect("expands a service whose properties have those names", () =>
        Effect.gen(function* () {
          const actor = yield* createEffectActor(contextPanelMachine)

          yield* waitFor(actor, (snapshot) => snapshot.matches("captured"))
          yield* send(actor, { type: "NODE.TOGGLE" })

          const expanded = yield* waitFor(
            actor,
            (snapshot) =>
              snapshot.matches("captured") &&
              (visibleRows(snapshot.context.tree).length > 2 || Option.isSome(snapshot.context.problem)),
          )

          expect({ rows: rowsOf(expanded), keys: keysOf(expanded).length, problem: expanded.context.problem }).toEqual({
            rows: ["Gateway: Gateway {}", ...Array.map(shown, (row) => `  ${row}`), 'effect/MinimumLogLevel: "Info"'],
            keys: 11,
            problem: Option.none(),
          })
          const high = yield* copiedAfter(actor, 1)
          expect(high).toEqual(Option.some({ name: "\ud800", text: "high" }))
          const first = yield* copiedAfter(actor, 6)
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

          const actor = yield* createEffectActor(contextPanelMachine)
          yield* waitFor(actor, (snapshot) => snapshot.matches("captured"))

          yield* send(actor, {
            type: "DEBUGGEE.PAUSED",
            reason: "other",
            location: Option.none(),
            pause: { attachmentGeneration: AttachmentGeneration.make(1), pauseGeneration: PauseGeneration.make(1) },
          })
          yield* waitFor(actor, (snapshot) => snapshot.matches("capturing"))
          yield* waitFor(actor, (snapshot) => snapshot.matches("captured"))
          yield* send(actor, { type: "NODE.TOGGLE" })

          const expanded = yield* waitFor(
            actor,
            (snapshot) =>
              snapshot.matches("captured") &&
              (visibleRows(snapshot.context.tree).length > 2 || Option.isSome(snapshot.context.problem)),
          )

          expect({ rows: rowsOf(expanded), problem: expanded.context.problem }).toEqual({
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
