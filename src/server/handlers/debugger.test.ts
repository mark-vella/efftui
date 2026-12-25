import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import type * as Cause from "effect/Cause"
import * as DateTime from "effect/DateTime"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Queue from "effect/Queue"
import * as Schema from "effect/Schema"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import * as Struct from "effect/Struct"
import * as TestClock from "effect/testing/TestClock"

import { BunCrypto, BunServices } from "@effect/platform-bun"
import { CurrentSession } from "@efftui/debugger/CurrentSession.ts"
import { DebugAuthority, debugAuthorityWithoutDependenciesLayer } from "@efftui/debugger/DebugAuthority.ts"
import * as EffectDebugger from "@efftui/debugger/EffectDebugger.ts"
import * as InspectorClient from "@efftui/debugger/InspectorClient.ts"
import * as DebuggerDomain from "@efftui/debugger/domain.ts"
import { debuggeeTestTimeout, spawnInspectable } from "@efftui/debugger/fixtures/inspectable-process.ts"
import type { SessionEvent } from "@efftui/server/Api.ts"
import * as DebuggerApi from "@efftui/server/DebuggerApi.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import * as SessionApi from "@efftui/testing/session-api.ts"

const it = testEffect(Layer.mergeAll(BunServices.layer, BunCrypto.layer))

const tui: DebuggerDomain.Consumer = { kind: "tui", name: "efftui" }

const agent: DebuggerDomain.Consumer = { kind: "agent", name: "claude" }

const updateWhere = (predicate: (update: DebuggerDomain.DebuggerUpdate) => boolean) =>
  DebugAuthority.use((authority) =>
    authority.changes.pipe(Stream.filter(predicate), Stream.runHead, Effect.flatMap(Effect.fromOption), Effect.orDie),
  )

const isPaused = (update: DebuggerDomain.DebuggerUpdate) =>
  DebuggerDomain.DebuggerState.guards.Paused(update.status.state)

const leavesPauseWithin = (window: Duration.Input) =>
  updateWhere((update) => !isPaused(update)).pipe(Effect.timeoutOption(window), Effect.map(Option.isSome))

const isDetached = (update: DebuggerDomain.DebuggerUpdate) =>
  DebuggerDomain.DebuggerChange.guards.Detached(update.change)

const isLeaseEnded = (update: DebuggerDomain.DebuggerUpdate) =>
  DebuggerDomain.DebuggerChange.guards.LeaseEnded(update.change)

const allowAgents = DebugAuthority.use((authority) => authority.setAgentControl({ enabled: true, by: tui }))

const holding = (lease: DebuggerDomain.LeaseToken) => ({ [DebuggerApi.LeaseHeader]: lease })

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Json))

const send = Effect.fnUntraced(function* (
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  options: { readonly lease?: DebuggerDomain.LeaseToken | undefined; readonly json?: Schema.Json | undefined } = {},
) {
  const credentials = yield* SessionApi.sessionCredentials

  const headers = Option.match(Option.fromUndefinedOr(options.lease), {
    onNone: () => credentials,
    onSome: (lease) => ({ ...credentials, ...holding(lease) }),
  })

  const payload = yield* options.json === undefined ? Effect.undefined : encodeJson(options.json)

  return yield* SessionApi.request(method, path, headers, payload).pipe(Effect.map(Struct.pick(["status", "body"])))
})

const at = String.raw`"at":"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z"`

const leaseEnd = (holder: DebuggerDomain.Consumer, reason: string) =>
  new RegExp(
    `^\\{"_tag":"NotAttached","lease":\\{"holder":\\{"kind":"${holder.kind}","name":"${holder.name}"\\},"reason":\\{"_tag":"${reason}"\\},${at}\\}\\}$`,
  )

const releasedByTui = new RegExp(
  `^\\{"_tag":"LeaseNotHeld","lease":\\{"holder":\\{"kind":"tui","name":"efftui"\\},"reason":\\{"_tag":"HolderReleased"\\},${at}\\}\\}$`,
)

const disconnected = InspectorClient.InspectorError.make({
  reason: InspectorClient.InspectorDisconnected.make({ method: "Runtime.getProperties", cause: Option.none() }),
})

const fakeSession = Effect.fnUntraced(function* (overrides: Partial<EffectDebugger.DebugSession> = {}) {
  const states = yield* Queue.unbounded<EffectDebugger.DebuggeeState, Cause.Done>()

  const session: EffectDebugger.DebugSession = {
    dialect: "Cdp",
    state: Stream.fromQueue(states),
    pause: Effect.void,
    resume: Effect.void,
    context: Effect.succeed([]),
    spanStack: Effect.succeed([]),
    fibers: Effect.succeed([]),
    children: () => Effect.succeed([]),
    interruptFiber: () => Effect.void,
    pauseOnDefects: Effect.succeed(false),
    setPauseOnDefects: Effect.succeed,
    takePauseReveal: Effect.succeed({ location: Option.none(), values: [] }),
    ...overrides,
  }

  return { session, states }
})

const authorityOver = (attach: ReturnType<CurrentSession["Service"]["attach"]>) =>
  debugAuthorityWithoutDependenciesLayer.pipe(
    Layer.provide(
      Layer.succeed(
        CurrentSession,
        CurrentSession.of({ attach: Effect.fn("CurrentSession.attach")(() => attach), detach: Effect.void }),
      ),
    ),
    Layer.provide(BunCrypto.layer),
  )

