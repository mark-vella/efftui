import { describe, test } from "bun:test"
import * as Array from "effect/Array"
import * as Clock from "effect/Clock"
import * as Config from "effect/Config"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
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
import * as ChildProcess from "effect/process/ChildProcess"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"

import { BunServices } from "@effect/platform-bun"
import { appLayerWith, remoteAppLayerWith } from "@efftui/app/runtime.ts"
import type { AppLayer } from "@efftui/app/runtime.ts"
import { appConfigTestLayer } from "@efftui/config/AppConfig.ts"
import { DevToolsClients } from "@efftui/devtools/clients.ts"
import { remoteServices } from "@efftui/remote/layer.ts"
import { Username } from "@efftui/server/auth.ts"
import { SpanStore } from "@efftui/tracer/SpanStore.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import type { TestRendererSetup } from "@opentui/core/testing"

import { closeSession, inOrder, mountSession, nextFrame, press, stepWhile } from "./app-session.ts"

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
  Effect.all({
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

const report = (sample: Record<string, string | number | ReadonlyArray<number>>) => console.log(JSON.stringify(sample))

const now = () => Duration.toMillis(Duration.nanos(Effect.runSync(Clock.monotonicTimeNanos)))

const runScoped = <A, E>(
  effect: Effect.Effect<A, E, Scope.Scope | ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem>,
  scope: Scope.Scope,
) => Effect.runPromise(effect.pipe(Scope.provide(scope), Effect.provide(BunServices.layer)))

const contentLength = (value: string | undefined) => Option.getOrElse(Number.parse(value ?? "0"), () => 0)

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
              bytes: contentLength(response.headers["content-length"]),
            }),
          ),
        ),
      ),
    ),
  ).pipe(Layer.provide(FetchHttpClient.layer))

const remoteApp = (fetched: Ref.Ref<ReadonlyArray<Fetched>>): AppLayer =>
  remoteAppLayerWith(
    remoteServices({ apiUrl: settings.apiUrl, password: Redacted.make(settings.password) }).pipe(
      Layer.provide(countingClient(fetched)),
    ),
    appConfigTestLayer({}),
  ).pipe(Layer.orDie)

const treeFetchesOf = (fetched: ReadonlyArray<Fetched>) =>
  Array.map(
    Array.filter(fetched, ({ path }) => path === "/api/span-tree"),
    ({ bytes }) => bytes,
  )

const frameWhere = (setup: TestRendererSetup, found: (frame: string) => boolean, budgetMillis = 20_000) => {
  const start = now()

  const shownAt = Effect.gen(function* () {
    if (now() - start >= budgetMillis) {
      return yield* Effect.die(new Error(`no frame matched within ${budgetMillis} ms:\n${setup.captureCharFrame()}`))
    }

    if (found(setup.captureCharFrame())) {
      return Option.some(now())
    }

    yield* Effect.promise(() => nextFrame(setup))

    return Option.none<number>()
  })

  return shownAt.pipe(Effect.repeat({ until: Option.isSome }), Effect.map(Option.getOrThrow), Effect.runPromise)
}

const occurrences = (frame: string, text: string) => String.split(frame, text).length - 1

const size = { width: 160, height: 40 }

const attachedFrame = async (layer: AppLayer, scope?: Scope.Closeable) => {
  const start = now()
  const { setup } = await mountSession(layer, scope === undefined ? size : { ...size, scope })

  await press(setup, "]")

  const root = await frameWhere(setup, (frame) => frame.includes("large.root"))

  await press(setup, "l")

  const children = await frameWhere(setup, (frame) => occurrences(frame, "large.child") >= 10)

  await closeSession()

  return { rootMillis: root - start, frameMillis: children - start }
}

const spawned = (script: string, env: Record<string, string> = {}) =>
  ChildProcessSpawner.ChildProcessSpawner.use((spawner) =>
    spawner.spawn(
      ChildProcess.make("bun", [script], {
        env: { DEVTOOLS_URL: `ws://localhost:${settings.port}/?name=large-trace`, ...env },
        extendEnv: true,
        stdin: "ignore",
        stderr: "ignore",
      }),
    ),
  )

