import * as Array from "effect/Array"
import * as MutableRef from "effect/MutableRef"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"
import type * as AtomRegistry from "effect/reactivity/AtomRegistry"
import type { RefObject } from "react"
import { transition } from "xstate"
import type { SnapshotFrom } from "xstate"

import { appMachine, topMode } from "@efftui/app/machine.ts"
import type { AppEvent, Mode, Pane } from "@efftui/app/machine.ts"
import type { MountedPanes } from "@efftui/app/panes.ts"
import { SurfaceId } from "@efftui/app/surfaces.ts"
import { switchesViews, ViewId } from "@efftui/app/views.ts"
import { commands, detailsCopyOwners, detailsOwners, selectionOwners } from "@efftui/commands/atoms.ts"
import type { DetailsScroll, SelectionCommand } from "@efftui/commands/atoms.ts"
import type { CommandsEvent } from "@efftui/commands/machine.ts"
import { debugSession } from "@efftui/debug/atoms.ts"
import type { SessionEvent } from "@efftui/debug/session-machine.ts"
import { breakpointsPanel } from "@efftui/debug/views/breakpoints/atoms.ts"
import { contextPanel } from "@efftui/debug/views/context/atoms.ts"
import { fibersPanel } from "@efftui/debug/views/fibers/atoms.ts"
import { spanStackPanel } from "@efftui/debug/views/stack/atoms.ts"
import { metricsSection } from "@efftui/metrics/atoms.ts"
import type { MetricsEvent } from "@efftui/metrics/machine.ts"
import { themeEntriesAtom, themes } from "@efftui/theme/atoms.ts"
import type { ThemeEvent } from "@efftui/theme/machine.ts"
import { flame } from "@efftui/tracer/views/flame/atoms.ts"
import type { FlameEvent } from "@efftui/tracer/views/flame/machine.ts"
import { heatmap } from "@efftui/tracer/views/heatmap/atoms.ts"
import type { HeatmapEvent } from "@efftui/tracer/views/heatmap/machine.ts"
import { operations } from "@efftui/tracer/views/operations/atoms.ts"
import type { OperationsEvent } from "@efftui/tracer/views/operations/machine.ts"
import { tracer } from "@efftui/tracer/views/tree/atoms.ts"
import type { TracerEvent } from "@efftui/tracer/views/tree/machine.ts"
import { timeline } from "@efftui/tracer/views/waterfall/atoms.ts"
import type { TimelineEvent } from "@efftui/tracer/views/waterfall/machine.ts"
import type { KeyEvent, Renderable, ScrollBoxRenderable, ScrollUnit } from "@opentui/core"
import type { CommandContext, Keymap } from "@opentui/keymap"
import {
  registerBackspacePopsPendingSequence,
  registerEscapeClearsPendingSequence,
  registerLeader,
} from "@opentui/keymap/addons"
import type { EffectActor } from "@xstate/effect"

import {
  COMMAND_NAMESPACE,
  CommandMap,
  debugPaneLayers,
  Definitions,
  sectionLayers,
  LEADER,
  surfaceLayers,
} from "./keybind.ts"
import type { CommandId, DebugPaneLayer, Keybinds, LayerName } from "./keybind.ts"

type AppKeymap = Keymap<Renderable, KeyEvent>

type AppActor = EffectActor<typeof appMachine>

type KeyContext = CommandContext<Renderable, KeyEvent>

const dataKeys = {
  focus: "efftui.focus",
  mode: "efftui.mode",
  surface: "efftui.surface",
  view: "efftui.view",
  switchesViews: "efftui.switches-views",
} as const

export type HelpScroll = RefObject<ScrollBoxRenderable | null>

const layerConditions = {
  global: {},
  base: { mode: "base" },
  views: { mode: "base", switchesViews: true },
  details: { mode: "base", focus: "details" },
  ...Record.map(surfaceLayers, (shown) => ({ mode: "base" as const, focus: "main" as const, ...shown })),
  ...Record.map(sectionLayers, (section) => ({ mode: "base" as const, ...section })),
  help: { mode: "help" },
  attach: { mode: "attach" },
  themes: { mode: "themes" },
} satisfies Record<
  LayerName,
  {
    readonly mode?: Mode
    readonly focus?: Pane
    readonly surface?: SurfaceId
    readonly view?: ViewId
    readonly switchesViews?: boolean
  }