const pausedAtStatement = EffectDebugger.DebuggeeState.Paused({ reason: "other", location: Option.none() })

const authorityId = DebugAuthority.use((authority) => authority.status).pipe(
  Effect.flatMap((status) => Effect.fromOption(status.authorityId)),
  Effect.orDie,
)

const detachedStatus = (
  authority: DebuggerDomain.AuthorityId,
  {
    generations,
    leases,
    agentControlSetBy: maybeAgentControlSetBy = Option.none(),
  }: {
    readonly generations: number
    readonly leases: number
    readonly agentControlSetBy?: Option.Option<DebuggerDomain.Consumer> | undefined
  },
) => ({
  state: DebuggerDomain.DebuggerState.cases.Detached.make({}),
  attachmentGeneration: DebuggerDomain.AttachmentGeneration.make(generations),
  pauseGeneration: DebuggerDomain.PauseGeneration.make(generations),
  leaseGeneration: Option.some(DebuggerDomain.LeaseGeneration.make(leases)),
  authorityId: Option.some(authority),
  controller: Option.none(),
  agentControl: Option.isSome(maybeAgentControlSetBy),
  agentControlSetBy: maybeAgentControlSetBy,
})

describe("the debugger over HTTP against a node debuggee, with no debug view machine running", () => {
  it.live(
    "an agent's interrupt while the TUI holds the lease answers 409 LeaseHeld with the TUI and when it was last seen, and the debuggee stays paused",
    () =>
      Effect.gen(function* () {
        const debuggee = yield* spawnInspectable("node", "pausing-program.ts")

        yield* SessionApi.inSession(
          Effect.gen(function* () {
            const client = yield* SessionApi.apiClient
            yield* allowAgents

            const { leaseToken } = yield* client.debugger.acquire({ payload: { consumer: tui } })
            yield* client.debugger.attach({ headers: holding(leaseToken), payload: { url: debuggee.url.href } })
            const paused = yield* updateWhere(isPaused)
            const { fibers } = yield* client.debugger.fibers({ query: {}, headers: {} })
            const target = yield* Array.head(fibers).pipe(Effect.fromOption)
            const before = yield* client.debugger.status({ headers: {} })

            const lastSeen = yield* before.controller.pipe(
              Option.map((controller) => controller.lastSeen),
              Effect.fromOption,
            )

            const generations = {
              attachmentGeneration: paused.status.attachmentGeneration,
              pauseGeneration: paused.status.pauseGeneration,
            }

            const refused = yield* send("POST", `/api/debugger/fibers/${target.id}/interrupt`, { json: generations })

            const typed = yield* client.debugger
              .interrupt({ params: { fiberId: target.id }, headers: {}, payload: generations })
              .pipe(Effect.flip)

            const leftPause = yield* leavesPauseWithin("300 millis")
            const later = yield* client.debugger.status({ headers: {} })

            expect(refused).toEqual({
              status: 409,
              body: `{"_tag":"LeaseHeld","holder":{"kind":"tui","name":"efftui"},"lastSeen":"${DateTime.formatIso(lastSeen)}","lease":null}`,
            })
            expect(typed).toEqual(DebuggerDomain.LeaseHeld.make({ holder: tui, lastSeen, lease: Option.none() }))
            expect(leftPause).toBe(false)
            expect(DebuggerDomain.DebuggerState.guards.Paused(later.state)).toBe(true)
            expect(later.pauseGeneration).toBe(paused.status.pauseGeneration)
          }),
        )
      }),
    debuggeeTestTimeout,
  )

  it.live(
    "a command naming an earlier attachment answers 409 StaleState and runs nothing",
    () =>
      Effect.gen(function* () {
        const debuggee = yield* spawnInspectable("node", "pausing-program.ts")

        yield* SessionApi.inSession(
          Effect.gen(function* () {
            const client = yield* SessionApi.apiClient

            const first = yield* client.debugger.attach({
              headers: {},
              payload: { url: debuggee.url.href, consumer: tui },
            })

            yield* updateWhere(isPaused)
            yield* client.debugger.detach({ headers: holding(first.leaseToken) })

            const second = yield* client.debugger.attach({
              headers: {},
              payload: { url: debuggee.url.href, consumer: tui },
            })

            const paused = yield* updateWhere(
              (update) => isPaused(update) && update.status.attachmentGeneration === second.attachmentGeneration,
            )

            const stale = yield* send("POST", "/api/debugger/resume", {
              lease: second.leaseToken,
              json: { attachmentGeneration: first.attachmentGeneration },
            })

            const leftPause = yield* leavesPauseWithin("300 millis")
            const later = yield* client.debugger.status({ headers: {} })

            expect([first.attachmentGeneration, second.attachmentGeneration]).toEqual([
              DebuggerDomain.AttachmentGeneration.make(1),
              DebuggerDomain.AttachmentGeneration.make(2),
            ])
            expect(stale).toEqual({
              status: 409,
              body: '{"_tag":"StaleState","generation":"attachment","requested":1,"current":2}',
            })
            expect(leftPause).toBe(false)
            expect(DebuggerDomain.DebuggerState.guards.Paused(later.state)).toBe(true)
            expect(later.pauseGeneration).toBe(paused.status.pauseGeneration)
          }),
        )
      }),
    debuggeeTestTimeout,
  )

  it.live(
    "killing the debuggee makes the holder's next verb answer 409 NotAttached with why its lease ended",
    () =>
      Effect.gen(function* () {
        const debuggee = yield* spawnInspectable("node", "pausing-program.ts")

        yield* SessionApi.inSession(
          Effect.gen(function* () {
            const client = yield* SessionApi.apiClient
            yield* allowAgents

            const attached = yield* client.debugger.attach({
              headers: {},
              payload: { url: debuggee.url.href, consumer: agent },
            })

            yield* updateWhere(isPaused)
            yield* debuggee.terminate
            yield* updateWhere(isDetached)

            const next = yield* send("POST", "/api/debugger/pause", {
              lease: attached.leaseToken,
              json: { attachmentGeneration: attached.attachmentGeneration },
            })

            const status = yield* client.debugger.status({ headers: {} })

            const authority = yield* authorityId
            expect(next.status).toBe(409)
            expect(next.body).toMatch(leaseEnd(agent, "DebuggeeExited"))
            expect(status).toEqual(
              detachedStatus(authority, { generations: 1, leases: 1, agentControlSetBy: Option.some(tui) }),
            )
          }),
        )
      }),
    debuggeeTestTimeout,
  )
})

