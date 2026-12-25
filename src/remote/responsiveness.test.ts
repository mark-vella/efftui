import { expect } from "bun:test"
import * as Array from "effect/Array"
import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Equal from "effect/Equal"
import * as Fiber from "effect/Fiber"
import * as FileSystem from "effect/FileSystem"
import * as Function from "effect/Function"
import * as HashMap from "effect/HashMap"
import * as Latch from "effect/Latch"
import * as Layer from "effect/Layer"
import * as Match from "effect/Match"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import type * as Pull from "effect/Pull"
import * as Ref from "effect/Ref"
import * as Schedule from "effect/Schedule"
import * as Schema from "effect/Schema"
import type * as Scope from "effect/Scope"
import * as Sink from "effect/Sink"
import * as Stream from "effect/Stream"
import * as Sse from "effect/encoding/Sse"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as TestClock from "effect/testing/TestClock"

import { BunCrypto, BunServices } from "@effect/platform-bun"
import { SessionEvent } from "@efftui/server/Api.ts"
import type { SpansRevision } from "@efftui/server/Api.ts"
import { SessionEndpoint } from "@efftui/server/SessionEndpoint.ts"
import { subscribe } from "@efftui/server/events.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { sessionApi, sessionCredentials } from "@efftui/testing/session-api.ts"
import { SpanStore, treeChanges } from "@efftui/tracer/SpanStore.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import * as TracerFixtures from "@efftui/tracer/fixtures.ts"
import { createEffectActor, setupEffect } from "@xstate/effect"

import { remoteServices } from "./layer.ts"

type SessionServices = Layer.Success<ReturnType<typeof sessionApi>>

type Remote = ReturnType<typeof remoteServices>

type Answered = { readonly path: string; readonly bytes: number }

class Probe extends Context.Service<
  Probe,
  {
    readonly session: Context.Context<SessionServices>
    readonly requested: Ref.Ref<ReadonlyArray<string>>
    readonly answered: Ref.Ref<ReadonlyArray<Answered>>
    readonly announced: Ref.Ref<number>
    readonly held: Latch.Latch
  }
>()("@markvella/efftui/remote/responsiveness.test/Probe") {}

const treePath = "/api/span-tree"

const eventsPath = "/api/events"

const pathOf = (url: string) => new URL(url, "http://remote").pathname

const SessionEventJson = Schema.toCodecJson(SessionEvent)

const announcements = (announced: Ref.Ref<number>) =>
  Sink.fromTransform((upstream: Pull.Pull<Array.NonEmptyReadonlyArray<Uint8Array>>) => {
    const pull = Effect.succeed(upstream)

    return Stream.fromPull(pull).pipe(
      Stream.decodeText,
      Stream.pipeThroughChannel(Sse.decodeDataSchema(SessionEventJson)),
      Stream.runForEach((message) =>
        Function.pipe(message.data, SessionEvent.isAnyOf(["spans.changed"]))
          ? Ref.update(announced, Number.increment)
          : Effect.void,
      ),
      Effect.as([undefined] as const),
    )
  })

const counted = (announced: Ref.Ref<number>) => (response: HttpClientResponse.HttpClientResponse) =>
  response.stream.pipe(
    Stream.tapSink(announcements(announced)),
    Stream.toReadableStreamEffect(),
    Effect.map((body) =>
      HttpClientResponse.fromWeb(
        response.request,
        new Response(body, { status: response.status, headers: response.headers }),
      ),
    ),
  )

const measured = (answered: Ref.Ref<ReadonlyArray<Answered>>) => (response: HttpClientResponse.HttpClientResponse) =>
  Effect.flatMap(response.arrayBuffer, (body) =>
    Ref.update(answered, Array.append({ path: pathOf(response.request.url), bytes: body.byteLength })),
  ).pipe(Effect.as(response))

const probedClient = (probe: Probe["Service"]) =>
  Layer.effect(
    HttpClient.HttpClient,
    HttpClient.HttpClient.useSync((client) =>
      client.pipe(
        HttpClient.mapRequestEffect((request) =>
          Ref.update(probe.requested, Array.append(pathOf(request.url))).pipe(
            Effect.andThen(pathOf(request.url) === treePath ? probe.held.await : Effect.void),
            Effect.as(request),
          ),
        ),
        HttpClient.transformResponse((responded) =>
          Effect.flatMap(responded, (response) =>
            pathOf(response.request.url) === eventsPath
              ? Function.pipe(response, counted(probe.announced))
              : Function.pipe(response, measured(probe.answered)),
          ),
        ),
      ),
    ),
  ).pipe(Layer.provide(FetchHttpClient.layer))

