import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Stream from "effect/Stream"
import * as SubscriptionRef from "effect/SubscriptionRef"
import * as AsyncResult from "effect/reactivity/AsyncResult"
import * as Atom from "effect/reactivity/Atom"
import * as UiAtom from "effect/ui/UiAtom"

import { AppConfig } from "@efftui/config/AppConfig.ts"
import { RemoteSession } from "@efftui/remote/RemoteSession.ts"
import type { RemoteConnection } from "@efftui/remote/RemoteSession.ts"
import { createActorAtoms } from "@xstate/effect/atom"

import { appMachine } from "./machine.ts"
import { appRuntime } from "./runtime.ts"
import { topMode } from "./state.ts"

const app = createActorAtoms(appRuntime, appMachine)

export const appActor = app.actor

export const modeAtom = app.select((snapshot) => topMode(snapshot.context))

export const appConfigAtom = Atom.keepAlive(appRuntime.atom(Effect.service(AppConfig)))

/** The connection to the session the app reads through its API, or `None` while the session runs in the app. */
const sessionLinkAtom = appRuntime.atom(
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

/** `sessionLinkAtom` for components, with no session until the first value is there. */
export const SessionLink = UiAtom.share(
  Atom.map(sessionLinkAtom, (result) => result.pipe(AsyncResult.value, Option.flatten)),
  { name: "SessionLink" },
)
