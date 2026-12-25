import * as Effect from "effect/Effect"
import * as Equal from "effect/Equal"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import type * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import * as SubscriptionRef from "effect/SubscriptionRef"
import * as AsyncResult from "effect/reactivity/AsyncResult"
import * as Atom from "effect/reactivity/Atom"
import type * as AtomRegistry from "effect/reactivity/AtomRegistry"
import * as UiAtom from "effect/ui/UiAtom"

import { AppConfig } from "@efftui/config/AppConfig.ts"
import { RemoteSession } from "@efftui/remote/RemoteSession.ts"
import type { RemoteConnection } from "@efftui/remote/RemoteSession.ts"
import { createActorAtoms } from "@xstate/effect/atom"

import { appMachine, topMode } from "./machine.ts"
import type { Pane } from "./machine.ts"
import { appRuntime } from "./runtime.ts"
import type { SurfaceId } from "./surfaces.ts"
import { defaultViews } from "./views.ts"
import type { CurrentViews, ShownView } from "./views.ts"

const app = createActorAtoms(appRuntime, appMachine)

export const appActor = app.actor

export const modeAtom = app.select((snapshot) => topMode(snapshot.context.modes))

export type Shown = { readonly surface: SurfaceId; readonly views: CurrentViews; readonly focus: Pane }

/** What `panes.ts` shows, for the Tracer views that React still draws. `panes.show` sets it, inside the key press. */
export const shownAtom = Atom.make<Shown>({ surface: "clients", views: defaultViews, focus: "main" }).pipe(
  Atom.keepAlive,
)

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

export type PaneVisibility = { readonly type: "PANE.SHOWN" } | { readonly type: "PANE.HIDDEN" }

export const forwardValues: {
  <A, E>(
    source: Atom.Atom<AsyncResult.AsyncResult<A, unknown>>,
    target: Atom.Writable<unknown, E>,
    toEvent: (value: A) => E,
  ): (registry: AtomRegistry.AtomRegistry) => Effect.Effect<void, never, Scope.Scope>
  <A, E>(
    registry: AtomRegistry.AtomRegistry,
    source: Atom.Atom<AsyncResult.AsyncResult<A, unknown>>,
    target: Atom.Writable<unknown, E>,
    toEvent: (value: A) => E,
  ): Effect.Effect<void, never, Scope.Scope>
} = Function.dual(
  4,
  <A, E>(
    registry: AtomRegistry.AtomRegistry,
    source: Atom.Atom<AsyncResult.AsyncResult<A, unknown>>,
    target: Atom.Writable<unknown, E>,
    toEvent: (value: A) => E,
  ) =>
    Effect.acquireRelease(
      Effect.sync(() =>
        registry.subscribe(
          Atom.withEquality(source, Equal.equals),
          (result) => {
            if (AsyncResult.isSuccess(result)) {
              registry.set(target, toEvent(result.value))
            }
          },
          { immediate: true },
        ),
      ),
      (unsubscribe) => Effect.sync(unsubscribe),
    ).pipe(Effect.asVoid),
)

export const syncPaneVisibility: {
  (
    shown: ShownView,
    pane: Atom.Writable<unknown, PaneVisibility>,
  ): (registry: AtomRegistry.AtomRegistry) => Effect.Effect<void, never, Scope.Scope>
  (
    registry: AtomRegistry.AtomRegistry,
    shown: ShownView,
    pane: Atom.Writable<unknown, PaneVisibility>,
  ): Effect.Effect<void, never, Scope.Scope>
} = Function.dual(
  3,
  (registry: AtomRegistry.AtomRegistry, shown: ShownView, pane: Atom.Writable<unknown, PaneVisibility>) =>
    forwardValues(
      registry,
      app.select(({ context }) => context.surface === shown.surface && context.views[shown.surface] === shown.view),
      pane,
      (isShown): PaneVisibility => ({ type: isShown ? "PANE.SHOWN" : "PANE.HIDDEN" }),
    ),
)
