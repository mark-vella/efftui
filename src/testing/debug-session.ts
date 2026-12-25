import * as Array from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Result from "effect/Result"
import * as Schedule from "effect/Schedule"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"

import { BunCrypto } from "@effect/platform-bun"
import type { AppLayer } from "@efftui/app/runtime.ts"
import { DebugControl, debugControlLayer } from "@efftui/debug/control.ts"
import { CurrentSession } from "@efftui/debugger/CurrentSession.ts"
import * as DebugAuthority from "@efftui/debugger/DebugAuthority.ts"
import * as EffectDebugger from "@efftui/debugger/EffectDebugger.ts"
import { InspectorUrl } from "@efftui/debugger/InspectorClient.ts"
import { serveConsumer } from "@efftui/session/consumer.ts"

import { appLayerOn } from "./app-layer.ts"
import { remoteOverSession } from "./remote-session.ts"

export const raisedAt = { path: "/home/someone/projects/shop/src/payment.ts", line: 84, column: 12 }

const primitive = (name: string, display: string): EffectDebugger.Variable => ({
  name,
  value: EffectDebugger.RemoteValue.Primitive({ display }),
})

const reference = (name: string, display: string, objectId: string): EffectDebugger.Variable => ({
  name,
  value: EffectDebugger.RemoteValue.Reference({ display, objectId: EffectDebugger.RemoteObjectId.make(objectId) }),
})

export const gatewayValue = Array.join(
  [
    "PaymentGateway {",
    '  baseUrl: "https://pay.example.test",',
    "  timeout: 5000,",
    "  retryPolicy: { attempts: 3, backoff: 'exponential', jitter: true, limit: 'a long limit that runs on' }",
    "}",
  ],
  "\n",
)

const fiber = (id: number, fields: Partial<EffectDebugger.FiberInfo> = {}): EffectDebugger.FiberInfo => ({
  id: EffectDebugger.FiberId.make(id),
  current: false,
  interruptible: true,
  interrupted: false,
  children: [],
  firstSeenAt: DateTime.makeUnsafe(1_791_000_000_000 + id),
  seenFor: Duration.millis(186),
  span: Option.some(`span.${id}`),
  location: Option.some({ ...raisedAt, line: id }),
  attributes: [],
  ...fields,
})

export const checkoutFibers: ReadonlyArray<EffectDebugger.FiberInfo> = [
  fiber(9, { interruptible: false, span: Option.some("SqlClient.transaction") }),
  fiber(14, {
    current: true,
    children: [EffectDebugger.FiberId.make(15), EffectDebugger.FiberId.make(40)],
    span: Option.some("Payment.authorize"),
    location: Option.some(raisedAt),
    attributes: [primitive("payment.amount", "42")],
  }),
  fiber(15, { span: Option.some("HttpClient.execute") }),
  fiber(2, { interrupted: true, span: Option.some("Products.fetch") }),
]

export const checkoutSession: EffectDebugger.DebugSession = {
  dialect: "Cdp",
  state: Stream.never,
  pause: Effect.void,
  resume: Effect.void,
  context: Effect.succeed([
    reference("app/PaymentGateway", gatewayValue, "gateway"),
    primitive("effect/MinimumLogLevel", '"Info"'),
  ]),
  spanStack: Effect.succeed([
    EffectDebugger.SpanFrame.Span({
      spanId: "4bf92f3577b34da6",
      traceId: "a3ce929d0e0e47364bf92f3577b34da6",
      name: "Http.awaitResponse",
      location: Option.some({ ...raisedAt, path: "/home/someone/projects/shop/src/http.ts", line: 212, column: 9 }),
      attributes: [primitive("http.status_code", "402")],
    }),
    EffectDebugger.SpanFrame.Span({
      spanId: "00f067aa0ba902b7",
      traceId: "a3ce929d0e0e47364bf92f3577b34da6",
      name: "Payment.authorize",
      location: Option.none(),
      attributes: [],
    }),
    EffectDebugger.SpanFrame.ExternalSpan({ spanId: "b7ad6b7169203331", traceId: "a3ce929d0e0e47364bf92f3577b34da6" }),
  ]),
  fibers: Effect.succeed(checkoutFibers),
  children: (objectId) =>
    Effect.succeed(
      objectId === "gateway" ? [primitive("baseUrl", '"https://pay.example.test"'), primitive("timeout", "5000")] : [],
    ),
  interruptFiber: () => Effect.void,
  pauseOnDefects: Effect.succeed(false),
  setPauseOnDefects: (enabled) => Effect.succeed(enabled),
  takePauseReveal: Effect.succeed({
    location: Option.some(raisedAt),
    values: [reference("Fiber Defect", "PaymentDeclined: insufficient funds", "defect")],
  }),
}

const pausedState = EffectDebugger.DebuggeeState.Paused({ reason: "other", location: Option.none() })

export const checkoutUrl = Function.pipe(
  "ws://127.0.0.1:9229/checkout",
  Schema.decodeResult(InspectorUrl),
  Result.getOrThrow,
)

