import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"

import * as DebugAuthority from "@efftui/debugger/DebugAuthority.ts"
import type { FiberId } from "@efftui/debugger/EffectDebugger.ts"
import type { InspectorUrl } from "@efftui/debugger/InspectorClient.ts"
import { tuiConsumer } from "@efftui/session/consumer.ts"
import type { SessionRequestFailed } from "@efftui/session/error.ts"

type Authority = DebugAuthority.DebugAuthority["Service"]

/**
 * The TUI's hold on the debugger: the lease it attached with, used for every command it sends, and released when the
 * app closes, which detaches whatever it attached.
 */
export class DebugControl extends Context.Service<
  DebugControl,
  {
    readonly attach: (url: InspectorUrl) => ReturnType<Authority["attach"]>
    readonly detach: ReturnType<Authority["detach"]>
    readonly pause: (attachmentGeneration: DebugAuthority.AttachmentGeneration) => ReturnType<Authority["pause"]>
    readonly resume: (attachmentGeneration: DebugAuthority.AttachmentGeneration) => ReturnType<Authority["resume"]>
    readonly interrupt: (request: {
      readonly attachmentGeneration: DebugAuthority.AttachmentGeneration
      readonly pauseGeneration: DebugAuthority.PauseGeneration
      readonly fiberId: FiberId
    }) => ReturnType<Authority["interrupt"]>
    readonly setPauseOnDefects: (request: {
      readonly attachmentGeneration: DebugAuthority.AttachmentGeneration
      readonly enabled: boolean
    }) => ReturnType<Authority["setPauseOnDefects"]>
    readonly setAgentControl: (enabled: boolean) => Effect.Effect<void, SessionRequestFailed>
  }
>()("@markvella/efftui/debug/control/DebugControl") {}

export const debugControlLayer = Layer.effect(
  DebugControl,
  Effect.gen(function* () {
    const authority = yield* DebugAuthority.DebugAuthority
    const held = yield* Ref.make(Option.none<DebugAuthority.LeaseToken>())

    yield* Effect.addFinalizer(() =>
      Ref.get(held).pipe(
        Effect.flatMap(authority.release),
        Effect.ignore({ log: "Debug", message: "Releasing the TUI's debugger lease failed" }),
      ),
    )

    const withLease = <A, E>(f: (maybeLease: Option.Option<DebugAuthority.LeaseToken>) => Effect.Effect<A, E>) =>
      Ref.get(held).pipe(Effect.flatMap(f))

    return DebugControl.of({
      attach: Effect.fn("DebugControl.attach")((url) =>
        withLease((maybeLease) => authority.attach({ consumer: tuiConsumer, lease: maybeLease, url })).pipe(
          Effect.tap((grant) => Ref.set(held, Option.some(grant.lease))),
          Effect.uninterruptible,
        ),
      ),
      detach: withLease(authority.detach).pipe(Effect.withSpan("DebugControl.detach")),
      pause: Effect.fn("DebugControl.pause")((attachmentGeneration) =>
        withLease((maybeLease) => authority.pause({ lease: maybeLease, attachmentGeneration })),
      ),
      resume: Effect.fn("DebugControl.resume")((attachmentGeneration) =>
        withLease((maybeLease) => authority.resume({ lease: maybeLease, attachmentGeneration })),
      ),
      interrupt: Effect.fn("DebugControl.interrupt")((request) =>
        withLease((maybeLease) => authority.interrupt({ ...request, lease: maybeLease })),
      ),
      setPauseOnDefects: Effect.fn("DebugControl.setPauseOnDefects")((request) =>
        withLease((maybeLease) => authority.setPauseOnDefects({ ...request, lease: maybeLease })),
      ),
      setAgentControl: Effect.fn("DebugControl.setAgentControl")((enabled) =>
        authority.setAgentControl({ enabled, by: tuiConsumer }),
      ),
    })
  }),
)
