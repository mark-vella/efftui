import { describe, test } from "bun:test"
import * as Array from "effect/Array"
import * as Clock from "effect/Clock"
import * as Config from "effect/Config"
import * as Console from "effect/Console"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import * as Ref from "effect/Ref"
import * as Schedule from "effect/Schedule"
import * as Schema from "effect/Schema"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import * as String from "effect/String"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as ChildProcess from "effect/process/ChildProcess"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"

import { BunServices } from "@effect/platform-bun"
import type { AppLayer } from "@efftui/app/runtime.ts"
import { jsonLiteral } from "@efftui/debugger/json-literal.ts"
import { DevToolsClients } from "@efftui/devtools/clients.ts"
import { remoteServices } from "@efftui/remote/layer.ts"
import { Username } from "@efftui/server/auth.ts"
import { SpanStore } from "@efftui/tracer/SpanStore.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import type { TestRendererSetup } from "@opentui/core/testing"

import * as AppLayers from "./app-layer.ts"
import * as AppSession from "./app-session.ts"

/**
 * The remote TUI performance budget (decision trail `phase-5`, B1-B5), measured against a session in another process
 * with the app at 160x40. Not part of `bun test`: run `bun test ./src/testing/remote-budget.measure.ts` with
 * `EFFTUI_BUDGET` one of `attach` (B1), `live` (B2), `idle` (B3), `cap` (B5), `embedded` (B4) or `frames` (prints the
 * Tracer frame at 160x40 and 80x24), and, except for
 * `embedded`, `EFFTUI_API_URL`, `EFFTUI_API_PASSWORD` and `EFFTUI_SESSION_PID` naming a session whose DevTools listener
 * is on `EFFTUI_PORT` (34437 by default). `attach` and `idle` expect the session to hold `src/demo/large-trace.ts`; `embedded` expects the
 * port free. Two diagnostics run B2's workload: `live-profile` also records when each marker reaches the session, and
 * `live-embedded` runs it in embedded mode with the port free, and `live-steady` sends markers after ingest finishes. `EFFTUI_BUDGET_RUNS` sets the runs (5). Each sample
 * prints one JSON line.
 */

type Fetched = { readonly path: string; readonly bytes: number }

const largeTrace = "src/demo/large-trace.ts"

const markerProgram = "src/testing/fixtures/marker-program.ts"

const settings = Effect.runSync(
  Config.all({
    port: Config.Int("EFFTUI_PORT").pipe(Config.withDefault(34_437)),
    budget: Config.String("EFFTUI_BUDGET").pipe(Config.withDefault("")),
    apiUrl: Config.String("EFFTUI_API_URL").pipe(Config.withDefault("")),
    password: Config.String("EFFTUI_API_PASSWORD").pipe(Config.withDefault("")),
    sessionPid: Config.Int("EFFTUI_SESSION_PID").pipe(Config.withDefault(0)),
    runs: Config.Int("EFFTUI_BUDGET_RUNS").pipe(Config.withDefault(5)),
  }),
)

const devtoolsUrl = `ws://localhost:${settings.port}/?name=markers`

const runs = settings.runs

const report = (sample: Record<string, string | number | ReadonlyArray<number>>) => Console.log(jsonLiteral(sample))

const now = () => Clock.monotonicTimeNanos.pipe(Effect.runSync, Duration.nanos, Duration.toMillis)

const heldIn =
  (scope: Scope.Scope) =>
  <A, E>(effect: Effect.Effect<A, E, Scope.Scope | ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem>) =>
    effect.pipe(Scope.provide(scope), Effect.provide(BunServices.layer))

const eachRun = <E>(measure: (sample: number) => Effect.Effect<void, E>) =>
  Effect.forEach(Array.range(1, runs), measure, { concurrency: 1, discard: true })

const measureEachRun = <E>(measure: (sample: number) => Effect.Effect<void, E>) => Effect.runPromise(eachRun(measure))

const numberIn = (text: string) => Number.parse(text).pipe(Option.getOrElse(() => 0))