type Debugging = {
  readonly state?: EffectDebugger.DebuggeeState | undefined
  readonly pauseOnDefects?: boolean | undefined
}

export const debugThrough = (current: CurrentSession["Service"]) =>
  Layer.fresh(debugControlLayer).pipe(
    Layer.provideMerge(Layer.fresh(DebugAuthority.debugAuthorityWithoutDependenciesLayer)),
    Layer.provide([Layer.succeed(CurrentSession, current), BunCrypto.layer]),
  )

/** `debugThrough`, with the authority in a session through HTTP in the same test process and the TUI's hold on it read remotely. */
export const remoteDebugThrough = (current: CurrentSession["Service"]) =>
  remoteOverSession(
    {},
    Layer.fresh(DebugAuthority.debugAuthorityWithoutDependenciesLayer).pipe(
      Layer.provide([Layer.succeed(CurrentSession, current), BunCrypto.layer]),
    ),
  ).pipe(Layer.orDie)

type Through = (current: CurrentSession["Service"]) => Layer.Layer<DebugControl | DebugAuthority.DebugAuthority>

export const debugLayers: ReadonlyArray<{ readonly where: string; readonly through: Through }> = [
  { where: "in-process", through: debugThrough },
  { where: "remote", through: remoteDebugThrough },
]

const startsWithSession = (args: IArguments) => Predicate.hasProperty(args[0], "dialect")

export const debugOver: {
  (through?: Through): (session: EffectDebugger.DebugSession) => ReturnType<Through>
  (session: EffectDebugger.DebugSession, through?: Through): ReturnType<Through>
} = Function.dual(startsWithSession, (session: EffectDebugger.DebugSession, through: Through = debugThrough) =>
  through(
    CurrentSession.of({
      attach: Effect.fn("CurrentSession.attach")(() => Effect.succeed(session)),
      detach: Effect.void,
    }),
  ),
)

const stayingIn = (
  session: EffectDebugger.DebugSession,
  state: EffectDebugger.DebuggeeState,
): EffectDebugger.DebugSession => ({
  ...session,
  state: Stream.make(state).pipe(Stream.concat(Stream.never)),
})

export const attachedTo: {
  (debugging?: Debugging, through?: Through): (session: EffectDebugger.DebugSession) => ReturnType<Through>
  (session: EffectDebugger.DebugSession, debugging?: Debugging, through?: Through): ReturnType<Through>
} = Function.dual(
  startsWithSession,
  (session: EffectDebugger.DebugSession, debugging: Debugging = {}, through: Through = debugThrough) => {
    const { state = pausedState, pauseOnDefects = true } = debugging

    const attachedOnBuild = Layer.effectDiscard(
      Effect.gen(function* () {
        const control = yield* DebugControl
        const { attachmentGeneration } = yield* control.attach(checkoutUrl)

        if (pauseOnDefects) {
          yield* control.setPauseOnDefects({ attachmentGeneration, enabled: true })
        }
      }).pipe(Effect.orDie),
    )

    return attachedOnBuild.pipe(Layer.provideMerge(debugOver(stayingIn(session, state), through)))
  },
)

export const claudeAgent: DebugAuthority.Consumer = { kind: "agent", name: "claude" }

type Holding = Pick<Debugging, "state"> & { readonly renewing?: boolean | undefined }

export const heldByAgent: {
  (holding?: Holding): (session: EffectDebugger.DebugSession) => ReturnType<Through>
  (session: EffectDebugger.DebugSession, holding?: Holding): ReturnType<Through>
} = Function.dual(startsWithSession, (session: EffectDebugger.DebugSession, holding: Holding = {}) => {
  const { state = pausedState, renewing = false } = holding

  const attachedOnBuild = Layer.effectDiscard(
    Effect.gen(function* () {
      const authority = yield* DebugAuthority.DebugAuthority

      yield* authority.setAgentControl({ enabled: true, by: serveConsumer })

      const attached = yield* authority.attach({ consumer: claudeAgent, lease: Option.none(), url: checkoutUrl })

      if (renewing) {
        yield* authority
          .renew(Option.some(attached.lease))
          .pipe(Effect.repeat(Schedule.spaced("100 millis")), Effect.ignore({ log: "Debug" }), Effect.forkScoped)
      }
    }).pipe(Effect.orDie),
  )

  return attachedOnBuild.pipe(Layer.provideMerge(debugOver(stayingIn(session, state))))
})

type Attachable = { readonly base?: AppLayer | undefined } & Pick<Debugging, "state">

export const attachableTo: {
  (attachable?: Attachable): (session: EffectDebugger.DebugSession) => AppLayer
  (session: EffectDebugger.DebugSession, attachable?: Attachable): AppLayer
} = Function.dual(startsWithSession, (session: EffectDebugger.DebugSession, attachable: Attachable = {}): AppLayer => {
  const { base = appLayerOn(0), state = pausedState } = attachable

  return debugOver(stayingIn(session, state)).pipe(Layer.provideMerge(base))
})