>

type TreeEvent = { readonly type: "CURSOR.NEXT" } | { readonly type: "CURSOR.PREV" } | { readonly type: "NODE.TOGGLE" }

const DebugPane = Schema.Literals(debugPaneLayers)

const debugPaneOf = (context: KeyContext) => Schema.decodeUnknownOption(DebugPane)(context.data[dataKeys.surface])

const surfaceOf = (context: KeyContext) => Schema.decodeUnknownOption(SurfaceId)(context.data[dataKeys.surface])

const viewOf = (context: KeyContext) => Schema.decodeUnknownOption(ViewId)(context.data[dataKeys.view])

const detailsFocused = (context: KeyContext) => context.data[dataKeys.focus] === "details"

const commandsIn = (layer: LayerName) =>
  Array.flatMap(Record.toEntries(CommandMap), ([name, id]) =>
    Array.contains(Definitions[name].layers, layer) ? [id] : [],
  )

const showAppState = (keymap: AppKeymap, panes: MountedPanes, { context }: SnapshotFrom<typeof appMachine>) => {
  panes.show(context)
  keymap.setData(dataKeys.focus, context.focus)
  keymap.setData(dataKeys.mode, topMode(context.modes))
  keymap.setData(dataKeys.surface, context.surface)
  keymap.setData(dataKeys.view, context.views[context.surface])
  keymap.setData(dataKeys.switchesViews, switchesViews(context.surface))
}

/** `EffectActor.send` only queues an event for the actor's fiber, after the rest of the terminal read is matched. */
const appEventSender = (keymap: AppKeymap, panes: MountedPanes, actor: AppActor) => {
  const expected = MutableRef.make(actor.getSnapshot())

  showAppState(keymap, panes, MutableRef.get(expected))

  return (event: AppEvent) => {
    const [next] = transition(appMachine, MutableRef.get(expected), event)

    MutableRef.set(expected, next)
    showAppState(keymap, panes, next)
    actor.send(event)
  }
}

const ownerOf = <A>(owners: Record<SurfaceId, Partial<Record<ViewId, A>>>, context: KeyContext) =>
  Option.flatMap(Option.all({ surface: surfaceOf(context), view: viewOf(context) }), ({ surface, view }) =>
    Option.fromNullishOr(owners[surface][view]),
  )