describe("the debugger lease over HTTP", () => {
  it.live("with agent control off, an agent's lease request and its attach answer 403 AgentControlDisabled", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const client = yield* SessionApi.apiClient
        const acquire = yield* send("POST", "/api/debugger/lease", { json: { consumer: agent } })

        const attach = yield* send("POST", "/api/debugger/attach", {
          json: { url: "ws://127.0.0.1:9229/agent", consumer: agent },
        })

        const status = yield* client.debugger.status({ headers: {} })

        const authority = yield* authorityId
        expect([acquire, attach]).toEqual([
          { status: 403, body: '{"_tag":"AgentControlDisabled"}' },
          { status: 403, body: '{"_tag":"AgentControlDisabled"}' },
        ])
        expect(status).toEqual(detachedStatus(authority, { generations: 0, leases: 0 }))
      }),
    ),
  )

  it.live("a released lease answers 410 LeaseNotHeld with how it ended, and a lease someone else holds 409", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const client = yield* SessionApi.apiClient
        const { leaseToken } = yield* client.debugger.acquire({ payload: { consumer: tui } })
        const renewed = yield* send("PUT", "/api/debugger/lease", { lease: leaseToken })
        const other = yield* send("POST", "/api/debugger/lease", { json: { consumer: { kind: "tui", name: "other" } } })
        const released = yield* send("DELETE", "/api/debugger/lease", { lease: leaseToken })
        const again = yield* send("DELETE", "/api/debugger/lease", { lease: leaseToken })
        const tokenless = yield* send("PUT", "/api/debugger/lease")

        expect([renewed, released]).toEqual([
          { status: 204, body: "" },
          { status: 204, body: "" },
        ])
        expect(other.status).toBe(409)
        expect(other.body).toMatch(
          /^\{"_tag":"LeaseHeld","holder":\{"kind":"tui","name":"efftui"\},"lastSeen":"[^"]+","lease":null\}$/,
        )
        expect(again.status).toBe(410)
        expect(again.body).toMatch(releasedByTui)
        expect(tokenless.status).toBe(400)
      }),
    ),
  )

  it.live(
    "an attach that names no consumer acts for the lease it carries, and fails 410 once that lease has ended",
    () =>
      Effect.gen(function* () {
        const { session } = yield* fakeSession()

        yield* SessionApi.inSession(
          Effect.gen(function* () {
            const client = yield* SessionApi.apiClient
            const { leaseToken } = yield* client.debugger.acquire({ payload: { consumer: tui } })

            const attached = yield* client.debugger.attach({
              headers: holding(leaseToken),
              payload: { url: "ws://127.0.0.1:9229/fake" },
            })

            const status = yield* client.debugger.status({ headers: {} })
            yield* client.debugger.release({ headers: holding(leaseToken) })

            const ended = yield* send("POST", "/api/debugger/attach", {
              lease: leaseToken,
              json: { url: "ws://127.0.0.1:9229/fake" },
            })

            expect(attached.leaseToken).toBe(leaseToken)
            expect(Option.map(status.controller, (controller) => controller.consumer)).toEqual(Option.some(tui))
            expect(ended.status).toBe(410)
            expect(ended.body).toMatch(releasedByTui)
          }),
          { authority: authorityOver(Effect.succeed(session)) },
        )
      }),
  )

  for (const { name, renews } of [
    { name: "carrying the agent's lease renews it", renews: true },
    { name: "without the lease leaves its idle bound where it was", renews: false },
  ] as const) {
    it.effect(`a GET /api/debugger ${name}`, () =>
      SessionApi.inSession(
        Effect.gen(function* () {
          const client = yield* SessionApi.apiClient
          yield* allowAgents

          const { leaseToken } = yield* client.debugger.acquire({ payload: { consumer: agent } })
          yield* TestClock.adjust("179 seconds")
          yield* client.debugger.status({ headers: renews ? holding(leaseToken) : {} })
          yield* TestClock.adjust("179 seconds")
          const late = yield* client.debugger.status({ headers: {} })
          yield* TestClock.adjust("1 second")
          const ended = yield* updateWhere(isLeaseEnded)

          expect(Option.map(late.controller, (controller) => controller.consumer)).toEqual(
            renews ? Option.some(agent) : Option.none(),
          )
          expect(ended.change).toEqual(
            DebuggerDomain.DebuggerChange.cases.LeaseEnded.make({
              holder: agent,
              reason: DebuggerDomain.DetachReason.cases.HolderIdle.make({ idleTimeout: Duration.seconds(180) }),
            }),
          )
        }),
      ),
    )
  }
})

