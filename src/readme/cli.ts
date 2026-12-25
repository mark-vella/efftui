import * as Array from "effect/Array"
import * as Console from "effect/Console"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as Path from "effect/Path"
import * as Command from "effect/cli/Command"
import * as Flag from "effect/cli/Flag"
import * as FetchHttpClient from "effect/http/FetchHttpClient"

import { BunServices } from "@effect/platform-bun"

import { chromiumLayer } from "./Chromium.ts"
import { Readme, readmeLayer } from "./Readme.ts"

/** The README images of the checkout in the working directory, drawn with the Bun platform services. */
export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const path = yield* Path.Path

    return readmeLayer(path.resolve(".")).pipe(Layer.provide(chromiumLayer), Layer.provide(FetchHttpClient.layer))
  }),
).pipe(Layer.provideMerge(BunServices.layer))

const port = Flag.Int("port").pipe(
  Flag.withDescription("The app's DevTools server port; the debuggee's inspector takes the next one"),
  Flag.withDefault(34_581),
)

const report = Effect.fn("Readme.report")(function* (files: ReadonlyArray<string>) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  yield* Effect.forEach(
    files,
    Effect.fnUntraced(function* (file) {
      const info = yield* fs.stat(file)

      yield* Console.log(`${path.relative(".", file)}  ${info.size} bytes`)
    }),
    { concurrency: 1, discard: true },
  )
})

const wordmark = Effect.gen(function* () {
  const readme = yield* Readme

  const files = yield* readme.wordmark

  yield* report(files)
})

const hero = Effect.fn(function* (input: { readonly port: number }) {
  const readme = yield* Readme

  const gif = yield* readme.hero(input.port)

  yield* report(Array.of(gif))
})

const themes = Effect.fn(function* (input: { readonly port: number }) {
  const readme = yield* Readme

  const stills = yield* readme.themes(input.port)

  yield* report(stills)
})

const wordmarkCommand = Command.make("wordmark", {}, () => wordmark).pipe(
  Command.withDescription("Draw docs/assets/wordmark-dark.svg and docs/assets/wordmark-light.svg"),
)

const heroCommand = Command.make("hero", { port }, hero).pipe(
  Command.withDescription("Record the app touring the demo programs into docs/assets/hero.gif"),
)

const themesCommand = Command.make("themes", { port }, themes).pipe(
  Command.withDescription("Draw one still per built-in theme into docs/assets/themes/<id>.png"),
)

const allCommand = Command.make(
  "all",
  { port },
  Effect.fn(function* (input) {
    yield* wordmark
    yield* hero(input)
    yield* themes(input)
  }),
).pipe(Command.withDescription("Draw the wordmark, the hero and the theme stills"))

export const readme = Command.make("readme").pipe(
  Command.withDescription("Draw the README's images from the real app"),
  Command.withSubcommands([wordmarkCommand, heroCommand, themesCommand, allCommand]),
)
