import { expect } from "bun:test"
import * as Clock from "effect/Clock"
import * as Data from "effect/Data"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Scope from "effect/Scope"
import { act } from "react"

import type { appMachine } from "@efftui/app/machine.ts"
import { mountApp } from "@efftui/app/mount.tsx"
import type { AppLayer } from "@efftui/app/runtime.ts"
import { NativeError, NativeStatus } from "@opentui/core"
import { createTestRenderer } from "@opentui/core/testing"
import type { TestRendererSetup } from "@opentui/core/testing"
import { waitFor } from "@xstate/effect"
import type { EffectActor } from "@xstate/effect"

export type Key = Parameters<TestRendererSetup["mockInput"]["pressKey"]>[0]

const closeNothing = () => Promise.resolve()

let closeOpenSession = closeNothing

/** Closes the session the last test started. `session-cleanup.ts` runs it after every test of every file. */
export const closeSession = async () => {
  const close = closeOpenSession

  closeOpenSession = closeNothing

  await close()
}

export const letTimePass = (duration: Duration.Input) => act(() => Effect.runPromise(Effect.sleep(duration)))

export const closeScope = (scope: Scope.Closeable) => act(() => Effect.runPromise(Scope.close(scope, Exit.void)))

export const inScope = <A, E>(scope: Scope.Scope, effect: Effect.Effect<A, E, Scope.Scope>) =>
  act(() => Effect.runPromise(effect.pipe(Scope.provide(scope))))

export const exited = (actor: EffectActor<typeof appMachine>) =>
  Effect.runPromise(waitFor(actor, (snapshot) => snapshot.status === "done"))

class CaptureRefused extends Data.TaggedError("AppSession.CaptureRefused")<{
  readonly outputBusy: boolean
  readonly cause: unknown
}> {
  override get message() {
    return "the frame could not be read"
  }
}

const settled = <A>(setup: TestRendererSetup, capture: () => A) =>
  Effect.promise(() => act(() => setup.renderer.idle())).pipe(
    Effect.andThen(
      Effect.try({
        try: capture,
        catch: (cause) =>
          new CaptureRefused({
            outputBusy: cause instanceof NativeError && cause.status === NativeStatus.OutputBusy,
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
  await act(() => setup.renderOnce())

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

/** Renders frames until one no longer shows `text`, failing with the last frame once `budget` has passed. */
export const frameWithout = (setup: TestRendererSetup, text: string, budget: Duration.Input = Duration.seconds(3)) =>
  frameWithoutWithin(setup, text, Duration.fromInputUnsafe(budget), Effect.runSync(Clock.monotonicTimeNanos))

/** Renders frames until one shows `text`, failing with the last frame once `budget` of monotonic time has passed. */
export const frameShowing = (setup: TestRendererSetup, text: string, budget: Duration.Input = Duration.seconds(3)) =>
  frameShowingWithin(setup, text, Duration.fromInputUnsafe(budget), Effect.runSync(Clock.monotonicTimeNanos))

type SessionOptions = {
  readonly width?: number
  readonly height?: number
  readonly scope?: Scope.Closeable
}

/**
 * Mounts the app on `layer` in a test renderer and closes it after the test, then closes `scope`. `scope` outlives the
 * app, so what a test holds in it, before or after mounting, stays until the app is gone. Nothing is drawn yet.
 */
export const mountSession = async (
  layer: AppLayer,
  { width = 140, height = 24, scope = Scope.makeUnsafe() }: SessionOptions = {},
) => {
  if (closeOpenSession !== closeNothing) {
    throw new Error(
      "Cannot mount a test session while another session is open. Await closeSession() before mounting again.",
    )
  }

  closeOpenSession = () => closeScope(scope)

  const setup = await createTestRenderer({ width, height, kittyKeyboard: true, exitOnCtrlC: false })
  const appScope = Scope.forkUnsafe(scope)

  closeOpenSession = () =>
    act(() =>
      Effect.runPromise(
        Scope.close(appScope, Exit.void).pipe(
          Effect.ensuring(Effect.sync(() => setup.renderer.destroy())),
          Effect.ensuring(Scope.close(scope, Exit.void)),
        ),
      ),
    )

  const actor = await inScope(appScope, mountApp(setup.renderer, layer))

  return { setup, actor, scope }
}

/** `mountSession`, then draws frames until the status line shows. */
export const startSession = async (layer: AppLayer, options: SessionOptions = {}) => {
  const { setup } = await mountSession(layer, options)

  await frameShowing(setup, "? help")

  return setup
}

export const press = async (
  setup: TestRendererSetup,
  key: Key,
  modifiers: { readonly ctrl?: boolean; readonly shift?: boolean } = {},
) => {
  await act(async () => setup.mockInput.pressKey(key, modifiers))
  await nextFrame(setup)
}

/** Sends `keys` to the app as one read from the terminal, as a paste or a burst of typing arrives. */
export const pressInOneRead = async (setup: TestRendererSetup, keys: string) => {
  await act(async () => setup.renderer.stdin.emit("data", Buffer.from(keys)))
  await nextFrame(setup)
}

export const inOrder = <A, B>(items: Iterable<A>, step: (item: A, index: number) => Promise<B>) =>
  Effect.forEach(items, (item, index) => Effect.promise(() => step(item, index))).pipe(Effect.runPromise)

export const stepWhile = <A>(more: () => boolean | Promise<boolean>, step: () => Promise<A>, maxSteps = Infinity) =>
  Effect.gen(function* () {
    const wanted = Effect.promise(async () => more())
    let taken = 0
    let going = taken < maxSteps && (yield* wanted)

    while (going) {
      yield* Effect.promise(step)
      taken += 1
      going = taken < maxSteps && (yield* wanted)
    }
  }).pipe(Effect.runPromise)

export const pressEach = async (
  setup: TestRendererSetup,
  keys: Iterable<Key>,
  modifiers: { readonly ctrl?: boolean; readonly shift?: boolean } = {},
) => {
  await inOrder(keys, (key) => press(setup, key, modifiers))
}

export const pressLeader = (setup: TestRendererSetup) => press(setup, "x", { ctrl: true })

const lastRows = (setup: TestRendererSetup) => setup.captureCharFrame().trimEnd().split("\n")

export const statusRow = (setup: TestRendererSetup) => lastRows(setup).at(-1)

/** The row above the status line, where notices show. */
export const noticeRow = (setup: TestRendererSetup) => lastRows(setup).at(-2)?.trimEnd()

/** The colours of the first span of the frame whose text contains `text`. */
export const colorsOf = (setup: TestRendererSetup, text: string) =>
  setup
    .captureSpans()
    .lines.flatMap((line) => line.spans)
    .filter((span) => span.text.includes(text))
    .map((span) => ({ fg: span.fg.toInts(), bg: span.bg.toInts() }))
    .at(0)