const probed = Layer.effect(
  Probe,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const stateHome = yield* fs.makeTempDirectoryScoped({ prefix: "efftui-responsiveness-" })

    const session = yield* Layer.build(sessionApi({}, { XDG_STATE_HOME: stateHome }))
    const requested = yield* Ref.make<ReadonlyArray<string>>([])
    const answered = yield* Ref.make<ReadonlyArray<Answered>>([])
    const announced = yield* Ref.make(0)
    const held = yield* Latch.make(true)

    return Probe.of({ session, requested, answered, announced, held })
  }),
).pipe(Layer.provide([BunServices.layer, BunCrypto.layer]))

const it = testEffect(probed)

const step = Duration.millis(10)

const stepMillis = Duration.toMillis(step)

const throttleMillis = 100

const quietCeilingMillis = 50

const viewCeilingMillis = 200

const realWaitPerStep = Duration.millis(250)

const realWaitPerBusyStep = Duration.millis(25)

const withinReal = <R>(condition: Effect.Effect<boolean, never, R>, real: Duration.Duration) =>
  condition.pipe(
    Effect.repeat({ until: (done: boolean) => done, schedule: Schedule.spaced(Duration.millis(5)) }),
    Effect.timeoutOption(real),
    Effect.map(Option.isSome),
    TestClock.withLive,
  )

const virtualDelay = Effect.fnUntraced(function* <R>(
  condition: Effect.Effect<boolean, never, R>,
  limitMillis: number,
  stepBy: Duration.Duration = step,
): Effect.fn.Return<Option.Option<number>, never, R> {
  const by = Duration.toMillis(stepBy)

  for (const index of Array.range(0, limitMillis / by)) {
    if (yield* withinReal(condition, realWaitPerStep)) {
      return Option.some(index * by)
    }

    yield* TestClock.adjust(stepBy)
  }

  return Option.none<number>()
})

const setupStep = Duration.millis(100)

const reached = Effect.fnUntraced(function* <R>(
  condition: Effect.Effect<boolean, never, R>,
  what: string,
): Effect.fn.Return<void, never, R> {
  const maybeDelay = yield* virtualDelay(condition, 2000, setupStep)
  expect(Option.isSome(maybeDelay), `${what} within 2 virtual s`).toBe(true)
})

const sessionSpans = Probe.useSync((probe) => Context.get(probe.session, SpanStore))

const ingest = (messages: ReadonlyArray<SpanTree.Telemetry>) =>
  Effect.flatMap(sessionSpans, (spans) =>
    Effect.forEach(messages, (message) => spans.ingest(TracerFixtures.reported(message)), {
      concurrency: 1,
      discard: true,
    }),
  )

const holds = (tree: SpanTree.SpanTree, spanId: string) => HashMap.has(tree.nodes, spanId)

const remoteShows = (spanId: string) => SpanStore.use((store) => Effect.map(store.tree, (tree) => holds(tree, spanId)))

const remoteHolds = (trace: ReadonlyArray<SpanTree.Telemetry>) =>
  SpanStore.use((store) =>
    Effect.map(store.tree, (tree) => Array.every(trace, (message) => holds(tree, message.spanId))),
  )

const treeRequests = Probe.use((probe) =>
  Ref.get(probe.requested).pipe(Effect.map((paths) => Array.filter(paths, (path) => path === treePath).length)),
)

const treeAnswers = Probe.use((probe) =>
  Ref.get(probe.answered).pipe(Effect.map((all) => Array.filter(all, (answer) => answer.path === treePath).length)),
)

const settled = Effect.gen(function* () {
  yield* TestClock.adjust(Duration.seconds(1))

  const answered = yield* withinReal(Effect.zipWith(treeRequests, treeAnswers, Equal.equals), Duration.seconds(2))

  expect(answered, "every span-tree fetch answered within 2 s").toBe(true)
})

const attached = Effect.fnUntraced(function* <A, E, R>(
  body: Effect.Effect<A, E, R>,
): Effect.fn.Return<A, E | Layer.Error<Remote>, Exclude<R, Layer.Success<Remote>> | Probe | Scope.Scope> {
  const probe = yield* Probe
  const endpoint = Context.get(probe.session, SessionEndpoint)

  const building = yield* remoteServices({
    endpoint: { apiUrl: endpoint.apiUrl, password: endpoint.password },
  }).pipe(Layer.provide(probedClient(probe)), Layer.build, Effect.forkScoped)

  yield* reached(
    Effect.sync(() => building.pollUnsafe() !== undefined),
    "the remote layer was built",
  )

  const context = yield* Fiber.join(building)

  return yield* Effect.provide(body, context)
})