describe("debugger failures over HTTP", () => {
  it.live("an attach the inspector cannot reach answers 502 InspectorError with its classified reason only", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const client = yield* SessionApi.apiClient

        const refused = yield* send("POST", "/api/debugger/attach", {
          json: { url: "ws://127.0.0.1:1/nobody", consumer: tui },
        })

        const status = yield* client.debugger.status({ headers: {} })

        const authority = yield* authorityId
        expect(refused).toEqual({
          status: 502,
          body: '{"_tag":"InspectorError","reason":{"_tag":"InspectorConnectFailed","url":"ws://127.0.0.1:1/nobody"}}',
        })
        expect(status).toEqual(detachedStatus(authority, { generations: 0, leases: 1 }))
      }),
    ),
  )

  it.live("an attach without a consumer or a lease, or to a URL that is not ws://, answers 400", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const anonymous = yield* send("POST", "/api/debugger/attach", { json: { url: "ws://127.0.0.1:9229/x" } })

        const http = yield* send("POST", "/api/debugger/attach", {
          json: { url: "http://127.0.0.1:9229/x", consumer: tui },
        })

        expect([anonymous, http]).toEqual([
          { status: 400, body: '{"_tag":"ConsumerRequired"}' },
          { status: 400, body: '{"_tag":"InvalidInspectorUrl","url":"http://127.0.0.1:9229/x"}' },
        ])
      }),
    ),
  )

  it.live("an object read the debuggee's exit cuts short answers 409 NotAttached with the lease's end, not 502", () =>
    Effect.gen(function* () {
      const reached = yield* Deferred.make<void>()

      const { session, states } = yield* fakeSession({
        children: () => Deferred.succeed(reached, undefined).pipe(Effect.andThen(disconnected)),
      })

      yield* SessionApi.inSession(
        Effect.gen(function* () {
          const client = yield* SessionApi.apiClient

          const { leaseToken } = yield* client.debugger.attach({
            headers: {},
            payload: { url: "ws://127.0.0.1:9229/fake", consumer: tui },
          })

          yield* Queue.offer(states, pausedAtStatement)
          const paused = yield* updateWhere(isPaused)

          const reading = yield* send(
            "GET",
            `/api/debugger/objects/object-1?pauseGeneration=${paused.status.pauseGeneration}`,
            { lease: leaseToken },
          ).pipe(Effect.forkChild)

          yield* Deferred.await(reached)
          yield* Queue.end(states)
          const read = yield* Fiber.join(reading)

          expect(read.status).toBe(409)
          expect(read.body).toMatch(leaseEnd(tui, "DebuggeeExited"))
        }),
        { authority: authorityOver(Effect.succeed(session)) },
      )
    }),
  )
})

const inspectorFailure = (reason: InspectorClient.InspectorError["reason"]) =>
  InspectorClient.InspectorError.make({ reason })

const inspectorRefuses = (reason: InspectorClient.InspectorError["reason"]) =>
  reason.pipe(inspectorFailure, Effect.fail)

