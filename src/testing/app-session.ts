import { expect } from "bun:test"
import * as Array from "effect/Array"
import * as Clock from "effect/Clock"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"
import * as Scope from "effect/Scope"
import * as String from "effect/String"

import { mountApp } from "@efftui/app/mount.ts"
import type { MountedApp } from "@efftui/app/mount.ts"
import type { AppLayer } from "@efftui/app/runtime.ts"
import { NativeError, NativeStatus } from "@opentui/core"
import type { RGBA } from "@opentui/core"
import { createTestRenderer } from "@opentui/core/testing"
import type { TestRendererSetup } from "@opentui/core/testing"

export type Key = Parameters<TestRendererSetup["mockInput"]["pressKey"]>[0]

const closeNothing = () => Promise.resolve()

let closeOpenSession = closeNothing

/** Closes the session the last test started. `session-cleanup.ts` runs it after every test of every file. */
export const closeSession = async () => {
  const close = closeOpenSession

  closeOpenSession = closeNothing

  await close()
}

export const letTimePass = (duration: Duration.Input) => Effect.runPromise(Effect.sleep(duration))

/** Lets what waits for this turn of the event loop run. */
export const nextTurn = () => Effect.runPromise(Effect.yieldNow)

export const closeScope = (scope: Scope.Closeable) => Effect.runPromise(Scope.close(scope, Exit.void))

export const inScope: {
  <A, E>(effect: Effect.Effect<A, E, Scope.Scope>): (scope: Scope.Scope) => Promise<A>
  <A, E>(scope: Scope.Scope, effect: Effect.Effect<A, E, Scope.Scope>): Promise<A>
} = Function.dual(2, <A, E>(scope: Scope.Scope, effect: Effect.Effect<A, E, Scope.Scope>) =>
  Effect.runPromise(effect.pipe(Scope.provide(scope))),
)

/** Whether the user has asked to leave the app. */
export const hasQuit = (app: MountedApp) => Deferred.isDoneUnsafe(app.quit)

const isNativeError = Schema.is(Schema.instanceOf(NativeError))

class CaptureRefused extends Schema.TaggedError<CaptureRefused, { readonly brand: unique symbol }>()(
  "AppSession.CaptureRefused",
  { outputBusy: Schema.Boolean, cause: Schema.Unknown },
) {
  override get message() {
    return "the frame could not be read"
  }
}

const settled = <A>(setup: TestRendererSetup, capture: () => A) =>
  Effect.promise(() => setup.renderer.idle()).pipe(
    Effect.andThen(
      Effect.try({
        try: capture,
        catch: (cause) =>
          CaptureRefused.make({
            outputBusy: isNativeError(cause) && cause.status === NativeStatus.OutputBusy,
            cause,
          }),
      }),
    ),
    Effect.retry({ while: (refused) => refused.outputBusy }),
    Effect.catch((error) => Effect.die(error.cause)),
    Effect.runPromise,
  )

/** The current frame, read once no frame is rendering. A frame that starts before the read is waited out too. */
export const settledFrame = (setup: TestRendererSetup) => settled(setup, () => setup.captureCharFrame())

export const settledSpans = (setup: TestRendererSetup) => settled(setup, () => setup.captureSpans())

/** Lets 5 ms pass, renders once and returns the frame. */
export const nextFrame = async (setup: TestRendererSetup) => {
  await letTimePass(Duration.millis(5))
  await setup.renderOnce()

  return settledFrame(setup)
}

const elapsedSince = (start: bigint) => Duration.nanos(Effect.runSync(Clock.monotonicTimeNanos) - start)

const frameShowingWithin = async (
  setup: TestRendererSetup,
  text: string,
  budget: Duration.Duration,
  start: bigint,
): Promise<string> => {
  const frame = await settledFrame(setup)

  if (frame.includes(text) || Duration.isGreaterThanOrEqualTo(elapsedSince(start), budget)) {
    expect(frame).toContain(text)

    return frame
  }

  await nextFrame(setup)

  return frameShowingWithin(setup, text, budget, start)
}

const frameWithoutWithin = async (
  setup: TestRendererSetup,
  text: string,
  budget: Duration.Duration,
  start: bigint,
): Promise<string> => {
  const frame = await settledFrame(setup)

  if (!frame.includes(text) || Duration.isGreaterThanOrEqualTo(elapsedSince(start), budget)) {
    expect(frame).not.toContain(text)

    return frame
  }

  await nextFrame(setup)

  return frameWithoutWithin(setup, text, budget, start)
}

