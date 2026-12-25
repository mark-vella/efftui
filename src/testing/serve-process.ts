import * as Array from "effect/Array"
import * as Config from "effect/Config"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as FileSystem from "effect/FileSystem"
import * as Function from "effect/Function"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Path from "effect/Path"
import * as Redacted from "effect/Redacted"
import * as Schedule from "effect/Schedule"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import * as String from "effect/String"
import * as HttpApiClient from "effect/http-api/HttpApiClient"
import * as HttpApiMiddleware from "effect/http-api/HttpApiMiddleware"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as ChildProcess from "effect/process/ChildProcess"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"

import { Api, Authorization } from "@efftui/server/Api.ts"
import { Username } from "@efftui/server/auth.ts"
import { SessionRecord } from "@efftui/server/record.ts"

const decodeRecord = Schema.decodeUnknownEffect(Schema.fromJsonString(SessionRecord))

const sourceRoot = new URL("../", import.meta.url)

/** `bun src/index.ts`, the efftui command line run from source. */
export const efftuiFromSource = [process.execPath, new URL("index.ts", sourceRoot).pathname]

const stockClientProgram = new URL("server/fixtures/stock-client-program.ts", sourceRoot).pathname

/** A fresh directory standing in for `HOME`, removed with the test's scope. */
export const throwawayHome = FileSystem.FileSystem.use((fs) => fs.makeTempDirectoryScoped({ prefix: "efftui-serve-" }))

/** Only `HOME`, `XDG_CONFIG_HOME` and `XDG_STATE_HOME` under `home`, and `PATH`. */
export const environmentIn = Effect.fnUntraced(function* (home: string) {
  const path = yield* Config.String("PATH").pipe(Config.withDefault(""))

  return { HOME: home, XDG_CONFIG_HOME: `${home}/config`, XDG_STATE_HOME: `${home}/state`, PATH: path }
})

export const stateFile = (home: string, ...segments: ReadonlyArray<string>) =>
  Array.join([home, "state", "efftui", ...segments], "/")

export const recordFile: {
  (port: number): (home: string) => string
  (home: string, port: number): string
} = Function.dual(2, (home: string, port: number) => stateFile(home, "sessions", `${port}.json`))

const collected = (output: Stream.Stream<Uint8Array, unknown>) =>
  output.pipe(
    Stream.decodeText(),
    Stream.mkString,
    Effect.tapCause((cause) => Effect.logDebug("Could not read the output of the process", cause)),
    Effect.orElseSucceed(() => ""),
    Effect.forkScoped,
  )

/**
 * Starts `efftui serve` with `args` from `efftui` (by default from source), with stdin closed and only `environment`.
 * The process is stopped when the scope closes. `printed` waits for it to exit and returns what it wrote.
 */
export const startServe = Effect.fnUntraced(function* (
  environment: Record<string, string>,
  args: ReadonlyArray<string>,
  efftui: ReadonlyArray<string> = efftuiFromSource,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const [command = process.execPath, ...prefix] = efftui

  const handle = yield* spawner.spawn(
    ChildProcess.make(command, [...prefix, "serve", ...args], {
      env: environment,
      extendEnv: false,
      stdin: "ignore",
      forceKillAfter: "5 seconds",
    }),
  )

  const stdout = yield* collected(handle.stdout)
  const stderr = yield* collected(handle.stderr)

  const printed = Effect.all({ stdout: Fiber.join(stdout), stderr: Fiber.join(stderr) }, { concurrency: 1 })

  return { handle, printed }
})

/** The session record for `port` under `home`, once it is there, waiting up to 10 s. */
export const awaitRecord = Effect.fnUntraced(function* (home: string, port: number) {
  const fs = yield* FileSystem.FileSystem

  return yield* fs
    .readFileString(recordFile(home, port))
    .pipe(
      Effect.flatMap(decodeRecord),
      Effect.retry(Schedule.spaced(Duration.millis(25))),
      Effect.timeout(Duration.seconds(10)),
      Effect.orDie,
    )
})

/** The typed session API client of the session `record` describes. */
export const clientOf = (record: SessionRecord) =>
  HttpApiClient.make(Api, { baseUrl: record.apiUrl }).pipe(
    Effect.provide([
      HttpApiMiddleware.layerClient(Authorization, (options) =>
        options.next(HttpClientRequest.basicAuth(options.request, Username, Redacted.value(record.password))),
      ),
      FetchHttpClient.layer,
    ]),
  )