const refusedAttaches = [
  {
    name: "an attach another Effect instrumentation refuses",
    failure: EffectDebugger.InstrumentationConflict.make({
      reason: EffectDebugger.ForeignInstrumentation.make({ owner: Option.some("vscode"), version: Option.none() }),
    }),
    status: 409,
    body: '{"_tag":"InstrumentationConflict","reason":{"_tag":"ForeignInstrumentation","owner":"vscode","version":null}}',
  },
  {
    name: "an attach an Effect instrumentation of unknown owner and known version refuses",
    failure: EffectDebugger.InstrumentationConflict.make({
      reason: EffectDebugger.ForeignInstrumentation.make({ owner: Option.none(), version: Option.some(3) }),
    }),
    status: 409,
    body: '{"_tag":"InstrumentationConflict","reason":{"_tag":"ForeignInstrumentation","owner":null,"version":3}}',
  },
  {
    name: "an attach another tool's current-fiber hook refuses",
    failure: EffectDebugger.InstrumentationConflict.make({ reason: EffectDebugger.CurrentFiberHookTaken.make({}) }),
    status: 409,
    body: '{"_tag":"InstrumentationConflict","reason":{"_tag":"CurrentFiberHookTaken"}}',
  },
  {
    name: "an attach Bun refuses for a second debugger",
    failure: EffectDebugger.DebuggerAlreadyAttached.make({}),
    status: 409,
    body: '{"_tag":"DebuggerAlreadyAttached"}',
  },
  {
    name: "an attach whose instrumentation fails",
    failure: EffectDebugger.InstrumentationFailed.make({ operation: "install", detail: "ReferenceError: x" }),
    status: 502,
    body: '{"_tag":"InstrumentationFailed","operation":"install","detail":"ReferenceError: x"}',
  },
  {
    name: "an attach whose connect fails with a cause",
    failure: inspectorFailure(
      InspectorClient.InspectorConnectFailed.make({
        url: "ws://127.0.0.1:9229/fake",
        cause: new Error("ECONNREFUSED"),
      }),
    ),
    status: 502,
    body: '{"_tag":"InspectorError","reason":{"_tag":"InspectorConnectFailed","url":"ws://127.0.0.1:9229/fake"}}',
  },
  {
    name: "an attach the debuggee disconnects during",
    failure: inspectorFailure(
      InspectorClient.InspectorDisconnected.make({ method: "Runtime.enable", cause: Option.none() }),
    ),
    status: 502,
    body: '{"_tag":"InspectorError","reason":{"_tag":"InspectorDisconnected","method":"Runtime.enable"}}',
  },
  {
    name: "an attach whose command the inspector refuses",
    failure: inspectorFailure(
      InspectorClient.InspectorCommandFailed.make({
        method: "Runtime.evaluate",
        code: Option.some(-32_000),
        detail: Option.some("Execution context was destroyed"),
      }),
    ),
    status: 502,
    body: '{"_tag":"InspectorError","reason":{"_tag":"InspectorCommandFailed","method":"Runtime.evaluate","code":-32000,"detail":"Execution context was destroyed"}}',
  },
  {
    name: "an attach whose command the inspector refuses without a code or a reason",
    failure: inspectorFailure(
      InspectorClient.InspectorCommandFailed.make({
        method: "Runtime.evaluate",
        code: Option.none(),
        detail: Option.none(),
      }),
    ),
    status: 502,
    body: '{"_tag":"InspectorError","reason":{"_tag":"InspectorCommandFailed","method":"Runtime.evaluate","code":null,"detail":null}}',
  },
  {
    name: "an attach whose command the inspector never answers",
    failure: inspectorFailure(
      InspectorClient.InspectorTimedOut.make({ method: "Runtime.enable", timeout: Duration.seconds(10) }),
    ),
    status: 502,
    body: '{"_tag":"InspectorError","reason":{"_tag":"InspectorTimedOut","method":"Runtime.enable","timeout":{"_tag":"Millis","value":10000}}}',
  },
  {
    name: "an attach to a debuggee that never answers",
    failure: inspectorFailure(
      InspectorClient.InspectorUnresponsive.make({ url: "ws://127.0.0.1:9229/fake", timeout: Duration.seconds(5) }),
    ),
    status: 502,
    body: '{"_tag":"InspectorError","reason":{"_tag":"InspectorUnresponsive","url":"ws://127.0.0.1:9229/fake","timeout":{"_tag":"Millis","value":5000}}}',
  },
  {
    name: "an attach whose reply cannot be read",
    failure: inspectorFailure(
      InspectorClient.InspectorResponseInvalid.make({
        method: "Runtime.evaluate",
        cause: new Error("unexpected token"),
      }),
    ),
    status: 502,
    body: '{"_tag":"InspectorError","reason":{"_tag":"InspectorResponseInvalid","method":"Runtime.evaluate"}}',
  },
] as const

const refusedReads = [
  {
    name: "a context read whose instrumentation fails",
    session: {
      context: EffectDebugger.InstrumentationFailed.make({ operation: "context", detail: "TypeError: y" }),
    },
    path: () => "/api/debugger/context",
    status: 502,
    body: '{"_tag":"InstrumentationFailed","operation":"context","detail":"TypeError: y"}',
  },
  {
    name: "a span stack read the inspector never answers",
    session: {
      spanStack: inspectorRefuses(
        InspectorClient.InspectorTimedOut.make({ method: "Runtime.callFunctionOn", timeout: Duration.seconds(10) }),
      ),
    },
    path: () => "/api/debugger/span-stack",
    status: 502,
    body: '{"_tag":"InspectorError","reason":{"_tag":"InspectorTimedOut","method":"Runtime.callFunctionOn","timeout":{"_tag":"Millis","value":10000}}}',
  },
  {
    name: "a fibers read the inspector refuses",
    session: {
      fibers: inspectorRefuses(
        InspectorClient.InspectorCommandFailed.make({
          method: "Runtime.callFunctionOn",
          code: Option.some(-32_000),
          detail: Option.none(),
        }),
      ),
    },
    path: () => "/api/debugger/fibers",
    status: 502,
    body: '{"_tag":"InspectorError","reason":{"_tag":"InspectorCommandFailed","method":"Runtime.callFunctionOn","code":-32000,"detail":null}}',
  },
  {
    name: "a reveal read whose instrumentation fails",
    session: {
      takePauseReveal: EffectDebugger.InstrumentationFailed.make({ operation: "reveal", detail: "TypeError: z" }),
    },
    path: () => "/api/debugger/reveal",
    status: 502,
    body: '{"_tag":"InstrumentationFailed","operation":"reveal","detail":"TypeError: z"}',
  },
  {
    name: "an object read whose reply cannot be read",
    session: {
      children: () =>
        inspectorRefuses(
          InspectorClient.InspectorResponseInvalid.make({ method: "Runtime.getProperties", cause: "bad" }),
        ),
    },
    path: (pauseGeneration: DebuggerDomain.PauseGeneration) =>
      `/api/debugger/objects/object-1?pauseGeneration=${pauseGeneration}`,
    status: 502,
    body: '{"_tag":"InspectorError","reason":{"_tag":"InspectorResponseInvalid","method":"Runtime.getProperties"}}',
  },
] as const

