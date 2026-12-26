import * as Array from "effect/Array"
import * as Equal from "effect/Equal"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import * as String from "effect/String"

import { surfaces } from "@efftui/app/surfaces.ts"
import type { ShownView } from "@efftui/app/views.ts"
/*
 * The binding schema from KeyStroke to BindingValue is modeled on OpenCode's
 * packages/tui/src/config/keybind.ts at v2.0.24:
 * https://github.com/anomalyco/opencode/blob/e7a34f09bfd9134dfade5a8ddb843f7030bc9a69/packages/tui/src/config/keybind.ts
 *
 * MIT License
 *
 * Copyright (c) 2025 opencode
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import type { KeyEvent, Renderable } from "@opentui/core"
import type { BindingParserContext, KeyStrokeInput, NormalizedKeyStroke } from "@opentui/keymap"
import { defaultBindingParser } from "@opentui/keymap/addons"
import { createBindingLookup } from "@opentui/keymap/extras"
import type { BindingCommandMap, BindingLookup } from "@opentui/keymap/extras"

export const LEADER = "leader"

type KeyTokens = BindingParserContext["tokens"]

const noTokens: KeyTokens = new Map()

const leaderPlaceholder: KeyTokens = new Map([
  [LEADER, { stroke: { name: "x", ctrl: true, shift: false, meta: false, super: false }, match: LEADER }],
])

const parseKeyAt = (input: string, index: number, tokens: KeyTokens) =>
  Result.try(() =>
    defaultBindingParser({
      input,
      index,
      layer: {},
      tokens,
      patterns: new Map(),
      normalizeTokenName: (name) => name.trim().toLowerCase(),
      createMatch: (id) => id,
      parseObjectKey: (stroke, options) => ({
        stroke: {
          name: String.trim(stroke.name),
          ctrl: stroke.ctrl ?? false,
          shift: stroke.shift ?? false,
          meta: stroke.meta ?? false,
          super: stroke.super ?? false,
          hyper: stroke.hyper ?? false,
        },
        display: options?.display ?? stroke.name,
        match: options?.match ?? stroke.name,
      }),
    }),
  ).pipe(Result.getSuccess, Option.flatMap(Option.fromNullishOr))

const strokesOf = (input: string, tokens: KeyTokens, index = 0): Option.Option<ReadonlyArray<NormalizedKeyStroke>> =>
  index === input.length
    ? Option.some([])
    : parseKeyAt(input, index, tokens).pipe(
        Option.filter((parsed) => parsed.nextIndex > index && Array.isReadonlyArrayEmpty(parsed.unknownTokens ?? [])),
        Option.flatMap((parsed) =>
          strokesOf(input, tokens, parsed.nextIndex).pipe(
            Option.map((rest) => [...Array.map(parsed.parts, (part) => part.stroke), ...rest]),
          ),
        ),
      )

const keyNamesOf = (input: string, tokens: KeyTokens) =>
  strokesOf(input, tokens).pipe(Option.map(Array.map((stroke) => String.toLowerCase(stroke.name))))

const isKeyName = (name: string) =>
  !/[\s\p{Cc}]/u.test(name) &&
  Option.exists(keyNamesOf(name, noTokens), (names) => Equal.equals(names, [String.toLowerCase(name)]))

const usableKeyNames = (input: string, tokens: KeyTokens) =>
  keyNamesOf(input, tokens).pipe(
    Option.filter((names) => Array.isReadonlyArrayNonEmpty(names) && Array.every(names, isKeyName)),
  )

const isOneKey = (input: string) => Option.exists(usableKeyNames(input, noTokens), (names) => names.length === 1)

const isUnshiftedCapital = (stroke: KeyStrokeInput) =>
  /^\p{Lu}$/u.test(stroke.name) && !(stroke.ctrl || stroke.shift || stroke.meta || stroke.super || stroke.hyper)

const capitalsWrittenWithShift = (strokes: ReadonlyArray<KeyStrokeInput>) =>
  Array.findFirst(strokes, isUnshiftedCapital).pipe(
    Option.match({
      onNone: () => true,
      onSome: (stroke) =>
        `Expected lower-case key names; write "${stroke.name}" as "shift+${String.toLowerCase(stroke.name)}"`,
    }),
  )

const lowerCaseKeys = Schema.makeFilter((input: string) =>
  strokesOf(input, leaderPlaceholder).pipe(
    Option.getOrElse(() => []),
    capitalsWrittenWithShift,
  ),
)

const KeyStroke = Schema.Struct({
  name: Schema.String.check(Schema.makeFilter(isKeyName, { message: 'Expected one key name, such as "x" or "tab"' })),
  ctrl: Schema.Boolean.pipe(Schema.optionalKey),
  shift: Schema.Boolean.pipe(Schema.optionalKey),
  meta: Schema.Boolean.pipe(Schema.optionalKey),
  super: Schema.Boolean.pipe(Schema.optionalKey),
  hyper: Schema.Boolean.pipe(Schema.optionalKey),
}).check(Schema.makeFilter((stroke) => capitalsWrittenWithShift([stroke])))

const KeySequence = Schema.String.check(
  Schema.makeFilter((input) => Option.isSome(usableKeyNames(input, leaderPlaceholder)), {
    message: 'Use a key or key sequence, such as "ctrl+x", "tab" or "<leader>pm"',
  }),
  lowerCaseKeys,
)

const BindingObject = Schema.StructWithRest(
  Schema.Struct({
    key: Schema.Union([KeySequence, KeyStroke]),
    event: Schema.Literals(["press", "release"]).pipe(Schema.optionalKey),
    preventDefault: Schema.Boolean.pipe(Schema.optionalKey),
    fallthrough: Schema.Boolean.pipe(Schema.optionalKey),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
)

const BindingItem = Schema.Union([KeySequence, KeyStroke, BindingObject])

export type BindingValue = typeof BindingValue.Type

export const BindingValue = Schema.Union([
  Schema.Literal(false),
  Schema.Literal("none"),
  BindingItem,
  Schema.Array(BindingItem),
])

const exactlyOneLeaderKey = { message: 'Expected exactly one key for the leader, such as "ctrl+x" or "space"' }

const LeaderKey = Schema.Union([
  Schema.String.check(Schema.makeFilter(isOneKey, exactlyOneLeaderKey), lowerCaseKeys),
  KeyStroke,
]).annotate(exactlyOneLeaderKey)

export type Category = typeof Category.Type

export const Category = Schema.Literals([
  "General",
  "Navigation",
  "Sections",
  "Selection",
  "Server",
  "Clients",
  "Tracer",
  "Metrics",
  "Debug",
  "Themes",
  "Help",
])

export const debugPaneLayers = ["context", "span-stack", "fibers", "breakpoints"] as const

export type DebugPaneLayer = (typeof debugPaneLayers)[number]

export const surfaceLayers = {
  clients: { surface: "clients", view: "list" },
  tracer: { surface: "tracer", view: "tree" },
  operations: { surface: "tracer", view: "operations" },
  heatmap: { surface: "tracer", view: "heatmap" },
  metrics: { surface: "metrics", view: "tree" },
  charts: { surface: "metrics", view: "charts" },
  timeline: { surface: "tracer", view: "waterfall" },
  flame: { surface: "tracer", view: "flame" },
  context: { surface: "context", view: "tree" },
  "span-stack": { surface: "span-stack", view: "list" },
  fibers: { surface: "fibers", view: "tree" },
  breakpoints: { surface: "breakpoints", view: "list" },
} as const satisfies Record<string, ShownView>

type SurfaceLayer = keyof typeof surfaceLayers

const selectionLayers = [
  "clients",
  "tracer",
  "operations",
  "heatmap",
  "metrics",
  "charts",
  ...debugPaneLayers,
  "timeline",
  "flame",
] as const

export const sectionLayers = {
  metricsSection: { surface: "metrics" },
} as const satisfies Record<string, { readonly surface: ShownView["surface"] }>

type SectionLayer = keyof typeof sectionLayers

export type LayerName =
  | "global"
  | "base"
  | "views"
  | "details"
  | "help"
  | "attach"
  | "themes"
  | SurfaceLayer
  | SectionLayer

type Definition = {
  readonly default: BindingValue
  readonly title: string
  readonly category: Category
  readonly hint: Option.Option<string>
  readonly pinned: boolean
}

type CommandDefinition = {
  readonly layers: ReadonlyArray<LayerName>
} & Definition

type CommandOptions = {
  readonly layers: ReadonlyArray<LayerName>
  readonly hint?: string | undefined
  readonly pinned?: boolean | undefined
}

const command =
  (category: Category) =>
  (value: BindingValue, title: string, options: CommandOptions): CommandDefinition => ({
    default: value,
    title,
    category,
    hint: Option.fromNullishOr(options.hint),
    pinned: options.pinned ?? false,
    layers: options.layers,
  })

const general = command("General")

const navigation = command("Navigation")

const help = command("Help")

const sections = command("Sections")

const selection = command("Selection")

const server = command("Server")

const clients = command("Clients")

const tracer = command("Tracer")

const metrics = command("Metrics")

const debug = command("Debug")

const themes = command("Themes")

export const COMMAND_NAMESPACE = "efftui"

export const Definitions = {
  app_quit: general("q", "Quit", { layers: ["base"], hint: "quit", pinned: true }),
  app_exit: general("ctrl+c", "Quit from any mode", { layers: ["global"] }),
  help_scroll_down: help(["j", "down"], "Scroll down", { layers: ["help"], hint: "scroll" }),
  help_scroll_up: help(["k", "up"], "Scroll up", { layers: ["help"], hint: "scroll" }),
  help_page_down: help("pagedown", "Page down", { layers: ["help"] }),
  help_page_up: help("pageup", "Page up", { layers: ["help"] }),
  help_top: help("home", "Scroll to the top", { layers: ["help"] }),
  help_bottom: help("end", "Scroll to the bottom", { layers: ["help"] }),
  mode_pop: help("escape", "Close help", { layers: ["help"], hint: "close", pinned: true }),
  help_toggle: general("?", "Show or hide this help", { layers: ["base", "help"], hint: "help", pinned: true }),
  [LEADER]: {
    default: "ctrl+x",
    title: "Open the leader menu",
    category: "General",
    hint: Option.some("menu"),
    pinned: true,
  },
  pane_next: navigation("tab", "Next pane", { layers: ["base"], hint: "pane" }),
  pane_prev: navigation("shift+tab", "Previous pane", { layers: ["base"], hint: "pane" }),
  details_down: navigation(["j", "down"], "Scroll the details down", { layers: ["details"], hint: "scroll" }),
  details_up: navigation(["k", "up"], "Scroll the details up", { layers: ["details"], hint: "scroll" }),
  surface_prev: navigation("[", "Previous section", { layers: ["base"], hint: "section" }),
  surface_next: navigation("]", "Next section", { layers: ["base"], hint: "section" }),
  view_next: navigation("v", "Next view of this section", { layers: ["views"], hint: "view", pinned: true }),
  view_prev: navigation("shift+v", "Previous view of this section", { layers: ["views"] }),
  go_clients: sections("<leader>pc", surfaces.clients.title, { layers: ["base"] }),
  go_tracer: sections("<leader>pt", surfaces.tracer.title, { layers: ["base"] }),
  go_metrics: sections("<leader>pm", surfaces.metrics.title, { layers: ["base"] }),
  go_context: sections("<leader>px", surfaces.context.title, { layers: ["base"] }),
  go_span_stack: sections("<leader>ps", surfaces["span-stack"].title, { layers: ["base"] }),
  go_fibers: sections("<leader>pf", surfaces.fibers.title, { layers: ["base"] }),
  go_breakpoints: sections("<leader>pb", surfaces.breakpoints.title, { layers: ["base"] }),
  go_tracer_extended: sections("<leader>pe", "Tracer: Waterfall", { layers: ["base"] }),
  theme_pick: themes("<leader>t", "Choose a theme", { layers: ["base"] }),
  session_export: general("<leader>e", "Export the spans and metrics to a JSON file", { layers: ["base"] }),
  server_start: server("<leader>ss", "Start the DevTools server", { layers: ["base"] }),
  server_stop: server("<leader>sx", "Stop the DevTools server", { layers: ["base"] }),
  client_next: clients(["j", "down"], "Move down the client list", { layers: ["clients"], hint: "select" }),
  client_prev: clients(["k", "up"], "Move up the client list", { layers: ["clients"], hint: "select" }),
  server_toggle: server("s", "Start or stop the server", { layers: ["clients"], hint: "start/stop" }),
  client_select: clients("return", "Make the selected client active", { layers: ["clients"], hint: "activate" }),
  tracer_next: tracer(["j", "down"], "Move down the span tree", { layers: ["tracer"], hint: "select" }),
  tracer_prev: tracer(["k", "up"], "Move up the span tree", { layers: ["tracer"], hint: "select" }),
  tracer_newest: tracer(["g", "home"], "Go to the newest span", { layers: ["tracer"] }),
  tracer_expand: tracer(["l", "return"], "Expand the selected row", { layers: ["tracer"], hint: "expand" }),
  tracer_collapse: tracer("h", "Collapse the selected row, or go to its parent", {
    layers: ["tracer"],
    hint: "collapse",
  }),
  tracer_toggle: tracer("space", "Expand or collapse the selected row", { layers: ["tracer"] }),
  tracer_reset: tracer("r", "Clear the span tree", { layers: ["tracer", "operations", "heatmap"], hint: "reset" }),
  operations_next: tracer(["j", "down"], "Move down the operations", { layers: ["operations"], hint: "select" }),
  operations_prev: tracer(["k", "up"], "Move up the operations", { layers: ["operations"], hint: "select" }),
  operations_top: tracer(["g", "home"], "Go to the first operation", { layers: ["operations"] }),
  operations_sort: tracer("s", "Sort the operations by the next column", { layers: ["operations"], hint: "sort" }),
  operations_reverse: tracer("shift+s", "Reverse the operations' sort order", {
    layers: ["operations"],
    hint: "sort",
  }),
  heatmap_left: tracer(["h", "left"], "Move the heatmap cursor to earlier spans", {
    layers: ["heatmap"],
    hint: "select",
  }),
  heatmap_down: tracer(["j", "down"], "Move the heatmap cursor to faster spans", {
    layers: ["heatmap"],
    hint: "select",
  }),
  heatmap_up: tracer(["k", "up"], "Move the heatmap cursor to slower spans", { layers: ["heatmap"], hint: "select" }),
  heatmap_right: tracer(["l", "right"], "Move the heatmap cursor to later spans", {
    layers: ["heatmap"],
    hint: "select",
  }),
  heatmap_busiest: tracer(["g", "home"], "Go to the heatmap cell with the most spans", { layers: ["heatmap"] }),
  heatmap_filter: tracer("n", "Show one span name in the heatmap, the next each time, then all", {
    layers: ["heatmap"],
    hint: "name",
  }),
  heatmap_filter_back: tracer("shift+n", "Show the heatmap's previous span name, or all", {
    layers: ["heatmap"],
    hint: "name",
  }),
  metric_next: metrics(["j", "down"], "Move down the metric tree", { layers: ["metrics"], hint: "select" }),
  metric_prev: metrics(["k", "up"], "Move up the metric tree", { layers: ["metrics"], hint: "select" }),
  metric_expand: metrics(["l", "return"], "Expand the selected metric", { layers: ["metrics"], hint: "expand" }),
  metric_collapse: metrics("h", "Collapse the selected metric", { layers: ["metrics"], hint: "collapse" }),
  chart_next: metrics(["j", "down"], "Chart the next metric", { layers: ["charts"], hint: "select" }),
  chart_prev: metrics(["k", "up"], "Chart the previous metric", { layers: ["charts"], hint: "select" }),
  metrics_reset: metrics("r", "Clear the metrics and pause polling", {
    layers: ["metricsSection"],
    hint: "clear and pause",
  }),
  metrics_resume: metrics("p", "Resume polling metrics", { layers: ["metricsSection"], hint: "resume" }),
  metrics_slower: metrics("+", "Poll metrics less often", { layers: ["metricsSection"], hint: "interval" }),
  metrics_faster: metrics("-", "Poll metrics more often", { layers: ["metricsSection"], hint: "interval" }),
  debug_attach: debug("<leader>da", "Attach Debug Session Client", { layers: ["base"] }),
  debug_detach: debug("<leader>dd", "Detach Debug Session", { layers: ["base"] }),
  debug_pause_resume: debug("<leader>dp", "Pause or Resume", { layers: ["base"] }),
  debug_pause_on_defects: debug("<leader>de", "Toggle Pause on Defects", { layers: ["base"] }),
  debug_agent_control: debug("<leader>dg", "Allow or Block Agent Debugger Control", { layers: ["base"] }),
  attach_submit: debug("return", "Attach", { layers: ["attach"], hint: "attach", pinned: true }),
  attach_cancel: debug("escape", "Cancel", { layers: ["attach"], hint: "cancel", pinned: true }),
  tree_down: debug(["j", "down"], "Move down the tree", { layers: debugPaneLayers, hint: "select" }),
  tree_up: debug(["k", "up"], "Move up the tree", { layers: debugPaneLayers, hint: "select" }),
  tree_toggle: debug("return", "Expand or Collapse", { layers: debugPaneLayers, hint: "expand" }),
  fiber_interrupt: debug("x", "Interrupt Fiber", { layers: ["fibers"], hint: "interrupt" }),
  span_stack_ignore_list: debug("i", "Toggle Span Stack Ignore List", { layers: ["span-stack"], hint: "ignore list" }),
  timeline_next: tracer(["j", "down"], "Waterfall: select the next span", { layers: ["timeline"], hint: "select" }),
  timeline_prev: tracer(["k", "up"], "Waterfall: select the previous span", { layers: ["timeline"], hint: "select" }),
  timeline_newest: tracer("g", "Waterfall: select the newest trace", { layers: ["timeline"] }),
  timeline_expand: tracer("l", "Waterfall: expand", { layers: ["timeline"] }),
  timeline_collapse: tracer("h", "Waterfall: collapse, or go to the parent", { layers: ["timeline"] }),
  timeline_zoom_in: tracer(["+", "="], "Waterfall: zoom in around the selected span", {
    layers: ["timeline"],
    hint: "zoom",
  }),
  timeline_zoom_out: tracer("-", "Waterfall: zoom out", { layers: ["timeline"], hint: "zoom" }),
  timeline_pan_earlier: tracer(["<", "shift+h"], "Waterfall: pan to earlier time", {
    layers: ["timeline"],
    hint: "pan",
  }),
  timeline_pan_later: tracer([">", "shift+l"], "Waterfall: pan to later time", { layers: ["timeline"], hint: "pan" }),
  timeline_fit: tracer("0", "Waterfall: fit the whole trace", { layers: ["timeline"], hint: "fit" }),
  timeline_follow: tracer("f", "Waterfall: follow running spans", { layers: ["timeline"], hint: "follow" }),
  timeline_scope: tracer("t", "Waterfall: all traces or the selected trace", { layers: ["timeline"], hint: "trace" }),
  timeline_location: tracer("return", "Waterfall: open the selected span in an editor", { layers: ["timeline"] }),
  flame_child: tracer(["j", "down"], "Flame: go to the widest box below", { layers: ["flame"], hint: "select" }),
  flame_parent: tracer(["k", "up"], "Flame: go to the box above", { layers: ["flame"], hint: "select" }),
  flame_previous: tracer(["h", "left"], "Flame: go to the previous box on the row", {
    layers: ["flame"],
    hint: "select",
  }),
  flame_next: tracer(["l", "right"], "Flame: go to the next box on the row", { layers: ["flame"], hint: "select" }),
  flame_zoom: tracer("return", "Flame: zoom so the selected box fills the width", {
    layers: ["flame"],
    hint: "zoom",
  }),
  flame_reset: tracer("0", "Flame: reset the zoom", { layers: ["flame"], hint: "reset zoom" }),
  flame_scope: tracer("t", "Flame: all traces or the waterfall's trace", { layers: ["flame"], hint: "trace" }),
  value_copy: selection("y", "Copy the selected row's value", {
    layers: [...selectionLayers, "details"],
    hint: "copy",
  }),
  location_reveal: selection("o", "Open the selected row's location in an editor", {
    layers: [...selectionLayers, "details"],
    hint: "location",
  }),
  theme_next: themes(["down", "ctrl+n"], "Highlight the next theme", { layers: ["themes"], hint: "select" }),
  theme_prev: themes(["up", "ctrl+p"], "Highlight the previous theme", { layers: ["themes"], hint: "select" }),
  theme_submit: themes("return", "Keep the highlighted theme", { layers: ["themes"], hint: "choose", pinned: true }),
  theme_cancel: themes("escape", "Restore the theme and close", { layers: ["themes"], hint: "cancel", pinned: true }),
} satisfies Record<string, Definition>

type CommandName = Exclude<keyof typeof Definitions, typeof LEADER>

export const CommandMap = {
  app_quit: "app.quit",
  app_exit: "app.exit",
  help_scroll_down: "help.scroll-down",
  help_scroll_up: "help.scroll-up",
  help_page_down: "help.page-down",
  help_page_up: "help.page-up",
  help_top: "help.top",
  help_bottom: "help.bottom",
  mode_pop: "mode.pop",
  help_toggle: "help.toggle",
  pane_next: "pane.next",
  pane_prev: "pane.prev",
  details_down: "details.down",
  details_up: "details.up",
  surface_prev: "surface.prev",
  surface_next: "surface.next",
  view_next: "view.next",
  view_prev: "view.prev",
  go_clients: "go.clients",
  go_tracer: "go.tracer",
  go_metrics: "go.metrics",
  go_context: "go.context",
  go_span_stack: "go.span-stack",
  go_fibers: "go.fibers",
  go_breakpoints: "go.breakpoints",
  go_tracer_extended: "go.tracer-extended",
  theme_pick: "theme.pick",
  session_export: "session.export",
  server_start: "server.start",
  server_stop: "server.stop",
  server_toggle: "server.toggle",
  client_next: "client.next",
  client_prev: "client.prev",
  client_select: "client.select",
  tracer_next: "tracer.next",
  tracer_prev: "tracer.prev",
  tracer_newest: "tracer.newest",
  tracer_expand: "tracer.expand",
  tracer_collapse: "tracer.collapse",
  tracer_toggle: "tracer.toggle",
  tracer_reset: "tracer.reset",
  operations_next: "operations.next",
  operations_prev: "operations.prev",
  operations_top: "operations.top",
  operations_sort: "operations.sort",
  operations_reverse: "operations.reverse",
  heatmap_left: "heatmap.left",
  heatmap_down: "heatmap.down",
  heatmap_up: "heatmap.up",
  heatmap_right: "heatmap.right",
  heatmap_busiest: "heatmap.busiest",
  heatmap_filter: "heatmap.filter",
  heatmap_filter_back: "heatmap.filter-back",
  metric_next: "metric.next",
  chart_next: "chart.next",
  chart_prev: "chart.prev",
  metric_prev: "metric.prev",
  metric_expand: "metric.expand",
  metric_collapse: "metric.collapse",
  metrics_reset: "metrics.reset",
  metrics_resume: "metrics.resume",
  metrics_slower: "metrics.slower",
  metrics_faster: "metrics.faster",
  debug_attach: "debug.attach",
  debug_detach: "debug.detach",
  debug_pause_resume: "debug.pause-resume",
  debug_pause_on_defects: "debug.pause-on-defects",
  debug_agent_control: "debug.agent-control",
  attach_submit: "attach.submit",
  attach_cancel: "attach.cancel",
  tree_down: "tree.down",
  tree_up: "tree.up",
  tree_toggle: "tree.toggle",
  fiber_interrupt: "fiber.interrupt",
  span_stack_ignore_list: "span-stack.ignore-list",
  timeline_next: "timeline.next",
  timeline_prev: "timeline.prev",
  timeline_newest: "timeline.newest",
  timeline_expand: "timeline.expand",
  timeline_collapse: "timeline.collapse",
  timeline_zoom_in: "timeline.zoom-in",
  timeline_zoom_out: "timeline.zoom-out",
  timeline_pan_earlier: "timeline.pan-earlier",
  timeline_pan_later: "timeline.pan-later",
  timeline_fit: "timeline.fit",
  timeline_follow: "timeline.follow",
  timeline_scope: "timeline.scope",
  timeline_location: "timeline.location",
  flame_child: "flame.child",
  flame_parent: "flame.parent",
  flame_previous: "flame.previous",
  flame_next: "flame.next",
  flame_zoom: "flame.zoom",
  flame_reset: "flame.reset",
  flame_scope: "flame.scope",
  value_copy: "selection.copy",
  location_reveal: "selection.reveal",
  theme_next: "theme.next",
  theme_prev: "theme.prev",
  theme_submit: "theme.submit",
  theme_cancel: "theme.cancel",
} as const satisfies BindingCommandMap & Record<CommandName, string>

export type CommandId = (typeof CommandMap)[keyof typeof CommandMap]

const { [LEADER]: leader, ...commands } = Definitions

export type KeybindOverrides = typeof KeybindOverrides.Type

export const KeybindOverrides = Schema.Struct({
  ...Record.map(commands, (definition) =>
    BindingValue.pipe(Schema.optionalKey).annotate({ description: definition.title }),
  ),
  [LEADER]: LeaderKey.pipe(Schema.optionalKey).annotate({ description: leader.title }),
}).annotate({ description: "Keybinding overrides" })

export type Keybinds = BindingLookup<Renderable, KeyEvent>

export const resolveKeybinds = (overrides: KeybindOverrides): Keybinds =>
  createBindingLookup<Renderable, KeyEvent>(
    Record.map(Definitions, (definition, name) => overrides[name] ?? definition.default),
    { commandMap: CommandMap },
  )
