import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Stream from "effect/Stream"
import * as SubscriptionRef from "effect/SubscriptionRef"
import * as Atom from "effect/reactivity/Atom"

import { AppConfig } from "@efftui/config/AppConfig.ts"
import { RemoteSession } from "@efftui/remote/RemoteSession.ts"
import type { RemoteConnection } from "@efftui/remote/RemoteSession.ts"
import { createActorAtoms } from "@xstate/effect/atom"

import { appMachine, topMode } from "./machine.ts"
import { appRuntime } from "./runtime.ts"

const app = createActorAtoms(appRuntime, appMachine)

export const appActor = app.actor

export const surfaceAtom = app.select((snapshot) => snapshot.context.surface)

export const viewsAtom = app.select((snapshot) => snapshot.context.views)

export const modeAtom = app.select((snapshot) => topMode(snapshot.context.modes))

export const appConfigAtom = Atom.keepAlive(appRuntime.atom(Effect.service(AppConfig)))

/** The connection to the session the app reads through its API, or `None` while the session runs in the app. */
export const sessionLinkAtom = appRuntime.atom(
  Effect.serviceOption(RemoteSession).pipe(
    Effect.map(
      Option.match({
        onNone: () => Stream.make(Option.none<RemoteConnection>()),
        onSome: ({ connection }) => SubscriptionRef.changes(connection).pipe(Stream.map(Option.some)),
      }),
    ),
    Stream.unwrap,
  ),
)