const refusedCommands = [
  {
    name: "an interrupt of a fiber that has ended",
    session: {
      interruptFiber: (fiberId: EffectDebugger.FiberId) => EffectDebugger.FiberNotFound.make({ fiberId }),
    },
    method: "POST",
    path: "/api/debugger/fibers/77/interrupt",
    payload: {},
    status: 404,
    body: '{"_tag":"FiberNotFound","fiberId":77}',
  },
  {
    name: "a pause the inspector never answers",
    session: {
      pause: InspectorClient.InspectorError.make({
        reason: InspectorClient.InspectorTimedOut.make({ method: "Debugger.pause", timeout: Duration.seconds(10) }),
      }),
    },
    method: "POST",
    path: "/api/debugger/pause",
    payload: {},
    status: 504,
    body: '{"_tag":"OutcomeUnknown","command":"pause","timeout":{"_tag":"Millis","value":10000}}',
  },
  {
    name: "a pause the debuggee disconnects during",
    session: { pause: disconnected },
    method: "POST",
    path: "/api/debugger/pause",
    payload: {},
    status: 502,
    body: '{"_tag":"InspectorError","reason":{"_tag":"InspectorDisconnected","method":"Runtime.getProperties"}}',
  },
  {
    name: "a resume to a debuggee that never answers",
    session: {
      resume: inspectorRefuses(
        InspectorClient.InspectorUnresponsive.make({ url: "ws://127.0.0.1:9229/fake", timeout: Duration.seconds(5) }),
      ),
    },
    method: "POST",
    path: "/api/debugger/resume",
    payload: {},
    status: 502,
    body: '{"_tag":"InspectorError","reason":{"_tag":"InspectorUnresponsive","url":"ws://127.0.0.1:9229/fake","timeout":{"_tag":"Millis","value":5000}}}',
  },
  {
    name: "an interrupt whose instrumentation fails",
    session: {
      interruptFiber: () =>
        EffectDebugger.InstrumentationFailed.make({ operation: "interrupt", detail: "TypeError: w" }),
    },
    method: "POST",
    path: "/api/debugger/fibers/77/interrupt",
    payload: {},
    status: 502,
    body: '{"_tag":"InstrumentationFailed","operation":"interrupt","detail":"TypeError: w"}',
  },
  {
    name: "a pause-on-defects change whose instrumentation fails",
    session: {
      setPauseOnDefects: () =>
        EffectDebugger.InstrumentationFailed.make({ operation: "setPauseOnDefects", detail: "TypeError: v" }),
    },
    method: "PUT",
    path: "/api/debugger/pause-on-defects",
    payload: { enabled: true },
    status: 502,
    body: '{"_tag":"InstrumentationFailed","operation":"setPauseOnDefects","detail":"TypeError: v"}',
  },
  {
    name: "a pause-on-defects change the inspector refuses",
    session: {
      setPauseOnDefects: () =>
        inspectorRefuses(
          InspectorClient.InspectorCommandFailed.make({
            method: "Runtime.evaluate",
            code: Option.none(),
            detail: Option.some("no"),
          }),
        ),
    },
    method: "PUT",
    path: "/api/debugger/pause-on-defects",
    payload: { enabled: true },
    status: 502,
    body: '{"_tag":"InspectorError","reason":{"_tag":"InspectorCommandFailed","method":"Runtime.evaluate","code":null,"detail":"no"}}',
  },
] as const

describe("debugger failures over HTTP, as typed bodies", () => {
  for (const refusal of refusedAttaches) {
    it.live(`${refusal.name} answers ${refusal.status}`, () =>
      SessionApi.inSession(
        Effect.gen(function* () {
          const refused = yield* send("POST", "/api/debugger/attach", {
            json: { url: "ws://127.0.0.1:9229/fake", consumer: tui },
          })

          expect(refused).toEqual({ status: refusal.status, body: refusal.body })
        }),
        { authority: refusal.failure.pipe(Effect.fail, authorityOver) },
      ),
    )
  }

  for (const refusal of refusedReads) {
    it.live(`${refusal.name} answers ${refusal.status}`, () =>
      Effect.gen(function* () {
        const { session, states } = yield* fakeSession(refusal.session)

        yield* SessionApi.inSession(
          Effect.gen(function* () {
            const client = yield* SessionApi.apiClient

            const { leaseToken } = yield* client.debugger.attach({
              headers: {},
              payload: { url: "ws://127.0.0.1:9229/fake", consumer: tui },
            })

            yield* Queue.offer(states, pausedAtStatement)
            const paused = yield* updateWhere(isPaused)

            const refused = yield* send("GET", refusal.path(paused.status.pauseGeneration), { lease: leaseToken })

            expect(refused).toEqual({ status: refusal.status, body: refusal.body })
          }),
          { authority: authorityOver(Effect.succeed(session)) },
        )
      }),
    )
  }

  for (const refusal of refusedCommands) {
    it.live(`${refusal.name} answers ${refusal.status}`, () =>
      Effect.gen(function* () {
        const { session, states } = yield* fakeSession(refusal.session)

        yield* SessionApi.inSession(
          Effect.gen(function* () {
            const client = yield* SessionApi.apiClient

            const { leaseToken } = yield* client.debugger.attach({
              headers: {},
              payload: { url: "ws://127.0.0.1:9229/fake", consumer: tui },
            })

            yield* Queue.offer(states, pausedAtStatement)
            const paused = yield* updateWhere(isPaused)

            const refused = yield* send(refusal.method, refusal.path, {
              lease: leaseToken,
              json: {
                attachmentGeneration: paused.status.attachmentGeneration,
                pauseGeneration: paused.status.pauseGeneration,
                ...refusal.payload,
              },
            })

            expect(refused).toEqual({ status: refusal.status, body: refusal.body })
          }),
          { authority: authorityOver(Effect.succeed(session)) },
        )
      }),
    )
  }
})