const Marker = Schema.fromJsonString(Schema.Struct({ marker: Schema.Int, endedAt: Schema.Finite }))

const sessionRequest = (method: "GET" | "POST", path: string) =>
  HttpClient.HttpClient.use((client) =>
    client.execute(
      HttpClientRequest.make(method)(`${settings.apiUrl}${path}`).pipe(
        HttpClientRequest.basicAuth(Username, settings.password),
      ),
    ),
  ).pipe(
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
  Effect.map(({ roots }) => Option.map(Array.head(roots), (root) => root.trace.reported)),
)

const resetSpans = sessionRequest("POST", "/api/spans/reset")

const NewestRoots = Schema.Struct({ roots: Schema.Array(Schema.Struct({ name: Schema.String })) })

const newestRootNames = sessionRequest("GET", "/api/spans?limit=5").pipe(
  Effect.flatMap(Schema.decodeUnknownEffect(NewestRoots)),
  Effect.map(({ roots }) => Array.map(roots, ({ name }) => name)),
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

  return Number.sumAll(
    Array.map(Array.take(Array.drop(fields, 11), 2), (field) => Option.getOrElse(Number.parse(field), () => 0)),
  )
}

const cpuTicks = (pid: number) =>
  FileSystem.FileSystem.use((fs) => fs.readFileString(`/proc/${pid}/stat`)).pipe(Effect.map(statTicks), Effect.orDie)

const percentile = (values: ReadonlyArray<number>, fraction: number) =>
  Option.getOrElse(Array.get(Array.sort(values, Number.Order), Math.ceil(fraction * values.length) - 1), () => 0)

const markersSeen = (frame: string, at: number, seen: ReadonlyMap<number, number>) =>
  new Map([
    ...Array.map(
      Array.fromIterable(frame.matchAll(/marker-(\d+)\b/g)),
      (match) => [Option.getOrElse(Number.parse(match[1] ?? ""), () => 0), at] as const,
    ),
    ...seen,
  ])

const embeddedListening = Effect.gen(function* () {
  const built = yield* Layer.build(appLayerWith(appConfigTestLayer({ server: { port: settings.port } })))

  yield* DevToolsClients.use((clients) => clients.start(settings.port)).pipe(Effect.provideContext(built))

  return built
})

