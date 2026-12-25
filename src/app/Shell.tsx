import * as Match from "effect/Match"

import { useAtomSuspense, useAtomValue } from "@effect/atom-react"
import type { HelpScroll } from "@efftui/keymap/register.ts"
import { FlamePane } from "@efftui/tracer/views/flame/FlamePane.tsx"
import { HeatmapPane } from "@efftui/tracer/views/heatmap/HeatmapPane.tsx"
import { TimelinePane } from "@efftui/tracer/views/waterfall/TimelinePane.tsx"
import { AttachDialog } from "@efftui/ui/AttachDialog.tsx"
import { HelpPanel } from "@efftui/ui/HelpPanel.tsx"
import { ThemePicker } from "@efftui/ui/ThemePicker.tsx"
import { WhichKey } from "@efftui/ui/WhichKey.tsx"
import { createPortal } from "@opentui/react"

import { modeAtom, shownAtom } from "./atoms.ts"
import type { Mode } from "./machine.ts"
import type { MountedPanes } from "./panes.ts"

/** The Tracer views that React still draws, inside the body of `panes.ts`. */
const TracerViews = () => {
  const { surface, views, focus } = useAtomValue(shownAtom)

  return surface === "tracer"
    ? Match.value(views.tracer).pipe(
        Match.whenOr("tree", "operations", () => null),
        Match.when("heatmap", () => <HeatmapPane focus={focus} />),
        Match.when("waterfall", () => <TimelinePane focus={focus} />),
        Match.when("flame", () => <FlamePane focus={focus} />),
        Match.exhaustive,
      )
    : null
}

const Overlay = ({ mode, helpScroll }: { readonly mode: Mode; readonly helpScroll: HelpScroll }) =>
  Match.value(mode).pipe(
    Match.when("base", () => null),
    Match.when("help", () => <HelpPanel scrollRef={helpScroll} />),
    Match.when("attach", () => <AttachDialog />),
    Match.when("themes", () => <ThemePicker />),
    Match.exhaustive,
  )

/** The app as `panes.ts` draws it, with the overlays above it. */
export const Shell = ({ helpScroll, panes }: { readonly helpScroll: HelpScroll; readonly panes: MountedPanes }) => {
  const mode = useAtomSuspense(modeAtom).value

  return (
    <>
      <box ref={panes.attach} width="100%" height="100%" />
      {createPortal(<TracerViews />, panes.reactView, null)}
      <Overlay mode={mode} helpScroll={helpScroll} />
      <WhichKey />
    </>
  )
}
