import * as Match from "effect/Match"
import * as Schema from "effect/Schema"
import type * as AsyncResult from "effect/reactivity/AsyncResult"
import * as Component from "effect/ui/Component"
import * as UiSchema from "effect/ui/UiSchema"

import * as OpenTui from "@effect/ui-opentui/OpenTui"
import { Pane } from "@efftui/app/machine.ts"
import { SurfaceId } from "@efftui/app/surfaces.ts"
import { crashedPane } from "@efftui/ui/crashed-pane.ts"
import * as Shared from "@efftui/ui/shared.ts"

import { DebugSession, debugSessionLayers } from "./DebugSession.ts"
import { ForeignClaim, SessionView } from "./session.ts"
import { BreakpointsPane } from "./views/breakpoints/BreakpointsPane.ts"
import { ContextPane } from "./views/context/ContextPane.ts"
import { FibersPane } from "./views/fibers/FibersPane.ts"
import { SpanStackPane } from "./views/stack/SpanStackPane.ts"

export const DebugSectionMessage = UiSchema.TaggedEnum({ ChangedSession: {} })

/** The session as the panes show it, for the status line. */
export const DebugSectionEvents = UiSchema.TaggedEnum({
  ChangedSession: { view: SessionView, claims: Schema.Array(ForeignClaim) },
})

/**
 * The Debug section: the four panes below the session they share. Every pane reads each pause, also while another
 * surface shows.
 */
export const DebugSection = OpenTui.component({
  name: "DebugSection",
  props: Schema.Struct({ surface: SurfaceId, focus: Pane }),
  model: Schema.Null,
  message: DebugSectionMessage,
  events: DebugSectionEvents,
  reads: {
    theme: Shared.Palette,
    session: { provider: DebugSession, onChange: () => DebugSectionMessage.ChangedSession() },
  },
  children: (section) => {
    const { surface: current, focus } = section.props
    const at = (surface: SurfaceId) => ({ props: { focus, active: surface === current } })

    return {
      context: Component.child(ContextPane, at("context")),
      spanStack: Component.child(SpanStackPane, at("span-stack")),
      fibers: Component.child(FibersPane, at("fibers")),
      breakpoints: Component.child(BreakpointsPane, at("breakpoints")),
    }
  },
})
  .make({
    init: () => null,
    update: ($, message) =>
      DebugSectionMessage.match(message, {
        ChangedSession: () => {
          const { view, claims } = $.reads.session

          return $.emit(DebugSectionEvents.ChangedSession({ view, claims }))
        },
      }),
    view: (h) => {
      const placed = {
        fallback: (crash: AsyncResult.Failure<never, unknown>) => crashedPane({ h, theme: h.reads.theme, crash }),
      }

      return h.box.style({ flexGrow: 1, flexDirection: "row" }).children(
        Match.value(h.props.surface).pipe(
          Match.whenOr("clients", "tracer", "metrics", () => null),
          Match.when("context", () => h.children.context(placed)),
          Match.when("span-stack", () => h.children.spanStack(placed)),
          Match.when("fibers", () => h.children.fibers(placed)),
          Match.when("breakpoints", () => h.children.breakpoints(placed)),
          Match.exhaustive,
        ),
      )
    },
  })
  .pipe(Component.provide([DebugSession, ...debugSessionLayers]))