const startsWithSetup = (args: IArguments) => Predicate.hasProperty(args[0], "renderer")

type AwaitFrame = {
  (text: string, budget?: Duration.Input): (setup: TestRendererSetup) => Promise<string>
  (setup: TestRendererSetup, text: string, budget?: Duration.Input): Promise<string>
}

/** Renders frames until one no longer shows `text`, failing with the last frame once `budget` has passed. */
export const frameWithout: AwaitFrame = Function.dual(
  startsWithSetup,
  (setup: TestRendererSetup, text: string, budget: Duration.Input = Duration.seconds(3)) =>
    frameWithoutWithin(setup, text, Duration.fromInputUnsafe(budget), Effect.runSync(Clock.monotonicTimeNanos)),
)

/** Renders frames until one shows `text`, failing with the last frame once `budget` of monotonic time has passed. */
export const frameShowing: AwaitFrame = Function.dual(
  startsWithSetup,
  (setup: TestRendererSetup, text: string, budget: Duration.Input = Duration.seconds(3)) =>
    frameShowingWithin(setup, text, Duration.fromInputUnsafe(budget), Effect.runSync(Clock.monotonicTimeNanos)),
)

type SessionOptions = {
  readonly width?: number | undefined
  readonly height?: number | undefined
  readonly scope?: Scope.Closeable | undefined
}

type MountedSession = {
  readonly setup: TestRendererSetup
  readonly app: MountedApp
  readonly scope: Scope.Closeable
}

const mounted = async (layer: AppLayer, options: SessionOptions = {}): Promise<MountedSession> => {
  const { width = 140, height = 24, scope = Scope.makeUnsafe() } = options

  if (closeOpenSession !== closeNothing) {
    throw new Error(
      "Cannot mount a test session while another session is open. Await closeSession() before mounting again.",
    )
  }

  closeOpenSession = () => closeScope(scope)

  const setup = await createTestRenderer({ width, height, kittyKeyboard: true, exitOnCtrlC: false })
  const appScope = Scope.forkUnsafe(scope)

  closeOpenSession = () =>
    Effect.runPromise(
      Scope.close(appScope, Exit.void).pipe(
        Effect.ensuring(Effect.sync(() => setup.renderer.destroy())),
        Effect.ensuring(Scope.close(scope, Exit.void)),
      ),
    )

  const app = await inScope(appScope, mountApp(setup.renderer, layer))

  return { setup, app, scope }
}

const startsWithLayer = (args: IArguments) => Layer.isLayer(args[0])

/**
 * Mounts the app on `layer` in a test renderer and closes it after the test, then closes `scope`. `scope` outlives the
 * app, so what a test holds in it, before or after mounting, stays until the app is gone. Nothing is drawn yet.
 */
export const mountSession: {
  (options?: SessionOptions): (layer: AppLayer) => Promise<MountedSession>
  (layer: AppLayer, options?: SessionOptions): Promise<MountedSession>
} = Function.dual(startsWithLayer, mounted)

/** `mountSession`, then draws frames until the status line shows. */
export const startSession: {
  (options?: SessionOptions): (layer: AppLayer) => Promise<TestRendererSetup>
  (layer: AppLayer, options?: SessionOptions): Promise<TestRendererSetup>
} = Function.dual(startsWithLayer, async (layer: AppLayer, options: SessionOptions = {}) => {
  const { setup } = await mountSession(layer, options)

  await frameShowing(setup, "? help")

  return setup
})

type Modifiers = { readonly ctrl?: boolean; readonly shift?: boolean }

export const press: {
  (key: Key, modifiers?: Modifiers): (setup: TestRendererSetup) => Promise<void>
  (setup: TestRendererSetup, key: Key, modifiers?: Modifiers): Promise<void>
} = Function.dual(startsWithSetup, async (setup: TestRendererSetup, key: Key, modifiers: Modifiers = {}) => {
  setup.mockInput.pressKey(key, modifiers)
  await nextFrame(setup)
})