const commandRuns = (
  registry: AtomRegistry.AtomRegistry,
  sendApp: (event: AppEvent) => void,
  panes: MountedPanes,
  helpScroll: HelpScroll,
) => {
  const send = (event: AppEvent) => () => sendApp(event)
  const publish = (command: CommandId) => () => panes.publish(command)
  const sendTracer = (event: TracerEvent) => () => registry.set(tracer.send, event)
  const sendMetrics = (event: MetricsEvent) => () => registry.set(metricsSection.send, event)
  const sendTimeline = (event: TimelineEvent) => () => registry.set(timeline.send, event)
  const sendOperations = (event: OperationsEvent) => () => registry.set(operations.send, event)
  const sendHeatmap = (event: HeatmapEvent) => () => registry.set(heatmap.send, event)
  const sendFlame = (event: FlameEvent) => () => registry.set(flame.send, event)
  const sendSession = (event: SessionEvent) => () => registry.set(debugSession.send, event)
  const sendTheme = (event: ThemeEvent) => () => registry.set(themes.send, event)

  const panels: Record<DebugPaneLayer, (event: TreeEvent) => void> = {
    context: (event) => registry.set(contextPanel.send, event),
    "span-stack": (event) => registry.set(spanStackPanel.send, event),
    fibers: (event) => registry.set(fibersPanel.send, event),
    breakpoints: (event) => registry.set(breakpointsPanel.send, event),
  }

  const sendTree = (event: TreeEvent) => (context: KeyContext) =>
    Option.match(debugPaneOf(context), {
      onNone: () => undefined,
      onSome: (pane) => panels[pane](event),
    })

  const sendSelection = (id: CommandId, command: SelectionCommand) => (context: KeyContext) =>
    Option.match(ownerOf(selectionOwners, context), {
      onNone: publish(id),
      onSome: (owner) => registry.set(owner, command),
    })

  const copyValue = (context: KeyContext) =>
    ownerOf(detailsCopyOwners, context).pipe(
      Option.filter(() => detailsFocused(context)),
      Option.match({
        onNone: () => sendSelection("selection.copy", { type: "VALUE.COPY" })(context),
        onSome: (owner) => registry.set(owner, { type: "DETAILS.COPY" }),
      }),
    )

  const scrollDetails = (id: CommandId, event: DetailsScroll) => (context: KeyContext) =>
    Option.match(ownerOf(detailsOwners, context), {
      onNone: publish(id),
      onSome: (owner) => registry.set(owner, event),
    })

  const sendCommands = (event: CommandsEvent) => () => registry.set(commands.send, event)
  const goTo = (surface: SurfaceId) => send({ type: "SURFACE.SELECT", surface })
  const scrollHelp = (delta: number, unit: ScrollUnit) => () => helpScroll.current?.scrollBy(delta, unit)

  return {
    "app.quit": send({ type: "QUIT" }),
    "app.exit": send({ type: "QUIT" }),
    "help.scroll-down": scrollHelp(1 / 5, "viewport"),
    "help.scroll-up": scrollHelp(-1 / 5, "viewport"),
    "help.page-down": scrollHelp(1 / 2, "viewport"),
    "help.page-up": scrollHelp(-1 / 2, "viewport"),
    "help.top": scrollHelp(-1, "content"),
    "help.bottom": scrollHelp(1, "content"),
    "help.toggle": send({ type: "HELP.TOGGLE" }),
    "mode.pop": send({ type: "MODE.POP" }),
    "pane.next": send({ type: "PANE.NEXT" }),
    "pane.prev": send({ type: "PANE.PREV" }),
    "details.down": scrollDetails("details.down", { type: "DETAILS.SCROLL_DOWN" }),
    "details.up": scrollDetails("details.up", { type: "DETAILS.SCROLL_UP" }),
    "surface.next": send({ type: "SURFACE.NEXT" }),
    "surface.prev": send({ type: "SURFACE.PREV" }),
    "view.next": send({ type: "VIEW.NEXT" }),
    "view.prev": send({ type: "VIEW.PREV" }),
    "go.clients": goTo("clients"),
    "go.tracer": goTo("tracer"),
    "go.metrics": goTo("metrics"),
    "go.context": goTo("context"),
    "go.span-stack": goTo("span-stack"),
    "go.fibers": goTo("fibers"),
    "go.breakpoints": goTo("breakpoints"),
    "go.tracer-extended": send({ type: "VIEW.SHOW", surface: "tracer", view: "waterfall" }),
    "theme.pick": () => {
      sendTheme({ type: "PICKER.OPEN" })()
      send({ type: "THEMES.OPEN" })()
    },
    "theme.next": () => sendTheme({ type: "PICKER.NEXT", entries: registry.get(themeEntriesAtom) })(),
    "theme.prev": () => sendTheme({ type: "PICKER.PREV", entries: registry.get(themeEntriesAtom) })(),
    "theme.submit": () => {
      sendTheme({ type: "PICKER.SUBMIT" })()
      send({ type: "MODE.POP" })()
    },
    "theme.cancel": () => {
      sendTheme({ type: "PICKER.CANCEL" })()
      send({ type: "MODE.POP" })()
    },
    "session.export": sendCommands({ type: "SESSION.EXPORT" }),
    "selection.copy": copyValue,
    "selection.reveal": sendSelection("selection.reveal", { type: "LOCATION.REVEAL" }),
    "server.start": publish("server.start"),
    "server.stop": publish("server.stop"),
    "server.toggle": publish("server.toggle"),
    "client.next": publish("client.next"),
    "client.prev": publish("client.prev"),
    "client.select": publish("client.select"),
    "tracer.next": sendTracer({ type: "CURSOR.NEXT" }),
    "tracer.prev": sendTracer({ type: "CURSOR.PREV" }),
    "tracer.newest": sendTracer({ type: "CURSOR.NEWEST" }),
    "tracer.expand": sendTracer({ type: "ROW.EXPAND" }),
    "tracer.collapse": sendTracer({ type: "ROW.COLLAPSE" }),
    "tracer.toggle": sendTracer({ type: "ROW.TOGGLE" }),
    "tracer.reset": sendTracer({ type: "TRACER.RESET" }),
    "operations.next": sendOperations({ type: "CURSOR.NEXT" }),
    "operations.prev": sendOperations({ type: "CURSOR.PREV" }),
    "operations.top": sendOperations({ type: "CURSOR.TOP" }),
    "operations.sort": sendOperations({ type: "SORT.NEXT" }),
    "operations.reverse": sendOperations({ type: "SORT.REVERSE" }),
    "heatmap.left": sendHeatmap({ type: "CURSOR.LEFT" }),
    "heatmap.down": sendHeatmap({ type: "CURSOR.DOWN" }),
    "heatmap.up": sendHeatmap({ type: "CURSOR.UP" }),
    "heatmap.right": sendHeatmap({ type: "CURSOR.RIGHT" }),
    "heatmap.busiest": sendHeatmap({ type: "CURSOR.BUSIEST" }),
    "heatmap.filter": sendHeatmap({ type: "FILTER.NEXT" }),
    "heatmap.filter-back": sendHeatmap({ type: "FILTER.PREVIOUS" }),
    "metric.next": sendMetrics({ type: "CURSOR.NEXT" }),
    "chart.next": sendMetrics({ type: "CHART.NEXT" }),
    "chart.prev": sendMetrics({ type: "CHART.PREV" }),
    "metric.prev": sendMetrics({ type: "CURSOR.PREV" }),
    "metric.expand": sendMetrics({ type: "METRIC.EXPAND" }),
    "metric.collapse": sendMetrics({ type: "METRIC.COLLAPSE" }),
    "metrics.reset": sendMetrics({ type: "METRICS.RESET" }),
    "metrics.resume": sendMetrics({ type: "POLLING.RESUME" }),
    "metrics.slower": sendMetrics({ type: "INTERVAL.SLOWER" }),
    "metrics.faster": sendMetrics({ type: "INTERVAL.FASTER" }),
    "debug.attach": () => {
      sendSession({ type: "ATTACH.PROMPT" })()
      send({ type: "ATTACH.OPEN" })()
    },
    "debug.detach": sendSession({ type: "DETACH" }),
    "debug.pause-resume": sendSession({ type: "PAUSE.TOGGLE" }),
    "debug.pause-on-defects": () => registry.set(breakpointsPanel.send, { type: "PAUSE_ON_DEFECTS.TOGGLE" }),
    "debug.agent-control": sendSession({ type: "AGENT_CONTROL.TOGGLE" }),
    "attach.submit": () => {
      sendSession({ type: "ATTACH.SUBMIT" })()
      send({ type: "MODE.POP" })()
    },
    "attach.cancel": send({ type: "MODE.POP" }),
    "tree.down": sendTree({ type: "CURSOR.NEXT" }),
    "tree.up": sendTree({ type: "CURSOR.PREV" }),
    "tree.toggle": sendTree({ type: "NODE.TOGGLE" }),
    "fiber.interrupt": () => registry.set(fibersPanel.send, { type: "FIBER.INTERRUPT" }),
    "span-stack.ignore-list": () => registry.set(spanStackPanel.send, { type: "IGNORE_LIST.TOGGLE" }),
    "timeline.next": sendTimeline({ type: "CURSOR.NEXT" }),
    "timeline.prev": sendTimeline({ type: "CURSOR.PREV" }),
    "timeline.newest": sendTimeline({ type: "CURSOR.NEWEST" }),
    "timeline.expand": sendTimeline({ type: "ROW.EXPAND" }),
    "timeline.collapse": sendTimeline({ type: "ROW.COLLAPSE" }),
    "timeline.zoom-in": sendTimeline({ type: "WINDOW.ZOOM_IN" }),
    "timeline.zoom-out": sendTimeline({ type: "WINDOW.ZOOM_OUT" }),
    "timeline.pan-earlier": sendTimeline({ type: "WINDOW.PAN_EARLIER" }),
    "timeline.pan-later": sendTimeline({ type: "WINDOW.PAN_LATER" }),
    "timeline.fit": sendTimeline({ type: "WINDOW.FIT" }),
    "timeline.follow": sendTimeline({ type: "FOLLOW.TOGGLE" }),
    "timeline.scope": sendTimeline({ type: "SCOPE.TOGGLE" }),
    "timeline.location": sendTimeline({ type: "LOCATION.REVEAL" }),
    "flame.child": sendFlame({ type: "BOX.CHILD" }),
    "flame.parent": sendFlame({ type: "BOX.PARENT" }),
    "flame.previous": sendFlame({ type: "BOX.PREVIOUS" }),
    "flame.next": sendFlame({ type: "BOX.NEXT" }),
    "flame.zoom": sendFlame({ type: "ZOOM.IN" }),
    "flame.reset": sendFlame({ type: "ZOOM.RESET" }),
    "flame.scope": sendFlame({ type: "SCOPE.TOGGLE" }),
  } satisfies Record<CommandId, (context: KeyContext) => void>
}