const ingestAsOneChange = Effect.fnUntraced(function* (
  trace: ReadonlyArray<SpanTree.Telemetry>,
  leadingSpanId: string,
) {
  yield* ingest([root(leadingSpanId)])
  yield* reached(remoteShows(leadingSpanId), `${leadingSpanId} reached the remote store`)
  yield* ingest(trace)
  yield* TestClock.adjust(Duration.millis(throttleMillis))
  yield* reached(remoteHolds(trace), "the trace reached the remote store")
  yield* settled
})

const attachedAndReady = <A, E, R>(body: Effect.Effect<A, E, R>) =>
  attached(
    Effect.gen(function* () {
      yield* settled
      yield* ingest([root("ready")])

      yield* reached(remoteShows("ready"), "ready reached the remote store")

      yield* settled

      return yield* body
    }),
  )

const root = (spanId: string) =>
  TracerFixtures.span({ spanId, traceId: spanId, name: spanId, status: TracerFixtures.startedAt("1") })

const rootJson = TracerFixtures.spanJson({
  spanId: "large.root",
  traceId: "large",
  name: "large.root",
  status: TracerFixtures.startedAt("1"),
})

const childJson = (index: number) =>
  TracerFixtures.spanJson({
    spanId: `child-${index}`,
    traceId: "large",
    name: "large.child",
    status: TracerFixtures.succeededBetween("2", "3"),
    parent: TracerFixtures.someParent(rootJson),
    attributes: `[["child.index",${index}]]`,
  })

const traceOf = (leaves: number): ReadonlyArray<SpanTree.Telemetry> => [
  root("large.root"),
  ...Array.flatMap(Array.range(1, 10), (index) => [
    TracerFixtures.span({
      spanId: `child-${index}`,
      traceId: "large",
      name: "large.child",
      status: TracerFixtures.succeededBetween("2", "3"),
      parent: TracerFixtures.someParent(rootJson),
      attributes: `[["child.index",${index}]]`,
    }),
    ...Array.map(Array.range(1, leaves), (leaf) =>
      TracerFixtures.span({
        spanId: `leaf-${index}-${leaf}`,
        traceId: "large",
        name: "large.leaf",
        status: TracerFixtures.succeededBetween("2", "3"),
        parent: TracerFixtures.someParent(childJson(index)),
        attributes: `[["leaf.index",${leaf}]]`,
      }),
    ),
  ]),
]

const largeTrace = traceOf(100)

const branchIds = [
  "large.root",
  ...Array.map(Array.range(1, 10), (index) => `child-${index}`),
  ...Array.map(Array.range(1, 100), (leaf) => `leaf-10-${leaf}`),
]

const largeBranch = Array.filter(largeTrace, (telemetry) => Array.contains(branchIds, telemetry.spanId))

const lateLeaf = (spanId: string) =>
  TracerFixtures.span({
    spanId,
    traceId: "large",
    name: "large.leaf",
    status: TracerFixtures.succeededBetween("4", "5"),
    parent: TracerFixtures.someParent(childJson(10)),
  })

const fullTreeBytes = Effect.gen(function* () {
  const { apiUrl } = yield* SessionEndpoint
  const headers = yield* sessionCredentials
  const response = yield* HttpClient.get(`${apiUrl}${treePath}`, { headers })

  return yield* HttpClientResponse.filterStatusOk(response).pipe(
    Effect.flatMap((ok) => ok.arrayBuffer),
    Effect.map((body) => body.byteLength),
  )
}).pipe(
  Effect.provide(FetchHttpClient.layer),
  Effect.provideServiceEffect(
    SessionEndpoint,
    Probe.useSync((probe) => Context.get(probe.session, SessionEndpoint)),
  ),
)

const treeAnswersSince = (count: number) =>
  Probe.use((probe) =>
    Ref.get(probe.answered).pipe(
      Effect.map((all) =>
        Function.pipe(
          all,
          Array.filter((answer) => answer.path === treePath),
          Array.drop(count),
        ),
      ),
    ),
  )

const invalidationBytes = Effect.fnUntraced(function* (trace: ReadonlyArray<SpanTree.Telemetry>, leaf: string) {
  yield* ingestAsOneChange(trace, `before-${leaf}`)

  const before = yield* treeAnswersSince(0).pipe(Effect.map(Array.length))

  yield* ingest([lateLeaf(leaf)])

  yield* reached(remoteShows(leaf), `${leaf} reached the remote store`)

  yield* settled

  const answers = yield* treeAnswersSince(before)

  return Function.pipe(
    answers,
    Array.map((answer) => answer.bytes),
    Number.sumAll,
  )
})