/** Sends `keys` to the app as one read from the terminal, as a paste or a burst of typing arrives. */
export const pressInOneRead: {
  (keys: string): (setup: TestRendererSetup) => Promise<void>
  (setup: TestRendererSetup, keys: string): Promise<void>
} = Function.dual(2, async (setup: TestRendererSetup, keys: string) => {
  setup.renderer.stdin.emit("data", Buffer.from(keys))
  await nextFrame(setup)
})

/** Pastes `text` into the focused field and draws frames until one shows it. */
export const paste: {
  (text: string): (setup: TestRendererSetup) => Promise<void>
  (setup: TestRendererSetup, text: string): Promise<void>
} = Function.dual(2, async (setup: TestRendererSetup, text: string) => {
  await setup.mockInput.pasteBracketedText(text)
  await frameShowing(setup, text)
})

/** Sends each of `reads` to the app as its own read from the terminal, 1 ms apart, as a lagging connection does. */
export const pressInReads: {
  (reads: ReadonlyArray<string>): (setup: TestRendererSetup) => Promise<void>
  (setup: TestRendererSetup, reads: ReadonlyArray<string>): Promise<void>
} = Function.dual(2, async (setup: TestRendererSetup, reads: ReadonlyArray<string>) => {
  const send = (keys: string) =>
    Effect.sync(() => setup.renderer.stdin.emit("data", Buffer.from(keys))).pipe(
      Effect.andThen(Effect.sleep("1 milli")),
    )

  await Effect.forEach(reads, send, { concurrency: 1, discard: true }).pipe(Effect.runPromise)
  await nextFrame(setup)
})

export const inOrder: {
  <A, B>(step: (item: A, index: number) => Promise<B>): (items: Iterable<A>) => Promise<Array<B>>
  <A, B>(items: Iterable<A>, step: (item: A, index: number) => Promise<B>): Promise<Array<B>>
} = Function.dual(2, <A, B>(items: Iterable<A>, step: (item: A, index: number) => Promise<B>) =>
  Effect.forEach(items, (item, index) => Effect.promise(() => step(item, index)), { concurrency: 1 }).pipe(
    Effect.runPromise,
  ),
)

/** Runs `step` for as long as `more` says so, at most `maxSteps` times. */
export const stepWhile = <A>(loop: {
  readonly more: () => boolean | Promise<boolean>
  readonly step: () => Promise<A>
  readonly maxSteps?: number | undefined
}) =>
  Effect.gen(function* () {
    const { more, step, maxSteps = Infinity } = loop
    const wanted = Effect.promise(async () => more())
    let taken = 0
    let going = taken < maxSteps && (yield* wanted)

    while (going) {
      yield* Effect.promise(step)
      taken += 1
      going = taken < maxSteps && (yield* wanted)
    }
  }).pipe(Effect.runPromise)

export const pressEach: {
  (keys: Iterable<Key>, modifiers?: Modifiers): (setup: TestRendererSetup) => Promise<void>
  (setup: TestRendererSetup, keys: Iterable<Key>, modifiers?: Modifiers): Promise<void>
} = Function.dual(startsWithSetup, async (setup: TestRendererSetup, keys: Iterable<Key>, modifiers: Modifiers = {}) => {
  await inOrder(keys, (key) => press(setup, key, modifiers))
})

export const pressLeader = (setup: TestRendererSetup) => press(setup, "x", { ctrl: true })

const lastRows = (setup: TestRendererSetup) => String.split(setup.captureCharFrame().trimEnd(), "\n")

export const statusRow = (setup: TestRendererSetup) => lastRows(setup).at(-1)

/** The row above the status line, where notices show. */
export const noticeRow = (setup: TestRendererSetup) => lastRows(setup).at(-2)?.trimEnd()

type Colors = { readonly fg: ReturnType<RGBA["toInts"]>; readonly bg: ReturnType<RGBA["toInts"]> }

/** The colours of the first span of the frame whose text contains `text`. */
export const colorsOf: {
  (text: string): (setup: TestRendererSetup) => Colors | undefined
  (setup: TestRendererSetup, text: string): Colors | undefined
} = Function.dual(2, (setup: TestRendererSetup, text: string) =>
  Function.pipe(
    setup.captureSpans().lines,
    Array.flatMap((line) => line.spans),
    Array.filter((span) => span.text.includes(text)),
    Array.map((span) => ({ fg: span.fg.toInts(), bg: span.bg.toInts() })),
  ).at(0),
)
