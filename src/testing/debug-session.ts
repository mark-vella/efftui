import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Schedule from "effect/Schedule"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"

import { BunCrypto } from "@effect/platform-bun"
import { appLayerOn } from "@efftui/app/runtime.ts"
import type { AppLayer } from "@efftui/app/runtime.ts"
import { DebugControl, debugControlLayer } from "@efftui/debug/control.ts"
import { CurrentSession } from "@efftui/debugger/CurrentSession.ts"
import { DebugAuthority, debugAuthorityWithoutDependenciesLayer } from "@efftui/debugger/DebugAuthority.ts"
import type { Consumer } from "@efftui/debugger/DebugAuthority.ts"
import { DebuggeeState, FiberId, RemoteObjectId, RemoteValue, SpanFrame } from "@efftui/debugger/EffectDebugger.ts"
import type { DebugSession, FiberInfo, Variable } from "@efftui/debugger/EffectDebugger.ts"
import { InspectorUrl } from "@efftui/debugger/InspectorClient.ts"
import { serveConsumer } from "@efftui/session/consumer.ts"

import { remoteOverSession } from "./remote-session.ts"

export const raisedAt = { path: "/home/someone/projects/shop/src/payment.ts", line: 84, column: 12 }

const primitive = (name: string, display: string): Variable => ({ name, value: RemoteValue.Primitive({ display }) })

const reference = (name: string, display: string, objectId: string): Variable => ({
  name,
  value: RemoteValue.Reference({ display, objectId: RemoteObjectId.make(objectId) }),
})

export const gatewayValue = [
  "PaymentGateway {",
  '  baseUrl: "https://pay.example.test",',
  "  timeout: 5000,",
  "  retryPolicy: { attempts: 3, backoff: 'exponential', jitter: true, limit: 'a long limit that runs on' }",
  "}",
].join("\n")

const fiber = (id: number, fields: Partial<FiberInfo> = {}): FiberInfo => ({
  id: FiberId.make(id),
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

export const checkoutFibers: ReadonlyArray<FiberInfo> = [
  fiber(9, { interruptible: false, span: Option.some("SqlClient.transaction") }),
  fiber(14, {
    current: true,
    children: [FiberId.make(15), FiberId.make(40)],
    span: Option.some("Payment.authorize"),
    location: Option.some(raisedAt),
    attributes: [primitive("payment.amount", "42")],
  }),
  fiber(15, { span: Option.some("HttpClient.execute") }),
  fiber(2, { interrupted: true, span: Option.some("Products.fetch") }),
]

export const checkoutSession: DebugSession = {
  dialect: "Cdp",
  state: Stream.never,
  pause: Effect.void,
  resume: Effect.void,
  context: Effect.succeed([
    reference("app/PaymentGateway", gatewayValue, "gateway"),
    primitive("effect/MinimumLogLevel", '"Info"'),
  ]),
  spanStack: Effect.succeed([
    SpanFrame.Span({
      spanId: "4bf92f3577b34da6",
      traceId: "a3ce929d0e0e47364bf92f3577b34da6",
      name: "Http.awaitResponse",
      location: Option.some({ ...raisedAt, path: "/home/someone/projects/shop/src/http.ts", line: 212, column: 9 }),
      attributes: [primitive("http.status_code", "402")],
    }),
    SpanFrame.Span({
      spanId: "00f067aa0ba902b7",
      traceId: "a3ce929d0e0e47364bf92f3577b34da6",
      name: "Payment.authorize",
      location: Option.none(),
      attributes: [],
    }),
    SpanFrame.ExternalSpan({ spanId: "b7ad6b7169203331", traceId: "a3ce929d0e0e47364bf92f3577b34da6" }),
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

const pausedState = DebuggeeState.Paused({ reason: "other", location: Option.none() })

export const checkoutUrl = Schema.decodeSync(InspectorUrl)("ws://127.0.0.1:9229/checkout")

type Debugging = { readonly state?: DebuggeeState; readonly pauseOnDefects?: boolean }

export const debugThrough = (current: CurrentSession["Service"]) =>
  Layer.fresh(debugControlLayer).pipe(
    Layer.provideMerge(Layer.fresh(debugAuthorityWithoutDependenciesLayer)),
    Layer.provide([Layer.succeed(CurrentSession, current), BunCrypto.layer]),
  )

/** `debugThrough`, with the authority in a session through HTTP in the same test process and the TUI's hold on it read remotely. */
export const remoteDebugThrough = (current: CurrentSession["Service"]) =>
  remoteOverSession(
    {},
    Layer.fresh(debugAuthorityWithoutDependenciesLayer).pipe(
      Layer.provide([Layer.succeed(CurrentSession, current), BunCrypto.layer]),
    ),
  ).pipe(Layer.orDie)

type Through = (current: CurrentSession["Service"]) => Layer.Layer<DebugControl | DebugAuthority>

export const debugLayers: ReadonlyArray<{ readonly where: string; readonly through: Through }> = [
  { where: "in-process", through: debugThrough },
  { where: "remote", through: remoteDebugThrough },
]

export const debugOver = (session: DebugSession, through: Through = debugThrough) =>
  through(CurrentSession.of({ attach: () => Effect.succeed(session), detach: Effect.void }))

export const attachedTo = (
  session: DebugSession,
  { state = pausedState, pauseOnDefects = true }: Debugging = {},
  through: Through = debugThrough,
) => {
  const attachedOnBuild = Layer.effectDiscard(
    Effect.gen(function* () {
      const control = yield* DebugControl
      const { attachmentGeneration } = yield* control.attach(checkoutUrl)

      if (pauseOnDefects) {
        yield* control.setPauseOnDefects({ attachmentGeneration, enabled: true })
      }
    }).pipe(Effect.orDie),
  )

  return attachedOnBuild.pipe(
    Layer.provideMerge(debugOver({ ...session, state: Stream.make(state).pipe(Stream.concat(Stream.never)) }, through)),
  )
}

export const claudeAgent: Consumer = { kind: "agent", name: "claude" }

export const heldByAgent = (
  session: DebugSession,
  { state = pausedState, renewing = false }: Pick<Debugging, "state"> & { readonly renewing?: boolean } = {},
) => {
  const attachedOnBuild = Layer.effectDiscard(
    DebugAuthority.use((authority) =>
      authority.setAgentControl({ enabled: true, by: serveConsumer }).pipe(
        Effect.andThen(authority.attach({ consumer: claudeAgent, lease: Option.none(), url: checkoutUrl })),
        Effect.orDie,
        Effect.flatMap(({ lease }) =>
          renewing
            ? authority
                .renew(Option.some(lease))
                .pipe(Effect.repeat(Schedule.spaced("100 millis")), Effect.ignore, Effect.forkScoped, Effect.asVoid)
            : Effect.void,
        ),
      ),
    ),
  )

  return attachedOnBuild.pipe(
    Layer.provideMerge(debugOver({ ...session, state: Stream.make(state).pipe(Stream.concat(Stream.never)) })),
  )
}

export const attachableTo = (
  session: DebugSession,
  { base = appLayerOn(0), state = pausedState }: { readonly base?: AppLayer } & Pick<Debugging, "state"> = {},
): AppLayer =>
  debugOver({ ...session, state: Stream.make(state).pipe(Stream.concat(Stream.never)) }).pipe(Layer.provideMerge(base))