const registerQuitClearsPendingSequence = (keymap: AppKeymap, keybinds: Keybinds) => {
  const quitMatchers = Array.flatMap(keybinds.get(CommandMap.app_exit), (binding) =>
    Array.match(keymap.parseKeySequence(binding.key), {
      onEmpty: () => [],
      onNonEmpty: ([first, ...rest]) =>
        Array.isReadonlyArrayEmpty(rest) ? [keymap.createKeyMatcher(first.stroke)] : [],
    }),
  )

  return keymap.intercept("key", ({ event }) => {
    if (keymap.hasPendingSequence() && quitMatchers.some((matches) => matches(event))) {
      keymap.clearPendingSequence()
    }
  })
}

export const registerAppKeymap = ({
  keymap,
  keybinds,
  registry,
  appActor,
  helpScroll,
  panes,
}: {
  readonly keymap: AppKeymap
  readonly keybinds: Keybinds
  readonly registry: AtomRegistry.AtomRegistry
  readonly appActor: AppActor
  readonly helpScroll: HelpScroll
  readonly panes: MountedPanes
}) => {
  const runs = commandRuns(registry, appEventSender(keymap, panes, appActor), panes, helpScroll)

  const disposers = [
    keymap.registerLayerFields({
      focus: (pane, context) => context.require(dataKeys.focus, pane),
      mode: (mode, context) => context.require(dataKeys.mode, mode),
      surface: (surface, context) => context.require(dataKeys.surface, surface),
      view: (view, context) => context.require(dataKeys.view, view),
      switchesViews: (switches, context) => context.require(dataKeys.switchesViews, switches),
    }),
    registerLeader(keymap, { trigger: keybinds.get(LEADER), name: LEADER }),
    registerEscapeClearsPendingSequence(keymap),
    registerBackspacePopsPendingSequence(keymap),
    registerQuitClearsPendingSequence(keymap, keybinds),
    keymap.registerLayer({
      commands: Record.toEntries(CommandMap).map(([name, id]) => ({
        name: id,
        title: Definitions[name].title,
        category: Definitions[name].category,
        namespace: COMMAND_NAMESPACE,
        run: runs[id],
      })),
    }),
    ...Record.toEntries(layerConditions).map(([layer, conditions]) =>
      keymap.registerLayer({ ...conditions, bindings: keybinds.gather(layer, commandsIn(layer)) }),
    ),
  ]

  return () => Array.forEach(Array.reverse(disposers), (dispose) => dispose())
}