const byteGrowth = 1.25

const invalidationCleanBytes = 2967

const fullTreeCleanBytes = 503_541

const invalidationTreeSlackBytes = 128

const Viewed = Schema.Struct({ tree: SpanTree.SpanTreeSchema })

const viewMachine = setupEffect({
  schemas: { context: Viewed, events: { "TREE.CHANGED": Viewed } },
  actors: { treeChanges: treeChanges() },
}).createMachine({
  context: { tree: SpanTree.empty },
  invoke: { src: "treeChanges" },
  on: { "TREE.CHANGED": (change) => ({ context: { tree: change.event.tree } }) },
})

const busyStream = Array.map(Array.range(0, 20), (index) => ({ spanId: `busy-${index}`, at: index * 50 }))

const busyWindowMillis = 1000

type Seen = { readonly spanId: string; readonly delay: Option.Option<number> }

const busyDelays = Effect.fnUntraced(function* (shown: (spanId: string) => Effect.Effect<boolean>, ceiling: number) {
  const seen: Array<Seen> = []

  for (const millis of Array.map(Array.range(0, (busyWindowMillis + ceiling) / stepMillis), (i) => i * stepMillis)) {
    yield* ingest(
      Function.pipe(
        busyStream,
        Array.filter((arrival) => arrival.at === millis),
        Array.map((arrival) => root(arrival.spanId)),
      ),
    )

    const pending = Array.filter(
      busyStream,
      (arrival) => arrival.at <= millis && !Array.some(seen, (done) => done.spanId === arrival.spanId),
    )

    const allShown = Effect.forEach(pending, (arrival) => shown(arrival.spanId), { concurrency: 1 }).pipe(
      Effect.map(Array.every(Boolean)),
    )

    yield* withinReal(allShown, realWaitPerBusyStep)

    for (const { spanId, at } of pending) {
      if (yield* shown(spanId)) {
        seen.push({ spanId, delay: Option.some(millis - at) })
      } else if (millis - at >= ceiling) {
        return [...seen, { spanId, delay: Option.none() }]
      }
    }

    if (seen.length === busyStream.length) {
      return seen
    }

    yield* TestClock.adjust(step)
  }

  return seen
})

const idleRealWindow = Duration.seconds(3)

const delayText = Option.match({ onNone: () => "never", onSome: (millis: number) => `${millis} ms` })

for (const { held, trace, arriving } of [
  { held: "an empty session", trace: [], arriving: root("quiet") },
  { held: "a 1,011-span trace", trace: largeTrace, arriving: lateLeaf("late-leaf") },
]) {
  it.effect(
    `a span reaching ${held} shows in the remote store with no scheduled delay`,
    () =>
      attachedAndReady(
        Effect.gen(function* () {
          yield* ingestAsOneChange(trace, "before-trace")

          yield* ingest([arriving])

          const maybeDelay = yield* virtualDelay(remoteShows(arriving.spanId), quietCeilingMillis)

          expect(
            Option.isSome(maybeDelay),
            `${arriving.spanId} took more than ${quietCeilingMillis} virtual ms to reach the remote store`,
          ).toBe(true)
        }),
      ),
    30_000,
  )
}

it.effect(
  "under a span every 50 virtual ms, each span reaches the Tracer views within 200 virtual ms",
  () =>
    attachedAndReady(
      Effect.gen(function* () {
        const view = yield* createEffectActor(viewMachine)
        const inView = (spanId: string) => Effect.sync(() => holds(view.getSnapshot().context.tree, spanId))

        yield* reached(inView("ready"), "ready reached the Tracer views")
        yield* settled

        const seen = yield* busyDelays(inView, viewCeilingMillis)

        const late = Array.filter(seen, (shown) => !Option.exists(shown.delay, (millis) => millis <= viewCeilingMillis))

        expect(
          Array.map(late, (shown) => `${shown.spanId}: ${delayText(shown.delay)}`),
          `spans that took more than ${viewCeilingMillis} virtual ms to reach the Tracer views`,
        ).toEqual([])

        expect(seen.length).toBe(busyStream.length)
      }),
    ),
  60_000,
)

