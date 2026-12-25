import * as Config from "effect/Config"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as Schedule from "effect/Schedule"

import { BunFileSystem } from "@effect/platform-bun"
import { runTui } from "@efftui/app/run-tui.ts"
import { Editor } from "@efftui/editor/Editor.ts"
import { SessionWrites } from "@efftui/session/SessionWrites.ts"
import { SessionRevision } from "@efftui/session/writes.ts"
import { Terminal } from "@efftui/terminal/Terminal.ts"
import { SpanStore } from "@efftui/tracer/SpanStore.ts"
import * as TracerFixtures from "@efftui/tracer/fixtures.ts"

import { appLayerOn } from "./app-layer.ts"

/*
 * The TUI in this process's terminal, with an export and an editor that last until the test has written
 * `<name>-may-end` in `$TUI_PROGRAM_DIRECTORY`, also when they are interrupted. They write `<name>-started`,
 * `<name>-interrupted` and `<name>-ended` there.
 */

const located = TracerFixtures.span({
  spanId: "request",
  name: "request",
  attributes: `[["@effect/devtools/trace","handler (/srv/app/src/orders.ts:42:7)"]]`,
})

const workIn = (directory: string) =>
  Effect.fnUntraced(
    function* (name: string) {
      const fs = yield* FileSystem.FileSystem
      const reached = (step: string) => fs.writeFileString(`${directory}/${name}-${step}`, "")

      const mayEnd = fs
        .exists(`${directory}/${name}-may-end`)
        .pipe(Effect.repeat({ schedule: Schedule.spaced(Duration.millis(10)), until: (exists) => exists }))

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

const oneSpan = Layer.effectDiscard(SpanStore.use((store) => store.ingest(TracerFixtures.reported(located))))

runTui((terminal) =>
  Config.String("TUI_PROGRAM_DIRECTORY").pipe(
    Effect.orDie,
    Effect.map((directory) => {
      const work = workIn(directory)

      return Layer.mergeAll(oneSpan, slowExport(work), slowEditor(work).pipe(Layer.provide(terminal))).pipe(
        Layer.provideMerge(appLayerOn(0, terminal)),
      )
    }),
    Layer.unwrap,
  ),
)
