import * as Match from "effect/Match"

import { useAtomSuspense } from "@effect/atom-react"
import { activeClientAtom, clientCountAtom, serverAtom } from "@efftui/clients/atoms.ts"
import { foreignClaimsAtom, sessionViewAtom } from "@efftui/debug/atoms.ts"
import { BreakpointsPane } from "@efftui/debug/views/breakpoints/BreakpointsPane.tsx"
import { ContextPane } from "@efftui/debug/views/context/ContextPane.tsx"
import { FibersPane } from "@efftui/debug/views/fibers/FibersPane.tsx"
import { SpanStackPane } from "@efftui/debug/views/stack/SpanStackPane.tsx"
import type { HelpScroll } from "@efftui/keymap/register.ts"
import { ChartsPane } from "@efftui/metrics/views/charts/ChartsPane.tsx"
import { MetricsPane } from "@efftui/metrics/views/tree/MetricsPane.tsx"
import { FlamePane } from "@efftui/tracer/views/flame/FlamePane.tsx"
import { HeatmapPane } from "@efftui/tracer/views/heatmap/HeatmapPane.tsx"
import { OperationsPane } from "@efftui/tracer/views/operations/OperationsPane.tsx"
import { TracerPane } from "@efftui/tracer/views/tree/TracerPane.tsx"
import { TimelinePane } from "@efftui/tracer/views/waterfall/TimelinePane.tsx"
import { AttachDialog } from "@efftui/ui/AttachDialog.tsx"
import { ConfigProblem } from "@efftui/ui/ConfigProblem.tsx"
import { HelpPanel } from "@efftui/ui/HelpPanel.tsx"
import { NoticeLine } from "@efftui/ui/NoticeLine.tsx"
import { ReconnectBanner } from "@efftui/ui/ReconnectBanner.tsx"
import { StatusLine } from "@efftui/ui/StatusLine.tsx"
import { ThemePicker } from "@efftui/ui/ThemePicker.tsx"
import { WhichKey } from "@efftui/ui/WhichKey.tsx"
import { useTheme } from "@efftui/ui/use-theme.ts"

import { Header } from "./Header.tsx"
import { PanesSlot } from "./PanesSlot.tsx"
import { focusAtom, modeAtom, sessionLinkAtom, surfaceAtom, viewsAtom } from "./atoms.ts"
import type { Mode, Pane } from "./machine.ts"
import type { MountedPanes } from "./panes.ts"
import { surfaces } from "./surfaces.ts"
import type { SurfaceId } from "./surfaces.ts"
import type { CurrentViews } from "./views.ts"

const TracerViews = ({ view, focus }: { readonly view: CurrentViews["tracer"]; readonly focus: Pane }) =>
  Match.value(view).pipe(
    Match.when("tree", () => <TracerPane focus={focus} />),
    Match.when("operations", () => <OperationsPane focus={focus} />),
    Match.when("heatmap", () => <HeatmapPane focus={focus} />),
    Match.when("waterfall", () => <TimelinePane focus={focus} />),
    Match.when("flame", () => <FlamePane focus={focus} />),
    Match.exhaustive,
  )

const MetricsViews = ({ view, focus }: { readonly view: CurrentViews["metrics"]; readonly focus: Pane }) =>
  Match.value(view).pipe(
    Match.when("tree", () => <MetricsPane focus={focus} />),
    Match.when("charts", () => <ChartsPane focus={focus} />),
    Match.exhaustive,
  )

const SurfacePane = ({
  surface,
  views,
  focus,
}: {
  readonly surface: SurfaceId
  readonly views: CurrentViews
  readonly focus: Pane
}) => {
  return Match.value(surface).pipe(
    Match.when("clients", () => null),
    Match.when("tracer", () => <TracerViews view={views.tracer} focus={focus} />),
    Match.when("metrics", () => <MetricsViews view={views.metrics} focus={focus} />),
    Match.when("context", () => <ContextPane title={surfaces.context.title} focus={focus} />),
    Match.when("span-stack", () => <SpanStackPane title={surfaces["span-stack"].title} focus={focus} />),
    Match.when("fibers", () => <FibersPane title={surfaces.fibers.title} focus={focus} />),
    Match.when("breakpoints", () => <BreakpointsPane title={surfaces.breakpoints.title} focus={focus} />),
    Match.exhaustive,
  )
}

const Overlay = ({ mode, helpScroll }: { readonly mode: Mode; readonly helpScroll: HelpScroll }) =>
  Match.value(mode).pipe(
    Match.when("base", () => null),
    Match.when("help", () => <HelpPanel scrollRef={helpScroll} />),
    Match.when("attach", () => <AttachDialog />),
    Match.when("themes", () => <ThemePicker />),
    Match.exhaustive,
  )

export const Shell = ({
  helpScroll,
  attachPanes,
}: {
  readonly helpScroll: HelpScroll
  readonly attachPanes: MountedPanes["attach"]
}) => {
  const theme = useTheme()
  const focus = useAtomSuspense(focusAtom).value
  const surface = useAtomSuspense(surfaceAtom).value
  const views = useAtomSuspense(viewsAtom).value
  const mode = useAtomSuspense(modeAtom).value
  const server = useAtomSuspense(serverAtom).value
  const clientCount = useAtomSuspense(clientCountAtom).value
  const activeClient = useAtomSuspense(activeClientAtom).value
  const session = useAtomSuspense(sessionViewAtom).value
  const link = useAtomSuspense(sessionLinkAtom).value
  const claims = useAtomSuspense(foreignClaimsAtom).value

  return (
    <box width="100%" height="100%" flexDirection="column" backgroundColor={theme.background}>
      <Header surface={surface} views={views} server={server} active={activeClient} clientCount={clientCount} />
      <box flexGrow={1} flexDirection="row">
        <PanesSlot attach={attachPanes} visible={surface === "clients"} />
        <SurfacePane surface={surface} views={views} focus={focus} />
      </box>
      <NoticeLine />
      <ConfigProblem />
      <StatusLine session={session} link={link} claims={claims} />
      <ReconnectBanner link={link} />
      <Overlay mode={mode} helpScroll={helpScroll} />
      <WhichKey />
    </box>
  )
}
