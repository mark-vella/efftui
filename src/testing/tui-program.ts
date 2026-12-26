import * as Config from "effect/Config"
import * as Data from "effect/Data"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as Logger from "effect/Logger"
import * as Option from "effect/Option"
import * as Schedule from "effect/Schedule"
import * as Stream from "effect/Stream"

import { BunFileSystem } from "@effect/platform-bun"
import { runTui } from "@efftui/app/run-tui.ts"
import { Editor } from "@efftui/editor/Editor.ts"
import { RemoteSession } from "@efftui/remote/RemoteSession.ts"
import { RemoteSessionIncompatible } from "@efftui/remote/errors.ts"
import { SessionWrites } from "@efftui/session/SessionWrites.ts"
import { SessionRevision } from "@efftui/session/writes.ts"
import { Terminal } from "@efftui/terminal/Terminal.ts"
import { OmarchyTheme } from "@efftui/theme/OmarchyTheme.ts"
import type { OmarchyCurrent } from "@efftui/theme/OmarchyTheme.ts"
import { builtInThemes } from "@efftui/theme/catalog.ts"
import { SpanStore } from "@efftui/tracer/SpanStore.ts"
import * as TracerFixtures from "@efftui/tracer/fixtures.ts"

import { appConfigTestLayer, appLayerWith } from "./app-layer.ts"
import { remoteOverSession } from "./remote-session.ts"

/*
 * The TUI in this process's terminal, with an export and an editor that last until the test has written
 * `<name>-may-end` in `$TUI_PROGRAM_DIRECTORY`, also when they are interrupted. They write `<name>-started`,
 * `<name>-interrupted` and `<name>-ended` there. Once the test has written `theme-may-end`, the theme has a colour that
 * cannot be read, which crashes the shell. Once it has written `compatible-may-end`, the session is incompatible.
 */

const located = TracerFixtures.span({
  spanId: "request",
  name: "request",
  attributes: `[["@effect/devtools/trace","handler (/srv/app/src/orders.ts:42:7)"]]`,
})

const allowed = Effect.fnUntraced(
  function* (directory: string, name: string) {
    const fs = yield* FileSystem.FileSystem

    yield* fs
      .exists(`${directory}/${name}-may-end`)
      .pipe(Effect.repeat({ schedule: Schedule.spaced(Duration.millis(10)), until: (exists) => exists }))
  },
  Effect.orDie,
  Effect.provide(BunFileSystem.layer),
)

const workIn = (directory: string) =>
  Effect.fnUntraced(
    function* (name: string) {
      const fs = yield* FileSystem.FileSystem
      const reached = (step: string) => fs.writeFileString(`${directory}/${name}-${step}`, "")
      const mayEnd = allowed(directory, name)

      yield* reached("started")
      yield* mayEnd.pipe(
        Effect.onInterrupt(() => reached("interrupted").pipe(Effect.andThen(mayEnd), Effect.orDie)),
        Effect.ensuring(reached("ended").pipe(Effect.orDie)),
      )
    },
    Effect.orDie,
    Effect.provide(BunFileSystem.layer),
  )

type Work = ReturnType<typeof workIn>

const slowExport = (work: Work) =>
  Layer.effect(
    SessionWrites,
    SessionWrites.useSync((writes) =>
      SessionWrites.of({
        ...writes,
        exportSession: Effect.fn("SessionWrites.exportSession")(() =>
          work("export").pipe(
            Effect.as({ result: { file: "/late.json", spans: 1, metrics: 1 }, revision: SessionRevision.make(1) }),
          ),
        ),
      }),
    ),
  )

const slowEditor = (work: Work) =>
  Layer.effect(
    Editor,
    Terminal.useSync((terminal) =>
      Editor.of({ open: Effect.fn("Editor.open")(() => terminal.handOver(work("editor")).pipe(Effect.as("vim"))) }),
    ),
  )

const { background, ...readableColors } = builtInThemes.nord.palette

const readableTheme: OmarchyCurrent = { title: "Nord", palette: { background, ...readableColors } }

/** Its background is no field of its own, so comparing it with another palette does not read it. */
class UnreadablePalette extends Data.Class<typeof readableColors> {
  get background(): typeof background {
    throw new Error("the background broke")
  }
}

const unreadableTheme: OmarchyCurrent = { title: "Unreadable", palette: new UnreadablePalette(readableColors) }

const breakingTheme = (directory: string) =>
  Layer.succeed(
    OmarchyTheme,
    OmarchyTheme.of({
      current: Stream.concat(
        Stream.make(Option.some(readableTheme)),
        allowed(directory, "theme").pipe(Effect.as(Option.some(unreadableTheme)), Stream.fromEffect),
      ),
    }),
  )

const incompatible = RemoteSessionIncompatible.make({
  apiUrl: "http://127.0.0.1:34437",
  sessionVersion: "9.0.0",
  clientVersion: "0.1.0",
})

const sessionTurnsIncompatible = (directory: string) =>
  Layer.effect(
    RemoteSession,
    RemoteSession.useSync((remote) =>
      RemoteSession.of({
        ...remote,
        incompatible: allowed(directory, "compatible").pipe(Effect.andThen(incompatible)),
      }),
    ),
  ).pipe(Layer.provide(remoteOverSession({ server: { port: 0 } })), Layer.provide(Logger.layer([])), Layer.orDie)

const onOmarchy = appConfigTestLayer({ server: { port: 0 }, theme: "omarchy" })

const oneSpan = Layer.effectDiscard(SpanStore.use((store) => store.ingest(TracerFixtures.reported(located))))

runTui((terminal) =>
  Config.String("TUI_PROGRAM_DIRECTORY").pipe(
    Effect.orDie,
    Effect.map((directory) => {
      const work = workIn(directory)

      return Layer.mergeAll(
        oneSpan,
        breakingTheme(directory),
        sessionTurnsIncompatible(directory),
        slowExport(work),
        slowEditor(work).pipe(Layer.provide(terminal)),
      ).pipe(Layer.provideMerge(appLayerWith(onOmarchy, terminal)))
    }),
    Layer.unwrap,
  ),
)
