import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as AtomRegistry from "effect/reactivity/AtomRegistry"
import * as Component from "effect/ui/Component"
import * as TestHost from "effect/ui/testing/TestHost"

import * as OpenTui from "@effect/ui-opentui/OpenTui"
import * as DebugSession from "@efftui/debug/DebugSession.ts"
import { attachDraftAtom } from "@efftui/debug/atoms.ts"

import { press, reach } from "./component.ts"

/** Puts a debug session above a pane, as the Debug section does. */
export const belowSession = Component.provide([DebugSession.DebugSession, ...DebugSession.debugSessionLayers])

const SessionReader = OpenTui.component({
  name: "SessionReader",
  props: Schema.Struct({}),
  model: Schema.Null,
  message: Schema.Never,
  reads: { session: DebugSession.DebugSession },
})
  .make({ init: () => null, update: ($) => $.model, view: (h) => h.box })
  .pipe(belowSession)

/** The Model that the component at `path` below `root` has now, which only the log of the mount holds. */
export const modelBelow = <Model>(child: {
  readonly root: Pick<TestHost.Root<unknown, unknown, unknown, unknown>, "path" | "log">
  readonly path: string
  readonly model: Schema.Codec<Model, unknown>
}) => {
  const { root, path, model } = child
  const decode = Schema.decodeUnknownOption(Schema.toType(model))

  return Array.findLast(root.log(), (entry) =>
    Match.value(entry).pipe(
      Match.tag("Mounted", "Update", (logged) =>
        logged.path === `${root.path}/${path}` ? Option.some(logged.model) : Option.none(),
      ),
      Match.orElse(() => Option.none()),
    ),
  ).pipe(Option.flatMap(decode))
}

/** The debug session of a TUI that shows no pane, once it has the status the debugger starts with. */
export const mountSession = TestHost.mount(SessionReader, {}).pipe(
  Effect.map((root) => ({
    model: () =>
      modelBelow({ root, path: "DebugSession[%provider]", model: DebugSession.DebugSessionModel }).pipe(
        Option.getOrUndefined,
      ),
  })),
  Effect.tap((session) => reach(session, () => true)),
)

export type MountedSession = Effect.Success<typeof mountSession>

export const typeAttachDraft = (draft: string) =>
  AtomRegistry.AtomRegistry.use((registry) => Effect.sync(() => registry.set(attachDraftAtom, draft)))

/** Types `url` in the attach dialog and submits it, both within one terminal read. */
export const submitAttach = (url: string) => typeAttachDraft(url).pipe(Effect.andThen(press("attach.submit")))