const countingClient = (fetched: Ref.Ref<ReadonlyArray<Fetched>>) =>
  Layer.effect(
    HttpClient.HttpClient,
    HttpClient.HttpClient.useSync((client) =>
      client.pipe(
        HttpClient.tap((response) =>
          Ref.update(
            fetched,
            Array.append({
              path: new URL(response.request.url).pathname,
              bytes: numberIn(response.headers["content-length"] ?? "0"),
            }),
          ),
        ),
      ),
    ),
  ).pipe(Layer.provide(FetchHttpClient.layer))

const remoteApp = (fetched: Ref.Ref<ReadonlyArray<Fetched>>): AppLayer =>
  AppLayers.remoteAppLayerWith(
    remoteServices({ endpoint: { apiUrl: settings.apiUrl, password: Redacted.make(settings.password) } }).pipe(
      Layer.provide(countingClient(fetched)),
    ),
    AppLayers.appConfigTestLayer({}),
  ).pipe(Layer.orDie)

const treeFetchesOf = (fetched: ReadonlyArray<Fetched>) =>
  Function.pipe(
    fetched,
    Array.filter((request) => request.path === "/api/span-tree"),
    Array.map((request) => request.bytes),
  )

const frameWhere = (setup: TestRendererSetup, found: (frame: string) => boolean, budgetMillis = 20_000) => {
  const start = now()

  const shownAt = Effect.gen(function* () {
    const frame = yield* Effect.promise(() => AppSession.settledFrame(setup))

    if (now() - start >= budgetMillis) {
      return yield* Effect.die(new Error(`no frame matched within ${budgetMillis} ms:\n${frame}`))
    }

    if (found(frame)) {
      return Option.some(now())
    }

    yield* Effect.promise(() => AppSession.nextFrame(setup))

    return Option.none<number>()
  })

  return shownAt.pipe(Effect.repeat({ until: Option.isSome }), Effect.map(Option.getOrThrow))
}

const occurrences = (frame: string, text: string) => String.split(frame, text).length - 1

const size = { width: 160, height: 40 }

const mounting = (layer: AppLayer, options: Parameters<typeof AppSession.mountSession>[1]) =>
  Effect.promise(() => AppSession.mountSession(layer, options)).pipe(Effect.map((mounted) => mounted.setup))

const pressing = (setup: TestRendererSetup, key: AppSession.Key) => Effect.promise(() => AppSession.press(setup, key))

const closing = Effect.promise(() => AppSession.closeSession())

const attachedFrame = Effect.fnUntraced(function* (layer: AppLayer, scope?: Scope.Closeable) {
  const start = now()
  const setup = yield* mounting(layer, scope === undefined ? size : { ...size, scope })

  yield* pressing(setup, "]")

  const root = yield* frameWhere(setup, (frame) => frame.includes("large.root"))

  yield* pressing(setup, "l")

  const children = yield* frameWhere(setup, (frame) => occurrences(frame, "large.child") >= 10)

  yield* closing

  return { rootMillis: root - start, frameMillis: children - start }
})

const spawned = (script: string, env: Record<string, string> = {}) =>
  ChildProcessSpawner.ChildProcessSpawner.use((spawner) =>
    spawner.spawn(
      ChildProcess.make("bun", [script], {
        env: { DEVTOOLS_URL: `ws://localhost:${settings.port}/?name=large-trace`, ...env },
        extendEnv: true,
        stdin: "ignore",
        stderr: "ignore",
        forceKillAfter: "5 seconds",
      }),
    ),
  )

const Marker = Schema.fromJsonString(Schema.Struct({ marker: Schema.Int, endedAt: Schema.Finite }))

const decodeMarker = Schema.decodeEffect(Marker)

const sessionRequest = (method: "GET" | "POST", path: string) =>
  HttpClient.HttpClient.use((client) =>
    client.execute(
      HttpClientRequest.make(method)(`${settings.apiUrl}${path}`).pipe(
        HttpClientRequest.basicAuth(Username, settings.password),
      ),
    ),
  ).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap((response) => response.json),
    Effect.provide(FetchHttpClient.layer),
    Effect.orDie,
  )

