import * as Array from "effect/Array"
import * as Clock from "effect/Clock"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import * as String from "effect/String"

import { builtInThemes } from "@efftui/theme/catalog.ts"
import type { BuiltInThemeId } from "@efftui/theme/catalog.ts"
import { filtering, themeEntries } from "@efftui/theme/picker.ts"
import type { CapturedFrame } from "@opentui/core"

import type { Stage } from "./Stage.ts"
import { ThemeNotShown } from "./error.ts"
import { frameBackground, frameText } from "./frame-page.ts"

export type Shot = { readonly frame: CapturedFrame; readonly millis: number }

const tick = 200

const typingPause = 90

/** Starts the DevTools server and waits for the showcase app to connect to it. */
const withShowcase = Effect.fnUntraced(function* (stage: Stage) {
  yield* stage.until("? help")
  yield* stage.leader("s", "s")
  yield* stage.until(`${stage.port}`)

  return yield* stage.showcase
})

/**
 * The README hero: a scripted tour of the Tracer views in Catppuccin, Metrics in Gruvbox and the debugger, paused in
 * the demo debuggee, in GitHub Light. Each shot is held for its `millis` in the recording; a hold takes a shot every
 * `tick` of real time, so live views keep moving.
 */
export const heroTour = Effect.fn("Readme.heroTour")(function* (stage: Stage) {
  const shots = yield* Ref.make<ReadonlyArray<Shot>>([])

  const snap = (millis: number) =>
    stage.capture.pipe(Effect.flatMap((frame) => Ref.update(shots, Array.append({ frame, millis }))))

  const pacedSnap = Effect.gen(function* () {
    const start = yield* Clock.currentTimeMillis

    yield* snap(tick)

    const end = yield* Clock.currentTimeMillis

    yield* Effect.sleep(Duration.millis(Math.max(0, tick - (end - start))))
  })

  const hold = (millis: number) => Effect.repeat(pacedSnap, { times: Math.ceil(millis / tick) - 1 })

  const step = <E>(millis: number, action: Effect.Effect<void, E>) => action.pipe(Effect.andThen(hold(millis)))

  const typed = (text: string) =>
    Effect.forEach(String.split(text, ""), (char) => stage.key(char).pipe(Effect.andThen(snap(typingPause))), {
      concurrency: 1,
      discard: true,
    })

  yield* withShowcase(stage)
  yield* stage.debuggee
  yield* stage.until("showcase")

  yield* stage.leader("p", "t")
  yield* Effect.sleep(Duration.seconds(6))

  yield* hold(1200)
  yield* step(400, stage.keys("j"))
  yield* step(600, stage.keys("l"))
  yield* step(400, stage.keys("j"))
  yield* step(400, stage.keys("j"))
  yield* step(1400, stage.keys("v"))
  yield* step(1600, stage.keys("v"))
  yield* step(600, stage.keys("v"))
  yield* step(300, stage.keys("f"))
  yield* step(600, stage.keys("l"))
  yield* step(400, stage.keys("j"))
  yield* step(400, stage.keys("j"))
  yield* step(1200, stage.keys("j"))
  yield* step(2200, stage.keys("v"))

  yield* step(400, stage.leader("t"))
  yield* typed("gruv")
  yield* step(500, stage.enter)
  yield* step(1200, stage.leader("p", "m"))
  yield* step(500, stage.keys("j"))
  yield* step(500, stage.keys("j"))
  yield* step(2600, stage.keys("v"))

  yield* step(400, stage.leader("t"))
  yield* typed("github-l")
  yield* step(500, stage.enter)

  yield* stage.leader("d", "a")
  yield* stage.paste(`ws://127.0.0.1:${stage.inspectPort}/demo`)
  yield* stage.enter
  yield* stage.until("debug paused", Duration.seconds(20))

  yield* step(1800, stage.leader("p", "x"))
  yield* step(1800, stage.leader("p", "s"))
  yield* step(2400, stage.leader("p", "f"))

  return yield* Ref.get(shots)
})

/**
 * The scene every theme still shows: the Tracer's Waterfall, no longer following, with a trace expanded and a row
 * selected. The showcase app is stopped once the scene is set, so every still shows the same spans. Returns the
 * scene's text.
 */
export const themeScene = Effect.fn("Readme.themeScene")(function* (stage: Stage) {
  const showcase = yield* withShowcase(stage)

  yield* stage.until("showcase")
  yield* stage.leader("p", "e")
  yield* Effect.sleep(Duration.seconds(6))
  yield* stage.keys("f", "l", "j", "j", "l", "j")
  yield* showcase.kill().pipe(Effect.orDie)
  yield* Effect.sleep(Duration.seconds(1))

  return yield* stage.capture.pipe(Effect.map(frameText))
})

const pickerTitle = " Themes "

/**
 * Picks `theme` by typing its id into the theme picker, then draws a frame with the picker closed, checking that it
 * is painted in `theme` and still shows `scene`.
 */
export const themeStill = Effect.fn("Readme.themeStill")(function* (
  stage: Stage,
  scene: string,
  theme: BuiltInThemeId,
) {
  const maybePicked = filtering(themeEntries(Option.none()), theme, theme).highlighted

  if (!Option.contains(maybePicked, theme)) {
    return yield* ThemeNotShown.make({
      theme,
      detail: `typing "${theme}" highlights ${Option.getOrElse(maybePicked, () => "nothing")}`,
    })
  }

  yield* stage.leader("t")
  yield* stage.until(pickerTitle)
  yield* stage.keys(...String.split(theme, ""))
  yield* stage.enter
  yield* stage.untilGone(pickerTitle)

  const expected = builtInThemes[theme].palette.background

  return yield* stage.capture.pipe(
    Effect.filterOrFail(
      (frame) => frameBackground(frame) === expected,
      (frame) => ThemeNotShown.make({ theme, detail: `the background is ${frameBackground(frame)}, not ${expected}` }),
    ),
    Effect.filterOrFail(
      (frame) => frameText(frame) === scene,
      (frame) => ThemeNotShown.make({ theme, detail: `the frame no longer shows the scene:\n${frameText(frame)}` }),
    ),
  )
})
