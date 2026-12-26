import * as Array from "effect/Array"
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Path from "effect/Path"
import * as Ref from "effect/Ref"
import * as Schedule from "effect/Schedule"
import * as Schema from "effect/Schema"
import type * as Scope from "effect/Scope"
import * as String from "effect/String"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as ChildProcess from "effect/process/ChildProcess"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"

import * as InspectorClient from "@efftui/debugger/InspectorClient.ts"
import { jsonLiteral } from "@efftui/debugger/json-literal.ts"

import { BrowserFailed } from "./error.ts"

export type ChromiumPage = {
  /** Loads `html` as a page and returns a PNG of its `.frame` element at twice the CSS pixel size. */
  readonly screenshot: (html: string) => Effect.Effect<Uint8Array, BrowserFailed>
}

const Targets = Schema.Array(Schema.Struct({ type: Schema.String, webSocketDebuggerUrl: Schema.String }))

const Box = Schema.Struct({ x: Schema.Finite, y: Schema.Finite, width: Schema.Finite, height: Schema.Finite })

const Evaluated = Schema.Struct({ result: Schema.Struct({ value: Box }) })

const Screenshot = Schema.Struct({ data: Schema.Uint8ArrayFromBase64 })

const Ready = Schema.Struct({ result: Schema.Struct({ value: Schema.Boolean }) })

const Ignored = Schema.Unknown

const isLoaded = (url: string) => `location.href === ${jsonLiteral(url)} && document.readyState === "complete"`

const frameBox = String.stripMargin(`
  |document.fonts.ready.then(() => {
  |  const { x, y, width, height } = document.querySelector(".frame").getBoundingClientRect()
  |  return { x, y, width, height }
  |})
`)

const flags = (profile: string) => [
  "--headless=new",
  `--user-data-dir=${profile}`,
  "--no-first-run",
  "--disable-gpu",
  "--hide-scrollbars",
  "--remote-debugging-port=0",
  "about:blank",
]

const failedTo = (step: string) => (cause: unknown) => BrowserFailed.make({ step, cause })

/** One headless Chromium, driven over the DevTools protocol, so every frame is shot by the same warm browser. */
export class Chromium extends Context.Service<
  Chromium,
  { readonly open: Effect.Effect<ChromiumPage, BrowserFailed, Scope.Scope> }
>()("@markvella/efftui/readme/Chromium") {}

export const chromiumLayer = Layer.effect(
  Chromium,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const http = yield* HttpClient.HttpClient
    const inspector = yield* InspectorClient.InspectorClient

    const debuggingPort = Effect.fn("Chromium.debuggingPort")(function* (profile: string) {
      const activePort = yield* fs
        .readFileString(path.join(profile, "DevToolsActivePort"))
        .pipe(Effect.retry({ schedule: Schedule.spaced("100 millis"), times: 150 }), Effect.mapError(failedTo("start")))

      return Function.pipe(
        activePort,
        String.split("\n"),
        Array.head,
        Option.getOrElse(() => ""),
      )
    })

    const pageUrl = Effect.fn("Chromium.pageUrl")(function* (port: string) {
      const targets = yield* http
        .get(`http://127.0.0.1:${port}/json`)
        .pipe(
          Effect.flatMap(HttpClientResponse.filterStatusOk),
          Effect.flatMap(HttpClientResponse.schemaBodyJson(Targets)),
          Effect.mapError(failedTo("list its pages")),
        )

      const page = yield* Function.pipe(
        targets,
        Array.findFirst((target) => target.type === "page"),
        Effect.fromOption,
        Effect.mapError(failedTo("find its page")),
      )

      return yield* Function.pipe(
        page.webSocketDebuggerUrl,
        Schema.decodeEffect(InspectorClient.InspectorUrl),
        Effect.mapError(failedTo("open a page")),
      )
    })

    const open = Effect.gen(function* () {
      const profile = yield* fs
        .makeTempDirectoryScoped({ prefix: "efftui-chromium-" })
        .pipe(Effect.mapError(failedTo("create its profile")))

      yield* spawner
        .spawn(
          ChildProcess.make("chromium", flags(profile), {
            stdin: "ignore",
            stdout: "ignore",
            stderr: "ignore",
            forceKillAfter: "5 seconds",
          }),
        )
        .pipe(Effect.mapError(failedTo("start")))

      const port = yield* debuggingPort(profile)
      const url = yield* pageUrl(port)
      const page = yield* inspector.connect(url).pipe(Effect.mapError(failedTo("connect")))

      const send = <A>(method: string, params: Schema.JsonObject, result: Schema.Decoder<A>) =>
        page.send(method, params, result).pipe(Effect.mapError(failedTo(method)))

      yield* send("Page.enable", {}, Ignored)
      yield* send(
        "Emulation.setDeviceMetricsOverride",
        { width: 1400, height: 900, deviceScaleFactor: 2, mobile: false },
        Ignored,
      )

      const pages = yield* fs
        .makeTempDirectoryScoped({ prefix: "efftui-pages-" })
        .pipe(Effect.mapError(failedTo("create a page directory")))

      const pageFile = path.join(pages, "frame.html")
      const pageFileUrl = yield* path.toFileUrl(pageFile).pipe(Effect.mapError(failedTo("address its page")))
      const shots = yield* Ref.make(0)

      const loaded = (target: string) =>
        send("Runtime.evaluate", { expression: isLoaded(target), returnByValue: true }, Ready).pipe(
          Effect.map((reply) => reply.result.value),
          Effect.tapError((error) => Effect.logDebug("Chromium could not say whether its page has loaded", error)),
          Effect.orElseSucceed(() => false),
          Effect.repeat({ until: (ready) => ready, schedule: Schedule.spaced(Duration.millis(5)) }),
          Effect.timeoutOrElse({
            duration: Duration.seconds(10),
            orElse: () => Effect.fail(BrowserFailed.make({ step: "load a page", cause: target })),
          }),
        )

      const screenshot = Effect.fn("Chromium.screenshot")(function* (html: string) {
        const shot = yield* Ref.getAndUpdate(shots, (n) => n + 1)
        const shotUrl = `${pageFileUrl.href}?shot=${shot}`

        yield* fs.writeFileString(pageFile, html).pipe(Effect.mapError(failedTo("write a page")))
        yield* send("Page.navigate", { url: shotUrl }, Ignored)
        yield* loaded(shotUrl)

        const { result } = yield* send(
          "Runtime.evaluate",
          { expression: frameBox, awaitPromise: true, returnByValue: true },
          Evaluated,
        )

        const { data } = yield* send(
          "Page.captureScreenshot",
          { format: "png", clip: { ...result.value, scale: 1 } },
          Screenshot,
        )

        return data
      })

      return { screenshot } satisfies ChromiumPage
    }).pipe(Effect.withSpan("Chromium.open"))

    return Chromium.of({ open })
  }),
).pipe(Layer.provide(InspectorClient.inspectorClientLayer))