const SpansMeta = Schema.Struct({
  roots: Schema.Array(Schema.Struct({ trace: Schema.Struct({ reported: Schema.Int }) })),
  meta: Schema.Struct({ total: Schema.Int }),
})

const spansMeta = sessionRequest("GET", "/api/spans?limit=1").pipe(
  Effect.flatMap(Schema.decodeUnknownEffect(SpansMeta)),
  Effect.orDie,
)

const newestRootReported = spansMeta.pipe(
  Effect.map((tree) => Array.head(tree.roots).pipe(Option.map((root) => root.trace.reported))),
)

const resetSpans = sessionRequest("POST", "/api/spans/reset")

const NewestRoots = Schema.Struct({ roots: Schema.Array(Schema.Struct({ name: Schema.String })) })

const newestRootNames = sessionRequest("GET", "/api/spans?limit=5").pipe(
  Effect.flatMap(Schema.decodeUnknownEffect(NewestRoots)),
  Effect.map((tree) => Array.map(tree.roots, (root) => root.name)),
  Effect.orDie,
)

const until = <A>(read: Effect.Effect<A>, done: (value: A) => boolean) =>
  read.pipe(
    Effect.repeat({ until: done, schedule: Schedule.spaced(Duration.millis(100)) }),
    Effect.timeout(Duration.seconds(60)),
    Effect.orDie,
  )

const largeTraceHeld = spawned(largeTrace).pipe(Effect.andThen(until(newestRootReported, Option.contains(10_011))))

const statTicks = (stat: string) => {
  const fields = String.split(stat.slice(stat.lastIndexOf(")") + 2), " ")

  return Function.pipe(fields, Array.drop(11), Array.take(2), Array.map(numberIn), Number.sumAll)
}

const cpuTicks = (pid: number) =>
  FileSystem.FileSystem.use((fs) => fs.readFileString(`/proc/${pid}/stat`)).pipe(Effect.map(statTicks), Effect.orDie)

const percentile = (values: ReadonlyArray<number>, fraction: number) =>
  Function.pipe(
    Array.sort(values, Number.Order),
    Array.get(Math.ceil(fraction * values.length) - 1),
    Option.getOrElse(() => 0),
  )

const markersSeen = (frame: string, at: number, seen: ReadonlyMap<number, number>) =>
  new Map([
    ...Function.pipe(
      frame.matchAll(/marker-(\d+)\b/g),
      Array.fromIterable,
      Array.map((match) => [numberIn(match[1] ?? ""), at] as const),
    ),
    ...seen,
  ])

const embeddedListening = Effect.gen(function* () {
  const layer = AppLayers.appLayerWith(AppLayers.appConfigTestLayer({ server: { port: settings.port } }))
  const built = yield* Layer.build(layer)

  yield* DevToolsClients.use((clients) => clients.start(settings.port)).pipe(Effect.provideContext(built))

  return built
})

const fetchedLog = Ref.make<ReadonlyArray<Fetched>>([])

const markerTimes = Ref.make<ReadonlyMap<number, number>>(new Map())

const latenciesTo = (seen: ReadonlyMap<number, number>, ended: ReadonlyMap<number, number>) =>
  Function.pipe(
    Array.fromIterable(ended),
    Array.map(([marker, endedAt]) =>
      Option.fromUndefinedOr(seen.get(marker)).pipe(Option.map((reachedAt) => reachedAt - endedAt)),
    ),
    Array.getSomes,
  )

