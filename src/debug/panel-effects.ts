import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Stream from "effect/Stream"
import * as Command from "effect/ui/Command"
import * as Subscription from "effect/ui/Subscription"

import type { CommandRequests } from "@efftui/commands/CommandRequests.ts"
import { DebugAuthority } from "@efftui/debugger/DebugAuthority.ts"
import type { Captured } from "@efftui/debugger/DebugAuthority.ts"
import { CommandMap } from "@efftui/keymap/keybind.ts"

import { capturedRead, debuggees } from "./debuggee.ts"
import type { DebuggeePause } from "./debuggee.ts"
import { PanelMessage } from "./panel.ts"
import { asDebugProblem, orProblem } from "./problem.ts"
import type { DebugFailure } from "./problem.ts"
import { RemoteNodeRequest, variableNodes } from "./tree.ts"

/** What every debug pane does outside its Model: it follows the program, answers keys and reads the pause. */

export const debuggeeChanges = Subscription.make(
  "debug/debuggees",
  Stream.map(debuggees, (debuggee) => PanelMessage.ChangedDebuggee({ debuggee })),
)

/** The commands a pane answers while its surface shows. */
export const panelCommands = {
  [CommandMap.tree_down]: PanelMessage.MovedCursor({ by: 1 }),
  [CommandMap.tree_up]: PanelMessage.MovedCursor({ by: -1 }),
  [CommandMap.tree_toggle]: PanelMessage.PressedToggle(),
  [CommandMap.details_down]: PanelMessage.MovedDetails({ by: 1 }),
  [CommandMap.details_up]: PanelMessage.MovedDetails({ by: -1 }),
  [CommandMap.value_copy]: PanelMessage.PressedCopy(),
  [CommandMap.location_reveal]: PanelMessage.PressedReveal(),
}

/** The body of the Command with which a pane reads the pause. */
export const capturing = <A, Msg>(capture: {
  readonly read: (authority: DebugAuthority["Service"]) => Effect.Effect<Captured<A>, DebugFailure>
  readonly onCaptured: (captured: { readonly pause: DebuggeePause; readonly value: A }) => Msg
}) =>
  Effect.context<DebugAuthority | CommandRequests>().pipe(
    Effect.map(
      (services) => () =>
        capturedRead(capture.read).pipe(
          Effect.map(capture.onCaptured),
          orProblem((failure) => PanelMessage.FailedCapture({ problem: failure.problem })),
          Effect.provideContext(services),
        ),
    ),
  )

/** Reads the children of a value the program still holds. */
export class LoadNode extends Command.Service<LoadNode>()("debug/LoadNode", {
  args: RemoteNodeRequest,
  success: PanelMessage,
  mode: "switch",
}) {}

/** The Command that loads what a toggled row has to show first, if anything. */
export const loading = (maybeRequest: Option.Option<typeof RemoteNodeRequest.Type>) =>
  maybeRequest.pipe(
    Option.map((request) => LoadNode.make(request)),
    Option.toArray,
  )

export const loadNodeLayer = LoadNode.toLayer(
  Effect.context<DebugAuthority | CommandRequests>().pipe(
    Effect.map(
      (services) => (request) =>
        DebugAuthority.use((authority) =>
          authority.children({
            lease: Option.none(),
            pauseGeneration: request.pauseGeneration,
            objectId: request.objectId,
          }),
        ).pipe(
          asDebugProblem,
          Effect.map((variables) =>
            PanelMessage.LoadedNode({ key: request.key, nodes: variableNodes(variables, request.key) }),
          ),
          orProblem((failure) => PanelMessage.FailedLoadNode({ problem: failure.problem })),
          Effect.provideContext(services),
        ),
    ),
  ),
)