/**
 * Starts a stock Effect program with `DevTools.layer` connected to `ws://localhost:<port>`. It ends a span named
 * `fixture.request`, sets the counter `fixture.requests` to 3, then runs until the scope closes.
 */
export const startStockClient = Effect.fnUntraced(function* (port: number) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

  return yield* spawner.spawn(
    ChildProcess.make(process.execPath, [stockClientProgram, `ws://localhost:${port}`], {
      stdin: "pipe",
      stdout: "ignore",
      stderr: "ignore",
      forceKillAfter: "5 seconds",
    }),
  )
})

/** Runs `effect` every 50 ms until its value is `Some`, for up to `within` (default 10 s). */
export const eventually: {
  (within?: Duration.Duration): <A, E, R>(effect: Effect.Effect<Option.Option<A>, E, R>) => Effect.Effect<A, never, R>
  <A, E, R>(effect: Effect.Effect<Option.Option<A>, E, R>, within?: Duration.Duration): Effect.Effect<A, never, R>
} = Function.dual(
  (args) => Effect.isEffect(args[0]),
  <A, E, R>(effect: Effect.Effect<Option.Option<A>, E, R>, within = Duration.seconds(10)) =>
    effect.pipe(
      Effect.repeat({ schedule: Schedule.spaced(Duration.millis(50)), until: Option.isSome }),
      Effect.flatMap(Effect.fromOption),
      Effect.timeout(within),
      Effect.orDie,
    ),
)

/** The info of the session `record` describes, once its DevTools listener is listening, waiting up to 10 s. */
export const awaitListening = (record: SessionRecord) =>
  clientOf(record).pipe(Effect.flatMap((client) => eventually(client.session.info().pipe(Effect.option))))

const lsofNames = Effect.fnUntraced(function* (args: ReadonlyArray<string>) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

  return yield* spawner
    .lines(ChildProcess.make("lsof", ["-nP", ...args, "-Fn"], { forceKillAfter: "5 seconds" }))
    .pipe(Effect.map(Function.flow(Array.filter(String.startsWith("n")), Array.map(String.slice(1)))))
})

const portOf = (address: string) => Number(String.split(address, ":").at(-1))

const ssListening = Effect.fnUntraced(function* (pid: number) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

  return yield* spawner.string(ChildProcess.make("ss", ["-Hltnp"], { forceKillAfter: "5 seconds" })).pipe(
    Effect.map(
      Function.flow(
        String.split("\n"),
        Array.filter(String.includes(`pid=${pid},`)),
        Array.map((line) => portOf(String.split(line.trim(), /\s+/)[3] ?? "")),
      ),
    ),
  )
})

const procFiles = Effect.fnUntraced(function* (pid: number) {
  const fs = yield* FileSystem.FileSystem

  const descriptors = yield* fs.readDirectory(`/proc/${pid}/fd`)

  return yield* Effect.forEach(descriptors, (fd) => fs.readLink(`/proc/${pid}/fd/${fd}`).pipe(Effect.option), {
    concurrency: 1,
  }).pipe(Effect.map(Array.getSomes))
})

const unsupported = (probe: string) => (platform: string) => Effect.die(`${probe} has no probe for ${platform}`)

/** The TCP ports process `pid` listens on, one per listening socket, read from `ss` on Linux and `lsof` on macOS. */
export const listeningPorts = (pid: number) =>
  Match.value(process.platform).pipe(
    Match.when("linux", () => ssListening(pid)),
    Match.when("darwin", () =>
      lsofNames(["-a", "-p", `${pid}`, "-iTCP", "-sTCP:LISTEN"]).pipe(Effect.map(Array.map(portOf))),
    ),
    Match.orElse(unsupported("listeningPorts")),
    Effect.map((ports) => Array.sort(ports, Order.Number)),
  )

/**
 * The real paths of the files process `pid` holds open, read from `/proc/<pid>/fd` on Linux and `lsof` on macOS.
 * Compare them with a path resolved by `realPath`.
 */
export const openFiles = (pid: number) =>
  Match.value(process.platform).pipe(
    Match.when("linux", () => procFiles(pid)),
    Match.when("darwin", () => lsofNames(["-p", `${pid}`])),
    Match.orElse(unsupported("openFiles")),
  )

/** The files directly inside `directory`, by name, or none when it does not exist. */
export const filesIn = Effect.fnUntraced(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  return yield* fs.readDirectory(directory).pipe(
    Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed([])),
    Effect.map(
      Function.flow(
        Array.map((name) => path.join(directory, name)),
        (files) => Array.sort(files, Order.String),
      ),
    ),
  )
})