it.effect(
  "under a span every 50 virtual ms, the session sends at most one spans.changed per 100 virtual ms",
  () =>
    Effect.gen(function* () {
      const { session } = yield* Probe
      const snapshot = yield* Deferred.make<void>()
      const cleared = yield* Deferred.make<void>()
      const changes = yield* Ref.make<ReadonlyArray<SpansRevision>>([])

      const events = yield* subscribe(Option.some(["spans"])).pipe(Effect.provide(session))

      yield* events.pipe(
        Stream.runForEach(
          Match.type<SessionEvent>().pipe(
            Match.discriminators("type")({
              "session.snapshot": () => Deferred.succeed(snapshot, undefined),
              "spans.changed": (changed) =>
                Ref.update(changes, Array.append(changed.spans)).pipe(
                  Effect.andThen(changed.spans.treeRevision > 0 ? Deferred.succeed(cleared, undefined) : Effect.void),
                ),
            }),
            Match.orElse(() => Effect.void),
          ),
        ),
        Effect.forkScoped,
      )

      yield* Deferred.await(snapshot)
      yield* settled

      for (const millis of Array.map(Array.range(0, busyWindowMillis / stepMillis), (i) => i * stepMillis)) {
        yield* ingest(
          Function.pipe(
            busyStream,
            Array.filter((arrival) => arrival.at === millis),
            Array.map((arrival) => root(arrival.spanId)),
          ),
        )

        if (millis < busyWindowMillis) {
          yield* TestClock.adjust(step)
        }
      }

      yield* Effect.flatMap(sessionSpans, (spans) => Effect.orDie(spans.reset))
      yield* TestClock.adjust(Duration.millis(2 * throttleMillis))
      yield* Deferred.await(cleared)

      const allChanges = yield* Ref.get(changes)
      const sent = Array.filter(allChanges, (change) => change.treeRevision === 0).length

      expect(sent).toBeLessThanOrEqual(Math.floor(busyWindowMillis / throttleMillis) + 1)
    }),
  30_000,
)

it.effect(
  "over 30 idle virtual seconds, then 3 real seconds, the remote client makes no request",
  () =>
    attachedAndReady(
      Effect.gen(function* () {
        const { requested } = yield* Probe
        const before = yield* Ref.get(requested).pipe(Effect.map(Array.length))
        const asked = Ref.get(requested).pipe(Effect.map((paths) => paths.length > before))

        for (const _ of Array.range(1, 30)) {
          yield* TestClock.adjust(Duration.seconds(1))
          yield* withinReal(asked, Duration.millis(20))
        }

        yield* withinReal(asked, idleRealWindow)

        const allRequests = yield* Ref.get(requested)
        const idle = Array.drop(allRequests, before)

        expect(idle).toEqual([])
      }),
    ),
  30_000,
)

it.effect(
  "while a span-tree fetch is held, 5 or 20 spans.changed cost the client at most 2 fetches",
  () =>
    attachedAndReady(
      Effect.gen(function* () {
        const { held, announced } = yield* Probe

        const fetchesFor = Effect.fnUntraced(function* (changes: number) {
          const before = yield* treeRequests
          const heard = yield* Ref.get(announced)

          yield* held.close

          for (const index of Array.range(1, changes)) {
            yield* ingest([root(`held-${changes}-${index}`)])

            const heardAll = yield* withinReal(
              Ref.get(announced).pipe(Effect.map((count) => count >= heard + index)),
              Duration.seconds(2),
            )

            expect(heardAll, `the client heard spans.changed ${index} of ${changes} within 2 s`).toBe(true)

            yield* TestClock.adjust(Duration.millis(throttleMillis))
          }

          yield* held.open

          yield* reached(remoteShows(`held-${changes}-${changes}`), "the last held span reached the remote store")

          yield* settled

          return (yield* treeRequests) - before
        })

        const five = yield* fetchesFor(5)
        const twenty = yield* fetchesFor(20)

        expect(five).toBeLessThanOrEqual(2)
        expect(twenty).toBe(five)
      }),
    ),
  30_000,
)

it.effect(
  "one invalidation with a 1,011-span trace held costs a delta that does not grow with the tree",
  () =>
    attachedAndReady(
      Effect.gen(function* () {
        const few = yield* invalidationBytes(largeBranch, "late-leaf-few")
        const many = yield* invalidationBytes(largeTrace, "late-leaf-many")

        expect(many).toBeLessThanOrEqual(Math.floor(invalidationCleanBytes * byteGrowth))
        expect(many - few).toBeLessThanOrEqual(invalidationTreeSlackBytes)
      }),
    ),
  30_000,
)

it.effect(
  "the full span tree for a 1,011-span trace stays within its byte ceiling",
  () =>
    Effect.gen(function* () {
      yield* ingest(largeTrace)

      const bytes = yield* fullTreeBytes

      expect(bytes).toBeLessThanOrEqual(Math.floor(fullTreeCleanBytes * byteGrowth))
    }),
  30_000,
)