describe("GET /api/session", () => {
  it.live("carries the debugger's status, as GET /api/debugger reads it", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const client = yield* SessionApi.apiClient
        const view = yield* client.session.session({ query: {} })
        const status = yield* client.debugger.status({ headers: {} })
        const raw = yield* send("GET", "/api/session")

        const authority = yield* authorityId

        expect(view.debugger).toEqual(detachedStatus(authority, { generations: 0, leases: 0 }))
        expect(status).toEqual(view.debugger)
        expect(raw.body).toContain(
          `"debugger":{"state":{"_tag":"Detached"},"attachmentGeneration":0,"pauseGeneration":0,"leaseGeneration":0,"authorityId":"${authority}","controller":null,"agentControl":false}`,
        )
      }),
    ),
  )
})

describe("agent control's setter over HTTP", () => {
  it.live("GET /api/debugger names who last changed agent control, and omits it before any change", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const credentials = yield* SessionApi.sessionCredentials
        const before = yield* send("GET", "/api/debugger")

        yield* SessionApi.request(
          "PUT",
          "/api/debugger/agent-control",
          { ...credentials, [DebuggerApi.ConsumerHeader]: "tui:efftui@7" },
          '{"enabled":true}',
        )

        const after = yield* send("GET", "/api/debugger")
        const authority = yield* authorityId

        expect(before.body).toBe(
          `{"state":{"_tag":"Detached"},"attachmentGeneration":0,"pauseGeneration":0,"leaseGeneration":0,"authorityId":"${authority}","controller":null,"agentControl":false}`,
        )
        expect(after.body).toBe(
          `{"state":{"_tag":"Detached"},"attachmentGeneration":0,"pauseGeneration":0,"leaseGeneration":0,"authorityId":"${authority}","controller":null,"agentControl":true,"agentControlSetBy":{"kind":"tui","name":"efftui@7"}}`,
        )
      }),
    ),
  )

  it.effect("a status without agentControlSetBy, as an older session sends it, decodes with no setter", () =>
    Effect.gen(function* () {
      const status = yield* Function.pipe(
        '{"state":{"_tag":"Detached"},"attachmentGeneration":0,"pauseGeneration":0,"controller":null,"agentControl":true}',
        Schema.decodeEffect(Schema.fromJsonString(DebuggerDomain.DebuggerStatus)),
      )

      expect(status.agentControlSetBy).toEqual(Option.none())
    }),
  )
})

const isSnapshot = (event: SessionEvent): event is Extract<SessionEvent, { readonly type: "session.snapshot" }> =>
  event.type === "session.snapshot"

describe("the lease generation and its authority over HTTP", () => {
  it.live(
    "the lease and attach answers, GET /api/debugger and the event snapshot number each lease and name its authority",
    () =>
      Effect.gen(function* () {
        const { session } = yield* fakeSession()

        yield* SessionApi.inSession(
          Effect.gen(function* () {
            const client = yield* SessionApi.apiClient
            const leased = yield* send("POST", "/api/debugger/lease", { json: { consumer: tui } })

            const { leaseToken } = yield* Function.pipe(
              leased.body,
              Schema.decodeEffect(Schema.fromJsonString(DebuggerApi.LeaseView)),
            )

            yield* send("DELETE", "/api/debugger/lease", { lease: leaseToken })

            const attached = yield* send("POST", "/api/debugger/attach", {
              json: { url: "ws://127.0.0.1:9229/numbered", consumer: tui },
            })

            const status = yield* send("GET", "/api/debugger")

            const events = yield* client.events.subscribe({ headers: {}, query: {} })

            const snapshot = yield* events.pipe(
              Stream.filter(isSnapshot),
              Stream.runHead,
              Effect.flatMap(Effect.fromOption),
            )

            const authority = yield* authorityId

            expect(leased.body).toMatch(
              new RegExp(`^\\{"leaseToken":"[^"]+","leaseGeneration":1,"authorityId":"${authority}"\\}$`),
            )
            expect(attached.body).toMatch(
              new RegExp(
                `^\\{"leaseToken":"[^"]+","leaseGeneration":2,"authorityId":"${authority}","attachmentGeneration":1,"dialect":"Cdp","foundPauseOnDefects":false\\}$`,
              ),
            )
            expect(status.body).toMatch(
              new RegExp(
                `^\\{"state":\\{"_tag":"Running",.*"attachmentGeneration":1,"pauseGeneration":0,"leaseGeneration":2,"authorityId":"${authority}","controller":\\{"consumer":\\{"kind":"tui","name":"efftui"\\}`,
              ),
            )
            expect([snapshot.debugger.leaseGeneration, snapshot.debugger.authorityId]).toEqual([
              Option.some(DebuggerDomain.LeaseGeneration.make(2)),
              Option.some(authority),
            ])
          }),
          { authority: authorityOver(Effect.succeed(session)) },
        )
      }),
  )

  for (const { what, schema, json } of [
    {
      what: "a status",
      schema: DebuggerDomain.DebuggerStatus,
      json: '{"state":{"_tag":"Detached"},"attachmentGeneration":1,"pauseGeneration":0,"controller":null,"agentControl":false}',
    },
    {
      what: "an attach answer",
      schema: DebuggerApi.AttachView,
      json: '{"leaseToken":"token","attachmentGeneration":1,"dialect":"Cdp","foundPauseOnDefects":false}',
    },
    { what: "a lease answer", schema: DebuggerApi.LeaseView, json: '{"leaseToken":"token"}' },
  ]) {
    it.effect(
      `${what} without leaseGeneration or authorityId, as an older session sends it, decodes with neither`,
      () =>
        Effect.gen(function* () {
          const decoded = yield* Function.pipe(json, Schema.decodeEffect(Schema.fromJsonString(schema)))

          expect(Option.isNone(decoded.leaseGeneration) && Option.isNone(decoded.authorityId)).toBe(true)
        }),
    )
  }

  it.live("two sessions name different authorities", () =>
    Effect.gen(function* () {
      const readAuthority = send("GET", "/api/debugger").pipe(
        Effect.flatMap((response) =>
          Function.pipe(response.body, Schema.decodeEffect(Schema.fromJsonString(DebuggerDomain.DebuggerStatus))),
        ),
        Effect.map((status) => status.authorityId),
      )

      const maybeFirst = yield* SessionApi.inSession(readAuthority)
      const maybeSecond = yield* SessionApi.inSession(readAuthority)

      expect([Option.isSome(maybeFirst), Option.isSome(maybeSecond)]).toEqual([true, true])
      expect(maybeFirst).not.toEqual(maybeSecond)
    }),
  )
})