describe("remote TUI performance budget", () => {
  test.skipIf(settings.budget !== "attach")(
    "B1: from TUI start to the Tracer frame with large.root and its 10 children",
    async () => {
      await inOrder(Array.range(1, runs), async (sample) => {
        const fetched = Ref.makeUnsafe<ReadonlyArray<Fetched>>([])
        const { rootMillis, frameMillis } = await attachedFrame(remoteApp(fetched))

        report({ budget: "B1", sample, rootMillis, frameMillis, treeBytes: treeFetchesOf(Ref.getUnsafe(fetched)) })
      })
    },
    300_000,
  )

  test.skipIf(settings.budget !== "frames")(
    "the remote Tracer frame at 160x40 and 80x24",
    async () => {
      await inOrder([size, { width: 80, height: 24 }], async (dimensions) => {
        const fetched = Ref.makeUnsafe<ReadonlyArray<Fetched>>([])
        const { setup } = await mountSession(remoteApp(fetched), dimensions)

        await press(setup, "]")
        await frameWhere(setup, (frame) => frame.includes("large.root"))
        await press(setup, "l")
        await frameWhere(setup, (frame) => frame.includes("large.child"))

        console.log(`--- ${dimensions.width}x${dimensions.height}\n${setup.captureCharFrame()}`)

        await closeSession()
      })
    },
    60_000,
  )

  test.skipIf(settings.budget !== "embedded")(
    "B4: the same frame in embedded mode, the app's own store already holding the trace",
    async () => {
      await inOrder(Array.range(1, runs), async (sample) => {
        const scope = Scope.makeUnsafe()

        const context = await runScoped(
          Effect.gen(function* () {
            const built = yield* embeddedListening
            const tree = SpanStore.use((spans) => spans.tree).pipe(Effect.provideContext(built))

            yield* spawned(largeTrace)
            yield* until(tree, (current) => SpanTree.spanCounts(current).reported === 10_011)

            return built
          }),
          scope,
        )

        const { rootMillis, frameMillis } = await attachedFrame(Layer.succeedContext(context), scope)

        report({ budget: "B4", sample, rootMillis, frameMillis })
      })
    },
    300_000,
  )

  test.skipIf(!Array.contains(["live", "live-profile", "live-embedded", "live-steady"], settings.budget))(
    "B2: from a span ending in the debuggee to the remote frame that shows it, during the large trace's ingest",
    async () => {
      const latencies = Ref.makeUnsafe<ReadonlyArray<number>>([])

      await inOrder(Array.range(1, runs), async (sample) => {
        const scope = Scope.makeUnsafe()
        const fetched = Ref.makeUnsafe<ReadonlyArray<Fetched>>([])
        const ended = Ref.makeUnsafe<ReadonlyMap<number, number>>(new Map())

        const layer =
          settings.budget === "live-embedded"
            ? Layer.succeedContext(await runScoped(embeddedListening, scope))
            : await runScoped(resetSpans, scope).then(() => remoteApp(fetched))

        if (settings.budget === "live-steady") {
          await runScoped(largeTraceHeld, scope)
        }

        const { setup } = await mountSession(layer, { ...size, scope })

        await press(setup, "]")

        await runScoped(
          Effect.gen(function* () {
            const markers = yield* spawned(markerProgram, {
              DEVTOOLS_URL: devtoolsUrl,
              MARKERS: "60",
              SPACING_MILLIS: "50",
            })

            yield* markers.stdout.pipe(
              Stream.decodeText(),
              Stream.splitLines,
              Stream.mapEffect((line) => Schema.decodeEffect(Marker)(line)),
              Stream.runForEach(({ marker, endedAt }) =>
                Ref.update(ended, (map) => new Map([...map, [marker, endedAt]])),
              ),
              Effect.ignore,
              Effect.forkScoped,
            )

            if (settings.budget !== "live-steady") {
              yield* spawned(largeTrace)
            }
          }),
          scope,
        )

        const inSession = Ref.makeUnsafe<ReadonlyMap<number, number>>(new Map())

        if (settings.budget === "live-profile") {
          await runScoped(
            newestRootNames.pipe(
              Effect.flatMap((names) =>
                Clock.currentTimeMillis.pipe(
                  Effect.flatMap((at) => Ref.update(inSession, (map) => markersSeen(Array.join(names, " "), at, map))),
                ),
              ),
              Effect.repeat(Schedule.spaced(Duration.millis(10))),
              Effect.forkScoped,
            ),
            scope,
          )
        }

        const start = now()
        const seenAt = Ref.makeUnsafe<ReadonlyMap<number, number>>(new Map())

        await stepWhile(
          () => now() - start < 8000,
          async () => {
            Ref.update(seenAt, (seen) =>
              markersSeen(setup.captureCharFrame(), Effect.runSync(Clock.currentTimeMillis), seen),
            ).pipe(Effect.runSync)

            await nextFrame(setup)
          },
        )

        const seen = Ref.getUnsafe(seenAt)

        await closeSession()

        const sampled = Array.getSomes(
          Array.map(Array.fromIterable(Ref.getUnsafe(ended)), ([marker, endedAt]) =>
            Option.map(Option.fromUndefinedOr(seen.get(marker)), (shownAt) => shownAt - endedAt),
          ),
        )

        Ref.update(latencies, Array.appendAll(sampled)).pipe(Effect.runSync)

        report({ budget: "B2", sample, latencies: sampled })

        if (settings.budget === "live-profile") {
          const reached = Array.getSomes(
            Array.map(Array.fromIterable(Ref.getUnsafe(ended)), ([marker, endedAt]) =>
              Option.map(Option.fromUndefinedOr(Ref.getUnsafe(inSession).get(marker)), (at) => at - endedAt),
            ),
          )

          report({ budget: "B2-profile", sample, sessionLatencies: reached })
        }

        report({
          budget: "B2",
          sample,
          markers: sampled.length,
          median: percentile(sampled, 0.5),
          p95: percentile(sampled, 0.95),
          maxTreeBytes: percentile(treeFetchesOf(Ref.getUnsafe(fetched)), 1),
          treeFetches: treeFetchesOf(Ref.getUnsafe(fetched)).length,
        })
      })

      const all = Ref.getUnsafe(latencies)

      report({
        budget: "B2",
        sample: "all",
        markers: all.length,
        median: percentile(all, 0.5),
        p95: percentile(all, 0.95),
      })
    },
    300_000,
  )

  test.skipIf(settings.budget !== "idle")(
    "B3: with nothing changing for 30 s the remote TUI fetches no span tree and the session stays under 5% CPU",
    async () => {
      await inOrder(Array.range(1, runs), async (sample) => {
        const scope = Scope.makeUnsafe()
        const fetched = Ref.makeUnsafe<ReadonlyArray<Fetched>>([])
        const { setup } = await mountSession(remoteApp(fetched), { ...size, scope })

        await press(setup, "]")
        await frameWhere(setup, (frame) => frame.includes("large.root"))
        await runScoped(Effect.sleep(Duration.seconds(3)), scope)

        const before = Ref.getUnsafe(fetched).length
        const ticksBefore = await runScoped(cpuTicks(settings.sessionPid), scope)

        await runScoped(Effect.sleep(Duration.seconds(30)), scope)

        const ticksAfter = await runScoped(cpuTicks(settings.sessionPid), scope)
        const during = Array.drop(Ref.getUnsafe(fetched), before)

        await closeSession()

        report({
          budget: "B3",
          sample,
          treeFetches: treeFetchesOf(during).length,
          requests: during.length,
          sessionCpuPercent: (ticksAfter - ticksBefore) / 30,
        })
      })
    },
    600_000,
  )

  test.skipIf(settings.budget !== "cap")(
    "B5: HTTP body bytes of one spans.changed invalidation at the 500-root cap",
    async () => {
      await inOrder(Array.range(1, runs), async (sample) => {
        const scope = Scope.makeUnsafe()
        const fetched = Ref.makeUnsafe<ReadonlyArray<Fetched>>([])

        await runScoped(
          Effect.gen(function* () {
            yield* resetSpans
            yield* largeTraceHeld
            yield* spawned(markerProgram, { DEVTOOLS_URL: devtoolsUrl, MARKERS: "499", SPACING_MILLIS: "1" })
            yield* until(spansMeta, ({ meta }) => meta.total === SpanTree.maxRetainedRoots)
          }),
          scope,
        )

        const { setup } = await mountSession(remoteApp(fetched), { ...size, scope })

        await press(setup, "]")

        const before = Ref.getUnsafe(fetched).length

        await runScoped(
          spawned(markerProgram, { DEVTOOLS_URL: devtoolsUrl, MARKERS: "20", SPACING_MILLIS: "300" }).pipe(
            Effect.andThen(Effect.sleep(Duration.seconds(8))),
          ),
          scope,
        )

        const invalidations = treeFetchesOf(Array.drop(Ref.getUnsafe(fetched), before))

        await closeSession()

        report({
          budget: "B5",
          sample,
          invalidations: invalidations.length,
          maxBytes: percentile(invalidations, 1),
          medianBytes: percentile(invalidations, 0.5),
          bytes: invalidations,
        })
      })
    },
    600_000,
  )
})