describe("remote TUI performance budget", () => {
  test.skipIf(settings.budget !== "attach")(
    "B1: from TUI start to the Tracer frame with large.root and its 10 children",
    () =>
      measureEachRun(
        Effect.fnUntraced(function* (sample) {
          const fetched = yield* fetchedLog
          const { rootMillis, frameMillis } = yield* fetched.pipe(remoteApp, attachedFrame)
          const requests = yield* Ref.get(fetched)

          yield* report({ budget: "B1", sample, rootMillis, frameMillis, treeBytes: treeFetchesOf(requests) })
        }),
      ),
    300_000,
  )

  test.skipIf(settings.budget !== "frames")(
    "the remote Tracer frame at 160x40 and 80x24",
    () =>
      Effect.forEach(
        [size, { width: 80, height: 24 }],
        Effect.fnUntraced(function* (dimensions) {
          const fetched = yield* fetchedLog
          const setup = yield* mounting(remoteApp(fetched), dimensions)

          yield* pressing(setup, "]")
          yield* frameWhere(setup, (frame) => frame.includes("large.root"))
          yield* pressing(setup, "l")
          yield* frameWhere(setup, (frame) => frame.includes("large.child"))

          const frame = yield* Effect.promise(() => AppSession.settledFrame(setup))

          yield* Console.log(`--- ${dimensions.width}x${dimensions.height}\n${frame}`)
          yield* closing
        }),
        { concurrency: 1, discard: true },
      ).pipe(Effect.runPromise),
    60_000,
  )

  test.skipIf(settings.budget !== "embedded")(
    "B4: the same frame in embedded mode, the app's own store already holding the trace",
    () =>
      measureEachRun(
        Effect.fnUntraced(function* (sample) {
          const scope = yield* Scope.make()

          const context = yield* Effect.gen(function* () {
            const built = yield* embeddedListening
            const tree = SpanStore.use((spans) => spans.tree).pipe(Effect.provideContext(built))

            yield* spawned(largeTrace)
            yield* until(tree, (current) => SpanTree.spanCounts(current).reported === 10_011)

            return built
          }).pipe(heldIn(scope))

          const { rootMillis, frameMillis } = yield* attachedFrame(Layer.succeedContext(context), scope)

          yield* report({ budget: "B4", sample, rootMillis, frameMillis })
        }),
      ),
    300_000,
  )

  test.skipIf(!Array.contains(["live", "live-profile", "live-embedded", "live-steady"], settings.budget))(
    "B2: from a span ending in the debuggee to the remote frame that shows it, during the large trace's ingest",
    () =>
      Effect.gen(function* () {
        const latencies = yield* Ref.make<ReadonlyArray<number>>([])

        yield* eachRun(
          Effect.fnUntraced(function* (sample) {
            const scope = yield* Scope.make()
            const fetched = yield* fetchedLog
            const ended = yield* markerTimes

            const layer =
              settings.budget === "live-embedded"
                ? yield* embeddedListening.pipe(Effect.map(Layer.succeedContext), heldIn(scope))
                : yield* resetSpans.pipe(Effect.as(remoteApp(fetched)))

            if (settings.budget === "live-steady") {
              yield* largeTraceHeld.pipe(heldIn(scope))
            }

            const setup = yield* mounting(layer, { ...size, scope })

            yield* pressing(setup, "]")

            yield* Effect.gen(function* () {
              const markers = yield* spawned(markerProgram, {
                DEVTOOLS_URL: devtoolsUrl,
                MARKERS: "60",
                SPACING_MILLIS: "50",
              })

              yield* markers.stdout.pipe(
                Stream.decodeText(),
                Stream.splitLines,
                Stream.mapEffect((line) => decodeMarker(line)),
                Stream.runForEach((arrival) =>
                  Ref.update(ended, (map) => new Map([...map, [arrival.marker, arrival.endedAt]])),
                ),
                Effect.ignore({ log: "Debug" }),
                Effect.forkScoped,
              )

              if (settings.budget !== "live-steady") {
                yield* spawned(largeTrace)
              }
            }).pipe(heldIn(scope))

            const inSession = yield* markerTimes

            if (settings.budget === "live-profile") {
              yield* Effect.gen(function* () {
                const names = yield* newestRootNames
                const at = yield* Clock.currentTimeMillis

                yield* Ref.update(inSession, (map) => markersSeen(Array.join(names, " "), at, map))
              }).pipe(Effect.repeat(Schedule.spaced(Duration.millis(10))), Effect.forkScoped, heldIn(scope))
            }

            const start = now()
            const seenAt = yield* markerTimes

            yield* Effect.gen(function* () {
              const frame = yield* Effect.promise(() => AppSession.nextFrame(setup))
              const at = yield* Clock.currentTimeMillis

              yield* Ref.update(seenAt, (seen) => markersSeen(frame, at, seen))
            }).pipe(Effect.repeat({ while: () => now() - start < 8000 }))

            const seen = yield* Ref.get(seenAt)

            yield* closing

            const endedAt = yield* Ref.get(ended)
            const sampled = latenciesTo(seen, endedAt)

            yield* Ref.update(latencies, Array.appendAll(sampled))
            yield* report({ budget: "B2", sample, latencies: sampled })

            if (settings.budget === "live-profile") {
              const reached = yield* Ref.get(inSession)

              yield* report({ budget: "B2-profile", sample, sessionLatencies: latenciesTo(reached, endedAt) })
            }

            const requests = yield* Ref.get(fetched)
            const treeBytes = treeFetchesOf(requests)

            yield* report({
              budget: "B2",
              sample,
              markers: sampled.length,
              median: percentile(sampled, 0.5),
              p95: percentile(sampled, 0.95),
              maxTreeBytes: percentile(treeBytes, 1),
              treeFetches: treeBytes.length,
            })
          }),
        )

        const all = yield* Ref.get(latencies)

        yield* report({
          budget: "B2",
          sample: "all",
          markers: all.length,
          median: percentile(all, 0.5),
          p95: percentile(all, 0.95),
        })
      }).pipe(Effect.runPromise),
    300_000,
  )

  test.skipIf(settings.budget !== "idle")(
    "B3: with nothing changing for 30 s the remote TUI fetches no span tree and the session stays under 5% CPU",
    () =>
      measureEachRun(
        Effect.fnUntraced(function* (sample) {
          const scope = yield* Scope.make()
          const fetched = yield* fetchedLog
          const setup = yield* mounting(remoteApp(fetched), { ...size, scope })
          const sessionTicks = cpuTicks(settings.sessionPid).pipe(heldIn(scope))

          yield* pressing(setup, "]")
          yield* frameWhere(setup, (frame) => frame.includes("large.root"))
          yield* Effect.sleep(Duration.seconds(3))

          const before = yield* Ref.get(fetched)
          const ticksBefore = yield* sessionTicks

          yield* Effect.sleep(Duration.seconds(30))

          const ticksAfter = yield* sessionTicks
          const after = yield* Ref.get(fetched)
          const during = Array.drop(after, before.length)

          yield* closing
          yield* report({
            budget: "B3",
            sample,
            treeFetches: treeFetchesOf(during).length,
            requests: during.length,
            sessionCpuPercent: (ticksAfter - ticksBefore) / 30,
          })
        }),
      ),
    600_000,
  )

  test.skipIf(settings.budget !== "cap")(
    "B5: HTTP body bytes of one spans.changed invalidation at the 500-root cap",
    () =>
      measureEachRun(
        Effect.fnUntraced(function* (sample) {
          const scope = yield* Scope.make()
          const fetched = yield* fetchedLog

          yield* Effect.gen(function* () {
            yield* resetSpans
            yield* largeTraceHeld
            yield* spawned(markerProgram, { DEVTOOLS_URL: devtoolsUrl, MARKERS: "499", SPACING_MILLIS: "1" })
            yield* until(spansMeta, (listed) => listed.meta.total === SpanTree.maxRetainedRoots)
          }).pipe(heldIn(scope))

          const setup = yield* mounting(remoteApp(fetched), { ...size, scope })

          yield* pressing(setup, "]")

          const before = yield* Ref.get(fetched)

          yield* spawned(markerProgram, { DEVTOOLS_URL: devtoolsUrl, MARKERS: "20", SPACING_MILLIS: "300" }).pipe(
            Effect.andThen(Effect.sleep(Duration.seconds(8))),
            heldIn(scope),
          )

          const after = yield* Ref.get(fetched)
          const invalidations = treeFetchesOf(Array.drop(after, before.length))

          yield* closing
          yield* report({
            budget: "B5",
            sample,
            invalidations: invalidations.length,
            maxBytes: percentile(invalidations, 1),
            medianBytes: percentile(invalidations, 0.5),
            bytes: invalidations,
          })
        }),
      ),
    600_000,
  )
})