const withSessionLog = <A, E, R>(body: Effect.Effect<A, E, R>) =>
  SessionApi.inSession(body).pipe(Effect.provide(SessionApi.sessionLog))

const efftuiClaims = [
  {
    claim: "agent control on",
    send: (headers: Record<string, string>) =>
      SessionApi.request(
        "PUT",
        "/api/debugger/agent-control",
        { ...headers, [DebuggerApi.ConsumerHeader]: "tui:efftui" },
        '{"enabled":true}',
      ),
    status: 204,
  },
  {
    claim: "lease",
    send: (headers: Record<string, string>) =>
      SessionApi.request("POST", "/api/debugger/lease", headers, '{"consumer":{"kind":"tui","name":"efftui"}}'),
    status: 200,
  },
  {
    claim: "attach",
    send: (headers: Record<string, string>) =>
      SessionApi.request(
        "POST",
        "/api/debugger/attach",
        headers,
        '{"url":"ws://127.0.0.1:1/nobody","consumer":{"kind":"tui","name":"efftui"}}',
      ),
    status: 502,
  },
] as const

describe("a TUI claim over HTTP, in the session log", () => {
  for (const { claim, send: claiming, status } of efftuiClaims) {
    it.live(`${claim} as tui:efftui, with no event stream open under it, logs one warning and still runs`, () =>
      withSessionLog(
        Effect.gen(function* () {
          const credentials = yield* SessionApi.sessionCredentials

          yield* SessionApi.openEvents({ ...credentials, [DebuggerApi.ConsumerHeader]: "tui:efftui@1" })

          const response = yield* claiming(credentials)

          const warnings = yield* SessionApi.claimWarnings
          expect(response.status).toBe(status)
          expect(warnings).toEqual([
            `level=WARN message="A TUI claim from a consumer with no open event stream: ${claim}" debugger.consumer=tui:efftui`,
          ])
        }),
      ),
    )

    it.live(`${claim} as tui:efftui, with an event stream open under it, logs no warning`, () =>
      withSessionLog(
        Effect.gen(function* () {
          const credentials = yield* SessionApi.sessionCredentials

          yield* SessionApi.openEvents({ ...credentials, [DebuggerApi.ConsumerHeader]: "tui:efftui" })

          const response = yield* claiming(credentials)

          const warnings = yield* SessionApi.claimWarnings
          expect(response.status).toBe(status)
          expect(warnings).toEqual([])
        }),
      ),
    )
  }

  it.live("a claim after the stream under its label closed logs the warning again", () =>
    withSessionLog(
      Effect.gen(function* () {
        const credentials = yield* SessionApi.sessionCredentials
        const streamScope = yield* Scope.make()

        yield* SessionApi.openEvents({ ...credentials, [DebuggerApi.ConsumerHeader]: "tui:efftui" }).pipe(
          Scope.provide(streamScope),
        )

        const [streaming] = efftuiClaims

        yield* streaming.send(credentials)
        const whileOpen = yield* SessionApi.claimWarnings

        yield* Scope.close(streamScope, Exit.void)

        const warned = yield* streaming
          .send(credentials)
          .pipe(
            Effect.andThen(SessionApi.claimWarnings),
            Effect.repeat({ until: (warnings) => warnings.length > 0 }),
            Effect.timeout("2 seconds"),
          )

        expect(whileOpen).toEqual([])
        expect(warned).toEqual([
          'level=WARN message="A TUI claim from a consumer with no open event stream: agent control on" debugger.consumer=tui:efftui',
        ])
      }),
    ),
  )

  it.live("agent claims and in-process TUI claims log no claim warning", () =>
    withSessionLog(
      Effect.gen(function* () {
        const credentials = yield* SessionApi.sessionCredentials

        const refused = yield* SessionApi.request(
          "PUT",
          "/api/debugger/agent-control",
          { ...credentials, [DebuggerApi.ConsumerHeader]: "agent:claude" },
          '{"enabled":true}',
        )

        yield* allowAgents

        const leased = yield* SessionApi.request(
          "POST",
          "/api/debugger/lease",
          credentials,
          '{"consumer":{"kind":"agent","name":"claude"}}',
        )

        const warnings = yield* SessionApi.claimWarnings
        expect([refused.status, leased.status]).toEqual([403, 200])
        expect(warnings).toEqual([])
      }),
    ),
  )
})
